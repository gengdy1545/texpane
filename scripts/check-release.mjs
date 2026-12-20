import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { root } from './plugin-layout.mjs';
import { verifyReleaseChecksums } from './release-layout.mjs';

const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
await verifyReleaseChecksums(path.join(root, 'dist', 'release'), version);
console.log('Verified all TeXPane release checksums for ' + version);
