import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { files, root, stage, verifyLayout } from './plugin-layout.mjs';

const { version, repository } = await verifyLayout(stage);
const tag = 'v' + version;
if (!/^v\d+\.\d+\.\d+$/.test(tag) || (process.argv[2] && process.argv[2] !== tag)) {
  throw new Error('Expected release tag ' + tag);
}

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const source = git('rev-parse', 'HEAD');
const changelog = await readFile(path.join(root, 'CHANGELOG.md'), 'utf8');
const section = changelog.split(/^## /m).find(entry => entry.startsWith(version + '\n'));
const changes = section?.slice(version.length).trim();
if (!changes) throw new Error('Missing change log for ' + version);

const output = path.join(root, 'dist', 'release');
const zip = 'texpane-' + version + '-orca.zip';
const docs = `${repository}/blob/${source}`;
const notes = [
  '## Install',
  'Use Orca Desktop 1.4.313 or later and a local TeX distribution with latexmk and SyncTeX.',
  '```sh\norca plugin install gengdy1545/texpane@' + tag + '\n```',
  `Alternatively, extract \`${zip}\` and select the folder in Orca. Review the [worker permissions](${docs}/SECURITY.md) before enabling TeXPane.`,
  '## Highlights',
  changes,
  `[Source code](${repository}/tree/${source}) · [Getting started](${docs}/docs/getting-started.md)`
].join('\n\n');

await mkdir(output, { recursive: true });
// Normalize ZIP metadata so clean builds of the same commit have stable checksums.
const timestamp = Number(git('show', '-s', '--format=%ct', 'HEAD'));
for (const file of files) await utimes(path.join(stage, file), timestamp, timestamp);
const archive = path.join(output, zip);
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
const digest = createHash('sha256')
  .update(await readFile(archive))
  .digest('hex');
await writeFile(path.join(output, 'SHA256SUMS'), digest + '  ' + zip + '\n');
await writeFile(path.join(output, 'NOTES.md'), notes + '\n');
console.log(tag, source, digest);
