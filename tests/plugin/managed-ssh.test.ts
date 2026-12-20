import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEXPANE_VERSION } from '@texpane/core';
import { buildRemoteCommand, encodeLaunchInput, sha256Hex } from '../../scripts/managed-remote/remote-command.mjs';
import {
  ManagedSshError,
  approveSshDestination,
  startManagedSsh,
  type ApprovedSshDestination,
  type ManagedSshChildProcess,
  type ManagedSshConnection,
  type ManagedSshExit,
  type ManagedSshLaunchSpec,
  type ManagedSshRemoteLaunch,
  type ManagedSshSpawn,
  type ManagedSshSpawnOptions
} from '../../plugin/src/managed-ssh.js';
import { RemoteProjectClient } from '../../plugin/src/remote-project-client.js';
import { waitFor } from '../helpers/fs.js';

const DESTINATION = 'paper-builder';
const PROJECT_ROOT = '/srv/private/paper-project';
const TOKEN = 'secret-launch-token-9f8e7d6c5b4a';
const PORT = 43127;
const LAUNCH_COMMAND = "sh -c 'texpane-remote-launcher' texpane-remote '/srv/private/paper-project'";
const LAUNCH_STDIN_TEXT = '0000000000000015\npayload-only-stdin-marker\n';
const LAUNCH_STDIN = new TextEncoder().encode(LAUNCH_STDIN_TEXT);

interface SpawnCall {
  command: string;
  args: string[];
  options: ManagedSshSpawnOptions;
  child: FakeChild;
}

class FakeStdin extends PassThrough {
  sawBackpressure = false;

  override write(chunk: any, encoding?: any, callback?: any): boolean {
    const result = super.write(chunk, encoding, callback);
    const length =
      typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk instanceof Uint8Array ? chunk.byteLength : 0;
    if (length > 64 * 1024) {
      this.sawBackpressure = true;
      return false;
    }
    return result;
  }
}

class FakeChild extends EventEmitter {
  readonly stdin = new FakeStdin();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdinChunks: Buffer[] = [];
  stdinEnded = false;
  readonly kills: Array<NodeJS.Signals | undefined> = [];
  ignoreTerm = false;
  ignoreKill = false;
  private exited = false;

  constructor() {
    super();
    this.stdin.on('data', (chunk: Buffer | string) => {
      this.stdinChunks.push(Buffer.from(chunk));
    });
    this.stdin.on('error', () => {});
    this.stdin.on('end', () => {
      this.stdinEnded = true;
    });
    this.stdout.on('error', () => {});
    this.stderr.on('error', () => {});
  }

  get stdinText(): string {
    return Buffer.concat(this.stdinChunks).toString('utf8');
  }

  kill(signal?: NodeJS.Signals): boolean {
    this.kills.push(signal);
    const name = signal ?? 'SIGTERM';
    if ((name === 'SIGKILL' ? this.ignoreKill : this.ignoreTerm) === true) return true;
    setImmediate(() => this.exit(null, name));
    return true;
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.exited) return;
    this.exited = true;
    this.emit('exit', code, signal);
  }

  spawnError(): void {
    this.emit('error', new Error('fake spawn failure'));
  }
}

function launchData(overrides: Record<string, unknown> = {}, port = PORT): Record<string, unknown> {
  return {
    url: `http://127.0.0.1:${port}/`,
    launchUrl: `http://127.0.0.1:${port}/#token=${TOKEN}`,
    token: TOKEN,
    port,
    host: '127.0.0.1',
    projectRoot: PROJECT_ROOT,
    stateDir: '/tmp/texpane-private-state',
    version: '0.2.0',
    ...overrides
  };
}

function launchLine(overrides: Record<string, unknown> = {}, port = PORT): string {
  return `${JSON.stringify(launchData(overrides, port))}\n`;
}

function preflightOutput(extra: string[] = [], hostname = '10.0.0.1'): string {
  return (
    [
      `host ${DESTINATION}`,
      `hostname ${hostname}`,
      'batchmode yes',
      'stricthostkeychecking true',
      'forwardagent no',
      'forwardx11 no',
      'forwardx11trusted no',
      'forkafterauthentication no',
      'permitlocalcommand no',
      'controlmaster false',
      'controlpersist no',
      'requesttty false',
      'exitonforwardfailure yes',
      'clearallforwardings no',
      'gatewayports no',
      ...extra
    ].join('\n') + '\n'
  );
}

function tunnelSuccessSequence(port = PORT): string {
  return (
    [
      `debug1: Local connections to 127.0.0.1:${port} forwarded to remote address 127.0.0.1:${port}`,
      `debug1: Local forwarding listening on 127.0.0.1 port ${port}.`,
      'debug1: channel 0: new port-listener [port listener] (inactive timeout: 0)',
      'debug1: Requesting no-more-sessions@openssh.com',
      'debug1: Entering interactive session.'
    ].join('\r\n') + '\r\n'
  );
}

function tunnelFalseSuccessPrefix(port = PORT): string {
  return (
    [
      `debug1: Local connections to 127.0.0.1:${port} forwarded to remote address 127.0.0.1:${port}`,
      `debug1: Local forwarding listening on 127.0.0.1 port ${port}.`
    ].join('\r\n') + '\r\n'
  );
}

function tunnelBindFailure(port = PORT): string {
  return (
    [
      `bind [127.0.0.1]:${port}: Address already in use`,
      `channel_setup_fwd_listener_tcpip: cannot listen to port: ${port}`,
      'Could not request local forwarding.'
    ].join('\r\n') + '\r\n'
  );
}

function preflightDiagnostic(destination = DESTINATION, configPath = '/etc/ssh/ssh_config', line = 1): string {
  return `debug1: Reading configuration data ${configPath}\ndebug1: ${configPath} line ${line}: Applying options for ${destination}\n`;
}

function isPreflightCall(call: SpawnCall): boolean {
  return call.args.includes('-G');
}

function isTunnelCall(call: SpawnCall): boolean {
  return call.args[0] === '-N';
}

function isLauncherCall(call: SpawnCall): boolean {
  return !isPreflightCall(call) && !isTunnelCall(call);
}

function respondPreflight(call: SpawnCall, output?: string, exitCode = 0, stderr?: string): void {
  const destination = call.args[call.args.length - 1] ?? '';
  call.child.stdout.write(output ?? preflightOutput());
  call.child.stdout.end();
  call.child.stderr.write(stderr ?? preflightDiagnostic(destination));
  call.child.stderr.end();
  setImmediate(() => call.child.exit(exitCode, null));
}

function findCall(calls: SpawnCall[], kind: 'preflight' | 'launcher' | 'tunnel'): SpawnCall {
  const predicate = kind === 'preflight' ? isPreflightCall : kind === 'launcher' ? isLauncherCall : isTunnelCall;
  const call = calls.find(predicate);
  if (!call) throw new Error(`missing ${kind} spawn call`);
  return call;
}

function createSpawner(handler: (call: SpawnCall, index: number) => void): {
  spawn: ManagedSshSpawn;
  calls: SpawnCall[];
} {
  const calls: SpawnCall[] = [];
  const spawn: ManagedSshSpawn = (command, args, options) => {
    const child = new FakeChild();
    const call: SpawnCall = { command, args: [...args], options, child };
    const index = calls.length;
    calls.push(call);
    queueMicrotask(() => handler(call, index));
    return child as unknown as ManagedSshChildProcess;
  };
  return { spawn, calls };
}

function standardSpawner(port = PORT): { spawn: ManagedSshSpawn; calls: SpawnCall[] } {
  return createSpawner(call => {
    if (isPreflightCall(call)) {
      respondPreflight(call);
    } else if (isLauncherCall(call)) {
      call.child.stdout.write(launchLine({}, port));
    } else {
      call.child.stderr.write(tunnelSuccessSequence(port));
    }
  });
}

async function writeSshConfig(files: Record<string, string>): Promise<{
  config: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'texpane-ssh-config-'));
  for (const [name, content] of Object.entries(files)) {
    const file = join(dir, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, { mode: 0o600 });
  }
  return {
    config: join(dir, 'config'),
    cleanup: () => rm(dir, { recursive: true, force: true })
  };
}

