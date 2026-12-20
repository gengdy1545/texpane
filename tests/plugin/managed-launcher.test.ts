import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { TEXPANE_VERSION } from '@texpane/core';
import {
  ManagedRemoteError,
  buildRemoteCommand,
  createManagedRemoteLaunchPlan,
  encodeLaunchHeader,
  encodeLaunchInput,
  sha256Hex,
  shellQuote
} from '../../scripts/managed-remote/remote-command.mjs';
// @ts-expect-error - build scripts are plain Node ESM without declaration files.
import { buildServer } from '../../scripts/build.mjs';
import { makeTempDir, removeDir } from '../helpers/fs.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const launcherPath = path.join(repoRoot, 'scripts/managed-remote/launcher.sh');

async function readLauncherSource(): Promise<string> {
  return fs.readFile(launcherPath, 'utf8');
}
const toolNames = [
  'sh',
  'mktemp',
  'dd',
  'wc',
  'cat',
  'rm',
  'chmod',
  'mkdir',
  'mkfifo',
  'sleep',
  'true',
  'id',
  'ls',
  'stat',
  'sort',
  'uname',
  'sha256sum',
  'shasum',
  'openssl'
];
const ORCA_NODE_PINS = {
  x64: {
    sha256: 'a7ec1b37e6ff9d187e4198c5b6df9a4eb1c74dd31804fb3bac55cc4ceca1ac01',
    size: 126891984
  },
  arm64: {
    sha256: '8f9c2a55879e9705cb285b6cdd649d95df642c6720f052cb30f300d2677da99f',
    size: 123446736
  }
} as const;
const toolDirs = ['/bin', '/usr/bin', '/usr/sbin', '/sbin', '/usr/local/bin'];

const tempDirs: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    try {
      child.stdin.destroy();
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
  for (const dir of tempDirs.splice(0)) {
    await removeDir(dir).catch(() => undefined);
  }
});

async function sandbox(): Promise<{ root: string; home: string; runtime: string; tmp: string; project: string }> {
  const root = await makeTempDir('texpane-managed-launcher-');
  tempDirs.push(root);
  const home = path.join(root, 'home');
  const runtime = path.join(root, 'runtime');
  const tmp = path.join(root, 'tmp');
  const project = path.join(root, 'project');
  for (const dir of [home, runtime, tmp, project]) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  }
  await fs.chmod(runtime, 0o700);
  return { root, home, runtime, tmp, project };
}

function baseEnv(
  box: { root: string; home: string; runtime: string; tmp: string },
  extra: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  return {
    ...env,
    HOME: box.home,
    XDG_RUNTIME_DIR: box.runtime,
    XDG_STATE_HOME: path.join(box.home, 'state'),
    XDG_CONFIG_HOME: path.join(box.home, 'config'),
    XDG_DATA_HOME: path.join(box.home, 'data'),
    TMPDIR: box.tmp,
    ...extra
  };
}

async function findTool(name: string): Promise<string | null> {
  for (const dir of toolDirs) {
    const candidate = path.join(dir, name);
    try {
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* continue */
    }
  }
  return null;
}

async function makeToolBin(
  dir: string,
  options: { node?: 'none' | 'fake24' | 'fake10' | 'custom'; nodeScript?: string } = {}
): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  for (const tool of toolNames) {
    const target = await findTool(tool);
    if (!target) continue;
    const link = path.join(dir, tool);
    await fs.symlink(target, link).catch(() => undefined);
  }
  if (options.node === 'fake24') {
    await writeExecutable(path.join(dir, 'node'), fakeNodeScript('v24.0.0'));
  } else if (options.node === 'fake10') {
    await writeExecutable(path.join(dir, 'node'), fakeNodeScript('v10.24.1'));
  } else if (options.node === 'custom' && options.nodeScript) {
    await writeExecutable(path.join(dir, 'node'), options.nodeScript);
  }
}

async function writeExecutable(file: string, content: string): Promise<void> {
  await fs.writeFile(file, content, 'utf8');
  await fs.chmod(file, 0o700);
}

async function makeFakeUnameBin(dir: string, os: string, arch: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await writeExecutable(
    path.join(dir, 'uname'),
    `#!/bin/sh
case "\${1:-}" in
  -s) printf '%s\\n' '${os}' ;;
  -m) printf '%s\\n' '${arch}' ;;
  *) printf '%s\\n' '${os}' ;;
esac
`
  );
}

async function makeOrcaFallback(
  home: string,
  pin: { sha256: string; size?: number },
  candidate: { content?: string; symlinkTo?: string; mode?: number; dirMode?: number }
): Promise<{ dir: string; candidate: string }> {
  const dir = path.join(home, '.orca-remote', 'runtimes', `node-${pin.sha256}`);
  const bin = path.join(dir, 'bin');
  await fs.mkdir(bin, { recursive: true, mode: 0o700 });
  for (const part of [path.join(home, '.orca-remote'), path.join(home, '.orca-remote', 'runtimes'), dir, bin]) {
    await fs.chmod(part, candidate.dirMode ?? 0o700);
  }
  const node = path.join(bin, 'node');
  if (candidate.symlinkTo) {
    await fs.symlink(candidate.symlinkTo, node);
  } else if (candidate.content !== undefined) {
    await writeExecutable(node, candidate.content);
    await fs.chmod(node, candidate.mode ?? 0o700);
  }
  return { dir, candidate: node };
}

function fakeNodeScript(version: string): string {
  return `#!/bin/sh
if [ "\${1:-}" = "--version" ]; then
  if [ -n "\${FAKE_NODE_VERSION_ENV:-}" ]; then
    printf '%s\\n' "\${NODE_OPTIONS-__UNSET__}" > "$FAKE_NODE_VERSION_ENV"
  fi
  printf '%s\\n' '${version}'
  exit 0
fi
echo $$ > "\${FAKE_NODE_PIDFILE:-/dev/null}"
pwd > "\${FAKE_NODE_CWD:-/dev/null}"
printf '%s\\n' "$@" > "\${FAKE_NODE_ARGS:-/dev/null}"
printf '%s\\n' "\${NODE_OPTIONS-__UNSET__}" > "\${FAKE_NODE_NODE_OPTIONS:-/dev/null}"
printf '%s\\n' "\${NODE_PATH-__UNSET__}" > "\${FAKE_NODE_NODE_PATH:-/dev/null}"
trap 'exit 0' TERM INT HUP
printf '%s\\n' "\${FAKE_NODE_STARTUP_JSON}"
while :; do sleep 0.1; done
`;
}

