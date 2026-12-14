/**
 * Resolve active Magento modules and discover their di.xml files.
 *
 * Magento's module list lives in app/etc/config.php as a PHP array:
 *   'modules' => ['Magento_Store' => 1, 'Magento_Catalog' => 1, ...]
 *
 * The order in this array determines config merge priority — modules listed later override
 * earlier ones. We parse this with a regex (the format is highly regular) rather than
 * executing PHP.
 *
 * Each module name (e.g., 'Magento_Store') needs to be mapped to its filesystem path.
 * Two locations are checked:
 *   1. app/code/Vendor/Module (local project modules)
 *   2. vendor/ packages (via vendor/composer/installed.json + registration.php)
 */

import * as fs from 'fs';
import * as path from 'path';
import { ModuleInfo } from '../indexer/types';
import { DiXmlParseContext } from '../indexer/diXmlParser';
import { EventsXmlParseContext } from '../indexer/eventsXmlParser';
import { SystemXmlParseContext } from '../indexer/systemXmlParser';
import { WebapiXmlParseContext } from '../indexer/webapiXmlParser';
import { AclXmlParseContext } from '../indexer/aclXmlParser';
import { MenuXmlParseContext } from '../indexer/menuXmlParser';
import { RoutesXmlParseContext } from '../indexer/routesXmlParser';
import { UiComponentAclParseContext } from '../indexer/uiComponentAclParser';
import { DbSchemaXmlParseContext } from '../indexer/dbSchemaXmlParser';
import { CrontabXmlParseContext } from '../indexer/crontabXmlParser';
import { realpath } from '../utils/realpath';
import { fileExists, isDirectory } from '../utils/fsHelpers';
import { readComposerPackages } from '../utils/composerPackages';

