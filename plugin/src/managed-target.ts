import { execFile } from 'node:child_process';

const DEFAULT_CLI_TIMEOUT_MS = 5_000;
const MAX_CLI_TIMEOUT_MS = 15_000;
const DEFAULT_CLI_MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_CLI_MAX_OUTPUT_BYTES = 1024 * 1024;
const DEFAULT_WORKTREE_LIMIT = 200;
const MAX_WORKTREE_LIMIT = 500;

const MAX_WORKSPACE_ID_LENGTH = 4096;
const MAX_HOST_ID_LENGTH = 4096;
const MAX_WORKTREE_ID_LENGTH = 8192;
const MAX_PATH_LENGTH = 8192;
const MAX_NAME_LENGTH = 1024;
const MAX_TARGET_ID_LENGTH = 512;
const MAX_ALIAS_LENGTH = 64;
const ROUTING_ENV_KEYS = ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE'] as const;
const SSH_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type ManagedTargetReason =
  | 'invalid_request'
  | 'invalid_binding'
  | 'not_approved'
  | 'invalid_alias'
  | 'workspace_local'
  | 'unsupported_host'
  | 'runtime_missing'
  | 'runtime_duplicate'
  | 'runtime_stale'
  | 'deployment_missing'
  | 'deployment_ambiguous'
  | 'ssh_target_missing'
  | 'ssh_target_duplicate'
  | 'worktree_missing'
  | 'worktree_duplicate'
  | 'worktree_mismatch'
  | 'worktree_truncated'
  | 'host_not_covered'
  | 'list_truncated'
  | 'cli_unavailable'
  | 'cli_failed'
  | 'cli_timeout'
  | 'cli_aborted'
  | 'cli_output_too_large'
  | 'invalid_cli_output'
  | 'binding_changed';

const SAFE_MESSAGES: Record<ManagedTargetReason, string> = {
  invalid_request: 'The workspace selection is invalid.',
  invalid_binding: 'The managed target binding is invalid.',
  not_approved: 'The SSH target was not explicitly approved.',
  invalid_alias: 'The SSH target is not a safe OpenSSH host destination.',
  workspace_local: 'This workspace is local and does not use a managed SSH target.',
  unsupported_host: 'This workspace host is not supported for managed SSH discovery.',
  runtime_missing: 'The selected runtime was not found in Orca.',
  runtime_duplicate: 'Orca returned multiple records for the selected runtime.',
  runtime_stale: 'The selected runtime no longer matches Orca’s current host records.',
  deployment_missing: 'The SSH target is not associated with an Orca managed deployment.',
  deployment_ambiguous: 'More than one runtime is associated with this SSH target.',
  ssh_target_missing: 'The managed SSH target was not found in Orca’s host list.',
  ssh_target_duplicate: 'Orca returned multiple records for the managed SSH target.',
  worktree_missing: 'The project path was not found in the host worktree list.',
  worktree_duplicate: 'Orca returned multiple worktrees for this workspace.',
  worktree_mismatch: 'The workspace no longer matches Orca’s worktree record.',
  worktree_truncated: 'The host worktree list is truncated or incomplete.',
  host_not_covered: 'The host worktree list does not cover the workspace host.',
  list_truncated: 'Orca returned a truncated list.',
  cli_unavailable: 'The Orca CLI is not available.',
  cli_failed: 'The Orca CLI request failed.',
  cli_timeout: 'The Orca CLI request timed out.',
  cli_aborted: 'The Orca CLI request was cancelled.',
  cli_output_too_large: 'The Orca CLI response was too large.',
  invalid_cli_output: 'The Orca CLI returned an unexpected response.',
  binding_changed: 'The managed target changed since it was discovered.'
};

const KNOWN_REASONS = new Set<string>(Object.keys(SAFE_MESSAGES));

/** Fixed, path-free message for a sanitized managed-target reason code. */
export function managedTargetMessage(reason: ManagedTargetReason): string {
  return SAFE_MESSAGES[reason] ?? SAFE_MESSAGES.invalid_request;
}

export class ManagedTargetError extends Error {
  readonly code: ManagedTargetReason;

  constructor(code: ManagedTargetReason) {
    super(managedTargetMessage(code));
    this.name = 'ManagedTargetError';
    this.code = code;
  }
}

function fail(code: ManagedTargetReason): never {
  throw new ManagedTargetError(code);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isSafeCliToken(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TARGET_ID_LENGTH) return false;
  if (value.startsWith('-')) return false;
  if (hasControlCharacters(value)) return false;
  return !/\s/.test(value);
}

function isHostIdString(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TARGET_ID_LENGTH) return false;
  if (hasControlCharacters(value)) return false;
  return !/\s/.test(value);
}

function isDisplayString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_NAME_LENGTH && !hasControlCharacters(value);
}

function isValidRemotePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) return false;
  if (value.trim().length === 0) return false;
  return !hasControlCharacters(value);
}

function isValidWorkspaceId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_WORKSPACE_ID_LENGTH &&
    value.trim().length > 0
  );
}

function isValidWorktreeId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_WORKTREE_ID_LENGTH &&
    value.trim().length > 0 &&
    !hasControlCharacters(value)
  );
}

/** Safe OpenSSH destination shape; the target name must also be verified as an explicit mapping. */
export function isSafeSshDestination(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ALIAS_LENGTH) return false;
  return SSH_ALIAS_PATTERN.test(value);
}

function resolveTimeout(value: unknown): number {
  if (value === undefined) return DEFAULT_CLI_TIMEOUT_MS;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) fail('invalid_request');
  return Math.max(1, Math.min(Math.floor(value), MAX_CLI_TIMEOUT_MS));
}

function resolveMaxOutputBytes(value: unknown): number {
  if (value === undefined) return DEFAULT_CLI_MAX_OUTPUT_BYTES;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) fail('invalid_request');
  return Math.max(1, Math.min(Math.floor(value), MAX_CLI_MAX_OUTPUT_BYTES));
}

