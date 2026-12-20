import { randomUUID } from 'node:crypto';
import type { ProjectState } from '@texpane/core';
import {
  approveManagedTarget,
  discoverManagedTarget,
  listManagedRuntimes,
  managedEnvironmentLabel,
  revalidateManagedTarget,
  type ManagedTargetBinding,
  type ManagedTargetSelection
} from './managed-target.js';
import type { ManagedSshConnection, ManagedSshExit } from './managed-ssh.js';
import {
  ManagedTokenStore,
  bindingMatchesTarget,
  managedCodeForApprovalReason,
  managedCodeForDiscoveryReason,
  managedCodeForRevalidationReason,
  managedCodeForSshError,
  openManagedSsh,
  revalidateLiveBinding,
  sameManagedBinding,
  type ManagedConnectionDeps
} from './managed-connection.js';
import type {
  ManagedConnectInput,
  ManagedConnectionCode,
  ManagedDiscoverInput,
  ManagedDiscoveryResult,
  RemoteConnectionErrorCode,
  RemoteConnectionPhase,
  RemoteConnectionStatus
} from './protocol.js';
import {
  RemoteProjectClient,
  RemoteProjectError,
  type RemoteIdentity,
  type RemoteWatchHandle
} from './remote-project-client.js';
import { connectionCodeForRemoteError } from './workspace-backend.js';
import {
  WorkspaceResolutionError,
  resolveWorkspace,
  type ResolvedLocalWorkspace,
  type WorkspaceHost
} from './workspace-resolution.js';

const MAX_RECORDS = 8;
const MAX_PENDING_CONNECTS = 4;
const MAX_TARGET_TOKENS = 64;
const MAX_MANAGED_TOKEN_LENGTH = 128;

class RemoteConnectionError extends Error {
  readonly code: RemoteConnectionErrorCode;

  constructor(code: RemoteConnectionErrorCode, message: string) {
    super(message);
    this.name = 'RemoteConnectionError';
    this.code = code;
  }
}

interface ListedTarget {
  kind: 'listed';
  workspaceId: string;
  hostId: string;
  root: string;
  focused: boolean;
}

interface UnlistedTarget {
  kind: 'unlisted';
  workspaceId: string;
  focused: boolean;
}

type RemoteTarget = ListedTarget | UnlistedTarget;
type ResolvedTarget = RemoteTarget | ResolvedLocalWorkspace;

// A workspace event can arrive before the native panel mounts. Hand off at most one
// inventory check to that panel. This is never an authorization for project operations.
const FOCUS_HANDOFF_MS = 1500;
interface FocusCheck {
  abort: AbortController;
  result: Promise<{ kind: RemoteTarget['kind']; outcome: PinnedValidation; at: number } | null>;
}

interface ConnectionRecord {
  target: RemoteTarget;
  /** Immutable approval. Desktop listing changes must never replace the verified identity. */
  binding?: ManagedTargetBinding;
  needsProof?: boolean;
  validation?: Promise<PinnedValidation>;
  proof?: { kind: RemoteTarget['kind']; abort: AbortController; result: Promise<PinnedValidation> };
  focusCheck?: FocusCheck;
  root: string | null;
  phase: RemoteConnectionPhase;
  code?: RemoteConnectionErrorCode;
  panelId: string;
  client?: RemoteProjectClient;
  identity?: RemoteIdentity;
  connectionId?: number;
  watch?: RemoteWatchHandle;
  transport?: ManagedSshConnection;
  managedExitUnsub?: () => void;
  announced?: boolean;
  established?: boolean;
  everEstablished?: boolean;
  verifiedFailure?: boolean;
  /** Safe display label of the confirmed managed environment while connected or reconnecting. */
  environment?: string;
}

interface PendingAttempt {
  workspaceId: string;
  /** Cancels an in-flight managed CLI check or SSH startup when the attempt is superseded. */
  abort: AbortController;
}

interface TargetTokenEntry {
  panelId: string;
  target: RemoteTarget;
  key: string;
  /** Incremented per managed discovery call so a superseded call cannot overwrite newer state. */
  discoverySeq: number;
}

export interface RemoteConnectionOptions {
  /** Managed SSH discovery, launch and transport dependencies. */
  readonly managed: ManagedConnectionDeps;
  /** Overrides the managed choice/candidate token lifetime and capacity. */
  readonly managedTokens?: { maxEntries?: number; ttlMs?: number };
}

export interface RemoteConnectionCallbacks {
  onConnectionChanged?(workspaceId: string, connected: boolean, connectionId?: number): void;
  onState?(workspaceId: string, connectionId: number, state: ProjectState): void;
  /** A notification was withheld until the binding is proved again. Discard cached views. */
  onStateSkipped?(workspaceId: string, connectionId: number): void;
}

/** Worker-only lookup returned for a verified remote connection. */
export interface RemoteConnectionLookup {
  readonly workspaceId: string;
  readonly hostId: string | null;
  readonly projectRoot: string;
  readonly panelId: string;
  readonly client: RemoteProjectClient;
  readonly identity: RemoteIdentity;
  readonly connectionId: number;
}

export type RemoteConnectionUse =
  { status: 'active'; lookup: RemoteConnectionLookup } | { status: 'inactive'; code: RemoteConnectionErrorCode };

type PinnedValidation = 'ok' | 'target_changed' | 'workspace_unavailable';
type ConnectVerification = 'ok' | 'focus_changed' | 'target_changed' | 'workspace_unavailable';

const SAFE_MESSAGES: Record<RemoteConnectionErrorCode, string> = {
  not_remote: 'This workspace is not a remote workspace.',
  no_workspace: 'Open a workspace first.',
  workspace_unlisted: 'The workspace is not listed by Orca.',
  workspace_unavailable: 'The workspace could not be resolved safely.',
  unsupported_host: 'The workspace host is not supported.',
  invalid_params: 'The request is invalid.',
  too_many_connections: 'Too many remote connections are active. Disconnect one first.',
  project_mismatch: 'The remote service is serving a different project root.',
  version_mismatch: 'The remote TeXPane version does not match this plugin.',
  not_texpane: 'The remote service is not TeXPane.',
  protocol_unsupported: 'The remote TeXPane service does not support the required remote protocol.',
  unauthorized: 'The remote TeXPane token was rejected.',
  forbidden: 'The remote TeXPane service denied the request.',
  bad_token: 'The remote TeXPane token was rejected.',
  invalid_endpoint: 'The remote TeXPane endpoint is invalid.',
  invalid_token: 'The remote TeXPane token is invalid.',
  invalid_expected_root: 'The remote project root is invalid.',
  unreachable: 'Could not reach the remote TeXPane service.',
  timeout: 'The remote TeXPane service did not respond in time.',
  aborted: 'The connection attempt was cancelled.',
  invalid_response: 'The remote TeXPane service returned an invalid response.',
  response_too_large: 'The remote response was too large.',
  unexpected_redirect: 'The remote service redirected the request.',
  target_changed: 'The workspace changed before the connection completed. Try again.',
  cancelled: 'The connection attempt was cancelled.',
  connect_failed: 'Could not connect to the remote TeXPane service.',
  remote_not_connected: 'This remote workspace is not connected. Connect it from the TeXPane panel.',
  managed_unavailable: 'Managed SSH connection is not available for this workspace.',
  managed_no_match: 'No managed SSH workspace was found for this workspace.',
  managed_target_changed: 'The workspace changed before the connection completed. Try again.',
  managed_invalid_alias: 'The SSH target is not a safe, verified OpenSSH host mapping.',
  managed_node_required: 'The project host needs Node.js 22 or newer to run TeXPane.',
  managed_node_incompatible: 'Upgrade Node.js on the project host to version 22 or newer.',
  managed_node_runtime_invalid: 'Node.js runtime verification failed on the project host.',
  managed_start_failed: 'Could not start TeXPane on the project host.',
  managed_tunnel_failed: 'Could not establish the SSH tunnel to the project host.',
  managed_timeout: 'The connection to the project host timed out.'
};

