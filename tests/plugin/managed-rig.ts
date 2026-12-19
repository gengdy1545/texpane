// Private fixtures for the managed SSH connection suites: a loopback TeXPane server, a fake Orca
// host and CLI, and a scripted OpenSSH spawner. Tests drive the production manager unchanged.
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { expect } from 'vitest';
import { TEXPANE_VERSION } from '@texpane/core';
import type {
  ManagedSshChildProcess,
  ManagedSshSpawn,
  ManagedSshSpawnOptions
} from '../../plugin/src/managed-ssh.js';
import type { OrcaCliRequest, OrcaCliRunOptions, OrcaCliRunner } from '../../plugin/src/managed-target.js';
import type { RemoteConnectionStatus } from '../../plugin/src/protocol.js';
import { RemoteConnectionManager } from '../../plugin/src/remote-connection.js';
import type { WorkspaceHost } from '../../plugin/src/workspace-resolution.js';

export const PANEL_ID = 'panel-1';
export const WORKSPACE_ID = 'ws-a';
export const SSH_TARGET_ID = 'host-1';
export const ENV_ID = 'env-1';
export const RUNTIME_INSTANCE_ID = 'runtime-1';
export const TOKEN = 'managed-test-token-1234567890';
export const PROJECT_ROOT = '/srv/paper';
export const ALIAS = 'build-box';
export const PAYLOAD = Buffer.from('// texpane managed test payload\n');
export const PAYLOAD_SHA = createHash('sha256').update(PAYLOAD).digest('hex');
export const ASSETS = {
  launcherSource: '#!/bin/sh\n# texpane-remote\n',
  payload: PAYLOAD,
  sha256: PAYLOAD_SHA
};

export function jsonResponse(res: http.ServerResponse, status: number, body: unknown): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': String(data.length) });
  res.end(data);
}

export function minimalState(
  projectRoot: string,
  projectName = 'paper',
  build: 'running' | 'queued' | 'idle' = 'idle'
): Record<string, unknown> {
  return {
    projectRoot,
    projectName,
    selection: { directory: '.', projects: ['.'], folders: ['.'], generation: 1, truncated: false },
    trusted: false,
    config: { main: null, engine: 'pdflatex', compileMode: 'manual', trusted: false },
    mainFiles: [],
    mainFile: null,
    mainSource: 'none',
    files: [],
    sourceFiles: [],
    outline: [],
    compile: {
      status: build,
      running: build === 'running',
      queued: build === 'queued',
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

export interface RemoteServerFixture {
  port: number;
  requests: Array<{ url: string; auth: string | undefined }>;
  setRoot(root: string): void;
  setEventsStatus(status: number): void;
  sendState(root?: string, build?: 'running' | 'queued' | 'idle'): void;
  endStreams(): void;
  holdState(): () => void;
  nextStateRequest(): Promise<void>;
  openStreams(): number;
  close(): Promise<void>;
}

export async function startRemoteServer(initialRoot: string): Promise<RemoteServerFixture> {
  let servedRoot = initialRoot;
  let gate: Promise<void> | null = null;
  let waiters: Array<() => void> = [];
  let eventsStatus = 200;
  let openStreams = 0;
  const streams = new Set<http.ServerResponse>();
  const requests: RemoteServerFixture['requests'] = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? '', auth: req.headers.authorization });
    if (req.url === '/api/health') {
      jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2, auth: false });
      return;
    }
    if (req.url === '/api/state') {
      const waiting = waiters;
      waiters = [];
      for (const resolve of waiting) resolve();
      const respond = () => jsonResponse(res, 200, minimalState(servedRoot));
      if (gate) void gate.then(respond);
      else respond();
      return;
    }
    if (req.url === '/api/events') {
      if (eventsStatus !== 200) {
        jsonResponse(res, eventsStatus, {
          error: { code: eventsStatus === 401 ? 'unauthorized' : 'forbidden', message: 'Denied.' }
        });
        return;
      }
      openStreams++;
      streams.add(res);
      let closed = false;
      const done = () => {
        if (closed) return;
        closed = true;
        streams.delete(res);
        openStreams = Math.max(0, openStreams - 1);
      };
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': connected\n\n');
      req.on('close', done);
      res.on('close', done);
      return;
    }
    jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    requests,
    setRoot: root => {
      servedRoot = root;
    },
    setEventsStatus: value => {
      eventsStatus = value;
    },
    sendState: (root, build = 'idle') => {
      const state = minimalState(root ?? servedRoot, 'paper', build);
      const event = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
      for (const res of streams) res.write(event);
    },
    endStreams: () => {
      for (const res of streams) res.end();
    },
    holdState: () => {
      let release: () => void = () => {};
      gate = new Promise<void>(resolve => {
        release = resolve;
      });
      return () => {
        gate = null;
        release();
      };
    },
    nextStateRequest: () => new Promise<void>(resolve => waiters.push(resolve)),
    openStreams: () => openStreams,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}