function fakeNodeHangScript(version: string): string {
  return `#!/bin/sh
if [ "\${1:-}" = "--version" ]; then
  printf '%s\\n' '${version}'
  exit 0
fi
echo $$ > "\${FAKE_NODE_PIDFILE:-/dev/null}"
trap 'exit 0' TERM INT HUP
while :; do sleep 0.1; done
`;
}

function fakeNodeInvalidScript(version: string): string {
  return `#!/bin/sh
if [ "\${1:-}" = "--version" ]; then
  printf '%s\\n' '${version}'
  exit 0
fi
echo $$ > "\${FAKE_NODE_PIDFILE:-/dev/null}"
trap 'exit 0' TERM INT HUP
printf 'not-json\\n'
while :; do sleep 0.1; done
`;
}

function fakeNodeExitScript(version: string, startupJson: string): string {
  return `#!/bin/sh
if [ "\${1:-}" = "--version" ]; then
  printf '%s\\n' '${version}'
  exit 0
fi
printf '%s\\n' '${startupJson}'
exit 0
`;
}

interface RunningLauncher {
  child: ChildProcessWithoutNullStreams;
  nextLine(timeoutMs?: number): Promise<string>;
  waitExit(timeoutMs?: number): Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stderr(): string;
  stdout(): string;
}

function startProcess(command: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string): RunningLauncher {
  const child = spawn(command, args, {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...(cwd ? { cwd } : {})
  });
  children.push(child);
  child.stdin.on('error', () => undefined);
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const closePromise = new Promise<void>(resolve => {
    child.once('close', () => resolve());
  });
  async function nextLine(timeoutMs = 10000): Promise<string> {
    const start = Date.now();
    for (;;) {
      const index = stdout.indexOf('\n');
      if (index >= 0) {
        const line = stdout.slice(0, index);
        stdout = stdout.slice(index + 1);
        return line;
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for startup line. stderr: ${stderr}`);
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  async function waitExit(timeoutMs = 10000): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Timed out waiting for launcher exit. stderr: ${stderr}`)),
        timeoutMs
      );
    });
    try {
      await Promise.race([closePromise, timeout]);
      return await exitPromise;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return {
    child,
    nextLine,
    waitExit,
    stderr: () => stderr,
    stdout: () => stdout
  };
}

function startLauncherArgs(
  launcherSource: string,
  options: { project: string; sha256: string; length: number; nodePath?: string; timeout?: number },
  env: NodeJS.ProcessEnv,
  shell = '/bin/sh'
): RunningLauncher {
  const args = [
    '-c',
    launcherSource,
    'texpane-remote',
    options.project,
    options.sha256,
    String(options.length),
    options.nodePath ?? '',
    String(options.timeout ?? 15)
  ];
  return startProcess(shell, args, env);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

async function runtimeEntries(runtimeBase: string): Promise<string[]> {
  return fs.readdir(runtimeBase);
}

async function readRuntimeFiles(dir: string): Promise<Array<{ file: string; content: Buffer }>> {
  const out: Array<{ file: string; content: Buffer }> = [];
  const walk = async (current: string): Promise<void> => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push({ file: full, content: await fs.readFile(full) });
    }
  };
  await walk(dir);
  return out;
}

async function waitForProcessGone(pid: number, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    if (Date.now() - start > timeoutMs) throw new Error(`Process ${pid} is still alive.`);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}

function processArgsFor(marker: string): string[] {
  const result = spawnSync('ps', ['-axo', 'pid=,ppid=,args='], { encoding: 'utf8' });
  if (result.status !== 0) return [];
  return result.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.includes(marker));
}

const FAKE_STARTUP_JSON = `{"url":"http://127.0.0.1:43127/","launchUrl":"http://127.0.0.1:43127/#token=fake-token-123456","token":"fake-token-123456","port":43127,"host":"127.0.0.1","projectRoot":"/fake/project","stateDir":"/fake/state","version":"${TEXPANE_VERSION}"}`;

interface StartupData {
  url: string;
  launchUrl: string;
  token: string;
  port: number;
  host: string;
  projectRoot: string;
  stateDir: string;
  version: string;
}

function parseStartupLine(line: string): StartupData {
  const parsed = JSON.parse(line) as Record<string, unknown>;
  expect(parsed.host).toBe('127.0.0.1');
  expect(typeof parsed.url).toBe('string');
  expect(typeof parsed.launchUrl).toBe('string');
  expect(typeof parsed.token).toBe('string');
  expect(typeof parsed.port).toBe('number');
  expect(typeof parsed.projectRoot).toBe('string');
  expect(typeof parsed.stateDir).toBe('string');
  expect(typeof parsed.version).toBe('string');
  const launch = new URL(parsed.launchUrl as string);
  expect(launch.origin).toBe(`http://127.0.0.1:${String(parsed.port)}`);
  expect(`${launch.origin}${launch.pathname}${launch.search}`).toBe(parsed.url);
  expect(launch.hash.startsWith('#token=')).toBe(true);
  const fragment = new URLSearchParams(launch.hash.slice('#'.length));
  expect([...fragment.keys()]).toEqual(['token']);
  expect(fragment.get('token')).toBe(parsed.token);
  return parsed as unknown as StartupData;
}