/** Fixed, path-free message for a sanitized connection error code. */
export function remoteConnectionMessage(code: RemoteConnectionErrorCode): string {
  return SAFE_MESSAGES[code] ?? SAFE_MESSAGES.connect_failed;
}

const CLIENT_ERROR_CODES = new Set<RemoteConnectionErrorCode>([
  'invalid_endpoint',
  'invalid_token',
  'invalid_expected_root',
  'not_texpane',
  'protocol_unsupported',
  'project_mismatch',
  'version_mismatch',
  'unauthorized',
  'forbidden',
  'bad_token',
  'unreachable',
  'timeout',
  'aborted',
  'invalid_response',
  'response_too_large',
  'unexpected_redirect'
]);

const WORKSPACE_ERROR_CODES = new Set<RemoteConnectionErrorCode>([
  'invalid_params',
  'no_workspace',
  'workspace_unlisted',
  'workspace_unavailable',
  'unsupported_host'
]);

function connectionError(code: RemoteConnectionErrorCode): RemoteConnectionError {
  return new RemoteConnectionError(code, SAFE_MESSAGES[code]);
}

function clientErrorCode(err: unknown): RemoteConnectionErrorCode {
  if (err instanceof RemoteProjectError && CLIENT_ERROR_CODES.has(err.code as RemoteConnectionErrorCode)) {
    return err.code as RemoteConnectionErrorCode;
  }
  return 'connect_failed';
}

function workspaceErrorCode(err: unknown): RemoteConnectionErrorCode {
  if (err instanceof WorkspaceResolutionError && WORKSPACE_ERROR_CODES.has(err.code)) {
    return err.code;
  }
  return 'workspace_unavailable';
}

function validationError(err: unknown): PinnedValidation {
  return workspaceErrorCode(err) === 'workspace_unavailable' ? 'workspace_unavailable' : 'target_changed';
}

function status(
  target: RemoteConnectionStatus['target'],
  phase: RemoteConnectionPhase,
  options: Partial<RemoteConnectionStatus> = {}
): RemoteConnectionStatus {
  return {
    target,
    phase,
    canConnect: false,
    canDisconnect: false,
    ...options
  };
}

function recordStatus(record: ConnectionRecord | undefined): RemoteConnectionStatus {
  const phase = record?.phase ?? 'idle';
  const hasClient = Boolean(record?.client);
  const reconnecting = phase === 'retry' && hasClient;
  return {
    target: 'remote',
    phase,
    canConnect: phase === 'idle' || phase === 'disconnected' || (phase === 'retry' && !hasClient),
    canDisconnect: phase === 'connecting' || phase === 'connected' || reconnecting,
    ...(record?.environment && (phase === 'connected' || reconnecting) ? { environment: record.environment } : {}),
    ...(record?.code ? { code: record.code } : {})
  };
}

function samePinnedTarget(left: RemoteTarget, right: RemoteTarget): boolean {
  if (left.kind !== right.kind || left.workspaceId !== right.workspaceId) return false;
  if (left.kind === 'listed' && right.kind === 'listed') {
    return left.hostId === right.hostId && left.root === right.root;
  }
  return true;
}

/**
 * Owns in-memory, session-scoped remote connection state. Credentials live only inside the
 * live RemoteProjectClient and are dropped on failure, disconnect, invalidation and deactivate.
 */
export class RemoteConnectionManager {
  private readonly host: WorkspaceHost;
  private readonly callbacks: RemoteConnectionCallbacks;
  private readonly managed: ManagedConnectionDeps;
  private readonly managedTokens: ManagedTokenStore;
  private readonly records = new Map<string, ConnectionRecord>();
  private readonly pending = new Map<string, PendingAttempt>();
  private readonly targetTokens = new Map<string, TargetTokenEntry>();
  private readonly targetTokenIndex = new Map<string, string>();
  private readonly operations = new Set<AbortController>();
  private readonly teardowns = new Set<Promise<void>>();
  private disposed = false;
  private nextConnectionId = 0;
  private focusedWorkspaceId: string | null = null;
  private focusVersion = 0;

  constructor(host: WorkspaceHost, callbacks: RemoteConnectionCallbacks = {}, options: RemoteConnectionOptions) {
    this.host = host;
    this.callbacks = callbacks;
    this.managed = options.managed;
    this.managedTokens = new ManagedTokenStore(options.managedTokens);
  }

  /** SSH stays live while the event stream reconnects. Pending and failed attempts do not count. */
  activeCount(): number {
    let count = 0;
    for (const record of this.records.values()) {
      if (record.established) count++;
    }
    return count;
  }

  /** Passive status only. Never use this to authorize reads. */
  isConnected(workspaceId: string): boolean {
    return !this.disposed && this.records.get(workspaceId)?.phase === 'connected';
  }

  /** A returning workspace must prove its identity before its connection can be used. */
  noteFocus(workspaceId: string, prepare = false): void {
    if (this.disposed || typeof workspaceId !== 'string' || !workspaceId.trim()) return;
    const previous = this.focusedWorkspaceId;
    if (previous === workspaceId) return;
    this.focusVersion++;
    if (previous) this.cancelFocusCheck(this.records.get(previous));
    this.focusedWorkspaceId = workspaceId;
    const record = this.records.get(workspaceId);
    if (!record?.established) return;
    record.needsProof = true;
    // A rapid A -> B -> A must not adopt a proof from A's previous visit.
    record.proof?.abort.abort();
    record.proof = undefined;
    const binding = record.binding;
    if (!prepare || !binding || record.phase !== 'connected') return;
    const abort = new AbortController();
    const result = this.resolveTarget(workspaceId)
      .then(async target => {
        if (abort.signal.aborted || !this.matchesBinding(binding, target)) return null;
        const outcome = await revalidateLiveBinding(binding, target.kind, this.managed.cli, abort.signal);
        return { kind: target.kind, outcome, at: performance.now() };
      })
      .catch(() => null);
    record.focusCheck = { abort, result };
  }

  private cancelFocusCheck(record?: ConnectionRecord): void {
    if (!record?.focusCheck) return;
    record.focusCheck.abort.abort();
    record.focusCheck = undefined;
  }

  private deleteTargetToken(token: string): void {
    const entry = this.targetTokens.get(token);
    if (!entry) return;
    this.targetTokens.delete(token);
    if (this.targetTokenIndex.get(entry.key) === token) this.targetTokenIndex.delete(entry.key);
  }

  /**
   * Returns one stable token for the exact panel and verified target, including focused mode.
   * A changed target or mode replaces the panel's token and invalidates its managed tokens.
   */
  private issueTargetToken(panelId: string, target: RemoteTarget): string {
    const key = JSON.stringify([
      panelId,
      target.kind,
      target.workspaceId,
      target.kind === 'listed' ? target.hostId : null,
      target.kind === 'listed' ? target.root : null,
      target.focused
    ]);
    const existingToken = this.targetTokenIndex.get(key);
    if (existingToken) {
      const existing = this.targetTokens.get(existingToken);
      if (existing && existing.panelId === panelId && existing.key === key) return existingToken;
      this.targetTokenIndex.delete(key);
    }
    for (const [token, entry] of this.targetTokens) {
      if (entry.panelId === panelId && entry.target.workspaceId === target.workspaceId) {
        this.managedTokens.invalidateTargetToken(panelId, token);
        this.deleteTargetToken(token);
      }
    }
    const token = randomUUID();
    this.targetTokens.set(token, { panelId, target, key, discoverySeq: 0 });
    this.targetTokenIndex.set(key, token);
    while (this.targetTokens.size > MAX_TARGET_TOKENS) {
      const oldest = this.targetTokens.keys().next().value as string | undefined;
      if (!oldest) break;
      const oldestEntry = this.targetTokens.get(oldest);
      if (oldestEntry) this.managedTokens.invalidateTargetToken(oldestEntry.panelId, oldest);
      this.deleteTargetToken(oldest);
    }
    return token;
  }