/** Explicit Orca CLI scope. Paired scope is only accepted for worktree queries. */
type OrcaCliScope = { readonly kind: 'local' } | { readonly kind: 'paired'; readonly environmentId: string };

export type OrcaCliRequest =
  | { readonly command: 'host list'; readonly scope: { readonly kind: 'local' } }
  | { readonly command: 'environment list'; readonly scope: { readonly kind: 'local' } }
  | { readonly command: 'worktree list'; readonly scope: OrcaCliScope; readonly limit: number };

export interface OrcaCliRunOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
}

interface OrcaCliResult {
  readonly stdout: string;
}

/** Injectable runner used by discovery and revalidation. */
export interface OrcaCliRunner {
  run(request: OrcaCliRequest, options?: OrcaCliRunOptions): Promise<OrcaCliResult>;
}

export interface OrcaExecFileOptions {
  readonly encoding: 'utf8';
  readonly shell: false;
  readonly timeout: number;
  readonly killSignal: 'SIGKILL';
  readonly maxBuffer: number;
  readonly env: NodeJS.ProcessEnv;
  readonly windowsHide: boolean;
  readonly signal?: AbortSignal;
}

export type OrcaExecFile = (
  file: string,
  args: readonly string[],
  options: OrcaExecFileOptions,
  callback: (error: unknown, stdout: string, stderr: string) => void
) => unknown;

export interface ExecFileRunnerOptions {
  /** Explicit CLI path or name. Defaults to `orca-ide` on Linux and `orca` elsewhere. */
  readonly executable?: string;
  /** Base environment; Orca routing variables are always removed. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  /** Test seam; defaults to `node:child_process.execFile`. */
  readonly execFile?: OrcaExecFile;
}

function buildInvocation(request: unknown): string[] {
  if (!isPlainObject(request)) fail('invalid_request');
  const command = request.command;
  const scope = request.scope;
  if (!isPlainObject(scope)) fail('invalid_request');

  if (command === 'host list' || command === 'environment list') {
    if (scope.kind !== 'local') fail('invalid_request');
    return [command === 'host list' ? 'host' : 'environment', 'list', '--json'];
  }
  if (command === 'worktree list') {
    let selector: string;
    if (scope.kind === 'local') {
      selector = 'local';
    } else if (scope.kind === 'paired') {
      if (!isSafeCliToken(scope.environmentId)) fail('invalid_request');
      selector = scope.environmentId;
    } else {
      fail('invalid_request');
    }
    const limit = request.limit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_WORKTREE_LIMIT) {
      fail('invalid_request');
    }
    return ['worktree', 'list', '--environment', selector, '--limit', String(limit), '--json'];
  }
  fail('invalid_request');
}

function sanitizeEnv(base: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if ((ROUTING_ENV_KEYS as readonly string[]).includes(key)) continue;
    env[key] = value;
  }
  return env;
}

function mapExecFailure(error: unknown): ManagedTargetError {
  if (error instanceof ManagedTargetError) return error;
  if (isPlainObject(error)) {
    const failure = error as { name?: unknown; code?: unknown; killed?: unknown };
    if (failure.name === 'AbortError' || failure.code === 'ABORT_ERR') {
      return new ManagedTargetError('cli_aborted');
    }
    if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return new ManagedTargetError('cli_output_too_large');
    }
    if (failure.killed === true) {
      return new ManagedTargetError('cli_timeout');
    }
    if (failure.code === 'ENOENT' || failure.code === 'EACCES' || failure.code === 'ENOTDIR') {
      return new ManagedTargetError('cli_unavailable');
    }
  }
  return new ManagedTargetError('cli_failed');
}

/**
 * Creates an execFile-backed Orca CLI runner. Commands are allowlisted, argument arrays are
 * passed without a shell, outputs and timeouts are bounded, and Orca routing variables are
 * removed from the child environment so a local call cannot be redirected to a paired server.
 */
export function createOrcaCliRunner(options: ExecFileRunnerOptions = {}): OrcaCliRunner {
  const executable =
    options.executable === undefined ? (process.platform === 'linux' ? 'orca-ide' : 'orca') : options.executable;
  if (typeof executable !== 'string' || executable.length === 0 || hasControlCharacters(executable)) {
    fail('invalid_request');
  }
  const execFileImpl = options.execFile ?? (execFile as unknown as OrcaExecFile);
  const baseEnv = options.env ?? process.env;

  return {
    async run(request, runOptions = {}) {
      const args = buildInvocation(request);
      const timeout = resolveTimeout(runOptions?.timeoutMs ?? options.timeoutMs);
      const maxOutputBytes = resolveMaxOutputBytes(runOptions?.maxOutputBytes ?? options.maxOutputBytes);
      const signal = runOptions?.signal;
      if (signal?.aborted) fail('cli_aborted');
      const env = sanitizeEnv(baseEnv);

      const stdout = await new Promise<string>((resolve, reject) => {
        let settled = false;
        const resolveOnce = (value: string): void => {
          if (!settled) {
            settled = true;
            resolve(value);
          }
        };
        const rejectOnce = (error: unknown): void => {
          if (!settled) {
            settled = true;
            reject(mapExecFailure(error));
          }
        };
        try {
          execFileImpl(
            executable,
            args,
            {
              encoding: 'utf8',
              shell: false,
              timeout,
              killSignal: 'SIGKILL',
              maxBuffer: maxOutputBytes,
              env,
              windowsHide: true,
              ...(signal ? { signal } : {})
            },
            (error, out) => {
              if (error) {
                rejectOnce(error);
                return;
              }
              resolveOnce(typeof out === 'string' ? out : String(out ?? ''));
            }
          );
        } catch (error) {
          rejectOnce(error);
        }
      });
      if (Buffer.byteLength(stdout, 'utf8') > maxOutputBytes) fail('cli_output_too_large');
      return { stdout };
    }
  };
}