describe('managed remote launcher helpers', () => {
  it('reads the launcher source', async () => {
    const source = await readLauncherSource();
    expect(source).toContain('texpane-remote');
    expect(source).toContain('set -u');
  });

  it('encodes the launch header and payload framing', () => {
    const payload = Buffer.from('console.log("ok");\n', 'utf8');
    const sha256 = sha256Hex(payload);
    const header = encodeLaunchHeader({ sha256, length: payload.length });
    expect(header.length).toBe(82);
    expect(header.toString('ascii', 0, 17)).toBe(`${payload.length.toString(16).padStart(16, '0')}\n`);
    expect(header.toString('ascii', 17, 82)).toBe(`${sha256}\n`);
    const input = encodeLaunchInput(payload);
    expect(input.length).toBe(82 + payload.length);
    expect(input.subarray(82).equals(payload)).toBe(true);
    expect(() => encodeLaunchInput(payload, { length: payload.length + 1 })).toThrow(ManagedRemoteError);
    expect(() => encodeLaunchHeader({ sha256: 'A'.repeat(64), length: 1 })).toThrow(ManagedRemoteError);
  });

  it('quotes shell arguments and validates the remote command', () => {
    expect(shellQuote("a'b")).toBe("'a'\\''b'");
    expect(() => shellQuote('a\0b')).toThrow(ManagedRemoteError);
    const command = buildRemoteCommand({
      launcherSource: 'echo "$1"',
      project: '/tmp/project with spaces',
      payloadSha256: 'a'.repeat(64),
      payloadLength: 12,
      nodePath: '/opt/node24/bin/node',
      startupTimeoutSeconds: 9
    });
    expect(command).toContain('\'echo "$1"\'');
    expect(command).toContain("'/tmp/project with spaces'");
    expect(command).toContain("'/opt/node24/bin/node'");
    expect(command).toContain("'9'");
    expect(() =>
      buildRemoteCommand({
        launcherSource: 'true',
        project: 'relative/project',
        payloadSha256: 'a'.repeat(64),
        payloadLength: 1
      })
    ).toThrow(ManagedRemoteError);
    expect(() =>
      buildRemoteCommand({
        launcherSource: 'true',
        project: '/tmp/bad\nproject',
        payloadSha256: 'a'.repeat(64),
        payloadLength: 1
      })
    ).toThrow(ManagedRemoteError);
    expect(() =>
      buildRemoteCommand({
        launcherSource: 'true',
        project: '/tmp/project',
        payloadSha256: 'a'.repeat(64),
        payloadLength: 1,
        startupTimeoutSeconds: 0
      })
    ).toThrow(ManagedRemoteError);
  });

  it('creates a bundle-safe production launch plan from in-memory source and server bytes', async () => {
    const source = await readLauncherSource();
    const serverJs = Buffer.from('console.log("server");\n');
    const digest = sha256Hex(serverJs);
    const plan = createManagedRemoteLaunchPlan({
      launcherSource: source,
      serverJs,
      expectedSha256: digest,
      project: '/srv/project',
      nodePath: '/opt/node24/bin/node',
      startupTimeoutSeconds: 7
    });
    expect(plan.command).toContain("'/srv/project'");
    expect(plan.command).toContain("'/opt/node24/bin/node'");
    expect(plan.command).toContain("'7'");
    expect(plan.stdin.equals(encodeLaunchInput(serverJs, { sha256: digest, length: serverJs.length }))).toBe(true);
    try {
      createManagedRemoteLaunchPlan({
        launcherSource: source,
        serverJs,
        expectedSha256: '0'.repeat(64),
        project: '/srv/project'
      });
      throw new Error('Expected plan creation to reject a digest mismatch.');
    } catch (err) {
      expect(err).toBeInstanceOf(ManagedRemoteError);
      expect((err as ManagedRemoteError).code).toBe('payload_hash_mismatch');
    }
    expect(() =>
      createManagedRemoteLaunchPlan({
        launcherSource: '',
        serverJs,
        expectedSha256: digest,
        project: '/srv/project'
      })
    ).toThrow(ManagedRemoteError);
    const uintPlan = createManagedRemoteLaunchPlan({
      launcherSource: source,
      serverJs: new Uint8Array(serverJs),
      expectedSha256: digest,
      project: '/srv/project'
    });
    expect(uintPlan.stdin.equals(plan.stdin)).toBe(true);
  });

  it('keeps the production module free of fs, import.meta.url and shell unzip dependencies', async () => {
    const moduleSource = await fs.readFile(
      path.join(repoRoot, 'scripts/managed-remote/remote-command.mjs'),
      'utf8'
    );
    expect(moduleSource).not.toContain('import.meta.url');
    expect(moduleSource).not.toContain('node:fs');
    expect(moduleSource).not.toContain('node:child_process');
    expect(moduleSource).not.toContain('unzip');
    expect(moduleSource).not.toContain('build-payload');
  });
});

