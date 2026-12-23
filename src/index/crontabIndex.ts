/**
 * In-memory index of all crontab.xml job references.
 *
 * Provides lookups for:
 *   - fqcn -> all job-instance references for that PHP class (for "find references" from PHP)
 *   - fqcn::method -> all job-method references (for PHP method -> cron job navigation)
 *   - file -> all references in that file (for efficient per-file removal on change)
 *   - position-based lookup (for determining what the cursor is on in crontab.xml)
 */

import { CrontabReference } from '../indexer/types';
import { removeFromMap, findReferenceAtPosition } from '../utils/indexHelpers';

export class CrontabIndex {
  /** Job class FQCN -> all job-instance references for that class. */
  private fqcnToRefs = new Map<string, CrontabReference[]>();
  /** "FQCN::method" composite key -> all job-method references. */
  private methodKeyToRefs = new Map<string, CrontabReference[]>();
  /** File path -> all references in that file. */
  private fileToRefs = new Map<string, CrontabReference[]>();

  addFile(file: string, refs: CrontabReference[]): void {
    this.fileToRefs.set(file, refs);

    for (const ref of refs) {
      const map = ref.kind === 'job-instance' ? this.fqcnToRefs : this.methodKeyToRefs;
      const key = this.keyFor(ref);
      const existing = map.get(key) ?? [];
      existing.push(ref);
      map.set(key, existing);
    }
  }

  /** Replace all data for a file in one operation (remove old + add new). */
  replaceFile(file: string, refs: CrontabReference[]): void {
    this.removeFile(file);
    this.addFile(file, refs);
  }

  removeFile(file: string): void {
    const refs = this.fileToRefs.get(file);
    if (!refs) return;

    for (const ref of refs) {
      const map = ref.kind === 'job-instance' ? this.fqcnToRefs : this.methodKeyToRefs;
      removeFromMap(map, this.keyFor(ref), file);
    }

    this.fileToRefs.delete(file);
  }

  /** Get all job-instance references for a given PHP class. */
  getRefsForFqcn(fqcn: string): CrontabReference[] {
    return this.fqcnToRefs.get(fqcn) ?? [];
  }

  /** Get all job-method references for a specific class + method. */
  getRefsForMethod(fqcn: string, method: string): CrontabReference[] {
    return this.methodKeyToRefs.get(`${fqcn}::${method}`) ?? [];
  }

  /** Find which reference the cursor is on at a given position in a crontab.xml file. */
  getReferenceAtPosition(
    file: string,
    line: number,
    col: number,
  ): CrontabReference | undefined {
    return findReferenceAtPosition(this.fileToRefs.get(file), line, col);
  }

  /** Number of crontab.xml files currently indexed. */
  getFileCount(): number {
    return this.fileToRefs.size;
  }

  private keyFor(ref: CrontabReference): string {
    return ref.kind === 'job-instance' ? ref.fqcn : `${ref.fqcn}::${ref.value}`;
  }
}