interface ParsedSelection {
  readonly kind: 'listed' | 'desktop-unlisted';
  readonly workspaceId: string;
  readonly hostId: string | null;
  readonly path: string | null;
  readonly hostKind: 'unknown' | 'ssh' | 'runtime';
  readonly targetId: string | null;
  readonly environmentId: string | null;
}

export type ManagedTargetSelection =
  | {
      readonly kind: 'listed';
      readonly workspaceId: string;
      /** Exact `hostId` from the Orca workspace list row: `ssh:<id>`, `runtime:<id>`, `local`, or null. */
      readonly hostId: string | null;
      /** Exact path from the Orca workspace list row. */
      readonly path: string;
    }
  | {
      readonly kind: 'desktop-unlisted';
      /** Exact opaque workspace identifier from the focused Orca context. */
      readonly workspaceId: string;
      /**
       * Explicit environment id chosen from `listManagedRuntimes`. When present, discovery verifies
       * that exact runtime association and reads the worktree row only from that paired runtime.
       * When omitted, discovery retains the local exact-SSH-row path and never contacts a paired host.
       */
      readonly environmentId?: string;
    };

export interface ManagedTargetRuntimeChoice {
  readonly environmentId: string;
  readonly name: string;
}

export type ManagedTargetRuntimeChoices =
  | { readonly status: 'choices'; readonly choices: ManagedTargetRuntimeChoice[] }
  | { readonly status: 'none'; readonly reason: ManagedTargetReason };

export interface ManagedTargetBinding {
  readonly workspaceId: string;
  readonly discovery: 'listed' | 'desktop-unlisted';
  /** Exact Orca workspace host id: `ssh:<sshTargetId>` or `runtime:<runtimeId>`. */
  readonly workspaceHostId: string;
  /** Exact environment row id selected as the runtime. */
  readonly runtimeId: string;
  /** Actual runtime identity (`runtimeId` field of the verified environment row). */
  readonly runtimeInstanceId: string;
  /** Exact `orcadDeployment.sshTargetGeneration` of the verified environment row. */
  readonly deploymentGeneration: number;
  readonly runtimeName: string;
  /** Whether the verified worktree list came from the local or the selected paired runtime. */
  readonly runtimeQuery: 'local' | 'paired';
  /** Exact SSH target row id from `orca host list` (without the `ssh:` prefix). */
  readonly sshTargetId: string;
  /**
   * Exact unambiguous safe name of the Orca SSH target row. It is the only OpenSSH destination;
   * it is never inferred from an environment or workspace name and never user-editable.
   */
  readonly sshTargetName: string;
  /** Exact project path from the verified worktree row. */
  readonly projectPath: string;
  /** Always true: an SSH connection requires explicit approval of this exact binding. */
  readonly requiresConfirmation: true;
}

export interface ApprovedManagedTarget extends ManagedTargetBinding {
  readonly approved: true;
}

export interface ManagedTargetDeps {
  readonly cli: OrcaCliRunner;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
}

export type ManagedTargetDiscovery =
  | { readonly status: 'candidate'; readonly binding: ManagedTargetBinding }
  | { readonly status: 'none'; readonly reason: ManagedTargetReason };

export interface ManagedTargetRevalidateInput {
  readonly binding: ManagedTargetBinding;
  /** Fresh workspace selection from Orca, when the caller has one. */
  readonly selection?: ManagedTargetSelection;
}

export type ManagedTargetRevalidation =
  | { readonly status: 'current'; readonly binding: ManagedTargetBinding }
  | { readonly status: 'stale'; readonly reason: ManagedTargetReason };

export type ManagedTargetApproval =
  | { readonly status: 'approved'; readonly target: ApprovedManagedTarget }
  | { readonly status: 'rejected'; readonly reason: ManagedTargetReason };

interface ParsedHostRecord {
  readonly id: string;
  readonly name: string;
  readonly connected?: boolean;
}

interface ParsedHostList {
  readonly ssh: ParsedHostRecord[];
  readonly environments: ParsedHostRecord[];
}

interface ParsedEnvironment {
  readonly id: string;
  readonly name: string;
  readonly runtimeId: string;
  readonly sshTargetId: string | null;
  readonly deploymentGeneration: number | null;
}

interface ParsedWorktreeRow {
  readonly id: string;
  readonly hostId: string;
  readonly path: string;
}

interface ParsedWorktreeList {
  readonly worktrees: ParsedWorktreeRow[];
  readonly hostIds: string[];
  readonly omittedHostIds: string[];
  readonly totalCount: number;
  readonly truncated: boolean;
  readonly runtimeId: string;
}

interface CliContext {
  readonly cli: OrcaCliRunner;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly outputLimit: number;
}

function parseSelection(input: unknown): ParsedSelection {
  if (!isPlainObject(input)) fail('invalid_request');
  const kind = input.kind;
  const workspaceId = input.workspaceId;
  if (!isValidWorkspaceId(workspaceId)) fail('invalid_request');
  if (kind === 'desktop-unlisted') {
    const environmentId = input.environmentId;
    if (environmentId !== undefined && !isSafeCliToken(environmentId)) fail('invalid_request');
    return {
      kind,
      workspaceId,
      hostId: null,
      path: null,
      hostKind: environmentId === undefined ? 'unknown' : 'runtime',
      targetId: environmentId ?? null,
      environmentId: environmentId ?? null
    };
  }
  if (kind !== 'listed') fail('invalid_request');
  const hostId = input.hostId;
  if (
    hostId !== null &&
    (typeof hostId !== 'string' ||
      hostId.length === 0 ||
      hostId.length > MAX_HOST_ID_LENGTH ||
      hasControlCharacters(hostId))
  ) {
    fail('invalid_request');
  }
  if (hostId === null || hostId === 'local') fail('workspace_local');
  const path = input.path;
  if (!isValidRemotePath(path)) fail('invalid_request');
  if (hostId.startsWith('ssh:')) {
    const targetId = hostId.slice(4);
    if (!isSafeCliToken(targetId)) fail('unsupported_host');
    return { kind, workspaceId, hostId, path, hostKind: 'ssh', targetId, environmentId: null };
  }
  if (hostId.startsWith('runtime:')) {
    const targetId = hostId.slice(8);
    if (!isSafeCliToken(targetId)) fail('unsupported_host');
    return { kind, workspaceId, hostId, path, hostKind: 'runtime', targetId, environmentId: null };
  }
  fail('unsupported_host');
}

