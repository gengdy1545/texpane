import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { makeTempDir, removeDir } from '../helpers/fs.js';
import {
  ALIAS,
  ENV_ID,
  PANEL_ID,
  PROJECT_ROOT,
  RUNTIME_INSTANCE_ID,
  SSH_TARGET_ID,
  TOKEN,
  WORKSPACE_ID,
  createManagedRig,
  startRemoteServer,
  type FakeChild,
  workspaceRow
} from './managed-rig.js';

function launcherCalls(rig: { spawner: { calls: Array<{ args: string[] }> } }): number {
  return rig.spawner.calls.filter(call => !call.args.includes('-G')).length;
}

function holdChildExit(child: FakeChild): () => void {
  child.kill = (signal?: NodeJS.Signals) => {
    child.kills.push(signal);
    return true;
  };
  return () => child.exit(null, 'SIGTERM');
}

describe('managed connection lifecycle', () => {
  it('hands a returning sidebar one inventory check without unlocking the connection early', async () => {
    const rig = await createManagedRig();
    try {
      await rig.connect();
      const id = rig.manager.lookup(WORKSPACE_ID)!.connectionId;
      rig.cli.requests.length = 0;
      rig.manager.noteFocus('other', true);
      rig.manager.noteFocus(WORKSPACE_ID, true);
      rig.manager.noteFocus(WORKSPACE_ID, true);
      await vi.waitFor(() => expect(rig.cli.requests).toHaveLength(3));
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(rig.manager.isCurrent(WORKSPACE_ID, id)).toBe(false);
      expect((await rig.manager.status(PANEL_ID)).phase).toBe('connected');
      expect(rig.cli.requests).toHaveLength(3);
      expect(rig.manager.isCurrent(WORKSPACE_ID, id)).toBe(true);
      // The handoff belongs to one return, not to subsequent status requests.
      expect((await rig.manager.status(PANEL_ID)).phase).toBe('connected');
      expect(rig.cli.requests).toHaveLength(6);
      expect(rig.manager.lookup(WORKSPACE_ID)?.connectionId).toBe(id);
    } finally {
      await rig.close();
    }
  });

  it('does not authorize actions from a prepared panel check or reuse it after a late mount', async () => {
    const rig = await createManagedRig();
    try {
      await rig.connect();
      const prepare = async () => {
        rig.cli.requests.length = 0;
        rig.manager.noteFocus('other', true);
        rig.manager.noteFocus(WORKSPACE_ID, true);
        await vi.waitFor(() => expect(rig.cli.requests).toHaveLength(3));
      };
      await prepare();
      expect(await rig.manager.use(WORKSPACE_ID)).toMatchObject({ status: 'active' });
      expect(rig.cli.requests).toHaveLength(6);
      await prepare();
      const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 2000);
      try {
        expect((await rig.manager.status(PANEL_ID)).phase).toBe('connected');
        expect(rig.cli.requests).toHaveLength(6);
      } finally {
        clock.mockRestore();
      }
    } finally {
      await rig.close();
    }
  });

  it('abandons an old focus check and never restores a changed or removed target', async () => {
    const row = workspaceRow();
    const rig = await createManagedRig({ rows: [row] });
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    try {
      await rig.connect();
      rig.cli.requests.length = 0;
      rig.world.onRun = () => gate;
      rig.manager.noteFocus('other', true);
      rig.manager.noteFocus(WORKSPACE_ID, true);
      await vi.waitFor(() => expect(rig.cli.requests.length).toBeGreaterThan(0));
      const signal = rig.cli.options.at(-1)?.signal;
      rig.manager.noteFocus('other', true);
      expect(signal?.aborted).toBe(true);
      release();
      rig.cli.requests.length = 0;
      rig.manager.noteFocus(WORKSPACE_ID, true);
      await vi.waitFor(() => expect(rig.cli.requests).toHaveLength(3));
      row.path = '/srv/moved';
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ code: 'target_changed' });
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      rig.manager.forgetWorkspace(WORKSPACE_ID);
      rig.manager.noteFocus('other', true);
      rig.manager.noteFocus(WORKSPACE_ID, true);
      expect((await rig.manager.status(PANEL_ID)).phase).toBe('idle');
      expect(rig.cli.requests).toHaveLength(3);
    } finally {
      release();
      await rig.close();
    }
  });

  it('reuses one tunnel and watcher per workspace through ten remounts and a round trip', async () => {
    const rig = await createManagedRig({
      rows: [workspaceRow(), workspaceRow({ id: 'ws-b', hostId: 'ssh:host-b' })]
    });
    try {
      const stale = await rig.discover(null, 'earlier-panel');
      expect((await rig.connect()).phase).toBe('connected');
      const a = rig.manager.lookup(WORKSPACE_ID)!;
      for (let index = 0; index < 10; index++) {
        expect(await rig.manager.status(`panel-remount-${index}`)).toMatchObject({
          phase: 'connected',
          canConnect: false,
          canDisconnect: true
        });
        expect(rig.manager.lookup(WORKSPACE_ID)?.client).toBe(a.client);
      }
      expect(await rig.approve(stale, 'earlier-panel')).toMatchObject({ code: 'managed_target_changed' });
      rig.fixture.state.activeWorkspaceId = 'ws-b';
      const bStatus = await rig.connect();
      const b = rig.manager.lookup('ws-b')!;
      expect(b.client).not.toBe(a.client);
      expect(b.connectionId).not.toBe(a.connectionId);
      rig.fixture.state.activeWorkspaceId = WORKSPACE_ID;
      expect((await rig.manager.status('returning')).phase).toBe('connected');
      expect(rig.manager.lookup(WORKSPACE_ID)?.connectionId).toBe(a.connectionId);
      expect(rig.manager.lookup('ws-b')?.connectionId).toBe(b.connectionId);
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(2));
      expect(rig.server.requests.filter(request => request.url === '/api/events')).toHaveLength(2);
      expect(rig.spawner.calls).toHaveLength(6);
      expect(rig.activeCounts).toEqual([1, 2]);
      expect(
        await rig.manager.disconnect(PANEL_ID, { targetToken: bStatus.targetToken, requested: WORKSPACE_ID })
      ).toMatchObject({ code: 'target_changed' });
      rig.manager.forgetWorkspace('ws-b');
      expect(rig.manager.lookup(WORKSPACE_ID)?.client).toBe(a.client);
      expect(rig.activeCounts).toEqual([1, 2, 1]);
      expect(await rig.manager.disconnect(PANEL_ID, { targetToken: bStatus.targetToken })).toMatchObject({
        code: 'target_changed'
      });
      await rig.manager.closeAll(true);
      expect(rig.activeCounts).toEqual([1, 2, 1, 0]);
      expect(rig.spawner.calls.every(call => call.child.hasExited)).toBe(true);
    } finally {
      await rig.close();
    }
  });

  it('keeps an unproven session unavailable during list lag, then recovers the same client', async () => {
    const rig = await createManagedRig();
    try {
      await rig.connect();
      const original = rig.manager.lookup(WORKSPACE_ID)!;
      const rows = rig.fixture.state.workspaces;
      rig.fixture.state.workspaces = [];
      rig.fixture.state.truncated = true;
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ target: 'none', code: 'workspace_unavailable' });
      expect(rig.manager.activeCount()).toBe(1);
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      rig.fixture.state.truncated = false;
      // The rig's CLI inventory also mirrors the empty list. No evidence to authorize a read.
      expect(await rig.manager.use(WORKSPACE_ID)).toEqual({ status: 'inactive', code: 'workspace_unavailable' });
      expect(rig.manager.isCurrent(WORKSPACE_ID, original.connectionId)).toBe(false);
      expect(rig.manager.activeCount()).toBe(1);
      rig.fixture.state.workspaces = rows;
      expect(await rig.manager.use(WORKSPACE_ID)).toMatchObject({ status: 'active' });
      expect(rig.manager.lookup(WORKSPACE_ID)?.client).toBe(original.client);
      expect(rig.activeCounts).toEqual([1]);
      expect(rig.spawner.calls).toHaveLength(3);
    } finally {
      await rig.close();
    }
  });

  it('keeps a background workspace across days and closes it on removal', async () => {
    const rig = await createManagedRig();
    try {
      await rig.connect(WORKSPACE_ID);
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(1));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      rig.manager.noteFocus('ws-b');
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
      rig.manager.noteFocus('ws-c');
      expect((await rig.manager.use(WORKSPACE_ID))?.status).toBe('active');
      expect(rig.manager.activeCount()).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      rig.manager.forgetWorkspace(WORKSPACE_ID);
      expect(rig.activeCounts).toEqual([1, 0]);
      expect(await rig.manager.use(WORKSPACE_ID)).toBeNull();
      vi.useRealTimers();
      await rig.manager.closeAll();
      expect(rig.spawner.calls.every(call => call.child.hasExited)).toBe(true);
    } finally {
      vi.useRealTimers();
      await rig.close();
    }
  });

  it('keeps queued, running and finished builds alive until deactivation', async () => {
    let states = 0;
    const rig = await createManagedRig({ onState: () => states++ });
    try {
      await rig.connect();
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(1));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      rig.manager.noteFocus('ws-b');
      expect(vi.getTimerCount()).toBe(0);
      for (const build of ['queued', 'running', 'idle'] as const) {
        const next = states + 1;
        rig.server.sendState(undefined, build);
        await vi.waitFor(() => expect(states).toBe(next));
        if (build !== 'idle') {
          vi.advanceTimersByTime(24 * 60 * 60 * 1000);
          expect(rig.manager.activeCount()).toBe(1);
          expect(vi.getTimerCount()).toBe(0);
        }
      }
      expect(vi.getTimerCount()).toBe(0);
      const closing = rig.manager.closeAll(true);
      vi.useRealTimers();
      await closing;
      expect(rig.activeCounts).toEqual([1, 0]);
    } finally {
      vi.useRealTimers();
      await rig.close();
    }
  });

  it('notifies disconnect during an SSE retry without ever dropping the SSH count early', async () => {
    const rig = await createManagedRig();
    let release: (() => void) | undefined;
    try {
      const connected = await rig.connect();
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(1));
      release = rig.server.holdState();
      rig.server.endStreams();
      await vi.waitFor(() => expect(rig.activeCounts).toEqual([1, 1]));
      expect(rig.manager.activeCount()).toBe(1);
      expect(await rig.manager.disconnect(PANEL_ID, { targetToken: connected.targetToken })).toMatchObject({
        phase: 'disconnected'
      });
      expect(rig.activeCounts).toEqual([1, 1, 0]);
      expect(rig.spawner.calls.every(call => call.child.hasExited)).toBe(true);
    } finally {
      release?.();
      await rig.close();
    }
  });

  it('rejects a mismatched project identity without leaking paths, ids or tokens and allows a retry', async () => {
    const rig = await createManagedRig();
    try {
      rig.server.setRoot('/srv/other');
      const failed = await rig.connect();
      expect(failed).toMatchObject({
        target: 'remote',
        phase: 'retry',
        code: 'project_mismatch',
        canConnect: true
      });
      const serialized = JSON.stringify(failed);
      for (const secret of [WORKSPACE_ID, PROJECT_ROOT, '/srv/other', 'ssh:host-1', ALIAS, TOKEN]) {
        expect(serialized).not.toContain(secret);
      }
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      await vi.waitFor(() =>
        expect(
          rig.spawner.calls.filter(call => !call.args.includes('-G')).every(call => call.child.hasExited)
        ).toBe(true)
      );
      expect(await rig.manager.use(WORKSPACE_ID)).toEqual({ status: 'inactive', code: 'project_mismatch' });
      expect(rig.server.requests.every(request => !request.url.includes(TOKEN))).toBe(true);

      rig.server.setRoot(PROJECT_ROOT);
      expect((await rig.connect()).phase).toBe('connected');
      expect(rig.manager.lookup(WORKSPACE_ID)).toMatchObject({ projectRoot: PROJECT_ROOT });
    } finally {
      await rig.close();
    }
  });

  it('keeps same-name and same-path workspaces isolated by exact id, host and root', async () => {
    const rowA = workspaceRow({ id: 'ws-a', path: '/srv/shared', hostId: 'ssh:host-a' });
    const rowB = workspaceRow({ id: 'ws-b', path: '/srv/shared', hostId: 'ssh:host-b' });
    const rig = await createManagedRig({ rows: [rowA, rowB], active: 'ws-a', root: '/srv/shared' });
    try {
      expect((await rig.connect()).phase).toBe('connected');
      expect(rig.manager.lookup('ws-a')).toMatchObject({ hostId: 'ssh:host-a', projectRoot: '/srv/shared' });
      expect(rig.manager.lookup('ws-b')).toBeNull();

      rig.fixture.state.activeWorkspaceId = 'ws-b';
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ target: 'remote', phase: 'idle' });
      const connectedB = await rig.connect();
      expect(connectedB.phase).toBe('connected');
      expect(rig.manager.lookup('ws-b')).toMatchObject({ hostId: 'ssh:host-b', projectRoot: '/srv/shared' });
      expect(rig.manager.lookup('ws-a')).toMatchObject({ hostId: 'ssh:host-a', projectRoot: '/srv/shared' });

      await rig.manager.disconnect(PANEL_ID, { targetToken: connectedB.targetToken });
      expect(rig.manager.lookup('ws-b')).toBeNull();
      expect(rig.manager.lookup('ws-a')).not.toBeNull();

      // A host or root change invalidates the old connection instead of reusing it.
      rig.fixture.state.activeWorkspaceId = 'ws-a';
      rowA.hostId = 'ssh:host-c';
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ phase: 'retry', code: 'target_changed' });
      expect(rig.manager.lookup('ws-a')).toBeNull();

      rowA.hostId = 'ssh:host-a';
      expect((await rig.connect()).phase).toBe('connected');
      rowA.path = '/srv/moved';
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ phase: 'retry', code: 'target_changed' });
      expect(rig.manager.lookup('ws-a')).toBeNull();
    } finally {
      await rig.close();
    }
  });

  it('discards a connection when the focus moves to a local workspace during the handshake', async () => {
    const tmp = await makeTempDir();
    const localRoot = path.join(tmp, 'local-project');
    await fs.mkdir(localRoot, { recursive: true });
    const rig = await createManagedRig({
      rows: [
        workspaceRow(),
        workspaceRow({ id: 'ws-b', kind: 'folder', name: 'local', path: localRoot, hostId: 'local' })
      ]
    });
    try {
      const confirmation = await rig.discover();
      const release = rig.server.holdState();
      const stateRequest = rig.server.nextStateRequest();
      const connecting = rig.approve(confirmation);
      await stateRequest;
      rig.fixture.state.activeWorkspaceId = 'ws-b';
      release();
      expect(await connecting).toMatchObject({ target: 'remote', phase: 'retry', code: 'managed_target_changed' });
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(rig.manager.lookup('ws-b')).toBeNull();
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ target: 'local', phase: 'idle' });
      await vi.waitFor(() =>
        expect(
          rig.spawner.calls.filter(call => !call.args.includes('-G')).every(call => call.child.hasExited)
        ).toBe(true)
      );
    } finally {
      await rig.close();
      await removeDir(tmp);
    }
  });

  it('never publishes after a classification, host or root change during the handshake', async () => {
    const tmp = await makeTempDir();
    const localRoot = path.join(tmp, 'local-project');
    await fs.mkdir(localRoot, { recursive: true });
    const row = workspaceRow();
    const rig = await createManagedRig({ rows: [row] });
    try {
      for (const mutate of [
        () => {
          row.hostId = 'ssh:host-b';
        },
        () => {
          row.path = '/srv/paper-moved';
        },
        () => {
          row.kind = 'folder';
          row.hostId = 'local';
          row.path = localRoot;
        }
      ]) {
        const original = { ...row };
        const confirmation = await rig.discover();
        const release = rig.server.holdState();
        const stateRequest = rig.server.nextStateRequest();
        const connecting = rig.approve(confirmation);
        await stateRequest;
        mutate();
        release();
        expect((await connecting).phase).not.toBe('connected');
        expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
        Object.assign(row, original);
        await rig.manager.disconnect(PANEL_ID, { targetToken: confirmation.targetToken });
      }
      await vi.waitFor(() =>
        expect(
          rig.spawner.calls.filter(call => !call.args.includes('-G')).every(call => call.child.hasExited)
        ).toBe(true)
      );
    } finally {
      await rig.close();
      await removeDir(tmp);
    }
  });

  it('handles disconnect and deactivation while a handshake is pending', async () => {
    const rig = await createManagedRig();
    try {
      const confirmation = await rig.discover();
      const release = rig.server.holdState();
      const stateRequest = rig.server.nextStateRequest();
      const connecting = rig.approve(confirmation);
      await stateRequest;
      const disconnected = await rig.manager.disconnect(PANEL_ID, { targetToken: confirmation.targetToken });
      expect(disconnected.phase).toBe('disconnected');
      release();
      expect((await connecting).phase).toBe('disconnected');
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(rig.spawner.calls.filter(call => !call.args.includes('-G')).every(call => call.child.hasExited)).toBe(
        true
      );

      const again = await rig.discover();
      const releaseAgain = rig.server.holdState();
      const nextRequest = rig.server.nextStateRequest();
      const second = rig.approve(again);
      await nextRequest;
      await rig.manager.closeAll();
      releaseAgain();
      expect(await second).toMatchObject({ target: 'none', phase: 'idle' });
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(rig.spawner.calls.filter(call => !call.args.includes('-G')).every(call => call.child.hasExited)).toBe(
        true
      );
    } finally {
      await rig.close();
    }
  });

  it('never counts or publishes a tunnel that exited during the authentication handshake', async () => {
    const rig = await createManagedRig();
    const release = rig.server.holdState();
    try {
      const stateRequest = rig.server.nextStateRequest();
      const connecting = rig.connect();
      await stateRequest;
      rig.spawner.calls.find(call => call.args.includes('-N'))!.child.exit(1);
      release();
      expect(await connecting).toMatchObject({ phase: 'retry', code: 'managed_tunnel_failed' });
      expect(rig.manager.activeCount()).toBe(0);
      expect(rig.activeCounts).toEqual([]);
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
    } finally {
      release();
      await rig.close();
    }
  });

  it('caps pending connections before SSH starts without evicting established connections', async () => {
    const rows = Array.from({ length: 6 }, (_, index) =>
      workspaceRow({ id: `ws-${index}`, hostId: `ssh:host-${index}` })
    );
    const rig = await createManagedRig({ rows, active: 'ws-0' });
    try {
      expect((await rig.connect('ws-0')).phase).toBe('connected');
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(1));

      // Each panel keeps one live confirmation, so every workspace uses its own panel.
      const panelOf = (index: number): string => `panel-${index}`;
      const confirmations = new Map<number, Awaited<ReturnType<typeof rig.discover>>>();
      for (let index = 1; index <= 5; index++) {
        confirmations.set(index, await rig.discover(`ws-${index}`, panelOf(index)));
      }
      const release = rig.server.holdState();
      const stateRequest = rig.server.nextStateRequest();
      const pending = [1, 2, 3, 4].map(index => rig.approve(confirmations.get(index)!, panelOf(index)));
      await stateRequest;
      await vi.waitFor(() => expect(launcherCalls(rig)).toBeGreaterThanOrEqual(5));
      const spawnedBeforeRejection = rig.spawner.calls.length;
      const rejected = await rig.approve(confirmations.get(5)!, panelOf(5));
      expect(rejected).toMatchObject({ target: 'remote', phase: 'retry', code: 'too_many_connections' });
      expect(rig.spawner.calls).toHaveLength(spawnedBeforeRejection);
      expect(rig.manager.lookup('ws-5')).toBeNull();
      expect(rig.manager.lookup('ws-0')).not.toBeNull();

      release();
      expect((await Promise.all(pending)).every(result => result.phase === 'connected')).toBe(true);
      expect(rig.manager.lookup('ws-0')).not.toBeNull();
      expect(await rig.manager.status(PANEL_ID, 'ws-0')).toMatchObject({ target: 'remote', phase: 'connected' });
    } finally {
      await rig.close();
    }
  });

  it('preserves all eight connections at capacity and reuses a released slot', async () => {
    const rows = Array.from({ length: 9 }, (_, index) =>
      workspaceRow({ id: `ws-${index + 1}`, hostId: `ssh:host-${index + 1}` })
    );
    const rig = await createManagedRig({ rows, active: 'ws-1' });
    try {
      for (const row of rows.slice(0, 8)) expect((await rig.connect(row.id as string)).phase).toBe('connected');
      expect(await rig.connect('ws-9')).toMatchObject({ code: 'too_many_connections' });
      expect(rig.manager.lookup('ws-1')).not.toBeNull();
      expect(rig.manager.lookup('ws-9')).toBeNull();
      expect(rig.spawner.calls).toHaveLength(8 * 3);
      const status = await rig.manager.status(PANEL_ID, 'ws-2');
      await rig.manager.disconnect(PANEL_ID, { targetToken: status.targetToken });
      expect((await rig.connect('ws-9')).phase).toBe('connected');
      expect(rig.manager.lookup('ws-1')).not.toBeNull();
      expect(rig.manager.lookup('ws-2')).toBeNull();
      expect(rig.manager.activeCount()).toBe(8);
    } finally {
      await rig.close();
    }
  });

  it('refuses a ninth connection when every session is building and preserves focus once builds finish', async () => {
    const rows = Array.from({ length: 9 }, (_, index) => workspaceRow({ id: `ws-${index}` }));
    let states = 0;
    const rig = await createManagedRig({ rows, active: 'ws-0', onState: () => states++ });
    try {
      await rig.connect();
      for (let i = 1; i < 8; i++) expect((await rig.connect(`ws-${i}`)).phase).toBe('connected');
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(8));
      rig.server.sendState(undefined, 'running');
      await vi.waitFor(() => expect(states).toBe(8));
      expect(await rig.connect('ws-8')).toMatchObject({ code: 'too_many_connections' });
      expect(rig.spawner.calls).toHaveLength(8 * 3);
      expect(rig.manager.activeCount()).toBe(8);
      rig.server.sendState();
      await vi.waitFor(() => expect(states).toBe(16));
      expect(await rig.connect('ws-8')).toMatchObject({ code: 'too_many_connections' });
      expect(rig.manager.lookup('ws-0')).not.toBeNull();
      expect(rig.manager.lookup('ws-1')).not.toBeNull();
      expect(rig.manager.activeCount()).toBe(8);
    } finally {
      await rig.close();
    }
  });

  it('never binds remote state to local or ambiguous targets', async () => {
    const rig = await createManagedRig({
      rows: [workspaceRow({ id: 'ws-local', kind: 'folder', name: 'local', path: '/tmp', hostId: 'local' })],
      active: 'ws-local'
    });
    try {
      const status = await rig.manager.status(PANEL_ID);
      expect(status).toMatchObject({ target: 'local', phase: 'idle' });
      expect(status.targetToken).toBeUndefined();
      expect(await rig.manager.managedDiscover(PANEL_ID, { targetToken: 'local-token' })).toEqual({
        kind: 'error',
        code: 'managed_target_changed'
      });
      expect(
        await rig.manager.managedConnect(PANEL_ID, {
          targetToken: 'local-token',
          candidateToken: 'candidate',
          approved: true
        })
      ).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(rig.manager.lookup('ws-local')).toBeNull();

      rig.fixture.state.activeWorkspaceId = null;
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ target: 'none', code: 'no_workspace' });
      expect(rig.spawner.calls).toHaveLength(0);
      expect(rig.cli.requests).toHaveLength(0);
    } finally {
      await rig.close();
    }
  });

  it('notifies invalidation again and closes the transport when a stream failure turns fatal', async () => {
    const rig = await createManagedRig();
    try {
      expect((await rig.connect()).phase).toBe('connected');
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(1));
      rig.changes.length = 0;

      rig.server.setEventsStatus(401);
      rig.server.endStreams();
      await vi.waitFor(() => expect(rig.changes.length).toBeGreaterThanOrEqual(2));
      expect(rig.changes[0]).toEqual({ workspaceId: WORKSPACE_ID, connected: false });
      expect(rig.changes.at(-1)).toEqual({ workspaceId: WORKSPACE_ID, connected: false });
      expect(rig.activeCounts).toEqual([1, 1, 0]);
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({
        target: 'remote',
        phase: 'retry',
        code: 'unauthorized',
        canConnect: true,
        canDisconnect: false
      });
      await vi.waitFor(() =>
        expect(
          rig.spawner.calls.filter(call => !call.args.includes('-G')).every(call => call.child.hasExited)
        ).toBe(true)
      );
    } finally {
      await rig.close();
    }
  });

  it('ignores stale stream state after the same workspace id is rebound to another root', async () => {
    const serverTwo = await startRemoteServer('/srv/root-two');
    const states: Array<{ connectionId: number; projectRoot: string }> = [];
    const row = workspaceRow({ path: '/srv/root-one' });
    const rig = await createManagedRig({
      rows: [row],
      root: '/srv/root-one',
      onState: (_workspaceId, connectionId, projectRoot) => states.push({ connectionId, projectRoot })
    });
    try {
      expect((await rig.connect()).phase).toBe('connected');
      const firstId = rig.manager.lookup(WORKSPACE_ID)?.connectionId;
      expect(firstId).toEqual(expect.any(Number));
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(1));

      row.path = '/srv/root-two';
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ phase: 'retry', code: 'target_changed' });
      rig.route.root = '/srv/root-two';
      rig.route.port = serverTwo.port;
      expect((await rig.connect()).phase).toBe('connected');
      const secondId = rig.manager.lookup(WORKSPACE_ID)?.connectionId;
      expect(secondId).not.toBe(firstId);
      await vi.waitFor(() => expect(serverTwo.openStreams()).toBe(1));
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(0));

      states.length = 0;
      rig.server.sendState('/srv/root-one');
      serverTwo.sendState('/srv/root-two');
      await vi.waitFor(() => expect(states.length).toBe(1));
      expect(states[0]).toEqual({ connectionId: secondId, projectRoot: '/srv/root-two' });
    } finally {
      await rig.close();
      await serverTwo.close();
    }
  });

  it('keeps the remote binding explicit after a host switch', async () => {
    const row = workspaceRow();
    const rig = await createManagedRig({ rows: [row] });
    try {
      const confirmation = await rig.discover();
      row.hostId = 'ssh:host-b';
      const stale = await rig.approve(confirmation);
      expect(stale).toMatchObject({ target: 'remote', phase: 'retry', code: 'managed_target_changed' });
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(launcherCalls(rig)).toBe(0);
      expect(rig.server.requests).toEqual([]);
      expect(await rig.manager.use(WORKSPACE_ID)).toEqual({ status: 'inactive', code: 'managed_target_changed' });

      expect((await rig.connect()).phase).toBe('connected');
      expect(rig.manager.lookup(WORKSPACE_ID)).toMatchObject({ hostId: 'ssh:host-b' });
    } finally {
      await rig.close();
    }
  });

  it('binds target and candidate tokens to the workspace shown when they were issued', async () => {
    const rowA = workspaceRow({ id: 'ws-a', hostId: 'ssh:host-a' });
    const rowB = workspaceRow({ id: 'ws-b', hostId: 'ssh:host-b' });
    const rig = await createManagedRig({ rows: [rowA, rowB], active: 'ws-a' });
    try {
      const shownA = await rig.discover();
      rig.fixture.state.activeWorkspaceId = 'ws-b';
      expect(await rig.manager.managedDiscover(PANEL_ID, { targetToken: shownA.targetToken })).toEqual({
        kind: 'error',
        code: 'managed_target_changed'
      });
      const stale = await rig.approve(shownA);
      expect(stale).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(rig.spawner.calls.filter(call => !call.args.includes('-G'))).toHaveLength(0);
      expect(rig.manager.lookup('ws-a')).toBeNull();
      expect(rig.manager.lookup('ws-b')).toBeNull();
      expect(await rig.approve(shownA, 'panel-2')).toMatchObject({ code: 'managed_target_changed' });

      expect((await rig.connect()).phase).toBe('connected');
      expect(rig.manager.lookup('ws-b')).toMatchObject({ hostId: 'ssh:host-b', projectRoot: PROJECT_ROOT });
      expect(rig.manager.lookup('ws-a')).toBeNull();
    } finally {
      await rig.close();
    }
  });

  it('rejects a stale token after a same-id target change without touching the newer connection', async () => {
    const row = workspaceRow();
    const rig = await createManagedRig({ rows: [row] });
    try {
      const stale = await rig.discover();
      row.hostId = 'ssh:host-b';
      expect((await rig.connect()).phase).toBe('connected');
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(1));
      const connectionId = rig.manager.lookup(WORKSPACE_ID)?.connectionId;
      const requests = rig.server.requests.length;
      const spawned = rig.spawner.calls.length;
      rig.changes.length = 0;

      expect(await rig.approve(stale)).toMatchObject({
        target: 'none',
        phase: 'idle',
        code: 'managed_target_changed'
      });
      expect(await rig.manager.managedDiscover(PANEL_ID, { targetToken: stale.targetToken })).toEqual({
        kind: 'error',
        code: 'managed_target_changed'
      });
      expect(rig.manager.lookup(WORKSPACE_ID)?.connectionId).toBe(connectionId);
      expect(rig.server.requests).toHaveLength(requests);
      expect(rig.spawner.calls).toHaveLength(spawned);
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(rig.server.openStreams()).toBe(1);
      expect(rig.changes).toEqual([]);
    } finally {
      await rig.close();
    }
  });

  it('does not grow retained records when disconnecting unused tokens', async () => {
    const rows = [
      workspaceRow({ id: 'ws-a' }),
      ...Array.from({ length: 20 }, (_, index) =>
        workspaceRow({ id: `ws-unused-${index}`, hostId: `ssh:host-${index + 2}` })
      )
    ];
    const rig = await createManagedRig({ rows, active: 'ws-a' });
    try {
      expect((await rig.connect()).phase).toBe('connected');
      const connectionId = rig.manager.lookup('ws-a')?.connectionId;
      for (let index = 0; index < 20; index++) {
        const unused = await rig.manager.status(PANEL_ID, `ws-unused-${index}`);
        const result = await rig.manager.disconnect(PANEL_ID, { targetToken: unused.targetToken });
        expect(result).toMatchObject({ target: 'remote', phase: 'idle', canConnect: true });
      }
      expect(rig.manager.lookup('ws-a')?.connectionId).toBe(connectionId);
      expect(await rig.manager.status(PANEL_ID, 'ws-unused-0')).toMatchObject({ target: 'remote', phase: 'idle' });
    } finally {
      await rig.close();
    }
  });

  it('keeps a connection when target validation is temporarily unavailable and coalesces checks', async () => {
    const row = workspaceRow();
    const rig = await createManagedRig({ rows: [row] });
    try {
      expect((await rig.connect()).phase).toBe('connected');
      rig.changes.length = 0;
      rig.fixture.calls.length = 0;
      const listCalls = () => rig.fixture.calls.filter(method => method === 'workspace.list').length;

      const results = await Promise.all([
        rig.manager.use(WORKSPACE_ID),
        rig.manager.use(WORKSPACE_ID),
        rig.manager.use(WORKSPACE_ID)
      ]);
      expect(results.every(result => result?.status === 'active')).toBe(true);
      expect(listCalls()).toBe(1);
      const cliRequests = rig.cli.requests.length;

      rig.fixture.state.listError = Object.assign(new Error('rate limited'), {
        code: 'rate_limited',
        retryable: true
      });
      expect(await rig.manager.use(WORKSPACE_ID)).toEqual({ status: 'inactive', code: 'workspace_unavailable' });
      for (const requested of [null, WORKSPACE_ID]) {
        const unavailable = await rig.manager.status(PANEL_ID, requested);
        expect(unavailable).toMatchObject({ target: 'none', phase: 'idle', code: 'workspace_unavailable' });
        expect(unavailable.targetToken).toBeUndefined();
      }
      expect(rig.manager.activeCount()).toBe(1);
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(rig.changes).toEqual([]);

      rig.fixture.state.listError = null;
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ target: 'remote', phase: 'connected' });
      expect(rig.cli.requests).toHaveLength(cliRequests + 3);
      expect(await rig.manager.use(WORKSPACE_ID)).toMatchObject({ status: 'active' });
      expect(rig.cli.requests).toHaveLength(cliRequests + 3);
      row.path = '/srv/moved';
      expect(await rig.manager.use(WORKSPACE_ID)).toEqual({ status: 'inactive', code: 'target_changed' });
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(rig.changes).toEqual([{ workspaceId: WORKSPACE_ID, connected: false }]);
      await vi.waitFor(() =>
        expect(
          rig.spawner.calls.filter(call => !call.args.includes('-G')).every(call => call.child.hasExited)
        ).toBe(true)
      );
    } finally {
      await rig.close();
    }
  });

  it('keeps targetToken stable across repeated status calls and always revalidates the target', async () => {
    const row = workspaceRow();
    const rig = await createManagedRig({ rows: [row] });
    try {
      const first = await rig.manager.status(PANEL_ID);
      const second = await rig.manager.status(PANEL_ID);
      expect(first).toMatchObject({ target: 'remote', phase: 'idle' });
      expect(typeof first.targetToken).toBe('string');
      expect(second.targetToken).toBe(first.targetToken);

      // Each call revalidates the focused workspace against Orca.
      rig.fixture.calls.length = 0;
      const third = await rig.manager.status(PANEL_ID);
      const fourth = await rig.manager.status(PANEL_ID);
      expect(third.targetToken).toBe(first.targetToken);
      expect(fourth.targetToken).toBe(first.targetToken);
      expect(rig.fixture.calls.filter(method => method === 'workspace.readContext')).toHaveLength(2);
      expect(rig.fixture.calls.filter(method => method === 'workspace.list')).toHaveLength(2);

      // The token also stays stable across discovery, connection and connected status.
      const connected = await rig.connect();
      expect(connected).toMatchObject({ phase: 'connected', environment: 'build-runtime · build-box' });
      expect(connected.targetToken).toBe(first.targetToken);
      expect((await rig.manager.status(PANEL_ID)).targetToken).toBe(first.targetToken);

      // A target change issues a new token, clears the label and rejects the previous token.
      row.hostId = 'ssh:host-b';
      const changed = await rig.manager.status(PANEL_ID);
      expect(changed).toMatchObject({ target: 'remote', phase: 'retry', code: 'target_changed' });
      expect(changed.targetToken).not.toBe(first.targetToken);
      expect(changed.environment).toBeUndefined();
      expect((await rig.manager.status(PANEL_ID)).targetToken).toBe(changed.targetToken);
      expect(await rig.manager.managedDiscover(PANEL_ID, { targetToken: first.targetToken })).toEqual({
        kind: 'error',
        code: 'managed_target_changed'
      });
      expect(
        await rig.manager.managedConnect(PANEL_ID, {
          targetToken: first.targetToken,
          candidateToken: 'stale-candidate',
          approved: true
        })
      ).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect((await rig.manager.status(PANEL_ID)).targetToken).toBe(changed.targetToken);
    } finally {
      await rig.close();
    }
  });

  it('keeps pinned and focused target tokens distinct and rejects the replaced mode', async () => {
    const rig = await createManagedRig();
    try {
      const focused = await rig.manager.status(PANEL_ID);
      const pinned = await rig.manager.status(PANEL_ID, WORKSPACE_ID);
      expect(typeof focused.targetToken).toBe('string');
      expect(typeof pinned.targetToken).toBe('string');
      expect(pinned.targetToken).not.toBe(focused.targetToken);
      expect((await rig.manager.status(PANEL_ID, WORKSPACE_ID)).targetToken).toBe(pinned.targetToken);
      // The earlier focused token is no longer accepted once the panel holds the pinned token.
      expect(await rig.manager.managedDiscover(PANEL_ID, { targetToken: focused.targetToken })).toEqual({
        kind: 'error',
        code: 'managed_target_changed'
      });
      expect((await rig.manager.status(PANEL_ID, WORKSPACE_ID)).targetToken).toBe(pinned.targetToken);
      const confirmation = await rig.discover(WORKSPACE_ID, PANEL_ID);
      expect(confirmation.targetToken).toBe(pinned.targetToken);
    } finally {
      await rig.close();
    }
  });

  it('reports the confirmed environment while connected and reconnecting without extra details', async () => {
    const rig = await createManagedRig();
    try {
      expect((await rig.manager.status(PANEL_ID)).environment).toBeUndefined();
      const connected = await rig.connect();
      expect(connected).toMatchObject({ phase: 'connected', environment: 'build-runtime · build-box' });
      expect(rig.spawner.calls).toHaveLength(3);
      const preflights = rig.spawner.calls.filter(call => call.args.includes('-G'));
      expect(preflights).toHaveLength(1);
      expect(preflights[0]!.args[0]).toBe('-v');
      expect(preflights[0]!.args[preflights[0]!.args.length - 1]).toBe(ALIAS);
      expect(preflights[0]!.args).not.toContain('texpane-probe');
      const stable = await rig.manager.status(PANEL_ID);
      expect(stable).toMatchObject({ phase: 'connected', environment: 'build-runtime · build-box' });
      const serialized = JSON.stringify(stable);
      expect(serialized).toContain('build-runtime · build-box');
      for (const secret of [
        WORKSPACE_ID,
        PROJECT_ROOT,
        '10.0.0.1',
        TOKEN,
        ENV_ID,
        `ssh:${SSH_TARGET_ID}`,
        SSH_TARGET_ID,
        RUNTIME_INSTANCE_ID,
        `127.0.0.1:${rig.server.port}`,
        'projectPath'
      ]) {
        expect(serialized).not.toContain(secret);
      }

      // A transient stream drop moves the record into reconnecting while the label stays visible.
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(1));
      const releaseReconnect = rig.server.holdState();
      rig.server.endStreams();
      await vi.waitFor(async () => {
        const current = await rig.manager.status(PANEL_ID);
        expect(current).toMatchObject({
          phase: 'retry',
          canDisconnect: true,
          environment: 'build-runtime · build-box'
        });
      });
      releaseReconnect();
      await vi.waitFor(async () => {
        const current = await rig.manager.status(PANEL_ID);
        expect(current.phase).toBe('connected');
      });
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ environment: 'build-runtime · build-box' });
    } finally {
      await rig.close();
    }
  });

  it('keeps a focused token pinned to its verified workspace across repeated status calls', async () => {
    const rig = await createManagedRig({
      rows: [
        workspaceRow(),
        workspaceRow({ id: 'ws-b', name: 'other', path: '/srv/other', hostId: `ssh:${SSH_TARGET_ID}` })
      ],
      active: WORKSPACE_ID
    });
    try {
      const focusedA = await rig.manager.status(PANEL_ID);
      expect((await rig.manager.status(PANEL_ID)).targetToken).toBe(focusedA.targetToken);
      rig.fixture.state.activeWorkspaceId = 'ws-b';
      const focusedB = await rig.manager.status(PANEL_ID);
      expect(focusedB.targetToken).not.toBe(focusedA.targetToken);
      expect(await rig.manager.managedDiscover(PANEL_ID, { targetToken: focusedA.targetToken })).toEqual({
        kind: 'error',
        code: 'managed_target_changed'
      });
      const pinnedA = await rig.manager.status(PANEL_ID, WORKSPACE_ID);
      expect(pinnedA.targetToken).not.toBe(focusedA.targetToken);
      expect(pinnedA.targetToken).not.toBe(focusedB.targetToken);
      expect((await rig.manager.status(PANEL_ID, WORKSPACE_ID)).targetToken).toBe(pinnedA.targetToken);
      expect(await rig.manager.managedDiscover(PANEL_ID, { targetToken: pinnedA.targetToken })).toMatchObject({
        kind: 'confirm',
        environment: 'build-runtime · build-box'
      });
    } finally {
      await rig.close();
    }
  });

  it('does not let a stale failed connect overwrite a newer connection while old teardown settles', async () => {
    const rig = await createManagedRig();
    let releaseState: (() => void) | null = null;
    const releaseChildren: Array<() => void> = [];
    try {
      const first = await rig.discover();
      releaseState = rig.server.holdState();
      const stateRequest = rig.server.nextStateRequest();
      const stale = rig.approve(first);
      await stateRequest;
      const oldLauncher = rig.spawner.calls.find(call => !call.args.includes('-G') && !call.args.includes('-N'));
      const oldTunnel = rig.spawner.calls.find(call => call.args.includes('-N'));
      expect(oldLauncher).toBeDefined();
      expect(oldTunnel).toBeDefined();
      releaseChildren.push(holdChildExit(oldLauncher!.child), holdChildExit(oldTunnel!.child));

      // A fresh discovery invalidates the old confirmation before the old connect fails.
      const next = await rig.discover();
      releaseState();
      await vi.waitFor(() => expect(oldLauncher!.child.kills.length).toBeGreaterThan(0));
      await vi.waitFor(() => expect(oldTunnel!.child.kills.length).toBeGreaterThan(0));

      const newer = await rig.approve(next);
      expect(newer).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: 'build-runtime · build-box'
      });
      const lookup = rig.manager.lookup(WORKSPACE_ID);
      expect(lookup).not.toBeNull();
      const connectionId = lookup!.connectionId;
      const newLauncher = rig.spawner.calls.filter(
        call => !call.args.includes('-G') && !call.args.includes('-N')
      )[1]!;
      const newTunnel = rig.spawner.calls.filter(call => call.args.includes('-N'))[1]!;
      expect(newLauncher.child.hasExited).toBe(false);
      expect(newTunnel.child.hasExited).toBe(false);

      for (const release of releaseChildren) release();
      expect(await stale).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: 'build-runtime · build-box'
      });
      expect(rig.manager.lookup(WORKSPACE_ID)?.connectionId).toBe(connectionId);
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: 'build-runtime · build-box'
      });
      expect(newLauncher.child.hasExited).toBe(false);
      expect(newTunnel.child.hasExited).toBe(false);
      await vi.waitFor(() => expect(oldLauncher!.child.hasExited).toBe(true));
      await vi.waitFor(() => expect(oldTunnel!.child.hasExited).toBe(true));
    } finally {
      releaseState?.();
      for (const release of releaseChildren) release();
      await rig.close();
    }
  });

  it('does not let a stale failed connect overwrite an explicit disconnect while old teardown settles', async () => {
    const rig = await createManagedRig();
    let releaseState: (() => void) | null = null;
    const releaseChildren: Array<() => void> = [];
    try {
      const first = await rig.discover();
      releaseState = rig.server.holdState();
      const stateRequest = rig.server.nextStateRequest();
      const stale = rig.approve(first);
      await stateRequest;
      const oldLauncher = rig.spawner.calls.find(call => !call.args.includes('-G') && !call.args.includes('-N'));
      const oldTunnel = rig.spawner.calls.find(call => call.args.includes('-N'));
      expect(oldLauncher).toBeDefined();
      expect(oldTunnel).toBeDefined();
      releaseChildren.push(holdChildExit(oldLauncher!.child), holdChildExit(oldTunnel!.child));

      await rig.discover();
      releaseState();
      await vi.waitFor(() => expect(oldLauncher!.child.kills.length).toBeGreaterThan(0));
      await vi.waitFor(() => expect(oldTunnel!.child.kills.length).toBeGreaterThan(0));

      const disconnected = await rig.manager.disconnect(PANEL_ID, { targetToken: first.targetToken });
      expect(disconnected.phase).toBe('disconnected');
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();

      for (const release of releaseChildren) release();
      expect(await stale).toMatchObject({ target: 'remote', phase: 'disconnected' });
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ target: 'remote', phase: 'disconnected' });
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      await vi.waitFor(() => expect(oldLauncher!.child.hasExited).toBe(true));
      await vi.waitFor(() => expect(oldTunnel!.child.hasExited).toBe(true));
    } finally {
      releaseState?.();
      for (const release of releaseChildren) release();
      await rig.close();
    }
  });
});
