import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkspaceResolutionError,
  requestedWorkspaceId,
  resolveWorkspace,
  type WorkspaceHost
} from '../../plugin/src/workspace-resolution.js';
import { makeTempDir, removeDir } from '../helpers/fs.js';

type HostMethod = 'workspace.readContext' | 'workspace.list';
type HostHandler = (attempt: number, args: unknown[]) => unknown | Promise<unknown>;

interface FakeHost extends WorkspaceHost {
  calls: Array<{ method: string; args: unknown[] }>;
}

function fakeHost(handlers: Partial<Record<HostMethod, HostHandler>>): FakeHost {
  const calls: FakeHost['calls'] = [];
  const attempts = new Map<string, number>();
  return {
    calls,
    host: {
      call: async (method, ...args) => {
        calls.push({ method, args });
        const attempt = (attempts.get(method) ?? 0) + 1;
        attempts.set(method, attempt);
        const handler = handlers[method as HostMethod];
        if (!handler) throw new Error(`unexpected host call ${method}`);
        return handler(attempt, args);
      }
    }
  };
}

function workspaceRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'ws-1',
    kind: 'worktree',
    name: 'project',
    project: 'project',
    projectId: 'project-1',
    path: '/projects/project',
    branch: 'main',
    hostId: 'local',
    ...overrides
  };
}

function listResponse(workspaces: unknown[], truncated = false): Record<string, unknown> {
  return { workspaces, truncated };
}

function canonicalizer(map: Record<string, string> = {}) {
  return vi.fn(async (input: string) => map[input] ?? input);
}

function syncThrow(fn: () => unknown): WorkspaceResolutionError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(WorkspaceResolutionError);
    return err as WorkspaceResolutionError;
  }
  throw new Error('Expected function to throw');
}

async function rejection(promise: Promise<unknown>): Promise<WorkspaceResolutionError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(WorkspaceResolutionError);
    return err as WorkspaceResolutionError;
  }
  throw new Error('Expected promise to reject');
}

describe('requested workspace identifiers', () => {
  it('treats absent or null request identifiers as focused-workspace requests', () => {
    for (const input of [undefined, null, 'ws-1', 42, {}, { workspaceId: undefined }, { workspaceId: null }]) {
      expect(requestedWorkspaceId(input)).toBeNull();
    }
  });

  it('preserves valid opaque identifiers and rejects malformed ones', () => {
    const long = 'x'.repeat(4096);
    for (const workspaceId of ['ws-1', ' ws-1 ', '01', 'ws:remote/α', long]) {
      expect(requestedWorkspaceId({ workspaceId })).toBe(workspaceId);
    }
    for (const workspaceId of ['', '   ', '\t\n', 1, true, {}, [], 'x'.repeat(4097)]) {
      const err = syncThrow(() => requestedWorkspaceId({ workspaceId }));
      expect(err).toMatchObject({ code: 'invalid_params', message: 'Invalid workspace identifier.' });
    }
  });
});