function normalizeDeps(deps: unknown): CliContext {
  if (!isPlainObject(deps)) fail('invalid_request');
  const cli = deps.cli;
  if (!isPlainObject(cli) || typeof cli.run !== 'function') fail('invalid_request');
  const signal = deps.signal;
  if (signal !== undefined && (typeof signal !== 'object' || signal === null)) fail('invalid_request');
  const timeoutMs = deps.timeoutMs === undefined ? undefined : resolveTimeout(deps.timeoutMs);
  const maxOutputBytes =
    deps.maxOutputBytes === undefined ? undefined : resolveMaxOutputBytes(deps.maxOutputBytes);
  return {
    cli: cli as unknown as OrcaCliRunner,
    ...(signal !== undefined ? { signal: signal as AbortSignal } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {}),
    outputLimit: maxOutputBytes ?? DEFAULT_CLI_MAX_OUTPUT_BYTES
  };
}

function parseEnvelope(stdout: unknown, maxBytes: number): { result: Record<string, unknown>; runtimeId: string } {
  if (typeof stdout !== 'string') fail('invalid_cli_output');
  if (Buffer.byteLength(stdout, 'utf8') > maxBytes) fail('cli_output_too_large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    fail('invalid_cli_output');
  }
  if (!isPlainObject(parsed)) fail('invalid_cli_output');
  if (parsed.ok === false) fail('cli_failed');
  if (parsed.ok !== true || !isPlainObject(parsed.result) || !isPlainObject(parsed._meta)) {
    fail('invalid_cli_output');
  }
  const runtimeId = parsed._meta.runtimeId;
  if (!isSafeCliToken(runtimeId)) fail('invalid_cli_output');
  return { result: parsed.result, runtimeId };
}

async function callCli(
  context: CliContext,
  request: OrcaCliRequest
): Promise<{ result: Record<string, unknown>; runtimeId: string }> {
  if (context.signal?.aborted) fail('cli_aborted');
  const runOptions: OrcaCliRunOptions = {
    ...(context.signal ? { signal: context.signal } : {}),
    ...(context.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {}),
    ...(context.maxOutputBytes !== undefined ? { maxOutputBytes: context.maxOutputBytes } : {})
  };
  let output: unknown;
  try {
    const response = await context.cli.run(request, runOptions);
    if (context.signal?.aborted) fail('cli_aborted');
    if (!isPlainObject(response) || typeof response.stdout !== 'string') fail('invalid_cli_output');
    output = response.stdout;
  } catch (error) {
    if (context.signal?.aborted) fail('cli_aborted');
    if (error instanceof ManagedTargetError) throw error;
    if (isPlainObject(error)) {
      const failure = error as { name?: unknown; code?: unknown; killed?: unknown };
      if (failure.name === 'AbortError' || failure.code === 'ABORT_ERR') fail('cli_aborted');
      if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') fail('cli_output_too_large');
      if (failure.killed === true) fail('cli_timeout');
    }
    fail('cli_failed');
  }
  return parseEnvelope(output, context.outputLimit);
}

function parseHostList(result: Record<string, unknown>): ParsedHostList {
  if (result.truncated !== undefined) {
    if (result.truncated === true) fail('list_truncated');
    if (result.truncated !== false) fail('invalid_cli_output');
  }
  const hosts = result.hosts;
  if (!Array.isArray(hosts)) fail('invalid_cli_output');
  let localRows = 0;
  const ssh: ParsedHostRecord[] = [];
  const environments: ParsedHostRecord[] = [];
  for (const row of hosts) {
    if (!isPlainObject(row) || typeof row.kind !== 'string') fail('invalid_cli_output');
    if (row.kind === 'local') {
      if (row.id !== 'local') fail('invalid_cli_output');
      if (!isDisplayString(row.name)) fail('invalid_cli_output');
      localRows += 1;
      continue;
    }
    if (row.kind === 'ssh') {
      if (!isSafeCliToken(row.id)) fail('invalid_cli_output');
      if (!isDisplayString(row.name)) fail('invalid_cli_output');
      if (row.connected !== undefined && typeof row.connected !== 'boolean') fail('invalid_cli_output');
      ssh.push({
        id: row.id,
        name: row.name,
        ...(row.connected !== undefined ? { connected: row.connected } : {})
      });
      continue;
    }
    if (row.kind === 'environment') {
      if (!isSafeCliToken(row.id)) fail('invalid_cli_output');
      if (!isDisplayString(row.name)) fail('invalid_cli_output');
      environments.push({ id: row.id, name: row.name });
      continue;
    }
    // Other host kinds are not managed SSH candidates and their fields are discarded.
  }
  if (localRows !== 1) fail('invalid_cli_output');
  return { ssh, environments };
}

