import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error - build scripts are plain Node ESM without declaration files.
import { buildServer } from '../../scripts/build.mjs';
// @ts-expect-error - packaging script is plain Node ESM without declaration files.
import { buildManagedAssetDefines, buildPlugin } from '../../scripts/package-plugin.mjs';
import { makeTempDir, removeDir } from '../helpers/fs.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const launcherPath = path.join(repoRoot, 'scripts/managed-remote/launcher.sh');
const managedAssetsEntry = path.join(repoRoot, 'plugin/src/managed-assets.ts');
const managedDefines = [
  'TEXPANE_MANAGED_LAUNCHER_SHA256',
  'TEXPANE_MANAGED_LAUNCHER_SOURCE',
  'TEXPANE_MANAGED_SERVER_SHA256',
  'TEXPANE_MANAGED_SERVER_SOURCE'
];

interface BuiltManagedAssets {
  defines: Record<string, string>;
  metafile: { inputs?: Record<string, unknown> };
}

interface ManagedAssets {
  launcherSource: string;
  payload: Buffer;
  sha256: string;
}

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await removeDir(dir).catch(() => undefined);
  }
});

async function tempDir(prefix = 'texpane-managed-assets-'): Promise<string> {
  const dir = await makeTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

async function compileManagedAssets(
  defines: Record<string, string>,
  dir: string,
  outfile = 'managed-assets.mjs'
): Promise<string> {
  const target = path.join(dir, outfile);
  await esbuild({
    absWorkingDir: repoRoot,
    entryPoints: [managedAssetsEntry],
    outfile: target,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: false,
    logLevel: 'silent',
    define: defines
  });
  return target;
}

async function importManagedAssets(outfile: string): Promise<{
  exports: Record<string, unknown>;
  getManagedAssets(): ManagedAssets;
}> {
  const module = (await import(pathToFileURL(outfile).href)) as Record<string, unknown> & {
    getManagedAssets(): ManagedAssets;
  };
  return { exports: module, getManagedAssets: module.getManagedAssets };
}

function guardDefines(
  serverSource: string,
  launcherSource = '#!/bin/sh\n# texpane-remote\nexit 0\n'
): Record<string, string> {
  return {
    TEXPANE_MANAGED_LAUNCHER_SOURCE: JSON.stringify(launcherSource),
    TEXPANE_MANAGED_LAUNCHER_SHA256: JSON.stringify(sha256Hex(Buffer.from(launcherSource, 'utf8'))),
    TEXPANE_MANAGED_SERVER_SOURCE: JSON.stringify(serverSource),
    TEXPANE_MANAGED_SERVER_SHA256: JSON.stringify(sha256Hex(Buffer.from(serverSource, 'utf8')))
  };
}

async function writeFixture(
  root: string,
  options: { serverSource?: string; launcherSource?: string } = {}
): Promise<{ managed: string; launcher: string }> {
  const serverDir = path.join(root, 'packages/server/src');
  const launcherDir = path.join(root, 'scripts/managed-remote');
  await fs.mkdir(serverDir, { recursive: true });
  await fs.mkdir(launcherDir, { recursive: true });
  const managed = path.join(serverDir, 'managed.ts');
  const launcher = path.join(launcherDir, 'launcher.sh');
  await fs.writeFile(managed, options.serverSource ?? "console.log('managed fixture');\n", 'utf8');
  await fs.writeFile(launcher, options.launcherSource ?? '#!/bin/sh\n# texpane-remote fixture\nexit 0\n', 'utf8');
  return { managed, launcher };
}

async function outputFiles(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const walk = async (current: string, prefix: string): Promise<void> => {
    for (const entry of (await fs.readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    )) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full, relative);
      else if (entry.isFile()) files.set(relative, await fs.readFile(full));
    }
  };
  await walk(dir, '');
  return files;
}

