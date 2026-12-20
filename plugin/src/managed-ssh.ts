import { spawn as nodeSpawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import {
  RemoteProjectClient,
  normalizeRemoteEndpoint,
  type RemoteProjectClientOptions,
  type RemoteProjectEndpoint
} from './remote-project-client';

/** Error codes for the managed SSH transport lifecycle. Messages are fixed and contain no remote data. */
export type ManagedSshErrorCode =
  | 'cancelled'
  | 'invalid_spec'
  | 'invalid_destination'
  | 'destination_not_mapped'
  | 'invalid_expected_root'
  | 'invalid_launch'
  | 'invalid_options'
  | 'spawn_failed'
  | 'node_required'
  | 'node_incompatible'
  | 'node_runtime_invalid'
  | 'unsafe_ssh_config'
  | 'launch_failed'
  | 'launch_timeout'
  | 'invalid_launch_output'
  | 'project_mismatch'
  | 'unsupported_port'
  | 'tunnel_failed'
  | 'tunnel_timeout'
  | 'closed';

const SAFE_MESSAGES: Record<ManagedSshErrorCode, string> = {
  cancelled: 'The managed SSH connection attempt was cancelled.',
  invalid_spec: 'The managed SSH launch specification is invalid.',
  invalid_destination: 'The SSH destination must be an explicit alias, not a user and host.',
  destination_not_mapped: 'The SSH destination is not an explicit OpenSSH host mapping.',
  invalid_expected_root: 'An exact remote project root is required.',
  invalid_launch: 'The remote launch command is invalid.',
  invalid_options: 'Managed SSH lifecycle options are invalid.',
  spawn_failed: 'Could not start the OpenSSH process.',
  node_required: 'The remote host requires Node.js 22 or newer to run TeXPane.',
  node_incompatible: 'The remote Node.js version is incompatible. Upgrade to Node.js 22 or newer.',
  node_runtime_invalid: 'Remote Node.js runtime verification failed.',
  unsafe_ssh_config: 'The SSH alias configuration contains unsafe forwarding options.',
  launch_failed: 'The remote TeXPane service did not start.',
  launch_timeout: 'The remote TeXPane service did not start in time.',
  invalid_launch_output: 'The remote launcher returned invalid startup data.',
  project_mismatch: 'The remote service is serving a different project root.',
  unsupported_port: 'The remote service reported an unusable loopback port.',
  tunnel_failed: 'Could not establish the loopback SSH tunnel.',
  tunnel_timeout: 'The loopback SSH tunnel was not established in time.',
  closed: 'The managed SSH connection is closed.'
};

/** Safe error raised by the managed SSH lifecycle. It never carries remote output or launch secrets. */
export class ManagedSshError extends Error {
  readonly code: ManagedSshErrorCode;

  constructor(code: ManagedSshErrorCode, message = SAFE_MESSAGES[code]) {
    super(message);
    this.name = 'ManagedSshError';
    this.code = code;
  }
}

/**
 * Trusted launch plan supplied by the separate remote launcher implementation.
 * `command` is the launcher command line passed to OpenSSH in argv; it may be multiline, is never
 * interpolated or modified here, and must not contain secrets.
 * `stdin` is the framed launch input written only to the remote launcher's stdin. The stream stays
 * open for the session lifetime; EOF is the shutdown signal. Secrets stay in private stdout only.
 */
export interface ManagedSshRemoteLaunch {
  readonly command: string;
  readonly stdin: string | Uint8Array;
}

declare const approvedSshDestinationBrand: unique symbol;

/**
 * Opaque approval proof for one exact OpenSSH destination. The managed connection layer mints it
 * after the user explicitly approved the verified Orca target; no alias or destination override
 * can be supplied through it.
 */
export interface ApprovedSshDestination {
  readonly destination: string;
  readonly [approvedSshDestinationBrand]: true;
}

const approvedSshDestinations = new WeakSet<object>();

/**
 * Mints the approval proof passed to `startManagedSsh`. Only the managed connection layer should
 * call this after explicit confirmation of the verified target.
 */
export function approveSshDestination(destination: unknown): ApprovedSshDestination {
  if (!isSafeDestination(destination)) throw new ManagedSshError('invalid_destination');
  const proof = Object.freeze({ destination }) as unknown as ApprovedSshDestination;
  approvedSshDestinations.add(proof);
  return proof;
}

function isApprovedSshDestination(value: unknown): value is ApprovedSshDestination {
  return typeof value === 'object' && value !== null && approvedSshDestinations.has(value);
}

/**
 * Minimal launch specification for the local trusted worker.
 * `approvedDestination` is the managed connection layer's proof for the exact verified Orca SSH
 * target name; arbitrary destinations, user and host strings and command-line fragments are
 * rejected.
 */
export interface ManagedSshLaunchSpec {
  readonly approvedDestination: ApprovedSshDestination;
  readonly expectedProjectRoot: string;
  readonly launch: ManagedSshRemoteLaunch;
  /** Cancels startup; if aborted after startup, closes the managed connection. */
  readonly signal?: AbortSignal;
  readonly launchTimeoutMs?: number;
  readonly tunnelTimeoutMs?: number;
  readonly connectTimeoutMs?: number;
  readonly terminateTimeoutMs?: number;
}

/** Minimal child process surface required by the lifecycle. Node's ChildProcess satisfies it. */
export interface ManagedSshChildProcess {
  readonly stdin: NodeJS.WritableStream | null;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): unknown;
}

export interface ManagedSshSpawnOptions {
  readonly stdio: readonly ['pipe', 'pipe', 'pipe'];
  readonly env: NodeJS.ProcessEnv;
  readonly shell: false;
}