/** Matches 'Vendor_Module' => 1 entries in config.php. */
const MODULE_ENTRY_RE = /['"](\w+_\w+)['"]\s*=>\s*1/g;

/**
 * Parse app/etc/config.php and return all active modules with their filesystem paths.
 * The `order` field reflects position in config.php (0-based), used for merge priority.
 */
export function resolveActiveModules(magentoRoot: string): ModuleInfo[] {
  const configPath = path.join(magentoRoot, 'app', 'etc', 'config.php');
  const content = fs.readFileSync(configPath, 'utf-8');

  // Build a complete module-name -> path map ONCE, then look up each module by name
  const modulePathMap = buildModulePathMap(magentoRoot);

  const modules: ModuleInfo[] = [];
  let match: RegExpExecArray | null;
  let order = 0;

  while ((match = MODULE_ENTRY_RE.exec(content)) !== null) {
    const moduleName = match[1];
    const modulePath = modulePathMap.get(moduleName);
    if (modulePath) {
      modules.push({ name: moduleName, path: modulePath, order });
    }
    order++;
  }

  return modules;
}

/**
 * Build a map from module name to filesystem path by scanning all sources once:
 *   1. app/code/Vendor/Module directories
 *   2. vendor/ packages via installed.json + registration.php
 *
 * This is called once instead of per-module, avoiding repeated installed.json reads
 * and recursive directory scans.
 */
function buildModulePathMap(magentoRoot: string): Map<string, string> {
  const map = new Map<string, string>();

  // --- Source 1: app/code convention (Vendor_Module -> app/code/Vendor/Module) ---
  const appCodePath = path.join(magentoRoot, 'app', 'code');
  try {
    const vendors = fs.readdirSync(appCodePath);
    for (const vendor of vendors) {
      const vendorPath = path.join(appCodePath, vendor);
      if (!isDirectory(vendorPath)) continue;
      const modules = fs.readdirSync(vendorPath);
      for (const module of modules) {
        const modulePath = path.join(vendorPath, module);
        if (!isDirectory(modulePath)) continue;
        // Read registration.php to get the actual module name
        const regPath = path.join(modulePath, 'registration.php');
        const moduleName = extractModuleNameFromRegistration(regPath);
        if (moduleName) {
          map.set(moduleName, realpath(modulePath));
        } else {
          // Fallback: derive from directory structure
          map.set(`${vendor}_${module}`, realpath(modulePath));
        }
      }
    }
  } catch {
    // app/code doesn't exist
  }

  // --- Source 2: vendor packages via installed.json ---
  for (const pkg of readComposerPackages(magentoRoot)) {
    if (pkg.type !== 'magento2-module') continue;

    // Collect registration.php candidates
    const regCandidates: string[] = [];

    // Check autoload.files entries
    const autoload = pkg.raw.autoload as Record<string, unknown> | undefined;
    const autoloadFiles = autoload?.files;
    if (Array.isArray(autoloadFiles)) {
      for (const f of autoloadFiles) {
        if (typeof f === 'string' && f.endsWith('registration.php')) {
          regCandidates.push(path.join(pkg.absPath, f));
        }
      }
    }

    // Package root
    regCandidates.push(path.join(pkg.absPath, 'registration.php'));

    // Nested modules (e.g., multi-module packages)
    findRegistrationFiles(pkg.absPath, 3, regCandidates);

    // Read each registration.php and extract the module name
    for (const registrationPath of regCandidates) {
      const moduleName = extractModuleNameFromRegistration(registrationPath);
      if (moduleName && !map.has(moduleName)) {
        map.set(moduleName, realpath(path.dirname(registrationPath)));
      }
    }
  }

  return map;
}

/** Extract the Magento module name from a registration.php file (e.g., 'Magento_Store'). */
function extractModuleNameFromRegistration(registrationPath: string): string | undefined {
  try {
    const content = fs.readFileSync(registrationPath, 'utf-8');
    // Match: ComponentRegistrar::register(..., 'Vendor_Module', ...)
    const match = /['"](\w+_\w+)['"]/.exec(content);
    return match?.[1];
  } catch {
    return undefined;
  }
}

/**
 * All DI scope areas in Magento 2.
 * Each area can have its own di.xml that overrides the global config for that scope.
 */
export const DI_AREAS = [
  'global',
  'frontend',
  'adminhtml',
  'webapi_rest',
  'webapi_soap',
  'graphql',
  'crontab',
] as const;

/**
 * Discover all files with a given name under etc/ for a module.
 * Checks etc/{filename} (global) and etc/{area}/{filename} for each area.
 */
export function discoverModuleXmlFiles(
  modulePath: string,
  filename: string,
): { file: string; area: string }[] {
  const results: { file: string; area: string }[] = [];

  // Global: {module}/etc/{filename}
  const globalFile = path.join(modulePath, 'etc', filename);
  if (fileExists(globalFile)) {
    results.push({ file: globalFile, area: 'global' });
  }

  // Area-specific: {module}/etc/frontend/{filename}, etc/adminhtml/{filename}, etc.
  for (const area of DI_AREAS) {
    if (area === 'global') continue;
    const areaFile = path.join(modulePath, 'etc', area, filename);
    if (fileExists(areaFile)) {
      results.push({ file: areaFile, area });
    }
  }

  return results;
}

/**
 * Discover all di.xml files for a given module.
 * Checks etc/di.xml (global) and etc/{area}/di.xml for each area.
 */
export function discoverDiXmlFiles(
  modulePath: string,
): { file: string; area: string }[] {
  return discoverModuleXmlFiles(modulePath, 'di.xml');
}

/**
 * Discover all webapi.xml files for a given module.
 * Checks etc/webapi.xml (global) and etc/{area}/webapi.xml for each area.
 */
export function discoverWebapiXmlFiles(
  modulePath: string,
): { file: string; area: string }[] {
  return discoverModuleXmlFiles(modulePath, 'webapi.xml');
}

/**
 * Discover all events.xml files for a given module.
 * Checks etc/events.xml (global) and etc/{area}/events.xml for each area.
 */
export function discoverEventsXmlFiles(
  modulePath: string,
): { file: string; area: string }[] {
  return discoverModuleXmlFiles(modulePath, 'events.xml');
}

// --- File-type context derivation ---
//
// These functions determine whether a given file path is a di.xml / events.xml / system.xml
// and derive the parse context (area, module, etc.) from the path structure.
// Used by both the file watcher (server.ts) and semantic validator.

/**
 * Derive the DI parse context for a file, if it is a di.xml.
 * Handles both the root-level app/etc/di.xml and module-level etc/[area/]di.xml files.
 * Returns undefined if the file is not a di.xml within a known module or the Magento root.
 */
export function deriveDiXmlContext(
  filePath: string,
  magentoRoot: string,
  modules: ModuleInfo[],
): DiXmlParseContext | undefined {
  if (!filePath.endsWith('/di.xml')) return undefined;

  // Root-level app/etc/di.xml
  const rootDiXml = path.join(magentoRoot, 'app', 'etc', 'di.xml');
  if (filePath === rootDiXml) {
    return { file: filePath, area: 'global', module: '__root__', moduleOrder: -1 };
  }

  // Module-level etc/di.xml or etc/{area}/di.xml
  for (const mod of modules) {
    if (!filePath.startsWith(mod.path)) continue;
    const relPath = path.relative(mod.path, filePath);
    const parts = relPath.split(path.sep);
    if (parts[0] === 'etc' && parts[parts.length - 1] === 'di.xml') {
      const area = parts.length === 2 ? 'global' : parts[1];
      return { file: filePath, area, module: mod.name, moduleOrder: mod.order };
    }
  }
  return undefined;
}

/**
 * Derive the events parse context for a file, if it is an events.xml.
 * Handles etc/events.xml (global) and etc/{area}/events.xml (scoped).
 * Returns undefined if the file is not an events.xml within a known module.
 */
export function deriveEventsXmlContext(
  filePath: string,
  modules: ModuleInfo[],
): EventsXmlParseContext | undefined {
  if (!filePath.endsWith('/events.xml')) return undefined;

  for (const mod of modules) {
    if (!filePath.startsWith(mod.path)) continue;
    const relPath = path.relative(mod.path, filePath);
    const parts = relPath.split(path.sep);
    if (parts[0] === 'etc' && parts[parts.length - 1] === 'events.xml') {
      const area = parts.length === 2 ? 'global' : parts[1];
      return { file: filePath, area, module: mod.name };
    }
  }
  return undefined;
}

/**
 * Derive the system.xml parse context for a file.
 * Handles etc/adminhtml/system.xml and include partials under etc/adminhtml/system/.
 * Returns undefined if the file is not a system.xml within a known module.
 */
export function deriveSystemXmlContext(
  filePath: string,
  modules: ModuleInfo[],
): SystemXmlParseContext | undefined {
  if (!filePath.endsWith('.xml')) return undefined;
  const isMainSystemXml = filePath.includes('/etc/adminhtml/') && filePath.endsWith('/system.xml');
  const isIncludePartial = filePath.includes('/etc/adminhtml/system/');
  if (!isMainSystemXml && !isIncludePartial) return undefined;

  for (const mod of modules) {
    // Use mod.path + '/' to avoid prefix collisions (e.g. Catalog vs CatalogRule).
    // Other derive* functions are safe because they validate path.relative() structure,
    // but this one returns immediately on match.
    if (filePath.startsWith(mod.path + '/')) {
      return { file: filePath, module: mod.name };
    }
  }
  return undefined;
}

/**
 * Derive the webapi.xml parse context for a file.
 * Handles etc/webapi.xml (global) and etc/{area}/webapi.xml (scoped).
 * Returns undefined if the file is not a webapi.xml within a known module.
 */
export function deriveWebapiXmlContext(
  filePath: string,
  modules: ModuleInfo[],
): WebapiXmlParseContext | undefined {
  if (!filePath.endsWith('/webapi.xml')) return undefined;

  for (const mod of modules) {
    if (!filePath.startsWith(mod.path)) continue;
    const relPath = path.relative(mod.path, filePath);
    const parts = relPath.split(path.sep);
    if (parts[0] === 'etc' && parts[parts.length - 1] === 'webapi.xml') {
      return { file: filePath, module: mod.name };
    }
  }
  return undefined;
}

/**
 * Discover the acl.xml file for a module, if it exists.
 *
 * Unlike di.xml or events.xml, acl.xml has no area scoping — it only lives
 * at etc/acl.xml (never under etc/frontend/, etc/adminhtml/, etc.).
 */
export function discoverAclXmlFiles(
  modulePath: string,
): { file: string }[] {
  const aclFile = path.join(modulePath, 'etc', 'acl.xml');
  return fileExists(aclFile) ? [{ file: aclFile }] : [];
}

/**
 * Derive the acl.xml parse context for a file.
 * Returns undefined if the file is not an acl.xml within a known module.
 */
export function deriveAclXmlContext(
  filePath: string,
  modules: ModuleInfo[],
): AclXmlParseContext | undefined {
  if (!filePath.endsWith('/acl.xml')) return undefined;

  for (const mod of modules) {
    if (!filePath.startsWith(mod.path)) continue;
    const relPath = path.relative(mod.path, filePath);
    if (relPath === path.join('etc', 'acl.xml')) {
      return { file: filePath, module: mod.name };
    }
  }
  return undefined;
}

/**
 * Discover the menu.xml file for a module, if it exists.
 * menu.xml only lives at etc/adminhtml/menu.xml (no area variants).
 */
export function discoverMenuXmlFiles(
  modulePath: string,
): { file: string }[] {
  const menuFile = path.join(modulePath, 'etc', 'adminhtml', 'menu.xml');
  return fileExists(menuFile) ? [{ file: menuFile }] : [];
}

/**
 * Derive the menu.xml parse context for a file.
 * Returns undefined if the file is not a menu.xml within a known module.
 */
export function deriveMenuXmlContext(
  filePath: string,
  modules: ModuleInfo[],
): MenuXmlParseContext | undefined {
  if (!filePath.endsWith('/menu.xml')) return undefined;

  for (const mod of modules) {
    if (!filePath.startsWith(mod.path)) continue;
    const relPath = path.relative(mod.path, filePath);
    if (relPath === path.join('etc', 'adminhtml', 'menu.xml')) {
      return { file: filePath, module: mod.name };
    }
  }
  return undefined;
}

/**
 * Discover routes.xml files for a module.
 * routes.xml lives at etc/frontend/routes.xml and etc/adminhtml/routes.xml (area-specific only).
 */
export function discoverRoutesXmlFiles(
  modulePath: string,
): { file: string; area: string }[] {
  return discoverModuleXmlFiles(modulePath, 'routes.xml')
    .filter((f) => f.area !== 'global');
}

/**
 * Derive the routes.xml parse context for a file.
 * Returns undefined if the file is not a routes.xml within a known module.
 */
export function deriveRoutesXmlContext(
  filePath: string,
  modules: ModuleInfo[],
): RoutesXmlParseContext | undefined {
  if (!filePath.endsWith('/routes.xml')) return undefined;

  for (const mod of modules) {
    if (!filePath.startsWith(mod.path)) continue;
    const relPath = path.relative(mod.path, filePath);
    const parts = relPath.split(path.sep);
    // Must be etc/{area}/routes.xml (area-specific only)
    if (parts.length === 3 && parts[0] === 'etc' && parts[2] === 'routes.xml') {
      return { file: filePath, module: mod.name, area: parts[1] };
    }
  }
  return undefined;
}

/**
 * Discover db_schema.xml files for a module.
 * db_schema.xml is always global scope — it lives at etc/db_schema.xml only (no area variants).
 */
export function discoverDbSchemaXmlFiles(
  modulePath: string,
): { file: string }[] {
  const file = path.join(modulePath, 'etc', 'db_schema.xml');
  return fileExists(file) ? [{ file }] : [];
}

/**
 * Derive the db_schema.xml parse context for a file.
 * Returns undefined if the file is not a db_schema.xml within a known module.
 */
export function deriveDbSchemaXmlContext(
  filePath: string,
  modules: ModuleInfo[],
): DbSchemaXmlParseContext | undefined {
  if (!filePath.endsWith('/db_schema.xml')) return undefined;

  for (const mod of modules) {
    if (!filePath.startsWith(mod.path)) continue;
    const relPath = path.relative(mod.path, filePath);
    if (relPath === path.join('etc', 'db_schema.xml')) {
      return { file: filePath, module: mod.name };
    }
  }
  return undefined;
}

/**
 * Discover the crontab.xml file for a module.
 * crontab.xml is always global scope — it lives at etc/crontab.xml only (no area variants).
 */
export function discoverCrontabXmlFiles(
  modulePath: string,
): { file: string }[] {
  const file = path.join(modulePath, 'etc', 'crontab.xml');
  return fileExists(file) ? [{ file }] : [];
}

/**
 * Derive the crontab.xml parse context for a file.
 * Returns undefined if the file is not a crontab.xml within a known module.
 */
export function deriveCrontabXmlContext(
  filePath: string,
  modules: ModuleInfo[],
): CrontabXmlParseContext | undefined {
  if (!filePath.endsWith('/crontab.xml')) return undefined;

  for (const mod of modules) {
    if (!filePath.startsWith(mod.path)) continue;
    const relPath = path.relative(mod.path, filePath);
    if (relPath === path.join('etc', 'crontab.xml')) {
      return { file: filePath, module: mod.name };
    }
  }
  return undefined;
}

/**
 * Discover UI component XML files for a module.
 * These live at view/adminhtml/ui_component/*.xml.
 */
export function discoverUiComponentAclFiles(
  modulePath: string,
): { file: string }[] {
  const dir = path.join(modulePath, 'view', 'adminhtml', 'ui_component');
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.xml'))
      .map((f) => ({ file: path.join(dir, f) }));
  } catch {
    return [];
  }
}

/**
 * Derive the UI component ACL parse context for a file.
 * Returns undefined if the file is not a UI component XML within a known module.
 */
export function deriveUiComponentAclContext(
  filePath: string,
  modules: ModuleInfo[],
): UiComponentAclParseContext | undefined {
  if (!filePath.endsWith('.xml')) return undefined;
  if (!filePath.includes('/view/adminhtml/ui_component/')) return undefined;

  for (const mod of modules) {
    // Use mod.path + '/' to avoid prefix collisions (e.g. Catalog vs CatalogRule)
    if (filePath.startsWith(mod.path + '/')) {
      return { file: filePath, module: mod.name };
    }
  }
  return undefined;
}

/**
 * Derive the layout XML context for a file.
 * Layout XML lives in view/{area}/layout/ or view/{area}/page_layout/ directories.
 * Returns undefined if the file is not a layout XML file.
 */
export function deriveLayoutXmlContext(
  filePath: string,
): { file: string } | undefined {
  if (!filePath.endsWith('.xml')) return undefined;
  const dir = path.basename(path.dirname(filePath));
  if (dir !== 'layout' && dir !== 'page_layout') return undefined;
  return { file: filePath };
}

/**
 * Recursively search for registration.php files in subdirectories.
 *
 * Some Composer packages bundle multiple Magento modules in subdirectories
 * (e.g., vendor/mollie/magento2-hyva-compatibility/src/Mollie_HyvaCompatibility/registration.php).
 * These aren't listed in autoload.files, so we need to find them by scanning.
 *
 * Skips vendor/, node_modules/, and Test/ directories to avoid false matches.
 * Appends found paths to the candidates array (avoids duplicates with existing entries).
 */
function findRegistrationFiles(dir: string, maxDepth: number, candidates: string[]): void {
  if (maxDepth <= 0) return;
  const candidateSet = new Set(candidates);

  try {
    const entries = fs.readdirSync(dir);
    for (const entry of entries) {
      // Skip directories that would cause false matches or slow scanning
      if (entry === 'vendor' || entry === 'node_modules' || entry === 'Test' || entry === 'test') continue;
      const fullPath = path.join(dir, entry);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && entry === 'registration.php' && !candidateSet.has(fullPath)) {
          candidates.push(fullPath);
        } else if (stat.isDirectory()) {
          findRegistrationFiles(fullPath, maxDepth - 1, candidates);
        }
      } catch {
        // Skip inaccessible entries
      }
    }
  } catch {
    // Directory unreadable
  }
}