describe('managed remote asset build inputs', () => {
  it('embeds the exact workspace service bytes and launcher source deterministically', async () => {
    const serverDir = await tempDir('texpane-managed-server-release-');
    await buildServer({ outDir: serverDir, release: true });
    const expectedServer = await fs.readFile(path.join(serverDir, 'texpane-server.mjs'));
    const expectedLauncher = await fs.readFile(launcherPath, 'utf8');

    const tempParent = await tempDir('texpane-managed-server-temp-');
    const first = (await buildManagedAssetDefines({ tempParent })) as BuiltManagedAssets;
    expect(await fs.readdir(tempParent)).toEqual([]);
    const second = (await buildManagedAssetDefines({ tempParent })) as BuiltManagedAssets;
    expect(await fs.readdir(tempParent)).toEqual([]);
    expect(second.defines).toEqual(first.defines);
    expect(Object.keys(first.defines).sort()).toEqual(managedDefines);

    const serverSource = JSON.parse(first.defines.TEXPANE_MANAGED_SERVER_SOURCE as string) as string;
    const serverSha = JSON.parse(first.defines.TEXPANE_MANAGED_SERVER_SHA256 as string) as string;
    const launcherSource = JSON.parse(first.defines.TEXPANE_MANAGED_LAUNCHER_SOURCE as string) as string;
    const launcherSha = JSON.parse(first.defines.TEXPANE_MANAGED_LAUNCHER_SHA256 as string) as string;
    const invalid = spawnSync(process.execPath, [path.join(serverDir, 'texpane-server.mjs'), '--help'], {
      encoding: 'utf8',
      timeout: 5000
    });
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toBe('');
    expect(Buffer.from(serverSource, 'utf8').equals(expectedServer)).toBe(true);
    expect(serverSha).toBe(sha256Hex(expectedServer));
    expect(launcherSource).toBe(expectedLauncher);
    expect(launcherSha).toBe(sha256Hex(Buffer.from(expectedLauncher, 'utf8')));
    expect(first.metafile.inputs).toHaveProperty('packages/server/src/managed.ts');
    const serverInputs = Object.keys(first.metafile.inputs ?? {});
    expect(serverInputs.some(input => input.startsWith('node_modules/chokidar/'))).toBe(true);
    expect(serverInputs.some(input => input.startsWith('node_modules/readdirp/'))).toBe(true);
  });

  it('rejects symlinked server sources and launcher files that escape the checkout and cleans up', async () => {
    const outsideDir = await tempDir('texpane-managed-outside-');
    const outsideModule = path.join(outsideDir, 'outside.js');
    const outsideLauncher = path.join(outsideDir, 'launcher.sh');
    await fs.writeFile(outsideModule, "export const outside = 'secret';\n", 'utf8');
    await fs.writeFile(outsideLauncher, '#!/bin/sh\n# texpane-remote outside\nexit 0\n', 'utf8');

    const tempParent = await tempDir('texpane-managed-server-failure-');

    const escapedDependency = await tempDir('texpane-managed-fixture-dep-');
    const dependencyFixture = await writeFixture(escapedDependency, {
      serverSource: "import './outside.js';\nconsole.log('fixture');\n"
    });
    await fs.symlink(outsideModule, path.join(path.dirname(dependencyFixture.managed), 'outside.js'));
    await expect(buildManagedAssetDefines({ root: escapedDependency, tempParent })).rejects.toThrow(
      /outside the checkout|unavailable/
    );
    expect(await fs.readdir(tempParent)).toEqual([]);

    const escapedEntry = await tempDir('texpane-managed-fixture-entry-');
    const entryFixture = await writeFixture(escapedEntry);
    await fs.rm(entryFixture.managed);
    await fs.symlink(path.join(outsideDir, 'outside-entry.ts'), entryFixture.managed);
    await fs.writeFile(path.join(outsideDir, 'outside-entry.ts'), "console.log('outside entry');\n", 'utf8');
    await expect(buildManagedAssetDefines({ root: escapedEntry, tempParent })).rejects.toThrow(
      /outside the checkout|unavailable/
    );
    expect(await fs.readdir(tempParent)).toEqual([]);

    const linkedLauncher = await tempDir('texpane-managed-fixture-launcher-');
    const launcherFixture = await writeFixture(linkedLauncher);
    await fs.rm(launcherFixture.launcher);
    await fs.symlink(outsideLauncher, launcherFixture.launcher);
    await expect(buildManagedAssetDefines({ root: linkedLauncher, tempParent })).rejects.toThrow(/launcher/i);
    expect(await fs.readdir(tempParent)).toEqual([]);

    const linkedLauncherDir = await tempDir('texpane-managed-fixture-launcher-dir-');
    await fs.mkdir(path.join(linkedLauncherDir, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(linkedLauncherDir, 'packages/server/src'), { recursive: true });
    await fs.writeFile(
      path.join(linkedLauncherDir, 'packages/server/src/managed.ts'),
      "console.log('fixture');\n",
      'utf8'
    );
    await fs.symlink(outsideDir, path.join(linkedLauncherDir, 'scripts/managed-remote'));
    await expect(buildManagedAssetDefines({ root: linkedLauncherDir, tempParent })).rejects.toThrow(/launcher/i);
    expect(await fs.readdir(tempParent)).toEqual([]);
  });
});

describe('embedded managed assets module', () => {
  it('serves the matching launcher and server from an isolated installed module', async () => {
    const serverDir = await tempDir('texpane-managed-server-expected-');
    await buildServer({ outDir: serverDir });
    const expectedServer = await fs.readFile(path.join(serverDir, 'texpane-server.mjs'));
    const expectedLauncher = await fs.readFile(launcherPath, 'utf8');

    const tempParent = await tempDir('texpane-managed-server-temp-');
    const built = (await buildManagedAssetDefines({ tempParent })) as BuiltManagedAssets;

    const installedDir = await tempDir('texpane-managed-installed-');
    const outfile = await compileManagedAssets(built.defines, installedDir);
    const compiled = await fs.readFile(outfile, 'utf8');
    expect(compiled).not.toContain(repoRoot);
    expect(compiled).not.toContain(os.homedir());
    expect(compiled).not.toContain('TEXPANE_MANAGED_SERVER_SOURCE');
    expect(compiled).not.toContain('TEXPANE_MANAGED_LAUNCHER_SOURCE');

    const loaded = await importManagedAssets(outfile);
    expect(Object.keys(loaded.exports)).toEqual(['getManagedAssets']);
    const assets = loaded.getManagedAssets();
    expect(assets.launcherSource).toBe(expectedLauncher);
    expect(Buffer.isBuffer(assets.payload)).toBe(true);
    expect(assets.payload.equals(expectedServer)).toBe(true);
    expect(assets.sha256).toBe(sha256Hex(expectedServer));
    assets.payload[0] = 0;
    const fresh = loaded.getManagedAssets();
    expect(fresh.payload.equals(expectedServer)).toBe(true);

    const runner = `import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { getManagedAssets } from './managed-assets.mjs';
const assets = getManagedAssets();
if (!Buffer.isBuffer(assets.payload)) throw new Error('payload is not a Buffer');
await fs.writeFile('payload.bin', assets.payload);
await fs.writeFile('launcher.sh', assets.launcherSource, 'utf8');
const payloadSha256 = createHash('sha256').update(assets.payload).digest('hex');
const launcherSha256 = createHash('sha256').update(Buffer.from(assets.launcherSource, 'utf8')).digest('hex');
console.log(JSON.stringify({ sha256: assets.sha256, payloadSha256, launcherSha256, length: assets.payload.length }));
`;
    await fs.writeFile(path.join(installedDir, 'runner.mjs'), runner, 'utf8');
    const result = spawnSync(process.execPath, ['runner.mjs'], {
      cwd: installedDir,
      env: { PATH: process.env.PATH ?? '' },
      encoding: 'utf8',
      timeout: 20000
    });
    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout.trim()) as {
      sha256: string;
      payloadSha256: string;
      launcherSha256: string;
      length: number;
    };
    expect(report.sha256).toBe(sha256Hex(expectedServer));
    expect(report.payloadSha256).toBe(report.sha256);
    expect(report.length).toBe(expectedServer.length);
    expect(report.launcherSha256).toBe(sha256Hex(Buffer.from(expectedLauncher, 'utf8')));
    expect((await fs.readFile(path.join(installedDir, 'payload.bin'))).equals(expectedServer)).toBe(true);
    expect(await fs.readFile(path.join(installedDir, 'launcher.sh'), 'utf8')).toBe(expectedLauncher);
  });

  it('rejects missing, malformed and tampered embedded assets', async () => {
    const serverSource = '#!/usr/bin/env node\nconsole.log("guard");\n';
    const launcherSource = '#!/bin/sh\n# texpane-remote guard\nexit 0\n';
    const valid = guardDefines(serverSource, launcherSource);
    const cases: Array<{ name: string; defines: Record<string, string>; pattern: RegExp }> = [];
    for (const key of managedDefines) {
      const missing = { ...valid };
      delete missing[key];
      cases.push({ name: `missing ${key}`, defines: missing, pattern: /missing/i });
    }
    cases.push(
      {
        name: 'empty server source',
        defines: { ...valid, TEXPANE_MANAGED_SERVER_SOURCE: JSON.stringify('') },
        pattern: /missing|invalid/i
      },
      {
        name: 'empty launcher source',
        defines: { ...valid, TEXPANE_MANAGED_LAUNCHER_SOURCE: JSON.stringify('') },
        pattern: /missing|invalid/i
      },
      {
        name: 'non-string server source',
        defines: { ...valid, TEXPANE_MANAGED_SERVER_SOURCE: 'null' },
        pattern: /missing|invalid/i
      },
      {
        name: 'malformed server digest',
        defines: { ...valid, TEXPANE_MANAGED_SERVER_SHA256: JSON.stringify('A'.repeat(64)) },
        pattern: /digest|invalid/i
      },
      {
        name: 'tampered server source',
        defines: { ...valid, TEXPANE_MANAGED_SERVER_SOURCE: JSON.stringify(serverSource + '// tampered\n') },
        pattern: /integrity/i
      },
      {
        name: 'tampered server digest',
        defines: { ...valid, TEXPANE_MANAGED_SERVER_SHA256: JSON.stringify('0'.repeat(64)) },
        pattern: /integrity/i
      },
      {
        name: 'tampered launcher source',
        defines: { ...valid, TEXPANE_MANAGED_LAUNCHER_SOURCE: JSON.stringify(launcherSource + '# tampered\n') },
        pattern: /integrity/i
      },
      {
        name: 'tampered launcher digest',
        defines: { ...valid, TEXPANE_MANAGED_LAUNCHER_SHA256: JSON.stringify('0'.repeat(64)) },
        pattern: /integrity/i
      },
      {
        name: 'invalid launcher content',
        defines: guardDefines(serverSource, '#!/bin/sh\nexit 0\n'),
        pattern: /launcher.*invalid|invalid.*launcher/i
      }
    );

    for (const testCase of cases) {
      const dir = await tempDir('texpane-managed-guard-');
      const outfile = await compileManagedAssets(testCase.defines, dir);
      const loaded = await importManagedAssets(outfile);
      let caught: unknown;
      try {
        loaded.getManagedAssets();
      } catch (err) {
        caught = err;
      }
      expect(caught, testCase.name).toBeInstanceOf(Error);
      expect((caught as Error).message, testCase.name).toMatch(testCase.pattern);
      expect((caught as Error).message, testCase.name).not.toContain('console.log');
      expect((caught as Error).message, testCase.name).not.toContain(serverSource);
    }
  });
});