function parseDeployment(row: Record<string, unknown>): {
  sshTargetId: string | null;
  deploymentGeneration: number | null;
} {
  const deployment = row.orcadDeployment;
  if (deployment === undefined || deployment === null) {
    return { sshTargetId: null, deploymentGeneration: null };
  }
  if (!isPlainObject(deployment)) fail('invalid_cli_output');
  if (deployment.kind !== undefined) {
    if (typeof deployment.kind !== 'string') fail('invalid_cli_output');
    if (deployment.kind !== 'ssh' && deployment.kind !== 'orcad') {
      // Non-SSH deployment metadata is filtered out and never treated as an SSH target.
      return { sshTargetId: null, deploymentGeneration: null };
    }
  }
  let sshTargetId: string | null = null;
  if (deployment.sshTargetId !== undefined && deployment.sshTargetId !== null) {
    if (!isSafeCliToken(deployment.sshTargetId)) fail('invalid_cli_output');
    sshTargetId = deployment.sshTargetId;
  }
  let deploymentGeneration: number | null = null;
  if (deployment.sshTargetGeneration !== undefined && deployment.sshTargetGeneration !== null) {
    const generation = deployment.sshTargetGeneration;
    if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) {
      fail('invalid_cli_output');
    }
    deploymentGeneration = generation;
  }
  return { sshTargetId, deploymentGeneration };
}

function parseEnvironmentList(result: Record<string, unknown>): ParsedEnvironment[] {
  if (result.truncated !== undefined) {
    if (result.truncated === true) fail('list_truncated');
    if (result.truncated !== false) fail('invalid_cli_output');
  }
  const rows = result.environments;
  if (!Array.isArray(rows)) fail('invalid_cli_output');
  const environments: ParsedEnvironment[] = [];
  for (const row of rows) {
    if (!isPlainObject(row)) fail('invalid_cli_output');
    if (!isSafeCliToken(row.id)) fail('invalid_cli_output');
    if (!isDisplayString(row.name)) fail('invalid_cli_output');
    if (!isSafeCliToken(row.runtimeId)) fail('invalid_cli_output');
    const deployment = parseDeployment(row);
    environments.push({
      id: row.id,
      name: row.name,
      runtimeId: row.runtimeId,
      sshTargetId: deployment.sshTargetId,
      deploymentGeneration: deployment.deploymentGeneration
    });
  }
  return environments;
}

function parseHostIdArray(value: unknown): string[] {
  if (!Array.isArray(value)) fail('invalid_cli_output');
  const result: string[] = [];
  for (const entry of value) {
    if (!isHostIdString(entry)) fail('invalid_cli_output');
    result.push(entry);
  }
  return result;
}

function parseWorktreeList(result: Record<string, unknown>, runtimeId: string): ParsedWorktreeList {
  const rows = result.worktrees;
  if (!Array.isArray(rows)) fail('invalid_cli_output');
  const hostScope = result.hostScope;
  if (!isPlainObject(hostScope)) fail('invalid_cli_output');
  const hostIds = parseHostIdArray(hostScope.hostIds);
  const omittedHostIds = parseHostIdArray(hostScope.omittedHostIds);
  const totalCount = result.totalCount;
  if (typeof totalCount !== 'number' || !Number.isSafeInteger(totalCount) || totalCount < 0) {
    fail('invalid_cli_output');
  }
  if (typeof result.truncated !== 'boolean') fail('invalid_cli_output');
  const worktrees: ParsedWorktreeRow[] = [];
  for (const row of rows) {
    if (!isPlainObject(row)) fail('invalid_cli_output');
    if (!isValidWorktreeId(row.id)) fail('invalid_cli_output');
    if (!isHostIdString(row.hostId)) fail('invalid_cli_output');
    if (!isValidRemotePath(row.path)) fail('invalid_cli_output');
    worktrees.push({ id: row.id, hostId: row.hostId, path: row.path });
  }
  return {
    worktrees,
    hostIds,
    omittedHostIds,
    totalCount,
    truncated: result.truncated,
    runtimeId
  };
}

async function loadOrcaState(
  context: CliContext
): Promise<{ hostList: ParsedHostList; envList: ParsedEnvironment[] }> {
  const [environments, hosts] = await Promise.all([
    callCli(context, { command: 'environment list', scope: { kind: 'local' } }),
    callCli(context, { command: 'host list', scope: { kind: 'local' } })
  ]);
  return { envList: parseEnvironmentList(environments.result), hostList: parseHostList(hosts.result) };
}

async function fetchLocalWorktrees(context: CliContext): Promise<ParsedWorktreeList> {
  const response = await callCli(context, {
    command: 'worktree list',
    scope: { kind: 'local' },
    limit: DEFAULT_WORKTREE_LIMIT
  });
  const list = parseWorktreeList(response.result, response.runtimeId);
  assertWorktreeIntegrity(list);
  return list;
}

function assertWorktreeIntegrity(list: ParsedWorktreeList): void {
  if (list.truncated) fail('worktree_truncated');
  if (list.totalCount !== list.worktrees.length) fail('worktree_truncated');
  if (!isSafeCliToken(list.runtimeId)) fail('invalid_cli_output');
}

function findExactWorktreeRow(list: ParsedWorktreeList, workspaceId: string): ParsedWorktreeRow {
  const matches = list.worktrees.filter(row => row.id === workspaceId);
  if (matches.length > 1) fail('worktree_duplicate');
  if (matches.length === 0) fail('worktree_missing');
  return matches[0];
}

function assertHostCovered(list: ParsedWorktreeList, hostId: string): void {
  if (list.omittedHostIds.includes(hostId)) fail('host_not_covered');
  if (!list.hostIds.includes(hostId)) fail('host_not_covered');
}

function findRuntimeForSshTarget(targetId: string, envList: ParsedEnvironment[]): ParsedEnvironment {
  const matches = envList.filter(row => row.sshTargetId === targetId);
  if (matches.length === 0) {
    if (envList.length === 0) fail('runtime_missing');
    fail('deployment_missing');
  }
  if (matches.length > 1) fail('deployment_ambiguous');
  return matches[0];
}