describe('explicit and focused workspace resolution', () => {
  it('resolves an explicitly requested workspace without reading focused context', async () => {
    const host = fakeHost({
      'workspace.readContext': () => {
        throw new Error('must not be called');
      },
      'workspace.list': () => listResponse([workspaceRow({ id: 'ws-1', path: '/p/a', name: 'A' })])
    });
    const canonicalize = canonicalizer();
    const result = await resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize });
    expect(result).toEqual({ kind: 'local', workspaceId: 'ws-1', root: '/p/a', name: 'A' });
    expect(host.calls.map(call => call.method)).toEqual(['workspace.list']);
    expect(canonicalize).toHaveBeenCalledWith('/p/a');
  });

  it('uses the focused context when no workspace is explicitly requested', async () => {
    const host = fakeHost({
      'workspace.readContext': () => ({
        workspaceId: 'ws-focus',
        branch: 'main',
        displayName: 'project',
        terminals: []
      }),
      'workspace.list': () =>
        listResponse([
          workspaceRow({ id: 'ws-other', path: '/p/other', name: 'other' }),
          workspaceRow({ id: 'ws-focus', path: '/p/focus', name: 'focus' })
        ])
    });
    const result = await resolveWorkspace(host, null, { canonicalizeLocalPath: canonicalizer() });
    expect(result).toEqual({ kind: 'local', workspaceId: 'ws-focus', root: '/p/focus', name: 'focus' });
    expect(host.calls.map(call => call.method)).toEqual(['workspace.readContext', 'workspace.list']);
  });

  it('distinguishes unfocused, unlisted and truncated misses with path-free messages and pinned ids', async () => {
    const localRow = workspaceRow({ id: 'ws-local', path: '/projects/local' });
    const unfocusedHost = fakeHost({ 'workspace.readContext': () => null });
    const unfocused = await rejection(resolveWorkspace(unfocusedHost));
    expect(unfocused).toMatchObject({
      code: 'no_workspace',
      message: expect.stringContaining('No Orca workspace')
    });
    expect(unfocused.workspaceId).toBeUndefined();

    const explicitHost = fakeHost({
      'workspace.readContext': () => ({ workspaceId: 'ws-local' }),
      'workspace.list': () => listResponse([localRow])
    });
    const unlisted = await rejection(resolveWorkspace(explicitHost, 'ws-remote'));
    expect(unlisted).toMatchObject({
      code: 'workspace_unlisted',
      message: expect.stringContaining('not in Orca')
    });
    expect(unlisted.workspaceId).toBe('ws-remote');
    expect(explicitHost.calls.map(call => call.method)).toEqual(['workspace.list']);
    expect(unlisted.message).not.toContain('/projects');

    const focusedHost = fakeHost({
      'workspace.readContext': () => ({ workspaceId: 'ws-remote' }),
      'workspace.list': () => listResponse([localRow])
    });
    const focusedUnlisted = await rejection(resolveWorkspace(focusedHost));
    expect(focusedUnlisted).toMatchObject({
      code: 'workspace_unlisted',
      message: expect.stringContaining('focused workspace')
    });
    expect(focusedUnlisted.workspaceId).toBe('ws-remote');

    const truncatedHost = fakeHost({
      'workspace.readContext': () => ({ workspaceId: 'ws-remote' }),
      'workspace.list': () => listResponse([localRow], true)
    });
    const truncated = await rejection(resolveWorkspace(truncatedHost));
    expect(truncated).toMatchObject({
      code: 'workspace_unavailable',
      message: expect.stringContaining('truncated')
    });
    expect(truncated.workspaceId).toBe('ws-remote');
    expect(truncated.message).not.toContain('/projects');

    expect(new Set([unfocused.message, unlisted.message, focusedUnlisted.message, truncated.message]).size).toBe(
      4
    );
  });

  it('rejects malformed explicit identifiers before calling the host', async () => {
    for (const requested of ['', '   ', 'x'.repeat(4097), 5 as unknown as string, {} as unknown as string]) {
      const host = fakeHost({});
      const err = await rejection(resolveWorkspace(host, requested));
      expect(err).toMatchObject({ code: 'invalid_params', message: 'Invalid workspace identifier.' });
      expect(host.calls).toEqual([]);
    }
  });

  it('handles missing and malformed focused context', async () => {
    for (const context of [null, undefined, {}, { branch: 'main', displayName: 'project' }]) {
      const host = fakeHost({ 'workspace.readContext': () => context });
      const err = await rejection(resolveWorkspace(host));
      expect(err).toMatchObject({
        code: 'no_workspace',
        message: expect.stringContaining('No Orca workspace')
      });
      expect(host.calls.map(call => call.method)).toEqual(['workspace.readContext']);
    }
    const malformed: unknown[] = [
      'ws-1',
      [],
      { workspaceId: '' },
      { workspaceId: '   ' },
      { workspaceId: 7 },
      { workspaceId: null },
      { workspaceId: 'x'.repeat(4097) }
    ];
    for (const context of malformed) {
      const host = fakeHost({ 'workspace.readContext': () => context });
      const err = await rejection(resolveWorkspace(host));
      expect(err).toMatchObject({
        code: 'workspace_unavailable',
        message: expect.stringContaining('invalid')
      });
      expect(host.calls.map(call => call.method)).toEqual(['workspace.readContext']);
    }
  });

  it('matches focused context only by its exact workspace identifier', async () => {
    const host = fakeHost({
      'workspace.readContext': () => ({
        workspaceId: 'ws-b',
        branch: 'main',
        displayName: 'shared',
        terminals: []
      }),
      'workspace.list': () =>
        listResponse([
          workspaceRow({ id: 'ws-a', name: 'shared', branch: 'main', path: '/same', hostId: 'local' }),
          workspaceRow({ id: 'ws-b', name: 'different', branch: 'other', path: '/other', hostId: 'ssh:box' })
        ])
    });
    const canonicalize = canonicalizer();
    const result = await resolveWorkspace(host, null, { canonicalizeLocalPath: canonicalize });
    expect(result).toEqual({
      kind: 'remote',
      workspaceId: 'ws-b',
      hostId: 'ssh:box',
      path: '/other',
      name: 'different'
    });
    expect(canonicalize).not.toHaveBeenCalled();
  });
});

