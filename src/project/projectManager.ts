/**
 * Manages per-project state for the LSP.
 *
 * A single LSP server instance can serve files from multiple Magento projects simultaneously
 * (e.g., different workspace folders or files opened from different project roots). Each
 * project gets its own isolated ProjectContext with its own index, cache, module list, etc.
 *
 * Projects are initialized lazily: the first time a file from a new Magento root is opened,
 * the ProjectManager detects the root, parses config.php, discovers all di.xml files,
 * and builds the index. Subsequent files from the same root reuse the existing context.
 */

import { detectMagentoRoot } from './detector';
import {
  resolveActiveModules,
  discoverDiXmlFiles,
  discoverEventsXmlFiles,
  discoverWebapiXmlFiles,
  discoverAclXmlFiles,
  discoverMenuXmlFiles,
  discoverUiComponentAclFiles,
  discoverRoutesXmlFiles,
  discoverDbSchemaXmlFiles,
  discoverCrontabXmlFiles,
} from './moduleResolver';
import { buildPsr4Map } from './composerAutoload';
import { ThemeResolver } from './themeResolver';
import { DiIndex } from '../index/diIndex';
import { EventsIndex } from '../index/eventsIndex';
import { LayoutIndex } from '../index/layoutIndex';
import { IndexCache, CacheSectionKey } from '../cache/indexCache';
import { parseDiXml } from '../indexer/diXmlParser';
import { parseEventsXml } from '../indexer/eventsXmlParser';
import { parseLayoutXml } from '../indexer/layoutXmlParser';
import { PluginMethodIndex } from '../index/pluginMethodIndex';
import { MagicMethodIndex } from '../index/magicMethodIndex';
import { CompatModuleIndex } from '../index/compatModuleIndex';
import { SystemConfigIndex } from '../index/systemConfigIndex';
import { WebapiIndex } from '../index/webapiIndex';
import { AclIndex } from '../index/aclIndex';
import { MenuIndex } from '../index/menuIndex';
import { UiComponentAclIndex } from '../index/uiComponentAclIndex';
import { RoutesIndex } from '../index/routesIndex';
import { DbSchemaIndex } from '../index/dbSchemaIndex';
import { CrontabIndex } from '../index/crontabIndex';
import { parseCompatModuleRegistrations } from '../indexer/compatModuleParser';
import { parseSystemXml } from '../indexer/systemXmlParser';
import { parseWebapiXml } from '../indexer/webapiXmlParser';
import { parseAclXml } from '../indexer/aclXmlParser';
import { parseMenuXml } from '../indexer/menuXmlParser';
import { parseUiComponentAcl } from '../indexer/uiComponentAclParser';
import { parseRoutesXml } from '../indexer/routesXmlParser';
import { parseDbSchemaXml } from '../indexer/dbSchemaXmlParser';
import { parseCrontabXml } from '../indexer/crontabXmlParser';
import { ModuleInfo, Psr4Map } from '../indexer/types';
import { fileExists } from '../utils/fsHelpers';
import { clearHyvaModulePathsCache } from '../validation/phtmlValidator';
import { yieldToEventLoop } from '../utils/async';
import { SymbolIndex } from '../index/symbolIndex';
import { SymbolMatcher } from '../matching/types';
import { createSegmentMatcher } from '../matching/segmentMatcher';
import { createFuzzyMatcher } from '../matching/fuzzyMatcher';
import { getEffectiveCompletionMatcher } from '../settings';
import { computeCharMask, segmentizeFqcn, segmentizeTemplateId } from '../matching/segmentation';
import { scanPhpClassesAsync } from '../indexer/phpClassScanner';
import { scanAllTemplates } from '../indexer/templateScanner';
import { SymbolsCache, computePsr4Hash, computeTemplateSourceHash } from '../cache/symbolsCache';
import * as fs from 'fs';
import * as path from 'path';

/** All in-memory indexes for a Magento project, grouped for cleaner access. */
export interface ProjectIndexes {
  di: DiIndex;
  pluginMethod: PluginMethodIndex;
  magicMethod: MagicMethodIndex;
  events: EventsIndex;
  layout: LayoutIndex;
  compatModule: CompatModuleIndex;
  systemConfig: SystemConfigIndex;
  webapi: WebapiIndex;
  acl: AclIndex;
  menu: MenuIndex;
  uiComponentAcl: UiComponentAclIndex;
  routes: RoutesIndex;
  dbSchema: DbSchemaIndex;
  crontab: CrontabIndex;
}