function assertSafeSshTarget(target: ParsedHostRecord, hostList: ParsedHostList): void {
  if (!isSafeSshDestination(target.name)) fail('invalid_alias');
  const lowerName = target.name.toLowerCase();
  const sameName = hostList.ssh.filter(row => row.name.toLowerCase() === lowerName);
  if (sameName.length !== 1 || sameName[0].id !== target.id) fail('invalid_alias');
}

function verifyRuntimeAndTarget(
  env: ParsedEnvironment,
  envList: ParsedEnvironment[],
  hostList: ParsedHostList
): ParsedHostRecord {
  const envMatches = envList.filter(row => row.id === env.id);
  if (envMatches.length === 0) fail('runtime_missing');
  if (envMatches.length > 1) fail('runtime_duplicate');

  const hostEnvRows = hostList.environments.filter(row => row.id === env.id);
  if (hostEnvRows.length === 0) fail('runtime_stale');
  if (hostEnvRows.length > 1) fail('runtime_duplicate');

  if (env.sshTargetId === null || env.deploymentGeneration === null) fail('deployment_missing');
  const targetRows = hostList.ssh.filter(row => row.id === env.sshTargetId);
  if (targetRows.length === 0) fail('ssh_target_missing');
  if (targetRows.length > 1) fail('ssh_target_duplicate');
  const targetOwners = envList.filter(row => row.sshTargetId === env.sshTargetId);
  if (targetOwners.length > 1) fail('deployment_ambiguous');
  assertSafeSshTarget(targetRows[0], hostList);
  return targetRows[0];
}

/** One safe display label that names both the runtime and the verified SSH target when distinct. */
export function managedEnvironmentLabel(
  binding: Pick<ManagedTargetBinding, 'runtimeName' | 'sshTargetName'>
): string {
  if (binding.runtimeName.length === 0 || binding.runtimeName === binding.sshTargetName) {
    return binding.sshTargetName;
  }
  return `${binding.runtimeName} · ${binding.sshTargetName}`;
}

function buildCandidate(
  selection: ParsedSelection,
  env: ParsedEnvironment,
  target: ParsedHostRecord,
  row: ParsedWorktreeRow,
  discovery: 'listed' | 'desktop-unlisted',
  runtimeQuery: 'local' | 'paired',
  workspaceHostId: string
): ManagedTargetDiscovery {
  if (env.deploymentGeneration === null) fail('deployment_missing');
  const binding: ManagedTargetBinding = {
    workspaceId: selection.workspaceId,
    discovery,
    workspaceHostId,
    runtimeId: env.id,
    runtimeInstanceId: env.runtimeId,
    deploymentGeneration: env.deploymentGeneration,
    runtimeName: env.name,
    runtimeQuery,
    sshTargetId: target.id,
    sshTargetName: target.name,
    projectPath: row.path,
    requiresConfirmation: true
  };
  return { status: 'candidate', binding };
}

async function discoverListedRuntime(
  context: CliContext,
  selection: ParsedSelection
): Promise<ManagedTargetDiscovery> {
  const { hostList, envList } = await loadOrcaState(context);
  const envId = selection.targetId;
  if (envId === null) fail('unsupported_host');
  const envMatches = envList.filter(row => row.id === envId);
  if (envMatches.length === 0) fail('runtime_missing');
  if (envMatches.length > 1) fail('runtime_duplicate');
  const env = envMatches[0];
  const target = verifyRuntimeAndTarget(env, envList, hostList);

  // The paired query is only issued after the exact runtime row and its SSH deployment verified.
  const response = await callCli(context, {
    command: 'worktree list',
    scope: { kind: 'paired', environmentId: env.id },
    limit: DEFAULT_WORKTREE_LIMIT
  });
  if (response.runtimeId !== env.runtimeId) fail('runtime_stale');
  const worktrees = parseWorktreeList(response.result, response.runtimeId);
  assertWorktreeIntegrity(worktrees);
  const row = findExactWorktreeRow(worktrees, selection.workspaceId);
  if (row.hostId !== 'local' && row.hostId !== `runtime:${env.id}`) fail('worktree_mismatch');
  assertHostCovered(worktrees, row.hostId);
  if (row.path !== selection.path) fail('worktree_mismatch');
  return buildCandidate(selection, env, target, row, 'listed', 'paired', selection.hostId!);
}

async function discoverListedSsh(
  context: CliContext,
  selection: ParsedSelection
): Promise<ManagedTargetDiscovery> {
  const { hostList, envList } = await loadOrcaState(context);
  const targetId = selection.targetId;
  if (targetId === null) fail('unsupported_host');
  const env = findRuntimeForSshTarget(targetId, envList);
  const target = verifyRuntimeAndTarget(env, envList, hostList);
  if (target.id !== targetId) fail('deployment_missing');

  const worktrees = await fetchLocalWorktrees(context);
  const row = findExactWorktreeRow(worktrees, selection.workspaceId);
  if (row.hostId !== selection.hostId) fail('worktree_mismatch');
  assertHostCovered(worktrees, row.hostId);
  if (row.path !== selection.path) fail('worktree_mismatch');
  return buildCandidate(selection, env, target, row, 'listed', 'local', selection.hostId!);
}

async function discoverDesktopUnlisted(
  context: CliContext,
  selection: ParsedSelection
): Promise<ManagedTargetDiscovery> {
  const worktrees = await fetchLocalWorktrees(context);
  const row = findExactWorktreeRow(worktrees, selection.workspaceId);
  if (row.hostId === 'local') fail('workspace_local');
  if (!row.hostId.startsWith('ssh:')) fail('unsupported_host');
  const targetId = row.hostId.slice(4);
  if (!isSafeCliToken(targetId)) fail('unsupported_host');
  assertHostCovered(worktrees, row.hostId);

  const { hostList, envList } = await loadOrcaState(context);
  const env = findRuntimeForSshTarget(targetId, envList);
  const target = verifyRuntimeAndTarget(env, envList, hostList);
  if (target.id !== targetId) fail('deployment_missing');
  return buildCandidate(selection, env, target, row, 'desktop-unlisted', 'local', row.hostId);
}