  private lookupTargetEntry(panelId: string, token: unknown): TargetTokenEntry | null {
    if (typeof token !== 'string' || token.length === 0 || token.length > 128) return null;
    const entry = this.targetTokens.get(token);
    if (!entry || entry.panelId !== panelId) return null;
    return entry;
  }

  /** Supersedes focused tokens for other workspaces (or all focused tokens when local). */
  private supersedeFocusedTargets(panelId: string, keepWorkspaceId: string | null): void {
    for (const [token, entry] of this.targetTokens) {
      if (entry.panelId === panelId && entry.target.focused && entry.target.workspaceId !== keepWorkspaceId) {
        entry.discoverySeq += 1;
        this.managedTokens.invalidateTargetToken(panelId, token);
      }
    }
  }

  private lookupTargetToken(panelId: string, token: unknown): RemoteTarget | null {
    return this.lookupTargetEntry(panelId, token)?.target ?? null;
  }

  private hasTargetToken(panelId: string, token: unknown): boolean {
    return this.lookupTargetEntry(panelId, token) !== null;
  }

  /** Creates an abort signal that also aborts when the manager is disposed. */
  private operationSignal(requestSignal?: AbortSignal): { signal: AbortSignal; release: () => void } {
    const controller = new AbortController();
    this.operations.add(controller);
    const onAbort = () => controller.abort();
    if (requestSignal) {
      if (requestSignal.aborted) controller.abort();
      else requestSignal.addEventListener('abort', onAbort, { once: true });
    }
    return {
      signal: controller.signal,
      release: () => {
        this.operations.delete(controller);
        requestSignal?.removeEventListener('abort', onAbort);
      }
    };
  }

  private closeTransport(transport: ManagedSshConnection): void {
    let closing: Promise<void>;
    try {
      closing = transport.close();
    } catch {
      closing = Promise.resolve();
    }
    const tracked = Promise.resolve(closing)
      .catch(() => undefined)
      .finally(() => {
        this.teardowns.delete(tracked);
      });
    this.teardowns.add(tracked);
  }

  private async awaitTeardowns(): Promise<void> {
    while (this.teardowns.size > 0) {
      await Promise.allSettled([...this.teardowns]);
    }
  }

  private statusFor(record: ConnectionRecord | undefined, targetToken?: string): RemoteConnectionStatus {
    const result = recordStatus(record);
    return targetToken ? { ...result, targetToken } : result;
  }

  private notifyChanged(workspaceId: string, connected: boolean, connectionId?: number): void {
    try {
      this.callbacks.onConnectionChanged?.(workspaceId, connected, connectionId);
    } catch {
      /* connection state remains authoritative */
    }
  }

  private notifyState(workspaceId: string, connectionId: number, state: ProjectState): void {
    try {
      this.callbacks.onState?.(workspaceId, connectionId, state);
    } catch {
      /* stale event publication is best effort */
    }
  }

  private currentConnection(workspaceId: string, connectionId: number): ConnectionRecord | null {
    if (this.disposed) return null;
    const record = this.records.get(workspaceId);
    if (!record || record.connectionId !== connectionId || !record.client) return null;
    if (record.phase !== 'connected' && record.phase !== 'retry') return null;
    return record;
  }

  private currentConnected(workspaceId: string, connectionId: number): ConnectionRecord | null {
    const record = this.currentConnection(workspaceId, connectionId);
    return record && record.phase === 'connected' ? record : null;
  }

  private dropResources(record: ConnectionRecord, notify: boolean): boolean {
    const wasEstablished = record.established === true;
    const connectionId = record.connectionId;
    if (wasEstablished) this.clearWorkspaceTokens(record.target.workspaceId);
    this.cancelFocusCheck(record);
    record.proof?.abort.abort();
    record.proof = undefined;
    record.binding = undefined;
    record.announced = false;
    record.established = false;
    const watch = record.watch;
    record.watch = undefined;
    const transport = record.transport;
    record.transport = undefined;
    const exitUnsub = record.managedExitUnsub;
    record.managedExitUnsub = undefined;
    record.client = undefined;
    record.identity = undefined;
    record.connectionId = undefined;
    record.environment = undefined;
    try {
      watch?.close();
    } catch {
      /* watcher is already closed */
    }
    try {
      exitUnsub?.();
    } catch {
      /* exit listener is already detached */
    }
    if (transport) this.closeTransport(transport);
    if (wasEstablished && notify) {
      // A fatal event or explicit invalidation during a transient retry must still reach the
      // panel so it can leave the reconnecting state and show the reconnect form.
      this.notifyChanged(record.target.workspaceId, false, connectionId);
    }
    return wasEstablished;
  }

  private abortPending(workspaceId: string): boolean {
    const attempt = this.pending.get(workspaceId);
    if (!attempt) return false;
    this.pending.delete(workspaceId);
    attempt.abort.abort();
    return true;
  }

  private clearWorkspaceTokens(workspaceId: string, except?: string): void {
    for (const [token, entry] of this.targetTokens) {
      if (entry.target.workspaceId === workspaceId && token !== except) this.deleteTargetToken(token);
    }
    this.managedTokens.invalidateWorkspace(workspaceId);
  }

  private invalidateWorkspace(workspaceId: string): void {
    this.abortPending(workspaceId);
    this.clearWorkspaceTokens(workspaceId);
    const record = this.records.get(workspaceId);
    if (!record) return;
    this.dropResources(record, true);
    this.records.delete(workspaceId);
  }

  /** Removes all session state on workspace removal or local reclassification. */
  forgetWorkspace(workspaceId: string): void {
    if (this.disposed) return;
    this.invalidateWorkspace(workspaceId);
  }

  private hasActiveResources(record: ConnectionRecord | undefined): boolean {
    return Boolean(record && (record.client || record.watch || record.announced || record.established));
  }

  private retryStatus(
    panelId: string,
    target: RemoteTarget,
    root: string | null,
    code: RemoteConnectionErrorCode,
    verified = false
  ): RemoteConnectionStatus {
    this.setRetry(target, root, panelId, code, verified);
    return this.statusFor(this.records.get(target.workspaceId), this.issueTargetToken(panelId, target));
  }

  private async resolveTarget(requested?: string | null, parallelInventory = false): Promise<ResolvedTarget> {
    try {
      // Only classify local rows here. A missing local folder still invalidates SSH.
      const resolved = await resolveWorkspace(this.host, requested, {
        canonicalizeLocalPath: async root => root,
        parallelInventory
      });
      if (resolved.kind === 'local') return resolved;
      return {
        kind: 'listed',
        workspaceId: resolved.workspaceId,
        hostId: resolved.hostId,
        root: resolved.path,
        focused: requested == null
      };
    } catch (err) {
      if (err instanceof WorkspaceResolutionError && err.code === 'workspace_unlisted' && err.workspaceId) {
        const pinned = this.records.get(err.workspaceId);
        if (requested == null || pinned?.established || pinned?.target.kind === 'unlisted') {
          return { kind: 'unlisted', workspaceId: err.workspaceId, focused: requested == null };
        }
      }
      throw err;
    }
  }

  private async verifyFocus(workspaceId: string): Promise<'ok' | 'focus_changed' | 'workspace_unavailable'> {
    let context: unknown;
    try {
      context = await this.host.host.call('workspace.readContext');
    } catch {
      return 'workspace_unavailable';
    }
    if (!context || typeof context !== 'object' || Array.isArray(context)) return 'focus_changed';
    return (context as { workspaceId?: unknown }).workspaceId === workspaceId ? 'ok' : 'focus_changed';
  }

  private async verifyTargetDetailed(target: RemoteTarget): Promise<ConnectVerification> {
    if (target.focused) {
      const focus = await this.verifyFocus(target.workspaceId);
      if (focus !== 'ok') return focus;
    }
    return this.validatePinnedTarget(target);
  }