/** All the state associated with a single Magento project. */
export interface ProjectContext {
  /** Absolute path to the Magento root directory. */
  root: string;
  /** Active modules from config.php, in load order. */
  modules: ModuleInfo[];
  /** PSR-4 namespace-to-path mappings for resolving FQCNs to PHP files. */
  psr4Map: Psr4Map;
  /** All in-memory indexes for this project. */
  indexes: ProjectIndexes;
  /** Theme discovery and template fallback resolution. */
  themeResolver: ThemeResolver;
  /** Disk cache for this project's parse results. */
  cache: IndexCache;
  /** Full PHP class and template index for completion. */
  symbolIndex: SymbolIndex;
  /** Matcher used for segment-boundary matching against the symbol index. */
  symbolMatcher: SymbolMatcher;
  /** Disk cache for the symbol index (separate from XML cache). */
  symbolsCache: SymbolsCache;
  /** True once the initial indexing pass is complete. */
  indexingComplete: boolean;
}

/** Callback interface for reporting indexing progress to the LSP client (editor). */
export interface ProgressCallback {
  onBegin(): void;
  onProgress(current: number, total: number, file: string): void;
  onEnd(): void;
}

/**
 * Generic helper for the "stat → cache check → parse → index update → cache set" loop.
 *
 * Each XML index type follows the same lifecycle during project initialization:
 *   1. Check if the file has a valid cache entry (matching mtimeMs)
 *   2. If cached, feed the cached result directly to the index
 *   3. If not cached, read + parse the file, feed result to index, and update the cache
 *   4. After all files, prune stale cache entries
 *
 * The caller prepares the file list (with parse contexts) and provides callbacks for
 * how to add results to the specific index type.
 */

async function indexXmlFiles<TCtx, TResult>(
  files: { file: string; context: TCtx }[],
  cache: IndexCache,
  section: CacheSectionKey,
  parse: (content: string, ctx: TCtx) => TResult,
  addToIndex: (file: string, result: TResult) => void,
): Promise<void> {
  for (let i = 0; i < files.length; i++) {
    const { file, context } = files[i];
    try {
      const stat = await fs.promises.stat(file);
      const cached = cache.getEntry<TResult & { mtimeMs: number }>(section, file, stat.mtimeMs);
      if (cached) {
        addToIndex(file, cached);
      } else {
        const content = await fs.promises.readFile(file, 'utf-8');
        const result = parse(content, context);
        addToIndex(file, result);
        cache.setEntry(section, file, { mtimeMs: stat.mtimeMs, ...result as Record<string, unknown> });
      }
    } catch {
      // Skip unreadable files
    }
    // Yield every 50 files to let the event loop process incoming LSP requests
    if (i % 50 === 49) await yieldToEventLoop();
  }
  cache.pruneEntries(section, new Set(files.map((f) => f.file)));
}

export class ProjectManager {
  /** Keyed by Magento root path. */
  private projects = new Map<string, ProjectContext>();
  /** In-flight initialization promises, keyed by root path. Prevents duplicate indexing. */
  private initializing = new Map<string, Promise<ProjectContext>>();
  /** Cache: directory path → detected Magento root (null = no root found). */
  private rootCache = new Map<string, string | null>();

  /**
   * Cached wrapper around detectMagentoRoot. Once a directory is resolved, the result
   * is cached for that directory and all intermediate ancestors up to the root.
   * This avoids repeated fs.accessSync walks on every LSP request.
   */
  private cachedDetectRoot(dir: string): string | undefined {
    const cached = this.rootCache.get(dir);
    if (cached !== undefined) return cached ?? undefined;

    const root = detectMagentoRoot(dir);
    if (root) {
      // Cache the queried dir and every intermediate directory up to the root
      let current = dir;
      while (current !== root && current !== path.dirname(current)) {
        this.rootCache.set(current, root);
        current = path.dirname(current);
      }
      this.rootCache.set(root, root);
    } else {
      this.rootCache.set(dir, null);
    }
    return root;
  }

