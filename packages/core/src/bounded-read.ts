import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';

// Fallback for platforms where O_NOFOLLOW is unavailable.
const NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;

/**
 * Reads a regular file without following a symlink and never allocates more than `maxBytes`.
 * Files that grow past their verified size during the read are treated as unavailable.
 */
export async function readFileBounded(absPath: string, maxBytes: number): Promise<Buffer | null> {
  let handle;
  try {
    handle = await fs.open(absPath, fsConstants.O_RDONLY | NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const capacity = stat.size + 1;
    const buf = Buffer.allocUnsafe(capacity);
    let total = 0;
    while (total < capacity) {
      const { bytesRead } = await handle.read(buf, total, capacity - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > stat.size || total > maxBytes) return null;
    return buf.subarray(0, total);
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}