function realSshPreflightSpawner(configPath: string): {
  spawn: ManagedSshSpawn;
  calls: SpawnCall[];
} {
  const sshBin = existsSync('/usr/bin/ssh') ? '/usr/bin/ssh' : 'ssh';
  return createSpawner(call => {
    if (isPreflightCall(call)) {
      const destination = call.args[call.args.length - 1] ?? '';
      const result = spawnSync(
        sshBin,
        [
          '-v',
          '-G',
          '-T',
          '-o',
          'BatchMode=yes',
          '-o',
          'StrictHostKeyChecking=yes',
          '-o',
          'ForwardAgent=no',
          '-o',
          'ForwardX11=no',
          '-o',
          'ForwardX11Trusted=no',
          '-o',
          'PermitLocalCommand=no',
          '-o',
          'RemoteCommand=none',
          '-o',
          'ControlMaster=no',
          '-o',
          'ControlPath=none',
          '-o',
          'ControlPersist=no',
          '-o',
          'ForkAfterAuthentication=no',
          '-o',
          'GatewayPorts=no',
          '-o',
          'RequestTTY=no',
          '-o',
          'LogLevel=ERROR',
          '-o',
          'ConnectTimeout=10',
          '-o',
          'ExitOnForwardFailure=yes',
          '-o',
          'ClearAllForwardings=no',
          '-F',
          configPath,
          '--',
          destination
        ],
        { encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024 }
      );
      if (result.stdout) call.child.stdout.write(result.stdout);
      call.child.stdout.end();
      if (result.stderr) call.child.stderr.write(result.stderr);
      call.child.stderr.end();
      call.child.exit(result.status ?? 1, result.signal ?? null);
    } else if (isLauncherCall(call)) {
      call.child.stdout.write(launchLine());
    } else {
      call.child.stderr.write(tunnelSuccessSequence(PORT));
    }
  });
}

function makeSpec(overrides: Partial<ManagedSshLaunchSpec> = {}): ManagedSshLaunchSpec {
  return {
    approvedDestination: approveSshDestination(DESTINATION),
    expectedProjectRoot: PROJECT_ROOT,
    launch: { command: LAUNCH_COMMAND, stdin: LAUNCH_STDIN },
    ...overrides
  };
}

function argPairs(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length - 1; i += 1) {
    if (args[i] === flag) values.push(args[i + 1]!);
  }
  return values;
}

function optionSet(args: string[]): string[] {
  return argPairs(args, '-o');
}

function collectAllText(call: SpawnCall): string {
  return JSON.stringify({ args: call.args, env: call.options, stdin: call.child.stdinText });
}

async function tick(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
}

async function expectManagedError(promise: Promise<unknown>, code: string): Promise<ManagedSshError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ManagedSshError);
  const error = caught as ManagedSshError;
  expect(error.code).toBe(code);
  expect(error.message).not.toContain(TOKEN);
  expect(error.message).not.toContain(PROJECT_ROOT);
  return error;
}

function listenJson(handler: (url: string, auth: string | undefined, res: http.ServerResponse) => void): Promise<{
  port: number;
  requests: Array<{ url: string; auth: string | undefined }>;
  close(): Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const requests: Array<{ url: string; auth: string | undefined }> = [];
    const server = http.createServer((req, res) => {
      const entry = { url: req.url ?? '', auth: req.headers.authorization };
      requests.push(entry);
      handler(entry.url, entry.auth, res);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        requests,
        async close() {
          server.closeAllConnections();
          await new Promise<void>(done => server.close(() => done()));
        }
      });
    });
  });
}

function jsonResponse(res: http.ServerResponse, status: number, body: unknown): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': String(data.length) });
  res.end(data);
}

function minimalState(projectRoot: string): Record<string, unknown> {
  return {
    projectRoot,
    projectName: 'paper-project',
    trusted: false,
    config: { main: null, engine: 'pdflatex', compileMode: 'manual', trusted: false },
    mainFiles: [],
    mainFile: null,
    mainSource: 'none',
    files: [],
    sourceFiles: [],
    outline: [],
    compile: {
      status: 'idle',
      running: false,
      queued: false,
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      mainFile: null,
      engine: 'pdflatex',
      diagnostics: [],
      errorSummary: null,
      logTail: '',
      pdfRev: null,
      lastSuccess: null,
      runCount: 0,
      pdfStale: false
    },
    pdf: null,
    updatedAt: 1,
    watchEnabled: false,
    serverVersion: TEXPANE_VERSION
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('managed SSH launch specification validation', () => {
  it('rejects unsafe destinations, forged approval proofs and missing proofs without spawning', async () => {
    const { spawn, calls } = standardSpawner();
    const badDestinations = [
      '',
      'user@host',
      'host:22',
      'ssh://host',
      '-oProxyCommand=boom',
      'host name',
      'host\nname',
      'host\0name',
      'host%h',
      'host/path',
      'a'.repeat(254)
    ];
    for (const destination of badDestinations) {
      let caught: unknown;
      try {
        approveSshDestination(destination);
      } catch (err) {
        caught = err;
      }
      expect(caught, destination).toBeInstanceOf(ManagedSshError);
      expect((caught as ManagedSshError).code, destination).toBe('invalid_destination');
      const forged = { destination } as unknown as ApprovedSshDestination;
      await expectManagedError(
        startManagedSsh(makeSpec({ approvedDestination: forged }), { spawn }),
        'invalid_spec'
      );
    }
    for (const approvedDestination of [undefined, null, DESTINATION, { destination: DESTINATION }]) {
      await expectManagedError(
        startManagedSsh(
          makeSpec({ approvedDestination: approvedDestination as unknown as ApprovedSshDestination }),
          { spawn }
        ),
        'invalid_spec'
      );
    }
    expect(calls).toHaveLength(0);
  });

  it('validates project root, launch command, framed stdin and timeout bounds', async () => {
    const { spawn, calls } = standardSpawner();
    for (const expectedProjectRoot of ['', '/srv/bad\u0000root', 'x'.repeat(4097)]) {
      await expectManagedError(
        startManagedSsh(makeSpec({ expectedProjectRoot }), { spawn }),
        'invalid_expected_root'
      );
    }
    for (const command of ['', 'launch\0next', 'x'.repeat(64 * 1024 + 1)]) {
      await expectManagedError(
        startManagedSsh(makeSpec({ launch: { command, stdin: LAUNCH_STDIN } }), { spawn }),
        'invalid_launch'
      );
    }
    // The launch plan requires `stdin`; the old raw `payload` field is not a fallback.
    await expectManagedError(
      startManagedSsh(makeSpec({ launch: { command: LAUNCH_COMMAND } as unknown as ManagedSshRemoteLaunch }), {
        spawn
      }),
      'invalid_launch'
    );
    await expectManagedError(
      startManagedSsh(
        makeSpec({
          launch: { command: LAUNCH_COMMAND, payload: LAUNCH_STDIN } as unknown as ManagedSshRemoteLaunch
        }),
        { spawn }
      ),
      'invalid_launch'
    );
    await expectManagedError(
      startManagedSsh(makeSpec({ launch: { command: LAUNCH_COMMAND, stdin: 42 as unknown as Uint8Array } }), {
        spawn
      }),
      'invalid_launch'
    );
    await expectManagedError(
      startManagedSsh(
        makeSpec({
          launch: { command: LAUNCH_COMMAND, stdin: new Uint8Array(32 * 1024 * 1024 + 83) }
        }),
        { spawn }
      ),
      'invalid_launch'
    );
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 600_001]) {
      await expectManagedError(startManagedSsh(makeSpec({ launchTimeoutMs: bad }), { spawn }), 'invalid_options');
      await expectManagedError(startManagedSsh(makeSpec({ tunnelTimeoutMs: bad }), { spawn }), 'invalid_options');
      await expectManagedError(startManagedSsh(makeSpec({ connectTimeoutMs: bad }), { spawn }), 'invalid_options');
      await expectManagedError(
        startManagedSsh(makeSpec({ terminateTimeoutMs: bad }), { spawn }),
        'invalid_options'
      );
    }
    await expectManagedError(startManagedSsh(null as unknown as ManagedSshLaunchSpec, { spawn }), 'invalid_spec');
    expect(calls).toHaveLength(0);
  });

  it('rejects an already aborted signal before spawning', async () => {
    const { spawn, calls } = standardSpawner();
    const controller = new AbortController();
    controller.abort();
    await expectManagedError(startManagedSsh(makeSpec({ signal: controller.signal }), { spawn }), 'cancelled');
    expect(calls).toHaveLength(0);
  });
});

