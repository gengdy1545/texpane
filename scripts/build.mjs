import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function buildServer() {
  await fs.mkdir(path.join(root, 'dist/server'), { recursive: true });
  await build({
    entryPoints: [path.join(root, 'packages/server/src/cli.ts')],
    outfile: path.join(root, 'dist/server/texpane-server.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    sourcemap: false,
    logLevel: 'warning'
  });
  await fs.chmod(path.join(root, 'dist/server/texpane-server.mjs'), 0o755);
}

export async function buildWeb(options = {}) {
  const out = path.join(root, 'dist/web');
  await fs.mkdir(out, { recursive: true });
  await build({
    entryPoints: [path.join(root, 'packages/web/src/main.ts')],
    outfile: path.join(out, 'app.js'),
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: ['chrome100', 'firefox100', 'safari16'],
    minify: options.minify === true,
    sourcemap: false,
    logLevel: 'warning'
  });
  await build({
    entryPoints: [path.join(root, 'packages/web/src/styles.css')],
    outfile: path.join(out, 'app.css'),
    bundle: true,
    minify: options.minify === true,
    logLevel: 'warning'
  });
  await fs.copyFile(path.join(root, 'packages/web/src/index.html'), path.join(out, 'index.html'));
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
