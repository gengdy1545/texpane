import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error - release scripts are plain ESM without declaration files.
const release = await import('../../scripts/release-layout.mjs');
// @ts-expect-error - release scripts are plain ESM without declaration files.
const orca = await import('../../scripts/plugin-layout.mjs');
const { releaseAssets, releaseChanges, releaseChecksums, verifyReleaseChecksums } = release;

const version = '1.2.3';
const current = '## 1.2.3\n\n- New preview';
const changelog = '# Changes\n\n' + current + '\n\n## 1.2.2\n\n- Previous release\n';

describe('release notes and version gate', () => {
  it('keeps the lockfile aligned with the root and all release workspaces', async () => {
    const manifest = JSON.parse(await readFile(path.join(orca.root, 'package.json'), 'utf8'));
    const lock = JSON.parse(await readFile(path.join(orca.root, 'package-lock.json'), 'utf8'));
    expect(lock.version).toBe(manifest.version);
    expect(lock.packages[''].version).toBe(manifest.version);
    for (const entry of await readdir(path.join(orca.root, 'packages'), { withFileTypes: true })) {
      if (entry.isDirectory())
        expect(lock.packages['packages/' + entry.name]?.version, entry.name).toBe(manifest.version);
    }
  });

  it('extracts only the requested notes and accepts candidates before sign-off', () => {
    expect(releaseChanges(changelog.replaceAll('\n', '\r\n'), version, 'v1.2.3')).toBe('- New preview');
    const draft = changelog.replace(version, version + ' (Unreleased)');
    expect(releaseChanges(draft, version)).toBe('- New preview');
    expect(() => releaseChanges(draft, version, 'v1.2.3')).toThrow(/unreleased/);
  });

  it('rejects mismatched tags, empty, missing and duplicate sections', () => {
    expect(() => releaseChanges(changelog, version, 'v1.2.4')).toThrow(/tag/);
    for (const text of ['# Changes', '## 1.2.3\n', changelog + current]) {
      expect(() => releaseChanges(text, version)).toThrow(/change log/);
    }
  });
});

describe('Orca release identity', () => {
  it('keeps the repository and plugin ID but leaves the publisher to Orca', async ({ onTestFinished }) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'texpane-orca-layout-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    for (const file of orca.files) {
      const target = path.join(dir, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, 'fixture');
    }
    const source = JSON.parse(await readFile(path.join(orca.plugin, 'orca-plugin.json'), 'utf8'));
    expect(source).not.toHaveProperty('publisher');
    const valid = { ...source, repository: 'https://github.com/gengdy1545/texpane' };
    const manifest = path.join(dir, 'orca-plugin.json');
    await writeFile(manifest, JSON.stringify(valid));
    await expect(orca.verifyLayout(dir)).resolves.toEqual(valid);
    for (const change of [{ publisher: 'gengdy1545' }, { id: 'other' }, { repository: undefined }]) {
      await writeFile(manifest, JSON.stringify({ ...valid, ...change }));
      await expect(orca.verifyLayout(dir)).rejects.toThrow(/release identity/);
    }
  });
});

describe('distribution checksums', () => {
  it('verifies both versioned extensions and detects changes after packaging', async ({ onTestFinished }) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'texpane-sums-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const assets = releaseAssets(version);
    const names = ['texpane-1.2.3-orca.zip', 'texpane-1.2.3.vsix'];
    expect(Object.values(assets)).toEqual(names);
    for (const name of names) await writeFile(path.join(dir, name), name);
    const sums = await releaseChecksums(dir, version);
    const manifest = path.join(dir, 'SHA256SUMS');
    for (const bad of [sums.slice(sums.indexOf('\n') + 1), sums + sums, sums.replace(names[0]!, '../other')]) {
      await writeFile(manifest, bad);
      await expect(verifyReleaseChecksums(dir, version)).rejects.toThrow(/SHA256SUMS/);
    }
    await writeFile(manifest, sums);
    await verifyReleaseChecksums(dir, version);
    const vsix = path.join(dir, assets.vscode);
    await writeFile(vsix, 'changed');
    await expect(verifyReleaseChecksums(dir, version)).rejects.toThrow(/SHA256SUMS/);
    await rm(vsix);
    await symlink(assets.orca, vsix);
    await expect(verifyReleaseChecksums(dir, version)).rejects.toThrow(/Invalid release asset/);
  });
});

describe('release candidate provenance', () => {
  const repo = 'owner/project';
  const sha = 'a'.repeat(40);
  const run = {
    id: 10,
    repository: { full_name: repo },
    head_repository: { full_name: repo },
    path: '.github/workflows/ci.yml',
    event: 'push',
    head_branch: 'master',
    head_sha: sha,
    status: 'completed',
    conclusion: 'success'
  };
  const artifact = {
    id: 12,
    workflow_run: { id: 10, head_sha: sha },
    expired: false,
    name: 'texpane-candidate-' + sha,
    digest: 'sha256:' + 'b'.repeat(64)
  };
  it.each(['push', 'workflow_dispatch'])('accepts a successful master %s', event => {
    expect(release.selectCandidate({ ...run, event }, [artifact], repo, sha)).toEqual({
      id: 12,
      digest: 'b'.repeat(64)
    });
  });
  it('rejects forks, other workflows, pull requests, stale builds and failed runs', () => {
    for (const change of [
      { head_repository: { full_name: 'fork/project' } },
      { path: '.github/workflows/quality.yml' },
      { event: 'pull_request' },
      { head_branch: 'feature' },
      { head_sha: 'other' },
      { status: 'in_progress' },
      { conclusion: 'failure' }
    ]) {
      expect(() => release.selectCandidate({ ...run, ...change }, [artifact], repo, sha)).toThrow(/master CI/);
    }
  });
  it('rejects missing, ambiguous, expired and mismatched artifacts', () => {
    for (const artifacts of [
      [],
      [artifact, artifact],
      [{ ...artifact, expired: true }],
      [{ ...artifact, workflow_run: { id: 11, head_sha: sha } }],
      [{ ...artifact, digest: 'invalid' }]
    ]) {
      expect(() => release.selectCandidate(run, artifacts, repo, sha)).toThrow(/artifact/);
    }
  });
});
