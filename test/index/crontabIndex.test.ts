import { describe, it, expect } from 'vitest';
import { CrontabIndex } from '../../src/index/crontabIndex';
import { CrontabReference } from '../../src/indexer/types';

const FQCN = 'Vendor\\Module\\Cron\\Cleanup';

function makeRef(overrides: Partial<CrontabReference> & { kind: CrontabReference['kind']; value: string }): CrontabReference {
  return {
    fqcn: FQCN,
    jobName: 'vendor_cleanup',
    groupId: 'default',
    file: '/a/etc/crontab.xml',
    line: 0,
    column: 10,
    endColumn: 20,
    module: 'Vendor_Module',
    ...overrides,
  };
}

function jobRefs(file: string, method: string, line = 0): CrontabReference[] {
  return [
    makeRef({ kind: 'job-instance', value: FQCN, file, line, column: 10, endColumn: 20 }),
    makeRef({ kind: 'job-method', value: method, methodName: method, file, line, column: 30, endColumn: 37 }),
  ];
}

describe('CrontabIndex', () => {
  it('returns job-instance references for a class across files', () => {
    const index = new CrontabIndex();
    index.addFile('/a/etc/crontab.xml', jobRefs('/a/etc/crontab.xml', 'execute'));
    index.addFile('/b/etc/crontab.xml', jobRefs('/b/etc/crontab.xml', 'execute'));

    const refs = index.getRefsForFqcn(FQCN);
    expect(refs).toHaveLength(2);
    expect(refs.every((r) => r.kind === 'job-instance')).toBe(true);
  });

  it('returns job-method references for a class and method', () => {
    const index = new CrontabIndex();
    index.addFile('/a/etc/crontab.xml', [
      ...jobRefs('/a/etc/crontab.xml', 'execute', 0),
      ...jobRefs('/a/etc/crontab.xml', 'cleanLogs', 1),
    ]);

    const refs = index.getRefsForMethod(FQCN, 'cleanLogs');
    expect(refs).toHaveLength(1);
    expect(refs[0].kind).toBe('job-method');
    expect(refs[0].line).toBe(1);
    expect(index.getRefsForMethod(FQCN, 'missing')).toEqual([]);
  });

  it('replaceFile drops the old references of that file', () => {
    const index = new CrontabIndex();
    index.addFile('/a/etc/crontab.xml', jobRefs('/a/etc/crontab.xml', 'execute'));
    index.replaceFile('/a/etc/crontab.xml', jobRefs('/a/etc/crontab.xml', 'run'));

    expect(index.getRefsForMethod(FQCN, 'execute')).toEqual([]);
    expect(index.getRefsForMethod(FQCN, 'run')).toHaveLength(1);
    expect(index.getRefsForFqcn(FQCN)).toHaveLength(1);
  });

  it('removeFile clears every lookup for that file', () => {
    const index = new CrontabIndex();
    index.addFile('/a/etc/crontab.xml', jobRefs('/a/etc/crontab.xml', 'execute'));
    index.removeFile('/a/etc/crontab.xml');

    expect(index.getRefsForFqcn(FQCN)).toEqual([]);
    expect(index.getRefsForMethod(FQCN, 'execute')).toEqual([]);
    expect(index.getReferenceAtPosition('/a/etc/crontab.xml', 0, 15)).toBeUndefined();
    expect(index.getFileCount()).toBe(0);
  });

  it('finds the reference under the cursor, including its quotes', () => {
    const index = new CrontabIndex();
    index.addFile('/a/etc/crontab.xml', jobRefs('/a/etc/crontab.xml', 'execute'));

    expect(index.getReferenceAtPosition('/a/etc/crontab.xml', 0, 9)?.kind).toBe('job-instance');
    expect(index.getReferenceAtPosition('/a/etc/crontab.xml', 0, 20)?.kind).toBe('job-instance');
    expect(index.getReferenceAtPosition('/a/etc/crontab.xml', 0, 33)?.kind).toBe('job-method');
    expect(index.getReferenceAtPosition('/a/etc/crontab.xml', 0, 25)).toBeUndefined();
    expect(index.getReferenceAtPosition('/a/etc/crontab.xml', 1, 15)).toBeUndefined();
  });

  it('counts indexed files', () => {
    const index = new CrontabIndex();
    index.addFile('/a/etc/crontab.xml', jobRefs('/a/etc/crontab.xml', 'execute'));
    index.addFile('/b/etc/crontab.xml', []);
    expect(index.getFileCount()).toBe(2);
  });
});