describe('managed Node discovery', () => {
  async function probe(box: Awaited<ReturnType<typeof sandbox>>, tools: string) {
    const payload = Buffer.from('test');
    const launcher = startLauncherArgs(
      await readLauncherSource(),
      { project: box.project, sha256: sha256Hex(payload), length: payload.length },
      baseEnv(box, { PATH: tools, FAKE_NODE_STARTUP_JSON: FAKE_STARTUP_JSON })
    );
    launcher.child.stdin.write(encodeLaunchInput(payload));
    return launcher;
  }

  async function userNode(home: string, relative: string, content: string) {
    const file = path.join(home, relative, 'bin/node');
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeExecutable(file, content);
    return file;
  }

  it.each(['.local', '.local/node22', '.local/node24', '.nvm/versions/node/v22.10.0'])(
    'finds a trusted Node in %s with an old SSH PATH',
    async relative => {
      const box = await sandbox();
      const tools = path.join(box.root, 'tools');
      await makeToolBin(tools, { node: 'fake10' });
      await userNode(box.home, relative, fakeNodeScript('v22.0.0'));
      const marker = path.join(box.home, 'PROFILE_EXECUTED');
      await fs.writeFile(path.join(box.home, '.profile'), `: > "${marker}"\n`);
      if (relative.startsWith('.nvm')) {
        await userNode(box.home, '.nvm/versions/node/v22.9.0', `#!/bin/sh\n: > "${marker}"\nexit 1\n`);
      }
      const launcher = await probe(box, tools);
      expect(await launcher.nextLine()).toBe(FAKE_STARTUP_JSON);
      launcher.child.stdin.end();
      expect((await launcher.waitExit()).code).toBe(0);
      expect(await pathExists(marker)).toBe(false);
      expect(await runtimeEntries(box.runtime)).toEqual([]);
    }
  );

  it('prefers a compatible SSH PATH and never probes a home installation in that case', async () => {
    const box = await sandbox();
    const tools = path.join(box.root, 'tools');
    await makeToolBin(tools, { node: 'custom', nodeScript: fakeNodeScript('v22.0.0') });
    const marker = path.join(box.home, 'UNUSED');
    await userNode(box.home, '.local', `#!/bin/sh\n: > "${marker}"\nexit 1\n`);
    const launcher = await probe(box, tools);
    expect(await launcher.nextLine()).toBe(FAKE_STARTUP_JSON);
    launcher.child.stdin.end();
    expect((await launcher.waitExit()).code).toBe(0);
    expect(await pathExists(marker)).toBe(false);
  });

  it.each(['symlink', 'writable directory', 'writable executable'])(
    'never executes a home candidate with a %s',
    async kind => {
      const box = await sandbox();
      const tools = path.join(box.root, 'tools');
      await makeToolBin(tools, { node: 'none' });
      const marker = path.join(box.home, 'UNSAFE');
      const file = await userNode(box.home, '.nvm/versions/node/v24.1.0', `#!/bin/sh\n: > "${marker}"\nexit 1\n`);
      if (kind === 'symlink') {
        await fs.rename(file, file + '.real');
        await fs.symlink(file + '.real', file);
      } else {
        await fs.chmod(kind === 'writable directory' ? path.dirname(file) : file, 0o777);
      }
      const launcher = await probe(box, tools);
      expect((await launcher.waitExit()).code).toBe(9);
      expect(launcher.stderr()).toContain('node_runtime_invalid');
      expect(await pathExists(marker)).toBe(false);
      expect(await runtimeEntries(box.runtime)).toEqual([]);
    }
  );
});

