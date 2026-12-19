import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverBuildOptions } from './build.mjs';
import { assertNoMachinePaths, assertReleaseInputs } from './build-guard.mjs';
import { bundledDependencies, thirdPartyNotices } from './notices.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginRoot = path.join(root, 'plugin');
const out = path.join(pluginRoot, 'dist');
const MAX_MANAGED_PAYLOAD_BYTES = 32 * 1024 * 1024;
const MAX_LAUNCHER_BYTES = 1024 * 1024;

function isInside(base, candidate) {
  const relative = path.relative(base, candidate);
  return (
    relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  );
}

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

async function assertSafeInputs(base, metafiles) {
  const canonicalBase = await fs.realpath(base);
  for (const metafile of metafiles) {
    for (const input of Object.keys(metafile?.inputs ?? {})) {
      if (input.startsWith('<define:') && input.endsWith('>')) continue;
      const absolute = path.resolve(base, input);
      let canonical;
      try {
        canonical = await fs.realpath(absolute);
      } catch {
        throw new Error('Release bundle input is unavailable: ' + input);
      }
      if (!isInside(canonicalBase, canonical)) {
        throw new Error('Release bundle input resolves outside the checkout: ' + input);
      }
      const stat = await fs.stat(canonical);
      if (!stat.isFile()) {
        throw new Error('Release bundle input is not a regular file: ' + input);
      }
    }
  }
}

async function readCheckedLauncher(base) {
  const canonicalBase = await fs.realpath(base);
  const launcherPath = path.join(base, 'scripts/managed-remote/launcher.sh');
  let stat;
  try {
    stat = await fs.lstat(launcherPath);
  } catch {
    throw new Error('Managed remote launcher is missing.');
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('Managed remote launcher is not a regular file inside the checkout.');
  }
  const canonical = await fs.realpath(launcherPath);
  if (!isInside(canonicalBase, canonical)) {
    throw new Error('Managed remote launcher resolves outside the checkout.');
  }
  const bytes = await fs.readFile(canonical);
  if (bytes.length === 0 || bytes.length > MAX_LAUNCHER_BYTES) {
    throw new Error('Managed remote launcher is empty or too large.');
  }
  const source = bytes.toString('utf8');
  if (!Buffer.from(source, 'utf8').equals(bytes)) {
    throw new Error('Managed remote launcher must be valid UTF-8.');
  }
  if (source.includes('\0') || !source.includes('texpane-remote')) {
    throw new Error('Managed remote launcher is invalid.');
  }
  return source;
}

/**
 * Builds the standalone server payload from checked-in source with the same esbuild options
 * as buildServer, then returns the text defines embedded into the trusted worker bundle.
 */
export async function buildManagedAssetDefines(options = {}) {
  const base = path.resolve(options.root ?? root);
  const tempParent = options.tempParent ? path.resolve(options.tempParent) : os.tmpdir();
  const work = await fs.mkdtemp(path.join(tempParent, 'texpane-managed-server-'));
  try {
    const serverDir = path.join(work, 'server');
    await fs.mkdir(serverDir, { recursive: true });
    const serverFile = path.join(serverDir, 'texpane-server.mjs');
    const { metafile } = await build(serverBuildOptions({ root: base, outfile: serverFile }));
    assertReleaseInputs([metafile], base);
    await assertSafeInputs(base, [metafile]);
    await assertNoMachinePaths([serverFile], base);
    const launcherSource = await readCheckedLauncher(base);
    const serverBytes = await fs.readFile(serverFile);
    if (serverBytes.length === 0 || serverBytes.length > MAX_MANAGED_PAYLOAD_BYTES) {
      throw new Error('Managed remote server payload is empty or too large.');
    }
    const serverSource = serverBytes.toString('utf8');
    if (!Buffer.from(serverSource, 'utf8').equals(serverBytes)) {
      throw new Error('Managed remote server payload must be valid UTF-8.');
    }
    const defines = {
      TEXPANE_MANAGED_LAUNCHER_SOURCE: JSON.stringify(launcherSource),
      TEXPANE_MANAGED_LAUNCHER_SHA256: JSON.stringify(sha256Hex(Buffer.from(launcherSource, 'utf8'))),
      TEXPANE_MANAGED_SERVER_SOURCE: JSON.stringify(serverSource),
      TEXPANE_MANAGED_SERVER_SHA256: JSON.stringify(sha256Hex(serverBytes))
    };
    return { defines, metafile };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

export async function buildPlugin(options = {}) {
  const target = options.outDir ? path.resolve(options.outDir) : out;
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(path.join(target, 'editor'), { recursive: true });

  const metafiles = [];
  async function bundle(bundleOptions) {
    const { metafile } = await build({ absWorkingDir: root, ...bundleOptions, metafile: true });
    metafiles.push(metafile);
  }

  const managed = await buildManagedAssetDefines({ tempParent: options.tempParent });
  metafiles.push(managed.metafile);

  // Worker: Node, bundles the shared TeXPane core (no node_modules shipped in the plugin).
  await bundle({
    entryPoints: [path.join(pluginRoot, 'src/worker.ts')],
    outfile: path.join(target, 'worker.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: false,
    logLevel: 'warning',
    define: { ...managed.defines }
  });

  // Components panel: only `orca` / `orca/*` stay external; everything else is local source.
  await bundle({
    entryPoints: [path.join(pluginRoot, 'src/panel.tsx')],
    outfile: path.join(target, 'panel.mjs'),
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
    outfile: path.join(target, 'editor/editor.js'),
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
  assertReleaseInputs(metafiles, root);
  await assertSafeInputs(root, metafiles);
  await fs.copyFile(path.join(pluginRoot, 'src/editor/index.html'), path.join(target, 'editor/index.html'));
  await fs.copyFile(path.join(pluginRoot, 'src/editor/editor.css'), path.join(target, 'editor/editor.css'));
  await assertNoMachinePaths(
    [
      path.join(target, 'worker.mjs'),
      path.join(target, 'panel.mjs'),
      path.join(target, 'editor/editor.js'),
      path.join(target, 'editor/index.html'),
      path.join(target, 'editor/editor.css')
    ],
    root
  );

  // Derive notices from bundled code, excluding tooling that never ships.
  const dependencies = bundledDependencies(metafiles, root);
  await fs.writeFile(
    path.join(target, 'THIRD_PARTY_NOTICES.txt'),
    await thirdPartyNotices({
      root,
      dependencies,
      pdfAssets: true,
      extraNotices: ['PDF.js modified for Orca CSP: disabled dynamic compilation and feature probes.']
    })
  );
  console.log('Built the worker, panel and editor in plugin/dist/');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildPlugin().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
