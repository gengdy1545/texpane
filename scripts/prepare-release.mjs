import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildServer, buildWeb } from './build.mjs';
import { bundledDependencies, thirdPartyNotices } from './notices.mjs';
import { packageVscode } from './package-vscode.mjs';
import { files, root, stage, verifyLayout } from './plugin-layout.mjs';
import { releaseAssets, releaseChanges, releaseChecksums } from './release-layout.mjs';
import { serverFiles, verifyServerLayout } from './server-layout.mjs';

const { version, repository } = await verifyLayout(stage);
const assets = releaseAssets(version);
const changes = releaseChanges(await readFile(path.join(root, 'CHANGELOG.md'), 'utf8'), version, process.argv[2]);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const source = git('rev-parse', 'HEAD');
const timestamp = Number(git('show', '-s', '--format=%ct', 'HEAD'));
const output = path.join(root, 'dist', 'release');
const docs = `${repository}/blob/${source}`;
const notes = [
  changes,
  '## Install',
  `- **Orca Desktop** · Run \`orca plugin install gengdy1545/texpane@v${version}\` to install \`gengdy1545.texpane\`. Installing the extracted \`${assets.orca}\` folder creates a separate \`local.texpane\` installation. Review the [worker permissions](${docs}/SECURITY.md) before enabling it.`,
  `- **VS Code** · Choose **Extensions: Install from VSIX…** and select \`${assets.vscode}\`. See the [VS Code guide](${docs}/docs/vscode.md) for Remote SSH.`,
  `- **Browser** · Extract \`${assets.server}\` on the project host and follow the [browser guide](${docs}/docs/browser-workspace.md). Orca manages its own [remote service](${docs}/docs/remote-development.md).`,
  '',
  'Install TeX, latexmk and SyncTeX where your project lives. Enable compilation only for projects you trust.',
  '',
  `[Source at build time](${repository}/tree/${source}) · [Getting started](${docs}/docs/getting-started.md) · The version tag contains the installable Orca plugin.`
].join('\n');

async function packageZip(name, dir, entries, verify) {
  // Normalize file modes and ZIP timestamps across umasks and time zones.
  for (const file of entries) {
    const target = path.join(dir, file);
    await chmod(target, file === 'server/texpane-server.mjs' ? 0o755 : 0o644);
    await utimes(target, timestamp, timestamp);
  }
  const archive = path.join(output, name);
  await rm(archive, { force: true });
  execFileSync('zip', ['-Xq', archive, ...entries], { cwd: dir, env: { ...process.env, TZ: 'UTC' } });
  const unpacked = await mkdtemp(path.join(tmpdir(), 'texpane-release-'));
  try {
    execFileSync('unzip', ['-q', archive, '-d', unpacked]);
    await verify(unpacked);
    for (const file of entries) {
      const data = await readFile(path.join(unpacked, file));
      if (!data.equals(await readFile(path.join(dir, file)))) throw new Error('ZIP mismatch in ' + file);
    }
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
}

await mkdir(output, { recursive: true });
await packageZip(assets.orca, stage, files, verifyLayout);
const serverBuild = await mkdtemp(path.join(tmpdir(), 'texpane-server-build-'));
try {
  const server = await buildServer({ outDir: path.join(serverBuild, 'server'), release: true });
  const web = await buildWeb({ outDir: path.join(serverBuild, 'web'), release: true });
  const dependencies = bundledDependencies([server, ...web], root);
  await writeFile(
    path.join(serverBuild, 'THIRD_PARTY_NOTICES.txt'),
    await thirdPartyNotices({ root, dependencies, pdfAssets: true })
  );
  await copyFile(path.join(root, 'LICENSE'), path.join(serverBuild, 'LICENSE'));

  const entries = await serverFiles(root);
  await verifyServerLayout(serverBuild, entries);
  await packageZip(assets.server, serverBuild, entries, dir => verifyServerLayout(dir, entries));
} finally {
  await rm(serverBuild, { recursive: true, force: true });
}

await packageVscode({ root, outputFile: path.join(output, assets.vscode), sourceDateEpoch: timestamp });
const checksums = await releaseChecksums(output, version);
await writeFile(path.join(output, 'SHA256SUMS'), checksums);
await writeFile(path.join(output, 'NOTES.md'), notes + '\n');
console.log(`TeXPane ${version} from ${source}\n${checksums}`);
