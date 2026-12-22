import { describe, it, expect } from 'vitest';
import { psr4SearchDirs } from '../../src/utils/psr4SearchDirs';

describe('psr4SearchDirs', () => {
  it('drops directories covered by a parent, at any depth and regardless of trailing slashes', () => {
    expect(psr4SearchDirs([
      { prefix: 'Acme\\Foo\\', path: '/m/app/code/Acme/Foo/' },
      { prefix: 'Acme\\Bar\\Sub\\', path: '/m/app/code/Acme/Bar/Sub' },
      { prefix: 'Acme\\', path: '/m/app/code/Acme' },
      { prefix: 'Acme\\', path: '/m/app/code/Acme/' },
    ])).toEqual(['/m/app/code/Acme']);
  });

  it('keeps siblings that only share a name prefix', () => {
    expect(psr4SearchDirs([
      { prefix: 'A\\', path: '/m/vendor/acme/module' },
      { prefix: 'B\\', path: '/m/vendor/acme/module-extra' },
    ])).toEqual(['/m/vendor/acme/module', '/m/vendor/acme/module-extra']);
  });
});
