import { realpath } from 'node:fs/promises';
import path from 'node:path';

const MAX_WORKSPACE_ID_LENGTH = 4096;
const MAX_LIST_ATTEMPTS = 2;
const REMOTE_HOST_PREFIXES = ['ssh:', 'runtime:'] as const;

export type WorkspaceResolutionErrorCode =
  'invalid_params' | 'no_workspace' | 'workspace_unlisted' | 'workspace_unavailable' | 'unsupported_host';

export class WorkspaceResolutionError extends Error {
  readonly code: WorkspaceResolutionErrorCode;
  /** Pinned workspace id when resolution failed after selecting a target. */
  readonly workspaceId?: string;

  constructor(code: WorkspaceResolutionErrorCode, message: string, workspaceId?: string) {
    super(message);
    this.name = 'WorkspaceResolutionError';
    this.code = code;
    this.workspaceId = workspaceId;
  }
}

export interface WorkspaceHost {
  host: {
    call(method: string, ...args: unknown[]): Promise<unknown>;
  };
}

export interface ResolveWorkspaceOptions {
  /** Canonicalizes a validated local folder path. Defaults to `fs.realpath`. */
  canonicalizeLocalPath?: (localPath: string) => Promise<string>;
  /** On sidebar reads the inventory is independent of focus. Never share it across requests. */
  parallelInventory?: boolean;
}

export interface ResolvedLocalWorkspace {
  kind: 'local';
  workspaceId: string;
  /** Canonical local project root. */
  root: string;
  name: string;
}

interface ResolvedRemoteWorkspace {
  kind: 'remote';
  workspaceId: string;
  /** Exact host identifier reported by Orca, such as `ssh:…` or `runtime:…`. */
  hostId: string;
  /** Folder path on the remote host, kept opaque and never touched through local fs. */
  path: string;
  name: string;
}

export type ResolvedWorkspace = ResolvedLocalWorkspace | ResolvedRemoteWorkspace;

interface WorkspaceListResponse {
  workspaces: unknown[];
  truncated: boolean;
}

function isValidWorkspaceId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_WORKSPACE_ID_LENGTH;
}

/**
 * Reads the optional workspace identifier from a panel or editor request. Absent or null means
 * the caller did not pin a workspace; invalid values fail without falling back to focused context.
 * A valid identifier is returned unchanged as an opaque value.
 */
export function requestedWorkspaceId(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const value = (input as { workspaceId?: unknown }).workspaceId;
  if (value == null) return null;
  if (!isValidWorkspaceId(value)) {
    throw new WorkspaceResolutionError('invalid_params', 'Invalid workspace identifier.');
  }
  return value;
}

function mayRetryListError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const failure = err as { retryable?: unknown; retryAfterMs?: unknown; code?: unknown };
  if (failure.retryable !== true || failure.code === 'rate_limited') return false;
  const retryAfterMs = failure.retryAfterMs;
  if (typeof retryAfterMs === 'number' && (!Number.isFinite(retryAfterMs) || retryAfterMs > 0)) return false;
  return true;
}

async function focusedWorkspaceId(host: WorkspaceHost): Promise<string> {
  let context: unknown;
  try {
    context = await host.host.call('workspace.readContext');
  } catch {
    throw new WorkspaceResolutionError(
      'workspace_unavailable',
      'Could not read the focused workspace from Orca. Try again in a moment.'
    );
  }
  if (context == null) {
    throw new WorkspaceResolutionError(
      'no_workspace',
      'No Orca workspace is focused. Open a project workspace first.'
    );
  }
  if (typeof context !== 'object' || Array.isArray(context)) {
    throw new WorkspaceResolutionError(
      'workspace_unavailable',
      'Could not read the focused workspace from Orca: invalid response.'
    );
  }
  const workspaceId = (context as { workspaceId?: unknown }).workspaceId;
  if (workspaceId === undefined) {
    throw new WorkspaceResolutionError(
      'no_workspace',
      'No Orca workspace is focused. Open a project workspace first.'
    );
  }
  if (!isValidWorkspaceId(workspaceId)) {
    throw new WorkspaceResolutionError('workspace_unavailable', 'The focused workspace identifier is invalid.');
  }
  return workspaceId;
}

async function readWorkspaceList(host: WorkspaceHost, workspaceId?: string): Promise<WorkspaceListResponse> {
  let list: unknown;
  for (let attempt = 1; ; attempt++) {
    try {
      list = await host.host.call('workspace.list');
      break;
    } catch (err) {
      // Retry once only for non-rate-limited errors explicitly marked retryable.
      // Only retry the inventory. Focus is sampled once by the caller.
      if (attempt >= MAX_LIST_ATTEMPTS || !mayRetryListError(err)) {
        throw new WorkspaceResolutionError(
          'workspace_unavailable',
          'Could not read the workspace list from Orca. Try again in a moment.',
          workspaceId
        );
      }
    }
  }
  if (!list || typeof list !== 'object' || Array.isArray(list)) {
    throw new WorkspaceResolutionError(
      'workspace_unavailable',
      'Could not read the workspace list from Orca: invalid response.',
      workspaceId
    );
  }
  const { workspaces, truncated } = list as { workspaces?: unknown; truncated?: unknown };
  if (!Array.isArray(workspaces) || typeof truncated !== 'boolean') {
    throw new WorkspaceResolutionError(
      'workspace_unavailable',
      'Could not read the workspace list from Orca: invalid response.',
      workspaceId
    );
  }
  return { workspaces, truncated };
}