describe('plugin packaging with managed assets', () => {
  it('builds deterministically into isolated output with server dependency notices', async () => {
    const firstOut = await tempDir('texpane-plugin-out-first-');
    const secondOut = await tempDir('texpane-plugin-out-second-');
    const tempParent = await tempDir('texpane-plugin-temp-');

    await buildPlugin({ outDir: firstOut, tempParent });
    expect(await fs.readdir(tempParent)).toEqual([]);
    await buildPlugin({ outDir: secondOut, tempParent });
    expect(await fs.readdir(tempParent)).toEqual([]);

    const firstFiles = await outputFiles(firstOut);
    const secondFiles = await outputFiles(secondOut);
    expect([...firstFiles.keys()].sort()).toEqual([
      'THIRD_PARTY_NOTICES.txt',
      'editor/editor.css',
      'editor/editor.js',
      'editor/index.html',
      'panel.mjs',
      'worker.mjs'
    ]);
    expect([...secondFiles.keys()]).toEqual([...firstFiles.keys()]);
    for (const [file, content] of firstFiles) {
      expect(secondFiles.get(file)?.equals(content), file).toBe(true);
    }

    const notices = (firstFiles.get('THIRD_PARTY_NOTICES.txt') as Buffer).toString('utf8');
    for (const dependency of ['chokidar', 'readdirp']) {
      const { version } = JSON.parse(
        await fs.readFile(path.join(repoRoot, 'node_modules', dependency, 'package.json'), 'utf8')
      ) as { version: string };
      expect(notices).toContain(`${dependency} ${version}`);
    }
    const worker = firstFiles.get('worker.mjs') as Buffer;
    expect(worker.includes(Buffer.from(repoRoot))).toBe(false);
    expect(worker.includes(Buffer.from(os.homedir()))).toBe(false);
  });
});
