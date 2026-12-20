import path from 'node:path';
import { normalizeRelativePath } from './paths.js';

/** Resolve literal TeX includes against the build working directory first.
 * Only consider files already admitted by the project index. */
export function resolveTexInclude(file: string, raw: string, has: (candidate: string) => boolean): string | null {
  const target = raw.trim();
  if (!target || target.length > 512) return null;
  try {
    const name = normalizeRelativePath(target);
    const tex = name.toLowerCase().endsWith('.tex') ? name : name + '.tex';
    if (has(tex)) return tex;
    const nested = path.posix.join(path.posix.dirname(file), tex);
    return nested !== tex && has(nested) ? nested : null;
  } catch {
    return null;
  }
}
