import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export type RootIdentityFailureCode = 'not_found' | 'symlink' | 'outside_project' | 'not_allowed';

export interface RootIdentityFailure {
  code: RootIdentityFailureCode;
  message: string;
}

function isStrictlyInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function classifyReplacement(
  rootReal: string,
  anchorRoot: string | null,
  real: string | null
): RootIdentityFailure {
  if (real === null) {
    return { code: 'symlink', message: 'The project root was replaced by a symbolic link.' };
  }
  const anchor = anchorRoot ?? rootReal;
  if (!isStrictlyInside(anchor, real)) {
    return {
      code: 'outside_project',
      message: anchorRoot
        ? 'The project root was replaced by a symbolic link outside the workspace.'
        : 'The project root was replaced by a symbolic link outside the project.'
    };
  }
  return { code: 'symlink', message: 'The project root was replaced by a symbolic link.' };
}

/**
 * Verifies that `rootReal` is still the canonical, non-symlink directory it was opened as.
 * When the directory was replaced by a symlink, `anchorRoot` (the immutable workspace root)
 * distinguishes a link that escapes the workspace from a link to another workspace directory.
 */
export async function checkRootIdentity(
  rootReal: string,
  anchorRoot: string | null
): Promise<RootIdentityFailure | null> {
  let stat;
  try {
    stat = await fs.lstat(rootReal);
  } catch {
    return { code: 'not_found', message: 'Project directory does not exist or cannot be accessed.' };
  }
  if (stat.isSymbolicLink()) {
    let real: string | null;
    try {
      real = await fs.realpath(rootReal);
    } catch {
      real = null;
    }
    return classifyReplacement(rootReal, anchorRoot, real);
  }
  if (!stat.isDirectory()) {
    return { code: 'not_allowed', message: 'Project root is not a directory.' };
  }
  let real: string;
  try {
    real = await fs.realpath(rootReal);
  } catch {
    return { code: 'not_found', message: 'Project directory does not exist or cannot be accessed.' };
  }
  if (real !== rootReal) return classifyReplacement(rootReal, anchorRoot, real);
  return null;
}

export function checkRootIdentitySync(rootReal: string, anchorRoot: string | null): RootIdentityFailure | null {
  let stat;
  try {
    stat = fsSync.lstatSync(rootReal);
  } catch {
    return { code: 'not_found', message: 'Project directory does not exist or cannot be accessed.' };
  }
  if (stat.isSymbolicLink()) {
    let real: string | null;
    try {
      real = fsSync.realpathSync(rootReal);
    } catch {
      real = null;
    }
    return classifyReplacement(rootReal, anchorRoot, real);
  }
  if (!stat.isDirectory()) {
    return { code: 'not_allowed', message: 'Project root is not a directory.' };
  }
  let real: string;
  try {
    real = fsSync.realpathSync(rootReal);
  } catch {
    return { code: 'not_found', message: 'Project directory does not exist or cannot be accessed.' };
  }
  if (real !== rootReal) return classifyReplacement(rootReal, anchorRoot, real);
  return null;
}
