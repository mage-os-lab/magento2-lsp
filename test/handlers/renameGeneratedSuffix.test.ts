import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { URI } from 'vscode-uri';
import { handlePrepareRename, handleRename } from '../../src/handlers/rename';
import { ProjectManager, ProjectContext } from '../../src/project/projectManager';

/**
 * Real classes can have names that end in a generated suffix. Here WidgetFactory and
 * WidgetConverter are files and there is no Widget class, like FlyweightFactory in
 * Magento\Framework\View\Design\Theme.
 */
const FILES: Record<string, string> = {
  'app/etc/di.xml': '<config/>',
  'app/etc/config.php': "<?php\nreturn ['modules' => ['Acme_Shop' => 1]];\n",
  'app/code/Acme/Shop/Model/WidgetFactory.php': '<?php\nnamespace Acme\\Shop\\Model;\nclass WidgetFactory {}\n',
  'app/code/Acme/Shop/Model/WidgetConverter.php': '<?php\nnamespace Acme\\Shop\\Model;\nclass WidgetConverter {}\n',
  'app/code/Acme/Shop/etc/di.xml': `<config xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <type name="Acme\\Shop\\Model\\WidgetFactory">
        <arguments>
            <argument name="self" xsi:type="object">Acme\\Shop\\Model\\WidgetFactory\\Proxy</argument>
            <argument name="other" xsi:type="object">Acme\\Shop\\Model\\WidgetConverter</argument>
        </arguments>
    </type>
</config>
`,
  'app/code/Acme/Shop/etc/events.xml': `<config>
    <event name="acme_event">
        <observer name="acme" instance="Acme\\Shop\\Model\\WidgetConverter"/>
    </event>
</config>
`,
  'app/code/Acme/Shop/etc/adminhtml/system.xml': `<config>
    <system>
        <section id="acme">
            <group id="general">
                <field id="mode">
                    <source_model>Acme\\Shop\\Model\\WidgetConverter</source_model>
                </field>
            </group>
        </section>
    </system>
</config>
`,
  'app/code/Acme/Shop/view/frontend/layout/default.xml': `<page>
    <body>
        <block class="Acme\\Shop\\Model\\WidgetConverter" name="acme.widget"/>
    </body>
</page>
`,
};

describe('rename of real classes named like generated ones', () => {
  let root: string;
  let project: ProjectContext;

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rename-suffix-')));
    for (const [rel, content] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
    }
    project = (await new ProjectManager().ensureProject(root))!;
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** Request parameters with the cursor on the first occurrence of `text` in the file. */
  function at(rel: string, text: string) {
    const lines = FILES[rel].split('\n');
    const line = lines.findIndex((l) => l.includes(text));
    return {
      textDocument: { uri: URI.file(path.join(root, rel)).toString() },
      position: { line, character: lines[line].indexOf(text) + 1 },
    };
  }

  it.each([
    'app/code/Acme/Shop/etc/di.xml',
    'app/code/Acme/Shop/etc/events.xml',
    'app/code/Acme/Shop/etc/adminhtml/system.xml',
    'app/code/Acme/Shop/view/frontend/layout/default.xml',
  ])('offers the real class in %s', (rel) => {
    const result = handlePrepareRename(at(rel, 'Acme\\Shop\\Model\\WidgetConverter'), () => project);
    expect(result?.placeholder).toBe('Acme\\Shop\\Model\\WidgetConverter');
  });

  it('renames the real Factory and its Proxy from the Proxy reference', async () => {
    const position = at('app/code/Acme/Shop/etc/di.xml', 'Acme\\Shop\\Model\\WidgetFactory\\Proxy');
    expect(handlePrepareRename(position, () => project)?.placeholder).toBe('Acme\\Shop\\Model\\WidgetFactory');

    const result = await handleRename({ ...position, newName: 'Acme\\Shop\\Model\\GadgetFactory' }, () => project);
    const texts = Object.values(result?.changes ?? {}).flat().map((edit) => edit.newText).sort();
    expect(texts).toEqual(['Acme\\Shop\\Model\\GadgetFactory', 'Acme\\Shop\\Model\\GadgetFactory\\Proxy']);
  });
});
