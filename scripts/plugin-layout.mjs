import { verifyWorkspaceVersions } from './workspace-versions.mjs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const plugin = path.join(root, 'plugin');
export const stage = path.join(root, 'dist', 'orca-plugin');
export const repository = 'https://github.com/gengdy1545/texpane';

// Keep runtime files explicit. Never stage a project, a whole dist folder or a development checkout.
export const files = [
  'orca-plugin.json',
  'README.md',
  'LICENSE',
  'icon.png',
  'screenshots/cover.png',
  'screenshots/editor-light.png',
  'screenshots/editor-dark.png',
  'dist/worker.mjs',
  'dist/panel.mjs',
  'dist/THIRD_PARTY_NOTICES.txt',
  'dist/editor/index.html',
  'dist/editor/editor.css',
  'dist/editor/editor.js'
];

const json = async file => JSON.parse(await readFile(file, 'utf8'));

export async function verifyLayout(dir) {
  const target = path.resolve(dir);
  const manifest = await json(path.join(target, 'orca-plugin.json'));
  const pkg = await json(path.join(root, 'package.json'));
  await verifyWorkspaceVersions(root, pkg.version);
  if (manifest.version !== pkg.version || manifest.license !== pkg.license || !pkg.license) {
    throw new Error('Plugin and package versions or licenses differ');
  }
  const staged = target !== path.resolve(plugin);
  // Orca derives the publisher from the installation source, including "local" for folders.
  if (
    manifest.id !== 'texpane' ||
    Object.hasOwn(manifest, 'publisher') ||
    (staged && manifest.repository !== repository)
  ) {
    throw new Error('Invalid release identity in orca-plugin.json');
  }
  for (const file of files) {
    const from = file === 'LICENSE' && !staged ? root : target;
    const stat = await lstat(path.join(from, file));
    if (!stat.isFile() || !stat.size) throw new Error('Invalid plugin file: ' + file);
  }
  if (staged) {
    const walk = async (prefix = '') => {
      for (const item of await readdir(path.join(target, prefix), { withFileTypes: true })) {
        const rel = prefix + item.name;
        if (item.isDirectory()) {
          if (!files.some(file => file.startsWith(rel + '/'))) {
            throw new Error('Unexpected package folder: ' + rel);
          }
          await walk(rel + '/');
        } else if (!files.includes(rel) || !item.isFile()) {
          throw new Error('Unexpected package entry: ' + rel);
        }
      }
    };
    await walk();
  }
  return manifest;
}
