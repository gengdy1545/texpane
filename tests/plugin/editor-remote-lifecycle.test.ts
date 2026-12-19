import { describe, expect, it } from 'vitest';
import {
  isRemoteChangeForWorkspace,
  parseRemoteChanged,
  resolveInitIdentity
} from '../../plugin/src/editor/remote-lifecycle.js';

describe('editor remote lifecycle', () => {
  it('accepts only well-formed remoteChanged payloads', () => {
    expect(parseRemoteChanged({ workspaceId: 'ws-1', connected: true })).toEqual({
      workspaceId: 'ws-1',
      connected: true
    });
    expect(parseRemoteChanged({ workspaceId: 'ws-1', connected: false })).toEqual({
      workspaceId: 'ws-1',
      connected: false
    });
    for (const bad of [
      null,
      undefined,
      [],
      'ws-1',
      {},
      { workspaceId: '', connected: true },
      { workspaceId: 1, connected: true },
      { workspaceId: 'ws-1' },
      { workspaceId: 'ws-1', connected: 'yes' }
    ]) {
      expect(parseRemoteChanged(bad)).toBeNull();
    }
  });

  it('delivers remote changes only to the pinned workspace', () => {
    const event = { workspaceId: 'ws-1', connected: true };
    expect(isRemoteChangeForWorkspace(event, 'ws-1')).toBe(true);
    expect(isRemoteChangeForWorkspace(event, 'ws-2')).toBe(false);
    expect(isRemoteChangeForWorkspace(event, null)).toBe(false);
    // Same project name and content do not matter: only the opaque workspace id scopes events.
    expect(isRemoteChangeForWorkspace({ workspaceId: 'ws-2', connected: false }, 'ws-1')).toBe(false);
  });

  it('distinguishes local, connected remote and unavailable remote init results', () => {
    expect(resolveInitIdentity({ workspaceId: 'ws-1', local: true, match: 'unique' }, 'ws-1', null)).toEqual({
      ok: true,
      identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: false, remoteConnected: false }
    });
    expect(resolveInitIdentity({ workspaceId: 'ws-1', local: false, match: 'unique' }, 'ws-1', null)).toEqual({
      ok: true,
      identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: true, remoteConnected: true }
    });
    expect(resolveInitIdentity({ workspaceId: 'ws-1', local: false, match: 'none' }, 'ws-1', null)).toEqual({
      ok: true,
      identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: true, remoteConnected: true }
    });
    expect(resolveInitIdentity({ workspaceId: 'ws-1', local: false, match: 'unavailable' }, 'ws-1', null)).toEqual(
      {
        ok: true,
        identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: true, remoteConnected: false }
      }
    );
    expect(
      resolveInitIdentity(
        { workspaceId: 'ws-1', local: false, match: 'unavailable', code: 'remote_not_connected' },
        'ws-1',
        null
      )
    ).toEqual({
      ok: true,
      identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: true, remoteConnected: false }
    });
    // A workspace with an exact id that is temporarily missing from Orca's workspace list
    // still offers the sidebar connection guidance and stays pinned for the connect event.
    expect(
      resolveInitIdentity(
        { workspaceId: 'ws-1', local: false, match: 'unavailable', code: 'workspace_unlisted' },
        'ws-1',
        null
      )
    ).toEqual({
      ok: true,
      identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: true, remoteConnected: false }
    });
    // A local workspace-resolution failure keeps its local notice even if the worker
    // reports local:false for unavailable results.
    expect(
      resolveInitIdentity(
        { workspaceId: 'ws-1', local: false, match: 'unavailable', code: 'unsupported_host' },
        'ws-1',
        null
      )
    ).toEqual({
      ok: true,
      identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: false, remoteConnected: false }
    });
    expect(
      resolveInitIdentity(
        { workspaceId: 'ws-1', local: false, match: 'unavailable', code: 'no_workspace' },
        null,
        null
      )
    ).toEqual({
      ok: true,
      identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: false, remoteConnected: false }
    });
  });

  it.each(['invalid_response', 'workspace_unavailable', 'timeout'])('keeps a connected session on %s', code => {
    expect(
      resolveInitIdentity(
        {
          workspaceId: 'ws-1',
          local: false,
          match: 'unavailable',
          remoteConnected: true,
          code
        },
        'ws-1',
        null
      )
    ).toEqual({
      ok: true,
      identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: true, remoteConnected: true }
    });
  });

  it('pins the intended workspace even when the remote connection is unavailable', () => {
    // An unavailable remote still returns its workspace id; keep it pinned for rebind.
    expect(resolveInitIdentity({ workspaceId: 'ws-1', local: false, match: 'unavailable' }, null, null)).toEqual({
      ok: true,
      identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: true, remoteConnected: false }
    });
    // Once pinned, later responses without an id keep the original pin.
    expect(resolveInitIdentity({ workspaceId: null, local: false, match: 'unavailable' }, 'ws-1', 'ws-1')).toEqual(
      {
        ok: true,
        identity: { pinnedWorkspaceId: 'ws-1', remoteWorkspace: true, remoteConnected: false }
      }
    );
  });

  it('never adopts a different workspace than the pinned or requested one', () => {
    expect(resolveInitIdentity({ workspaceId: 'ws-2', local: false, match: 'unique' }, 'ws-1', null)).toEqual({
      ok: false,
      code: 'workspace_mismatch'
    });
    expect(resolveInitIdentity({ workspaceId: 'ws-2', local: false, match: 'unique' }, null, 'ws-1')).toEqual({
      ok: false,
      code: 'workspace_mismatch'
    });
    expect(
      resolveInitIdentity({ workspaceId: 'ws-2', local: true, match: 'unavailable' }, 'ws-1', 'ws-1')
    ).toEqual({
      ok: false,
      code: 'workspace_mismatch'
    });
  });
});
