import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { URI } from 'vscode-uri';
import { handleReferences } from '../../src/handlers/references';
import { handleRename } from '../../src/handlers/rename';
import { ProjectManager, ProjectContext } from '../../src/project/projectManager';

// The root composer.json maps Acme\ to app/code/Acme/, which contains the app/code module Acme_Foo.
const FILES: Record<string, string> = {
  'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'Acme\\': 'app/code/Acme/' } } }),
  'app/etc/di.xml': '<?xml version="1.0"?>\n<config/>\n',
  'app/etc/config.php': "<?php\nreturn ['modules' => ['Acme_Foo' => 1]];\n",
  'app/code/Acme/Foo/registration.php':
    "<?php\n\\Magento\\Framework\\Component\\ComponentRegistrar::register(\n" +
    "    \\Magento\\Framework\\Component\\ComponentRegistrar::MODULE,\n    'Acme_Foo',\n    __DIR__\n);\n",
  'app/code/Acme/Foo/etc/acl.xml':
    '<?xml version="1.0"?>\n<config><acl><resources>\n<resource id="Acme_Foo::items" title="Items"/>\n</resources></acl></config>\n',
  'app/code/Acme/Foo/etc/adminhtml/system.xml':
    '<?xml version="1.0"?>\n<config><system>\n<section id="acme">\n<group id="general">\n<field id="active"/>\n' +
    '</group>\n</section>\n</system></config>\n',
  'app/code/Acme/Foo/Model/Foo.php':
    "<?php\nnamespace Acme\\Foo\\Model;\nclass Foo\n{\n    const ADMIN_RESOURCE = 'Acme_Foo::items';\n" +
    "    public function isActive() { return $this->scopeConfig->getValue('acme/general/active'); }\n}\n",
};

describe('root PSR-4 mapping that contains an app/code module', () => {
  let root: string;
  let project: ProjectContext;

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'psr4-overlap-')));
    for (const [rel, content] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
    }
    project = (await new ProjectManager().ensureProject(root))!;
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  /** Position params for the first occurrence of `needle` in a file. */
  function at(rel: string, needle: string) {
    const lines = FILES[rel].split('\n');
    const line = lines.findIndex((l) => l.includes(needle));
    return {
      textDocument: { uri: URI.file(path.join(root, rel)).toString() },
      position: { line, character: lines[line].indexOf(needle) },
    };
  }

  const phpUri = () => URI.file(path.join(root, 'app/code/Acme/Foo/Model/Foo.php')).toString();

  it.each([
    ['ACL resource', 'app/code/Acme/Foo/etc/acl.xml', 'Acme_Foo::items', 'Acme_Foo::entries', 'Acme_Foo::entries'],
    ['config field', 'app/code/Acme/Foo/etc/adminhtml/system.xml', 'active', 'enabled', 'acme/general/enabled'],
    ['config group', 'app/code/Acme/Foo/etc/adminhtml/system.xml', 'general', 'main', 'acme/main/active'],
  ])('renames each PHP usage of the %s once', async (_kind, file, needle, newName, expected) => {
    const result = await handleRename({ ...at(file, needle), newName }, () => project);
    expect(result!.changes![phpUri()].map((e) => e.newText)).toEqual([expected]);
  });

  it.each([
    ['ACL resource', 'app/code/Acme/Foo/etc/acl.xml', 'Acme_Foo::items'],
    ['config field', 'app/code/Acme/Foo/etc/adminhtml/system.xml', 'active'],
  ])('returns each PHP usage of the %s once as a reference', async (_kind, file, needle) => {
    const refs = await handleReferences(
      { ...at(file, needle), context: { includeDeclaration: true } }, () => project,
    );
    expect(refs!.filter((r) => r.uri === phpUri())).toHaveLength(1);
  });
});
