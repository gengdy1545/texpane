import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildServer, buildWeb } from './build.mjs';
import { bundledDependencies, thirdPartyNotices } from './notices.mjs';
import { packageVscode } from './package-vscode.mjs';
import { files, root, stage, verifyLayout } from './plugin-layout.mjs';
import { serverFiles, verifyServerLayout } from './server-layout.mjs';
import { vsixName } from './vscode-layout.mjs';

const { version, repository } = await verifyLayout(stage);
const tag = 'v' + version;
if (!/^v\d+\.\d+\.\d+$/.test(tag) || (process.argv[2] && process.argv[2] !== tag)) {
  throw new Error('Expected release tag ' + tag);
}

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const source = git('rev-parse', 'HEAD');
const changelog = await readFile(path.join(root, 'CHANGELOG.md'), 'utf8');
const section = changelog.split(/^## /m).find(entry => {
  const heading = entry.split('\n', 1)[0];
  return heading === version || (!process.argv[2] && heading === version + ' (Unreleased)');
});
const changes = section?.slice(section.indexOf('\n') + 1).trim();
if (!changes) throw new Error('Missing change log for ' + version);

const output = path.join(root, 'dist', 'release');
const zip = 'texpane-' + version + '-orca.zip';
const serverZip = 'texpane-' + version + '-server.zip';
const vsix = vsixName(version);
const docs = `${repository}/blob/${source}`;
const notes = [
  '## Install',
  'Use Orca Desktop 1.4.313 or later and the TeXPane plugin. Local compilation needs a TeX distribution with latexmk and SyncTeX on the computer running Orca. Remote projects use a paired Orca Linux worktree with TeX and Node.js 24 or later on the project host and OpenSSH on the computer running Orca, with an explicit Host entry in the OpenSSH configuration matching the Orca SSH target name.',
  '```sh\norca plugin install gengdy1545/texpane@' + tag + '\n```',
  `Alternatively, extract \`${zip}\` and select the folder in Orca. Review the [worker permissions](${docs}/SECURITY.md) before enabling TeXPane.`,
  '## Remote workspace',
  `For a paired Orca Linux worktree, open the remote workspace and open the TeXPane panel. Choose an **Environment** only if Orca cannot identify the workspace host; otherwise the panel shows the verified environment. Click **Connect** to start a temporary matching service on the project host. After connecting, choose a project inside the workspace; the plugin removes the service on disconnect. See [remote workspaces](${docs}/docs/remote-development.md). The separate \`${serverZip}\` archive is an independent standalone server and browser workspace. See [browser workspace](${docs}/docs/browser-workspace.md). The release tag contains the plugin tree only.`,
  '## VS Code extension',
  `The separate \`${vsix}\` package installs TeXPane as a VS Code 1.150 or later workspace extension, including on a Remote SSH workspace host. Install it with VS Code's **Install from VSIX** action. TeXPane stays disabled in Restricted Mode until the workspace is trusted, and compilation still needs explicit opt-in after trust. This release does not publish to a marketplace.`,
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

const serverBuild = await mkdtemp(path.join(tmpdir(), 'texpane-server-build-'));
let serverDigest;
try {
  const serverMetafile = await buildServer({ outDir: path.join(serverBuild, 'server'), release: true });
  const webMetafiles = await buildWeb({ outDir: path.join(serverBuild, 'web'), release: true });
  const dependencies = bundledDependencies([serverMetafile, ...webMetafiles], root);
  await writeFile(
    path.join(serverBuild, 'THIRD_PARTY_NOTICES.txt'),
    await thirdPartyNotices({ root, dependencies, pdfAssets: true })
  );
  await copyFile(path.join(root, 'LICENSE'), path.join(serverBuild, 'LICENSE'));

  const expectedServerFiles = await serverFiles(root);
  await verifyServerLayout(serverBuild, expectedServerFiles);
  for (const file of expectedServerFiles) {
    const target = path.join(serverBuild, file);
    await chmod(target, file === 'server/texpane-server.mjs' ? 0o755 : 0o644);
    await utimes(target, timestamp, timestamp);
  }

  const serverArchive = path.join(output, serverZip);
  await rm(serverArchive, { force: true });
  execFileSync('zip', ['-Xq', serverArchive, ...expectedServerFiles], {
    cwd: serverBuild,
    env: { ...process.env, TZ: 'UTC' }
  });

  const unpackedServer = await mkdtemp(path.join(tmpdir(), 'texpane-release-server-'));
  try {
    execFileSync('unzip', ['-q', serverArchive, '-d', unpackedServer]);
    await verifyServerLayout(unpackedServer, expectedServerFiles);
    for (const file of expectedServerFiles) {
      const data = await readFile(path.join(unpackedServer, file));
      if (!data.equals(await readFile(path.join(serverBuild, file)))) {
        throw new Error('Server ZIP mismatch in ' + file);
      }
    }
  } finally {
    await rm(unpackedServer, { recursive: true, force: true });
  }
  serverDigest = createHash('sha256')
    .update(await readFile(serverArchive))
    .digest('hex');
} finally {
  await rm(serverBuild, { recursive: true, force: true });
}

const digest = createHash('sha256')
  .update(await readFile(archive))
  .digest('hex');

const vsixResult = await packageVscode({
  root,
  build: true,
  outputFile: path.join(output, vsix),
  sourceDateEpoch: timestamp
});
if (path.resolve(vsixResult.outputFile) !== path.resolve(path.join(output, vsix))) {
  throw new Error('VSIX output path mismatch');
}
const vsixDigest = createHash('sha256')
  .update(await readFile(path.join(output, vsix)))
  .digest('hex');
if (vsixDigest !== vsixResult.digest) throw new Error('VSIX digest mismatch');

await writeFile(
  path.join(output, 'SHA256SUMS'),
  [`${digest}  ${zip}`, `${serverDigest}  ${serverZip}`, `${vsixDigest}  ${vsix}`].join('\n') + '\n'
);
await writeFile(path.join(output, 'NOTES.md'), notes + '\n');
console.log(tag, source, digest, serverDigest, vsixDigest);
