import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

function isInside(root, input) {
  const resolved = path.resolve(root, input);
  const relative = path.relative(root, resolved);
  return (
    relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  );
}

/** Rejects esbuild inputs that resolve outside the checkout, including through symlinked dependencies. */
export function assertReleaseInputs(metafiles, root) {
  const base = path.resolve(root);
  for (const metafile of metafiles) {
    for (const input of Object.keys(metafile?.inputs ?? {})) {
      if (!isInside(base, input)) {
        throw new Error('Release bundle input is outside the checkout. Check for symlinked dependencies.');
      }
    }
  }
}

/** Rejects generated release files that contain the checkout path or the current home directory. */
export async function assertNoMachinePaths(files, root) {
  const needles = [...new Set([path.resolve(root), os.homedir()])].filter(
    value => typeof value === 'string' && value.length > 1
  );
  for (const file of files) {
    const data = await fs.readFile(file);
    for (const needle of needles) {
      if (data.includes(Buffer.from(needle))) {
        throw new Error('Release artifact contains a local machine path: ' + path.basename(file));
      }
    }
  }
}
