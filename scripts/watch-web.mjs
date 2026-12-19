import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { context } from 'esbuild';
import { buildWeb } from './build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function main() {
  await buildWeb();
  const out = path.join(root, 'dist/web');
  const mainCtx = await context({
    entryPoints: [path.join(root, 'packages/web/src/main.ts')],
    outfile: path.join(out, 'app.js'),
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: ['chrome100', 'firefox100', 'safari16'],
    logLevel: 'info'
  });
  const cssCtx = await context({
    entryPoints: [path.join(root, 'packages/web/src/styles.css')],
    outfile: path.join(out, 'app.css'),
    bundle: true,
    logLevel: 'info'
  });
  await mainCtx.watch();
  await cssCtx.watch();
  console.log('Watching web sources. Press Ctrl+C to stop.');
  process.on('SIGINT', async () => {
    await mainCtx.dispose();
    await cssCtx.dispose();
    process.exit(0);
  });
  // Keep index.html/assets in sync in case they change during development.
  setInterval(async () => {
    try {
      await fs.copyFile(path.join(root, 'packages/web/src/index.html'), path.join(out, 'index.html'));
    } catch {
      /* ignore */
    }
  }, 2000).unref();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
