import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { vsixName } from './vscode-layout.mjs';

export function releaseAssets(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid release version');
  return {
    orca: `texpane-${version}-orca.zip`,
    server: `texpane-${version}-server.zip`,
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
