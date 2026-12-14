/**
 * Parser for Magento 2 crontab.xml files.
 *
 * Extracts cron job class and method references with precise line/column positions:
 *   - Job class FQCNs (<job instance="..."/>)
 *   - Job method names (<job method="..."/>)
 *
 * Each reference carries the job name and its cron group as context.
 *
 * crontab.xml structure:
 *   <config>
 *     <group id="default">
 *       <job name="sales_clean_quotes" instance="Magento\Sales\Cron\CleanExpiredQuotes" method="execute">
 *         <schedule>0 0 * * *</schedule>
 *       </job>
 *     </group>
 *   </config>
 */

import * as sax from 'sax';
import { CrontabReference } from './types';
import { normalizeFqcn } from '../utils/fqcnNormalize';
import { findAttributeValuePosition } from '../utils/xmlPositionUtil';
import { getAttr, installErrorHandler } from '../utils/saxHelpers';

export interface CrontabXmlParseContext {
  file: string;
  module: string;
}

export interface CrontabXmlParseResult {
  references: CrontabReference[];
}

export function parseCrontabXml(
  xmlContent: string,
  context: CrontabXmlParseContext,
): CrontabXmlParseResult {
  const references: CrontabReference[] = [];
  const lines = xmlContent.split('\n');

  const parser = sax.parser(true, { position: true, trim: false });

  let currentGroupId = '';
  let currentTagStartLine = 0;

  parser.onopentagstart = () => {
    currentTagStartLine = parser.line ?? 0;
  };

  parser.onopentag = (tag) => {
    const tagLine = parser.line ?? 0;
    const tagStartLine = currentTagStartLine;
    const tagName = tag.name.toLowerCase();

    if (tagName === 'group') {
      currentGroupId = getAttr(tag, 'id') ?? '';
      return;
    }

    if (tagName !== 'job') return;

    const instance = getAttr(tag, 'instance');
    if (!instance) return;

    const fqcn = normalizeFqcn(instance);
    const jobName = getAttr(tag, 'name') ?? '';
    const method = getAttr(tag, 'method');

    const instancePos = findAttributeValuePosition(lines, tagLine, 'instance', tagStartLine);
    if (instancePos) {
      references.push({
        kind: 'job-instance',
        value: fqcn,
        fqcn,
        methodName: method,
        jobName,
        groupId: currentGroupId,
        file: context.file,
        line: instancePos.line,
        column: instancePos.column,
        endColumn: instancePos.endColumn,
        module: context.module,
      });
    }

    if (method) {
      const methodPos = findAttributeValuePosition(lines, tagLine, 'method', tagStartLine);
      if (methodPos) {
        references.push({
          kind: 'job-method',
          value: method,
          fqcn,
          methodName: method,
          jobName,
          groupId: currentGroupId,
          file: context.file,
          line: methodPos.line,
          column: methodPos.column,
          endColumn: methodPos.endColumn,
          module: context.module,
        });
      }
    }
  };

  parser.onclosetag = (tagName) => {
    if (tagName.toLowerCase() === 'group') {
      currentGroupId = '';
    }
  };

  installErrorHandler(parser);

  parser.write(xmlContent).close();

  return { references };
}