describe('managed SSH launch lifecycle and security', () => {
  it('launches remotely, verifies the tunnel and exposes a disposable connection', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { spawn, calls } = standardSpawner();
    const connection = await startManagedSsh(makeSpec(), { spawn });
    expect(calls).toHaveLength(3);

    const preflight = findCall(calls, 'preflight');
    const launcher = findCall(calls, 'launcher');
    const tunnel = findCall(calls, 'tunnel');
    expect(preflight.command).toBe('ssh');
    expect(preflight.args[0]).toBe('-v');
    expect(preflight.args[1]).toBe('-G');
    expect(preflight.options.shell).toBe(false);
    const preflightOptions = optionSet(preflight.args);
    for (const expected of [
      'BatchMode=yes',
      'StrictHostKeyChecking=yes',
      'ForwardAgent=no',
      'ForwardX11=no',
      'ForwardX11Trusted=no',
      'PermitLocalCommand=no',
      'ControlMaster=no',
      'ControlPath=none',
      'ControlPersist=no',
      'ForkAfterAuthentication=no',
      'GatewayPorts=no',
      'RequestTTY=no',
      'RemoteCommand=none',
      'ExitOnForwardFailure=yes',
      'ClearAllForwardings=no',
      'LogLevel=ERROR',
      'ConnectTimeout=10'
    ]) {
      expect(preflightOptions).toContain(expected);
    }
    expect(argPairs(preflight.args, '-L')).toEqual([]);
    expect(preflight.args).not.toContain('-A');
    expect(preflight.args).not.toContain('-g');
    for (const arg of preflight.args) {
      expect(arg).not.toContain(TOKEN);
      expect(arg).not.toContain(LAUNCH_STDIN_TEXT.trim());
      expect(arg).not.toContain(PROJECT_ROOT);
      expect(arg).not.toContain(LAUNCH_COMMAND);
    }
    expect(JSON.stringify(preflight.options.env)).not.toContain(TOKEN);
    expect(preflight.child.stdin.writableEnded).toBe(true);

    expect(launcher.command).toBe('ssh');
    expect(launcher.options.shell).toBe(false);
    expect(launcher.options.stdio).toEqual(['pipe', 'pipe', 'pipe']);
    expect(launcher.options.env.LC_ALL).toBe('C');
    expect(launcher.options.env.LANG).toBe('C');

    const launcherOptions = optionSet(launcher.args);
    for (const expected of [
      'BatchMode=yes',
      'StrictHostKeyChecking=yes',
      'ForwardAgent=no',
      'ForwardX11=no',
      'ForwardX11Trusted=no',
      'PermitLocalCommand=no',
      'ControlMaster=no',
      'ControlPath=none',
      'ControlPersist=no',
      'ForkAfterAuthentication=no',
      'GatewayPorts=no',
      'RequestTTY=no',
      'ClearAllForwardings=yes',
      'RemoteCommand=none',
      'LogLevel=ERROR',
      'ConnectTimeout=10'
    ]) {
      expect(launcherOptions).toContain(expected);
    }
    expect(launcher.args).not.toContain('-A');
    expect(launcher.args).not.toContain('-g');
    expect(launcher.args).not.toContain('-f');
    const launcherSeparator = launcher.args.indexOf('--');
    expect(launcherSeparator).toBeGreaterThan(0);
    expect(launcher.args[launcherSeparator + 1]).toBe(DESTINATION);
    expect(launcher.args[launcherSeparator + 2]).toBe(LAUNCH_COMMAND);
    expect(launcher.args).toHaveLength(launcherSeparator + 3);
    for (const arg of launcher.args) {
      expect(arg).not.toContain(TOKEN);
      expect(arg).not.toContain(LAUNCH_STDIN_TEXT.trim());
      if (arg !== LAUNCH_COMMAND) expect(arg).not.toContain(PROJECT_ROOT);
    }
    expect(JSON.stringify(launcher.options.env)).not.toContain(TOKEN);
    expect(JSON.stringify(launcher.options.env)).not.toContain(PROJECT_ROOT);

    expect(tunnel.command).toBe('ssh');
    expect(tunnel.options.shell).toBe(false);
    expect(tunnel.args[0]).toBe('-N');
    expect(tunnel.args).not.toContain('-A');
    expect(tunnel.args).not.toContain('-g');
    expect(tunnel.args).not.toContain('-f');
    const tunnelOptions = optionSet(tunnel.args);
    for (const expected of [
      'BatchMode=yes',
      'StrictHostKeyChecking=yes',
      'ForwardAgent=no',
      'ForwardX11=no',
      'ForwardX11Trusted=no',
      'PermitLocalCommand=no',
      'ControlMaster=no',
      'ControlPath=none',
      'ControlPersist=no',
      'ForkAfterAuthentication=no',
      'GatewayPorts=no',
      'RequestTTY=no',
      'ClearAllForwardings=no',
      'RemoteCommand=none',
      'ExitOnForwardFailure=yes',
      'LogLevel=DEBUG1',
      'ConnectTimeout=10'
    ]) {
      expect(tunnelOptions).toContain(expected);
    }
    expect(tunnel.args).toContain('-v');
    expect(argPairs(tunnel.args, '-L')).toEqual([`127.0.0.1:${PORT}:127.0.0.1:${PORT}`]);
    const tunnelSeparator = tunnel.args.indexOf('--');
    expect(tunnelSeparator).toBeGreaterThan(0);
    expect(tunnel.args[tunnelSeparator + 1]).toBe(DESTINATION);
    expect(tunnel.args).toHaveLength(tunnelSeparator + 2);
    for (const arg of tunnel.args) {
      expect(arg).not.toContain(TOKEN);
      expect(arg).not.toContain(PROJECT_ROOT);
      expect(arg).not.toContain('0.0.0.0');
    }

    expect(launcher.child.stdinText).toBe(LAUNCH_STDIN_TEXT);
    expect(launcher.child.stdinEnded).toBe(false);
    expect(launcher.child.stdin.writableEnded).toBe(false);
    expect(tunnel.child.stdin.writableEnded).toBe(true);
    expect(collectAllText(launcher)).not.toContain(TOKEN);
    expect(collectAllText(tunnel)).not.toContain(TOKEN);

    expect(connection.origin).toBe(`http://127.0.0.1:${PORT}`);
    expect(connection.port).toBe(PORT);
    expect(connection.projectRoot).toBe(PROJECT_ROOT);
    expect(connection.closed).toBe(false);
    expect(connection.endpoint).toEqual({ url: `http://127.0.0.1:${PORT}/`, token: TOKEN });
    const copy = connection.endpoint;
    copy.token = 'mutated';
    expect(connection.endpoint.token).toBe(TOKEN);
    expect(JSON.stringify(connection)).not.toContain(TOKEN);
    expect(String(connection)).not.toContain(TOKEN);

    const client = connection.createClient({ requestTimeoutMs: 4000 });
    expect(client).toBeInstanceOf(RemoteProjectClient);
    expect(client.origin).toBe(`http://127.0.0.1:${PORT}`);
    expect(client.projectRoot).toBe(PROJECT_ROOT);

    const exits: ManagedSshExit[] = [];
    const unsubscribe = connection.onExit(exit => exits.push(exit));
    expect(unsubscribe).toBeTypeOf('function');

    const closedFirst = connection.close();
    const closedSecond = connection.close();
    expect(closedSecond).toBe(closedFirst);
    await closedFirst;
    expect(connection.closed).toBe(true);
    expect(launcher.child.stdinEnded).toBe(true);
    expect(launcher.child.kills).toContain('SIGTERM');
    expect(tunnel.child.kills).toContain('SIGTERM');
    await expect(connection.exited).resolves.toEqual({
      reason: 'closed',
      expected: true,
      code: null,
      signal: null
    });
    expect(exits).toEqual([{ reason: 'closed', expected: true, code: null, signal: null }]);
    expect(() => connection.createClient()).toThrow(ManagedSshError);
    try {
      connection.createClient();
    } catch (err) {
      expect((err as ManagedSshError).code).toBe('closed');
    }

    const late: ManagedSshExit[] = [];
    connection.onExit(exit => late.push(exit));
    await tick();
    expect(late).toEqual([{ reason: 'closed', expected: true, code: null, signal: null }]);
    expect(exits).toHaveLength(1);

    // Late process events after disposal must be inert and must not throw.
    launcher.child.stdout.write(launchLine());
    launcher.child.stderr.write('late stderr with no control\n');
    tunnel.child.stderr.write(tunnelSuccessSequence());
    launcher.child.exit(1, null);
    tunnel.child.exit(1, null);
    launcher.child.spawnError();
    await tick();
    expect(exits).toHaveLength(1);
    expect(consoleSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(consoleInfoSpy).not.toHaveBeenCalled();
  });

  it('supports string stdin and chunked startup output with leading blank lines', async () => {
    const stdin = 'string stdin with unicode \u00e9\n';
    const json = launchLine();
    const splitAt = Math.floor(json.length / 2);
    const { spawn, calls } = createSpawner(call => {
      if (isPreflightCall(call)) {
        respondPreflight(call);
      } else if (isLauncherCall(call)) {
        call.child.stdout.write('\n');
        call.child.stdout.write(Buffer.from(json.slice(0, splitAt), 'utf8'));
        setImmediate(() => {
          call.child.stdout.write(Buffer.from(json.slice(splitAt), 'utf8'));
          call.child.stdout.write('discarded trailing output\n');
        });
      } else {
        call.child.stderr.write('debug1: Server accepts key: ignored baseline\r\n');
        setImmediate(() => call.child.stderr.write(tunnelSuccessSequence()));
      }
    });
    const connection = await startManagedSsh(makeSpec({ launch: { command: LAUNCH_COMMAND, stdin } }), {
      spawn
    });
    expect(findCall(calls, 'launcher').child.stdinText).toBe(stdin);
    expect(connection.port).toBe(PORT);
    await connection.dispose();
    await connection.exited;
  });

  it('accepts the real multiline launcher plan and framed >220 KiB stdin under backpressure', async () => {
    const launcherSource = await readFile(
      new URL('../../scripts/managed-remote/launcher.sh', import.meta.url),
      'utf8'
    );
    const payload = Buffer.alloc(220 * 1024 + 37);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + 7) & 0xff;
    const sha256 = sha256Hex(payload);
    const command = buildRemoteCommand({
      launcherSource,
      project: PROJECT_ROOT,
      payloadSha256: sha256,
      payloadLength: payload.length
    });
    const stdin = encodeLaunchInput(payload, { sha256, length: payload.length });

    expect(Buffer.byteLength(command, 'utf8')).toBeGreaterThan(13 * 1024);
    expect(command).toContain('\n');
    expect(command).toContain(PROJECT_ROOT);
    expect(stdin.length).toBe(payload.length + 82);
    expect(stdin.subarray(0, 16).toString('ascii')).toBe(payload.length.toString(16).padStart(16, '0'));
    expect(stdin.subarray(16, 17).toString('ascii')).toBe('\n');
    expect(stdin.subarray(17, 82).toString('ascii')).toBe(`${sha256}\n`);
    expect(stdin.subarray(82).equals(payload)).toBe(true);

    const { spawn, calls } = standardSpawner();
    const connection = await startManagedSsh(makeSpec({ launch: { command, stdin } }), { spawn });
    expect(calls).toHaveLength(3);
    const launcher = findCall(calls, 'launcher');
    const tunnel = findCall(calls, 'tunnel');
    const separator = launcher.args.indexOf('--');
    expect(separator).toBeGreaterThan(0);
    expect(launcher.args[separator + 1]).toBe(DESTINATION);
    expect(launcher.args[separator + 2]).toBe(command);
    expect(launcher.args).toHaveLength(separator + 3);
    for (const arg of launcher.args) {
      expect(arg).not.toContain(TOKEN);
    }
    expect(JSON.stringify(launcher.options.env)).not.toContain(TOKEN);
    expect(argPairs(tunnel.args, '-L')).toEqual([`127.0.0.1:${PORT}:127.0.0.1:${PORT}`]);
    for (const arg of tunnel.args) {
      expect(arg).not.toContain(TOKEN);
      expect(arg).not.toContain(PROJECT_ROOT);
    }

    await waitFor(() => Buffer.concat(launcher.child.stdinChunks).length >= stdin.length);
    const received = Buffer.concat(launcher.child.stdinChunks);
    // Exact framed input only: header plus payload, never an unframed raw payload fallback.
    expect(received.length).toBe(stdin.length);
    expect(received.equals(stdin)).toBe(true);
    expect(received.equals(payload)).toBe(false);
    expect(received.subarray(0, 16).toString('ascii')).toBe(payload.length.toString(16).padStart(16, '0'));
    expect(received.subarray(16, 17).toString('ascii')).toBe('\n');
    expect(received.subarray(17, 82).toString('ascii')).toBe(`${sha256}\n`);
    expect(received.subarray(82).equals(payload)).toBe(true);
    expect(received.toString('latin1')).not.toContain(TOKEN);
    expect(launcher.child.stdin.sawBackpressure).toBe(true);
    expect(launcher.child.stdinEnded).toBe(false);
    expect(launcher.child.stdin.writableEnded).toBe(false);

    await connection.close();
    expect(launcher.child.stdin.writableEnded).toBe(true);
  });

  it('wires the verified endpoint into the existing RemoteProjectClient', async () => {
    const fixture = await listenJson((url, auth, res) => {
      if (url === '/api/health') {
        jsonResponse(res, 200, {
          ok: true,
          name: 'texpane',
          version: TEXPANE_VERSION,
          protocol: 2
        });
        return;
      }
      if (url === '/api/state' && auth === `Bearer ${TOKEN}`) {
        jsonResponse(res, 200, minimalState(PROJECT_ROOT));
        return;
      }
      jsonResponse(res, 401, { error: { code: 'unauthorized', message: 'denied' } });
    });
    try {
      const port = fixture.port;
      const { spawn } = standardSpawner(port);
      const connection = await startManagedSsh(makeSpec(), { spawn });
      const client = connection.createClient();
      const identity = await client.connect();
      expect(identity).toEqual({
        origin: `http://127.0.0.1:${port}`,
        projectRoot: PROJECT_ROOT,
        projectName: 'paper-project',
        serverVersion: TEXPANE_VERSION
      });
      expect(fixture.requests.map(request => request.url)).toEqual(['/api/health', '/api/state']);
      expect(fixture.requests[0]!.auth).toBeUndefined();
      expect(fixture.requests[1]!.auth).toBe(`Bearer ${TOKEN}`);
      await connection.close();
    } finally {
      await fixture.close();
    }
  });

  it('closes on an abort signal after the connection is established', async () => {
    const controller = new AbortController();
    const { spawn, calls } = standardSpawner();
    const connection = await startManagedSsh(makeSpec({ signal: controller.signal }), { spawn });
    controller.abort();
    await expect(connection.exited).resolves.toMatchObject({ reason: 'closed', expected: true });
    expect(connection.closed).toBe(true);
    expect(findCall(calls, 'launcher').child.kills).toContain('SIGTERM');
    expect(findCall(calls, 'tunnel').child.kills).toContain('SIGTERM');
  });

  it('escalates termination when a process ignores SIGTERM', async () => {
    const { spawn, calls } = standardSpawner();
    const connection = await startManagedSsh(makeSpec({ terminateTimeoutMs: 15 }), { spawn });
    const launcher = findCall(calls, 'launcher');
    const tunnel = findCall(calls, 'tunnel');
    launcher.child.ignoreTerm = true;
    tunnel.child.ignoreTerm = true;
    await connection.close();
    expect(launcher.child.kills).toEqual(['SIGTERM', 'SIGKILL']);
    expect(tunnel.child.kills).toEqual(['SIGTERM', 'SIGKILL']);
  });
});