export type ManagedSshSpawn = (
  command: string,
  args: readonly string[],
  options: ManagedSshSpawnOptions
) => ManagedSshChildProcess;

export interface ManagedSshStartOptions {
  /** Injectable subprocess factory for hermetic tests; defaults to Node's child_process.spawn. */
  readonly spawn?: ManagedSshSpawn;
}

type ManagedSshExitReason = 'closed' | 'launcher_exit' | 'tunnel_exit';

/** Exit notification for a managed connection. Only a caller-requested close is expected. */
export interface ManagedSshExit {
  readonly reason: ManagedSshExitReason;
  readonly expected: boolean;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

interface ManagedSshClientOptions {
  requestTimeoutMs?: number;
  maxResponseBytes?: number;
}

/**
 * Live managed transport. The endpoint token stays in memory and is exposed only through the
 * typed endpoint getter and `createClient`; it is not enumerable and never enters notifications.
 */
export interface ManagedSshConnection {
  readonly origin: string;
  readonly port: number;
  readonly projectRoot: string;
  /** Verified loopback endpoint for RemoteProjectClient. The token is never logged or serialized. */
  readonly endpoint: RemoteProjectEndpoint;
  readonly closed: boolean;
  /** Resolves once the connection has ended and both SSH processes have been terminated. */
  readonly exited: Promise<ManagedSshExit>;
  /** Registers an exit notification. Returns an unsubscribe function. Fires at most once. */
  onExit(listener: (exit: ManagedSshExit) => void): () => void;
  /** Creates a RemoteProjectClient bound to the verified endpoint and exact project root. */
  createClient(options?: ManagedSshClientOptions): RemoteProjectClient;
  /** Ends the tunnel and remote launcher, waiting for bounded process teardown. Idempotent. */
  close(): Promise<void>;
  /** Initiates close without waiting; observe `exited` for completion. */
  dispose(): void;
}

const DEFAULT_LAUNCH_TIMEOUT_MS = 20_000;
const DEFAULT_TUNNEL_TIMEOUT_MS = 15_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_TERMINATE_TIMEOUT_MS = 2_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_DESTINATION_LENGTH = 253;
const MAX_ROOT_LENGTH = 4096;
const MAX_COMMAND_BYTES = 64 * 1024;
// Matches scripts/managed-remote/remote-command.mjs: 16-byte length line, 65-byte hash line,
// then at most 32 MiB of raw server payload.
const LAUNCH_HEADER_BYTES = 82;
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;
const MAX_LAUNCH_STDIN_BYTES = LAUNCH_HEADER_BYTES + MAX_PAYLOAD_BYTES;
const MAX_LAUNCH_STDOUT_BYTES = 64 * 1024;
const MAX_SSH_G_OUTPUT_BYTES = 256 * 1024;
const MAX_SSH_G_STDERR_BYTES = 256 * 1024;
const MAX_SSH_G_LINE_CHARS = 16 * 1024;
const MAX_STDERR_LINE_CHARS = 8192;
const SAFE_ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;

function isSafeDestination(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_DESTINATION_LENGTH &&
    SAFE_ALIAS_RE.test(value)
  );
}
const SAFE_VERSION_RE = /^[\x21-\x7e]+$/;
const TUNNEL_PORT_LISTENER_RE = /^debug1: channel 0: new port-listener \[port listener\] \(inactive timeout: 0\)$/;
const TUNNEL_ENTERING_SESSION = 'debug1: Entering interactive session.';

// Ports refused by browsers/HTTP stacks plus privileged and well-known service ports.
const REFUSED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109,
  110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530,
  531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190,
  5060, 5061, 6000, 6566, 6679, 6697, 10080
]);

interface NormalizedSpec {
  destination: string;
  expectedProjectRoot: string;
  launchCommand: string;
  stdin: Buffer;
  signal?: AbortSignal;
  launchTimeoutMs: number;
  tunnelTimeoutMs: number;
  connectTimeoutMs: number;
  terminateTimeoutMs: number;
}

interface LaunchResult {
  endpoint: RemoteProjectEndpoint;
  port: number;
}

interface ProcessEnd {
  kind: 'exit' | 'error';
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface TrackedProcess {
  child: ManagedSshChildProcess;
  ended: boolean;
  end: ProcessEnd | null;
  subscribe(listener: (end: ProcessEnd) => void): () => void;
}

const defaultSpawn: ManagedSshSpawn = (command, args, options) =>
  nodeSpawn(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: options.env,
    shell: false
  }) as unknown as ManagedSshChildProcess;

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function normalizeTimeout(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_TIMEOUT_MS) {
    throw new ManagedSshError('invalid_options');
  }
  return value;
}

function normalizeStdin(value: unknown): Buffer {
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > MAX_LAUNCH_STDIN_BYTES) {
      throw new ManagedSshError('invalid_launch');
    }
    return Buffer.from(value, 'utf8');
  }
  if (value instanceof Uint8Array) {
    if (value.byteLength > MAX_LAUNCH_STDIN_BYTES) {
      throw new ManagedSshError('invalid_launch');
    }
    return Buffer.from(value);
  }
  throw new ManagedSshError('invalid_launch');
}