  /**
   * Look up the project for a given file. Returns undefined if the file is not within
   * any known Magento project, or if the project hasn't been initialized yet.
   * This is a synchronous lookup — it does NOT trigger initialization.
   */
  getProjectForFile(filePath: string): ProjectContext | undefined {
    const root = this.cachedDetectRoot(path.dirname(filePath));
    if (!root) return undefined;
    return this.projects.get(root);
  }

  /**
   * Ensure a project is initialized for the given file path.
   * If this is the first time we've seen this Magento root, performs full initialization
   * (discover modules, parse di.xml files, build index). Otherwise returns the existing context.
   *
   * If initialization is already in progress for this root (e.g., triggered by opening
   * another file from the same project), the existing promise is returned to avoid
   * duplicate indexing passes.
   */
  async ensureProject(
    filePath: string,
    progress?: ProgressCallback,
  ): Promise<ProjectContext | undefined> {
    let isDir = false;
    try {
      isDir = fs.statSync(filePath).isDirectory();
    } catch {
      // File doesn't exist on disk yet (e.g., new unsaved buffer) — that's fine,
      // use its parent directory for root detection.
    }
    const root = this.cachedDetectRoot(isDir ? filePath : path.dirname(filePath));
    if (!root) return undefined;

    const existing = this.projects.get(root);
    if (existing) return existing;

    const inflight = this.initializing.get(root);
    if (inflight) return inflight;

    const promise = this.initializeProject(root, progress);
    this.initializing.set(root, promise);
    try {
      const project = await promise;
      this.projects.set(root, project);
      return project;
    } finally {
      this.initializing.delete(root);
    }
  }