describe('managed SSH startup failures, cancellation and malformed data', () => {
  it('fails when the launcher exits or cannot spawn before startup data', async () => {
    const exited = createSpawner(call => {
      if (isPreflightCall(call)) {
        respondPreflight(call);
        return;
      }
      call.child.stderr.write('launcher failed with secret-looking text\n');
      call.child.exit(3, null);
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: exited.spawn }), 'launch_failed');
    expect(exited.calls).toHaveLength(2);
    expect(isLauncherCall(exited.calls[1]!)).toBe(true);

    const errored = createSpawner(call => {
      if (isPreflightCall(call)) {
        respondPreflight(call);
        return;
      }
      call.child.spawnError();
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: errored.spawn }), 'spawn_failed');
    expect(errored.calls).toHaveLength(2);
    expect(isLauncherCall(errored.calls[1]!)).toBe(true);

    let spawnCount = 0;
    const throwing: ManagedSshSpawn = () => {
      spawnCount += 1;
      throw new Error('spawn threw');
    };
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: throwing }), 'spawn_failed');
    expect(spawnCount).toBe(1);
  });

  it.each([
    [4, 'node_required', 'The remote host requires Node.js 22 or newer to run TeXPane.'],
    [8, 'node_incompatible', 'The remote Node.js version is incompatible. Upgrade to Node.js 22 or newer.'],
    [9, 'node_runtime_invalid', 'Remote Node.js runtime verification failed.']
  ] as const)(
    'reports launcher exit status %i as %s without leaking diagnostics',
    async (exitCode, code, message) => {
      const { spawn, calls } = createSpawner(call => {
        if (isPreflightCall(call)) {
          respondPreflight(call);
          return;
        }
        call.child.stderr.write(`texpane-remote: error: node_missing: ${TOKEN} ${PROJECT_ROOT}\n`);
        call.child.exit(exitCode, null);
      });
      const error = await expectManagedError(startManagedSsh(makeSpec(), { spawn }), code);
      expect(error.message).toBe(message);
      expect(error.message).not.toContain('node_missing');
      expect(calls).toHaveLength(2);
      expect(isLauncherCall(calls[1]!)).toBe(true);
    }
  );

  it('handles launcher stdin errors and early launcher closure cleanly', async () => {
    const { spawn, calls } = createSpawner(call => {
      if (isPreflightCall(call)) {
        respondPreflight(call);
        return;
      }
      call.child.stdin.emit('error', new Error('EPIPE secret diagnostic'));
      call.child.exit(1, null);
    });
    const error = await expectManagedError(startManagedSsh(makeSpec(), { spawn }), 'launch_failed');
    expect(error.message).not.toContain('EPIPE');
    expect(error.message).not.toContain('secret diagnostic');
    expect(calls).toHaveLength(2);
    await tick();
    expect(findCall(calls, 'launcher').child.stdin.writableEnded).toBe(true);
  });

  it('rejects malformed startup data without leaking the token or remote text', async () => {
    const cases: Array<{ name: string; raw: string; code: string }> = [
      { name: 'non-json', raw: 'not json at all\n', code: 'invalid_launch_output' },
      { name: 'json array', raw: `[${JSON.stringify(TOKEN)}]\n`, code: 'invalid_launch_output' },
      { name: 'json null', raw: 'null\n', code: 'invalid_launch_output' },
      {
        name: 'missing token',
        raw: `${JSON.stringify(launchData({ token: undefined }))}\n`,
        code: 'invalid_launch_output'
      },
      {
        name: 'space token',
        raw: `${JSON.stringify(launchData({ token: 'has space' }))}\n`,
        code: 'invalid_launch_output'
      },
      {
        name: 'missing host',
        raw: `${JSON.stringify(launchData({ host: undefined }))}\n`,
        code: 'invalid_launch_output'
      },
      { name: 'non-loopback host', raw: launchLine({ host: '0.0.0.0' }), code: 'invalid_launch_output' },
      {
        name: 'missing url',
        raw: `${JSON.stringify(launchData({ url: undefined }))}\n`,
        code: 'invalid_launch_output'
      },
      {
        name: 'hostname url',
        raw: launchLine({ url: `http://localhost:${PORT}/` }),
        code: 'invalid_launch_output'
      },
      { name: 'https url', raw: launchLine({ url: `https://127.0.0.1:${PORT}/` }), code: 'invalid_launch_output' },
      {
        name: 'url with path',
        raw: launchLine({ url: `http://127.0.0.1:${PORT}/api` }),
        code: 'invalid_launch_output'
      },
      {
        name: 'url with query',
        raw: launchLine({ url: `http://127.0.0.1:${PORT}/?x=1` }),
        code: 'invalid_launch_output'
      },
      {
        name: 'url with fragment',
        raw: launchLine({ url: `http://127.0.0.1:${PORT}/#token=${TOKEN}` }),
        code: 'invalid_launch_output'
      },
      {
        name: 'url with credentials',
        raw: launchLine({ url: `http://u:p@127.0.0.1:${PORT}/` }),
        code: 'invalid_launch_output'
      },
      {
        name: 'url port mismatch',
        raw: launchLine({ url: `http://127.0.0.1:${PORT + 1}/` }),
        code: 'invalid_launch_output'
      },
      {
        name: 'missing port',
        raw: `${JSON.stringify(launchData({ port: undefined }))}\n`,
        code: 'invalid_launch_output'
      },
      {
        name: 'string port',
        raw: `${JSON.stringify(launchData({ port: String(PORT) }))}\n`,
        code: 'invalid_launch_output'
      },
      {
        name: 'fractional port',
        raw: `${JSON.stringify(launchData({ port: 43127.5 }))}\n`,
        code: 'invalid_launch_output'
      },
      {
        name: 'zero port',
        raw: launchLine({ port: 0, url: 'http://127.0.0.1:0/' }),
        code: 'invalid_launch_output'
      },
      {
        name: 'large port',
        raw: launchLine({ port: 70000, url: 'http://127.0.0.1:70000/' }),
        code: 'invalid_launch_output'
      },
      {
        name: 'missing root',
        raw: `${JSON.stringify(launchData({ projectRoot: undefined }))}\n`,
        code: 'invalid_launch_output'
      },
      { name: 'wrong root', raw: launchLine({ projectRoot: '/srv/other-project' }), code: 'project_mismatch' },
      {
        name: 'missing version',
        raw: `${JSON.stringify(launchData({ version: undefined }))}\n`,
        code: 'invalid_launch_output'
      },
      { name: 'empty version', raw: launchLine({ version: '' }), code: 'invalid_launch_output' },
      { name: 'non-printable version', raw: launchLine({ version: '0.2.0\n' }), code: 'invalid_launch_output' }
    ];
    for (const testCase of cases) {
      const { spawn, calls } = createSpawner(call => {
        if (isPreflightCall(call)) {
          respondPreflight(call);
          return;
        }
        call.child.stdout.write(testCase.raw);
      });
      const error = await expectManagedError(startManagedSsh(makeSpec(), { spawn }), testCase.code);
      expect(error.message, testCase.name).not.toContain(TOKEN);
      expect(error.message, testCase.name).not.toContain('/srv/other-project');
      expect(calls).toHaveLength(2);
      await tick();
      expect(findCall(calls, 'launcher').child.kills, testCase.name).toContain('SIGTERM');
    }
  });

  it('guards refused and privileged ports before spawning the tunnel', async () => {
    const refusedPorts = [
      { port: 22, url: 'http://127.0.0.1:22/' },
      { port: 25, url: 'http://127.0.0.1:25/' },
      { port: 80, url: 'http://127.0.0.1:80/' },
      { port: 1023, url: 'http://127.0.0.1:1023/' },
      { port: 6000, url: 'http://127.0.0.1:6000/' },
      { port: 10080, url: 'http://127.0.0.1:10080/' }
    ];
    for (const entry of refusedPorts) {
      const { spawn, calls } = createSpawner(call => {
        if (isPreflightCall(call)) {
          respondPreflight(call);
          return;
        }
        call.child.stdout.write(launchLine({ ...entry }, entry.port));
      });
      await expectManagedError(startManagedSsh(makeSpec(), { spawn }), 'unsupported_port');
      expect(calls).toHaveLength(2);
      await tick();
      expect(findCall(calls, 'launcher').child.kills).toContain('SIGTERM');
    }
  });

  it('rejects oversized startup output and cleans up the launcher', async () => {
    const { spawn, calls } = createSpawner(call => {
      if (isPreflightCall(call)) {
        respondPreflight(call);
        return;
      }
      call.child.stdout.write('x'.repeat(70 * 1024));
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn }), 'invalid_launch_output');
    expect(calls).toHaveLength(2);
    await tick();
    expect(findCall(calls, 'launcher').child.kills).toContain('SIGTERM');
  });

  it('handles launcher timeout, tunnel timeout and partial failures', async () => {
    const silentLauncher = createSpawner(call => {
      if (isPreflightCall(call)) respondPreflight(call);
    });
    await expectManagedError(
      startManagedSsh(makeSpec({ launchTimeoutMs: 20 }), { spawn: silentLauncher.spawn }),
      'launch_timeout'
    );
    expect(silentLauncher.calls).toHaveLength(2);
    expect(findCall(silentLauncher.calls, 'launcher').child.kills).toContain('SIGTERM');

    const silentTunnel = createSpawner(call => {
      if (isPreflightCall(call)) respondPreflight(call);
      else if (isLauncherCall(call)) call.child.stdout.write(launchLine());
    });
    await expectManagedError(
      startManagedSsh(makeSpec({ tunnelTimeoutMs: 20 }), { spawn: silentTunnel.spawn }),
      'tunnel_timeout'
    );
    expect(silentTunnel.calls).toHaveLength(3);
    expect(findCall(silentTunnel.calls, 'launcher').child.kills).toContain('SIGTERM');
    expect(findCall(silentTunnel.calls, 'tunnel').child.kills).toContain('SIGTERM');

    const tunnelExits = createSpawner(call => {
      if (isPreflightCall(call)) respondPreflight(call);
      else if (isLauncherCall(call)) call.child.stdout.write(launchLine());
      else {
        call.child.stderr.write(tunnelBindFailure(PORT));
        call.child.exit(255, null);
      }
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: tunnelExits.spawn }), 'tunnel_failed');
    expect(tunnelExits.calls).toHaveLength(3);
    await tick();
    expect(findCall(tunnelExits.calls, 'launcher').child.kills).toContain('SIGTERM');

    const launcherExitsDuringTunnel = createSpawner(call => {
      if (isPreflightCall(call)) {
        respondPreflight(call);
      } else if (isLauncherCall(call)) {
        call.child.stdout.write(launchLine());
        setImmediate(() => call.child.exit(6, null));
      }
    });
    await expectManagedError(
      startManagedSsh(makeSpec(), { spawn: launcherExitsDuringTunnel.spawn }),
      'launch_failed'
    );
    expect(launcherExitsDuringTunnel.calls).toHaveLength(3);
    expect(findCall(launcherExitsDuringTunnel.calls, 'tunnel').child.kills).toContain('SIGTERM');

    const tunnelSpawnError = createSpawner(call => {
      if (isPreflightCall(call)) respondPreflight(call);
      else if (isLauncherCall(call)) call.child.stdout.write(launchLine());
      else call.child.spawnError();
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: tunnelSpawnError.spawn }), 'spawn_failed');
    await tick();
    expect(tunnelSpawnError.calls).toHaveLength(3);
    expect(findCall(tunnelSpawnError.calls, 'launcher').child.kills).toContain('SIGTERM');

    let attempt = 0;
    const launcherChildren: FakeChild[] = [];
    const tunnelThrows: ManagedSshSpawn = (_command, args) => {
      attempt += 1;
      const child = new FakeChild();
      if (attempt === 1) {
        const destination = args[args.length - 1] ?? '';
        queueMicrotask(() => {
          child.stdout.write(preflightOutput());
          child.stdout.end();
          child.stderr.write(preflightDiagnostic(destination));
          child.stderr.end();
          setImmediate(() => child.exit(0, null));
        });
        return child as unknown as ManagedSshChildProcess;
      }
      if (attempt === 2) {
        launcherChildren.push(child);
        queueMicrotask(() => child.stdout.write(launchLine()));
        return child as unknown as ManagedSshChildProcess;
      }
      throw new Error('tunnel spawn threw');
    };
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: tunnelThrows }), 'spawn_failed');
    await tick();
    expect(launcherChildren[0]!.kills).toContain('SIGTERM');
  });

  it('cancels during launch and tunnel setup and tears down both processes', async () => {
    const launchController = new AbortController();
    const silentLauncher = createSpawner(call => {
      if (isPreflightCall(call)) respondPreflight(call);
    });
    const launching = startManagedSsh(makeSpec({ signal: launchController.signal }), {
      spawn: silentLauncher.spawn
    });
    await waitFor(() => silentLauncher.calls.length === 2);
    launchController.abort();
    await expectManagedError(launching, 'cancelled');
    const silentLauncherCall = findCall(silentLauncher.calls, 'launcher');
    expect(silentLauncherCall.child.kills).toContain('SIGTERM');
    expect(silentLauncherCall.child.stdinEnded).toBe(true);

    // A late startup line and exit after cancellation must not produce a connection.
    silentLauncherCall.child.stdout.write(launchLine());
    silentLauncherCall.child.exit(0, null);
    await tick();
    expect(silentLauncher.calls).toHaveLength(2);

    const tunnelController = new AbortController();
    const stalledTunnel = createSpawner(call => {
      if (isPreflightCall(call)) respondPreflight(call);
      else if (isLauncherCall(call)) call.child.stdout.write(launchLine());
    });
    const tunnelling = startManagedSsh(makeSpec({ signal: tunnelController.signal }), {
      spawn: stalledTunnel.spawn
    });
    await waitFor(() => stalledTunnel.calls.length === 3);
    tunnelController.abort();
    await expectManagedError(tunnelling, 'cancelled');
    expect(stalledTunnel.calls).toHaveLength(3);
    expect(findCall(stalledTunnel.calls, 'launcher').child.kills).toContain('SIGTERM');
    const stalledTunnelCall = findCall(stalledTunnel.calls, 'tunnel');
    expect(stalledTunnelCall.child.kills).toContain('SIGTERM');

    // Late success sequence and exit after cancellation are ignored.
    stalledTunnelCall.child.stderr.write(tunnelSuccessSequence());
    stalledTunnelCall.child.exit(0, null);
    await tick();
  });

  it('reports unexpected tunnel and launcher exits after startup', async () => {
    const tunnelCase = standardSpawner();
    const connection = await startManagedSsh(makeSpec(), { spawn: tunnelCase.spawn });
    const exits: ManagedSshExit[] = [];
    connection.onExit(exit => exits.push(exit));
    const tunnelCall = findCall(tunnelCase.calls, 'tunnel');
    const launcherCall = findCall(tunnelCase.calls, 'launcher');
    tunnelCall.child.exit(7, null);
    await expect(connection.exited).resolves.toEqual({
      reason: 'tunnel_exit',
      expected: false,
      code: 7,
      signal: null
    });
    expect(exits).toHaveLength(1);
    expect(connection.closed).toBe(true);
    expect(launcherCall.child.kills).toContain('SIGTERM');
    // Late exit and repeated close keep the original notification.
    launcherCall.child.exit(0, null);
    await connection.close();
    expect(exits).toHaveLength(1);
    await expect(connection.exited).resolves.toMatchObject({ reason: 'tunnel_exit' });

    const launcherCase = standardSpawner();
    const second = await startManagedSsh(makeSpec(), { spawn: launcherCase.spawn });
    const secondExits: ManagedSshExit[] = [];
    second.onExit(exit => secondExits.push(exit));
    const secondLauncher = findCall(launcherCase.calls, 'launcher');
    const secondTunnel = findCall(launcherCase.calls, 'tunnel');
    secondLauncher.child.exit(null, 'SIGSEGV');
    await expect(second.exited).resolves.toEqual({
      reason: 'launcher_exit',
      expected: false,
      code: null,
      signal: 'SIGSEGV'
    });
    expect(secondExits).toHaveLength(1);
    expect(secondTunnel.child.kills).toContain('SIGTERM');
    // Late bind confirmation after launcher loss is ignored.
    secondTunnel.child.stderr.write(tunnelSuccessSequence());
    await tick();
  });

  it('does not treat the pre-bind prefix as success and discloses no token to a pre-existing listener', async () => {
    const listener = await listenJson((_url, _auth, res) => {
      jsonResponse(res, 200, {
        ok: true,
        name: 'texpane',
        version: TEXPANE_VERSION,
        protocol: 2
      });
    });
    try {
      const port = listener.port;
      let prefixSent = false;
      let releaseFailure: () => void = () => {};
      const failureGate = new Promise<void>(resolve => {
        releaseFailure = resolve;
      });
      const { spawn, calls } = createSpawner(call => {
        if (isPreflightCall(call)) {
          respondPreflight(call);
        } else if (isLauncherCall(call)) {
          call.child.stdout.write(launchLine({}, port));
        } else {
          // OpenSSH emits both forwarding lines before attempting the bind.
          call.child.stderr.write(tunnelFalseSuccessPrefix(port));
          prefixSent = true;
          void failureGate.then(() => {
            call.child.stderr.write(tunnelBindFailure(port));
            call.child.exit(255, null);
          });
        }
      });
      let settled = false;
      let connected: ManagedSshConnection | null = null;
      let caught: unknown;
      startManagedSsh(makeSpec({ tunnelTimeoutMs: 500 }), { spawn }).then(
        connection => {
          settled = true;
          connected = connection;
        },
        error => {
          settled = true;
          caught = error;
        }
      );
      await waitFor(() => prefixSent, 2000, 1);
      await tick();
      expect(settled).toBe(false);
      expect(connected).toBeNull();
      releaseFailure();
      await waitFor(() => settled, 2000, 1);
      expect(connected).toBeNull();
      expect(caught).toBeInstanceOf(ManagedSshError);
      const error = caught as ManagedSshError;
      expect(error.code).toBe('tunnel_failed');
      expect(error.message).not.toContain(TOKEN);
      await tick();
      expect(listener.requests).toEqual([]);
      expect(findCall(calls, 'launcher').child.kills).toContain('SIGTERM');
      for (const call of calls) {
        expect(collectAllText(call)).not.toContain(TOKEN);
      }
    } finally {
      await listener.close();
    }
  });

  it('unsubscribes exit listeners and treats a process that never exits as bounded', async () => {
    const { spawn, calls } = standardSpawner();
    const connection = await startManagedSsh(makeSpec({ terminateTimeoutMs: 10 }), { spawn });
    const unsubscribed = vi.fn();
    const unsubscribe = connection.onExit(unsubscribed);
    unsubscribe();
    const launcher = findCall(calls, 'launcher');
    const tunnel = findCall(calls, 'tunnel');
    launcher.child.ignoreTerm = true;
    launcher.child.ignoreKill = true;
    tunnel.child.ignoreTerm = true;
    tunnel.child.ignoreKill = true;
    await connection.close();
    expect(unsubscribed).not.toHaveBeenCalled();
    expect(launcher.child.kills).toEqual(['SIGTERM', 'SIGKILL']);
    expect(tunnel.child.kills).toEqual(['SIGTERM', 'SIGKILL']);
  });
});