describe('workspace lists, host errors and retries', () => {
  it('rejects missing or malformed workspace lists', async () => {
    const responses: unknown[] = [
      undefined,
      null,
      'list',
      [],
      {},
      { workspaces: null, truncated: false },
      { workspaces: {}, truncated: false },
      { workspaces: [], truncated: 'false' },
      { workspaces: [] }
    ];
    for (const response of responses) {
      const host = fakeHost({ 'workspace.list': () => response });
      const err = await rejection(resolveWorkspace(host, 'ws-1'));
      expect(err).toMatchObject({
        code: 'workspace_unavailable',
        message: expect.stringContaining('workspace list')
      });
      expect(err.workspaceId).toBe('ws-1');
      expect(host.calls).toHaveLength(1);
    }
  });

  it('resolves a workspace that is present in a truncated list', async () => {
    const host = fakeHost({
      'workspace.list': () => listResponse([workspaceRow({ id: 'ws-1', path: '/p/a', name: 'A' })], true)
    });
    const result = await resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalizer() });
    expect(result).toEqual({ kind: 'local', workspaceId: 'ws-1', root: '/p/a', name: 'A' });
  });

  it('rejects duplicate rows for the same identifier instead of choosing one', async () => {
    const host = fakeHost({
      'workspace.list': () =>
        listResponse([
          workspaceRow({ id: 'ws-1', path: '/local', hostId: 'local' }),
          workspaceRow({ id: 'ws-1', path: '/remote', hostId: 'ssh:box' })
        ])
    });
    const canonicalize = canonicalizer();
    const err = await rejection(resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize }));
    expect(err).toMatchObject({
      code: 'workspace_unavailable',
      message: expect.stringContaining('multiple entries')
    });
    expect(err.workspaceId).toBe('ws-1');
    expect(canonicalize).not.toHaveBeenCalled();
  });

  it('ignores rows whose identifier is not an exact string match', async () => {
    const host = fakeHost({
      'workspace.list': () => listResponse([null, 'ws-1', { id: 1, path: '/numeric' }])
    });
    const err = await rejection(resolveWorkspace(host, '1', { canonicalizeLocalPath: canonicalizer() }));
    expect(err).toMatchObject({ code: 'workspace_unlisted' });
    expect(err.workspaceId).toBe('1');
  });

  it('wraps host list and context errors without leaking raw error text', async () => {
    const listHost = fakeHost({
      'workspace.list': () => {
        throw Object.assign(new Error('list exploded at /secret/path'), {
          code: 'unavailable',
          retryable: false
        });
      }
    });
    const listError = await rejection(resolveWorkspace(listHost, 'ws-1'));
    expect(listError).toMatchObject({
      code: 'workspace_unavailable',
      message: expect.stringContaining('workspace list')
    });
    expect(listError.workspaceId).toBe('ws-1');
    expect(listError.message).not.toContain('list exploded');
    expect(listError.message).not.toContain('/secret');
    expect(listHost.calls).toHaveLength(1);

    const contextHost = fakeHost({
      'workspace.readContext': () => {
        throw Object.assign(new Error('context denied at /secret/path'), {
          code: 'timeout',
          retryable: true
        });
      }
    });
    const contextError = await rejection(resolveWorkspace(contextHost));
    expect(contextError).toMatchObject({
      code: 'workspace_unavailable',
      message: expect.stringContaining('focused workspace')
    });
    expect(contextError.workspaceId).toBeUndefined();
    expect(contextError.message).not.toContain('context denied');
    expect(contextError.message).not.toContain('/secret');
    expect(contextHost.calls.map(call => call.method)).toEqual(['workspace.readContext']);
  });

  it('retries a retryable list error once without rereading focus or changing target', async () => {
    const host = fakeHost({
      'workspace.readContext': attempt => ({
        workspaceId: attempt === 1 ? 'ws-focus' : 'ws-other',
        branch: 'main',
        displayName: 'project',
        terminals: []
      }),
      'workspace.list': attempt => {
        if (attempt === 1) {
          throw Object.assign(new Error('temporary outage'), { code: 'unavailable', retryable: true });
        }
        return listResponse([
          workspaceRow({ id: 'ws-focus', path: '/p/focus', name: 'focus' }),
          workspaceRow({ id: 'ws-other', path: '/p/other', name: 'other' })
        ]);
      }
    });
    const result = await resolveWorkspace(host, null, { canonicalizeLocalPath: canonicalizer() });
    expect(result).toEqual({ kind: 'local', workspaceId: 'ws-focus', root: '/p/focus', name: 'focus' });
    expect(host.calls.map(call => call.method)).toEqual([
      'workspace.readContext',
      'workspace.list',
      'workspace.list'
    ]);
  });

  it('does not immediately retry rate-limited list calls', async () => {
    for (const failure of [
      { code: 'rate_limited', retryable: true, retryAfterMs: 60_000 },
      { code: 'unavailable', retryable: true, retryAfterMs: 60_000 }
    ]) {
      const host = fakeHost({
        'workspace.list': () => {
          throw Object.assign(new Error('slow down'), failure);
        }
      });
      const started = Date.now();
      const err = await rejection(resolveWorkspace(host, 'ws-1'));
      expect(Date.now() - started).toBeLessThan(1000);
      expect(err).toMatchObject({
        code: 'workspace_unavailable',
        message: expect.stringContaining('workspace list')
      });
      expect(err.workspaceId).toBe('ws-1');
      expect(err.message).not.toContain('slow down');
      expect(host.calls.map(call => call.method)).toEqual(['workspace.list']);
    }
  });

  it('bounds retryable list retries and keeps a requested target pinned', async () => {
    const boundedHost = fakeHost({
      'workspace.list': attempt => {
        throw Object.assign(new Error(`outage ${attempt}`), { code: 'unavailable', retryable: true });
      }
    });
    const bounded = await rejection(resolveWorkspace(boundedHost, 'ws-1'));
    expect(bounded).toMatchObject({ code: 'workspace_unavailable' });
    expect(bounded.message).not.toContain('outage');
    expect(boundedHost.calls.map(call => call.method)).toEqual(['workspace.list', 'workspace.list']);

    const explicitHost = fakeHost({
      'workspace.readContext': () => {
        throw new Error('must not be called');
      },
      'workspace.list': attempt => {
        if (attempt === 1) {
          throw Object.assign(new Error('temporary outage'), { code: 'unavailable', retryable: true });
        }
        return listResponse([
          workspaceRow({ id: 'ws-focus', path: '/p/focus', name: 'focus' }),
          workspaceRow({ id: 'ws-requested', path: '/p/requested', name: 'requested' })
        ]);
      }
    });
    const result = await resolveWorkspace(explicitHost, 'ws-requested', {
      canonicalizeLocalPath: canonicalizer()
    });
    expect(result).toEqual({
      kind: 'local',
      workspaceId: 'ws-requested',
      root: '/p/requested',
      name: 'requested'
    });
    expect(explicitHost.calls.map(call => call.method)).toEqual(['workspace.list', 'workspace.list']);

    const unknownFailures: unknown[] = [
      { code: 'unavailable' },
      Object.assign(new Error('nope'), { code: 'unavailable', retryable: false }),
      'offline'
    ];
    for (const failure of unknownFailures) {
      const host = fakeHost({
        'workspace.list': () => {
          throw failure;
        }
      });
      const err = await rejection(resolveWorkspace(host, 'ws-1'));
      expect(err).toMatchObject({ code: 'workspace_unavailable' });
      expect(host.calls).toHaveLength(1);
    }
  });
});

