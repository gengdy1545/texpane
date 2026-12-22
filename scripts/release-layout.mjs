import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { vsixName } from './vscode-layout.mjs';

export function releaseAssets(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid release version');
  return {
    orca: `texpane-${version}-orca.zip`,
    vscode: vsixName(version)
  };
}

export function releaseChanges(changelog, version, tag = '') {
  if (tag && tag !== 'v' + version) throw new Error('Expected release tag v' + version);
  const sections = changelog
    .replaceAll('\r\n', '\n')
    .split(/^## /m)
    .slice(1)
    .map(section => section.trim().split('\n'));
  const matches = sections.filter(([heading]) => heading === version || heading === version + ' (Unreleased)');
  if (matches.length !== 1) throw new Error('Expected exactly one change log for ' + version);
  const [heading, ...lines] = matches[0];
  if (tag && heading !== version) throw new Error('Cannot publish an unreleased version');
  const body = lines.join('\n').trim();
  if (!body) throw new Error('Empty change log for ' + version);
  return body;
}

// Derive the file list from the version, never from the downloaded checksum file.
export async function releaseChecksums(dir, version) {
  const lines = [];
  for (const name of Object.values(releaseAssets(version))) {
    const file = path.join(dir, name);
    const info = await lstat(file);
    if (!info.isFile() || !info.size) throw new Error('Invalid release asset ' + name);
    const hash = createHash('sha256')
      .update(await readFile(file))
      .digest('hex');
    lines.push(hash + '  ' + name);
  }
  return lines.join('\n') + '\n';
}

export async function verifyReleaseChecksums(dir, version) {
  const actual = await readFile(path.join(dir, 'SHA256SUMS'), 'utf8');
  const expected = await releaseChecksums(dir, version);
  if (actual !== expected) throw new Error('SHA256SUMS does not match the release assets for ' + version);
}

export function releaseNotes(version, changes, source, repository) {
  const assets = releaseAssets(version);
  const docs = `${repository}/blob/${source}`;
  return (
    [
      changes,
      '## Install',
      `- **Orca Desktop** · Run \`orca plugin install gengdy1545/texpane@v${version}\` to install \`gengdy1545.texpane\`. Installing the extracted \`${assets.orca}\` folder creates a separate \`local.texpane\` installation. Review the [worker permissions](${docs}/SECURITY.md) before enabling it.`,
      `- **VS Code** · Choose **Extensions: Install from VSIX…** and select \`${assets.vscode}\`. See the [VS Code guide](${docs}/docs/vscode.md) for Remote SSH.`,
      '',
      'Install TeX, latexmk and SyncTeX where your project lives. Enable compilation only for projects you trust.',
      '',
      `[Source at build time](${repository}/tree/${source}) · [Getting started](${docs}/docs/getting-started.md) · The version tag contains the installable Orca plugin.`
    ].join('\n') + '\n'
  );
}

// Accept only artifacts created by this repository's CI on the exact release commit.
export function selectCandidate(run, artifacts, repo, sha) {
  if (
    run.repository.full_name !== repo ||
    run.head_repository.full_name !== repo ||
    run.path !== '.github/workflows/ci.yml' ||
    !['push', 'workflow_dispatch'].includes(run.event) ||
    run.head_branch !== 'master' ||
    run.head_sha !== sha ||
    run.status !== 'completed' ||
    run.conclusion !== 'success'
  ) {
    throw new Error('Expected successful master CI for the current commit');
  }
  const matches = artifacts.filter(item => item.name === 'texpane-candidate-' + sha);
  const [artifact] = matches;
  if (
    matches.length !== 1 ||
    artifact.expired !== false ||
    !Number.isSafeInteger(artifact.id) ||
    artifact.workflow_run?.id !== run.id ||
    artifact.workflow_run.head_sha !== sha ||
    !/^sha256:[a-f0-9]{64}$/.test(artifact.digest)
  ) {
    throw new Error('Expected one verified, unexpired CI artifact');
  }
  return { id: artifact.id, digest: artifact.digest.slice(7) };
}
