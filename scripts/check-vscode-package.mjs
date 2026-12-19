import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { root, verifyVsixArchive, vsixName } from './vscode-layout.mjs';

async function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const archive = path.resolve(
    outIndex >= 0
      ? args[outIndex + 1]
      : args[0] && !args[0].startsWith('--')
        ? args[0]
        : path.join(root, 'dist', 'release', vsixName(pkg.version))
  );
  const info = await stat(archive).catch(() => null);
  if (!info?.isFile()) throw new Error('Missing VSIX archive: ' + archive);
  if (path.basename(archive) !== vsixName(pkg.version)) {
    throw new Error('VSIX archive name must be ' + vsixName(pkg.version));
  }
  const manifest = await verifyVsixArchive(archive, { root, expectedVersion: pkg.version });
  const digest = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex');
  const sumsFile = path.join(path.dirname(archive), 'SHA256SUMS');
  const sums = await readFile(sumsFile, 'utf8').catch(() => null);
  // Release verification must match the freshly generated joint SHA256SUMS. A standalone
  // package/check run can sit beside sums left by an older release, which must not be
  // deleted or rewritten, so only a mismatch is ignored outside release mode.
  const requireSums = args.includes('--release');
  if (requireSums && sums === null) throw new Error('Missing SHA256SUMS for release verification');
  if (sums !== null) {
    const entry = sums
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(line => line.endsWith('  ' + path.basename(archive)));
    if (!entry) {
      if (requireSums) throw new Error('SHA256SUMS does not list ' + path.basename(archive));
    } else if (entry.split(/\s+/)[0] !== digest) {
      if (requireSums) throw new Error('SHA256SUMS digest mismatch for ' + path.basename(archive));
      console.warn(
        `Ignoring stale SHA256SUMS entry for ${path.basename(archive)}; standalone packages are not release sums.`
      );
    }
  }
  console.log(
    `VS Code extension package check passed: ${manifest.publisher}.${manifest.name} ${manifest.version} (${digest}).`
  );
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : 'VS Code extension package check failed.');
  process.exit(1);
});