export interface HostFixture {
  host: WorkspaceHost;
  state: {
    activeWorkspaceId: string | null;
    workspaces: Array<Record<string, unknown>>;
    truncated: boolean;
    listError: unknown;
  };
  calls: string[];
}

export function fakeHost(
  activeWorkspaceId: string | null,
  workspaces: Array<Record<string, unknown>>
): HostFixture {
  const state = { activeWorkspaceId, workspaces, truncated: false, listError: null as unknown };
  const calls: string[] = [];
  return {
    state,
    calls,
    host: {
      host: {
        call: async method => {
          calls.push(method);
          if (method === 'workspace.readContext') {
            return state.activeWorkspaceId ? { workspaceId: state.activeWorkspaceId } : null;
          }
          if (method === 'workspace.list') {
            if (state.listError) throw state.listError;
            return { workspaces: state.workspaces, truncated: state.truncated };
          }
          throw new Error(`unexpected host call ${method}`);
        }
      }
    }
  };
}

export function workspaceRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: WORKSPACE_ID,
    kind: 'worktree',
    name: 'paper',
    path: PROJECT_ROOT,
    branch: 'main',
    hostId: `ssh:${SSH_TARGET_ID}`,
    ...overrides
  };
}

export interface CliWorld {
  hosts: Record<string, unknown>[];
  environments: Record<string, unknown>[];
  localWorktrees: Record<string, unknown>[];
  pairedWorktrees: Record<string, unknown>[];
  localScope: { hostIds: string[]; omittedHostIds: string[] };
  pairedScope: { hostIds: string[]; omittedHostIds: string[] };
  pairedRuntimeId: string;
  onRun?: (request: OrcaCliRequest, options: OrcaCliRunOptions | undefined) => Promise<void> | void;
}

export function defaultHosts(): Record<string, unknown>[] {
  return [
    { kind: 'local', id: 'local', name: 'this machine' },
    { kind: 'ssh', id: SSH_TARGET_ID, name: ALIAS, connected: true },
    { kind: 'environment', id: ENV_ID, name: 'build-runtime' }
  ];
}

export function defaultEnvironments(): Record<string, unknown>[] {
  return [
    {
      id: ENV_ID,
      name: 'build-runtime',
      runtimeId: RUNTIME_INSTANCE_ID,
      orcadDeployment: { kind: 'ssh', sshTargetId: SSH_TARGET_ID, sshTargetGeneration: 2 }
    }
  ];
}

export function makeWorld(overrides: Partial<CliWorld> = {}): CliWorld {
  return {
    hosts: defaultHosts(),
    environments: defaultEnvironments(),
    localWorktrees: [{ id: WORKSPACE_ID, hostId: `ssh:${SSH_TARGET_ID}`, path: PROJECT_ROOT }],
    pairedWorktrees: [],
    localScope: { hostIds: ['local', `ssh:${SSH_TARGET_ID}`], omittedHostIds: [] },
    pairedScope: { hostIds: ['local'], omittedHostIds: [] },
    pairedRuntimeId: RUNTIME_INSTANCE_ID,
    ...overrides
  };
}

export function envelope(result: unknown, runtimeId = 'runtime-local'): string {
  return JSON.stringify({ id: 'req-1', ok: true, result, _meta: { runtimeId } });
}

export function createCli(world: CliWorld): {
  cli: OrcaCliRunner;
  requests: OrcaCliRequest[];
  options: Array<OrcaCliRunOptions | undefined>;
} {
  const requests: OrcaCliRequest[] = [];
  const options: Array<OrcaCliRunOptions | undefined> = [];
  const cli: OrcaCliRunner = {
    run: async (request, runOptions) => {
      requests.push(request);
      options.push(runOptions);
      await world.onRun?.(request, runOptions);
      if (runOptions?.signal?.aborted) {
        throw Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
      }
      if (request.command === 'host list') return { stdout: envelope({ hosts: world.hosts }) };
      if (request.command === 'environment list') {
        return { stdout: envelope({ environments: world.environments }) };
      }
      const paired = request.scope.kind === 'paired';
      const rows = paired ? world.pairedWorktrees : world.localWorktrees;
      const scope = paired ? world.pairedScope : world.localScope;
      return {
        stdout: envelope(
          { worktrees: rows, hostScope: scope, totalCount: rows.length, truncated: false },
          paired ? world.pairedRuntimeId : 'runtime-local'
        )
      };
    }
  };
  return { cli, requests, options };
}

