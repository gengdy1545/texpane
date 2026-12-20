import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoMachinePaths, assertReleaseInputs } from './build-guard.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function serverBuildOptions({ root: base = root, outfile }) {
  return {
    absWorkingDir: base,
    entryPoints: [path.join(base, 'packages/server/src/managed.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    metafile: true,
    logLevel: 'warning'
  };
}

export async function buildServer(options = {}) {
  const out = options.outDir ?? path.join(root, 'dist/server');
  await fs.mkdir(out, { recursive: true });
  const serverFile = path.join(out, 'texpane-server.mjs');
  const { metafile } = await build(serverBuildOptions({ outfile: serverFile }));
  if (options.release === true) {
    assertReleaseInputs([metafile], root);
    await assertNoMachinePaths([serverFile], root);
  }
  return metafile;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildServer();
}
