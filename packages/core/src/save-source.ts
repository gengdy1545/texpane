import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ConflictError, ProjectError } from './errors.js';
import { sha256Hex } from './paths.js';

// A materialized copy is slower, but permits the same no-clobber semantics on
// volumes without hard links. Never follow a non-regular recovery entry.
function installExclusive(source: string, target: string): void {
  try {
    fs.linkSync(source, target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(code ?? '') || !fs.lstatSync(source).isFile())
      throw err;
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  }
}

/**
 * Keep the exact file displaced at commit time, including an external rename that
 * happened after staging. link() installs only into an empty slot. Never replace a
 * file another writer created in that slot, even while rolling back.
 */
export async function commitSource(target: string, staged: string, expected: string): Promise<void> {
  const recovery = staged + '.previous';
  const before = await fsp.lstat(target, { bigint: true });
  if (!before.isFile()) throw new ProjectError('not_allowed', 'Source is no longer a regular file.');
  const current = await fsp.readFile(target);
  const hash = sha256Hex(current);
  if (hash !== expected) throw new ConflictError(current.toString('utf8'), hash);

  // Keep directory operations together so we never yield to another task
  // while the original is parked at the recovery path.
  fs.renameSync(target, recovery);
  let changed: boolean;
  try {
    const moved = fs.lstatSync(recovery, { bigint: true });
    changed =
      !moved.isFile() ||
      before.dev !== moved.dev ||
      before.ino !== moved.ino ||
      before.size !== moved.size ||
      before.mtimeNs !== moved.mtimeNs;
    installExclusive(changed ? recovery : staged, target);
  } catch (error) {
    try {
      installExclusive(recovery, target);
    } catch {
      throw new ProjectError(
        'conflict_busy',
        `Concurrent save. Check the original in ${path.basename(recovery)} before retrying.`
      );
    }
    await fsp.unlink(recovery);
    throw error;
  }
  await fsp.unlink(recovery);
  if (changed) {
    const disk = await fsp.lstat(target);
    if (!disk.isFile()) throw new ProjectError('not_allowed', 'Source is no longer a regular file.');
    const latest = await fsp.readFile(target);
    throw new ConflictError(latest.toString('utf8'), sha256Hex(latest));
  }
}
