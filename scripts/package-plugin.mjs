import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginRoot = path.join(root, 'plugin');
const out = path.join(pluginRoot, 'dist');

export async function buildPlugin() {
  await fs.rm(out, { recursive: true, force: true });
  await fs.mkdir(path.join(out, 'editor'), { recursive: true });

  const dependencies = new Set();
  async function bundle(options) {
    const { metafile } = await build({ ...options, metafile: true });
    for (const input of Object.keys(metafile.inputs)) {
      const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
      if (match) dependencies.add(path.resolve(match[1]));
    }
  }

  // Worker: Node, bundles the shared TeXPane core (no node_modules shipped in the plugin).
  await bundle({
    entryPoints: [path.join(pluginRoot, 'src/worker.ts')],
    outfile: path.join(out, 'worker.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: false,
    logLevel: 'warning'
  });

  // Components panel: only `orca` / `orca/*` stay external; everything else is local source.
  await bundle({
    entryPoints: [path.join(pluginRoot, 'src/panel.tsx')],
    outfile: path.join(out, 'panel.mjs'),
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    jsxImportSource: 'orca',
    external: ['orca', 'orca/*'],
    logLevel: 'warning'
  });

  const resources = {};
  for (const dir of ['cmaps', 'standard_fonts']) {
    const base = path.join(root, 'node_modules/pdfjs-dist', dir);
    for (const name of (await fs.readdir(base)).sort()) {
      if (/\.(bcmap|ttf|pfb)$/.test(name))
        resources[name] = (await fs.readFile(path.join(base, name))).toString('base64');
    }
  }
  // The pinned PDF.js build has two dynamic-code probes and an optional PostScript JIT.
  // Keep the interpreter and fail the build if an upgrade changes these call sites.
  const csp = {
    name: 'pdfjs-interpreter-only',
    setup(builder) {
      builder.onLoad({ filter: /pdfjs-dist[\\/]build[\\/]pdf(\.worker)?\.mjs$/ }, async ({ path: file }) => {
        const source = await fs.readFile(file, 'utf8');
        const contents = source
          .replace('new Function("");', 'return false;')
          .replace(
            'return new Function("src", "srcOffset", "dest", "destOffset", compiled);',
            '/* use interpreter */'
          );
        if (source === contents || /new Function\s*\(/.test(contents))
          throw new Error('Review PDF.js CSP support');
        return { contents, loader: 'js' };
      });
    }
  };
  await bundle({
    entryPoints: [path.join(pluginRoot, 'src/editor/main.ts')],
    outfile: path.join(out, 'editor/editor.js'),
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: ['chrome100', 'firefox100', 'safari16'],
    define: { TEXPANE_PDF_DATA: JSON.stringify(resources) },
    minify: true,
    sourcemap: false,
    plugins: [csp],
    logLevel: 'warning'
  });
  await fs.copyFile(path.join(pluginRoot, 'src/editor/index.html'), path.join(out, 'editor/index.html'));
  await fs.copyFile(path.join(pluginRoot, 'src/editor/editor.css'), path.join(out, 'editor/editor.css'));
  // Derive notices from bundled code, excluding tooling that never ships.
  const notices = [
    'TeXPane third-party notices',
    'PDF.js modified for Orca CSP: disabled dynamic compilation and feature probes.'
  ];
  for (const dir of [...dependencies].sort()) {
    const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    const files = (await fs.readdir(dir)).filter(f => /^(licen[cs]e|notice)(\..*)?$/i.test(f));
    if (!files.length) throw new Error('Missing third-party license for ' + pkg.name);
    notices.push(pkg.name + ' ' + pkg.version);
    for (const name of files.sort()) notices.push(await fs.readFile(path.join(dir, name), 'utf8'));
  }
  for (const name of ['cmaps/LICENSE', 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION']) {
    notices.push(name, await fs.readFile(path.join(root, 'node_modules/pdfjs-dist', name), 'utf8'));
  }
  await fs.writeFile(path.join(out, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n'));
  console.log('Built the worker, panel and editor in plugin/dist/');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildPlugin().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