export class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdinChunks: Buffer[] = [];
  stdinEnded = false;
  readonly kills: Array<NodeJS.Signals | undefined> = [];
  killDelayMs = 0;
  private exited = false;

  constructor() {
    super();
    this.stdin.on('data', (chunk: Buffer | string) => this.stdinChunks.push(Buffer.from(chunk)));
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

  get hasExited(): boolean {
    return this.exited;
  }

  kill(signal?: NodeJS.Signals): boolean {
    this.kills.push(signal);
    const name = signal ?? 'SIGTERM';
    if (this.killDelayMs > 0) setTimeout(() => this.exit(null, name), this.killDelayMs);
    else setImmediate(() => this.exit(null, name));
    return true;
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.exited) return;
    this.exited = true;
    this.emit('exit', code, signal);
  }
}

export interface SpawnCall {
  command: string;
  args: string[];
  options: ManagedSshSpawnOptions;
  child: FakeChild;
}

export function createSpawner(handler: (call: SpawnCall, index: number) => void): {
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

export function launchLine(root: string, port: number, overrides: Record<string, unknown> = {}): string {
  return `${JSON.stringify({
    url: `http://127.0.0.1:${port}/`,
    launchUrl: `http://127.0.0.1:${port}/#token=${TOKEN}`,
    token: TOKEN,
    port,
    host: '127.0.0.1',
    projectRoot: root,
    stateDir: '/tmp/texpane-managed-state',
    version: '0.2.0',
    ...overrides
  })}\n`;
}

export function bindLine(port: number): string {
  return [
    `debug1: Local connections to 127.0.0.1:${port} forwarded to remote address 127.0.0.1:${port}`,
    `debug1: Local forwarding listening on 127.0.0.1 port ${port}.`,
    'debug1: channel 0: new port-listener [port listener] (inactive timeout: 0)',
    'debug1: Entering interactive session.',
    ''
  ].join('\n');
}

export function answerPreflight(call: SpawnCall): void {
  const destination = call.args[call.args.length - 1] ?? '';
  call.child.stdout.end(`host ${destination}\nhostname 10.0.0.1\nbatchmode yes\nexitonforwardfailure yes\n`);
  call.child.stderr.end(
    `debug1: Reading configuration data /etc/ssh/ssh_config\ndebug1: /etc/ssh/ssh_config line 1: Applying options for ${destination}\n`
  );
  call.child.exit(0);
}

export function standardSpawner(
  root: string,
  port: number,
  onLauncher?: (call: SpawnCall) => void
): { spawn: ManagedSshSpawn; calls: SpawnCall[] } {
  return createSpawner(call => {
    if (call.args.includes('-G')) {
      answerPreflight(call);
    } else if (call.args.includes('-N')) {
      call.child.stderr.write(bindLine(port));
    } else {
      onLauncher?.(call);
      call.child.stdout.write(launchLine(root, port));
    }
  });
}

export function makeManager(
  fixture: HostFixture,
  cli: OrcaCliRunner,
  spawn: ManagedSshSpawn,
  options: {
    changes?: Array<{ workspaceId: string; connected: boolean }>;
    states?: Array<{ workspaceId: string; connectionId: number }>;
    managedTokens?: { maxEntries?: number; ttlMs?: number };
  } = {}
): RemoteConnectionManager {
  return new RemoteConnectionManager(
    fixture.host,
    {
      onConnectionChanged: (workspaceId, connected) => options.changes?.push({ workspaceId, connected }),
      onState: (workspaceId, connectionId) => options.states?.push({ workspaceId, connectionId })
    },
    {
      managed: { cli, spawn, assets: () => ASSETS },
      ...(options.managedTokens ? { managedTokens: options.managedTokens } : {})
    }
  );
}

export async function discoverConfirm(
  manager: RemoteConnectionManager,
  panelId = PANEL_ID
): Promise<{ targetToken: string; candidateToken: string }> {
  const status = await manager.status(panelId);
  const result = await manager.managedDiscover(panelId, { targetToken: status.targetToken! });
  expect(result.kind).toBe('confirm');
  if (result.kind !== 'confirm') throw new Error('expected confirm');
  return {
    targetToken: status.targetToken!,
    candidateToken: result.candidateToken
  };
}

/** Unique safe Orca SSH target name for a fake host id; the default host keeps ALIAS. */
export function aliasForTarget(id: string): string {
  return id === SSH_TARGET_ID ? ALIAS : `${ALIAS}-${id}`;
}

export interface ManagedRigOptions {
  /** Orca workspace rows; their `ssh:` rows also form the fake Orca CLI inventory. */
  rows?: Array<Record<string, unknown>>;
  active?: string | null;
  root?: string;
  managedTokens?: { maxEntries?: number; ttlMs?: number };
  onState?: (workspaceId: string, connectionId: number, projectRoot: string) => void;
}

interface ManagedConfirmation {
  targetToken: string;
  candidateToken: string;
}

export interface ManagedRig {
  server: RemoteServerFixture;
  fixture: HostFixture;
  world: CliWorld;
  cli: ReturnType<typeof createCli>;
  spawner: ReturnType<typeof createSpawner>;
  manager: RemoteConnectionManager;
  changes: Array<{ workspaceId: string; connected: boolean }>;
  activeCounts: number[];
  /** Re-points the next launcher at another loopback server and project root. */
  route: { root: string; port: number };
  /** Issues a target token and a confirmation candidate for one workspace without starting SSH. */
  discover(requested?: string | null, panelId?: string): Promise<ManagedConfirmation>;
  /** Approves a confirmation, as the panel does after user consent. */
  approve(confirmation: ManagedConfirmation, panelId?: string): Promise<RemoteConnectionStatus>;
  /** Runs discovery, confirmation and approval for one workspace through the managed flow. */
  connect(requested?: string | null, panelId?: string): Promise<RemoteConnectionStatus>;
  close(): Promise<void>;
}

/**
 * Builds a managed SSH rig over live rows. Mutating a row changes both the Orca workspace list and
 * the fake CLI inventory, so target drift is observable at every revalidation point.
 */
export async function createManagedRig(options: ManagedRigOptions = {}): Promise<ManagedRig> {
  const root = options.root ?? PROJECT_ROOT;
  const rows = options.rows ?? [workspaceRow()];
  const server = await startRemoteServer(root);
  const fixture = fakeHost(options.active === undefined ? WORKSPACE_ID : options.active, rows);
  const sshIds = (): string[] => [
    ...new Set(
      fixture.state.workspaces
        .map(row => String(row.hostId ?? ''))
        .filter(hostId => hostId.startsWith('ssh:'))
        .map(hostId => hostId.slice(4))
    )
  ];
  const world = makeWorld();
  Object.defineProperties(world, {
    hosts: {
      get: () => [
        { kind: 'local', id: 'local', name: 'this machine' },
        ...sshIds().map(id => ({ kind: 'ssh', id, name: aliasForTarget(id), connected: true })),
        ...sshIds().map(id => ({ kind: 'environment', id: `env-${id}`, name: 'build-runtime' }))
      ]
    },
    environments: {
      get: () =>
        sshIds().map(id => ({
          id: `env-${id}`,
          name: 'build-runtime',
          runtimeId: `runtime-${id}`,
          orcadDeployment: { kind: 'ssh', sshTargetId: id, sshTargetGeneration: 2 }
        }))
    },
    localWorktrees: {
      get: () =>
        fixture.state.workspaces
          .filter(row => String(row.hostId ?? '').startsWith('ssh:'))
          .map(row => ({ id: row.id, hostId: row.hostId, path: row.path }))
    },
    localScope: {
      get: () => ({ hostIds: ['local', ...sshIds().map(id => `ssh:${id}`)], omittedHostIds: [] })
    }
  });
  const cli = createCli(world);
  const route = { root, port: server.port };
  const spawner = createSpawner(call => {
    if (call.args.includes('-G')) answerPreflight(call);
    else if (call.args.includes('-N')) call.child.stderr.write(bindLine(route.port));
    else call.child.stdout.write(launchLine(route.root, route.port));
  });
  const changes: ManagedRig['changes'] = [];
  const activeCounts: number[] = [];
  const manager: RemoteConnectionManager = new RemoteConnectionManager(
    fixture.host,
    {
      onConnectionChanged: (workspaceId, connected) => {
        changes.push({ workspaceId, connected });
        activeCounts.push(manager.activeCount());
      },
      onState: (workspaceId, connectionId, state) =>
        options.onState?.(workspaceId, connectionId, state.projectRoot)
    },
    {
      managed: { cli: cli.cli, spawn: spawner.spawn, assets: () => ASSETS },
      ...(options.managedTokens ? { managedTokens: options.managedTokens } : {})
    }
  );
  const rig: ManagedRig = {
    server,
    fixture,
    world,
    cli,
    spawner,
    manager,
    changes,
    activeCounts,
    route,
    async discover(requested = null, panelId = PANEL_ID) {
      const status = await manager.status(panelId, requested);
      const discovered = await manager.managedDiscover(panelId, { targetToken: status.targetToken! });
      if (discovered.kind !== 'confirm') throw new Error(`expected confirm, got ${JSON.stringify(discovered)}`);
      return { targetToken: status.targetToken!, candidateToken: discovered.candidateToken };
    },
    approve(confirmation, panelId = PANEL_ID) {
      return manager.managedConnect(panelId, { ...confirmation, approved: true });
    },
    async connect(requested = null, panelId = PANEL_ID) {
      return rig.approve(await rig.discover(requested, panelId), panelId);
    },
    async close() {
      await manager.closeAll();
      await server.close();
    }
  };
  return rig;
}