describe('opaque workspace identity and folder IDs', () => {
  it('matches only exact opaque ids, including folder rows', async () => {
    const rows = [
      workspaceRow({ id: 'ws-1', kind: 'worktree', name: 'Same', path: '/same', branch: 'main', hostId: 'local' }),
      workspaceRow({
        id: 'ws-1 ',
        kind: 'folder',
        name: 'Same',
        path: '/same',
        branch: 'main',
        hostId: 'ssh:build-box'
      }),
      workspaceRow({ id: '01', kind: 'folder', name: 'Numeric', path: '/numeric', branch: null, hostId: null }),
      workspaceRow({
        id: ' ws 1 ',
        kind: 'folder',
        name: 'Spaced',
        path: '/spaced',
        branch: null,
        hostId: 'local'
      })
    ];
    const host = fakeHost({ 'workspace.list': () => listResponse(rows) });
    const canonicalize = canonicalizer();

    await expect(resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize })).resolves.toEqual({
      kind: 'local',
      workspaceId: 'ws-1',
      root: '/same',
      name: 'Same'
    });
    await expect(resolveWorkspace(host, 'ws-1 ', { canonicalizeLocalPath: canonicalize })).resolves.toEqual({
      kind: 'remote',
      workspaceId: 'ws-1 ',
      hostId: 'ssh:build-box',
      path: '/same',
      name: 'Same'
    });
    await expect(resolveWorkspace(host, '01', { canonicalizeLocalPath: canonicalize })).resolves.toEqual({
      kind: 'local',
      workspaceId: '01',
      root: '/numeric',
      name: 'Numeric'
    });
    await expect(resolveWorkspace(host, ' ws 1 ', { canonicalizeLocalPath: canonicalize })).resolves.toEqual({
      kind: 'local',
      workspaceId: ' ws 1 ',
      root: '/spaced',
      name: 'Spaced'
    });
    for (const id of ['1', 'WS-1', 'Same', 'main', '/same', 'ws']) {
      const err = await rejection(resolveWorkspace(host, id, { canonicalizeLocalPath: canonicalize }));
      expect(err).toMatchObject({ code: 'workspace_unlisted' });
      expect(err.workspaceId).toBe(id);
    }
    expect(canonicalize).toHaveBeenCalledTimes(3);
  });

  it('never uses name, branch or path to choose a workspace', async () => {
    const host = fakeHost({
      'workspace.list': () =>
        listResponse([
          workspaceRow({ id: 'ws-real', name: 'paper', branch: 'topic', path: '/projects/paper', hostId: 'local' })
        ])
    });
    for (const id of ['paper', 'topic', '/projects/paper']) {
      await expect(resolveWorkspace(host, id)).rejects.toMatchObject({ code: 'workspace_unlisted' });
    }
    expect(host.calls.every(call => call.method === 'workspace.list')).toBe(true);
  });
});