function normalizeSpec(spec: unknown): NormalizedSpec {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new ManagedSshError('invalid_spec');
  }
  const input = spec as Partial<ManagedSshLaunchSpec>;
  const approvedDestination = input.approvedDestination;
  if (!isApprovedSshDestination(approvedDestination)) {
    throw new ManagedSshError('invalid_spec');
  }
  const destination = approvedDestination.destination;
  if (!isSafeDestination(destination)) {
    throw new ManagedSshError('invalid_destination');
  }
  const expectedProjectRoot = input.expectedProjectRoot;
  if (
    typeof expectedProjectRoot !== 'string' ||
    expectedProjectRoot.length === 0 ||
    expectedProjectRoot.length > MAX_ROOT_LENGTH ||
    hasControlCharacters(expectedProjectRoot)
  ) {
    throw new ManagedSshError('invalid_expected_root');
  }
  const launch = input.launch;
  if (!launch || typeof launch !== 'object' || Array.isArray(launch)) {
    throw new ManagedSshError('invalid_launch');
  }
  const command = launch.command;
  if (
    typeof command !== 'string' ||
    command.length === 0 ||
    command.includes('\0') ||
    Buffer.byteLength(command, 'utf8') > MAX_COMMAND_BYTES
  ) {
    throw new ManagedSshError('invalid_launch');
  }
  const stdin = normalizeStdin(launch.stdin);
  const signal = input.signal;
  if (
    signal !== undefined &&
    (typeof signal !== 'object' ||
      signal === null ||
      typeof signal.aborted !== 'boolean' ||
      typeof signal.addEventListener !== 'function' ||
      typeof signal.removeEventListener !== 'function')
  ) {
    throw new ManagedSshError('invalid_spec');
  }
  return {
    destination,
    expectedProjectRoot,
    launchCommand: command,
    stdin,
    signal,
    launchTimeoutMs: normalizeTimeout(input.launchTimeoutMs, DEFAULT_LAUNCH_TIMEOUT_MS),
    tunnelTimeoutMs: normalizeTimeout(input.tunnelTimeoutMs, DEFAULT_TUNNEL_TIMEOUT_MS),
    connectTimeoutMs: normalizeTimeout(input.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS),
    terminateTimeoutMs: normalizeTimeout(input.terminateTimeoutMs, DEFAULT_TERMINATE_TIMEOUT_MS)
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLaunchLine(line: string, expectedProjectRoot: string): LaunchResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new ManagedSshError('invalid_launch_output');
  }
  if (!isRecord(parsed)) throw new ManagedSshError('invalid_launch_output');
  if (typeof parsed.projectRoot !== 'string') throw new ManagedSshError('invalid_launch_output');
  if (parsed.projectRoot !== expectedProjectRoot) {
    throw new ManagedSshError('project_mismatch');
  }
  if (parsed.host !== '127.0.0.1') throw new ManagedSshError('invalid_launch_output');
  const portValue = parsed.port;
  if (typeof portValue !== 'number' || !Number.isInteger(portValue) || portValue < 1 || portValue > 65535) {
    throw new ManagedSshError('invalid_launch_output');
  }
  if (portValue < 1024 || REFUSED_PORTS.has(portValue)) {
    throw new ManagedSshError('unsupported_port');
  }
  if (typeof parsed.url !== 'string' || typeof parsed.token !== 'string') {
    throw new ManagedSshError('invalid_launch_output');
  }
  let normalizedEndpoint;
  try {
    normalizedEndpoint = normalizeRemoteEndpoint({ url: parsed.url, token: parsed.token });
  } catch {
    throw new ManagedSshError('invalid_launch_output');
  }
  if (normalizedEndpoint.port !== portValue) {
    throw new ManagedSshError('invalid_launch_output');
  }
  if (
    typeof parsed.version !== 'string' ||
    parsed.version.length === 0 ||
    parsed.version.length > 256 ||
    !SAFE_VERSION_RE.test(parsed.version)
  ) {
    throw new ManagedSshError('invalid_launch_output');
  }
  return {
    endpoint: { url: normalizedEndpoint.baseUrl, token: normalizedEndpoint.token },
    port: portValue
  };
}

function connectTimeoutSeconds(connectTimeoutMs: number): number {
  return Math.max(1, Math.min(600, Math.ceil(connectTimeoutMs / 1000)));
}

function commonSshArgs(connectTimeoutMs: number, logLevel: 'ERROR' | 'DEBUG1'): string[] {
  return [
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
    `LogLevel=${logLevel}`,
    '-o',
    `ConnectTimeout=${connectTimeoutSeconds(connectTimeoutMs)}`
  ];
}

function preflightArgs(config: NormalizedSpec): string[] {
  return [
    '-v',
    '-G',
    ...commonSshArgs(config.connectTimeoutMs, 'ERROR'),
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ClearAllForwardings=no',
    '--',
    config.destination
  ];
}

function launcherArgs(config: NormalizedSpec): string[] {
  return [
    ...commonSshArgs(config.connectTimeoutMs, 'ERROR'),
    '-o',
    'ClearAllForwardings=yes',
    '--',
    config.destination,
    config.launchCommand
  ];
}

function tunnelArgs(config: NormalizedSpec, port: number): string[] {
  return [
    '-N',
    '-v',
    ...commonSshArgs(config.connectTimeoutMs, 'DEBUG1'),
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ClearAllForwardings=no',
    '-L',
    `127.0.0.1:${port}:127.0.0.1:${port}`,
    '--',
    config.destination
  ];
}

