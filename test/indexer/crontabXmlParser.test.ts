import { describe, it, expect } from 'vitest';
import { parseCrontabXml, CrontabXmlParseContext } from '../../src/indexer/crontabXmlParser';

const defaultContext: CrontabXmlParseContext = {
  file: '/vendor/test/module-foo/etc/crontab.xml',
  module: 'Test_Foo',
};

describe('parseCrontabXml', () => {
  it('extracts instance and method of a job', () => {
    const xml = `<?xml version="1.0"?>
<config>
    <group id="default">
        <job name="foo_job" instance="Test\\Foo\\Model\\FooService" method="createAndSave">
            <schedule>0 0 * * *</schedule>
        </job>
    </group>
</config>`;
    const { references } = parseCrontabXml(xml, defaultContext);

    expect(references).toHaveLength(2);

    const instance = references.find((r) => r.kind === 'job-instance');
    expect(instance).toBeDefined();
    expect(instance!.value).toBe('Test\\Foo\\Model\\FooService');
    expect(instance!.fqcn).toBe('Test\\Foo\\Model\\FooService');
    expect(instance!.jobName).toBe('foo_job');
    expect(instance!.groupId).toBe('default');
    expect(instance!.file).toBe(defaultContext.file);
    expect(instance!.module).toBe('Test_Foo');

    const method = references.find((r) => r.kind === 'job-method');
    expect(method).toBeDefined();
    expect(method!.value).toBe('createAndSave');
    expect(method!.methodName).toBe('createAndSave');
    expect(method!.fqcn).toBe('Test\\Foo\\Model\\FooService');
    expect(method!.jobName).toBe('foo_job');
  });

  it('records value positions', () => {
    const line = '        <job name="foo_job" instance="Test\\Foo\\Model\\FooService" method="createAndSave">';
    const xml = `<config>
    <group id="default">
${line}
        </job>
    </group>
</config>`;
    const { references } = parseCrontabXml(xml, defaultContext);

    const instance = references.find((r) => r.kind === 'job-instance')!;
    expect(instance.line).toBe(2);
    expect(instance.column).toBe(line.indexOf('Test'));
    expect(instance.endColumn).toBe(line.indexOf('Test') + 'Test\\Foo\\Model\\FooService'.length);

    const method = references.find((r) => r.kind === 'job-method')!;
    expect(method.line).toBe(2);
    expect(method.column).toBe(line.indexOf('createAndSave'));
    expect(method.endColumn).toBe(line.indexOf('createAndSave') + 'createAndSave'.length);
  });

  it('handles attributes on a following line', () => {
    const xml = `<config>
    <group id="default">
        <job name="foo_job"
             instance="Test\\Foo\\Model\\FooService" method="createAndSave">
        </job>
    </group>
</config>`;
    const { references } = parseCrontabXml(xml, defaultContext);

    const instance = references.find((r) => r.kind === 'job-instance')!;
    expect(instance.line).toBe(3);
    expect(instance.column).toBe('             instance="'.length);

    const method = references.find((r) => r.kind === 'job-method')!;
    expect(method.line).toBe(3);
  });

  it('normalizes a leading backslash', () => {
    const xml = `<config>
    <group id="default">
        <job name="foo_job" instance="\\Test\\Foo\\Model\\FooService" method="createAndSave"/>
    </group>
</config>`;
    const { references } = parseCrontabXml(xml, defaultContext);

    expect(references.find((r) => r.kind === 'job-instance')!.fqcn).toBe('Test\\Foo\\Model\\FooService');
    expect(references.find((r) => r.kind === 'job-method')!.fqcn).toBe('Test\\Foo\\Model\\FooService');
  });

  it('skips the method reference when method is missing', () => {
    const xml = `<config>
    <group id="default">
        <job name="foo_job" instance="Test\\Foo\\Model\\FooService"/>
    </group>
</config>`;
    const { references } = parseCrontabXml(xml, defaultContext);

    expect(references).toHaveLength(1);
    expect(references[0].kind).toBe('job-instance');
  });

  it('keeps the group id per group', () => {
    const xml = `<config>
    <group id="default">
        <job name="a_job" instance="Test\\Foo\\Model\\A" method="execute"/>
    </group>
    <group id="index">
        <job name="b_job" instance="Test\\Foo\\Model\\B" method="execute"/>
    </group>
</config>`;
    const { references } = parseCrontabXml(xml, defaultContext);

    const a = references.find((r) => r.kind === 'job-instance' && r.jobName === 'a_job')!;
    const b = references.find((r) => r.kind === 'job-instance' && r.jobName === 'b_job')!;
    expect(a.groupId).toBe('default');
    expect(b.groupId).toBe('index');
  });
});
