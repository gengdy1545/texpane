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
  const manifest = await verifyVsixArchive(archive, { baseRoot: root, expectedVersion: pkg.version });
  const digest = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex');
  console.log(
    `VS Code extension package check passed: ${manifest.publisher}.${manifest.name} ${manifest.version} (${digest}).`
  );
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : 'VS Code extension package check failed.');
  process.exit(1);
});