function isUnsafeSshConfigLine(line: string): boolean {
  if (line.trim().length === 0) return false;
  const parts = line.trim().split(/\s+/);
  const key = (parts[0] ?? '').toLowerCase();
  const value = parts.slice(1).join(' ').toLowerCase();
  if (key === 'localforward' || key === 'remoteforward' || key === 'dynamicforward') {
    return true;
  }
  switch (key) {
    case 'forwardagent':
    case 'forwardx11':
    case 'forwardx11trusted':
    case 'forkafterauthentication':
    case 'permitlocalcommand':
    case 'clearallforwardings':
    case 'gatewayports':
    case 'controlmaster':
    case 'requesttty':
      return value !== 'no' && value !== 'false';
    case 'controlpersist':
      return value !== 'no' && value !== 'false' && value !== '0';
    case 'exitonforwardfailure':
    case 'batchmode':
    case 'stricthostkeychecking':
      return value !== 'yes' && value !== 'true';
    case 'remotecommand':
      return value !== 'none';
    case 'controlpath':
      return value !== 'none' && value !== 'no';
    default:
      return false;
  }
}

function launchFailureForEnd(end: ProcessEnd | null): ManagedSshError {
  if (end?.kind === 'error') return new ManagedSshError('spawn_failed');
  // Use launcher exit codes only. SSH diagnostics may include private or untrusted text.
  if (end?.kind === 'exit') {
    if (end.code === 4) return new ManagedSshError('node_required');
    if (end.code === 8) return new ManagedSshError('node_incompatible');
    if (end.code === 9) return new ManagedSshError('node_runtime_invalid');
  }
  return new ManagedSshError('launch_failed');
}

function spawnOptions(): ManagedSshSpawnOptions {
  const stdio: readonly ['pipe', 'pipe', 'pipe'] = ['pipe', 'pipe', 'pipe'];
  return {
    stdio,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    shell: false
  };
}

function chunkToBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8');
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return Buffer.from(String(chunk), 'utf8');
}

function trackProcess(child: ManagedSshChildProcess): TrackedProcess {
  const listeners = new Set<(end: ProcessEnd) => void>();
  const tracker: TrackedProcess = {
    child,
    ended: false,
    end: null,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
  const finish = (end: ProcessEnd): void => {
    if (tracker.ended) return;
    tracker.ended = true;
    tracker.end = end;
    for (const listener of Array.from(listeners)) {
      try {
        listener(end);
      } catch {
        /* listener failures must not break process cleanup */
      }
    }
    listeners.clear();
  };
  child.on('exit', (code, signal) => {
    finish({ kind: 'exit', code: code ?? null, signal: signal ?? null });
  });
  child.on('error', () => {
    finish({ kind: 'error', code: null, signal: null });
  });
  // Always drain and ignore stream errors; stream contents are never logged or surfaced.
  try {
    child.stdin?.on('error', () => {});
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});
  } catch {
    /* ignore malformed fake streams */
  }
  return tracker;
}

function endStdinStrict(child: ManagedSshChildProcess): void {
  const stdin = child.stdin;
  if (!stdin) return;
  try {
    const writable = stdin as NodeJS.WritableStream & { writableEnded?: boolean };
    if (writable.writableEnded !== true) stdin.end();
  } catch {
    /* ignore */
  }
}

async function waitForProcessEnd(process: TrackedProcess, timeoutMs: number): Promise<boolean> {
  if (process.ended) return true;
  return new Promise(resolve => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | null = null;
    const finish = (ended: boolean): void => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe?.();
      resolve(ended);
    };
    unsubscribe = process.subscribe(() => finish(true));
    timer = setTimeout(() => finish(process.ended), Math.max(1, timeoutMs));
    if (process.ended) finish(true);
  });
}

