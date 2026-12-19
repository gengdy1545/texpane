import fs from 'node:fs/promises';
import path from 'node:path';
import { buildPlugin } from './package-plugin.mjs';
import { files, root, plugin, stage, publisher, repository, verifyLayout } from './plugin-layout.mjs';

if (!process.argv.includes('--built')) await buildPlugin();
const source = await verifyLayout(plugin);
await fs.rm(stage, { recursive: true, force: true });
await fs.mkdir(stage, { recursive: true });
await fs.writeFile(
  path.join(stage, 'orca-plugin.json'),
  JSON.stringify({ ...source, publisher, repository }, null, 2) + '\n'
);
for (const file of files) {
  if (file === 'orca-plugin.json') continue;
  const target = path.join(stage, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(path.join(file === 'LICENSE' ? root : plugin, file), target);
}
const manifest = await verifyLayout(stage);
console.log('Staged TeXPane ' + manifest.version + ' in dist/orca-plugin');
