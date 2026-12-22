import * as path from 'path';
import { Psr4Map } from '../indexer/types';

/**
 * Timeout for one grep over a search directory. A single directory can hold every core module,
 * and a grep that is killed returns partial output, which would make a rename miss files.
 */
export const GREP_TIMEOUT_MS = 30_000;

/**
 * PSR-4 directories to search recursively, without those a parent directory already covers.
 *
 * Mappings can overlap: a magento/magento2 checkout maps Magento\ to app/code/Magento/, which
 * contains every module in app/code. Searching both would return each match twice.
 */
export function psr4SearchDirs(psr4Map: Psr4Map): string[] {
  const dirs = new Set(psr4Map.map((entry) => path.resolve(entry.path)));
  return [...dirs].filter((dir) => {
    for (let parent = path.dirname(dir); parent !== path.dirname(parent); parent = path.dirname(parent)) {
      if (dirs.has(parent)) return false;
    }
    return true;
  });
}
