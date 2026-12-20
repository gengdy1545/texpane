import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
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
  it('verifies exactly the three versioned assets and detects changes after packaging', async ({
    onTestFinished
  }) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'texpane-sums-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const assets = releaseAssets(version);
    const names = ['texpane-1.2.3-orca.zip', 'texpane-1.2.3-server.zip', 'texpane-1.2.3.vsix'];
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
    await symlink(assets.server, vsix);
    await expect(verifyReleaseChecksums(dir, version)).rejects.toThrow(/Invalid release asset/);
  });
});