describe('managed SSH config preflight and post-bind readiness', () => {
  it('rejects configured forwardings and unsafe SSH settings before spawning the launcher', async () => {
    const unsafeLines = [
      'localforward [127.0.0.1]:41111 [127.0.0.1]:41111',
      'remoteforward [127.0.0.1]:41112 [127.0.0.1]:41112',
      'dynamicforward [127.0.0.1]:41113',
      'forwardagent yes',
      'forwardx11 yes',
      'forwardx11trusted yes',
      'forkafterauthentication yes',
      'permitlocalcommand yes',
      'controlmaster auto',
      'controlpersist 300',
      'requesttty yes',
      'exitonforwardfailure no',
      'clearallforwardings yes',
      'gatewayports yes',
      'remotecommand echo nope'
    ];
    for (const line of unsafeLines) {
      const { spawn, calls } = createSpawner(call => {
        if (isPreflightCall(call)) respondPreflight(call, preflightOutput([line]));
      });
      const error = await expectManagedError(startManagedSsh(makeSpec(), { spawn }), 'unsafe_ssh_config');
      expect(error.message, line).toBe('The SSH alias configuration contains unsafe forwarding options.');
      expect(calls).toHaveLength(1);
      expect(isPreflightCall(calls[0]!)).toBe(true);
      await tick();
      expect(calls[0]!.child.kills, line).toContain('SIGTERM');
    }
  });

  it('fails closed when the SSH config preflight exits badly, overflows, times out or is cancelled', async () => {
    const nonzero = createSpawner(call => {
      if (isPreflightCall(call)) respondPreflight(call, preflightOutput(), 1);
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: nonzero.spawn }), 'unsafe_ssh_config');
    expect(nonzero.calls).toHaveLength(1);

    const spawnError = createSpawner(call => {
      if (isPreflightCall(call)) call.child.spawnError();
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: spawnError.spawn }), 'spawn_failed');
    expect(spawnError.calls).toHaveLength(1);

    const oversized = createSpawner(call => {
      if (isPreflightCall(call)) respondPreflight(call, 'x'.repeat(300 * 1024));
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: oversized.spawn }), 'unsafe_ssh_config');
    expect(oversized.calls).toHaveLength(1);
    await tick();
    expect(oversized.calls[0]!.child.kills).toContain('SIGTERM');

    const hanging = createSpawner(() => {});
    await expectManagedError(
      startManagedSsh(makeSpec({ tunnelTimeoutMs: 20 }), { spawn: hanging.spawn }),
      'tunnel_timeout'
    );
    expect(hanging.calls).toHaveLength(1);
    expect(hanging.calls[0]!.child.kills).toContain('SIGTERM');

    const controller = new AbortController();
    const cancelPreflight = createSpawner(() => {});
    const attempt = startManagedSsh(makeSpec({ signal: controller.signal }), {
      spawn: cancelPreflight.spawn
    });
    await waitFor(() => cancelPreflight.calls.length === 1);
    controller.abort();
    await expectManagedError(attempt, 'cancelled');
    expect(cancelPreflight.calls[0]!.child.kills).toContain('SIGTERM');
  });

  it('requires an authentic exact-destination OpenSSH config diagnostic', async () => {
    const rejectedCases: Array<{ name: string; stderr: string }> = [
      { name: 'absent diagnostic', stderr: '' },
      { name: 'wildcard-only diagnostic', stderr: preflightDiagnostic('*') },
      { name: 'wildcard pattern diagnostic', stderr: preflightDiagnostic('*.example') },
      { name: 'question-mark pattern diagnostic', stderr: preflightDiagnostic('local??') },
      { name: 'unrelated destination diagnostic', stderr: preflightDiagnostic('other-box') },
      {
        name: 'arbitrary suffix message',
        stderr: `debug1: /etc/ssh/ssh_config line 1: Applying options for ${DESTINATION} extra\n`
      },
      {
        name: 'unknown diagnostic prefix',
        stderr: `debug1: arbitrary text line 1: Applying options for ${DESTINATION}\n`
      },
      {
        name: 'relative config path',
        stderr: `debug1: config line 1: Applying options for ${DESTINATION}\n`
      },
      {
        name: 'non-numeric line number',
        stderr: `debug1: /etc/ssh/ssh_config line x: Applying options for ${DESTINATION}\n`
      },
      {
        name: 'non-debug prefix',
        stderr: `warning: /etc/ssh/ssh_config line 1: Applying options for ${DESTINATION}\n`
      },
      {
        name: 'pattern symbol in diagnostic host',
        stderr: `debug1: /etc/ssh/ssh_config line 1: Applying options for ${DESTINATION}*\n`
      }
    ];
    for (const testCase of rejectedCases) {
      const { spawn, calls } = createSpawner(call => {
        if (isPreflightCall(call)) {
          respondPreflight(call, preflightOutput([], DESTINATION), 0, testCase.stderr);
        }
      });
      const error = await expectManagedError(startManagedSsh(makeSpec(), { spawn }), 'destination_not_mapped');
      expect(error.message, testCase.name).toBe('The SSH destination is not an explicit OpenSSH host mapping.');
      expect(error.message, testCase.name).not.toContain(DESTINATION);
      expect(error.message, testCase.name).not.toContain('/etc/ssh');
      expect(error.message, testCase.name).not.toContain('.ssh');
      expect(calls, testCase.name).toHaveLength(1);
      expect(isPreflightCall(calls[0]!), testCase.name).toBe(true);
      await tick();
    }
  });

  it('accepts authentic exact-destination diagnostics from user, included and system config paths', async () => {
    const acceptedDiagnostics = [
      preflightDiagnostic(DESTINATION, '/etc/ssh/ssh_config', 1),
      preflightDiagnostic(DESTINATION, '/etc/ssh/ssh_config.d/100-macos.conf', 2),
      preflightDiagnostic(DESTINATION, '/Users/me/.ssh/config', 7),
      preflightDiagnostic(DESTINATION, '/tmp/private config dir/included.conf', 3),
      preflightDiagnostic(DESTINATION, '~/.ssh/config', 4),
      preflightDiagnostic(DESTINATION.toUpperCase(), '/etc/ssh/ssh_config', 5)
    ];
    for (const stderr of acceptedDiagnostics) {
      const { spawn, calls } = createSpawner(call => {
        if (isPreflightCall(call)) {
          respondPreflight(call, preflightOutput([], DESTINATION), 0, stderr);
        } else if (isLauncherCall(call)) {
          call.child.stdout.write(launchLine());
        } else {
          call.child.stderr.write(tunnelSuccessSequence(PORT));
        }
      });
      const connection = await startManagedSsh(makeSpec(), { spawn });
      expect(connection.port).toBe(PORT);
      expect(calls).toHaveLength(3);
      const preflights = calls.filter(isPreflightCall);
      expect(preflights).toHaveLength(1);
      expect(preflights[0]!.args[0]).toBe('-v');
      expect(preflights[0]!.args).toContain('-G');
      expect(preflights[0]!.args[preflights[0]!.args.length - 1]).toBe(DESTINATION);
      expect(preflights[0]!.args).not.toContain('texpane-probe');
      await connection.close();
    }
  });

  it('reassembles a fragmented exact-destination diagnostic and rejects oversized stderr', async () => {
    const diagnostic = preflightDiagnostic(DESTINATION);
    const fragmented = createSpawner(call => {
      if (isPreflightCall(call)) {
        call.child.stdout.write(preflightOutput([], DESTINATION));
        call.child.stdout.end();
        for (let offset = 0; offset < diagnostic.length; offset += 5) {
          call.child.stderr.write(diagnostic.slice(offset, offset + 5));
        }
        call.child.stderr.end();
        call.child.exit(0, null);
      } else if (isLauncherCall(call)) {
        call.child.stdout.write(launchLine());
      } else {
        call.child.stderr.write(tunnelSuccessSequence(PORT));
      }
    });
    const connection = await startManagedSsh(makeSpec(), { spawn: fragmented.spawn });
    expect(connection.port).toBe(PORT);
    expect(fragmented.calls).toHaveLength(3);
    await connection.close();

    const oversizedStderr = createSpawner(call => {
      if (isPreflightCall(call)) {
        respondPreflight(call, preflightOutput(), 0, 'x'.repeat(300 * 1024));
      }
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: oversizedStderr.spawn }), 'unsafe_ssh_config');
    expect(oversizedStderr.calls).toHaveLength(1);
    await tick();
    expect(oversizedStderr.calls[0]!.child.kills).toContain('SIGTERM');

    const longStderrLine = createSpawner(call => {
      if (isPreflightCall(call)) {
        respondPreflight(call, preflightOutput(), 0, 'x'.repeat(20 * 1024));
      }
    });
    await expectManagedError(startManagedSsh(makeSpec(), { spawn: longStderrLine.spawn }), 'unsafe_ssh_config');
    expect(longStderrLine.calls).toHaveLength(1);
  });

  it('accepts real ssh -G -v diagnostics for exact, nested Include, same-name and mixed stanzas', async () => {
    const fixture = await writeSshConfig({
      config:
        [
          `Include ${'PLACEHOLDER'}/conf.d/*`,
          'Host self-host',
          '  HostName self-host',
          'Host mixed-host',
          '  HostName 10.0.0.5',
          'Host *',
          '  User fallback'
        ].join('\n') + '\n',
      'conf.d/10-main': `Include ${'PLACEHOLDER'}/more/*.conf\n`,
      'more/nested.conf': 'Host nested-host\n  HostName 10.0.0.6\n'
    });
    // Rewrite the absolute Include paths now that the private temp directory exists.
    const dir = dirname(fixture.config);
    const configText = await readFile(fixture.config, 'utf8');
    await writeFile(fixture.config, configText.replaceAll('PLACEHOLDER', dir), { mode: 0o600 });
    const includeText = await readFile(join(dir, 'conf.d/10-main'), 'utf8');
    await writeFile(join(dir, 'conf.d/10-main'), includeText.replaceAll('PLACEHOLDER', dir), { mode: 0o600 });
    try {
      for (const destination of ['self-host', 'mixed-host', 'nested-host']) {
        const spawner = realSshPreflightSpawner(fixture.config);
        const connection = await startManagedSsh(
          makeSpec({ approvedDestination: approveSshDestination(destination) }),
          { spawn: spawner.spawn }
        );
        expect(connection.port).toBe(PORT);
        expect(spawner.calls).toHaveLength(3);
        expect(spawner.calls.filter(isPreflightCall)).toHaveLength(1);
        await connection.close();
      }
    } finally {
      await fixture.cleanup();
    }
  });

  it('rejects real ssh -G -v configs without an exact explicit Host entry', async () => {
    const fixtures: Array<{ name: string; config: string; destination: string; extra?: Record<string, string> }> =
      [
        { name: 'empty config', config: '', destination: 'self-host' },
        { name: 'unrelated alias', config: 'Host other-host\n  HostName 10.0.0.1\n', destination: 'self-host' },
        { name: 'wildcard star', config: 'Host *\n  HostName 10.0.0.2\n', destination: 'self-host' },
        {
          name: 'wildcard pattern',
          config: 'Host *.example\n  HostName 10.0.0.3\n',
          destination: 'foo.example'
        },
        { name: 'question pattern', config: 'Host local??\n  HostName 10.0.0.4\n', destination: 'local12' }
      ];
    for (const testCase of fixtures) {
      const fixture = await writeSshConfig({ config: testCase.config });
      try {
        const spawner = realSshPreflightSpawner(fixture.config);
        const error = await expectManagedError(
          startManagedSsh(makeSpec({ approvedDestination: approveSshDestination(testCase.destination) }), {
            spawn: spawner.spawn
          }),
          'destination_not_mapped'
        );
        expect(error.message, testCase.name).toBe('The SSH destination is not an explicit OpenSSH host mapping.');
        expect(error.message, testCase.name).not.toContain(testCase.destination);
        expect(error.message, testCase.name).not.toContain(fixture.config);
        expect(spawner.calls, testCase.name).toHaveLength(1);
        expect(isPreflightCall(spawner.calls[0]!), testCase.name).toBe(true);
      } finally {
        await fixture.cleanup();
      }
    }
  });

  it('never accepts the pre-bind forwarding prefix as readiness', async () => {
    const { spawn, calls } = createSpawner(call => {
      if (isPreflightCall(call)) respondPreflight(call);
      else if (isLauncherCall(call)) call.child.stdout.write(launchLine());
      else call.child.stderr.write(tunnelFalseSuccessPrefix(PORT));
    });
    await expectManagedError(startManagedSsh(makeSpec({ tunnelTimeoutMs: 30 }), { spawn }), 'tunnel_timeout');
    expect(findCall(calls, 'launcher').child.kills).toContain('SIGTERM');
    expect(findCall(calls, 'tunnel').child.kills).toContain('SIGTERM');
  });

  it('requires the complete real post-bind sequence even when fragmented across chunks', async () => {
    const full = tunnelSuccessSequence(PORT);
    const enteringIndex = full.indexOf('debug1: Entering interactive session.');
    expect(enteringIndex).toBeGreaterThan(0);
    const before = full.slice(0, enteringIndex);
    const after = full.slice(enteringIndex);
    let prefixWritten = false;
    let enteringWritten = false;
    let releaseAfterPrefix: () => void = () => {};
    const afterPrefixGate = new Promise<void>(resolve => {
      releaseAfterPrefix = resolve;
    });
    const { spawn, calls } = createSpawner(call => {
      if (isPreflightCall(call)) {
        respondPreflight(call);
      } else if (isLauncherCall(call)) {
        call.child.stdout.write(launchLine());
      } else {
        const writeFragmented = (text: string, done: () => void): void => {
          let offset = 0;
          const step = (): void => {
            if (offset >= text.length) {
              done();
              return;
            }
            call.child.stderr.write(text.slice(offset, offset + 7));
            offset += 7;
            setImmediate(step);
          };
          step();
        };
        writeFragmented(before, () => {
          prefixWritten = true;
          void afterPrefixGate.then(() => {
            writeFragmented(after, () => {
              enteringWritten = true;
            });
          });
        });
      }
    });
    let settled = false;
    let connection: ManagedSshConnection | null = null;
    let caught: unknown;
    startManagedSsh(makeSpec({ tunnelTimeoutMs: 500 }), { spawn }).then(
      value => {
        settled = true;
        connection = value;
      },
      error => {
        settled = true;
        caught = error;
      }
    );
    await waitFor(() => prefixWritten, 2000, 1);
    await tick();
    expect(settled).toBe(false);
    expect(connection).toBeNull();
    releaseAfterPrefix();
    await waitFor(() => settled && enteringWritten, 2000, 1);
    expect(caught).toBeUndefined();
    expect(connection).not.toBeNull();
    expect(connection!.port).toBe(PORT);
    expect(calls).toHaveLength(3);
    await connection!.close();
  });

  it('rejects stray forwarding debug lines, malformed lines and out-of-order readiness patterns', async () => {
    const sequences = [
      tunnelFalseSuccessPrefix(PORT) +
        'debug1: channel 0: new port-listener [port listener] (inactive timeout: 0)\r\n' +
        `debug1: Local connections to 127.0.0.1:${PORT + 1} forwarded to remote address 127.0.0.1:9\r\n`,
      tunnelFalseSuccessPrefix(PORT) +
        'debug1: Remote connections from LOCALHOST:9 forwarded to local address 127.0.0.1:9\r\n',
      tunnelFalseSuccessPrefix(PORT) + 'debug1: Entering interactive session.\r\n',
      tunnelSuccessSequence(PORT + 1),
      tunnelFalseSuccessPrefix(PORT) +
        'debug1: channel 1: new port-listener [port listener] (inactive timeout: 0)\r\n' +
        'debug1: Entering interactive session.\r\n',
      tunnelFalseSuccessPrefix(PORT) +
        'debug1: channel 0: new port-listener [port listener] (inactive timeout: 99)\r\n' +
        'debug1: Entering interactive session.\r\n',
      'x'.repeat(9000)
    ];
    for (const sequence of sequences) {
      const { spawn, calls } = createSpawner(call => {
        if (isPreflightCall(call)) respondPreflight(call);
        else if (isLauncherCall(call)) call.child.stdout.write(launchLine());
        else call.child.stderr.write(sequence);
      });
      await expectManagedError(startManagedSsh(makeSpec(), { spawn }), 'tunnel_failed');
      await tick();
      expect(findCall(calls, 'launcher').child.kills).toContain('SIGTERM');
      expect(findCall(calls, 'tunnel').child.kills).toContain('SIGTERM');
    }
  });
});
