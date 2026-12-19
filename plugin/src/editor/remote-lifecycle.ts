import type { EditorInitResult, RemoteChangedEvent } from '../protocol';

/** Validates a `texpane.remoteChanged` payload from the worker. */
export function parseRemoteChanged(payload: unknown): RemoteChangedEvent | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const { workspaceId, connected } = payload as { workspaceId?: unknown; connected?: unknown };
  if (typeof workspaceId !== 'string' || workspaceId.length === 0 || typeof connected !== 'boolean') return null;
  return { workspaceId, connected };
}

/** True only for events that belong to the workspace this editor frame is pinned to. */
export function isRemoteChangeForWorkspace(event: RemoteChangedEvent, pinnedWorkspaceId: string | null): boolean {
  return pinnedWorkspaceId !== null && event.workspaceId === pinnedWorkspaceId;
}

export interface ResolvedInitIdentity {
  /** Workspace this frame belongs to; once known it is never replaced by another workspace. */
  pinnedWorkspaceId: string | null;
  remoteWorkspace: boolean;
  remoteConnected: boolean;
}

export type InitIdentityResult =
  { ok: true; identity: ResolvedInitIdentity } | { ok: false; code: 'workspace_mismatch' };

const LOCAL_UNAVAILABLE_CODES = new Set([
  'invalid_params',
  'no_workspace',
  'workspace_unavailable',
  'unsupported_host'
]);

/** Keep the original pin even on failure. Transport status and document matching are independent. */
export function resolveInitIdentity(
  init: Pick<EditorInitResult, 'workspaceId' | 'local' | 'match' | 'code' | 'remoteConnected'>,
  requestedWorkspace: string | null,
  pinnedWorkspaceId: string | null
): InitIdentityResult {
  const initWorkspaceId =
    typeof init.workspaceId === 'string' && init.workspaceId.length > 0 ? init.workspaceId : null;
  if (requestedWorkspace && initWorkspaceId && initWorkspaceId !== requestedWorkspace) {
    return { ok: false, code: 'workspace_mismatch' };
  }
  if (pinnedWorkspaceId && initWorkspaceId && initWorkspaceId !== pinnedWorkspaceId) {
    return { ok: false, code: 'workspace_mismatch' };
  }
  const pinned = pinnedWorkspaceId ?? requestedWorkspace ?? initWorkspaceId;
  const localUnavailable =
    init.match === 'unavailable' && typeof init.code === 'string' && LOCAL_UNAVAILABLE_CODES.has(init.code);
  const remoteWorkspace = init.local === false && (init.remoteConnected === true || !localUnavailable);
  return {
    ok: true,
    identity: {
      pinnedWorkspaceId: pinned,
      remoteWorkspace,
      remoteConnected: remoteWorkspace && (init.remoteConnected ?? init.match !== 'unavailable')
    }
  };
}
