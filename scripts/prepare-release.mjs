import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packageVscode } from './package-vscode.mjs';
import { files, root, stage, verifyLayout } from './plugin-layout.mjs';
import { releaseAssets, releaseChanges, releaseNotes, releaseChecksums } from './release-layout.mjs';

const { version, repository } = await verifyLayout(stage);
const assets = releaseAssets(version);
const changes = releaseChanges(await readFile(path.join(root, 'CHANGELOG.md'), 'utf8'), version, process.argv[2]);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const source = git('rev-parse', 'HEAD');
const timestamp = Number(git('show', '-s', '--format=%ct', 'HEAD'));
const output = path.join(root, 'dist', 'release');
async function packageOrca() {
  // Normalize file modes and ZIP timestamps across umasks and time zones.
  for (const file of files) {
    const target = path.join(stage, file);
    await chmod(target, 0o644);
    await utimes(target, timestamp, timestamp);
  }
  const archive = path.join(output, assets.orca);
  await rm(archive, { force: true });
  execFileSync('zip', ['-Xq', archive, ...files], { cwd: stage, env: { ...process.env, TZ: 'UTC' } });
  const unpacked = await mkdtemp(path.join(tmpdir(), 'texpane-release-'));
  try {
    execFileSync('unzip', ['-q', archive, '-d', unpacked]);
    await verifyLayout(unpacked);
    for (const file of files) {
      const data = await readFile(path.join(unpacked, file));
      if (!data.equals(await readFile(path.join(stage, file)))) throw new Error('ZIP mismatch in ' + file);
    }
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
}

await mkdir(output, { recursive: true });
await packageOrca();
await packageVscode({ root, outputFile: path.join(output, assets.vscode), sourceDateEpoch: timestamp });
const checksums = await releaseChecksums(output, version);
await writeFile(path.join(output, 'SHA256SUMS'), checksums);
await writeFile(path.join(output, 'NOTES.md'), releaseNotes(version, changes, source, repository));
console.log(`TeXPane ${version} from ${source}\n${checksums}`);