async function terminateProcess(process: TrackedProcess | null, timeoutMs: number): Promise<void> {
  if (!process) return;
  endStdinStrict(process.child);
  if (process.ended) return;
  try {
    process.child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  if (await waitForProcessEnd(process, timeoutMs)) return;
  if (process.ended) return;
  try {
    process.child.kill('SIGKILL');
  } catch {
    /* ignore */
  }
  await waitForProcessEnd(process, timeoutMs);
}

function classifyTunnelLine(
  line: string,
  state: number,
  expectedConnections: string,
  expectedListening: string
): 'ignore' | 'fail' | number {
  if (
    line.startsWith('bind [') ||
    line.startsWith('channel_setup_fwd_listener_tcpip: cannot listen to port:') ||
    line === 'Could not request local forwarding.' ||
    /^debug1: [Rr]emote (?:connections|forward)/.test(line)
  ) {
    return 'fail';
  }
  if (line.startsWith('debug1: Local connections to ')) {
    return state === 0 && line === expectedConnections ? 1 : 'fail';
  }
  if (line.startsWith('debug1: Local forwarding listening on ')) {
    return state === 1 && line === expectedListening ? 2 : 'fail';
  }
  if (/^debug1: channel \d+: new port-listener\b/.test(line)) {
    return state === 2 && TUNNEL_PORT_LISTENER_RE.test(line) ? 3 : 'fail';
  }
  if (line.startsWith('debug1: Entering interactive session')) {
    return state === 3 && line === TUNNEL_ENTERING_SESSION ? 4 : 'fail';
  }
  return 'ignore';
}

type ParsedSshConfig = Map<string, string[]>;

function parseSshConfigLine(line: string, config: ParsedSshConfig): void {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  const separator = trimmed.search(/\s/);
  const key = (separator === -1 ? trimmed : trimmed.slice(0, separator)).toLowerCase();
  const value = separator === -1 ? '' : trimmed.slice(separator + 1).trim();
  const values = config.get(key);
  if (values) values.push(value);
  else config.set(key, [value]);
}

const LITERAL_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
const DESTINATION_DIAGNOSTIC_RE = /^debug1: (.+?) line ([1-9][0-9]*): Applying options for ([^\r\n]+)$/;

function isAuthenticConfigPath(value: string): boolean {
  if (value.length === 0 || value.length > 4096) return false;
  if (hasControlCharacters(value)) return false;
  if (value === '/' || value === '~/') return false;
  // OpenSSH prints the user, system, included and macOS/Linux config paths as absolute paths
  // (or home-relative paths); anything else is not an authentic diagnostic.
  return value.startsWith('/') || value.startsWith('~/');
}

/**
 * Matches only OpenSSH's own exact-destination config diagnostic, e.g.
 * `debug1: /path/ssh_config line 3: Applying options for host`. The path, line number and literal
 * hostname are validated and the hostname must equal the requested destination case-insensitively;
 * wildcard/pattern diagnostics and any trailing text are rejected.
 */
function isDestinationDiagnostic(line: string, destination: string): boolean {
  const match = DESTINATION_DIAGNOSTIC_RE.exec(line);
  if (!match) return false;
  const configPath = match[1]!;
  const hostPattern = match[3]!;
  if (!isAuthenticConfigPath(configPath)) return false;
  if (!LITERAL_HOST_RE.test(hostPattern)) return false;
  return hostPattern.toLowerCase() === destination.toLowerCase();
}

function querySshConfig(
  config: NormalizedSpec,
  spawnProcess: ManagedSshSpawn,
  onTracked: (tracked: TrackedProcess) => void
): Promise<ParsedSshConfig> {
  return new Promise<ParsedSshConfig>((resolve, reject) => {
    let child: ManagedSshChildProcess;
    try {
      child = spawnProcess('ssh', preflightArgs(config), spawnOptions());
    } catch {
      reject(new ManagedSshError('spawn_failed'));
      return;
    }
    const tracked = trackProcess(child);
    onTracked(tracked);
    endStdinStrict(child);

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribeEnd: (() => void) | null = null;
    let processEnd: ProcessEnd | null = null;
    let stdoutEnded = false;
    let stderrEnded = false;
    let pending = '';
    let stderrPending = '';
    let destinationDiagnostic = false;
    const parsed: ParsedSshConfig = new Map();
    const cleanup = (): void => {
      if (timer !== null) clearTimeout(timer);
      unsubscribeEnd?.();
      config.signal?.removeEventListener('abort', onAbort);
    };
    const fail = (error: ManagedSshError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(parsed);
    };
    const consumeLine = (raw: string): boolean => {
      let line = raw;
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.length > MAX_SSH_G_LINE_CHARS || isUnsafeSshConfigLine(line)) {
        fail(new ManagedSshError('unsafe_ssh_config'));
        return false;
      }
      parseSshConfigLine(line, parsed);
      return true;
    };
    const consumeStderrLine = (raw: string): boolean => {
      let line = raw;
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.length > MAX_SSH_G_LINE_CHARS) {
        fail(new ManagedSshError('unsafe_ssh_config'));
        return false;
      }
      if (isDestinationDiagnostic(line, config.destination)) destinationDiagnostic = true;
      return true;
    };
    const maybeComplete = (): void => {
      if (settled || !processEnd || !stdoutEnded || !stderrEnded) return;
      if (processEnd.kind === 'error') {
        fail(new ManagedSshError('spawn_failed'));
      } else if (processEnd.code !== 0) {
        fail(new ManagedSshError('unsafe_ssh_config'));
      } else if (!destinationDiagnostic) {
        fail(new ManagedSshError('destination_not_mapped'));
      } else {
        succeed();
      }
    };
    const handleProcessEnd = (end: ProcessEnd): void => {
      if (settled) return;
      processEnd = end;
      if (end.kind === 'error') {
        fail(new ManagedSshError('spawn_failed'));
        return;
      }
      if (end.code !== 0) {
        fail(new ManagedSshError('unsafe_ssh_config'));
        return;
      }
      maybeComplete();
    };
    const onAbort = (): void => fail(new ManagedSshError('cancelled'));

    if (config.signal?.aborted) {
      fail(new ManagedSshError('cancelled'));
      return;
    }
    config.signal?.addEventListener('abort', onAbort, { once: true });

    const stdout = child.stdout;
    const stderr = child.stderr;
    if (!stdout || !stderr) {
      fail(new ManagedSshError('spawn_failed'));
      return;
    }

    const stdoutDecoder = new StringDecoder('utf8');
    let stdoutBytes = 0;
    stdout.on('data', (chunk: unknown) => {
      if (settled) return;
      const bytes = chunkToBuffer(chunk);
      stdoutBytes += bytes.byteLength;
      if (stdoutBytes > MAX_SSH_G_OUTPUT_BYTES) {
        fail(new ManagedSshError('unsafe_ssh_config'));
        return;
      }
      pending += stdoutDecoder.write(bytes);
      let newlineIndex = pending.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = pending.slice(0, newlineIndex);
        pending = pending.slice(newlineIndex + 1);
        if (!consumeLine(line)) return;
        newlineIndex = pending.indexOf('\n');
      }
      if (pending.length > MAX_SSH_G_LINE_CHARS) {
        fail(new ManagedSshError('unsafe_ssh_config'));
      }
    });
    stdout.on('end', () => {
      if (settled) return;
      pending += stdoutDecoder.end();
      if (pending.length > 0) {
        if (!consumeLine(pending)) return;
        pending = '';
      }
      stdoutEnded = true;
      maybeComplete();
    });

    const stderrDecoder = new StringDecoder('utf8');
    let stderrBytes = 0;
    stderr.on('data', (chunk: unknown) => {
      if (settled) return;
      const bytes = chunkToBuffer(chunk);
      stderrBytes += bytes.byteLength;
      if (stderrBytes > MAX_SSH_G_STDERR_BYTES) {
        fail(new ManagedSshError('unsafe_ssh_config'));
        return;
      }
      stderrPending += stderrDecoder.write(bytes);
      let newlineIndex = stderrPending.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = stderrPending.slice(0, newlineIndex);
        stderrPending = stderrPending.slice(newlineIndex + 1);
        if (!consumeStderrLine(line)) return;
        newlineIndex = stderrPending.indexOf('\n');
      }
      if (stderrPending.length > MAX_SSH_G_LINE_CHARS) {
        fail(new ManagedSshError('unsafe_ssh_config'));
      }
    });
    stderr.on('end', () => {
      if (settled) return;
      stderrPending += stderrDecoder.end();
      if (stderrPending.length > 0) {
        if (!consumeStderrLine(stderrPending)) return;
        stderrPending = '';
      }
      stderrEnded = true;
      maybeComplete();
    });

    unsubscribeEnd = tracked.subscribe(handleProcessEnd);
    if (tracked.ended) {
      handleProcessEnd(tracked.end ?? { kind: 'exit', code: null, signal: null });
      if (settled) return;
    }
    timer = setTimeout(() => fail(new ManagedSshError('tunnel_timeout')), config.tunnelTimeoutMs);
  });
}