describe('managed remote launcher Orca Node fallback', () => {
  it.each([
    ['private parent', true],
    ['traversable parent', false],
    ['writable home', false],
    ['world-writable directory', false],
    ['group-writable binary', false],
    ['symlinked directory', false],
    ['altered binary', false]
  ] as const)('checks group-writable Orca runtime directories with a %s', async (scenario, allowed) => {
    const box = await sandbox();
    const tools = path.join(box.root, 'tools');
    await makeToolBin(tools, { node: 'custom', nodeScript: '#!/bin/sh\necho v12.22.9\n' });
    await makeFakeUnameBin(path.join(box.root, 'linux'), 'Linux', 'x86_64');

    // Pin the small fixture in this test's launcher only. Exercise real stat and SHA-256 checks.
    const content = fakeNodeScript('v24.22.3');
    const pin = { sha256: sha256Hex(Buffer.from(content)), size: Buffer.byteLength(content) };
    const source = (await readLauncherSource())
      .replace(`von_sha=${ORCA_NODE_PINS.x64.sha256}`, `von_sha=${pin.sha256}`)
      .replace(`von_size=${ORCA_NODE_PINS.x64.size}`, `von_size=${pin.size}`);
    const { dir, candidate } = await makeOrcaFallback(box.home, pin, { content, mode: 0o755, dirMode: 0o775 });
    await fs.chmod(box.home, scenario === 'writable home' ? 0o775 : 0o755);
    await fs.chmod(path.join(box.home, '.orca-remote'), scenario === 'traversable parent' ? 0o755 : 0o700);
    if (scenario === 'world-writable directory') await fs.chmod(dir, 0o777);
    if (scenario === 'group-writable binary') await fs.chmod(candidate, 0o775);
    if (scenario === 'altered binary') await fs.writeFile(candidate, content.replace('v24.22.3', 'v24.22.4'));
    if (scenario === 'symlinked directory') {
      await fs.rename(dir, dir + '.real');
      await fs.symlink(dir + '.real', dir);
    }

    const marker = path.join(box.root, 'version-probed');
    const payload = Buffer.from('test');
    const launcher = startLauncherArgs(
      source,
      { project: box.project, sha256: sha256Hex(payload), length: payload.length },
      baseEnv(box, {
        PATH: `${path.join(box.root, 'linux')}:${tools}`,
        FAKE_NODE_VERSION_ENV: marker,
        FAKE_NODE_STARTUP_JSON: FAKE_STARTUP_JSON
      })
    );
    launcher.child.stdin.write(encodeLaunchInput(payload));
    if (allowed) {
      expect(await launcher.nextLine()).toBe(FAKE_STARTUP_JSON);
      launcher.child.stdin.end();
    }
    expect((await launcher.waitExit()).code, launcher.stderr()).toBe(allowed ? 0 : 9);
    if (!allowed) expect(launcher.stderr()).toContain('node_runtime_invalid');
    expect(await pathExists(marker)).toBe(allowed);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('rejects a fallback candidate with a wrong digest or size without executing it', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'none' });
    const unameBin = path.join(box.root, 'uname-linux-x64');
    await makeFakeUnameBin(unameBin, 'Linux', 'x86_64');
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const input = encodeLaunchInput(payload);
    const marker = path.join(box.home, 'FALLBACK_EXECUTED');
    const script = `#!/bin/sh
if [ "\${1:-}" = "--version" ]; then
  printf '%s\\n' 'v24.22.3'
  exit 0
fi
: > "${marker}"
printf '%s\\n' '${FAKE_STARTUP_JSON}'
while :; do sleep 0.1; done
`;
    const env = baseEnv(box, { PATH: `${unameBin}:${toolBin}` });

    await makeOrcaFallback(box.home, ORCA_NODE_PINS.x64, { content: script });
    const wrongSize = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      env
    );
    wrongSize.child.stdin.write(input);
    const wrongSizeExit = await wrongSize.waitExit();
    expect(wrongSizeExit.code).toBe(9);
    expect(wrongSize.stderr()).toContain('node_runtime_invalid');
    expect(await pathExists(marker)).toBe(false);
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    const { candidate } = await makeOrcaFallback(box.home, ORCA_NODE_PINS.x64, { content: script });
    await fs.truncate(candidate, ORCA_NODE_PINS.x64.size);
    const wrongDigest = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      env
    );
    wrongDigest.child.stdin.write(input);
    const wrongDigestExit = await wrongDigest.waitExit(15000);
    expect(wrongDigestExit.code).toBe(9);
    expect(wrongDigest.stderr()).toContain('node_runtime_invalid');
    expect(await pathExists(marker)).toBe(false);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('rejects symlinked, group-writable and non-Linux fallback candidates without executing them', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'none' });
    const linuxUname = path.join(box.root, 'uname-linux-x64');
    await makeFakeUnameBin(linuxUname, 'Linux', 'x86_64');
    const darwinUname = path.join(box.root, 'uname-darwin');
    await makeFakeUnameBin(darwinUname, 'Darwin', 'arm64');
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const input = encodeLaunchInput(payload);
    const marker = path.join(box.home, 'FALLBACK_EXECUTED');
    const script = `#!/bin/sh
if [ "\${1:-}" = "--version" ]; then
  printf '%s\\n' 'v24.22.3'
  exit 0
fi
: > "${marker}"
printf '%s\\n' '${FAKE_STARTUP_JSON}'
while :; do sleep 0.1; done
`;
    const linuxEnv = baseEnv(box, { PATH: `${linuxUname}:${toolBin}` });
    const darwinEnv = baseEnv(box, { PATH: `${darwinUname}:${toolBin}` });

    const target = path.join(box.root, 'outside-node');
    await writeExecutable(target, script);
    await makeOrcaFallback(box.home, ORCA_NODE_PINS.x64, { symlinkTo: target });
    const symlinked = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      linuxEnv
    );
    symlinked.child.stdin.write(input);
    const symlinkExit = await symlinked.waitExit();
    expect(symlinkExit.code).toBe(9);
    expect(symlinked.stderr()).toContain('node_runtime_invalid');
    expect(await pathExists(marker)).toBe(false);
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    await fs.rm(path.join(box.home, '.orca-remote'), { recursive: true, force: true });
    await makeOrcaFallback(box.home, ORCA_NODE_PINS.x64, { content: script, mode: 0o720 });
    const writable = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      linuxEnv
    );
    writable.child.stdin.write(input);
    const writableExit = await writable.waitExit();
    expect(writableExit.code).toBe(9);
    expect(writable.stderr()).toContain('node_runtime_invalid');
    expect(await pathExists(marker)).toBe(false);
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    await fs.rm(path.join(box.home, '.orca-remote'), { recursive: true, force: true });
    await makeOrcaFallback(box.home, ORCA_NODE_PINS.x64, { content: script });
    const nonLinux = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      darwinEnv
    );
    nonLinux.child.stdin.write(input);
    const nonLinuxExit = await nonLinux.waitExit();
    expect(nonLinuxExit.code).toBe(4);
    expect(nonLinux.stderr()).toContain('node_missing');
    expect(await pathExists(marker)).toBe(false);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('reports missing runtime, unsupported architecture and old PATH node', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'none' });
    const oldToolBin = path.join(box.root, 'old-tools');
    await makeToolBin(oldToolBin, { node: 'fake10' });
    const linuxUname = path.join(box.root, 'uname-linux-x64');
    await makeFakeUnameBin(linuxUname, 'Linux', 'x86_64');
    const riscvUname = path.join(box.root, 'uname-linux-riscv');
    await makeFakeUnameBin(riscvUname, 'Linux', 'riscv64');
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const input = encodeLaunchInput(payload);

    const missing = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, { PATH: `${linuxUname}:${toolBin}` })
    );
    missing.child.stdin.write(input);
    const missingExit = await missing.waitExit();
    expect(missingExit.code).toBe(4);
    expect(missing.stderr()).toContain('node_missing');
    expect(missing.stderr()).toContain('Node.js 22');
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    const unsupported = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, { PATH: `${riscvUname}:${toolBin}` })
    );
    unsupported.child.stdin.write(input);
    const unsupportedExit = await unsupported.waitExit();
    expect(unsupportedExit.code).toBe(4);
    expect(unsupported.stderr()).toContain('node_missing');
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    const old = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, { PATH: `${linuxUname}:${oldToolBin}` })
    );
    old.child.stdin.write(input);
    const oldExit = await old.waitExit();
    expect(oldExit.code).toBe(8);
    expect(old.stderr()).toContain('node_incompatible');
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });
});