describe('host classification and local path safety', () => {
  it('classifies documented remote hosts without applying local path grammar or filesystem calls', async () => {
    for (const [hostId, remotePath] of [
      ['ssh:build-box', '/srv/paper'],
      ['runtime:container', 'C:\\Users\\paper'],
      ['ssh:user@host:22', '//server/share/paper'],
      ['runtime:container-1', 'relative/project'],
      ['ssh:box', '~/paper']
    ] as const) {
      const host = fakeHost({
        'workspace.list': () =>
          listResponse([workspaceRow({ id: 'ws-remote', hostId, path: remotePath, name: 'paper' })])
      });
      const canonicalize = canonicalizer();
      const result = await resolveWorkspace(host, 'ws-remote', { canonicalizeLocalPath: canonicalize });
      expect(result).toEqual({
        kind: 'remote',
        workspaceId: 'ws-remote',
        hostId,
        path: remotePath,
        name: 'paper'
      });
      expect(canonicalize).not.toHaveBeenCalled();
      expect(host.calls.map(call => call.method)).toEqual(['workspace.list']);
    }
  });

  it('rejects undocumented or malformed workspace hosts before filesystem access', async () => {
    const { hostId: _hostId, ...withoutHost } = workspaceRow();
    const rows = [
      withoutHost,
      workspaceRow({ hostId: undefined }),
      workspaceRow({ hostId: '' }),
      workspaceRow({ hostId: '   ' }),
      workspaceRow({ hostId: 'remote-box' }),
      workspaceRow({ hostId: ' local ' }),
      workspaceRow({ hostId: 'local ' }),
      workspaceRow({ hostId: 'LOCAL' }),
      workspaceRow({ hostId: 'ssh:' }),
      workspaceRow({ hostId: 'runtime:' }),
      workspaceRow({ hostId: 'ssh:   ' }),
      workspaceRow({ hostId: 'ssh: box' }),
      workspaceRow({ hostId: 'ssh:box ' }),
      workspaceRow({ hostId: 'ssh:box\0' }),
      workspaceRow({ hostId: 42 }),
      workspaceRow({ hostId: {} }),
      workspaceRow({ hostId: true })
    ];
    for (const row of rows) {
      const host = fakeHost({ 'workspace.list': () => listResponse([row]) });
      const canonicalize = canonicalizer();
      const err = await rejection(resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize }));
      expect(err).toMatchObject({
        code: 'unsupported_host',
        message: expect.stringContaining('host could not be identified')
      });
      expect(err.workspaceId).toBe('ws-1');
      expect(canonicalize).not.toHaveBeenCalled();
    }
  });

  it('treats hostless rows as local only when they are documented folder rows', async () => {
    for (const row of [
      workspaceRow({ id: 'ws-1', kind: 'worktree', hostId: 'local', path: '/projects/paper' }),
      workspaceRow({ id: 'ws-1', kind: 'folder', hostId: 'local', path: '/projects/paper' }),
      workspaceRow({ id: 'ws-1', kind: 'folder', hostId: null, path: '/projects/paper' })
    ]) {
      const host = fakeHost({ 'workspace.list': () => listResponse([row]) });
      const canonicalize = canonicalizer({ '/projects/paper': '/canonical/paper' });
      const result = await resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize });
      expect(result).toEqual({
        kind: 'local',
        workspaceId: 'ws-1',
        root: '/canonical/paper',
        name: 'project'
      });
    }
    for (const row of [
      workspaceRow({ id: 'ws-1', kind: 'worktree', hostId: null }),
      workspaceRow({ id: 'ws-1', kind: undefined, hostId: null })
    ]) {
      const host = fakeHost({ 'workspace.list': () => listResponse([row]) });
      const canonicalize = canonicalizer();
      const err = await rejection(resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize }));
      expect(err).toMatchObject({ code: 'unsupported_host' });
      expect(canonicalize).not.toHaveBeenCalled();
    }
  });

  it('rejects remote records without a usable folder path', async () => {
    for (const remotePath of ['', '   ', '\t\n', '/srv/bad\0path', 42, null, undefined]) {
      const host = fakeHost({
        'workspace.list': () =>
          listResponse([workspaceRow({ hostId: 'ssh:box', path: remotePath, name: 'paper' })])
      });
      const canonicalize = canonicalizer();
      const err = await rejection(resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize }));
      expect(err).toMatchObject({
        code: 'workspace_unavailable',
        message: expect.stringContaining('folder path')
      });
      expect(err.workspaceId).toBe('ws-1');
      expect(err.message).not.toContain('/srv');
      expect(canonicalize).not.toHaveBeenCalled();
    }
  });

  it('rejects UNC, relative and malformed local paths before filesystem access with path-free messages', async () => {
    const cases: Array<[unknown, string]> = [
      ['\\\\server\\share\\project', 'not a local filesystem path'],
      ['//server/share/project', 'not a local filesystem path'],
      ['relative/project', 'not absolute'],
      ['./project', 'not absolute'],
      ['../project', 'not absolute'],
      ['~/project', 'not absolute'],
      ['relative\\project', 'not absolute'],
      ['', 'no accessible folder path'],
      [42, 'no accessible folder path'],
      [null, 'no accessible folder path'],
      [undefined, 'no accessible folder path'],
      ['/projects/bad\0path', 'not a valid local filesystem path']
    ];
    for (const [badPath, expected] of cases) {
      const host = fakeHost({
        'workspace.list': () => listResponse([workspaceRow({ path: badPath })])
      });
      const canonicalize = canonicalizer();
      const err = await rejection(resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize }));
      expect(err).toMatchObject({ code: 'unsupported_host', message: expect.stringContaining(expected) });
      expect(err.workspaceId).toBe('ws-1');
      if (typeof badPath === 'string' && badPath.length > 0) {
        expect(err.message).not.toContain(badPath);
      }
      expect(canonicalize).not.toHaveBeenCalled();
    }
  });

  it('rejects unsafe canonical local roots without leaking the path', async () => {
    for (const unsafeRoot of ['\\\\server\\share\\project', 'relative/project']) {
      const host = fakeHost({
        'workspace.list': () => listResponse([workspaceRow({ path: '/projects/paper' })])
      });
      const canonicalize = canonicalizer({ '/projects/paper': unsafeRoot });
      const err = await rejection(resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize }));
      expect(err).toMatchObject({ code: 'unsupported_host' });
      expect(err.message).not.toContain(unsafeRoot);
      expect(canonicalize).toHaveBeenCalledTimes(1);
    }
  });

  it('wraps local canonicalization failures without leaking paths or host errors', async () => {
    const host = fakeHost({
      'workspace.list': () => listResponse([workspaceRow({ path: '/projects/missing' })])
    });
    const canonicalize = vi.fn(async () => {
      throw Object.assign(new Error('ENOENT: no such file /projects/missing'), { code: 'ENOENT' });
    });
    const err = await rejection(resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalize }));
    expect(err).toMatchObject({
      code: 'workspace_unavailable',
      message: expect.stringContaining('Could not access the workspace folder')
    });
    expect(err.workspaceId).toBe('ws-1');
    expect(err.message).not.toContain('/projects/missing');
    expect(err.message).not.toContain('ENOENT');
    expect(canonicalize).toHaveBeenCalledTimes(1);
  });

  it('falls back to the local folder basename when a local name is absent', async () => {
    const host = fakeHost({
      'workspace.list': () => listResponse([workspaceRow({ path: '/projects/paper', name: 42 })])
    });
    const result = await resolveWorkspace(host, 'ws-1', { canonicalizeLocalPath: canonicalizer() });
    expect(result).toEqual({ kind: 'local', workspaceId: 'ws-1', root: '/projects/paper', name: 'paper' });
  });

  it('canonicalizes local paths through realpath by default', async () => {
    const tmp = await makeTempDir();
    try {
      const real = path.join(tmp, 'real-project');
      const link = path.join(tmp, 'linked-project');
      await fs.mkdir(real, { recursive: true });
      await fs.symlink(real, link, 'dir');
      const host = fakeHost({
        'workspace.list': () => listResponse([workspaceRow({ path: link, name: 'Linked' })])
      });
      const result = await resolveWorkspace(host, 'ws-1');
      expect(result).toEqual({
        kind: 'local',
        workspaceId: 'ws-1',
        root: await fs.realpath(real),
        name: 'Linked'
      });
    } finally {
      await removeDir(tmp);
    }
  });
});
