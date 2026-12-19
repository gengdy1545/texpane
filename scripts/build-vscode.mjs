import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoMachinePaths, assertReleaseInputs } from './build-guard.mjs';
import { bundledDependencies, thirdPartyNotices } from './notices.mjs';
import { root } from './vscode-layout.mjs';

import { pdfResources, pdfjsCspPlugin } from './pdfjs-build.mjs';

export const PDF_CSP_NOTICE =
  'PDF.js modified for the VS Code webview CSP: disabled dynamic compilation and feature probes.';

export async function buildVscode(options = {}) {
  const baseRoot = options.root ?? root;
  const outDir = options.outDir ?? path.join(baseRoot, 'vscode', 'dist');
  const sourceDir = path.join(baseRoot, 'vscode', 'src');
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  const metafiles = [];
  async function bundle(config) {
    const { metafile } = await build({ absWorkingDir: baseRoot, ...config, metafile: true });
    metafiles.push(metafile);
  }

  const hostOut = path.join(outDir, 'extension.cjs');
  await bundle({
    entryPoints: [path.join(sourceDir, 'extension.ts')],
    outfile: hostOut,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: ['vscode'],
    sourcemap: false,
    logLevel: 'warning'
  });
  const hostOutput = Object.entries(metafiles[0].outputs).find(
    ([file]) => path.basename(file) === 'extension.cjs'
  )?.[1];
  const hostImports = Object.values(hostOutput?.imports ?? {});
  if (hostImports.some(item => item.path === 'vscode' && !item.external)) {
    throw new Error('The VS Code host bundle must keep vscode external');
  }

  const resources = await pdfResources(baseRoot);
  const previewOut = path.join(outDir, 'preview.js');
  await bundle({
    entryPoints: [path.join(sourceDir, 'webview', 'main.ts')],
    outfile: previewOut,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: ['chrome100', 'firefox100', 'safari16'],
    define: { TEXPANE_PDF_DATA: JSON.stringify(resources) },
    minify: true,
    sourcemap: false,
    plugins: [pdfjsCspPlugin],
    logLevel: 'warning'
  });
  const previewSource = await fs.readFile(previewOut, 'utf8');
  const probe = resources[Object.keys(resources).sort()[0]];
  if (!previewSource.includes(probe)) {
    throw new Error('The webview bundle does not embed TEXPANE_PDF_DATA');
  }

  assertReleaseInputs(metafiles, baseRoot);

  const stylesheet = path.join(outDir, 'preview.css');
  await fs.copyFile(path.join(sourceDir, 'webview', 'preview.css'), stylesheet);

  const dependencies = bundledDependencies(metafiles, baseRoot);
  const notices = await thirdPartyNotices({
    root: baseRoot,
    dependencies,
    pdfAssets: true,
    extraNotices: [PDF_CSP_NOTICE]
  });
  if (!dependencies.some(dir => path.basename(dir) === 'pdfjs-dist')) {
    throw new Error('The webview bundle does not include pdfjs-dist');
  }
  await fs.writeFile(path.join(outDir, 'THIRD_PARTY_NOTICES.txt'), notices);

  await assertNoMachinePaths([hostOut, previewOut, stylesheet], baseRoot);
  console.log('Built the VS Code extension host and webview in vscode/dist/');
  return { outDir, dependencies, metafiles };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildVscode().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