  private async validatePinnedTarget(target: RemoteTarget): Promise<PinnedValidation> {
    try {
      const resolved = await resolveWorkspace(this.host, target.workspaceId);
      if (target.kind === 'listed') {
        return resolved.kind === 'remote' &&
          resolved.workspaceId === target.workspaceId &&
          resolved.hostId === target.hostId &&
          resolved.path === target.root
          ? 'ok'
          : 'target_changed';
      }
      return 'target_changed';
    } catch (err) {
      if (err instanceof WorkspaceResolutionError) {
        if (target.kind === 'unlisted' && err.code === 'workspace_unlisted') return 'ok';
        if (err.code === 'workspace_unavailable') return 'workspace_unavailable';
        return 'target_changed';
      }
      return 'workspace_unavailable';
    }
  }

  private matchesBinding(binding: ManagedTargetBinding, target: ResolvedTarget): target is RemoteTarget {
    return (
      target.workspaceId === binding.workspaceId &&
      (target.kind === 'unlisted' ||
        (target.kind === 'listed' &&
          target.hostId === binding.workspaceHostId &&
          target.root === binding.projectPath))
    );
  }

  /** Share the CLI proof across concurrent status and project requests for this session only. */
  private async validateLive(
    record: ConnectionRecord,
    target: ResolvedTarget,
    statusRequest = false
  ): Promise<PinnedValidation> {
    const binding = record.binding;
    if (
      !binding ||
      !this.matchesBinding(binding, target) ||
      record.root !== binding.projectPath ||
      record.identity?.projectRoot !== binding.projectPath ||
      record.client?.connectedIdentity?.projectRoot !== binding.projectPath
    ) {
      return 'target_changed';
    }
    if (record.proof) {
      return record.proof.kind === target.kind ? record.proof.result : 'workspace_unavailable';
    }
    if (target.kind !== record.target.kind) record.needsProof = true;
    // Project requests still check workspace.list, but reuse the session's proof while
    // attribution is stable. In particular a PDF chunk never starts a CLI probe per read.
    if (!statusRequest && !record.needsProof) return 'ok';
    const prepared = statusRequest && target.focused ? record.focusCheck : undefined;
    if (prepared) record.focusCheck = undefined;
    else this.cancelFocusCheck(record);
    const abort = prepared?.abort ?? new AbortController();
    const check = async (): Promise<PinnedValidation> => {
      const early = prepared && (await prepared.result);
      if (abort.signal.aborted) return 'workspace_unavailable';
      const result =
        early?.kind === target.kind && early.outcome === 'ok' && performance.now() - early.at <= FOCUS_HANDOFF_MS
          ? early.outcome
          : await revalidateLiveBinding(binding, target.kind, this.managed.cli, abort.signal);
      if (abort.signal.aborted) return 'workspace_unavailable';
      if (result !== 'ok') return result;
      // CLI queries can outlast a workspace switch. Check the row again before publishing.
      const latest = await this.resolveTarget(binding.workspaceId);
      if (!this.matchesBinding(binding, latest)) return 'target_changed';
      if (latest.kind !== target.kind || abort.signal.aborted) return 'workspace_unavailable';
      record.target = target;
      return 'ok';
    };
    const result = check()
      .catch(validationError)
      .then(outcome => {
        if (!abort.signal.aborted) {
          record.needsProof = outcome !== 'ok';
          record.proof = undefined;
        }
        return outcome;
      });
    record.proof = { kind: target.kind, abort, result };
    return result;
  }

  private validateConnection(record: ConnectionRecord): Promise<PinnedValidation> {
    if (record.validation) return record.validation;
    record.validation = this.resolveTarget(record.target.workspaceId)
      .then(target => this.validateLive(record, target))
      .catch(validationError)
      .finally(() => {
        record.validation = undefined;
      });
    return record.validation;
  }

  private ensureRecordCapacity(workspaceId: string): boolean {
    if (this.records.has(workspaceId) || this.records.size < MAX_RECORDS) return true;
    // Reuse only disconnected or failed records. A background session owns its
    // SSH tunnel, build output and consent until explicitly disconnected.
    for (const [id, record] of this.records) {
      if (this.hasActiveResources(record) || record.phase === 'connecting' || this.pending.has(id)) continue;
      this.invalidateWorkspace(id);
      return true;
    }
    return false;
  }

  private setRetry(
    target: RemoteTarget,
    root: string | null,
    panelId: string,
    code: RemoteConnectionErrorCode,
    verified = false
  ): void {
    if (this.disposed) return;
    const existing = this.records.get(target.workspaceId);
    const everEstablished = existing?.everEstablished === true;
    const priorVerifiedFailure = existing?.verifiedFailure === true && existing.code !== undefined;
    if (existing) this.dropResources(existing, true);
    if (!this.ensureRecordCapacity(target.workspaceId)) return;
    this.records.set(target.workspaceId, {
      target,
      root,
      phase: 'retry',
      code,
      panelId,
      ...(everEstablished ? { everEstablished: true } : {}),
      ...(verified || priorVerifiedFailure ? { verifiedFailure: true } : {})
    });
  }

  private async currentStatus(panelId: string, target: RemoteTarget): Promise<RemoteConnectionStatus> {
    if (target.focused) {
      try {
        const resolved = await resolveWorkspace(this.host, null);
        if (resolved.kind === 'local') return this.status(panelId, null);
      } catch {
        /* keep the attempted target status below */
      }
    }
    // Keep the status bound to the attempted target, preserving focused verification on retries.
    const record = this.records.get(target.workspaceId);
    if (!record || this.disposed || !samePinnedTarget(record.target, target)) {
      return status('none', 'idle', { code: 'cancelled' });
    }
    if (record.established) return this.status(panelId, target.focused ? null : target.workspaceId);
    return this.statusFor(record, this.issueTargetToken(panelId, target));
  }

  async status(
    panelId: string,
    requested?: string | null,
    onResolved?: (workspaceId: string, local?: ResolvedLocalWorkspace) => void
  ): Promise<RemoteConnectionStatus> {
    if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
    const focusVersion = this.focusVersion;
    // A delayed workspace.list result from before a reconnect must not invalidate its successor.
    const lastConnection = this.nextConnectionId;
    const superseded = (id: string): boolean =>
      this.disposed || (this.records.get(id)?.connectionId ?? 0) > lastConnection;
    let target: ResolvedTarget;
    try {
      target = await this.resolveTarget(requested, true);
    } catch (err) {
      const code = workspaceErrorCode(err);
      if (err instanceof WorkspaceResolutionError && err.workspaceId) {
        if (superseded(err.workspaceId)) return status('none', 'idle', { code: 'cancelled' });
        if (code !== 'workspace_unavailable') this.invalidateWorkspace(err.workspaceId);
        else {
          const record = this.records.get(err.workspaceId);
          if (record?.established) record.needsProof = true;
        }
      }
      return status('none', 'idle', { code });
    }
    if (superseded(target.workspaceId)) return status('none', 'idle', { code: 'cancelled' });
    if (requested == null) {
      if (focusVersion === this.focusVersion) this.noteFocus(target.workspaceId);
      else if (this.focusedWorkspaceId !== target.workspaceId) {
        return status('none', 'idle', { code: 'cancelled' });
      }
    }
    onResolved?.(target.workspaceId, target.kind === 'local' ? target : undefined);
    if (target.kind === 'local') {
      this.invalidateWorkspace(target.workspaceId);
      this.supersedeFocusedTargets(panelId, null);
      this.managedTokens.invalidatePanel(panelId);
      return status('local', 'idle');
    }
    const existing = this.records.get(target.workspaceId);
    let changed = existing && !samePinnedTarget(existing.target, target);
    if (existing?.established) {
      const validation = await this.validateLive(existing, target, true);
      if (validation === 'ok' && target.focused) {
        // A desktop focus event may not have reached the worker while the CLI was busy.
        const focus = await this.verifyFocus(target.workspaceId);
        if (focus !== 'ok') {
          return status('none', 'idle', { code: focus === 'focus_changed' ? 'cancelled' : focus });
        }
      }
      if (!existing.established || this.records.get(target.workspaceId) !== existing || this.disposed) {
        return status('none', 'idle', { code: 'cancelled' });
      }
      if (validation === 'workspace_unavailable') return status('none', 'idle', { code: validation });
      changed = validation === 'target_changed';
    }
    if (changed) {
      this.invalidateWorkspace(target.workspaceId);
      this.setRetry(target, target.kind === 'listed' ? target.root : null, panelId, 'target_changed', true);
    }
    if (target.focused && this.focusedWorkspaceId !== target.workspaceId) {
      return status('none', 'idle', { code: 'cancelled' });
    }
    this.supersedeFocusedTargets(panelId, target.focused ? target.workspaceId : null);
    this.managedTokens.invalidatePanelExcept(panelId, target.workspaceId);
    const token = this.issueTargetToken(panelId, target);
    return this.statusFor(this.records.get(target.workspaceId), token);
  }

