import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

export async function verifyWorkspaceVersions(root, version) {
  const packages = path.join(root, 'packages');
  for (const entry of await readdir(packages, { withFileTypes: true })) {
    if (entry.isFile()) continue;
    if (!entry.isDirectory()) throw new Error('Unexpected workspace entry: ' + entry.name);
    const manifest = path.join(packages, entry.name, 'package.json');
    const workspace = JSON.parse(await readFile(manifest, 'utf8'));
    if (workspace.version !== version) throw new Error('Version mismatch in ' + entry.name);
  }
}
