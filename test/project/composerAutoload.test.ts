import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildPsr4Map } from '../../src/project/composerAutoload';
import { resolveClassFile, resolveExpectedClassPath } from '../../src/indexer/phpClassLocator';

const FIXTURE_ROOT = path.resolve(__dirname, '../fixtures/magento-root');

describe('buildPsr4Map', () => {
  it('builds PSR-4 map from installed.json', () => {
    const map = buildPsr4Map(FIXTURE_ROOT);
    const testFooEntry = map.find((e) => e.prefix === 'Test\\Foo\\');
    expect(testFooEntry).toBeDefined();
    expect(testFooEntry!.path).toContain(
      path.join('vendor', 'test', 'module-foo'),
    );
  });

  it('includes app/code modules by convention', () => {
    const map = buildPsr4Map(FIXTURE_ROOT);
    const customBarEntry = map.find((e) => e.prefix === 'Custom\\Bar\\');
    expect(customBarEntry).toBeDefined();
    expect(customBarEntry!.path).toContain(
      path.join('app', 'code', 'Custom', 'Bar'),
    );
  });

  it('sorts by prefix length descending (longest first)', () => {
    const map = buildPsr4Map(FIXTURE_ROOT);
    for (let i = 1; i < map.length; i++) {
      expect(map[i - 1].prefix.length).toBeGreaterThanOrEqual(
        map[i].prefix.length,
      );
    }
  });

  describe('root composer.json', () => {
    function makeRoot(files: Record<string, string>): string {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'psr4-root-')));
      for (const [rel, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), content);
      }
      return root;
    }

    it('resolves classes mapped only by the root autoload.psr-4', () => {
      const root = makeRoot({
        'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'Magento\\Framework\\': 'lib/internal/Magento/Framework/' } } }),
        'lib/internal/Magento/Framework/MessageQueue/Lock/WriterInterface.php': '<?php',
      });
      try {
        expect(resolveClassFile('Magento\\Framework\\MessageQueue\\Lock\\WriterInterface', buildPsr4Map(root)))
          .toBe(path.join(root, 'lib/internal/Magento/Framework/MessageQueue/Lock/WriterInterface.php'));
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('keeps an installed package first when the root maps the same prefix', () => {
      const root = makeRoot({
        'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'Magento\\Framework\\': 'lib/internal/Magento/Framework/' } } }),
        'vendor/composer/installed.json': JSON.stringify({ packages: [{
          name: 'magento/framework', type: 'magento2-library', 'install-path': '../magento/framework',
          autoload: { 'psr-4': { 'Magento\\Framework\\': '' } },
        }] }),
        'vendor/magento/framework/App/Http.php': '<?php',
      });
      try {
        expect(resolveExpectedClassPath('Magento\\Framework\\App\\NewClass', buildPsr4Map(root)))
          .toBe(path.join(root, 'vendor/magento/framework/App/NewClass.php'));
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('resolves classes through an empty fallback prefix', () => {
      const root = makeRoot({
        'composer.json': JSON.stringify({ autoload: { 'psr-4': { '': 'src/' } } }),
        'src/Acme/Tool.php': '<?php',
      });
      try {
        expect(resolveClassFile('Acme\\Tool', buildPsr4Map(root))).toBe(path.join(root, 'src/Acme/Tool.php'));
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('does not create classes through an empty fallback prefix', () => {
      const root = makeRoot({
        'vendor/composer/installed.json': JSON.stringify({ packages: [{
          name: 'x/y', type: 'library', 'install-path': '../x/y', autoload: { 'psr-4': { '': 'src/' } },
        }] }),
        'vendor/x/y/src/Acme/Tool.php': '<?php',
      });
      try {
        const map = buildPsr4Map(root);
        expect(resolveClassFile('Acme\\Tool', map)).toBe(path.join(root, 'vendor/x/y/src/Acme/Tool.php'));
        expect(resolveExpectedClassPath('Hyva\\Themee\\Foo', map)).toBeUndefined();
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('skips directory values that are not strings', () => {
      const root = makeRoot({
        'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'Broken\\': null, 'Acme\\': 'src/' } } }),
      });
      try {
        expect(buildPsr4Map(root).map((e) => e.prefix)).toEqual(['Acme\\']);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('ignores a root composer.json that is not valid JSON', () => {
      const root = makeRoot({ 'composer.json': '{ not json' });
      try {
        expect(buildPsr4Map(root)).toEqual([]);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });
});