  /**
   * Full project initialization:
   *   1. Parse config.php for active modules and their load order
   *   2. Build PSR-4 map from composer's installed.json + root composer.json + app/code
   *   3. Load the disk cache (if available)
   *   4. Discover and index all XML file types (using cache where possible)
   *   5. Save the updated cache
   */
  private async initializeProject(
    root: string,
    progress?: ProgressCallback,
  ): Promise<ProjectContext> {
    const t0 = Date.now();

    const modules = resolveActiveModules(root);
    const psr4Map = buildPsr4Map(root);

    const index = new DiIndex();
    const cache = new IndexCache(root);
    cache.load();

    // --- Index di.xml files (special: batch mode + progress reporting) ---
    const diXmlFiles: { file: string; context: { file: string; area: string; module: string; moduleOrder: number } }[] = [];

    const rootDiXml = path.join(root, 'app', 'etc', 'di.xml');
    if (fileExists(rootDiXml)) {
      diXmlFiles.push({ file: rootDiXml, context: { file: rootDiXml, area: 'global', module: '__root__', moduleOrder: -1 } });
    }

    for (const mod of modules) {
      for (const f of discoverDiXmlFiles(mod.path)) {
        diXmlFiles.push({ file: f.file, context: { file: f.file, area: f.area, module: mod.name, moduleOrder: mod.order } });
      }
    }

    progress?.onBegin();

    index.beginBatch();
    try {
      for (let i = 0; i < diXmlFiles.length; i++) {
        const { file, context } = diXmlFiles[i];
        progress?.onProgress(i + 1, diXmlFiles.length, file);
        try {
          const stat = await fs.promises.stat(file);
          const cached = cache.getDiEntry(file, stat.mtimeMs);
          if (cached) {
            index.addFile(file, cached.references, cached.virtualTypes);
          } else {
            const content = await fs.promises.readFile(file, 'utf-8');
            const result = parseDiXml(content, context);
            index.addFile(file, result.references, result.virtualTypes);
            cache.setDiEntry(file, stat.mtimeMs, result.references, result.virtualTypes);
          }
        } catch {
          // Skip files that can't be read
        }
        if (i % 50 === 49) await yieldToEventLoop();
      }
    } finally {
      index.endBatch();
    }
    cache.pruneDiFiles(new Set(diXmlFiles.map((f) => f.file)));

    // --- Index events.xml files ---
    const eventsIndex = new EventsIndex();
    const eventsFiles: { file: string; context: { file: string; area: string; module: string } }[] = [];
    for (const mod of modules) {
      for (const f of discoverEventsXmlFiles(mod.path)) {
        eventsFiles.push({ file: f.file, context: { file: f.file, area: f.area, module: mod.name } });
      }
    }
    await indexXmlFiles(eventsFiles, cache, 'eventsFiles', parseEventsXml,
      (file, r) => eventsIndex.addFile(file, r.events, r.observers));

    // --- Index system.xml files ---
    const systemConfigIndex = new SystemConfigIndex();
    const systemFiles: { file: string; context: { file: string; module: string } }[] = [];
    for (const mod of modules) {
      const mainFile = path.join(mod.path, 'etc', 'adminhtml', 'system.xml');
      const systemDir = path.join(mod.path, 'etc', 'adminhtml', 'system');
      const filesToIndex = [
        ...(fileExists(mainFile) ? [mainFile] : []),
        ...await listXmlFilesRecursive(systemDir),
      ];
      for (const xmlFile of filesToIndex) {
        systemFiles.push({ file: xmlFile, context: { file: xmlFile, module: mod.name } });
      }
    }
    await indexXmlFiles(systemFiles, cache, 'systemConfigFiles', parseSystemXml,
      (file, r) => systemConfigIndex.addFile(file, r.references));

    // --- Index webapi.xml files ---
    const webapiIndex = new WebapiIndex();
    const webapiFiles: { file: string; context: { file: string; module: string } }[] = [];
    for (const mod of modules) {
      for (const f of discoverWebapiXmlFiles(mod.path)) {
        webapiFiles.push({ file: f.file, context: { file: f.file, module: mod.name } });
      }
    }
    await indexXmlFiles(webapiFiles, cache, 'webapiFiles', parseWebapiXml,
      (file, r) => webapiIndex.addFile(file, r.references));

    // --- Index acl.xml files ---
    const aclIndex = new AclIndex();
    const aclFiles: { file: string; context: { file: string; module: string } }[] = [];
    for (const mod of modules) {
      for (const f of discoverAclXmlFiles(mod.path)) {
        aclFiles.push({ file: f.file, context: { file: f.file, module: mod.name } });
      }
    }
    await indexXmlFiles(aclFiles, cache, 'aclFiles', parseAclXml,
      (file, r) => aclIndex.addFile(file, r.resources));

    // --- Index menu.xml files ---
    const menuIndex = new MenuIndex();
    const menuFiles: { file: string; context: { file: string; module: string } }[] = [];
    for (const mod of modules) {
      for (const f of discoverMenuXmlFiles(mod.path)) {
        menuFiles.push({ file: f.file, context: { file: f.file, module: mod.name } });
      }
    }
    await indexXmlFiles(menuFiles, cache, 'menuFiles', parseMenuXml,
      (file, r) => menuIndex.addFile(file, r.references));

    // --- Index UI component aclResource files ---
    const uiComponentAclIndex = new UiComponentAclIndex();
    const uiFiles: { file: string; context: { file: string; module: string } }[] = [];
    for (const mod of modules) {
      for (const f of discoverUiComponentAclFiles(mod.path)) {
        uiFiles.push({ file: f.file, context: { file: f.file, module: mod.name } });
      }
    }
    await indexXmlFiles(uiFiles, cache, 'uiComponentAclFiles', parseUiComponentAcl,
      (file, r) => uiComponentAclIndex.addFile(file, r.references));

    // --- Index routes.xml files ---
    const routesIndex = new RoutesIndex();
    const routesFiles: { file: string; context: { file: string; module: string; area: string } }[] = [];
    for (const mod of modules) {
      for (const f of discoverRoutesXmlFiles(mod.path)) {
        routesFiles.push({ file: f.file, context: { file: f.file, module: mod.name, area: f.area } });
      }
    }
    await indexXmlFiles(routesFiles, cache, 'routesFiles', parseRoutesXml,
      (file, r) => routesIndex.addFile(file, r.references));

    // --- Index db_schema.xml files ---
    const dbSchemaIndex = new DbSchemaIndex();
    const dbSchemaFiles: { file: string; context: { file: string; module: string } }[] = [];
    for (const mod of modules) {
      for (const f of discoverDbSchemaXmlFiles(mod.path)) {
        dbSchemaFiles.push({ file: f.file, context: { file: f.file, module: mod.name } });
      }
    }
    await indexXmlFiles(dbSchemaFiles, cache, 'dbSchemaFiles', parseDbSchemaXml,
      (file, r) => dbSchemaIndex.addFile(file, r.references));

    // --- Index crontab.xml files ---
    const crontabIndex = new CrontabIndex();
    const crontabFiles: { file: string; context: { file: string; module: string } }[] = [];
    for (const mod of modules) {
      for (const f of discoverCrontabXmlFiles(mod.path)) {
        crontabFiles.push({ file: f.file, context: { file: f.file, module: mod.name } });
      }
    }
    await indexXmlFiles(crontabFiles, cache, 'crontabFiles', parseCrontabXml,
      (file, r) => crontabIndex.addFile(file, r.references));

    // --- Discover themes and index layout XML files ---
    const themeResolver = new ThemeResolver();
    themeResolver.discover(root);

    const layoutIndex = new LayoutIndex();
    const layoutFiles: { file: string; context: string }[] = [];

    for (const mod of modules) {
      for (const subdir of ['layout', 'page_layout']) {
        for (const area of ['frontend', 'adminhtml', 'base']) {
          for (const xmlFile of await listXmlFiles(path.join(mod.path, 'view', area, subdir))) {
            layoutFiles.push({ file: xmlFile, context: xmlFile });
          }
        }
      }
    }
    for (const theme of themeResolver.getAllThemes()) {
      try {
        const entries = await fs.promises.readdir(theme.path);
        for (const entry of entries) {
          if (!entry.includes('_')) continue;
          for (const subdir of ['layout', 'page_layout']) {
            for (const xmlFile of await listXmlFiles(path.join(theme.path, entry, subdir))) {
              layoutFiles.push({ file: xmlFile, context: xmlFile });
            }
          }
        }
      } catch {
        // Theme dir unreadable
      }
    }
    await indexXmlFiles(layoutFiles, cache, 'layoutFiles',
      (content, filePath) => parseLayoutXml(content, filePath),
      (file, r) => layoutIndex.addFile(file, r.references));

    // --- Discover Hyvä compat module registrations ---
    const compatModuleIndex = new CompatModuleIndex();
    for (const mod of modules) {
      const frontendDiXml = path.join(mod.path, 'etc', 'frontend', 'di.xml');
      try {
        const content = await fs.promises.readFile(frontendDiXml, 'utf-8');
        const mappings = parseCompatModuleRegistrations(content);
        for (const mapping of mappings) {
          const compatMod = modules.find((m) => m.name === mapping.compatModule);
          if (compatMod) {
            compatModuleIndex.addMapping(mapping.originalModule, mapping.compatModule, compatMod.path);
          }
        }
      } catch {
        // No frontend/di.xml or unreadable — skip
      }
    }

    // Build the plugin method index
    const pluginMethodIndex = new PluginMethodIndex();
    await pluginMethodIndex.build(index, psr4Map);

    // Save cache once (covers all indexed XML types)
    cache.save();

    const totalFiles = diXmlFiles.length + eventsFiles.length + systemFiles.length
      + webapiFiles.length + aclFiles.length + menuFiles.length
      + uiFiles.length + routesFiles.length + dbSchemaFiles.length + crontabFiles.length
      + layoutFiles.length;
    process.stderr.write(
      `[magento2-lsp] Indexed ${modules.length} modules, ${totalFiles} XML files in ${Date.now() - t0}ms\n`,
    );

    progress?.onEnd();

    // Create the symbol index (empty for now — populated in the background)
    const symbolIndex = new SymbolIndex();
    const symbolMatcher = getEffectiveCompletionMatcher() === 'fuzzy'
      ? createFuzzyMatcher()
      : createSegmentMatcher();
    const symbolsCache = new SymbolsCache(root);

    const project: ProjectContext = {
      root,
      modules,
      psr4Map,
      indexes: {
        di: index,
        pluginMethod: pluginMethodIndex,
        magicMethod: new MagicMethodIndex(),
        events: eventsIndex,
        layout: layoutIndex,
        compatModule: compatModuleIndex,
        systemConfig: systemConfigIndex,
        webapi: webapiIndex,
        acl: aclIndex,
        menu: menuIndex,
        uiComponentAcl: uiComponentAclIndex,
        routes: routesIndex,
        dbSchema: dbSchemaIndex,
        crontab: crontabIndex,
      },
      themeResolver,
      cache,
      symbolIndex,
      symbolMatcher,
      symbolsCache,
      indexingComplete: true,
    };

    // Scan PHP classes and templates in the background so XML-based
    // features are available immediately while the symbol index populates.
    this.buildSymbolIndexAsync(project).catch((err) => {
      process.stderr.write(`[magento2-lsp] Symbol indexing error: ${err}\n`);
    });

    return project;
  }