  private capacityFailureStatus(
    panelId: string,
    target: RemoteTarget,
    existing: ConnectionRecord | undefined
  ): RemoteConnectionStatus {
    if (this.hasActiveResources(existing)) return status('none', 'idle', { code: 'too_many_connections' });
    if (existing) existing.code = 'too_many_connections';
    return {
      ...(existing
        ? this.statusFor(existing)
        : status('remote', 'retry', {
            canConnect: true,
            code: 'too_many_connections'
          })),
      code: 'too_many_connections',
      targetToken: this.issueTargetToken(panelId, target)
    };
  }

  /**
   * Publishes a verified client and its managed SSH transport as the connected record and
   * starts watching it.
   */
  private publishConnected(
    target: RemoteTarget,
    root: string,
    client: RemoteProjectClient,
    identity: RemoteIdentity,
    options: {
      panelId: string;
      token: string;
      transport: ManagedSshConnection;
      environment: string;
      binding: ManagedTargetBinding;
    }
  ): RemoteConnectionStatus {
    this.pending.delete(target.workspaceId);
    const connectionId = ++this.nextConnectionId;
    const record: ConnectionRecord = {
      target,
      root,
      phase: 'connected',
      panelId: options.panelId,
      client,
      identity,
      binding: options.binding,
      connectionId,
      announced: false,
      established: false,
      transport: options.transport,
      environment: options.environment
    };
    this.records.set(target.workspaceId, record);
    try {
      record.managedExitUnsub = options.transport.onExit(exit =>
        this.transportExited(target.workspaceId, connectionId, exit)
      );
    } catch {
      /* the transport exit notification is best effort */
    }
    try {
      record.watch = client.watch({
        onState: state => {
          if (this.currentConnected(target.workspaceId, connectionId)) {
            if (record.needsProof) this.callbacks.onStateSkipped?.(target.workspaceId, connectionId);
            else this.notifyState(target.workspaceId, connectionId, state);
          }
        },
        onConnected: () => this.watchConnected(target.workspaceId, connectionId),
        onDisconnected: error => this.watchDisconnected(target.workspaceId, connectionId, error),
        onFatal: error => this.watchFatal(target.workspaceId, connectionId, error)
      });
    } catch (err) {
      this.dropResources(record, false);
      record.phase = 'retry';
      record.code = connectionCodeForRemoteError(err instanceof RemoteProjectError ? err.code : '');
      return this.statusFor(record, options.token);
    }
    if (this.disposed) {
      this.dropResources(record, false);
      return status('none', 'idle', { code: 'cancelled' });
    }
    record.established = true;
    record.everEstablished = true;
    record.announced = true;
    this.notifyChanged(target.workspaceId, true, connectionId);
    return this.statusFor(record, options.token);
  }

  private transportExited(workspaceId: string, connectionId: number, exit: ManagedSshExit): void {
    if (exit.expected || this.disposed) return;
    const record = this.currentConnection(workspaceId, connectionId);
    if (!record || record.connectionId !== connectionId) return;
    const code: RemoteConnectionErrorCode =
      exit.reason === 'tunnel_exit' ? 'managed_tunnel_failed' : 'unreachable';
    this.dropResources(record, true);
    record.phase = 'retry';
    record.code = code;
  }

