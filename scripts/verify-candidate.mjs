import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { repository, root } from './plugin-layout.mjs';
import {
  releaseAssets,
  releaseChanges,
  releaseNotes,
  selectCandidate,
  verifyReleaseChecksums
} from './release-layout.mjs';

const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, RUN_ID: runId, TAG: tag, GITHUB_OUTPUT: output } = process.env;
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
if (
  !/^[1-9]\d*$/.test(runId) ||
  !/^[a-f0-9]{40}$/.test(sha) ||
  tag !== 'v' + version ||
  repository !== 'https://github.com/' + repo
)
  throw new Error('Invalid release inputs');
const changes = releaseChanges(await readFile(path.join(root, 'CHANGELOG.md'), 'utf8'), version, tag);
const api = endpoint =>
  execFileSync('gh', ['api', 'repos/' + repo + '/' + endpoint], { maxBuffer: 64 * 1024 * 1024 });
const runPath = 'actions/runs/' + runId;
const run = JSON.parse(api(runPath));
const { artifacts } = JSON.parse(api(runPath + '/artifacts'));
const { id, digest } = selectCandidate(run, artifacts, repo, sha);
const bytes = api('actions/artifacts/' + id + '/zip');
if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Artifact digest mismatch');
const dir = await mkdtemp(path.join(tmpdir(), 'texpane-candidate-'));
try {
  const { orca, vscode } = releaseAssets(version);
  const zip = path.join(dir, 'candidate.zip');
  await writeFile(zip, bytes);
  execFileSync('unzip', ['-q', zip, orca, vscode, 'NOTES.md', 'SHA256SUMS'], { cwd: dir });
  await verifyReleaseChecksums(dir, version);
  if ((await readFile(path.join(dir, 'NOTES.md'), 'utf8')) !== releaseNotes(version, changes, sha, repository))
    throw new Error('Release notes differ from the source commit');
  for (const [file, manifest] of [
    [orca, 'orca-plugin.json'],
    [vscode, 'extension/package.json']
  ]) {
    const pkg = JSON.parse(execFileSync('unzip', ['-p', file, manifest], { cwd: dir }));
    if (pkg.version !== version) throw new Error('Version mismatch in ' + file);
  }
  await appendFile(output, 'artifact=' + id + '\ndigest=' + digest + '\n');
} finally {
  await rm(dir, { recursive: true, force: true });
}