function assertLocalInventoryComplete(list: ParsedWorktreeList): void {
  // Orca derives hostIds from returned rows, so an empty desktop can list
  // local as omitted. fetchLocalWorktrees already checked count and truncation.
  const { worktrees, hostIds, omittedHostIds } = list;
  if (worktrees.length === 0 && hostIds.length === 0) {
    if (omittedHostIds.length === 0 || (omittedHostIds.length === 1 && omittedHostIds[0] === 'local')) return;
  }
  if (omittedHostIds.length > 0 || !hostIds.includes('local')) fail('host_not_covered');
}

async function discoverDesktopUnlistedPicked(
  context: CliContext,
  selection: ParsedSelection
): Promise<ManagedTargetDiscovery> {
  // Only these independent desktop queries may overlap. Verify all three before querying the paired host.
  const [{ hostList, envList }, localWorktrees] = await Promise.all([
    loadOrcaState(context),
    fetchLocalWorktrees(context)
  ]);
  const envId = selection.environmentId;
  if (envId === null) fail('invalid_request');
  const envMatches = envList.filter(row => row.id === envId);
  if (envMatches.length === 0) fail('runtime_missing');
  if (envMatches.length > 1) fail('runtime_duplicate');
  const env = envMatches[0];
  const target = verifyRuntimeAndTarget(env, envList, hostList);

  // Fail closed if the focused workspace now appears in the local worktree inventory.
  assertLocalInventoryComplete(localWorktrees);
  const localMatches = localWorktrees.worktrees.filter(row => row.id === selection.workspaceId);
  if (localMatches.length > 1) fail('worktree_duplicate');
  if (localMatches.length === 1) {
    if (localMatches[0].hostId === 'local') fail('workspace_local');
    fail('worktree_mismatch');
  }

  // Query only the explicitly selected paired runtime, after local association and inventory checks.
  const response = await callCli(context, {
    command: 'worktree list',
    scope: { kind: 'paired', environmentId: env.id },
    limit: DEFAULT_WORKTREE_LIMIT
  });
  if (response.runtimeId !== env.runtimeId) fail('runtime_stale');
  const worktrees = parseWorktreeList(response.result, response.runtimeId);
  assertWorktreeIntegrity(worktrees);
  const row = findExactWorktreeRow(worktrees, selection.workspaceId);
  if (row.hostId !== 'local' && row.hostId !== `runtime:${env.id}`) fail('worktree_mismatch');
  assertHostCovered(worktrees, row.hostId);
  return buildCandidate(selection, env, target, row, 'desktop-unlisted', 'paired', `runtime:${env.id}`);
}

function reasonFromError(error: unknown): ManagedTargetReason {
  if (error instanceof ManagedTargetError && KNOWN_REASONS.has(error.code)) return error.code;
  return 'cli_failed';
}

async function discover(
  selection: ManagedTargetSelection,
  deps: ManagedTargetDeps
): Promise<ManagedTargetDiscovery> {
  const context = normalizeDeps(deps);
  const parsed = parseSelection(selection);
  if (parsed.kind === 'desktop-unlisted') {
    if (parsed.environmentId !== null) return discoverDesktopUnlistedPicked(context, parsed);
    return discoverDesktopUnlisted(context, parsed);
  }
  if (parsed.hostKind === 'runtime') return discoverListedRuntime(context, parsed);
  return discoverListedSsh(context, parsed);
}

/**
 * Lists only environments whose exact environment row, host environment row, SSH deployment
 * target and deployment generation all verify against local Orca metadata. It never contacts a
 * paired host or runs worktree queries; duplicate display names remain distinct choices by id.
 */
export async function listManagedRuntimes(deps: ManagedTargetDeps): Promise<ManagedTargetRuntimeChoices> {
  try {
    const context = normalizeDeps(deps);
    const { hostList, envList } = await loadOrcaState(context);
    const choices: ManagedTargetRuntimeChoice[] = [];
    let firstFailure: ManagedTargetReason | null = null;
    for (const env of envList) {
      try {
        const target = verifyRuntimeAndTarget(env, envList, hostList);
        choices.push({
          environmentId: env.id,
          name: managedEnvironmentLabel({ runtimeName: env.name, sshTargetName: target.name })
        });
      } catch (error) {
        if (firstFailure === null) firstFailure = reasonFromError(error);
      }
    }
    if (choices.length > 0) return { status: 'choices', choices };
    return { status: 'none', reason: firstFailure ?? 'runtime_missing' };
  } catch (error) {
    return { status: 'none', reason: reasonFromError(error) };
  }
}

/**
 * Suggests a managed SSH project candidate for a listed or desktop-unlisted focused workspace,
 * or fails closed with a sanitized reason. It never executes SSH and never guesses a host from
 * a workspace name or path. Any SSH connection requires explicit approval of the returned binding.
 */
export async function discoverManagedTarget(
  selection: ManagedTargetSelection,
  deps: ManagedTargetDeps
): Promise<ManagedTargetDiscovery> {
  try {
    return await discover(selection, deps);
  } catch (error) {
    return { status: 'none', reason: reasonFromError(error) };
  }
}