  getProject(root: string): ProjectContext | undefined {
    return this.projects.get(root);
  }

  getAllProjects(): ProjectContext[] {
    return Array.from(this.projects.values());
  }

  removeProject(root: string): void {
    this.projects.delete(root);
    clearHyvaModulePathsCache(root);
    for (const [dir, cachedRoot] of this.rootCache) {
      if (cachedRoot === root) {
        this.rootCache.delete(dir);
      }
    }
  }

  /**
   * Build the PHP class and template symbol index in the background.
   *
   * This runs after initializeProject() returns so that XML-based features
   * (definition, references, hover, XML completions) are available immediately.
   * Class/template completions will return empty results until this finishes.
   */
  private async buildSymbolIndexAsync(project: ProjectContext): Promise<void> {
    const t0 = Date.now();
    project.symbolsCache.load();

    // Scan PHP classes (use cache if PSR-4 map hasn't changed)
    const psr4Hash = computePsr4Hash(project.psr4Map);
    const cachedFqcns = project.symbolsCache.getClasses(psr4Hash);
    if (cachedFqcns) {
      project.symbolIndex.setClasses(cachedFqcns.map(fqcn => ({
        value: fqcn,
        segments: segmentizeFqcn(fqcn),
        charMask: computeCharMask(fqcn),
      })));
    } else {
      const classEntries = await scanPhpClassesAsync(project.psr4Map);
      project.symbolIndex.setClasses(classEntries);
      project.symbolsCache.setClasses(psr4Hash, classEntries.map(e => e.value));
    }

    // Scan templates (use cache if module/theme paths haven't changed)
    const allThemes = project.themeResolver.getAllThemes();
    const templateHash = computeTemplateSourceHash(
      project.modules.map(m => m.path),
      allThemes.map(t => t.path),
    );
    const cachedTemplates = project.symbolsCache.getTemplates(templateHash);
    if (cachedTemplates) {
      project.symbolIndex.setTemplates(cachedTemplates.map(t => {
        const seg = segmentizeTemplateId(t.value);
        return {
          ...t,
          moduleSegments: seg.moduleSegments,
          pathSegments: seg.pathSegments,
          charMask: computeCharMask(t.value),
        };
      }));
    } else {
      const templateEntries = scanAllTemplates(project.modules, allThemes);
      project.symbolIndex.setTemplates(templateEntries);
      project.symbolsCache.setTemplates(templateHash, templateEntries.map(e => ({
        value: e.value,
        area: e.area,
        filePath: e.filePath,
      })));
    }

    project.symbolsCache.save();

    process.stderr.write(
      `[magento2-lsp] Symbol index: ${project.symbolIndex.getClassCount()} PHP classes, `
      + `${project.symbolIndex.getTemplateCount()} templates in ${Date.now() - t0}ms\n`,
    );
  }
}

/** List all .xml files in a directory (non-recursive). Returns empty array if dir doesn't exist. */
async function listXmlFiles(dir: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(dir);
    return entries
      .filter((f) => f.endsWith('.xml'))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

/** List all .xml files in a directory recursively. Returns empty array if dir doesn't exist. */
async function listXmlFilesRecursive(dir: string): Promise<string[]> {
  const results: string[] = [];
  try {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...await listXmlFilesRecursive(fullPath));
      } else if (entry.name.endsWith('.xml')) {
        results.push(fullPath);
      }
    }
  } catch {
    // Directory doesn't exist or is unreadable
  }
  return results;
}