async function verifySshConfig(
  config: NormalizedSpec,
  spawnProcess: ManagedSshSpawn,
  onTracked: (tracked: TrackedProcess) => void
): Promise<void> {
  await querySshConfig(config, spawnProcess, onTracked);
  if (config.signal?.aborted) throw new ManagedSshError('cancelled');
}

async function startLauncher(
  config: NormalizedSpec,
  spawnProcess: ManagedSshSpawn,
  onTracked: (tracked: TrackedProcess) => void
): Promise<LaunchResult> {
  return new Promise<LaunchResult>((resolve, reject) => {
    let child: ManagedSshChildProcess;
    try {
      child = spawnProcess('ssh', launcherArgs(config), spawnOptions());
    } catch {
      reject(new ManagedSshError('spawn_failed'));
      return;
    }
    const tracked = trackProcess(child);
    onTracked(tracked);

    if (config.stdin.byteLength > 0) {
      const stdin = child.stdin;
      if (!stdin) {
        reject(new ManagedSshError('spawn_failed'));
        return;
      }
      try {
        // A false return only means the stream buffered the framed input; keep it open regardless.
        stdin.write(config.stdin);
      } catch {
        reject(new ManagedSshError('launch_failed'));
        return;
      }
    }

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribeEnd: (() => void) | null = null;
    const cleanup = (): void => {
      if (timer !== null) clearTimeout(timer);
      unsubscribeEnd?.();
      config.signal?.removeEventListener('abort', onAbort);
    };
    const fail = (error: ManagedSshError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = (result: LaunchResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onAbort = (): void => fail(new ManagedSshError('cancelled'));

    if (config.signal?.aborted) {
      fail(new ManagedSshError('cancelled'));
      return;
    }
    config.signal?.addEventListener('abort', onAbort, { once: true });

    // Drain and discard stderr; it may contain diagnostics, but it is never parsed for secrets.
    child.stderr?.on('data', () => {
      /* discard */
    });

    const decoder = new StringDecoder('utf8');
    let lineBuffer = '';
    let totalBytes = 0;
    child.stdout?.on('data', (chunk: unknown) => {
      if (settled) return;
      const bytes = chunkToBuffer(chunk);
      totalBytes += bytes.byteLength;
      if (totalBytes > MAX_LAUNCH_STDOUT_BYTES) {
        fail(new ManagedSshError('invalid_launch_output'));
        return;
      }
      lineBuffer += decoder.write(bytes);
      let newlineIndex = lineBuffer.indexOf('\n');
      while (newlineIndex !== -1) {
        let line = lineBuffer.slice(0, newlineIndex);
        lineBuffer = lineBuffer.slice(newlineIndex + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.trim().length > 0) {
          try {
            succeed(parseLaunchLine(line, config.expectedProjectRoot));
          } catch (error) {
            fail(error instanceof ManagedSshError ? error : new ManagedSshError('invalid_launch_output'));
          }
          return;
        }
        newlineIndex = lineBuffer.indexOf('\n');
      }
      if (lineBuffer.length > MAX_LAUNCH_STDOUT_BYTES) {
        fail(new ManagedSshError('invalid_launch_output'));
      }
    });

    unsubscribeEnd = tracked.subscribe(end => {
      fail(launchFailureForEnd(end));
    });
    if (tracked.ended) {
      fail(launchFailureForEnd(tracked.end));
      return;
    }
    timer = setTimeout(() => fail(new ManagedSshError('launch_timeout')), config.launchTimeoutMs);
  });
}

async function startTunnel(
  config: NormalizedSpec,
  spawnProcess: ManagedSshSpawn,
  port: number,
  launcher: TrackedProcess,
  onTracked: (tracked: TrackedProcess) => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let child: ManagedSshChildProcess;
    try {
      child = spawnProcess('ssh', tunnelArgs(config, port), spawnOptions());
    } catch {
      reject(new ManagedSshError('spawn_failed'));
      return;
    }
    const tracked = trackProcess(child);
    onTracked(tracked);
    endStdinStrict(child);

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribeEnd: (() => void) | null = null;
    let unsubscribeLauncher: (() => void) | null = null;
    const cleanup = (): void => {
      if (timer !== null) clearTimeout(timer);
      unsubscribeEnd?.();
      unsubscribeLauncher?.();
      config.signal?.removeEventListener('abort', onAbort);
    };
    const fail = (error: ManagedSshError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = (): void => {
      if (settled) return;
      if (tracked.ended) {
        fail(new ManagedSshError(tracked.end?.kind === 'error' ? 'spawn_failed' : 'tunnel_failed'));
        return;
      }
      if (launcher.ended) {
        fail(launchFailureForEnd(launcher.end));
        return;
      }
      settled = true;
      cleanup();
      resolve();
    };
    const onAbort = (): void => fail(new ManagedSshError('cancelled'));

    if (config.signal?.aborted) {
      fail(new ManagedSshError('cancelled'));
      return;
    }
    config.signal?.addEventListener('abort', onAbort, { once: true });

    // Tunnel stdout is unused; drain and discard it.
    child.stdout?.on('data', () => {
      /* discard */
    });

    const decoder = new StringDecoder('utf8');
    const expectedConnections = `debug1: Local connections to 127.0.0.1:${port} forwarded to remote address 127.0.0.1:${port}`;
    const expectedListening = `debug1: Local forwarding listening on 127.0.0.1 port ${port}.`;
    let readinessState = 0;
    let pending = '';
    child.stderr?.on('data', (chunk: unknown) => {
      if (settled) return;
      pending += decoder.write(chunkToBuffer(chunk));
      let newlineIndex = pending.indexOf('\n');
      while (newlineIndex !== -1) {
        let line = pending.slice(0, newlineIndex);
        pending = pending.slice(newlineIndex + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        const outcome = classifyTunnelLine(line, readinessState, expectedConnections, expectedListening);
        if (outcome === 'fail') {
          fail(new ManagedSshError('tunnel_failed'));
          return;
        }
        if (outcome !== 'ignore') {
          readinessState = outcome;
          if (readinessState === 4) {
            succeed();
            return;
          }
        }
        newlineIndex = pending.indexOf('\n');
      }
      if (pending.length > MAX_STDERR_LINE_CHARS) {
        fail(new ManagedSshError('tunnel_failed'));
      }
    });

    unsubscribeEnd = tracked.subscribe(end => {
      fail(new ManagedSshError(end.kind === 'error' ? 'spawn_failed' : 'tunnel_failed'));
    });
    unsubscribeLauncher = launcher.subscribe(end => {
      fail(launchFailureForEnd(end));
    });
    if (tracked.ended) {
      fail(new ManagedSshError(tracked.end?.kind === 'error' ? 'spawn_failed' : 'tunnel_failed'));
      return;
    }
    if (launcher.ended) {
      fail(launchFailureForEnd(launcher.end));
      return;
    }
    timer = setTimeout(() => fail(new ManagedSshError('tunnel_timeout')), config.tunnelTimeoutMs);
  });
}

interface ConnectionInit {
  launcher: TrackedProcess;
  tunnel: TrackedProcess;
  endpoint: RemoteProjectEndpoint;
  port: number;
  projectRoot: string;
  terminateTimeoutMs: number;
  signal?: AbortSignal;
}

class ManagedSshConnectionImpl implements ManagedSshConnection {
  readonly #launcher: TrackedProcess;
  readonly #tunnel: TrackedProcess;
  readonly #url: string;
  readonly #token: string;
  readonly #origin: string;
  readonly #port: number;
  readonly #projectRoot: string;
  readonly #terminateTimeoutMs: number;
  readonly #signal: AbortSignal | undefined;
  readonly #exited: Promise<ManagedSshExit>;
  readonly #resolveExited: (exit: ManagedSshExit) => void;
  readonly #exitListeners = new Set<(exit: ManagedSshExit) => void>();
  #abortListener: (() => void) | null = null;
  #unsubscribeLauncher: (() => void) | null = null;
  #unsubscribeTunnel: (() => void) | null = null;
  #shutdownPromise: Promise<void> | null = null;
  #exit: ManagedSshExit | null = null;
  #closed = false;

  constructor(init: ConnectionInit) {
    this.#launcher = init.launcher;
    this.#tunnel = init.tunnel;
    this.#url = init.endpoint.url;
    this.#token = init.endpoint.token;
    this.#origin = `http://127.0.0.1:${init.port}`;
    this.#port = init.port;
    this.#projectRoot = init.projectRoot;
    this.#terminateTimeoutMs = init.terminateTimeoutMs;
    this.#signal = init.signal;
    let resolveExited: (exit: ManagedSshExit) => void = () => {};
    this.#exited = new Promise(resolve => {
      resolveExited = resolve;
    });
    this.#resolveExited = resolveExited;
    this.#unsubscribeLauncher = init.launcher.subscribe(end => {
      this.#handleProcessEnd('launcher', end);
    });
    this.#unsubscribeTunnel = init.tunnel.subscribe(end => {
      this.#handleProcessEnd('tunnel', end);
    });
    if (init.signal) {
      if (init.signal.aborted) {
        void this.close();
      } else {
        this.#abortListener = () => {
          void this.close();
        };
        init.signal.addEventListener('abort', this.#abortListener, { once: true });
      }
    }
    if (init.launcher.ended) {
      this.#handleProcessEnd('launcher', init.launcher.end ?? { kind: 'exit', code: null, signal: null });
    } else if (init.tunnel.ended) {
      this.#handleProcessEnd('tunnel', init.tunnel.end ?? { kind: 'exit', code: null, signal: null });
    }
  }

  get origin(): string {
    return this.#origin;
  }

  get port(): number {
    return this.#port;
  }

  get projectRoot(): string {
    return this.#projectRoot;
  }

  get endpoint(): RemoteProjectEndpoint {
    return { url: this.#url, token: this.#token };
  }

  get closed(): boolean {
    return this.#closed;
  }

  get exited(): Promise<ManagedSshExit> {
    return this.#exited;
  }

  onExit(listener: (exit: ManagedSshExit) => void): () => void {
    if (this.#exit) {
      const exit = this.#exit;
      queueMicrotask(() => {
        try {
          listener(exit);
        } catch {
          /* listener failures must not affect lifecycle */
        }
      });
      return () => {};
    }
    this.#exitListeners.add(listener);
    return () => {
      this.#exitListeners.delete(listener);
    };
  }

  createClient(options?: ManagedSshClientOptions): RemoteProjectClient {
    if (this.#closed) throw new ManagedSshError('closed');
    const clientOptions: RemoteProjectClientOptions = {
      endpoint: this.endpoint,
      expectedProjectRoot: this.#projectRoot
    };
    if (options?.requestTimeoutMs !== undefined) clientOptions.requestTimeoutMs = options.requestTimeoutMs;
    if (options?.maxResponseBytes !== undefined) clientOptions.maxResponseBytes = options.maxResponseBytes;
    return new RemoteProjectClient(clientOptions);
  }

  close(): Promise<void> {
    if (this.#shutdownPromise) return this.#shutdownPromise;
    return this.#shutdown({ reason: 'closed', expected: true, code: null, signal: null });
  }

  dispose(): void {
    void this.close();
  }

  #handleProcessEnd(source: 'launcher' | 'tunnel', end: ProcessEnd): void {
    if (this.#closed) return;
    void this.#shutdown({
      reason: source === 'tunnel' ? 'tunnel_exit' : 'launcher_exit',
      expected: false,
      code: end.kind === 'exit' ? end.code : null,
      signal: end.kind === 'exit' ? end.signal : null
    });
  }

  #shutdown(exit: ManagedSshExit): Promise<void> {
    if (this.#shutdownPromise) return this.#shutdownPromise;
    this.#closed = true;
    if (!this.#exit) this.#exit = exit;
    this.#removeListeners();
    this.#shutdownPromise = (async () => {
      await Promise.all([
        terminateProcess(this.#launcher, this.#terminateTimeoutMs),
        terminateProcess(this.#tunnel, this.#terminateTimeoutMs)
      ]);
      const finalExit = this.#exit ?? exit;
      const listeners = Array.from(this.#exitListeners);
      this.#exitListeners.clear();
      for (const listener of listeners) {
        try {
          listener(finalExit);
        } catch {
          /* listener failures must not block exit notification */
        }
      }
      this.#resolveExited(finalExit);
    })();
    return this.#shutdownPromise;
  }

  #removeListeners(): void {
    this.#unsubscribeLauncher?.();
    this.#unsubscribeLauncher = null;
    this.#unsubscribeTunnel?.();
    this.#unsubscribeTunnel = null;
    if (this.#signal && this.#abortListener) {
      this.#signal.removeEventListener('abort', this.#abortListener);
    }
    this.#abortListener = null;
  }
}

/**
 * Starts a scoped remote TeXPane service through OpenSSH and forwards its random loopback port
 * using a same-port local tunnel. The returned connection is usable with RemoteProjectClient.
 * All failures are reported with fixed ManagedSshError messages and cleaned-up subprocesses.
 */
export async function startManagedSsh(
  spec: ManagedSshLaunchSpec,
  options: ManagedSshStartOptions = {}
): Promise<ManagedSshConnection> {
  const config = normalizeSpec(spec);
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new ManagedSshError('invalid_options');
  }
  const spawnProcess = options.spawn ?? defaultSpawn;
  if (typeof spawnProcess !== 'function') {
    throw new ManagedSshError('invalid_options');
  }
  if (config.signal?.aborted) {
    throw new ManagedSshError('cancelled');
  }

  const preflights: TrackedProcess[] = [];
  let launcher: TrackedProcess | null = null;
  let tunnel: TrackedProcess | null = null;
  try {
    await verifySshConfig(config, spawnProcess, tracked => {
      preflights.push(tracked);
    });
    if (config.signal?.aborted) throw new ManagedSshError('cancelled');
    const launchResult = await startLauncher(config, spawnProcess, tracked => {
      launcher = tracked;
    });
    if (config.signal?.aborted) throw new ManagedSshError('cancelled');
    if (!launcher || (launcher as TrackedProcess).ended) {
      throw launcher
        ? launchFailureForEnd((launcher as TrackedProcess).end)
        : new ManagedSshError('launch_failed');
    }
    const activeLauncher = launcher as TrackedProcess;
    await startTunnel(config, spawnProcess, launchResult.port, activeLauncher, tracked => {
      tunnel = tracked;
    });
    if (config.signal?.aborted) throw new ManagedSshError('cancelled');
    if (!tunnel || (tunnel as TrackedProcess).ended) {
      throw new ManagedSshError('tunnel_failed');
    }
    return new ManagedSshConnectionImpl({
      launcher: activeLauncher,
      tunnel: tunnel as TrackedProcess,
      endpoint: launchResult.endpoint,
      port: launchResult.port,
      projectRoot: config.expectedProjectRoot,
      terminateTimeoutMs: config.terminateTimeoutMs,
      signal: config.signal
    });
  } catch (error) {
    await Promise.all([
      ...preflights.map(process => terminateProcess(process, config.terminateTimeoutMs)),
      terminateProcess(tunnel, config.terminateTimeoutMs),
      terminateProcess(launcher, config.terminateTimeoutMs)
    ]);
    if (error instanceof ManagedSshError) throw error;
    throw new ManagedSshError('spawn_failed');
  }
}
