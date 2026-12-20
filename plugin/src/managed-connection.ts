import { randomUUID } from 'node:crypto';
import { getManagedAssets, type ManagedAssets } from './managed-assets.js';
import {
  ManagedSshError,
  approveSshDestination,
  startManagedSsh,
  type ManagedSshConnection,
  type ManagedSshSpawn
} from './managed-ssh.js';
import {
  revalidateManagedTarget,
  type ApprovedManagedTarget,
  type ManagedTargetBinding,
  type ManagedTargetReason,
  type ManagedTargetRuntimeChoice,
  type OrcaCliRunner
} from './managed-target.js';
import type { ManagedChoice, ManagedConnectionCode } from './protocol.js';
import { createManagedRemoteLaunchPlan } from '../../scripts/managed-remote/remote-command.mjs';

const MANAGED_TOKEN_TTL_MS = 120_000;
export const MAX_MANAGED_TOKENS = 32;
const MAX_MANAGED_CHOICES = 16;

export interface ManagedConnectionDeps {
  readonly cli: OrcaCliRunner;
  /** Injectable OpenSSH factory used by the transport tests; production uses node:child_process. */
  readonly spawn?: ManagedSshSpawn;
  /** Embedded asset provider; production uses the build-time verified getManagedAssets(). */
  readonly assets?: () => ManagedAssets;
}

export interface ManagedTargetShape {
  readonly kind: 'listed' | 'unlisted';
  readonly workspaceId: string;
  readonly hostId?: string;
  readonly root?: string;
}

interface ChoiceEntry {
  readonly kind: 'choice';
  readonly panelId: string;
  readonly targetToken: string;
  readonly workspaceId: string;
  readonly environmentId: string;
  readonly expiresAt: number;
}

interface CandidateEntry {
  readonly kind: 'candidate';
  readonly panelId: string;
  readonly targetToken: string;
  readonly workspaceId: string;
  readonly binding: ManagedTargetBinding;
  readonly expiresAt: number;
}

type ManagedTokenEntry = ChoiceEntry | CandidateEntry;

/**
 * Bounded, expiring, panel-scoped tokens for managed discovery choices and confirmation
 * candidates. Tokens are opaque nonces; environment ids and bindings never leave the worker.
 * A new selection list replaces earlier choices and candidates, so an unexpired choice token
 * stays reusable only while it belongs to the current list for the same panel and target.
 */
export class ManagedTokenStore {
  private readonly entries = new Map<string, ManagedTokenEntry>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(options: { maxEntries?: number; ttlMs?: number } = {}) {
    this.maxEntries = options.maxEntries ?? MAX_MANAGED_TOKENS;
    this.ttlMs = options.ttlMs ?? MANAGED_TOKEN_TTL_MS;
  }