  /**
   * Finds a managed SSH target for the exact workspace bound to the panel's target token.
   * Discovery only runs allowlisted Orca CLI metadata queries; it never starts SSH. Only a
   * confirmation result discloses the safe environment display label, which names the verified
   * SSH target when it differs from the runtime; paths and identifiers stay private.
   * An unexpired choice token may be inspected again while its selection list is still active;
   * starting a different selection invalidates earlier confirmations.
   */
  async managedDiscover(
    panelId: string,
    input: Partial<ManagedDiscoverInput> | undefined,
    signal?: AbortSignal
  ): Promise<ManagedDiscoveryResult> {
    const fail = (code: ManagedConnectionCode): ManagedDiscoveryResult => ({ kind: 'error', code });
    if (this.disposed) return fail('cancelled');
    const targetToken = input?.targetToken;
    const entry = this.lookupTargetEntry(panelId, targetToken);
    if (!entry || typeof targetToken !== 'string') return fail('managed_target_changed');
    const target = entry.target;
    if (this.records.get(target.workspaceId)?.established) return fail('managed_target_changed');
    if (signal?.aborted) return fail('cancelled');
    const deps = this.managed;
    const rawChoice = input?.choiceToken;
    if (
      rawChoice !== undefined &&
      (typeof rawChoice !== 'string' || rawChoice.length === 0 || rawChoice.length > MAX_MANAGED_TOKEN_LENGTH)
    ) {
      return fail('managed_target_changed');
    }
    const choiceToken = typeof rawChoice === 'string' ? rawChoice : null;
    // Validate an inspection before starting it; a stale or expired choice must not supersede
    // newer work or clear a newer confirmation.
    if (choiceToken !== null) {
      if (target.kind !== 'unlisted') return fail('managed_target_changed');
      const choice = this.managedTokens.lookupChoice(panelId, targetToken, choiceToken);
      if (!choice || choice.workspaceId !== target.workspaceId) return fail('managed_target_changed');
    }
    // Only the newest discovery for this panel and target may mutate tokens or publish results.
    entry.discoverySeq += 1;
    const seq = entry.discoverySeq;
    const isLatest = (): boolean =>
      !this.disposed && this.targetTokens.get(targetToken) === entry && entry.discoverySeq === seq;
    const invalidateTarget = (): void => {
      if (isLatest()) this.managedTokens.invalidateTargetToken(panelId, targetToken);
    };
    const aborted = (): boolean => this.disposed || signal?.aborted === true;
    // Starting a selection immediately drops the earlier confirmation before the first await,
    // while a fresh discovery replaces the earlier list and confirmation for this target.
    let recoveredEnvironmentId: string | null = null;
    if (choiceToken !== null) {
      this.managedTokens.invalidateCandidates(panelId, targetToken);
    } else {
      if (target.kind === 'unlisted' && target.focused) {
        const binding = this.managedTokens.lookupConfirmation(panelId, targetToken, target.workspaceId)?.binding;
        if (
          binding &&
          typeof binding.runtimeId === 'string' &&
          binding.runtimeId.length > 0 &&
          binding.requiresConfirmation === true &&
          binding.discovery === 'desktop-unlisted' &&
          binding.runtimeQuery === 'paired' &&
          binding.workspaceHostId === `runtime:${binding.runtimeId}` &&
          bindingMatchesTarget(binding, target, binding.runtimeId)
        ) {
          recoveredEnvironmentId = binding.runtimeId;
        }
      }
      this.managedTokens.invalidateTargetToken(panelId, targetToken);
    }

    let verified = await this.verifyTargetDetailed(target);
    if (aborted()) {
      invalidateTarget();
      return fail('cancelled');
    }
    if (!this.hasTargetToken(panelId, targetToken)) return fail('managed_target_changed');
    if (!isLatest()) return fail('cancelled');
    if (verified !== 'ok') {
      invalidateTarget();
      return fail(verified === 'workspace_unavailable' ? 'managed_unavailable' : 'managed_target_changed');
    }

    let selection: ManagedTargetSelection;
    let selectedEnvironmentId: string | null = null;
    if (choiceToken !== null) {
      const choice = this.managedTokens.lookupChoice(panelId, targetToken, choiceToken);
      if (!choice || choice.workspaceId !== target.workspaceId) return fail('managed_target_changed');
      selectedEnvironmentId = choice.environmentId;
      selection = {
        kind: 'desktop-unlisted',
        workspaceId: target.workspaceId,
        environmentId: choice.environmentId
      };
    } else {
      selection =
        target.kind === 'listed'
          ? { kind: 'listed', workspaceId: target.workspaceId, hostId: target.hostId, path: target.root }
          : { kind: 'desktop-unlisted', workspaceId: target.workspaceId };
    }

    const operation = this.operationSignal(signal);
    try {
      const cliDeps = { cli: deps.cli, signal: operation.signal };
      const discovery = await discoverManagedTarget(selection, cliDeps);
      if (aborted()) {
        invalidateTarget();
        return fail('cancelled');
      }
      if (!this.hasTargetToken(panelId, targetToken)) return fail('managed_target_changed');
      if (!isLatest()) return fail('cancelled');
      if (discovery.status === 'candidate') {
        const binding = discovery.binding;
        verified = await this.verifyTargetDetailed(target);
        if (aborted()) {
          invalidateTarget();
          return fail('cancelled');
        }
        if (!this.hasTargetToken(panelId, targetToken)) return fail('managed_target_changed');
        if (!isLatest()) return fail('cancelled');
        if (verified !== 'ok') {
          invalidateTarget();
          return fail(verified === 'workspace_unavailable' ? 'managed_unavailable' : 'managed_target_changed');
        }
        if (!bindingMatchesTarget(binding, target, selectedEnvironmentId)) {
          invalidateTarget();
          return fail('managed_target_changed');
        }
        const candidateToken = this.managedTokens.issueCandidate(
          panelId,
          targetToken,
          target.workspaceId,
          binding
        );
        return {
          kind: 'confirm',
          candidateToken,
          environment: managedEnvironmentLabel(binding)
        };
      }
      if (
        target.kind === 'unlisted' &&
        selectedEnvironmentId === null &&
        discovery.reason === 'worktree_missing'
      ) {
        const listed = await listManagedRuntimes(cliDeps);
        if (aborted()) {
          invalidateTarget();
          return fail('cancelled');
        }
        if (!this.hasTargetToken(panelId, targetToken)) return fail('managed_target_changed');
        if (!isLatest()) return fail('cancelled');
        verified = await this.verifyTargetDetailed(target);
        if (aborted()) {
          invalidateTarget();
          return fail('cancelled');
        }
        if (!this.hasTargetToken(panelId, targetToken)) return fail('managed_target_changed');
        if (!isLatest()) return fail('cancelled');
        if (verified !== 'ok') {
          invalidateTarget();
          return fail(verified === 'workspace_unavailable' ? 'managed_unavailable' : 'managed_target_changed');
        }
        if (listed.status === 'none') return fail(managedCodeForDiscoveryReason(listed.reason));
        if (!Array.isArray(listed.choices) || listed.choices.length === 0) return fail('managed_no_match');
        for (const choice of listed.choices) {
          if (
            !choice ||
            typeof choice.environmentId !== 'string' ||
            choice.environmentId.length === 0 ||
            typeof choice.name !== 'string'
          ) {
            return fail('managed_unavailable');
          }
        }
        const issued = this.managedTokens.issueChoices(panelId, targetToken, target.workspaceId, listed.choices);
        if (!issued) return fail('managed_unavailable');
        const selectedChoiceToken =
          recoveredEnvironmentId === null
            ? null
            : this.managedTokens.choiceTokenForEnvironment(
                panelId,
                targetToken,
                target.workspaceId,
                recoveredEnvironmentId
              );
        return selectedChoiceToken
          ? { kind: 'choose', choices: issued, selectedChoiceToken }
          : { kind: 'choose', choices: issued };
      }
      const code = managedCodeForDiscoveryReason(discovery.reason);
      if (code === 'managed_target_changed') invalidateTarget();
      return fail(code);
    } catch {
      if (aborted()) {
        invalidateTarget();
        return fail('cancelled');
      }
      if (!isLatest()) return fail('cancelled');
      return fail('managed_unavailable');
    } finally {
      operation.release();
    }
  }

