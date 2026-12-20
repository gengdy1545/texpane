import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoMachinePaths, assertReleaseInputs } from './build-guard.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function serverBuildOptions({ root: base = root, outfile }) {
  return {
    absWorkingDir: base,
    entryPoints: [path.join(base, 'packages/server/src/cli.ts')],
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
  await fs.chmod(serverFile, 0o755);
  return metafile;
}

export async function buildWeb(options = {}) {
  const out = options.outDir ?? path.join(root, 'dist/web');
  await fs.mkdir(out, { recursive: true });
  const appJs = path.join(out, 'app.js');
  const appCss = path.join(out, 'app.css');
  const { metafile: jsMetafile } = await build({
    absWorkingDir: root,
    entryPoints: [path.join(root, 'packages/web/src/main.ts')],
    outfile: appJs,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: ['chrome100', 'firefox100', 'safari16'],
    minify: options.minify === true,
    sourcemap: false,
    metafile: true,
    logLevel: 'warning'
  });
  const { metafile: cssMetafile } = await build({
    absWorkingDir: root,
    entryPoints: [path.join(root, 'packages/web/src/styles.css')],
    outfile: appCss,
    bundle: true,
    minify: options.minify === true,
    metafile: true,
    logLevel: 'warning'
  });
  if (options.release === true) {
    assertReleaseInputs([jsMetafile, cssMetafile], root);
  }
  await fs.copyFile(path.join(root, 'packages/web/src/index.html'), path.join(out, 'index.html'));
  if (options.release === true) {
    await assertNoMachinePaths([appJs, appCss, path.join(out, 'index.html')], root);
  }
  await fs.copyFile(
    path.join(root, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'),
    path.join(out, 'pdf.worker.min.mjs')
  );
  await fs.cp(
    path.join(root, 'node_modules/pdfjs-dist/standard_fonts'),
    path.join(out, 'pdf-assets/standard_fonts'),
    { recursive: true }
  );
  await fs.cp(path.join(root, 'node_modules/pdfjs-dist/cmaps'), path.join(out, 'pdf-assets/cmaps'), {
    recursive: true
  });
  return [jsMetafile, cssMetafile];
}

async function main() {
  const clean = !process.argv.includes('--no-clean');
  if (clean) {
    for (const dir of ['server', 'web'])
      await fs.rm(path.join(root, 'dist', dir), { recursive: true, force: true });
  }
  await buildServer();
  await buildWeb({ minify: process.argv.includes('--minify') });
  console.log('Built dist/server/texpane-server.mjs and dist/web/');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