  private prune(now: number): void {
    for (const [token, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(token);
    }
  }

  private insert(entry: ManagedTokenEntry): string {
    const token = randomUUID();
    this.entries.set(token, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (!oldest) break;
      this.entries.delete(oldest);
    }
    return token;
  }

  private deleteWhere(predicate: (entry: ManagedTokenEntry) => boolean): void {
    for (const [token, entry] of this.entries) {
      if (predicate(entry)) this.entries.delete(token);
    }
  }

  issueChoices(
    panelId: string,
    targetToken: string,
    workspaceId: string,
    choices: readonly ManagedTargetRuntimeChoice[],
    now = Date.now()
  ): ManagedChoice[] | null {
    this.prune(now);
    if (choices.length > MAX_MANAGED_CHOICES) return null;
    // A new selection list replaces every earlier choice and candidate for this panel and target.
    this.deleteWhere(
      entry => entry.panelId === panelId && entry.targetToken === targetToken && entry.workspaceId === workspaceId
    );
    const expiresAt = now + this.ttlMs;
    return choices.map(choice => ({
      choiceToken: this.insert({
        kind: 'choice',
        panelId,
        targetToken,
        workspaceId,
        environmentId: choice.environmentId,
        expiresAt
      }),
      label: choice.name
    }));
  }

  issueCandidate(
    panelId: string,
    targetToken: string,
    workspaceId: string,
    binding: ManagedTargetBinding,
    now = Date.now()
  ): string {
    this.prune(now);
    this.invalidateCandidates(panelId, targetToken);
    return this.insert({
      kind: 'candidate',
      panelId,
      targetToken,
      workspaceId,
      binding,
      expiresAt: now + this.ttlMs
    });
  }

  /** Returns an unexpired choice from the current selection list for the same panel and target. */
  lookupChoice(panelId: string, targetToken: string, token: string, now = Date.now()): ChoiceEntry | null {
    this.prune(now);
    const entry = this.entries.get(token);
    if (!entry || entry.kind !== 'choice' || entry.panelId !== panelId || entry.targetToken !== targetToken) {
      return null;
    }
    return entry;
  }

  lookupCandidate(panelId: string, targetToken: string, token: string, now = Date.now()): CandidateEntry | null {
    this.prune(now);
    const entry = this.entries.get(token);
    if (!entry || entry.kind !== 'candidate' || entry.panelId !== panelId || entry.targetToken !== targetToken) {
      return null;
    }
    return entry;
  }

  /** Returns the single unexpired confirmation for this panel, target and workspace, if any. */
  lookupConfirmation(
    panelId: string,
    targetToken: string,
    workspaceId: string,
    now = Date.now()
  ): CandidateEntry | null {
    this.prune(now);
    let found: CandidateEntry | null = null;
    for (const entry of this.entries.values()) {
      if (
        entry.kind === 'candidate' &&
        entry.panelId === panelId &&
        entry.targetToken === targetToken &&
        entry.workspaceId === workspaceId &&
        entry.expiresAt > now
      ) {
        if (found) return null;
        found = entry;
      }
    }
    return found;
  }

  /** Returns the active choice token for one exact environment id, never by label or position. */
  choiceTokenForEnvironment(
    panelId: string,
    targetToken: string,
    workspaceId: string,
    environmentId: string,
    now = Date.now()
  ): string | null {
    this.prune(now);
    let found: string | null = null;
    for (const [token, entry] of this.entries) {
      if (
        entry.kind === 'choice' &&
        entry.panelId === panelId &&
        entry.targetToken === targetToken &&
        entry.workspaceId === workspaceId &&
        entry.expiresAt > now &&
        entry.environmentId === environmentId
      ) {
        if (found !== null) return null;
        found = token;
      }
    }
    return found;
  }

  removeCandidate(panelId: string, targetToken: string, token: string): void {
    const entry = this.entries.get(token);
    if (entry && entry.kind === 'candidate' && entry.panelId === panelId && entry.targetToken === targetToken) {
      this.entries.delete(token);
    }
  }

  /** Drops every candidate for one panel and target while keeping its current choice list. */
  invalidateCandidates(panelId: string, targetToken: string): void {
    this.deleteWhere(
      entry => entry.kind === 'candidate' && entry.panelId === panelId && entry.targetToken === targetToken
    );
  }

  /** Drops every choice and candidate for one panel and exact target token. */
  invalidateTargetToken(panelId: string, targetToken: string): void {
    this.deleteWhere(entry => entry.panelId === panelId && entry.targetToken === targetToken);
  }

  invalidatePanel(panelId: string): void {
    this.deleteWhere(entry => entry.panelId === panelId);
  }

  invalidatePanelExcept(panelId: string, workspaceId: string): void {
    this.deleteWhere(entry => entry.panelId === panelId && entry.workspaceId !== workspaceId);
  }

  invalidateWorkspace(workspaceId: string): void {
    this.deleteWhere(entry => entry.workspaceId === workspaceId);
  }

  clear(): void {
    this.entries.clear();
  }
}

/** Maps a sanitized managed target reason to a managed connection code for discovery. */
export function managedCodeForDiscoveryReason(reason: ManagedTargetReason): ManagedConnectionCode {
  switch (reason) {
    case 'cli_aborted':
      return 'cancelled';
    case 'cli_unavailable':
    case 'cli_failed':
    case 'cli_timeout':
    case 'cli_output_too_large':
    case 'invalid_cli_output':
    case 'list_truncated':
    case 'invalid_request':
    case 'invalid_binding':
    case 'not_approved':
    case 'workspace_local':
    case 'unsupported_host':
      return 'managed_unavailable';
    case 'invalid_alias':
      return 'managed_invalid_alias';
    case 'runtime_missing':
    case 'deployment_missing':
    case 'ssh_target_missing':
    case 'worktree_missing':
      return 'managed_no_match';
    case 'runtime_duplicate':
    case 'runtime_stale':
    case 'deployment_ambiguous':
    case 'ssh_target_duplicate':
    case 'worktree_duplicate':
    case 'worktree_mismatch':
    case 'worktree_truncated':
    case 'host_not_covered':
    case 'binding_changed':
      return 'managed_target_changed';
  }
}

/** Maps a sanitized managed target reason to a managed connection code for revalidation. */
export function managedCodeForRevalidationReason(reason: ManagedTargetReason): ManagedConnectionCode {
  switch (reason) {
    case 'cli_aborted':
      return 'cancelled';
    case 'cli_unavailable':
    case 'cli_failed':
    case 'cli_timeout':
    case 'cli_output_too_large':
    case 'invalid_cli_output':
    case 'list_truncated':
    case 'invalid_request':
      return 'managed_unavailable';
    case 'invalid_alias':
      return 'managed_invalid_alias';
    default:
      return 'managed_target_changed';
  }
}

/** Maps an approval rejection reason to a managed connection code. */
export function managedCodeForApprovalReason(reason: ManagedTargetReason): ManagedConnectionCode {
  switch (reason) {
    case 'invalid_alias':
      return 'managed_invalid_alias';
    case 'invalid_binding':
    case 'not_approved':
      return 'managed_unavailable';
    default:
      return 'managed_unavailable';
  }
}

/** Maps a managed SSH transport failure to a sanitized managed connection code. */
export function managedCodeForSshError(error: unknown): ManagedConnectionCode {
  if (!(error instanceof ManagedSshError)) return 'managed_start_failed';
  switch (error.code) {
    case 'cancelled':
      return 'cancelled';
    case 'node_required':
      return 'managed_node_required';
    case 'node_incompatible':
      return 'managed_node_incompatible';
    case 'node_runtime_invalid':
      return 'managed_node_runtime_invalid';
    case 'launch_timeout':
    case 'tunnel_timeout':
      return 'managed_timeout';
    case 'tunnel_failed':
    case 'unsupported_port':
    case 'closed':
      return 'managed_tunnel_failed';
    case 'invalid_destination':
    case 'destination_not_mapped':
    case 'unsafe_ssh_config':
      return 'managed_invalid_alias';
    default:
      return 'managed_start_failed';
  }
}

/** True when a discovered binding still describes the exact token target. */
export function bindingMatchesTarget(
  binding: ManagedTargetBinding,
  target: ManagedTargetShape,
  environmentId: string | null
): boolean {
  if (binding.workspaceId !== target.workspaceId) return false;
  if (target.kind === 'listed') {
    return (
      binding.discovery === 'listed' &&
      binding.workspaceHostId === target.hostId &&
      binding.projectPath === target.root &&
      environmentId === null
    );
  }
  if (binding.discovery !== 'desktop-unlisted') return false;
  if (
    binding.workspaceHostId !== `ssh:${binding.sshTargetId}` &&
    binding.workspaceHostId !== `runtime:${binding.runtimeId}`
  ) {
    return false;
  }
  return environmentId === null || binding.runtimeId === environmentId;
}

/** True when a revalidated binding is still identical to the confirmed candidate. */
export function sameManagedBinding(left: ManagedTargetBinding, right: ManagedTargetBinding): boolean {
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

/**
 * A desktop list transition changes how we ask Orca for proof, never what was approved.
 * In particular an unlisted paired workspace must still pass the local inventory exclusion
 * and may query only the exact runtime in the original binding.
 */
export async function revalidateLiveBinding(
  binding: ManagedTargetBinding,
  kind: ManagedTargetShape['kind'],
  cli: OrcaCliRunner,
  signal: AbortSignal
): Promise<'ok' | 'workspace_unavailable' | 'target_changed'> {
  const expected: ManagedTargetBinding = {
    ...binding,
    discovery: kind === 'listed' ? 'listed' : 'desktop-unlisted'
  };
  const result = await revalidateManagedTarget({ binding: expected }, { cli, signal });
  if (result.status === 'current') return 'ok';
  switch (result.reason) {
    // An incomplete inventory cannot authorize a request or prove that a session moved.
    case 'worktree_missing':
    case 'worktree_truncated':
    case 'host_not_covered':
    case 'cli_aborted':
      return 'workspace_unavailable';
    default:
      return managedCodeForRevalidationReason(result.reason) === 'managed_unavailable'
        ? 'workspace_unavailable'
        : 'target_changed';
  }
}

/**
 * Builds the verified in-memory launch plan and starts the managed SSH transport. The launch
 * plan never uses user input for the project path, command, Node path or protocol.
 */
export async function openManagedSsh(
  approved: ApprovedManagedTarget,
  signal: AbortSignal,
  deps: ManagedConnectionDeps
): Promise<ManagedSshConnection> {
  const assets = (deps.assets ?? getManagedAssets)();
  const launch = createManagedRemoteLaunchPlan({
    launcherSource: assets.launcherSource,
    serverJs: assets.payload,
    expectedSha256: assets.sha256,
    project: approved.projectPath
  });
  return startManagedSsh(
    {
      approvedDestination: approveSshDestination(approved.sshTargetName),
      expectedProjectRoot: approved.projectPath,
      launch,
      signal
    },
    deps.spawn ? { spawn: deps.spawn } : {}
  );
}