function localPathProblem(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) {
    return 'This workspace has no accessible folder path.';
  }
  if (value.includes('\0')) {
    return 'The workspace path is not a valid local filesystem path.';
  }
  if (value.startsWith('\\\\') || value.startsWith('//')) {
    return 'The workspace path is not a local filesystem path. TeXPane cannot access remote or WSL shared paths here; use a local workspace or the standalone TeXPane launcher instead.';
  }
  if (!path.isAbsolute(value)) {
    return 'The workspace path is not absolute and cannot be opened as a local project.';
  }
  return null;
}

function remotePathProblem(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return true;
  if (value.includes('\0')) return true;
  return value.trim().length === 0;
}

function isDocumentedRemoteHost(hostId: string): boolean {
  const prefix = REMOTE_HOST_PREFIXES.find(candidate => hostId.startsWith(candidate));
  if (!prefix) return false;
  const suffix = hostId.slice(prefix.length);
  if (suffix.length === 0 || /\s/.test(suffix)) return false;
  for (let index = 0; index < suffix.length; index++) {
    const code = suffix.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

type HostClassification = { kind: 'local' } | { kind: 'remote'; hostId: string };

function classifyHost(row: Record<string, unknown>, workspaceId: string): HostClassification {
  const hostId = row.hostId;
  if (hostId === null) {
    if (row.kind === 'folder') return { kind: 'local' };
    throw new WorkspaceResolutionError(
      'unsupported_host',
      'The workspace host could not be identified.',
      workspaceId
    );
  }
  if (hostId === 'local') return { kind: 'local' };
  if (typeof hostId === 'string' && isDocumentedRemoteHost(hostId)) return { kind: 'remote', hostId };
  throw new WorkspaceResolutionError(
    'unsupported_host',
    'The workspace host could not be identified.',
    workspaceId
  );
}

/**
 * Resolves an explicit workspace id or the focused Orca workspace from `workspace.list`.
 * Rows are matched only by exact opaque `id`; names, branches and paths never identify a
 * workspace. Remote rows are classified without touching the local filesystem, while local
 * rows are checked for host and path safety, then canonicalized.
 */
export async function resolveWorkspace(
  host: WorkspaceHost,
  requested?: string | null,
  options: ResolveWorkspaceOptions = {}
): Promise<ResolvedWorkspace> {
  const explicit = requested != null;
  let workspaceId: string;
  let inventory: WorkspaceListResponse | undefined;
  if (requested == null) {
    if (options.parallelInventory) {
      const [focus, rows] = await Promise.allSettled([focusedWorkspaceId(host), readWorkspaceList(host)]);
      if (focus.status === 'rejected') throw focus.reason;
      workspaceId = focus.value;
      if (rows.status === 'rejected') {
        throw new WorkspaceResolutionError(
          'workspace_unavailable',
          'Could not read the workspace list from Orca.',
          workspaceId
        );
      }
      inventory = rows.value;
    } else {
      workspaceId = await focusedWorkspaceId(host);
    }
  } else if (isValidWorkspaceId(requested)) {
    workspaceId = requested;
  } else {
    throw new WorkspaceResolutionError('invalid_params', 'Invalid workspace identifier.');
  }

  const { workspaces, truncated } = inventory ?? (await readWorkspaceList(host, workspaceId));
  const matches = workspaces.filter(
    row => row !== null && typeof row === 'object' && (row as { id?: unknown }).id === workspaceId
  ) as Array<Record<string, unknown>>;
  if (matches.length > 1) {
    throw new WorkspaceResolutionError(
      'workspace_unavailable',
      'The workspace list contains multiple entries for the requested workspace.',
      workspaceId
    );
  }
  const row = matches[0];
  if (!row) {
    if (truncated) {
      throw new WorkspaceResolutionError(
        'workspace_unavailable',
        "Orca's workspace list is truncated, so the requested workspace could not be looked up. Close unused workspaces or refresh Orca, then try again.",
        workspaceId
      );
    }
    throw new WorkspaceResolutionError(
      'workspace_unlisted',
      explicit
        ? "The requested workspace is not in Orca's workspace list. Open it in Orca or refresh the workspace list, then try again."
        : "The focused workspace is not in Orca's workspace list. Open or refresh that workspace in Orca, then try again.",
      workspaceId
    );
  }

  const classification = classifyHost(row, workspaceId);
  const rawPath = row.path;
  const rawName = row.name;

  if (classification.kind === 'remote') {
    if (remotePathProblem(rawPath)) {
      throw new WorkspaceResolutionError(
        'workspace_unavailable',
        'The workspace has no folder path on its host.',
        workspaceId
      );
    }
    return {
      kind: 'remote',
      workspaceId,
      hostId: classification.hostId,
      path: rawPath as string,
      name: typeof rawName === 'string' ? rawName : workspaceId
    };
  }

  const problem = localPathProblem(rawPath);
  if (problem) throw new WorkspaceResolutionError('unsupported_host', problem, workspaceId);
  const localPath = rawPath as string;
  return canonicalizeLocalWorkspace(
    {
      kind: 'local',
      workspaceId,
      root: localPath,
      name: typeof rawName === 'string' ? rawName : path.basename(localPath)
    },
    options.canonicalizeLocalPath
  );
}

/** Re-check a classified local row before using it as a project/session key. */
export async function canonicalizeLocalWorkspace(
  workspace: ResolvedLocalWorkspace,
  canonicalize: (path: string) => Promise<string> = realpath
): Promise<ResolvedLocalWorkspace> {
  const { workspaceId } = workspace;
  let root: string;
  try {
    root = await canonicalize(workspace.root);
  } catch {
    throw new WorkspaceResolutionError(
      'workspace_unavailable',
      'Could not access the workspace folder. Check that it exists and is readable, then try again.',
      workspaceId
    );
  }
  const canonicalProblem = localPathProblem(root);
  if (canonicalProblem) throw new WorkspaceResolutionError('unsupported_host', canonicalProblem, workspaceId);
  return { ...workspace, root };
}
