import { describe, expect, it, vi } from 'vitest';
import {
  MAX_MANAGED_TOKENS,
  ManagedTokenStore,
  managedCodeForDiscoveryReason,
  managedCodeForRevalidationReason,
  managedCodeForSshError
} from '../../plugin/src/managed-connection.js';
import { ManagedSshError } from '../../plugin/src/managed-ssh.js';
import type { ManagedTargetReason } from '../../plugin/src/managed-target.js';
import {
  ALIAS,
  ENV_ID,
  PANEL_ID,
  PAYLOAD,
  PROJECT_ROOT,
  RUNTIME_INSTANCE_ID,
  SSH_TARGET_ID,
  TOKEN,
  WORKSPACE_ID,
  answerPreflight,
  bindLine,
  createCli,
  createManagedRig,
  createSpawner,
  discoverConfirm,
  fakeHost,
  launchLine,
  makeManager,
  makeWorld,
  standardSpawner,
  startRemoteServer,
  workspaceRow
} from './managed-rig.js';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolvePromise: () => void = () => {};
  const promise = new Promise<void>(resolve => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function twoRuntimeWorld(overrides: Partial<ReturnType<typeof makeWorld>> = {}): ReturnType<typeof makeWorld> {
  return makeWorld({
    localWorktrees: [],
    pairedWorktrees: [{ id: 'ws-u', hostId: 'local', path: '/srv/paired' }],
    hosts: [
      { kind: 'local', id: 'local', name: 'this machine' },
      { kind: 'ssh', id: SSH_TARGET_ID, name: ALIAS, connected: true },
      { kind: 'ssh', id: 'host-2', name: 'other-box', connected: true },
      { kind: 'environment', id: ENV_ID, name: 'build-runtime' },
      { kind: 'environment', id: 'env-2', name: 'preview-runtime' }
    ],
    environments: [
      {
        id: ENV_ID,
        name: 'build-runtime',
        runtimeId: RUNTIME_INSTANCE_ID,
        orcadDeployment: { kind: 'ssh', sshTargetId: SSH_TARGET_ID, sshTargetGeneration: 2 }
      },
      {
        id: 'env-2',
        name: 'preview-runtime',
        runtimeId: RUNTIME_INSTANCE_ID,
        orcadDeployment: { kind: 'ssh', sshTargetId: 'host-2', sshTargetGeneration: 2 }
      }
    ],
    ...overrides
  });
}

describe('managed token store', () => {
  it('bounds, expires and scopes choices and candidates', () => {
    const store = new ManagedTokenStore({ maxEntries: 2, ttlMs: 1000 });
    const choice = store.issueChoices('p1', 't1', 'ws-a', [{ environmentId: 'env-1', name: 'one' }], 0);
    expect(choice).toHaveLength(1);
    expect(choice![0]!.label).toBe('one');
    expect(JSON.stringify(choice)).not.toContain('env-1');
    const candidateA = store.issueCandidate('p1', 't1', 'ws-a', { workspaceId: 'ws-a' } as never, 0);
    expect(store.lookupCandidate('p2', 't1', candidateA, 1)).toBeNull();
    expect(store.lookupCandidate('p1', 't2', candidateA, 1)).toBeNull();
    const candidateB = store.issueCandidate('p2', 't2', 'ws-b', { workspaceId: 'ws-b' } as never, 2);
    // Oldest entry (the p1 choice) is evicted once the capacity is exceeded.
    expect(store.lookupChoice('p1', 't1', choice![0]!.choiceToken, 3)).toBeNull();
    expect(store.lookupCandidate('p1', 't1', candidateA, 3)).not.toBeNull();
    expect(store.lookupCandidate('p2', 't2', candidateB, 3)).not.toBeNull();
    expect(store.lookupCandidate('p1', 't1', candidateA, 1003)).toBeNull();
    expect(store.lookupCandidate('p2', 't2', candidateB, 1003)).toBeNull();
    expect(MAX_MANAGED_TOKENS).toBeGreaterThanOrEqual(16);
  });

  it('reuses choices only within the active selection list and rejects oversized choice sets', () => {
    const store = new ManagedTokenStore({ ttlMs: 1000 });
    const issued = store.issueChoices(
      'p1',
      't1',
      'ws-a',
      [
        { environmentId: 'env-1', name: 'one' },
        { environmentId: 'env-2', name: 'two' }
      ],
      0
    );
    expect(issued).toHaveLength(2);
    // Re-inspection reuses an unexpired choice without consuming or extending its lifetime.
    expect(store.lookupChoice('p1', 't1', issued![0]!.choiceToken, 100)).toMatchObject({ environmentId: 'env-1' });
    expect(store.lookupChoice('p1', 't1', issued![0]!.choiceToken, 100)).toMatchObject({ environmentId: 'env-1' });
    expect(store.lookupChoice('p2', 't1', issued![0]!.choiceToken, 100)).toBeNull();
    expect(store.lookupChoice('p1', 't2', issued![0]!.choiceToken, 100)).toBeNull();
    expect(store.lookupChoice('p1', 't1', issued![0]!.choiceToken, 1000)).toBeNull();

    // A new selection list replaces the earlier choices.
    const next = store.issueChoices('p1', 't1', 'ws-a', [{ environmentId: 'env-3', name: 'three' }], 200);
    expect(store.lookupChoice('p1', 't1', issued![0]!.choiceToken, 201)).toBeNull();
    expect(store.lookupChoice('p1', 't1', next![0]!.choiceToken, 201)).toMatchObject({ environmentId: 'env-3' });

    const many = Array.from({ length: 17 }, (_, index) => ({ environmentId: `env-${index}`, name: `n${index}` }));
    expect(store.issueChoices('p1', 't1', 'ws-a', many)).toBeNull();
  });

  it('replaces candidates while keeping the active list and scopes target invalidation', () => {
    const store = new ManagedTokenStore({ ttlMs: 1000 });
    const issued = store.issueChoices(
      'p1',
      't1',
      'ws-a',
      [
        { environmentId: 'env-1', name: 'one' },
        { environmentId: 'env-2', name: 'two' }
      ],
      0
    );
    const first = store.issueCandidate('p1', 't1', 'ws-a', { workspaceId: 'ws-a' } as never, 1);
    const second = store.issueCandidate('p1', 't1', 'ws-a', { workspaceId: 'ws-a' } as never, 2);
    expect(store.lookupCandidate('p1', 't1', first, 3)).toBeNull();
    expect(store.lookupCandidate('p1', 't1', second, 3)).not.toBeNull();
    expect(store.lookupChoice('p1', 't1', issued![1]!.choiceToken, 3)).not.toBeNull();

    // Starting another selection drops confirmations but keeps the list inspectable.
    store.invalidateCandidates('p1', 't1');
    expect(store.lookupCandidate('p1', 't1', second, 4)).toBeNull();
    expect(store.lookupChoice('p1', 't1', issued![1]!.choiceToken, 4)).not.toBeNull();

    const other = store.issueChoices('p1', 't2', 'ws-b', [{ environmentId: 'env-9', name: 'nine' }], 5);
    store.invalidateTargetToken('p1', 't2');
    expect(store.lookupChoice('p1', 't2', other![0]!.choiceToken, 6)).toBeNull();
    expect(store.lookupChoice('p1', 't1', issued![1]!.choiceToken, 6)).not.toBeNull();
    store.invalidateTargetToken('p1', 't1');
    expect(store.lookupChoice('p1', 't1', issued![1]!.choiceToken, 7)).toBeNull();
  });

  it('maps sanitized managed error codes', () => {
    expect(managedCodeForSshError(new ManagedSshError('cancelled'))).toBe('cancelled');
    expect(managedCodeForSshError(new ManagedSshError('node_required'))).toBe('managed_node_required');
    expect(managedCodeForSshError(new ManagedSshError('node_incompatible'))).toBe('managed_node_incompatible');
    expect(managedCodeForSshError(new ManagedSshError('node_runtime_invalid'))).toBe(
      'managed_node_runtime_invalid'
    );
    expect(managedCodeForSshError(new ManagedSshError('launch_timeout'))).toBe('managed_timeout');
    expect(managedCodeForSshError(new ManagedSshError('tunnel_timeout'))).toBe('managed_timeout');
    expect(managedCodeForSshError(new ManagedSshError('tunnel_failed'))).toBe('managed_tunnel_failed');
    expect(managedCodeForSshError(new ManagedSshError('invalid_destination'))).toBe('managed_invalid_alias');
    expect(managedCodeForSshError(new ManagedSshError('destination_not_mapped'))).toBe('managed_invalid_alias');
    expect(managedCodeForSshError(new ManagedSshError('unsafe_ssh_config'))).toBe('managed_invalid_alias');
    expect(managedCodeForSshError(new ManagedSshError('launch_failed'))).toBe('managed_start_failed');
    expect(managedCodeForSshError(new Error('unknown'))).toBe('managed_start_failed');
    expect(managedCodeForDiscoveryReason('cli_aborted' as ManagedTargetReason)).toBe('cancelled');
    expect(managedCodeForDiscoveryReason('cli_unavailable' as ManagedTargetReason)).toBe('managed_unavailable');
    expect(managedCodeForDiscoveryReason('worktree_missing' as ManagedTargetReason)).toBe('managed_no_match');
    expect(managedCodeForDiscoveryReason('worktree_mismatch' as ManagedTargetReason)).toBe(
      'managed_target_changed'
    );
    expect(managedCodeForRevalidationReason('worktree_mismatch' as ManagedTargetReason)).toBe(
      'managed_target_changed'
    );
    expect(managedCodeForRevalidationReason('cli_timeout' as ManagedTargetReason)).toBe('managed_unavailable');
  });

  it('looks up a prior confirmation and the exact active environment choice only within scope', () => {
    const binding = {
      workspaceId: 'ws-a',
      discovery: 'desktop-unlisted',
      workspaceHostId: 'runtime:env-1',
      runtimeId: 'env-1',
      runtimeInstanceId: 'runtime-1',
      deploymentGeneration: 2,
      runtimeName: 'runtime',
      runtimeQuery: 'paired',
      sshTargetId: 'host-1',
      sshTargetName: 'box',
      projectPath: '/srv/a',
      requiresConfirmation: true
    };
    const store = new ManagedTokenStore({ ttlMs: 1000 });
    store.issueCandidate('p1', 't1', 'ws-a', binding as never, 0);
    expect(store.lookupConfirmation('p1', 't1', 'ws-a', 1)?.binding).toEqual(binding);
    expect(store.lookupConfirmation('p2', 't1', 'ws-a', 1)).toBeNull();
    expect(store.lookupConfirmation('p1', 't2', 'ws-a', 1)).toBeNull();
    expect(store.lookupConfirmation('p1', 't1', 'ws-b', 1)).toBeNull();
    const choices = store.issueChoices(
      'p1',
      't1',
      'ws-a',
      [
        { environmentId: 'env-1', name: 'same name' },
        { environmentId: 'env-2', name: 'same name' }
      ],
      2
    );
    // A fresh selection list replaces the earlier confirmation and gets new choice tokens.
    expect(store.lookupConfirmation('p1', 't1', 'ws-a', 3)).toBeNull();
    expect(store.choiceTokenForEnvironment('p1', 't1', 'ws-a', 'env-2', 3)).toBe(choices![1]!.choiceToken);
    expect(store.choiceTokenForEnvironment('p1', 't1', 'ws-a', 'env-1', 3)).toBe(choices![0]!.choiceToken);
    expect(store.choiceTokenForEnvironment('p1', 't1', 'ws-a', 'missing', 3)).toBeNull();
    expect(store.choiceTokenForEnvironment('p2', 't1', 'ws-a', 'env-2', 3)).toBeNull();
    expect(store.choiceTokenForEnvironment('p1', 't2', 'ws-a', 'env-2', 3)).toBeNull();
    expect(store.choiceTokenForEnvironment('p1', 't1', 'ws-b', 'env-2', 3)).toBeNull();

    const expiring = new ManagedTokenStore({ ttlMs: 1000 });
    expiring.issueCandidate('p1', 't1', 'ws-a', binding as never, 0);
    expect(expiring.lookupConfirmation('p1', 't1', 'ws-a', 999)).not.toBeNull();
    expect(expiring.lookupConfirmation('p1', 't1', 'ws-a', 1000)).toBeNull();
    const expiringChoices = expiring.issueChoices(
      'p1',
      't1',
      'ws-a',
      [{ environmentId: 'env-1', name: 'one' }],
      0
    );
    expect(expiring.choiceTokenForEnvironment('p1', 't1', 'ws-a', 'env-1', 999)).toBe(
      expiringChoices![0]!.choiceToken
    );
    expect(expiring.choiceTokenForEnvironment('p1', 't1', 'ws-a', 'env-1', 1000)).toBeNull();
  });
});

describe('managed SSH connections', () => {
  it('shares one binding check across a list transition and avoids CLI probes on stable pinned reads', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const spawner = standardSpawner(PROJECT_ROOT, server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    const gate = deferred();
    const started = deferred();
    try {
      const confirmation = await discoverConfirm(manager);
      await manager.managedConnect(PANEL_ID, { ...confirmation, approved: true });
      const initial = manager.lookup(WORKSPACE_ID)!;
      fixture.state.workspaces = [];
      cli.requests.length = 0;
      world.onRun = async () => {
        started.resolve();
        await gate.promise;
      };
      const firstUse = manager.use(WORKSPACE_ID);
      await started.promise;
      expect(manager.lookup(WORKSPACE_ID)).toBeNull();
      const remount = manager.status('another-panel');
      const pinned = manager.status('pinned-panel', WORKSPACE_ID);
      const burst = Promise.all(Array.from({ length: 32 }, () => manager.use(WORKSPACE_ID)));
      gate.resolve();
      expect((await firstUse)?.status).toBe('active');
      expect((await remount).phase).toBe('connected');
      expect((await pinned).phase).toBe('connected');
      expect((await burst).every(use => use?.status === 'active')).toBe(true);
      expect(cli.requests).toHaveLength(3);
      for (let index = 0; index < 100; index++) {
        const use = await manager.use(WORKSPACE_ID);
        expect(use?.status === 'active' && use.lookup.client === initial.client).toBe(true);
      }
      expect(cli.requests).toHaveLength(3);
      fixture.state.workspaces = [workspaceRow()];
      expect((await manager.use(WORKSPACE_ID))?.status).toBe('active');
      expect(cli.requests).toHaveLength(6);
      expect(manager.lookup(WORKSPACE_ID)?.connectionId).toBe(initial.connectionId);
      expect(spawner.calls).toHaveLength(3);
      expect(await manager.disconnect(PANEL_ID, { targetToken: confirmation.targetToken })).toMatchObject({
        phase: 'disconnected'
      });
    } finally {
      gate.resolve();
      await manager.closeAll();
      await server.close();
    }
  });

  it.each(['runtime', 'generation', 'worktree', 'host', 'local'] as const)(
    'tears down an unlisted session on %s drift without opening another tunnel',
    async drift => {
      const server = await startRemoteServer(PROJECT_ROOT);
      const world = makeWorld();
      const cli = createCli(world);
      const fixture = fakeHost(WORKSPACE_ID, []);
      const spawner = standardSpawner(PROJECT_ROOT, server.port);
      const manager = makeManager(fixture, cli.cli, spawner.spawn);
      try {
        const confirmation = await discoverConfirm(manager);
        await manager.managedConnect(PANEL_ID, { ...confirmation, approved: true });
        expect(manager.activeCount()).toBe(1);
        fixture.state.workspaces = [workspaceRow()];
        if (drift === 'runtime') world.environments[0]!.runtimeId = 'new-instance';
        if (drift === 'generation') {
          world.environments[0]!.orcadDeployment = {
            kind: 'ssh',
            sshTargetId: SSH_TARGET_ID,
            sshTargetGeneration: 3
          };
        }
        if (drift === 'worktree') world.localWorktrees[0]!.path = '/srv/moved';
        if (drift === 'host') fixture.state.workspaces[0]!.hostId = 'ssh:other';
        if (drift === 'local') fixture.state.workspaces[0]!.hostId = 'local';
        expect(await manager.use(WORKSPACE_ID)).toEqual({ status: 'inactive', code: 'target_changed' });
        expect(manager.activeCount()).toBe(0);
        expect(manager.lookup(WORKSPACE_ID)).toBeNull();
        expect(spawner.calls).toHaveLength(3);
        await vi.waitFor(() => expect(spawner.calls.every(call => call.child.hasExited)).toBe(true));
      } finally {
        await manager.closeAll();
        await server.close();
      }
    }
  );

  it('requires a fresh proof on return and rejects a new deployment even with unchanged desktop rows', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const spawner = standardSpawner(PROJECT_ROOT, server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const confirmation = await discoverConfirm(manager);
      await manager.managedConnect(PANEL_ID, { ...confirmation, approved: true });
      const connectionId = manager.lookup(WORKSPACE_ID)!.connectionId;
      manager.noteFocus('ws-b');
      manager.noteFocus(WORKSPACE_ID);
      world.onRun = () => {
        throw new Error('CLI temporarily offline');
      };
      expect(await manager.use(WORKSPACE_ID)).toEqual({ status: 'inactive', code: 'workspace_unavailable' });
      expect(manager.activeCount()).toBe(1);
      expect(manager.isCurrent(WORKSPACE_ID, connectionId)).toBe(false);
      world.onRun = undefined;
      expect((await manager.use(WORKSPACE_ID))?.status).toBe('active');
      expect(manager.isCurrent(WORKSPACE_ID, connectionId)).toBe(true);
      world.environments[0]!.orcadDeployment = { kind: 'ssh', sshTargetId: SSH_TARGET_ID, sshTargetGeneration: 3 };
      expect(await manager.status(PANEL_ID)).toMatchObject({ phase: 'retry', code: 'target_changed' });
      expect(manager.activeCount()).toBe(0);
      expect(spawner.calls).toHaveLength(3);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it.each(['disconnect', 'remove', 'deactivate'] as const)(
    'cancels a pending proof on %s and ignores its late result',
    async action => {
      const rig = await createManagedRig();
      const gate = deferred();
      const started = deferred();
      try {
        const first = await rig.connect();
        const old = rig.manager.lookup(WORKSPACE_ID)!;
        rig.world.onRun = async () => {
          started.resolve();
          await gate.promise;
        };
        const checking = rig.manager.status('checking');
        await started.promise;
        const signal = rig.cli.options.at(-1)?.signal;
        if (action === 'disconnect') await rig.manager.disconnect(PANEL_ID, { targetToken: first.targetToken });
        if (action === 'remove') rig.manager.forgetWorkspace(WORKSPACE_ID);
        if (action === 'deactivate') await rig.manager.closeAll(true);
        expect(signal?.aborted).toBe(true);
        expect(rig.manager.activeCount()).toBe(0);
        if (action !== 'deactivate') {
          rig.world.onRun = undefined;
          expect((await rig.connect()).phase).toBe('connected');
          expect(rig.manager.lookup(WORKSPACE_ID)?.connectionId).not.toBe(old.connectionId);
          expect(await rig.manager.disconnect(PANEL_ID, { targetToken: first.targetToken })).toMatchObject({
            code: 'target_changed'
          });
        }
        gate.resolve();
        expect(await checking).toMatchObject({ target: 'none', code: 'cancelled' });
        expect(rig.manager.isCurrent(WORKSPACE_ID, old.connectionId)).toBe(false);
        expect(rig.manager.activeCount()).toBe(action === 'deactivate' ? 0 : 1);
      } finally {
        gate.resolve();
        await rig.close();
      }
    }
  );

  it('does not publish a stale environment if focus moves while a remount verifies its binding', async () => {
    const rig = await createManagedRig({ rows: [workspaceRow(), workspaceRow({ id: 'ws-b' })] });
    const started = deferred();
    const gate = deferred();
    try {
      await rig.connect();
      const original = rig.manager.lookup(WORKSPACE_ID)!;
      rig.world.onRun = async () => {
        started.resolve();
        await gate.promise;
      };
      const remount = rig.manager.status('fresh-panel');
      await started.promise;
      rig.fixture.state.activeWorkspaceId = 'ws-b';
      gate.resolve();
      const stale = await remount;
      expect(stale).toMatchObject({ target: 'none', code: 'cancelled' });
      expect(stale.environment).toBeUndefined();
      expect(stale.targetToken).toBeUndefined();
      expect((await rig.manager.status('fresh-panel')).phase).toBe('idle');
      expect(rig.manager.lookup(WORKSPACE_ID)?.client).toBe(original.client);
      expect(rig.manager.lookup('ws-b')).toBeNull();
      expect(rig.spawner.calls).toHaveLength(3);
    } finally {
      gate.resolve();
      await rig.close();
    }
  });

  it('ignores a delayed desktop row from before a same-id reconnect', async () => {
    const rig = await createManagedRig();
    const gate = deferred();
    try {
      const first = await rig.connect();
      vi.spyOn(rig.fixture.host.host, 'call').mockImplementationOnce(async () => {
        await gate.promise;
        return { workspaces: [workspaceRow()], truncated: false };
      });
      const stale = rig.manager.status('old-panel', WORKSPACE_ID);
      await rig.manager.disconnect(PANEL_ID, { targetToken: first.targetToken });
      rig.fixture.state.workspaces[0]!.hostId = 'ssh:new-host';
      expect((await rig.connect()).phase).toBe('connected');
      const current = rig.manager.lookup(WORKSPACE_ID)!;
      gate.resolve();
      expect(await stale).toMatchObject({ target: 'none', code: 'cancelled' });
      expect(rig.manager.lookup(WORKSPACE_ID)?.client).toBe(current.client);
      expect(rig.activeCounts).toEqual([1, 0, 1]);
    } finally {
      gate.resolve();
      await rig.close();
    }
  });

  it('does not retire a background session while a pinned request is awaiting proof', async () => {
    const rig = await createManagedRig();
    const gate = deferred();
    const started = deferred();
    try {
      await rig.connect();
      await vi.waitFor(() => expect(rig.server.openStreams()).toBe(1));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      rig.manager.noteFocus('ws-b');
      rig.manager.noteFocus(WORKSPACE_ID);
      rig.manager.noteFocus('ws-b');
      rig.world.onRun = async () => {
        started.resolve();
        await gate.promise;
      };
      const request = rig.manager.use(WORKSPACE_ID);
      await started.promise;
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
      expect(rig.manager.activeCount()).toBe(1);
      gate.resolve();
      expect((await request)?.status).toBe('active');
      expect(vi.getTimerCount()).toBe(0);
      rig.manager.noteFocus(WORKSPACE_ID);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      gate.resolve();
      vi.useRealTimers();
      await rig.close();
    }
  });

  it('discovers, confirms and connects a listed workspace without exposing metadata or starting SSH early', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const changes: Array<{ workspaceId: string; connected: boolean }> = [];
    const spawner = standardSpawner(PROJECT_ROOT, server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn, { changes });
    try {
      const status = await manager.status(PANEL_ID);
      expect(status).toMatchObject({ target: 'remote', phase: 'idle', canConnect: true });
      expect(typeof status.targetToken).toBe('string');
      expect(spawner.calls).toHaveLength(0);
      expect(server.requests).toEqual([]);

      const discovered = await manager.managedDiscover(PANEL_ID, { targetToken: status.targetToken! });
      expect(discovered).toEqual({
        kind: 'confirm',
        candidateToken: expect.any(String),
        environment: 'build-runtime · build-box'
      });
      expect(Object.keys(discovered).sort()).toEqual(['candidateToken', 'environment', 'kind']);
      const serialized = JSON.stringify(discovered);
      for (const secret of [
        WORKSPACE_ID,
        ENV_ID,
        SSH_TARGET_ID,
        `ssh:${SSH_TARGET_ID}`,
        RUNTIME_INSTANCE_ID,
        PROJECT_ROOT,
        'projectPath',
        'suggestedAlias'
      ]) {
        expect(serialized).not.toContain(secret);
      }
      expect(spawner.calls).toHaveLength(0);
      expect(server.requests).toEqual([]);
      expect(
        cli.requests.some(request => request.command === 'worktree list' && request.scope.kind === 'paired')
      ).toBe(false);

      // Another panel cannot use the target or candidate tokens.
      const otherPanel = await manager.managedDiscover('panel-2', { targetToken: status.targetToken! });
      expect(otherPanel).toEqual({ kind: 'error', code: 'managed_target_changed' });
      if (discovered.kind !== 'confirm') throw new Error('expected confirm');
      const stolen = await manager.managedConnect('panel-2', {
        targetToken: status.targetToken!,
        candidateToken: discovered.candidateToken,
        approved: true
      });
      expect(stolen).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);

      const connected = await manager.managedConnect(PANEL_ID, {
        targetToken: status.targetToken!,
        candidateToken: discovered.candidateToken,
        approved: true
      });
      expect(connected).toMatchObject({
        target: 'remote',
        phase: 'connected',
        canConnect: false,
        canDisconnect: true,
        environment: 'build-runtime · build-box'
      });
      expect(typeof connected.targetToken).toBe('string');
      const statusJson = JSON.stringify(connected);
      expect(statusJson).toContain('build-runtime · build-box');
      for (const secret of [
        WORKSPACE_ID,
        PROJECT_ROOT,
        '10.0.0.1',
        TOKEN,
        `127.0.0.1:${server.port}`,
        ENV_ID,
        SSH_TARGET_ID,
        'ssh:',
        'projectPath'
      ]) {
        expect(statusJson).not.toContain(secret);
      }

      expect(spawner.calls).toHaveLength(3);
      const [preflight, launcher, tunnel] = spawner.calls;
      expect(preflight!.args[0]).toBe('-v');
      expect(preflight!.args).toContain('-G');
      expect(preflight!.args[preflight!.args.length - 1]).toBe(ALIAS);
      expect(preflight!.args).not.toContain('texpane-probe');
      expect(launcher!.command).toBe('ssh');
      expect(launcher!.options.shell).toBe(false);
      expect(launcher!.args).toContain(ALIAS);
      expect(launcher!.args.some(arg => arg.includes(PROJECT_ROOT))).toBe(true);
      expect(launcher!.child.stdinText).toContain(PAYLOAD.toString('utf8'));
      expect(tunnel!.args).toContain('-N');
      expect(tunnel!.args).toContain(`127.0.0.1:${server.port}:127.0.0.1:${server.port}`);
      expect(tunnel!.args).toContain(ALIAS);

      expect(manager.lookup(WORKSPACE_ID)).toMatchObject({
        workspaceId: WORKSPACE_ID,
        hostId: `ssh:${SSH_TARGET_ID}`,
        projectRoot: PROJECT_ROOT,
        panelId: PANEL_ID,
        identity: {
          origin: `http://127.0.0.1:${server.port}`,
          projectRoot: PROJECT_ROOT,
          projectName: 'paper'
        }
      });
      expect(server.requests[0]).toEqual({ url: '/api/health', auth: undefined });
      expect(server.requests[1]).toEqual({ url: '/api/state', auth: `Bearer ${TOKEN}` });
      expect(server.requests.every(request => !request.url.includes(TOKEN))).toBe(true);
      expect(changes).toContainEqual({ workspaceId: WORKSPACE_ID, connected: true });

      // Project requests validate the pinned workspace without invoking the Orca CLI again.
      const cliCalls = cli.requests.length;
      expect(await manager.use(WORKSPACE_ID)).toMatchObject({ status: 'active' });
      expect(await manager.use(WORKSPACE_ID)).toMatchObject({ status: 'active' });
      expect(cli.requests).toHaveLength(cliCalls);

      const disconnected = await manager.disconnect(PANEL_ID, { targetToken: connected.targetToken });
      expect(disconnected).toMatchObject({
        target: 'remote',
        phase: 'disconnected',
        canConnect: true,
        canDisconnect: false
      });
      expect(manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(launcher!.child.hasExited).toBe(true);
      expect(tunnel!.child.hasExited).toBe(true);
      expect(changes).toContainEqual({ workspaceId: WORKSPACE_ID, connected: false });
      await vi.waitFor(() => expect(server.openStreams()).toBe(0));
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('uses the selected paired runtime only after explicit selection for an unlisted workspace', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = makeWorld({
      localWorktrees: [],
      pairedWorktrees: [{ id: 'ws-u', hostId: 'local', path: '/srv/paired' }]
    });
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      expect(status).toMatchObject({ target: 'remote', phase: 'idle', canConnect: true });
      const first = await manager.managedDiscover(PANEL_ID, { targetToken: status.targetToken! });
      expect(first.kind).toBe('choose');
      if (first.kind !== 'choose') throw new Error('expected choose');
      expect(first.choices).toHaveLength(1);
      expect(first.choices[0]!.label).toBe('build-runtime · build-box');
      const serialized = JSON.stringify(first);
      for (const secret of [ENV_ID, RUNTIME_INSTANCE_ID, 'ws-u', '/srv/paired']) {
        expect(serialized).not.toContain(secret);
      }
      // Listing never queries the paired host.
      expect(
        cli.requests.some(request => request.command === 'worktree list' && request.scope.kind === 'paired')
      ).toBe(false);
      expect(spawner.calls).toHaveLength(0);

      const selected = await manager.managedDiscover(PANEL_ID, {
        targetToken: status.targetToken!,
        choiceToken: first.choices[0]!.choiceToken
      });
      expect(selected).toEqual({
        kind: 'confirm',
        candidateToken: expect.any(String),
        environment: 'build-runtime · build-box'
      });
      expect(JSON.stringify(selected)).not.toContain(ENV_ID);
      const pairedQueries = cli.requests.filter(
        request => request.command === 'worktree list' && request.scope.kind === 'paired'
      );
      expect(pairedQueries).toHaveLength(1);
      expect(pairedQueries[0]!.scope).toEqual({ kind: 'paired', environmentId: ENV_ID });

      // The same unexpired choice may be inspected again from the active list.
      const reinspected = await manager.managedDiscover(PANEL_ID, {
        targetToken: status.targetToken!,
        choiceToken: first.choices[0]!.choiceToken
      });
      expect(reinspected).toMatchObject({
        kind: 'confirm',
        environment: 'build-runtime · build-box'
      });

      // The confirmation from the first selection was invalidated by the new selection.
      expect(selected.kind).toBe('confirm');
      if (selected.kind !== 'confirm') throw new Error('expected confirm');
      const replayConnect = await manager.managedConnect(PANEL_ID, {
        targetToken: status.targetToken!,
        candidateToken: selected.candidateToken,
        approved: true
      });
      expect(replayConnect).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);

      const fresh = await manager.managedDiscover(PANEL_ID, { targetToken: status.targetToken! });
      if (fresh.kind !== 'choose') throw new Error('expected choose');
      const confirmed = await manager.managedDiscover(PANEL_ID, {
        targetToken: status.targetToken!,
        choiceToken: fresh.choices[0]!.choiceToken
      });
      if (confirmed.kind !== 'confirm') throw new Error('expected confirm');
      const pairedBeforeConnect = cli.requests.filter(
        request => request.command === 'worktree list' && request.scope.kind === 'paired'
      ).length;
      const connected = await manager.managedConnect(PANEL_ID, {
        targetToken: status.targetToken!,
        candidateToken: confirmed.candidateToken,
        approved: true
      });
      expect(connected).toMatchObject({ target: 'remote', phase: 'connected' });
      // Revalidation queries the exact selected runtime again before SSH.
      expect(
        cli.requests.filter(request => request.command === 'worktree list' && request.scope.kind === 'paired')
          .length
      ).toBe(pairedBeforeConnect + 1);
      expect(manager.lookup('ws-u')).toMatchObject({
        workspaceId: 'ws-u',
        hostId: null,
        projectRoot: '/srv/paired'
      });
      const original = manager.lookup('ws-u')!;
      const beforeBurst = cli.requests.length;
      for (let index = 0; index < 100; index++) {
        expect((await manager.use('ws-u'))?.status).toBe('active');
      }
      expect(cli.requests).toHaveLength(beforeBurst);
      fixture.state.workspaces = [workspaceRow({ id: 'ws-u', hostId: `runtime:${ENV_ID}`, path: '/srv/paired' })];
      expect((await manager.status('listed')).phase).toBe('connected');
      expect(manager.lookup('ws-u')?.client).toBe(original.client);
      expect(cli.requests).toHaveLength(beforeBurst + 3);
      fixture.state.workspaces = [];
      expect((await manager.use('ws-u'))?.status).toBe('active');
      expect(cli.requests).toHaveLength(beforeBurst + 7);
      expect(manager.lookup('ws-u')?.connectionId).toBe(original.connectionId);
      expect(spawner.calls).toHaveLength(3);
      expect(await manager.disconnect(PANEL_ID, { targetToken: connected.targetToken })).toMatchObject({
        phase: 'disconnected'
      });
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('fails closed when the verified destination is not an explicit OpenSSH host mapping', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const cases: Array<{ name: string; stderr: (destination: string) => string }> = [
      { name: 'absent config', stderr: () => '' },
      {
        name: 'wildcard-only config',
        stderr: () => 'debug1: /etc/ssh/ssh_config line 1: Applying options for *\n'
      },
      {
        name: 'pattern-only config',
        stderr: () => 'debug1: /etc/ssh/ssh_config line 1: Applying options for local??\n'
      }
    ];
    try {
      for (const testCase of cases) {
        const spawner = createSpawner(call => {
          if (call.args.includes('-G')) {
            const destination = call.args[call.args.length - 1] ?? '';
            call.child.stdout.end(
              `host ${destination}\nhostname ${destination}\nbatchmode yes\nexitonforwardfailure yes\n`
            );
            call.child.stderr.end(testCase.stderr(destination));
            call.child.exit(0);
          } else if (call.args.includes('-N')) {
            call.child.stderr.write(bindLine(server.port));
          } else {
            call.child.stdout.write(launchLine(PROJECT_ROOT, server.port));
          }
        });
        const manager = makeManager(fixture, cli.cli, spawner.spawn);
        try {
          const { targetToken, candidateToken } = await discoverConfirm(manager);
          const failed = await manager.managedConnect(PANEL_ID, {
            targetToken,
            candidateToken,
            approved: true
          });
          expect(failed, testCase.name).toMatchObject({ phase: 'retry', code: 'managed_invalid_alias' });
          expect(spawner.calls, testCase.name).toHaveLength(1);
          expect(spawner.calls[0]!.args[0], testCase.name).toBe('-v');
          expect(spawner.calls[0]!.args.includes('-G'), testCase.name).toBe(true);
          expect(manager.lookup(WORKSPACE_ID), testCase.name).toBeNull();
          const serialized = JSON.stringify(failed);
          expect(serialized, testCase.name).not.toContain(ALIAS);
          expect(serialized, testCase.name).not.toContain(PROJECT_ROOT);
          expect(serialized, testCase.name).not.toContain('ssh');
        } finally {
          await manager.closeAll();
        }
      }
    } finally {
      await server.close();
    }
  });

  it('fails closed when the verified SSH target name becomes unsafe or ambiguous before launch', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const spawner = standardSpawner(PROJECT_ROOT, server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    const originalHosts = world.hosts.map(host => ({ ...host }));
    try {
      for (const changedHosts of [
        originalHosts.map(host => (host.kind === 'ssh' ? { ...host, name: 'bad alias;rm -rf' } : host)),
        [...originalHosts, { kind: 'ssh', id: 'host-2', name: ALIAS, connected: true }]
      ]) {
        world.hosts = originalHosts.map(host => ({ ...host }));
        const { targetToken, candidateToken } = await discoverConfirm(manager);
        world.hosts = changedHosts;
        const failed = await manager.managedConnect(PANEL_ID, {
          targetToken,
          candidateToken,
          approved: true
        });
        expect(failed).toMatchObject({ phase: 'retry', code: 'managed_invalid_alias' });
        expect(spawner.calls).toHaveLength(0);
        expect(manager.lookup(WORKSPACE_ID)).toBeNull();
      }
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('rejects arbitrary destinations, stale focus and changed bindings before starting SSH', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const spawner = standardSpawner(PROJECT_ROOT, server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const discovered = await manager.managedDiscover(PANEL_ID, { targetToken: status.targetToken! });
      if (discovered.kind !== 'confirm') throw new Error('expected confirm');
      // No request-supplied destination or alias override is accepted, even from the approving panel.
      const aliasOverride = await manager.managedConnect(PANEL_ID, {
        targetToken: status.targetToken!,
        candidateToken: discovered.candidateToken,
        sshAlias: 'other-box',
        approved: true
      } as never);
      expect(aliasOverride).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_unavailable' });
      const destinationOverride = await manager.managedConnect(PANEL_ID, {
        targetToken: status.targetToken!,
        candidateToken: discovered.candidateToken,
        destination: 'other-box',
        approved: true
      } as never);
      expect(destinationOverride).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_unavailable' });
      const notApproved = await manager.managedConnect(PANEL_ID, {
        targetToken: status.targetToken!,
        candidateToken: discovered.candidateToken,
        approved: false as never
      });
      expect(notApproved).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_unavailable' });
      expect(spawner.calls).toHaveLength(0);

      // Focus switch after discovery invalidates the candidate.
      fixture.state.activeWorkspaceId = 'ws-other';
      const focusChanged = await manager.managedConnect(PANEL_ID, {
        targetToken: status.targetToken!,
        candidateToken: discovered.candidateToken,
        approved: true
      });
      expect(focusChanged).toMatchObject({ phase: 'retry', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);
      expect(manager.lookup(WORKSPACE_ID)).toBeNull();

      // Binding change after discovery fails revalidation before SSH.
      fixture.state.activeWorkspaceId = WORKSPACE_ID;
      const fresh = await discoverConfirm(manager);
      world.localWorktrees = [{ id: WORKSPACE_ID, hostId: `ssh:${SSH_TARGET_ID}`, path: '/srv/changed' }];
      const changed = await manager.managedConnect(PANEL_ID, {
        targetToken: fresh.targetToken,
        candidateToken: fresh.candidateToken,
        approved: true
      });
      expect(changed).toMatchObject({ phase: 'retry', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);
      expect(manager.lookup(WORKSPACE_ID)).toBeNull();

      // Switching the panel to another workspace invalidates the older candidate.
      world.localWorktrees = [{ id: WORKSPACE_ID, hostId: `ssh:${SSH_TARGET_ID}`, path: PROJECT_ROOT }];
      fixture.state.workspaces.push(
        workspaceRow({ id: 'ws-b', path: '/srv/other', hostId: `ssh:${SSH_TARGET_ID}` })
      );
      const forA = await discoverConfirm(manager);
      const statusB = await manager.status(PANEL_ID, 'ws-b');
      const switched = await manager.managedConnect(PANEL_ID, {
        targetToken: forA.targetToken,
        candidateToken: forA.candidateToken,
        approved: true
      });
      expect(switched).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(statusB.target).toBe('remote');
      expect(spawner.calls).toHaveLength(0);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('discards a focus change during SSH startup and closes the transport', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const spawner = createSpawner(call => {
      if (call.args.includes('-G')) {
        answerPreflight(call);
      } else if (call.args.includes('-N')) {
        call.child.stderr.write(bindLine(server.port));
      } else {
        fixture.state.activeWorkspaceId = 'ws-other';
        call.child.stdout.write(launchLine(PROJECT_ROOT, server.port));
      }
    });
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const { targetToken, candidateToken } = await discoverConfirm(manager);
      const result = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken,
        approved: true
      });
      expect(result).toMatchObject({ phase: 'retry', code: 'managed_target_changed' });
      expect(manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(spawner.calls).toHaveLength(3);
      expect(spawner.calls.every(call => call.child.hasExited)).toBe(true);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('discards a focus change during the verified handshake and does not publish', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const changes: Array<{ workspaceId: string; connected: boolean }> = [];
    const spawner = standardSpawner(PROJECT_ROOT, server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn, { changes });
    try {
      const { targetToken, candidateToken } = await discoverConfirm(manager);
      const release = server.holdState();
      const stateRequest = server.nextStateRequest();
      const connecting = manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken,
        approved: true
      });
      await stateRequest;
      fixture.state.activeWorkspaceId = 'ws-other';
      release();
      const result = await connecting;
      expect(result).toMatchObject({ phase: 'retry', code: 'managed_target_changed' });
      expect(manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(changes).toEqual([]);
      expect(spawner.calls.every(call => call.child.hasExited)).toBe(true);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('cancels discovery and startup on request abort while keeping a healthy session after response', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    let blockCli = true;
    const world = makeWorld({
      onRun: async (request, options) => {
        if (request.command === 'environment list' && blockCli) {
          await new Promise<void>(resolve => {
            const done = () => {
              blockCli = false;
              resolve();
            };
            options?.signal?.addEventListener('abort', done, { once: true });
          });
        }
      }
    });
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const spawner = standardSpawner(PROJECT_ROOT, server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const abortController = new AbortController();
      const discovering = manager.managedDiscover(
        PANEL_ID,
        { targetToken: status.targetToken! },
        abortController.signal
      );
      await vi.waitFor(() => expect(cli.requests.length).toBeGreaterThan(0));
      abortController.abort();
      expect(await discovering).toEqual({ kind: 'error', code: 'cancelled' });
      expect(spawner.calls).toHaveLength(0);

      const preAborted = new AbortController();
      preAborted.abort();
      expect(
        await manager.managedDiscover(PANEL_ID, { targetToken: status.targetToken! }, preAborted.signal)
      ).toEqual({ kind: 'error', code: 'cancelled' });

      // Abort during SSH startup cancels the pending child process and invalidates the candidate.
      const pendingSpawner = createSpawner(call => {
        if (call.args.includes('-G')) answerPreflight(call);
      });
      const secondManager = makeManager(fixture, cli.cli, pendingSpawner.spawn);
      try {
        const fresh = await discoverConfirm(secondManager);
        const startupAbort = new AbortController();
        const connecting = secondManager.managedConnect(
          PANEL_ID,
          {
            targetToken: fresh.targetToken,
            candidateToken: fresh.candidateToken,
            approved: true
          },
          startupAbort.signal
        );
        await vi.waitFor(() => expect(pendingSpawner.calls).toHaveLength(2));
        startupAbort.abort();
        expect(await connecting).toMatchObject({ phase: 'retry', code: 'cancelled' });
        expect(secondManager.lookup(WORKSPACE_ID)).toBeNull();
        await vi.waitFor(() => expect(pendingSpawner.calls[1]!.child.hasExited).toBe(true));
        const retried = await secondManager.managedConnect(PANEL_ID, {
          targetToken: fresh.targetToken,
          candidateToken: fresh.candidateToken,
          approved: true
        });
        expect(retried).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
        expect(pendingSpawner.calls).toHaveLength(2);
      } finally {
        await secondManager.closeAll();
      }

      // A request signal abort after the response must not close the healthy managed session.
      const afterResponse = new AbortController();
      const confirmed = await discoverConfirm(manager);
      const connected = await manager.managedConnect(
        PANEL_ID,
        {
          targetToken: confirmed.targetToken,
          candidateToken: confirmed.candidateToken,
          approved: true
        },
        afterResponse.signal
      );
      expect(connected.phase).toBe('connected');
      afterResponse.abort();
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(manager.lookup(WORKSPACE_ID)).not.toBeNull();
      expect(await manager.use(WORKSPACE_ID)).toMatchObject({ status: 'active' });
      expect(spawner.calls.filter(call => !call.args.includes('-G')).every(call => !call.child.hasExited)).toBe(
        true
      );
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('expires candidates and maps launcher, node and tunnel failures', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);

    const expiredSpawner = standardSpawner(PROJECT_ROOT, server.port);
    const expiredManager = makeManager(fixture, cli.cli, expiredSpawner.spawn, { managedTokens: { ttlMs: 15 } });
    try {
      const { targetToken, candidateToken } = await discoverConfirm(expiredManager);
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(
        await expiredManager.managedConnect(PANEL_ID, {
          targetToken,
          candidateToken,
          approved: true
        })
      ).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(expiredSpawner.calls).toHaveLength(0);
    } finally {
      await expiredManager.closeAll();
    }

    const nodeSpawner = createSpawner(call => {
      if (call.args.includes('-G')) answerPreflight(call);
      else call.child.exit(4);
    });
    const nodeManager = makeManager(fixture, cli.cli, nodeSpawner.spawn);
    try {
      const { targetToken, candidateToken } = await discoverConfirm(nodeManager);
      const result = await nodeManager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken,
        approved: true
      });
      expect(result).toMatchObject({ phase: 'retry', code: 'managed_node_required' });
      expect(nodeManager.lookup(WORKSPACE_ID)).toBeNull();
    } finally {
      await nodeManager.closeAll();
    }

    const tunnelSpawner = createSpawner(call => {
      if (call.args.includes('-G')) answerPreflight(call);
      else if (call.args.includes('-N')) call.child.exit(1);
      else call.child.stdout.write(launchLine(PROJECT_ROOT, server.port));
    });
    const tunnelManager = makeManager(fixture, cli.cli, tunnelSpawner.spawn);
    try {
      const { targetToken, candidateToken } = await discoverConfirm(tunnelManager);
      const result = await tunnelManager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken,
        approved: true
      });
      expect(result).toMatchObject({ phase: 'retry', code: 'managed_tunnel_failed' });
      expect(tunnelManager.lookup(WORKSPACE_ID)).toBeNull();
      await vi.waitFor(() => expect(tunnelSpawner.calls.every(call => call.child.hasExited)).toBe(true));
    } finally {
      await tunnelManager.closeAll();
    }

    const mismatchSpawner = createSpawner(call => {
      if (call.args.includes('-G')) answerPreflight(call);
      else if (call.args.includes('-N')) call.child.stderr.write(bindLine(server.port));
      else call.child.stdout.write(launchLine('/srv/other', server.port));
    });
    const mismatchManager = makeManager(fixture, cli.cli, mismatchSpawner.spawn);
    try {
      const { targetToken, candidateToken } = await discoverConfirm(mismatchManager);
      const result = await mismatchManager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken,
        approved: true
      });
      expect(result).toMatchObject({ phase: 'retry', code: 'managed_start_failed' });
      expect(mismatchManager.lookup(WORKSPACE_ID)).toBeNull();
    } finally {
      await mismatchManager.closeAll();
      await server.close();
    }
  });

  it('rejects an unlisted target when no runtime matches and bounds CLI failures', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = makeWorld({ localWorktrees: [], environments: [] });
    world.hosts = world.hosts.filter(host => host.kind !== 'environment');
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      expect(status).toMatchObject({ target: 'remote' });
      expect(await manager.managedDiscover(PANEL_ID, { targetToken: status.targetToken! })).toEqual({
        kind: 'error',
        code: 'managed_no_match'
      });
      expect(spawner.calls).toHaveLength(0);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('invalidates a managed connection on unexpected child exit and ignores late exits after reconnect', async () => {
    const server = await startRemoteServer(PROJECT_ROOT);
    const world = makeWorld();
    const cli = createCli(world);
    const fixture = fakeHost(WORKSPACE_ID, [workspaceRow()]);
    const changes: Array<{ workspaceId: string; connected: boolean }> = [];
    const spawner = standardSpawner(PROJECT_ROOT, server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn, { changes });
    try {
      const first = await discoverConfirm(manager);
      const connected = await manager.managedConnect(PANEL_ID, {
        targetToken: first.targetToken,
        candidateToken: first.candidateToken,
        approved: true
      });
      expect(connected.phase).toBe('connected');
      changes.length = 0;
      spawner.calls[1]!.child.exit(1);
      await vi.waitFor(() => expect(manager.lookup(WORKSPACE_ID)).toBeNull());
      expect(changes).toEqual([{ workspaceId: WORKSPACE_ID, connected: false }]);
      expect(await manager.status(PANEL_ID)).toMatchObject({
        phase: 'retry',
        code: 'unreachable',
        canConnect: true
      });

      const second = await discoverConfirm(manager);
      const reconnected = await manager.managedConnect(PANEL_ID, {
        targetToken: second.targetToken,
        candidateToken: second.candidateToken,
        approved: true
      });
      expect(reconnected.phase).toBe('connected');
      expect(manager.lookup(WORKSPACE_ID)).not.toBeNull();
      const oldTunnel = spawner.calls[2]!.child;
      // Expected teardown of the older generation must not invalidate the newer connection.
      oldTunnel.exit(0);
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(manager.lookup(WORKSPACE_ID)).not.toBeNull();
      expect(spawner.calls[5]!.child.hasExited).toBe(false);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('awaits managed transport teardown on deactivation', async () => {
    const rig = await createManagedRig();
    try {
      expect((await rig.connect()).phase).toBe('connected');
      for (const call of rig.spawner.calls) call.child.killDelayMs = 25;
      await rig.manager.closeAll(true);
      expect(rig.spawner.calls.every(call => call.child.hasExited)).toBe(true);
      expect(rig.manager.lookup(WORKSPACE_ID)).toBeNull();
      expect(await rig.manager.status(PANEL_ID)).toMatchObject({ target: 'none', code: 'cancelled' });
    } finally {
      await rig.close();
    }
  });

  it('reuses active choices across dropdown changes and invalidates earlier confirmations', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      expect(status).toMatchObject({ target: 'remote', phase: 'idle' });
      expect(status.environment).toBeUndefined();
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(list.kind).toBe('choose');
      if (list.kind !== 'choose') throw new Error('expected choose');
      expect(list.choices.map(choice => choice.label)).toEqual([
        'build-runtime · build-box',
        'preview-runtime · other-box'
      ]);
      expect(JSON.stringify(list)).not.toContain(ENV_ID);
      expect(JSON.stringify(list)).not.toContain('env-2');

      const selectA = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[0]!.choiceToken
      });
      expect(selectA).toMatchObject({ kind: 'confirm', environment: 'build-runtime · build-box' });
      const selectB = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[1]!.choiceToken
      });
      expect(selectB).toMatchObject({
        kind: 'confirm',
        environment: 'preview-runtime · other-box'
      });
      // Changing back reuses the unexpired token from the same active selection list.
      const selectAgain = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[0]!.choiceToken
      });
      expect(selectAgain).toMatchObject({ kind: 'confirm', environment: 'build-runtime · build-box' });
      expect(spawner.calls).toHaveLength(0);
      if (selectA.kind !== 'confirm' || selectB.kind !== 'confirm' || selectAgain.kind !== 'confirm') {
        throw new Error('expected confirm');
      }
      expect(new Set([selectA.candidateToken, selectB.candidateToken, selectAgain.candidateToken]).size).toBe(3);

      // Each selection invalidates the previous candidate; stale approval fails without SSH.
      const stale = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: selectB.candidateToken,
        approved: true
      });
      expect(stale).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);

      // The active list remains reusable, and a newer selection replaces the older candidate.
      const selectLatest = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[1]!.choiceToken
      });
      expect(selectLatest).toMatchObject({ kind: 'confirm', environment: 'preview-runtime · other-box' });
      if (selectLatest.kind !== 'confirm') throw new Error('expected confirm');
      // A stale click on the earlier confirmation must not clear the latest candidate.
      const staleAgain = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: selectAgain.candidateToken,
        approved: true
      });
      expect(staleAgain).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);
      const connected = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: selectLatest.candidateToken,
        approved: true
      });
      expect(connected).toMatchObject({
        target: 'remote',
        phase: 'connected',
        canConnect: false,
        canDisconnect: true,
        environment: 'preview-runtime · other-box'
      });
      expect(connected.targetToken).toBe(targetToken);
      const serialized = JSON.stringify(connected);
      expect(serialized).toContain('preview-runtime · other-box');
      for (const secret of [
        'ws-u',
        '/srv/paired',
        '10.0.0.1',
        ENV_ID,
        'env-2',
        SSH_TARGET_ID,
        'host-2',
        TOKEN,
        `127.0.0.1:${server.port}`
      ]) {
        expect(serialized).not.toContain(secret);
      }
      expect(await manager.disconnect(PANEL_ID, { targetToken })).toMatchObject({
        phase: 'disconnected'
      });
      expect((await manager.status(PANEL_ID)).environment).toBeUndefined();
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('requires fresh discovery when choice and candidate tokens expire', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn, { managedTokens: { ttlMs: 120 } });
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      await new Promise(resolve => setTimeout(resolve, 160));
      expect(
        await manager.managedDiscover(PANEL_ID, { targetToken, choiceToken: list.choices[0]!.choiceToken })
      ).toEqual({ kind: 'error', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);

      const fresh = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (fresh.kind !== 'choose') throw new Error('expected choose');
      const confirmed = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: fresh.choices[0]!.choiceToken
      });
      if (confirmed.kind !== 'confirm') throw new Error('expected confirm');
      await new Promise(resolve => setTimeout(resolve, 160));
      expect(
        await manager.managedConnect(PANEL_ID, {
          targetToken,
          candidateToken: confirmed.candidateToken,
          approved: true
        })
      ).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('ignores a superseded parallel discovery without invalidating the newer list', async () => {
    const server = await startRemoteServer('/srv/paired');
    let blockRun: number | null = null;
    let blocked: ReturnType<typeof deferred> | null = null;
    let entered = false;
    let runs = 0;
    const world = twoRuntimeWorld({
      onRun: async () => {
        runs += 1;
        if (blockRun !== null && runs === blockRun) {
          entered = true;
          await blocked?.promise;
        }
      }
    });
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      blockRun = runs + 1;
      blocked = deferred();
      entered = false;
      const first = manager.managedDiscover(PANEL_ID, { targetToken });
      await vi.waitFor(() => expect(entered).toBe(true));
      const second = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(second.kind).toBe('choose');
      if (second.kind !== 'choose') throw new Error('expected choose');
      blocked?.resolve();
      expect(await first).toEqual({ kind: 'error', code: 'cancelled' });
      // The newer choice list remains active and selectable.
      const selected = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: second.choices[0]!.choiceToken
      });
      expect(selected).toMatchObject({ kind: 'confirm', environment: 'build-runtime · build-box' });
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('does not let a superseded selection invalidate a newer confirmation', async () => {
    const server = await startRemoteServer('/srv/paired');
    let blockRun: number | null = null;
    let blocked: ReturnType<typeof deferred> | null = null;
    let entered = false;
    let runs = 0;
    const world = twoRuntimeWorld({
      onRun: async () => {
        runs += 1;
        if (blockRun !== null && runs === blockRun) {
          entered = true;
          await blocked?.promise;
        }
      }
    });
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      blockRun = runs + 1;
      blocked = deferred();
      entered = false;
      const slow = manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[0]!.choiceToken
      });
      await vi.waitFor(() => expect(entered).toBe(true));
      const fast = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[1]!.choiceToken
      });
      expect(fast).toMatchObject({ kind: 'confirm', environment: 'preview-runtime · other-box' });
      blocked?.resolve();
      expect(await slow).toEqual({ kind: 'error', code: 'cancelled' });
      if (fast.kind !== 'confirm') throw new Error('expected confirm');
      // The newer candidate remains valid and connects without another discovery.
      const connected = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: fast.candidateToken,
        approved: true
      });
      expect(connected).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: 'preview-runtime · other-box'
      });
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('keeps a newer candidate valid when a stale or expired approval is clicked', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn, { managedTokens: { ttlMs: 100 } });
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 1_000_000;
    nowSpy.mockImplementation(() => now);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      const older = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[0]!.choiceToken
      });
      if (older.kind !== 'confirm') throw new Error('expected confirm');
      now += 60;
      const latest = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[1]!.choiceToken
      });
      if (latest.kind !== 'confirm') throw new Error('expected confirm');
      now += 60;
      // The earlier approval has expired while the newer one is still valid.
      const expired = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: older.candidateToken,
        approved: true
      });
      expect(expired).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);
      const connected = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: latest.candidateToken,
        approved: true
      });
      expect(connected).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: 'preview-runtime · other-box'
      });
    } finally {
      nowSpy.mockRestore();
      await manager.closeAll();
      await server.close();
    }
  });

  it('invalidates an older candidate before a newer selection passes its first await', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const originalCall = fixture.host.host.call.bind(fixture.host.host);
    let holdReadContext = false;
    let contextEntered = false;
    const contextGate = deferred();
    fixture.host.host.call = async (method, ...args) => {
      if (method === 'workspace.readContext' && holdReadContext) {
        holdReadContext = false;
        contextEntered = true;
        await contextGate.promise;
      }
      return originalCall(method, ...args);
    };
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      const older = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[0]!.choiceToken
      });
      if (older.kind !== 'confirm') throw new Error('expected confirm');
      holdReadContext = true;
      const pending = manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[1]!.choiceToken
      });
      await vi.waitFor(() => expect(contextEntered).toBe(true));
      const stale = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: older.candidateToken,
        approved: true
      });
      expect(stale).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);
      contextGate.resolve();
      const latest = await pending;
      expect(latest).toMatchObject({ kind: 'confirm', environment: 'preview-runtime · other-box' });
      if (latest.kind !== 'confirm') throw new Error('expected confirm');
      const connected = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: latest.candidateToken,
        approved: true
      });
      expect(connected).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: 'preview-runtime · other-box'
      });
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('keeps a newer confirmation when a stale connect completes after fresh discovery', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      const first = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[0]!.choiceToken
      });
      if (first.kind !== 'confirm') throw new Error('expected confirm');
      const releaseState = server.holdState();
      const stateRequest = server.nextStateRequest();
      const staleConnect = manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: first.candidateToken,
        approved: true
      });
      await stateRequest;
      const fresh = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (fresh.kind !== 'choose') throw new Error('expected choose');
      const latest = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: fresh.choices[1]!.choiceToken
      });
      if (latest.kind !== 'confirm') throw new Error('expected confirm');
      releaseState();
      const stale = await staleConnect;
      expect(stale).toMatchObject({ target: 'remote', phase: 'retry', code: 'managed_target_changed' });
      expect(stale.targetToken).toBe(targetToken);
      const connected = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: latest.candidateToken,
        approved: true
      });
      expect(connected).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: 'preview-runtime · other-box'
      });
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('does not publish an in-flight discovery after focus, local switch, disconnect or close', async () => {
    const server = await startRemoteServer('/srv/paired');
    let gate: ReturnType<typeof deferred> | null = null;
    let entered = false;
    const world = twoRuntimeWorld({
      onRun: async () => {
        if (gate && !entered) {
          entered = true;
          await gate.promise;
        }
      }
    });
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', [
      { id: 'ws-local', kind: 'folder', name: 'local', path: process.cwd(), hostId: 'local' }
    ]);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const runBlocked = async (change: () => void | Promise<void>): Promise<unknown> => {
        entered = false;
        gate = deferred();
        const pending = manager.managedDiscover(PANEL_ID, { targetToken });
        await vi.waitFor(() => expect(entered).toBe(true));
        await change();
        gate.resolve();
        return pending;
      };

      expect(
        await runBlocked(() => {
          fixture.state.activeWorkspaceId = 'ws-other';
        })
      ).toEqual({ kind: 'error', code: 'managed_target_changed' });
      fixture.state.activeWorkspaceId = 'ws-u';

      expect(
        await runBlocked(() => {
          fixture.state.activeWorkspaceId = 'ws-local';
        })
      ).toEqual({ kind: 'error', code: 'managed_target_changed' });
      expect(await manager.status(PANEL_ID)).toMatchObject({ target: 'local', phase: 'idle' });
      fixture.state.activeWorkspaceId = 'ws-u';

      expect(
        await runBlocked(async () => {
          await manager.disconnect(PANEL_ID, { targetToken });
        })
      ).toEqual({ kind: 'error', code: 'cancelled' });

      entered = false;
      gate = deferred();
      const closing = manager.managedDiscover(PANEL_ID, { targetToken });
      await vi.waitFor(() => expect(entered).toBe(true));
      await manager.closeAll();
      gate.resolve();
      expect(await closing).toEqual({ kind: 'error', code: 'cancelled' });
      expect(spawner.calls).toHaveLength(0);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('does not restore a choice without a prior explicit selection', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const first = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(first.kind).toBe('choose');
      if (first.kind !== 'choose') throw new Error('expected choose');
      expect(first.selectedChoiceToken).toBeUndefined();
      expect(JSON.stringify(first)).not.toContain('selectedChoiceToken');
      const repeated = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(repeated.kind).toBe('choose');
      if (repeated.kind !== 'choose') throw new Error('expected choose');
      expect(repeated.selectedChoiceToken).toBeUndefined();

      // A no-choice confirmation from the local SSH-row path is not an explicit choice.
      world.localWorktrees = [{ id: 'ws-u', hostId: `ssh:${SSH_TARGET_ID}`, path: PROJECT_ROOT }];
      expect(await manager.managedDiscover(PANEL_ID, { targetToken })).toMatchObject({ kind: 'confirm' });
      world.localWorktrees = [];
      const listed = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(listed.kind).toBe('choose');
      if (listed.kind !== 'choose') throw new Error('expected choose');
      expect(listed.selectedChoiceToken).toBeUndefined();
      expect(spawner.calls).toHaveLength(0);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('restores the exact selected runtime for the same panel across a remount with fresh tokens', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      const selected = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[1]!.choiceToken
      });
      expect(selected).toMatchObject({ kind: 'confirm', environment: 'preview-runtime · other-box' });
      if (selected.kind !== 'confirm') throw new Error('expected confirm');

      // Reorder the verified environments so index-based recovery would select the wrong one.
      world.environments = [...world.environments].reverse();
      expect((await manager.status(PANEL_ID)).targetToken).toBe(targetToken);

      const fresh = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(fresh.kind).toBe('choose');
      if (fresh.kind !== 'choose') throw new Error('expected choose');
      expect(fresh.choices.map(choice => choice.label)).toEqual([
        'preview-runtime · other-box',
        'build-runtime · build-box'
      ]);
      expect(fresh.selectedChoiceToken).toBe(fresh.choices[0]!.choiceToken);
      expect(fresh.selectedChoiceToken).not.toBe(list.choices[1]!.choiceToken);
      const serialized = JSON.stringify(fresh);
      for (const secret of [ENV_ID, 'env-2', 'ws-u', '/srv/paired']) {
        expect(serialized).not.toContain(secret);
      }

      // Fresh discovery already invalidated the earlier confirmation before its first await.
      const stale = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: selected.candidateToken,
        approved: true
      });
      expect(stale).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);

      const reinspected = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: fresh.selectedChoiceToken
      });
      expect(reinspected).toMatchObject({
        kind: 'confirm',
        environment: 'preview-runtime · other-box'
      });
      if (reinspected.kind !== 'confirm') throw new Error('expected confirm');
      expect(spawner.calls).toHaveLength(0);
      const connected = await manager.managedConnect(PANEL_ID, {
        targetToken,
        candidateToken: reinspected.candidateToken,
        approved: true
      });
      expect(connected).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: 'preview-runtime · other-box'
      });
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('does not restore a prior selection after its confirmation expires', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 2_000_000;
    nowSpy.mockImplementation(() => now);
    const manager = makeManager(fixture, cli.cli, spawner.spawn, { managedTokens: { ttlMs: 100 } });
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      const selected = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[0]!.choiceToken
      });
      expect(selected.kind).toBe('confirm');
      if (selected.kind !== 'confirm') throw new Error('expected confirm');

      now += 101;
      const fresh = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(fresh.kind).toBe('choose');
      if (fresh.kind !== 'choose') throw new Error('expected choose');
      expect(fresh.selectedChoiceToken).toBeUndefined();
      expect(
        await manager.managedConnect(PANEL_ID, {
          targetToken,
          candidateToken: selected.candidateToken,
          approved: true
        })
      ).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);
    } finally {
      nowSpy.mockRestore();
      await manager.closeAll();
      await server.close();
    }
  });

  it('clears a prior selection on unrelated focus, local and host switches', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', [
      { id: 'ws-local', kind: 'folder', name: 'local', path: process.cwd(), hostId: 'local' }
    ]);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const choose = async (): Promise<void> => {
        const list = await manager.managedDiscover(PANEL_ID, { targetToken });
        if (list.kind !== 'choose') throw new Error('expected choose');
        const selected = await manager.managedDiscover(PANEL_ID, {
          targetToken,
          choiceToken: list.choices[0]!.choiceToken
        });
        expect(selected.kind).toBe('confirm');
      };
      await choose();

      // An unrelated focused workspace fails closed and clears the prior confirmation.
      fixture.state.activeWorkspaceId = 'ws-other';
      expect(await manager.managedDiscover(PANEL_ID, { targetToken })).toEqual({
        kind: 'error',
        code: 'managed_target_changed'
      });
      fixture.state.activeWorkspaceId = 'ws-u';
      const afterFocus = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(afterFocus.kind).toBe('choose');
      if (afterFocus.kind !== 'choose') throw new Error('expected choose');
      expect(afterFocus.selectedChoiceToken).toBeUndefined();
      await choose();

      // Switching to a local workspace clears every managed token for the panel.
      fixture.state.activeWorkspaceId = 'ws-local';
      expect(await manager.status(PANEL_ID)).toMatchObject({ target: 'local', phase: 'idle' });
      fixture.state.activeWorkspaceId = 'ws-u';
      const afterLocal = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(afterLocal.kind).toBe('choose');
      if (afterLocal.kind !== 'choose') throw new Error('expected choose');
      expect(afterLocal.selectedChoiceToken).toBeUndefined();
      await choose();

      // A host change replaces the target token and rejects the old one.
      fixture.state.workspaces.push(workspaceRow({ id: 'ws-u', path: '/srv/paired', hostId: 'ssh:host-2' }));
      const changed = await manager.status(PANEL_ID);
      expect(changed.targetToken).not.toBe(targetToken);
      expect(await manager.managedDiscover(PANEL_ID, { targetToken })).toEqual({
        kind: 'error',
        code: 'managed_target_changed'
      });
      const afterHost = await manager.managedDiscover(PANEL_ID, { targetToken: changed.targetToken! });
      expect(afterHost.kind).not.toBe('choose');
      expect(spawner.calls).toHaveLength(0);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('does not share a restored selection across panels', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      expect(
        await manager.managedDiscover(PANEL_ID, {
          targetToken,
          choiceToken: list.choices[0]!.choiceToken
        })
      ).toMatchObject({ kind: 'confirm', environment: 'build-runtime · build-box' });

      const otherStatus = await manager.status('panel-2');
      expect(otherStatus.targetToken).not.toBe(targetToken);
      const otherFresh = await manager.managedDiscover('panel-2', { targetToken: otherStatus.targetToken! });
      expect(otherFresh.kind).toBe('choose');
      if (otherFresh.kind !== 'choose') throw new Error('expected choose');
      expect(otherFresh.selectedChoiceToken).toBeUndefined();
      expect(await manager.managedDiscover('panel-2', { targetToken })).toEqual({
        kind: 'error',
        code: 'managed_target_changed'
      });

      const ownFresh = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(ownFresh.kind).toBe('choose');
      if (ownFresh.kind !== 'choose') throw new Error('expected choose');
      expect(ownFresh.selectedChoiceToken).toEqual(expect.any(String));
      expect(
        await manager.managedDiscover(PANEL_ID, {
          targetToken,
          choiceToken: ownFresh.selectedChoiceToken
        })
      ).toMatchObject({ kind: 'confirm', environment: 'build-runtime · build-box' });
      expect(spawner.calls).toHaveLength(0);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('invalidates prior confirmations before a fresh discovery awaits and ignores stale approvals', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const originalCall = fixture.host.host.call.bind(fixture.host.host);
    let holdReadContext = false;
    let contextEntered = false;
    const contextGate = deferred();
    fixture.host.host.call = async (method, ...args) => {
      if (method === 'workspace.readContext' && holdReadContext) {
        holdReadContext = false;
        contextEntered = true;
        await contextGate.promise;
      }
      return originalCall(method, ...args);
    };
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      const first = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[0]!.choiceToken
      });
      if (first.kind !== 'confirm') throw new Error('expected confirm');
      const latest = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[1]!.choiceToken
      });
      expect(latest).toMatchObject({ kind: 'confirm', environment: 'preview-runtime · other-box' });
      if (latest.kind !== 'confirm') throw new Error('expected confirm');

      // A stale approval does not clear the newer confirmation.
      expect(
        await manager.managedConnect(PANEL_ID, {
          targetToken,
          candidateToken: first.candidateToken,
          approved: true
        })
      ).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });

      holdReadContext = true;
      const pending = manager.managedDiscover(PANEL_ID, { targetToken });
      await vi.waitFor(() => expect(contextEntered).toBe(true));
      expect(
        await manager.managedConnect(PANEL_ID, {
          targetToken,
          candidateToken: latest.candidateToken,
          approved: true
        })
      ).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      contextGate.resolve();
      const fresh = await pending;
      expect(fresh.kind).toBe('choose');
      if (fresh.kind !== 'choose') throw new Error('expected choose');
      expect(fresh.selectedChoiceToken).toEqual(expect.any(String));
      expect(
        await manager.managedDiscover(PANEL_ID, {
          targetToken,
          choiceToken: list.choices[1]!.choiceToken
        })
      ).toEqual({ kind: 'error', code: 'managed_target_changed' });
      expect(
        await manager.managedDiscover(PANEL_ID, {
          targetToken,
          choiceToken: fresh.selectedChoiceToken
        })
      ).toMatchObject({ kind: 'confirm', environment: 'preview-runtime · other-box' });
      expect(
        await manager.managedConnect(PANEL_ID, {
          targetToken,
          candidateToken: latest.candidateToken,
          approved: true
        })
      ).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);
    } finally {
      contextGate.resolve();
      await manager.closeAll();
      await server.close();
    }
  });

  it('omits the restored choice token when the prior environment is unavailable', async () => {
    const server = await startRemoteServer('/srv/paired');
    const world = twoRuntimeWorld();
    const cli = createCli(world);
    const fixture = fakeHost('ws-u', []);
    const spawner = standardSpawner('/srv/paired', server.port);
    const manager = makeManager(fixture, cli.cli, spawner.spawn);
    try {
      const status = await manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      const list = await manager.managedDiscover(PANEL_ID, { targetToken });
      if (list.kind !== 'choose') throw new Error('expected choose');
      const selected = await manager.managedDiscover(PANEL_ID, {
        targetToken,
        choiceToken: list.choices[0]!.choiceToken
      });
      expect(selected).toMatchObject({ kind: 'confirm', environment: 'build-runtime · build-box' });
      if (selected.kind !== 'confirm') throw new Error('expected confirm');

      const envOne = world.environments.find(env => env.id === ENV_ID)!;
      envOne.orcadDeployment = { kind: 'ssh', sshTargetId: 'host-missing', sshTargetGeneration: 2 };
      const fresh = await manager.managedDiscover(PANEL_ID, { targetToken });
      expect(fresh.kind).toBe('choose');
      if (fresh.kind !== 'choose') throw new Error('expected choose');
      expect(fresh.choices.map(choice => choice.label)).toEqual(['preview-runtime · other-box']);
      expect(fresh.selectedChoiceToken).toBeUndefined();
      expect(
        await manager.managedConnect(PANEL_ID, {
          targetToken,
          candidateToken: selected.candidateToken,
          approved: true
        })
      ).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(spawner.calls).toHaveLength(0);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  it('does not publish an in-flight discovery after a target identity change', async () => {
    const rig = await createManagedRig();
    try {
      const status = await rig.manager.status(PANEL_ID);
      const targetToken = status.targetToken!;
      let entered = false;
      let gate: ReturnType<typeof deferred> | null = null;
      rig.world.onRun = async () => {
        if (gate && !entered) {
          entered = true;
          await gate.promise;
        }
      };
      gate = deferred();
      const pending = rig.manager.managedDiscover(PANEL_ID, { targetToken });
      await vi.waitFor(() => expect(entered).toBe(true));
      rig.fixture.state.workspaces[0]!.path = '/srv/changed';
      gate.resolve();
      expect(await pending).toEqual({ kind: 'error', code: 'managed_target_changed' });
      expect(rig.spawner.calls).toHaveLength(0);
    } finally {
      await rig.close();
    }
  });
});
