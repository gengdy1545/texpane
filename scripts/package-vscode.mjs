import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoMachinePaths } from './build-guard.mjs';
import { buildVscode } from './build-vscode.mjs';
import { files, root, stageVscode, verifyVsixArchive, vsixName } from './vscode-layout.mjs';

function vsceBin() {
  const require = createRequire(import.meta.url);
  return path.join(path.dirname(require.resolve('@vscode/vsce/package.json')), 'vsce');
}

function runVsce(args, cwd, env = {}) {
  const result = spawnSync(process.execPath, [vsceBin(), ...args], {
    cwd,
    // yazl records local-time DOS timestamps and modes from the filesystem, so pin
    // the zone as well as the epoch to keep VSIX bytes identical on every host.
    env: { ...process.env, TZ: 'UTC', ...env },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`vsce ${args[0]} failed` + (detail ? `:\n${detail}` : ''));
  }
  return result.stdout;
}

export function gitSourceDateEpoch(baseRoot = root) {
  const result = spawnSync('git', ['show', '-s', '--format=%ct', 'HEAD'], {
    cwd: baseRoot,
    encoding: 'utf8'
  });
  if (result.status === 0) {
    const epoch = Number(result.stdout.trim());
    if (Number.isSafeInteger(epoch) && epoch >= 0) return epoch;
  }
  // A fixed fallback keeps repeated builds deterministic outside git checkouts.
  return 0;
}

export async function packageVscode(options = {}) {
  const baseRoot = options.root ?? root;
  if (options.build !== false) await buildVscode({ root: baseRoot });
  const stageDir = path.join(baseRoot, 'dist', 'vscode-stage');
  const manifest = await stageVscode({ baseRoot, stageDir });

  // Reject checkout or home paths before the archive is generated.
  await assertNoMachinePaths(
    files.filter(file => file !== 'icon.png').map(file => path.join(stageDir, file)),
    baseRoot
  );

  const ignoreFile = path.join(baseRoot, 'vscode', '.vscodeignore');
  // Ask the official vsce which files it will package and require the explicit allowlist.
  const listed = runVsce(['ls', '--no-dependencies', '--no-yarn', '--ignoreFile', ignoreFile], stageDir)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .sort();
  const expected = [...files].sort();
  if (JSON.stringify(listed) !== JSON.stringify(expected)) {
    throw new Error(
      'vsce ls does not match the VSIX allowlist.\nExpected: ' +
        expected.join(', ') +
        '\nActual: ' +
        listed.join(', ')
    );
  }

  const outputFile = path.resolve(
    options.outputFile ?? path.join(baseRoot, 'dist', 'release', vsixName(manifest.version))
  );
  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  await fs.rm(outputFile, { force: true });
  const epoch = options.sourceDateEpoch ?? gitSourceDateEpoch(baseRoot);
  const output = runVsce(
    ['package', '--no-dependencies', '--no-yarn', '--ignoreFile', ignoreFile, '--out', outputFile],
    stageDir,
    { SOURCE_DATE_EPOCH: String(epoch) }
  );
  if (output.trim()) console.log(output.trim());

  await verifyVsixArchive(outputFile, { baseRoot, stageDir, expectedVersion: manifest.version });
  const digest = createHash('sha256')
    .update(await fs.readFile(outputFile))
    .digest('hex');
  return { outputFile, digest, manifest, stageDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const outputFile = outIndex >= 0 ? args[outIndex + 1] : undefined;
  packageVscode({ build: !args.includes('--built'), outputFile })
    .then(result => {
      console.log(
        `Packaged TeXPane ${result.manifest.version} VSIX: ${result.outputFile}\nsha256 ${result.digest}`
      );
    })
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}