describe('managed remote launcher runtime', () => {
  const runtimes = process.env.TEXPANE_TEST_SERVER_NODE
    ? [process.execPath, process.env.TEXPANE_TEST_SERVER_NODE]
    : [process.execPath];
  it.each(runtimes)('starts the verified standalone server with %s and cleans up on stdin EOF', async nodePath => {
    const box = await sandbox();
    await fs.writeFile(
      path.join(box.project, 'main.tex'),
      '\\documentclass{article}\n\\begin{document}\nManaged remote test.\n\\end{document}\n'
    );
    const serverDir = path.join(box.root, 'server-build');
    await buildServer({ outDir: serverDir, release: true });
    const serverJs = await fs.readFile(path.join(serverDir, 'texpane-server.mjs'));
    const serverSha256 = sha256Hex(serverJs);
    const plan = createManagedRemoteLaunchPlan({
      launcherSource: await readLauncherSource(),
      serverJs,
      expectedSha256: serverSha256,
      project: box.project,
      nodePath,
      startupTimeoutSeconds: 10
    });
    const launcher = startProcess('/bin/sh', ['-c', plan.command], baseEnv(box));
    launcher.child.stdin.write(plan.stdin);
    const line = await launcher.nextLine(15000);
    const startup = parseStartupLine(line);
    expect(startup.host).toBe('127.0.0.1');
    expect(startup.port).toBeGreaterThan(0);
    expect(startup.projectRoot).toBe(await fs.realpath(box.project));
    expect(startup.version).toBe(TEXPANE_VERSION);

    const runtimeDir = path.dirname(startup.stateDir);
    expect(path.basename(runtimeDir)).toMatch(/^texpane-remote\./);
    expect(runtimeDir.startsWith(box.runtime + path.sep)).toBe(true);
    expect((await fs.stat(runtimeDir)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(startup.stateDir)).mode & 0o777).toBe(0o700);
    const payloadFile = path.join(runtimeDir, 'texpane-server.mjs');
    expect((await fs.stat(payloadFile)).mode & 0o777).toBe(0o400);
    const writtenPayload = await fs.readFile(payloadFile);
    expect(writtenPayload.equals(serverJs)).toBe(true);
    expect(sha256Hex(writtenPayload)).toBe(serverSha256);

    const runtimeFiles = await readRuntimeFiles(runtimeDir);
    expect(runtimeFiles.length).toBeGreaterThan(0);
    for (const { file, content } of runtimeFiles) {
      expect(file).not.toContain(startup.token);
      expect(content.toString('utf8')).not.toContain(startup.token);
      expect(content.toString('utf8')).not.toContain(startup.launchUrl);
    }
    const serverLines = processArgsFor(runtimeDir);
    expect(serverLines.length).toBeGreaterThan(0);
    for (const serverLine of serverLines) {
      expect(serverLine).not.toContain(startup.token);
      expect(serverLine).not.toContain(startup.launchUrl);
    }
    expect(serverLines.some(serverLine => serverLine.includes('--workspace'))).toBe(true);
    expect(serverLines.some(serverLine => serverLine.includes('--port 0 --json'))).toBe(true);

    const health = await fetch(`${startup.url}api/health`, { signal: AbortSignal.timeout(5000) });
    expect(health.ok).toBe(true);
    const healthBody = (await health.json()) as Record<string, unknown>;
    expect(healthBody).toMatchObject({ ok: true, name: 'texpane', version: startup.version });
    const stateResponse = await fetch(`${startup.url}api/state`, {
      headers: { Authorization: `Bearer ${startup.token}` },
      signal: AbortSignal.timeout(5000)
    });
    expect(stateResponse.ok).toBe(true);
    const state = (await stateResponse.json()) as Record<string, unknown>;
    expect(state.projectRoot).toBe(startup.projectRoot);
    expect(state.selection).toMatchObject({
      directory: '.',
      projects: ['.'],
      generation: 1,
      truncated: false
    });
    expect(Array.isArray((state.selection as { folders?: unknown }).folders)).toBe(true);
    expect(state.mainFile).toBe('main.tex');
    expect(await fs.readdir(box.home)).toEqual([]);

    // Keep stdin open and prove the real service stays healthy after a meaningful interval and
    // fully authenticated requests. A background watcher that saw premature EOF would exit here.
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(launcher.child.exitCode).toBeNull();
    expect(processArgsFor(runtimeDir).length).toBeGreaterThan(0);
    const healthAgain = await fetch(`${startup.url}api/health`, { signal: AbortSignal.timeout(5000) });
    expect(healthAgain.ok).toBe(true);
    await healthAgain.body?.cancel();
    const stateAgain = await fetch(`${startup.url}api/state`, {
      headers: { Authorization: `Bearer ${startup.token}` },
      signal: AbortSignal.timeout(5000)
    });
    expect(stateAgain.ok).toBe(true);
    await stateAgain.body?.cancel();
    expect(launcher.child.exitCode).toBeNull();
    expect(await pathExists(runtimeDir)).toBe(true);

    launcher.child.stdin.end();
    const exit = await launcher.waitExit(15000);
    expect(exit.code).toBe(0);
    expect(await pathExists(runtimeDir)).toBe(false);
    expect(await pathExists(startup.stateDir)).toBe(false);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
    await expect(fetch(`${startup.url}api/health`, { signal: AbortSignal.timeout(2000) })).rejects.toThrow();
  });

  it('fails with payload_incomplete when stdin ends before the header or payload', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'fake24' });
    const env = baseEnv(box, { PATH: toolBin });
    const sha = sha256Hex('payload');

    const early = startLauncherArgs(source, { project: box.project, sha256: sha, length: 7 }, env);
    early.child.stdin.write('abc');
    early.child.stdin.end();
    const earlyExit = await early.waitExit();
    expect(earlyExit.code).toBe(3);
    expect(early.stderr()).toContain('payload_incomplete');
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    const truncated = startLauncherArgs(source, { project: box.project, sha256: sha, length: 7 }, env);
    truncated.child.stdin.write(encodeLaunchInput(Buffer.from('payload')).subarray(0, 86));
    truncated.child.stdin.end();
    const truncatedExit = await truncated.waitExit();
    expect(truncatedExit.code).toBe(3);
    expect(truncated.stderr()).toContain('payload_incomplete');
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('rejects header mismatches and payload hash mismatches before running Node', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'none' });
    const env = baseEnv(box, { PATH: toolBin });
    const payload = Buffer.from('console.log("tampered");\n');
    const expectedSha = sha256Hex('different content');

    const headerMismatch = startLauncherArgs(
      source,
      { project: box.project, sha256: expectedSha, length: payload.length },
      env
    );
    const wrongHeader = Buffer.concat([
      Buffer.from(`${payload.length.toString(16).padStart(16, '0')}\n${'0'.repeat(64)}\n`, 'ascii'),
      payload
    ]);
    headerMismatch.child.stdin.write(wrongHeader);
    const headerExit = await headerMismatch.waitExit();
    expect(headerExit.code).toBe(2);
    expect(headerMismatch.stderr()).toContain('invalid_header');
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    const hashMismatch = startLauncherArgs(
      source,
      { project: box.project, sha256: expectedSha, length: payload.length },
      env
    );
    hashMismatch.child.stdin.write(
      Buffer.concat([encodeLaunchHeader({ sha256: expectedSha, length: payload.length }), payload])
    );
    const hashExit = await hashMismatch.waitExit();
    expect(hashExit.code).toBe(3);
    expect(hashMismatch.stderr()).toContain('payload_hash_mismatch');
    expect(hashMismatch.stderr()).not.toContain('node_missing');
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('does not shell-interpolate user data and passes a clean environment to the server', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const hostileName = `pro ject ' $(touch PWNED1) \`touch PWNED2\` "x" ;`;
    const hostileProject = path.join(box.root, hostileName);
    await fs.mkdir(hostileProject, { mode: 0o700 });
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'fake24' });
    const payload = Buffer.from('console.log("fake payload");\n');
    const sha = sha256Hex(payload);
    const env = baseEnv(box, {
      PATH: toolBin,
      NODE_OPTIONS: '--require /nonexistent',
      NODE_PATH: '/nonexistent',
      FAKE_NODE_ARGS: path.join(box.root, 'args.txt'),
      FAKE_NODE_CWD: path.join(box.root, 'cwd.txt'),
      FAKE_NODE_PIDFILE: path.join(box.root, 'pid.txt'),
      FAKE_NODE_NODE_OPTIONS: path.join(box.root, 'node-options.txt'),
      FAKE_NODE_NODE_PATH: path.join(box.root, 'node-path.txt'),
      FAKE_NODE_VERSION_ENV: path.join(box.root, 'version-env.txt'),
      FAKE_NODE_STARTUP_JSON: FAKE_STARTUP_JSON
    });
    const command = buildRemoteCommand({
      launcherSource: source,
      project: hostileProject,
      payloadSha256: sha,
      payloadLength: payload.length,
      nodePath: '',
      startupTimeoutSeconds: 10
    });
    const launcher = startProcess('/bin/sh', ['-c', command], env, box.root);
    launcher.child.stdin.write(encodeLaunchInput(payload, { sha256: sha, length: payload.length }));
    const line = await launcher.nextLine();
    expect(parseStartupLine(line).token).toBe('fake-token-123456');
    const args = (await fs.readFile(path.join(box.root, 'args.txt'), 'utf8')).split('\n').slice(0, -1);
    expect(args).toHaveLength(9);
    const runtimeDir = path.dirname(args[0]);
    expect(path.basename(runtimeDir)).toMatch(/^texpane-remote\./);
    expect(args.slice(1)).toEqual([
      '--project',
      hostileProject,
      '--workspace',
      '--state-dir',
      path.join(runtimeDir, 'state'),
      '--port',
      '0',
      '--json'
    ]);
    expect((await fs.readFile(path.join(box.root, 'cwd.txt'), 'utf8')).trim()).toBe(runtimeDir);
    expect((await fs.readFile(path.join(box.root, 'node-options.txt'), 'utf8')).trim()).toBe('__UNSET__');
    expect((await fs.readFile(path.join(box.root, 'node-path.txt'), 'utf8')).trim()).toBe('__UNSET__');
    expect((await fs.readFile(path.join(box.root, 'version-env.txt'), 'utf8')).trim()).toBe('__UNSET__');
    expect(await pathExists(path.join(box.root, 'PWNED1'))).toBe(false);
    expect(await pathExists(path.join(box.root, 'PWNED2'))).toBe(false);
    const runtimeFiles = await readRuntimeFiles(runtimeDir);
    for (const { content } of runtimeFiles) {
      expect(content.toString('utf8')).not.toContain('fake-token-123456');
    }
    launcher.child.stdin.end();
    expect((await launcher.waitExit()).code).toBe(0);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('rejects Node older than 22 from PATH and from an explicit path', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const input = encodeLaunchInput(payload);

    const oldToolBin = path.join(box.root, 'old-tools');
    await makeToolBin(oldToolBin, { node: 'fake10' });
    const oldPath = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, { PATH: oldToolBin })
    );
    oldPath.child.stdin.write(input);
    const oldPathExit = await oldPath.waitExit();
    expect(oldPathExit.code).toBe(8);
    expect(oldPath.stderr()).toContain('node_incompatible');
    expect(oldPath.stderr()).toContain('22');
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    const oldNode = path.join(box.root, 'old-node');
    await writeExecutable(oldNode, fakeNodeScript('v21.99.99'));
    const oldExplicit = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length, nodePath: oldNode },
      baseEnv(box, { PATH: '/usr/bin:/bin' })
    );
    oldExplicit.child.stdin.write(input);
    const oldExplicitExit = await oldExplicit.waitExit();
    expect(oldExplicitExit.code).toBe(8);
    expect(oldExplicit.stderr()).toContain('node_incompatible');
    expect(oldExplicit.stderr()).not.toContain(oldNode);
    expect(oldExplicit.stderr()).not.toContain('v21.99.99');
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('rejects missing Node with an actionable error', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'none' });
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const input = encodeLaunchInput(payload);

    const missing = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, { PATH: toolBin })
    );
    missing.child.stdin.write(input);
    const missingExit = await missing.waitExit();
    expect(missingExit.code).toBe(4);
    expect(missing.stderr()).toContain('node_missing');
    expect(missing.stderr()).toContain('Node.js 22');
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    const badExplicit = startLauncherArgs(
      source,
      {
        project: box.project,
        sha256: sha,
        length: payload.length,
        nodePath: path.join(box.root, 'missing-node')
      },
      baseEnv(box, { PATH: toolBin })
    );
    badExplicit.child.stdin.write(input);
    const badExplicitExit = await badExplicit.waitExit();
    expect(badExplicitExit.code).toBe(4);
    expect(badExplicit.stderr()).toContain('node_missing');
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('bounds startup time and cleans up a hung server', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'custom', nodeScript: fakeNodeHangScript('v24.1.0') });
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const pidFile = path.join(box.root, 'pid.txt');
    const launcher = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length, timeout: 1 },
      baseEnv(box, { PATH: toolBin, FAKE_NODE_PIDFILE: pidFile })
    );
    launcher.child.stdin.write(encodeLaunchInput(payload));
    const exit = await launcher.waitExit(10000);
    expect(exit.code).toBe(5);
    expect(launcher.stderr()).toContain('startup_timeout');
    const pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
    await waitForProcessGone(pid);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('rejects invalid startup output and reports an unexpected server exit', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const input = encodeLaunchInput(payload);

    const invalidBin = path.join(box.root, 'invalid-tools');
    await makeToolBin(invalidBin, { node: 'custom', nodeScript: fakeNodeInvalidScript('v24.1.0') });
    const invalidPidFile = path.join(box.root, 'invalid-pid.txt');
    const invalid = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, { PATH: invalidBin, FAKE_NODE_PIDFILE: invalidPidFile })
    );
    invalid.child.stdin.write(input);
    const invalidExit = await invalid.waitExit();
    expect(invalidExit.code).toBe(5);
    expect(invalid.stderr()).toContain('startup_failed');
    const invalidPid = Number((await fs.readFile(invalidPidFile, 'utf8')).trim());
    await waitForProcessGone(invalidPid);
    expect(await runtimeEntries(box.runtime)).toEqual([]);

    const exitBin = path.join(box.root, 'exit-tools');
    await makeToolBin(exitBin, {
      node: 'custom',
      nodeScript: fakeNodeExitScript('v24.1.0', FAKE_STARTUP_JSON)
    });
    const exiting = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, { PATH: exitBin })
    );
    exiting.child.stdin.write(input);
    const line = await exiting.nextLine();
    expect(parseStartupLine(line).port).toBe(43127);
    const exit = await exiting.waitExit();
    expect(exit.code).toBe(6);
    expect(exiting.stderr()).toContain('server_exited');
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('cleans up on signal and on early stdin EOF after startup', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'fake24' });
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const input = encodeLaunchInput(payload);

    const signalPidFile = path.join(box.root, 'signal-pid.txt');
    const signalArgsFile = path.join(box.root, 'signal-args.txt');
    const signalLauncher = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, {
        PATH: toolBin,
        FAKE_NODE_PIDFILE: signalPidFile,
        FAKE_NODE_ARGS: signalArgsFile,
        FAKE_NODE_STARTUP_JSON: FAKE_STARTUP_JSON
      })
    );
    signalLauncher.child.stdin.write(input);
    expect(parseStartupLine(await signalLauncher.nextLine()).token).toBe('fake-token-123456');
    const signalPayloadPath = (await fs.readFile(signalArgsFile, 'utf8')).split('\n')[0] ?? '';
    const runtimeDir = path.dirname(signalPayloadPath);
    const signalPid = Number((await fs.readFile(signalPidFile, 'utf8')).trim());
    signalLauncher.child.kill('SIGTERM');
    const signalExit = await signalLauncher.waitExit();
    expect(signalExit.code).toBe(7);
    await waitForProcessGone(signalPid);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
    expect(await pathExists(runtimeDir)).toBe(false);

    const eofPidFile = path.join(box.root, 'eof-pid.txt');
    const eofLauncher = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, {
        PATH: toolBin,
        FAKE_NODE_PIDFILE: eofPidFile,
        FAKE_NODE_STARTUP_JSON: FAKE_STARTUP_JSON
      })
    );
    eofLauncher.child.stdin.write(input);
    expect(parseStartupLine(await eofLauncher.nextLine()).port).toBe(43127);
    const eofPid = Number((await fs.readFile(eofPidFile, 'utf8')).trim());
    eofLauncher.child.stdin.end();
    expect((await eofLauncher.waitExit()).code).toBe(0);
    await waitForProcessGone(eofPid);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('keeps the stdin watcher attached while stdin stays open and exits cleanly on EOF', async () => {
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'fake24' });
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const pidFile = path.join(box.root, 'watcher-pid.txt');
    const launcher = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, {
        PATH: toolBin,
        FAKE_NODE_PIDFILE: pidFile,
        FAKE_NODE_STARTUP_JSON: FAKE_STARTUP_JSON
      })
    );
    launcher.child.stdin.write(encodeLaunchInput(payload));
    expect(parseStartupLine(await launcher.nextLine()).token).toBe('fake-token-123456');
    const pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(launcher.child.exitCode).toBeNull();
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(await runtimeEntries(box.runtime)).toHaveLength(1);
    launcher.child.stdin.end();
    expect((await launcher.waitExit()).code).toBe(0);
    await waitForProcessGone(pid);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });

  it('runs the launcher under dash when available', async () => {
    const dash = '/bin/dash';
    const hasDash = await pathExists(dash);
    if (!hasDash) return;
    const box = await sandbox();
    const source = await readLauncherSource();
    const toolBin = path.join(box.root, 'tools');
    await makeToolBin(toolBin, { node: 'fake24' });
    const payload = Buffer.from('console.log("x");\n');
    const sha = sha256Hex(payload);
    const launcher = startLauncherArgs(
      source,
      { project: box.project, sha256: sha, length: payload.length },
      baseEnv(box, {
        PATH: toolBin,
        FAKE_NODE_STARTUP_JSON: FAKE_STARTUP_JSON,
        FAKE_NODE_PIDFILE: path.join(box.root, 'dash-pid.txt')
      }),
      dash
    );
    launcher.child.stdin.write(encodeLaunchInput(payload));
    expect(parseStartupLine(await launcher.nextLine()).token).toBe('fake-token-123456');
    const pid = Number((await fs.readFile(path.join(box.root, 'dash-pid.txt'), 'utf8')).trim());
    launcher.child.stdin.end();
    expect((await launcher.waitExit()).code).toBe(0);
    await waitForProcessGone(pid);
    expect(await runtimeEntries(box.runtime)).toEqual([]);
  });
});