  /**
   * Connects the exact confirmed managed target through SSH after revalidating its binding and
   * desktop focus. Reuses the shared connection record, watch, reconnect and teardown lifecycle.
   */
  async managedConnect(
    panelId: string,
    input: Partial<ManagedConnectInput> | undefined,
    signal?: AbortSignal
  ): Promise<RemoteConnectionStatus> {
    if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
    const targetToken = input?.targetToken;
    const target = this.lookupTargetToken(panelId, targetToken);
    if (!target || typeof targetToken !== 'string') {
      return status('none', 'idle', { code: 'managed_target_changed' });
    }
    const deps = this.managed;
    const candidateToken = input?.candidateToken;
    if (
      typeof candidateToken !== 'string' ||
      candidateToken.length === 0 ||
      candidateToken.length > MAX_MANAGED_TOKEN_LENGTH
    ) {
      return status('none', 'idle', { code: 'managed_target_changed' });
    }
    const candidate = this.managedTokens.lookupCandidate(panelId, targetToken, candidateToken);
    if (!candidate || candidate.workspaceId !== target.workspaceId) {
      // A stale or expired approval must not clear a newer valid confirmation.
      return status('none', 'idle', { code: 'managed_target_changed' });
    }
    if (
      input &&
      (Object.prototype.hasOwnProperty.call(input, 'sshAlias') ||
        Object.prototype.hasOwnProperty.call(input, 'destination'))
    ) {
      return status('none', 'idle', { code: 'managed_unavailable' });
    }
    if (input?.approved !== true) return status('none', 'idle', { code: 'managed_unavailable' });
    const initialApproval = approveManagedTarget({
      binding: candidate.binding,
      approved: true
    });
    if (initialApproval.status !== 'approved') {
      const code = managedCodeForApprovalReason(initialApproval.reason);
      if (code !== 'managed_invalid_alias') this.managedTokens.invalidateTargetToken(panelId, targetToken);
      return status('none', 'idle', { code });
    }
    const existing = this.records.get(target.workspaceId);
    if (existing?.established || (existing && !samePinnedTarget(existing.target, target))) {
      this.managedTokens.invalidateTargetToken(panelId, targetToken);
      return status('none', 'idle', { code: 'managed_target_changed' });
    }
    const token = targetToken;
    if (this.pending.has(target.workspaceId)) {
      return this.statusFor(this.records.get(target.workspaceId), token);
    }
    if (this.pending.size >= MAX_PENDING_CONNECTS) {
      return this.capacityFailureStatus(panelId, target, existing);
    }
    const root = initialApproval.target.projectPath;
    if (signal?.aborted) {
      this.managedTokens.removeCandidate(panelId, targetToken, candidateToken);
      if (this.hasActiveResources(existing)) return this.currentStatus(panelId, target);
      return this.retryStatus(panelId, target, root, 'cancelled');
    }

    const controller = new AbortController();
    const attempt: PendingAttempt = { workspaceId: target.workspaceId, abort: controller };
    this.pending.set(target.workspaceId, attempt);
    const stillCurrent = (): boolean => !this.disposed && this.pending.get(target.workspaceId) === attempt;
    const release = (): void => {
      if (stillCurrent()) this.pending.delete(target.workspaceId);
    };
    const onRequestAbort = (): void => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onRequestAbort, { once: true });
    }
    const detachRequestSignal = (): void => signal?.removeEventListener('abort', onRequestAbort);
    const invalidateCandidate = (): void =>
      this.managedTokens.removeCandidate(panelId, targetToken, candidateToken);
    const staleTarget = (): void => this.managedTokens.invalidateTargetToken(panelId, targetToken);
    const candidateCurrent = (): boolean =>
      this.hasTargetToken(panelId, targetToken) &&
      this.managedTokens.lookupCandidate(panelId, targetToken, candidateToken) !== null;
    let connection: ManagedSshConnection | null = null;
    let connectingRecord: ConnectionRecord | null = null;
    const teardownConnection = async (): Promise<void> => {
      if (!connection) return;
      const active = connection;
      connection = null;
      try {
        await active.close();
      } catch {
        /* best effort teardown */
      }
    };
    const failAttempt = async (
      code: RemoteConnectionErrorCode,
      invalidate: 'candidate' | 'target' | 'none' = 'none'
    ): Promise<RemoteConnectionStatus> => {
      if (invalidate === 'target') staleTarget();
      else if (invalidate === 'candidate') invalidateCandidate();
      release();
      controller.abort();
      await teardownConnection();
      if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
      const current = this.records.get(target.workspaceId);
      const pendingNow = this.pending.get(target.workspaceId);
      const ownsRecord = connectingRecord ? current === connectingRecord : current === existing;
      const superseded = pendingNow !== undefined && pendingNow !== attempt;
      if (!ownsRecord || superseded) return this.currentStatus(panelId, target);
      if (connectingRecord) {
        this.dropResources(connectingRecord, false);
        this.records.delete(target.workspaceId);
        return this.retryStatus(panelId, target, root, code, true);
      }
      if (this.hasActiveResources(existing)) return status('none', 'idle', { code });
      return this.retryStatus(panelId, target, root, code, true);
    };

    try {
      let verified = await this.verifyTargetDetailed(target);
      if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
      if (!stillCurrent()) return this.currentStatus(panelId, target);
      if (signal?.aborted || controller.signal.aborted) return failAttempt('cancelled', 'candidate');
      if (!candidateCurrent()) return failAttempt('managed_target_changed', 'none');
      if (verified !== 'ok') {
        return failAttempt(
          verified === 'workspace_unavailable' ? 'managed_unavailable' : 'managed_target_changed',
          'target'
        );
      }

      const revalidated = await revalidateManagedTarget(
        { binding: candidate.binding },
        { cli: deps.cli, signal: controller.signal }
      );
      if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
      if (!stillCurrent()) return this.currentStatus(panelId, target);
      if (signal?.aborted || controller.signal.aborted) return failAttempt('cancelled', 'candidate');
      if (!candidateCurrent()) return failAttempt('managed_target_changed', 'none');
      if (revalidated.status !== 'current' || !sameManagedBinding(candidate.binding, revalidated.binding)) {
        const code =
          revalidated.status === 'current'
            ? 'managed_target_changed'
            : managedCodeForRevalidationReason(revalidated.reason);
        return failAttempt(
          code,
          code === 'cancelled' ? 'candidate' : code === 'managed_target_changed' ? 'target' : 'candidate'
        );
      }
      const binding = revalidated.binding;
      const approval = approveManagedTarget({
        binding,
        approved: true
      });
      if (approval.status !== 'approved') {
        const code = managedCodeForApprovalReason(approval.reason);
        return failAttempt(code, code === 'managed_invalid_alias' ? 'candidate' : 'target');
      }
      const approved = approval.target;

      verified = await this.verifyTargetDetailed(target);
      if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
      if (!stillCurrent()) return this.currentStatus(panelId, target);
      if (signal?.aborted || controller.signal.aborted) return failAttempt('cancelled', 'candidate');
      if (!candidateCurrent()) return failAttempt('managed_target_changed', 'none');
      if (verified !== 'ok') {
        return failAttempt(
          verified === 'workspace_unavailable' ? 'managed_unavailable' : 'managed_target_changed',
          'target'
        );
      }
      if (!this.ensureRecordCapacity(target.workspaceId)) {
        invalidateCandidate();
        release();
        return this.capacityFailureStatus(panelId, target, existing);
      }
      if (existing) this.dropResources(existing, true);
      connectingRecord = { target, root: approved.projectPath, phase: 'connecting', panelId };
      this.records.set(target.workspaceId, connectingRecord);

      let opened: ManagedSshConnection;
      try {
        opened = await openManagedSsh(approved, controller.signal, deps);
      } catch (err) {
        detachRequestSignal();
        if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
        if (!stillCurrent()) return this.currentStatus(panelId, target);
        if (signal?.aborted || controller.signal.aborted) return failAttempt('cancelled', 'candidate');
        const code = managedCodeForSshError(err);
        return failAttempt(code, code === 'cancelled' ? 'candidate' : 'none');
      }
      detachRequestSignal();
      connection = opened;
      if (this.disposed) {
        await teardownConnection();
        return status('none', 'idle', { code: 'cancelled' });
      }
      if (!stillCurrent()) {
        await teardownConnection();
        return this.currentStatus(panelId, target);
      }
      if (signal?.aborted || controller.signal.aborted) return failAttempt('cancelled', 'candidate');
      if (!candidateCurrent()) return failAttempt('managed_target_changed', 'none');

      verified = await this.verifyTargetDetailed(target);
      if (this.disposed) {
        await teardownConnection();
        return status('none', 'idle', { code: 'cancelled' });
      }
      if (!stillCurrent()) {
        await teardownConnection();
        return this.currentStatus(panelId, target);
      }
      if (signal?.aborted || controller.signal.aborted) return failAttempt('cancelled', 'candidate');
      if (!candidateCurrent()) return failAttempt('managed_target_changed', 'none');
      if (verified !== 'ok') {
        return failAttempt(
          verified === 'workspace_unavailable' ? 'managed_unavailable' : 'managed_target_changed',
          'target'
        );
      }

      let client: RemoteProjectClient;
      try {
        client = opened.createClient();
      } catch (err) {
        if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
        if (!stillCurrent()) return this.currentStatus(panelId, target);
        return failAttempt(managedCodeForSshError(err));
      }
      let identity: RemoteIdentity;
      try {
        identity = await client.connect();
      } catch (err) {
        if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
        if (!stillCurrent()) return this.currentStatus(panelId, target);
        if (signal?.aborted || controller.signal.aborted) return failAttempt('cancelled', 'candidate');
        return failAttempt(clientErrorCode(err));
      }
      if (this.disposed) {
        await teardownConnection();
        return status('none', 'idle', { code: 'cancelled' });
      }
      if (!stillCurrent()) {
        await teardownConnection();
        return this.currentStatus(panelId, target);
      }
      if (signal?.aborted || controller.signal.aborted) return failAttempt('cancelled', 'candidate');
      if (!candidateCurrent()) return failAttempt('managed_target_changed', 'none');
      if (
        !identity ||
        identity.projectRoot !== approved.projectPath ||
        client.connectedIdentity?.projectRoot !== approved.projectPath
      ) {
        return failAttempt('project_mismatch');
      }

      verified = await this.verifyTargetDetailed(target);
      if (this.disposed) {
        await teardownConnection();
        return status('none', 'idle', { code: 'cancelled' });
      }
      if (!stillCurrent()) {
        await teardownConnection();
        return this.currentStatus(panelId, target);
      }
      if (signal?.aborted || controller.signal.aborted) return failAttempt('cancelled', 'candidate');
      if (!candidateCurrent()) return failAttempt('managed_target_changed', 'none');
      if (verified !== 'ok') {
        return failAttempt(
          verified === 'workspace_unavailable' ? 'managed_unavailable' : 'managed_target_changed',
          'target'
        );
      }

      // The launcher or tunnel can exit while the last desktop verification is in flight.
      if (opened.closed) return failAttempt('managed_tunnel_failed');
      // Other panels' old approvals and disconnect tokens must not affect the new session.
      this.clearWorkspaceTokens(target.workspaceId, token);
      connection = null;
      return this.publishConnected(target, approved.projectPath, client, identity, {
        panelId,
        token,
        transport: opened,
        binding,
        environment: managedEnvironmentLabel(approved)
      });
    } catch {
      if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
      if (!stillCurrent()) return this.currentStatus(panelId, target);
      return failAttempt('managed_start_failed');
    } finally {
      detachRequestSignal();
    }
  }

  async disconnect(
    panelId: string,
    input: { requested?: string | null; targetToken?: unknown }
  ): Promise<RemoteConnectionStatus> {
    if (this.disposed) return status('none', 'idle', { code: 'cancelled' });
    const targetToken = input?.targetToken;
    const target = this.lookupTargetToken(panelId, targetToken);
    if (!target) return status('none', 'idle', { code: 'target_changed' });
    if (input.requested != null && input.requested !== target.workspaceId) {
      return status('none', 'idle', { code: 'target_changed' });
    }
    const existing = this.records.get(target.workspaceId);
    if (
      existing &&
      !samePinnedTarget(existing.target, target) &&
      !(existing.binding && this.matchesBinding(existing.binding, target))
    ) {
      return status('none', 'idle', { code: 'target_changed' });
    }
    const token = typeof targetToken === 'string' ? targetToken : undefined;
    if (token) {
      const entry = this.lookupTargetEntry(panelId, token);
      if (entry) entry.discoverySeq += 1;
      this.managedTokens.invalidateTargetToken(panelId, token);
    }
    const hadPending = this.abortPending(target.workspaceId);
    if (!existing) {
      if (!hadPending) {
        // Disconnecting an unused token must not grow retained records.
        return this.statusFor(undefined, token);
      }
      if (!this.ensureRecordCapacity(target.workspaceId)) {
        return this.statusFor(undefined, token);
      }
      const cancelled: ConnectionRecord = {
        target,
        root: target.kind === 'listed' ? target.root : null,
        phase: 'disconnected',
        panelId
      };
      this.records.set(target.workspaceId, cancelled);
      await this.awaitTeardowns();
      return this.statusFor(cancelled, token);
    }
    this.dropResources(existing, true);
    const record: ConnectionRecord = {
      target,
      root: target.kind === 'listed' ? target.root : (existing.root ?? null),
      phase: 'disconnected',
      panelId
    };
    this.records.set(target.workspaceId, record);
    const disconnectedToken = this.issueTargetToken(panelId, target);
    await this.awaitTeardowns();
    return this.statusFor(record, disconnectedToken);
  }

  /**
   * Revalidates a pinned connection's target against Orca before a request uses it. No remote
   * file or project content is read here; cursor updates still only perform lexical path checks.
   */
  async use(workspaceId: string): Promise<RemoteConnectionUse | null> {
    if (this.disposed) return { status: 'inactive', code: 'cancelled' };
    const record = this.records.get(workspaceId);
    if (!record) return null;
    if (record.phase !== 'connected' || !record.client || !record.identity || record.connectionId === undefined) {
      // A record that never held an established connection (for example after an invalid form
      // submission) keeps its form details on remoteStatus; requests stay remote_not_connected.
      const code =
        (record.everEstablished || record.verifiedFailure) && record.code ? record.code : 'remote_not_connected';
      return { status: 'inactive', code };
    }
    const connectionId = record.connectionId;
    const validation = await this.validateConnection(record);
    if (this.disposed) return { status: 'inactive', code: 'cancelled' };
    const current = this.records.get(workspaceId);
    if (!current || current !== record || current.connectionId !== connectionId || current.phase !== 'connected') {
      return { status: 'inactive', code: current?.code ?? 'cancelled' };
    }
    if (validation === 'workspace_unavailable' || (validation === 'ok' && current.needsProof)) {
      // Fail closed for this operation without tearing down a healthy connection; a later
      // request validates again and can still invalidate a changed target.
      current.needsProof = true;
      return { status: 'inactive', code: 'workspace_unavailable' };
    }
    if (validation !== 'ok') {
      this.dropResources(current, true);
      current.phase = 'retry';
      current.code = 'target_changed';
      return { status: 'inactive', code: 'target_changed' };
    }
    return { status: 'active', lookup: this.toLookup(current) };
  }

  /** Rejects a stale request after a disconnect, reconnect or target invalidation. */
  isCurrent(workspaceId: string, connectionId: number): boolean {
    if (this.disposed) return false;
    const record = this.records.get(workspaceId);
    return Boolean(
      record &&
      record.connectionId === connectionId &&
      record.phase === 'connected' &&
      record.client &&
      !record.needsProof
    );
  }

  /** Invalidates the active connection after a fatal authenticated request error. */
  reportFatalRequestError(workspaceId: string, connectionId: number, code: string): void {
    if (this.disposed) return;
    const record = this.records.get(workspaceId);
    if (!record || record.connectionId !== connectionId || !record.client) return;
    const mapped = connectionCodeForRemoteError(code);
    this.dropResources(record, true);
    record.phase = 'retry';
    record.code = mapped;
  }

  private watchConnected(workspaceId: string, connectionId: number): void {
    const record = this.currentConnection(workspaceId, connectionId);
    if (!record || record.phase !== 'retry' || !record.client) return;
    record.phase = 'connected';
    record.code = undefined;
    if (!record.announced) {
      record.announced = true;
      this.notifyChanged(workspaceId, true, connectionId);
    }
  }

  private watchDisconnected(workspaceId: string, connectionId: number, error: RemoteProjectError): void {
    const record = this.currentConnection(workspaceId, connectionId);
    if (!record || record.phase !== 'connected') return;
    record.phase = 'retry';
    this.cancelFocusCheck(record);
    record.needsProof = true;
    record.code = error.code === 'stream_closed' ? 'unreachable' : connectionCodeForRemoteError(error.code);
    if (record.announced) {
      record.announced = false;
      this.notifyChanged(workspaceId, false, connectionId);
    }
  }

  private watchFatal(workspaceId: string, connectionId: number, error: RemoteProjectError): void {
    const record = this.currentConnection(workspaceId, connectionId);
    if (!record) return;
    const mapped = connectionCodeForRemoteError(error.code);
    this.dropResources(record, true);
    record.phase = 'retry';
    record.code = mapped;
  }

  private toLookup(record: ConnectionRecord): RemoteConnectionLookup {
    if (!record.client || !record.identity || record.connectionId === undefined) {
      throw connectionError('remote_not_connected');
    }
    return {
      workspaceId: record.target.workspaceId,
      hostId: record.target.kind === 'listed' ? record.target.hostId : null,
      projectRoot: record.root ?? record.identity.projectRoot,
      panelId: record.panelId,
      client: record.client,
      identity: { ...record.identity },
      connectionId: record.connectionId
    };
  }

  /** Returns the verified connection for later worker routing; never exposed to panels. */
  lookup(workspaceId: string): RemoteConnectionLookup | null {
    if (this.disposed) return null;
    const record = this.records.get(workspaceId);
    if (!record || record.phase !== 'connected' || !record.client || !record.identity || record.needsProof)
      return null;
    if (record.connectionId === undefined) return null;
    return this.toLookup(record);
  }

  /** Drops every client, token and pending attempt. Awaits managed transport teardown. */
  async closeAll(notify = false): Promise<void> {
    if (!this.disposed) {
      this.disposed = true;
      for (const attempt of this.pending.values()) attempt.abort.abort();
      this.pending.clear();
      for (const controller of this.operations) controller.abort();
      this.operations.clear();
      for (const record of this.records.values()) {
        this.dropResources(record, notify);
      }
      this.records.clear();
      this.targetTokens.clear();
      this.targetTokenIndex.clear();
      this.managedTokens.clear();
    }
    await this.awaitTeardowns();
  }
}