function parseBinding(value: unknown): ManagedTargetBinding {
  if (!isPlainObject(value)) fail('invalid_binding');
  if (!isValidWorkspaceId(value.workspaceId)) fail('invalid_binding');
  const discovery = value.discovery;
  if (discovery !== 'listed' && discovery !== 'desktop-unlisted') fail('invalid_binding');
  const runtimeId = value.runtimeId;
  if (!isSafeCliToken(runtimeId)) fail('invalid_binding');
  const runtimeInstanceId = value.runtimeInstanceId;
  if (!isSafeCliToken(runtimeInstanceId)) fail('invalid_binding');
  const deploymentGeneration = value.deploymentGeneration;
  if (
    typeof deploymentGeneration !== 'number' ||
    !Number.isSafeInteger(deploymentGeneration) ||
    deploymentGeneration < 0
  ) {
    fail('invalid_binding');
  }
  const sshTargetId = value.sshTargetId;
  if (!isSafeCliToken(sshTargetId)) fail('invalid_binding');
  const workspaceHostId = value.workspaceHostId;
  if (workspaceHostId !== `runtime:${runtimeId}` && workspaceHostId !== `ssh:${sshTargetId}`) {
    fail('invalid_binding');
  }
  if (!isDisplayString(value.runtimeName)) fail('invalid_binding');
  if (!isSafeSshDestination(value.sshTargetName)) fail('invalid_alias');
  const expectedQuery: 'local' | 'paired' = workspaceHostId.startsWith('runtime:') ? 'paired' : 'local';
  if (value.runtimeQuery !== expectedQuery) fail('invalid_binding');
  if (!isValidRemotePath(value.projectPath)) fail('invalid_binding');
  if (value.requiresConfirmation !== true) fail('invalid_binding');
  return {
    workspaceId: value.workspaceId,
    discovery,
    workspaceHostId,
    runtimeId,
    runtimeInstanceId,
    deploymentGeneration,
    runtimeName: value.runtimeName,
    runtimeQuery: expectedQuery,
    sshTargetId,
    sshTargetName: value.sshTargetName,
    projectPath: value.projectPath,
    requiresConfirmation: true
  };
}

function sameBinding(left: ManagedTargetBinding, right: ManagedTargetBinding): boolean {
  return (
    left.workspaceId === right.workspaceId &&
    left.discovery === right.discovery &&
    left.workspaceHostId === right.workspaceHostId &&
    left.runtimeId === right.runtimeId &&
    left.runtimeInstanceId === right.runtimeInstanceId &&
    left.deploymentGeneration === right.deploymentGeneration &&
    left.runtimeName === right.runtimeName &&
    left.runtimeQuery === right.runtimeQuery &&
    left.sshTargetId === right.sshTargetId &&
    left.sshTargetName === right.sshTargetName &&
    left.projectPath === right.projectPath &&
    left.requiresConfirmation === right.requiresConfirmation
  );
}

function selectionMatchesBinding(parsed: ParsedSelection, binding: ManagedTargetBinding): boolean {
  if (parsed.workspaceId !== binding.workspaceId || parsed.kind !== binding.discovery) return false;
  if (parsed.kind === 'listed') {
    return parsed.hostId === binding.workspaceHostId && parsed.path === binding.projectPath;
  }
  if (binding.workspaceHostId.startsWith('runtime:')) return parsed.environmentId === binding.runtimeId;
  return parsed.environmentId === null;
}

/**
 * Re-runs the exact discovery checks and compares the fresh binding with the approved snapshot.
 * Anything missing, duplicated, stale, truncated or changed fails closed as `stale`.
 */
export async function revalidateManagedTarget(
  input: ManagedTargetRevalidateInput,
  deps: ManagedTargetDeps
): Promise<ManagedTargetRevalidation> {
  let binding: ManagedTargetBinding;
  try {
    if (!isPlainObject(input)) fail('invalid_binding');
    binding = parseBinding(input.binding);
  } catch (error) {
    return { status: 'stale', reason: reasonFromError(error) };
  }

  let selection: ManagedTargetSelection;
  const rawSelection = input.selection;
  if (rawSelection !== undefined) {
    let parsed: ParsedSelection;
    try {
      parsed = parseSelection(rawSelection);
    } catch (error) {
      return { status: 'stale', reason: reasonFromError(error) };
    }
    if (!selectionMatchesBinding(parsed, binding)) {
      return { status: 'stale', reason: 'binding_changed' };
    }
    selection = rawSelection;
  } else if (binding.discovery === 'listed') {
    selection = {
      kind: 'listed',
      workspaceId: binding.workspaceId,
      hostId: binding.workspaceHostId,
      path: binding.projectPath
    };
  } else if (binding.workspaceHostId.startsWith('runtime:')) {
    selection = {
      kind: 'desktop-unlisted',
      workspaceId: binding.workspaceId,
      environmentId: binding.runtimeId
    };
  } else {
    selection = { kind: 'desktop-unlisted', workspaceId: binding.workspaceId };
  }

  const result = await discoverManagedTarget(selection, deps);
  if (result.status !== 'candidate') return { status: 'stale', reason: result.reason };
  if (!sameBinding(binding, result.binding)) return { status: 'stale', reason: 'binding_changed' };
  return { status: 'current', binding: result.binding };
}

/**
 * Records explicit user approval of a discovered binding. The OpenSSH destination is always the
 * exact verified Orca SSH target name already bound in the binding; no alias or destination
 * override is accepted. The returned value is only data; this module never opens SSH.
 */
export function approveManagedTarget(input: unknown): ManagedTargetApproval {
  try {
    if (!isPlainObject(input)) fail('invalid_binding');
    if (
      Object.prototype.hasOwnProperty.call(input, 'sshAlias') ||
      Object.prototype.hasOwnProperty.call(input, 'destination')
    ) {
      return { status: 'rejected', reason: 'invalid_request' };
    }
    const binding = parseBinding(input.binding);
    if (input.approved !== true) return { status: 'rejected', reason: 'not_approved' };
    const target: ApprovedManagedTarget = {
      ...binding,
      approved: true
    };
    return { status: 'approved', target };
  } catch (error) {
    if (
      error instanceof ManagedTargetError &&
      (error.code === 'invalid_binding' || error.code === 'invalid_alias')
    ) {
      return { status: 'rejected', reason: error.code };
    }
    return { status: 'rejected', reason: 'invalid_binding' };
  }
}
