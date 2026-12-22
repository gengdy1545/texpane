import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ManagedTargetError,
  approveManagedTarget,
  createOrcaCliRunner,
  discoverManagedTarget,
  isSafeSshDestination,
  listManagedRuntimes,
  managedEnvironmentLabel,
  managedTargetMessage,
  revalidateManagedTarget,
  type ManagedTargetBinding,
  type ManagedTargetDeps,
  type ManagedTargetSelection,
  type OrcaCliRequest,
  type OrcaCliRunOptions,
  type OrcaCliRunner,
  type OrcaExecFile,
  type OrcaExecFileOptions
} from '../../plugin/src/managed-target.js';
import { makeTempDir, removeDir } from '../helpers/fs.js';

const WORKSPACE_ID = 'ws-1';
const RUNTIME_ENV_ID = 'env-1';
const SSH_TARGET_ID = 'ssh-target-1';
const LOCAL_RUNTIME_ID = 'runtime-local';
const PAIRED_RUNTIME_ID = 'runtime-env-1';
const SECRET_CANARY = 'secret-canary-value';
const STDERR_CANARY = 'stderr-canary-value';

interface World {
  hosts: Record<string, unknown>[];
  environments: Record<string, unknown>[];
  localWorktrees: Record<string, unknown>[];
  pairedWorktrees: Record<string, unknown>[];
  localScope: { hostIds: string[]; omittedHostIds: string[] };
  pairedScope: { hostIds: string[]; omittedHostIds: string[] };
  localRuntimeId: string;
  pairedRuntimeId: string;
  hostListTruncated?: boolean;
  envListTruncated?: boolean;
  worktreeTruncated?: boolean;
  worktreeTotalCount?: number;
}

type CliHandler = (request: OrcaCliRequest) => unknown;

interface Harness {
  deps: ManagedTargetDeps;
  requests: OrcaCliRequest[];
  runOptions: Array<OrcaCliRunOptions | undefined>;
}

function envelope(result: unknown, runtimeId = LOCAL_RUNTIME_ID): Record<string, unknown> {
  return { id: 'request-1', ok: true, result, _meta: { runtimeId } };
}

function defaultHosts(): Record<string, unknown>[] {
  return [
    {
      kind: 'local',
      name: 'this machine',
      id: 'local',
      selector: '--host local',
      machineName: 'devbox',
      platform: 'darwin'
    },
    {
      kind: 'ssh',
      name: 'build-box',
      id: SSH_TARGET_ID,
      selector: `--host ssh:${SSH_TARGET_ID}`,
      connected: true,
      secretExtra: SECRET_CANARY
    },
    {
      kind: 'environment',
      name: 'build-runtime',
      id: RUNTIME_ENV_ID,
      selector: '--environment build-runtime'
    }
  ];
}

function defaultEnvironments(): Record<string, unknown>[] {
  return [
    {
      id: RUNTIME_ENV_ID,
      name: 'build-runtime',
      createdAt: 1,
      updatedAt: 2,
      pairingRevision: 3,
      pairedDeviceId: `paired-${SECRET_CANARY}`,
      lastUsedAt: 4,
      runtimeId: PAIRED_RUNTIME_ID,
      connectionDependency: 'ssh',
      endpoints: [
        { id: 'ep-1', kind: 'websocket', label: 'primary', endpoint: `wss://${SECRET_CANARY}.invalid/` }
      ],
      preferredEndpointId: 'ep-1',
      orcadDeployment: {
        sshTargetId: SSH_TARGET_ID,
        sshTargetGeneration: 2,
        localPort: 41000,
        remotePort: 41000
      }
    }
  ];
}

function localWorktreeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: WORKSPACE_ID,
    hostId: `ssh:${SSH_TARGET_ID}`,
    path: '/srv/paper',
    branch: 'main',
    displayName: 'paper',
    comment: `comment-${SECRET_CANARY}`,
    ...overrides
  };
}

function pairedWorktreeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: WORKSPACE_ID,
    hostId: 'local',
    path: '/srv/paper',
    branch: 'main',
    displayName: 'paper',
    ...overrides
  };
}

function makeWorld(overrides: Partial<World> = {}): World {
  return {
    hosts: defaultHosts(),
    environments: defaultEnvironments(),
    localWorktrees: [localWorktreeRow()],
    pairedWorktrees: [pairedWorktreeRow()],
    localScope: { hostIds: ['local', `ssh:${SSH_TARGET_ID}`], omittedHostIds: [] },
    pairedScope: { hostIds: ['local'], omittedHostIds: [] },
    localRuntimeId: LOCAL_RUNTIME_ID,
    pairedRuntimeId: PAIRED_RUNTIME_ID,
    ...overrides
  };
}

function harness(
  world: World,
  overrides: Partial<Record<OrcaCliRequest['command'], CliHandler>> = {},
  depsExtra: Partial<Omit<ManagedTargetDeps, 'cli'>> = {}
): Harness {
  const requests: OrcaCliRequest[] = [];
  const runOptions: Array<OrcaCliRunOptions | undefined> = [];
  const cli: OrcaCliRunner = {
    run: async (request, options) => {
      requests.push(request);
      runOptions.push(options);
      const override = overrides[request.command];
      let value: unknown;
      let handled = false;
      if (override) {
        value = override(request);
        handled = value !== undefined;
      }
      if (!handled) {
        if (request.command === 'host list') {
          value = envelope({
            hosts: world.hosts,
            ...(world.hostListTruncated !== undefined ? { truncated: world.hostListTruncated } : {})
          });
        } else if (request.command === 'environment list') {
          value = envelope({
            environments: world.environments,
            ...(world.envListTruncated !== undefined ? { truncated: world.envListTruncated } : {})
          });
        } else {
          const paired = request.scope.kind === 'paired';
          const rows = paired ? world.pairedWorktrees : world.localWorktrees;
          const scope = paired ? world.pairedScope : world.localScope;
          value = envelope(
            {
              worktrees: rows,
              hostScope: {
                hostIds: scope.hostIds,
                omittedHostIds: scope.omittedHostIds
              },
              totalCount: world.worktreeTotalCount ?? rows.length,
              truncated: world.worktreeTruncated ?? false
            },
            paired ? world.pairedRuntimeId : world.localRuntimeId
          );
        }
      }
      return { stdout: typeof value === 'string' ? value : JSON.stringify(value) };
    }
  };
  return { deps: { cli, ...depsExtra }, requests, runOptions };
}

const listedRuntime: ManagedTargetSelection = {
  kind: 'listed',
  workspaceId: WORKSPACE_ID,
  hostId: `runtime:${RUNTIME_ENV_ID}`,
  path: '/srv/paper'
};

const listedSsh: ManagedTargetSelection = {
  kind: 'listed',
  workspaceId: WORKSPACE_ID,
  hostId: `ssh:${SSH_TARGET_ID}`,
  path: '/srv/paper'
};

const unlisted: ManagedTargetSelection = { kind: 'desktop-unlisted', workspaceId: WORKSPACE_ID };

const pickedRuntime: ManagedTargetSelection = {
  kind: 'desktop-unlisted',
  workspaceId: WORKSPACE_ID,
  environmentId: RUNTIME_ENV_ID
};

function pickedWorld(overrides: Partial<World> = {}): World {
  return makeWorld({
    localWorktrees: [localWorktreeRow({ id: 'local-ws-1', hostId: 'local', path: '/srv/local-only' })],
    pairedWorktrees: [pairedWorktreeRow({ id: WORKSPACE_ID, path: '/srv/paired-only' })],
    ...overrides
  });
}

function expectedBinding(overrides: Partial<ManagedTargetBinding> = {}): ManagedTargetBinding {
  return {
    workspaceId: WORKSPACE_ID,
    discovery: 'listed',
    workspaceHostId: `ssh:${SSH_TARGET_ID}`,
    runtimeId: RUNTIME_ENV_ID,
    runtimeInstanceId: PAIRED_RUNTIME_ID,
    deploymentGeneration: 2,
    runtimeName: 'build-runtime',
    runtimeQuery: 'local',
    sshTargetId: SSH_TARGET_ID,
    sshTargetName: 'build-box',
    projectPath: '/srv/paper',
    requiresConfirmation: true,
    ...overrides
  };
}

function candidate(result: Awaited<ReturnType<typeof discoverManagedTarget>>): ManagedTargetBinding {
  expect(result.status).toBe('candidate');
  if (result.status !== 'candidate') throw new Error(`expected candidate, got ${result.reason}`);
  return result.binding;
}

function rejectionReason(result: { status: string; reason?: string }): string {
  expect(result.status === 'none' || result.status === 'stale' || result.status === 'rejected').toBe(true);
  return String(result.reason);
}

function choiceFailure(result: Awaited<ReturnType<typeof listManagedRuntimes>>): string {
  expect(result.status).toBe('none');
  if (result.status !== 'none') throw new Error('expected no runtime choices');
  return result.reason;
}

describe('Orca CLI runner safety', () => {
  it('builds typed command arguments with explicit scopes and a sanitized environment', async () => {
    const calls: Array<{ file: string; args: readonly string[]; options: OrcaExecFileOptions }> = [];
    const execFile: OrcaExecFile = (file, args, options, callback) => {
      calls.push({ file, args: [...args], options });
      callback(null, '{"ok":true,"result":{},"_meta":{"runtimeId":"rt"}}', '');
      return undefined;
    };
    const runner = createOrcaCliRunner({
      executable: '/opt/orca-cli',
      env: {
        PATH: '/usr/bin',
        HOME: '/home/tester',
        KEEP_ME: 'yes',
        ORCA_ENVIRONMENT: 'paired-name',
        ORCA_PAIRING_CODE: 'orca://pair?code=secret'
      },
      execFile
    });

    await runner.run({ command: 'host list', scope: { kind: 'local' } });
    await runner.run({ command: 'environment list', scope: { kind: 'local' } });
    await runner.run({
      command: 'worktree list',
      scope: { kind: 'local' },
      limit: 200
    });
    await runner.run(
      {
        command: 'worktree list',
        scope: { kind: 'paired', environmentId: RUNTIME_ENV_ID },
        limit: 7
      },
      { timeoutMs: 900, maxOutputBytes: 2048 }
    );

    expect(calls.map(call => call.file)).toEqual([
      '/opt/orca-cli',
      '/opt/orca-cli',
      '/opt/orca-cli',
      '/opt/orca-cli'
    ]);
    expect(calls.map(call => call.args)).toEqual([
      ['host', 'list', '--json'],
      ['environment', 'list', '--json'],
      ['worktree', 'list', '--environment', 'local', '--limit', '200', '--json'],
      ['worktree', 'list', '--environment', RUNTIME_ENV_ID, '--limit', '7', '--json']
    ]);
    for (const call of calls) {
      expect(call.args).not.toContain('--pairing-code');
      expect(call.args.every(argument => typeof argument === 'string')).toBe(true);
      expect(call.options).toMatchObject({
        encoding: 'utf8',
        shell: false,
        killSignal: 'SIGKILL',
        windowsHide: true
      });
      expect(call.options.env).not.toHaveProperty('ORCA_ENVIRONMENT');
      expect(call.options.env).not.toHaveProperty('ORCA_PAIRING_CODE');
      expect(call.options.env).toMatchObject({ PATH: '/usr/bin', HOME: '/home/tester', KEEP_ME: 'yes' });
    }
    expect(calls[0].options).toMatchObject({ timeout: 5000, maxBuffer: 524288 });
    expect(calls[3].options).toMatchObject({ timeout: 900, maxBuffer: 2048 });
  });

  it('uses the platform CLI name by default without requiring ORCA_CLI_COMMAND', async () => {
    const calls: string[] = [];
    const execFile: OrcaExecFile = (file, _args, _options, callback) => {
      calls.push(file);
      callback(null, '{"ok":true,"result":{},"_meta":{"runtimeId":"rt"}}', '');
      return undefined;
    };
    const runner = createOrcaCliRunner({ execFile, env: { PATH: '/usr/bin' } });
    await runner.run({ command: 'host list', scope: { kind: 'local' } });
    expect(calls).toEqual([process.platform === 'linux' ? 'orca-ide' : 'orca']);
  });

  it('rejects malformed scopes, commands and limits before running the CLI', async () => {
    const execFile = vi.fn<OrcaExecFile>();
    const runner = createOrcaCliRunner({ execFile });
    const badRequests: unknown[] = [
      { command: 'host list', scope: { kind: 'paired', environmentId: RUNTIME_ENV_ID } },
      { command: 'environment list', scope: { kind: 'paired', environmentId: RUNTIME_ENV_ID } },
      { command: 'worktree list', scope: { kind: 'paired', environmentId: '' }, limit: 10 },
      { command: 'worktree list', scope: { kind: 'paired', environmentId: ' env-1' }, limit: 10 },
      { command: 'worktree list', scope: { kind: 'paired', environmentId: '-env-1' }, limit: 10 },
      { command: 'worktree list', scope: { kind: 'paired', environmentId: 'env\n1' }, limit: 10 },
      { command: 'worktree list', scope: { kind: 'unknown' }, limit: 10 },
      { command: 'worktree list', scope: { kind: 'local' }, limit: 0 },
      { command: 'worktree list', scope: { kind: 'local' }, limit: 1.5 },
      { command: 'worktree list', scope: { kind: 'local' }, limit: 501 },
      { command: 'ssh', scope: { kind: 'local' } },
      null
    ];
    for (const request of badRequests) {
      await expect(runner.run(request as Parameters<OrcaCliRunner['run']>[0])).rejects.toMatchObject({
        code: 'invalid_request'
      });
    }
    expect(execFile).not.toHaveBeenCalled();
  });

  it('maps process failures to fixed, path-free reasons without relaying stderr', async () => {
    const runnerWith = (callbackError: unknown) =>
      createOrcaCliRunner({
        execFile: (_file, _args, _options, callback) => {
          callback(callbackError, '', `stderr ${STDERR_CANARY}`);
          return undefined;
        }
      });

    const cases: Array<[unknown, string]> = [
      [Object.assign(new Error(`timeout ${STDERR_CANARY}`), { killed: true }), 'cli_timeout'],
      [
        Object.assign(new Error(STDERR_CANARY), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }),
        'cli_output_too_large'
      ],
      [Object.assign(new Error(STDERR_CANARY), { code: 'ENOENT' }), 'cli_unavailable'],
      [Object.assign(new Error(STDERR_CANARY), { code: 'EACCES' }), 'cli_unavailable'],
      [new Error(STDERR_CANARY), 'cli_failed']
    ];
    for (const [error, code] of cases) {
      const runner = runnerWith(error);
      let caught: unknown;
      try {
        await runner.run({ command: 'host list', scope: { kind: 'local' } });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ManagedTargetError);
      expect(caught).toMatchObject({ code });
      expect((caught as Error).message).not.toContain(STDERR_CANARY);
    }

    const abortRunner = runnerWith(Object.assign(new Error(STDERR_CANARY), { name: 'AbortError' }));
    await expect(abortRunner.run({ command: 'host list', scope: { kind: 'local' } })).rejects.toMatchObject({
      code: 'cli_aborted'
    });

    const controller = new AbortController();
    controller.abort();
    const execFile = vi.fn<OrcaExecFile>();
    const preAborted = createOrcaCliRunner({ execFile });
    await expect(
      preAborted.run({ command: 'host list', scope: { kind: 'local' } }, { signal: controller.signal })
    ).rejects.toMatchObject({ code: 'cli_aborted' });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('rejects oversized output even when the runner reports success', async () => {
    const runner = createOrcaCliRunner({
      maxOutputBytes: 16,
      execFile: (_file, _args, _options, callback) => {
        callback(null, `{"ok":true,"result":{"value":"${'x'.repeat(100)}"}}`, '');
        return undefined;
      }
    });
    await expect(runner.run({ command: 'host list', scope: { kind: 'local' } })).rejects.toMatchObject({
      code: 'cli_output_too_large'
    });
  });

  it('executes a real executable without a shell and enforces maxBuffer', async () => {
    const dir = await makeTempDir('texpane-managed-target-');
    try {
      const okScript = path.join(dir, 'fake-orca-ok.sh');
      await fs.writeFile(
        okScript,
        '#!/bin/sh\nprintf \'%s\' \'{"id":"r","ok":true,"result":{"hosts":[]},"_meta":{"runtimeId":"rt"}}\'\n',
        { mode: 0o755 }
      );
      const runner = createOrcaCliRunner({
        executable: okScript,
        env: { PATH: process.env.PATH ?? '' }
      });
      const ok = await runner.run({ command: 'host list', scope: { kind: 'local' } });
      expect(JSON.parse(ok.stdout)).toMatchObject({ ok: true, _meta: { runtimeId: 'rt' } });

      const bigScript = path.join(dir, 'fake-orca-big.sh');
      await fs.writeFile(
        bigScript,
        '#!/bin/sh\ni=0\nwhile [ $i -lt 200 ]; do printf "0123456789"; i=$((i+1)); done\n',
        { mode: 0o755 }
      );
      const smallRunner = createOrcaCliRunner({
        executable: bigScript,
        env: { PATH: process.env.PATH ?? '' },
        maxOutputBytes: 64
      });
      await expect(smallRunner.run({ command: 'host list', scope: { kind: 'local' } })).rejects.toMatchObject({
        code: 'cli_output_too_large'
      });
    } finally {
      await removeDir(dir);
    }
  });
});

describe('managed runtime choices', () => {
  it('lists only verified local runtime choices and never contacts paired hosts', async () => {
    const { deps, requests } = harness(makeWorld());
    const result = await listManagedRuntimes(deps);
    expect(result).toEqual({
      status: 'choices',
      choices: [{ environmentId: RUNTIME_ENV_ID, name: 'build-runtime · build-box' }]
    });
    expect(requests).toEqual([
      { command: 'environment list', scope: { kind: 'local' } },
      { command: 'host list', scope: { kind: 'local' } }
    ]);
    const serialized = JSON.stringify(result);
    for (const secret of [SECRET_CANARY, 'wss://', `paired-${SECRET_CANARY}`, 'endpoints']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('keeps duplicate display names distinct by environment id and filters unverified rows', async () => {
    const secondEnv = {
      ...defaultEnvironments()[0],
      id: 'env-2',
      name: 'build-runtime',
      runtimeId: 'runtime-env-2',
      orcadDeployment: {
        sshTargetId: 'ssh-target-2',
        sshTargetGeneration: 1,
        localPort: 41001,
        remotePort: 41001
      }
    };
    const missingHostEnv = {
      ...defaultEnvironments()[0],
      id: 'env-3',
      name: 'unverified',
      runtimeId: 'runtime-env-3',
      orcadDeployment: {
        sshTargetId: 'ssh-target-3',
        sshTargetGeneration: 1,
        localPort: 41002,
        remotePort: 41002
      }
    };
    const world = makeWorld({
      hosts: [
        ...defaultHosts(),
        { kind: 'ssh', name: 'other-box', id: 'ssh-target-2', selector: '--host ssh:ssh-target-2' },
        { kind: 'environment', name: 'other-runtime', id: 'env-2', selector: '--environment other-runtime' }
      ],
      environments: [defaultEnvironments()[0], secondEnv, missingHostEnv]
    });
    const result = await listManagedRuntimes(harness(world).deps);
    expect(result).toEqual({
      status: 'choices',
      choices: [
        { environmentId: RUNTIME_ENV_ID, name: 'build-runtime · build-box' },
        { environmentId: 'env-2', name: 'build-runtime · other-box' }
      ]
    });
  });

  it('excludes ambiguous associations while retaining other verified choices', async () => {
    const secondTarget = {
      ...defaultEnvironments()[0],
      id: 'env-2',
      name: 'ambiguous',
      runtimeId: 'runtime-env-2'
    };
    const good = {
      ...defaultEnvironments()[0],
      id: 'env-3',
      name: 'good',
      runtimeId: 'runtime-env-3',
      orcadDeployment: {
        sshTargetId: 'ssh-target-3',
        sshTargetGeneration: 4,
        localPort: 41002,
        remotePort: 41002
      }
    };
    const world = makeWorld({
      hosts: [
        ...defaultHosts(),
        { kind: 'ssh', name: 'good-box', id: 'ssh-target-3', selector: '--host ssh:ssh-target-3' },
        { kind: 'environment', name: 'good-runtime', id: 'env-3', selector: '--environment good-runtime' }
      ],
      environments: [defaultEnvironments()[0], secondTarget, good]
    });
    const result = await listManagedRuntimes(harness(world).deps);
    expect(result).toEqual({ status: 'choices', choices: [{ environmentId: 'env-3', name: 'good · good-box' }] });
  });

  it('fails closed with none reasons for ambiguous, unverified, truncated or malformed metadata', async () => {
    const ambiguous = makeWorld({
      environments: [
        defaultEnvironments()[0],
        { ...defaultEnvironments()[0], id: 'env-2', name: 'other', runtimeId: 'runtime-env-2' }
      ]
    });
    expect(choiceFailure(await listManagedRuntimes(harness(ambiguous).deps))).toBe('deployment_ambiguous');
    expect(choiceFailure(await listManagedRuntimes(harness(makeWorld({ environments: [] })).deps))).toBe(
      'runtime_missing'
    );
    expect(
      choiceFailure(
        await listManagedRuntimes(
          harness(makeWorld({ hosts: defaultHosts().filter(row => row.kind !== 'environment') })).deps
        )
      )
    ).toBe('runtime_stale');
    expect(
      choiceFailure(
        await listManagedRuntimes(
          harness(makeWorld({ hosts: defaultHosts().filter(row => row.kind !== 'ssh') })).deps
        )
      )
    ).toBe('ssh_target_missing');
    expect(
      choiceFailure(
        await listManagedRuntimes(
          harness(makeWorld({ environments: [...defaultEnvironments(), ...defaultEnvironments()] })).deps
        )
      )
    ).toBe('runtime_duplicate');
    expect(
      choiceFailure(
        await listManagedRuntimes(
          harness(
            makeWorld({
              environments: [
                {
                  ...defaultEnvironments()[0],
                  orcadDeployment: { sshTargetId: SSH_TARGET_ID }
                }
              ]
            })
          ).deps
        )
      )
    ).toBe('deployment_missing');
    expect(
      choiceFailure(
        await listManagedRuntimes(
          harness(
            makeWorld({
              environments: [
                {
                  ...defaultEnvironments()[0],
                  orcadDeployment: { sshTargetId: SSH_TARGET_ID, sshTargetGeneration: '2' }
                }
              ]
            })
          ).deps
        )
      )
    ).toBe('invalid_cli_output');
    expect(choiceFailure(await listManagedRuntimes(harness(makeWorld({ envListTruncated: true })).deps))).toBe(
      'list_truncated'
    );
    expect(choiceFailure(await listManagedRuntimes(harness(makeWorld({ hostListTruncated: true })).deps))).toBe(
      'list_truncated'
    );
    const timeout = harness(makeWorld(), {
      'environment list': () => {
        throw new ManagedTargetError('cli_timeout');
      }
    });
    expect(choiceFailure(await listManagedRuntimes(timeout.deps))).toBe('cli_timeout');
    expect(timeout.requests.every(request => request.scope.kind === 'local')).toBe(true);
  });
});

describe('managed SSH discovery', () => {
  it('discovers a listed runtime workspace through exact runtime, target and worktree records', async () => {
    const world = makeWorld();
    const { deps, requests } = harness(world);
    const result = await discoverManagedTarget(listedRuntime, deps);
    const binding = candidate(result);

    expect(binding).toEqual(
      expectedBinding({
        discovery: 'listed',
        workspaceHostId: `runtime:${RUNTIME_ENV_ID}`,
        runtimeQuery: 'paired'
      })
    );
    expect(requests).toEqual([
      { command: 'environment list', scope: { kind: 'local' } },
      { command: 'host list', scope: { kind: 'local' } },
      {
        command: 'worktree list',
        scope: { kind: 'paired', environmentId: RUNTIME_ENV_ID },
        limit: 200
      }
    ]);
    const serialized = JSON.stringify(result);
    for (const secret of [SECRET_CANARY, 'wss://', `paired-${SECRET_CANARY}`, 'endpoints']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('discovers a listed SSH workspace using only local CLI scope', async () => {
    const world = makeWorld();
    const { deps, requests } = harness(world);
    const result = await discoverManagedTarget(listedSsh, deps);
    expect(candidate(result)).toEqual(expectedBinding());

    expect(requests).toEqual([
      { command: 'environment list', scope: { kind: 'local' } },
      { command: 'host list', scope: { kind: 'local' } },
      { command: 'worktree list', scope: { kind: 'local' }, limit: 200 }
    ]);
  });

  it('discovers a desktop-unlisted focused workspace from the exact worktree row', async () => {
    const world = makeWorld({
      localWorktrees: [localWorktreeRow({ path: '/srv/unlisted project' })]
    });
    const { deps, requests } = harness(world);
    const result = await discoverManagedTarget(unlisted, deps);
    expect(candidate(result)).toEqual(
      expectedBinding({
        discovery: 'desktop-unlisted',
        projectPath: '/srv/unlisted project'
      })
    );
    expect(requests).toEqual([
      { command: 'worktree list', scope: { kind: 'local' }, limit: 200 },
      { command: 'environment list', scope: { kind: 'local' } },
      { command: 'host list', scope: { kind: 'local' } }
    ]);
  });

  it('matches the workspace only by its exact opaque identifier', async () => {
    const spacedId = ' ws-1 ';
    const world = makeWorld({
      localWorktrees: [
        localWorktreeRow({ id: 'ws-1', path: '/srv/other' }),
        localWorktreeRow({ id: spacedId, path: '/srv/exact' })
      ]
    });
    const { deps } = harness(world);
    const exact = await discoverManagedTarget({ kind: 'desktop-unlisted', workspaceId: spacedId }, deps);
    expect(candidate(exact)).toMatchObject({ workspaceId: spacedId, projectPath: '/srv/exact' });

    const near = await discoverManagedTarget(
      { kind: 'listed', workspaceId: ' ws-1', hostId: `ssh:${SSH_TARGET_ID}`, path: '/srv/other' },
      deps
    );
    expect(rejectionReason(near)).toBe('worktree_missing');

    for (const workspaceId of ['', '   ', 42, null, 'x'.repeat(4097)]) {
      const invalid = await discoverManagedTarget(
        { kind: 'desktop-unlisted', workspaceId } as unknown as ManagedTargetSelection,
        harness(world).deps
      );
      expect(rejectionReason(invalid)).toBe('invalid_request');
    }
  });

  it('never infers an SSH destination from a workspace name, path or extra field', async () => {
    const world = makeWorld({
      hosts: [
        ...defaultHosts(),
        { kind: 'ssh', name: 'other-box', id: 'ssh-target-2', selector: '--host ssh:ssh-target-2' }
      ]
    });
    const selection = {
      kind: 'listed',
      workspaceId: WORKSPACE_ID,
      hostId: `ssh:${SSH_TARGET_ID}`,
      path: '/srv/paper',
      name: 'user@elsewhere.example',
      displayName: 'ssh-target-2',
      project: 'env-2'
    } as unknown as ManagedTargetSelection;
    const result = await discoverManagedTarget(selection, harness(world).deps);
    const binding = candidate(result);
    expect(binding).toMatchObject({
      sshTargetId: SSH_TARGET_ID,
      runtimeId: RUNTIME_ENV_ID,
      projectPath: '/srv/paper'
    });
    expect(JSON.stringify(binding)).not.toContain('elsewhere');

    const localSelection = {
      kind: 'listed',
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      path: '/srv/paper',
      name: 'ssh:ssh-target-1',
      displayName: 'build-box'
    } as unknown as ManagedTargetSelection;
    const localHarness = harness(world);
    const localResult = await discoverManagedTarget(localSelection, localHarness.deps);
    expect(rejectionReason(localResult)).toBe('workspace_local');
    expect(localHarness.requests).toEqual([]);
  });

  it('accepts only an unambiguous safe Orca SSH target name as the destination', async () => {
    for (const name of ['build-box', 'build_1.example']) {
      const world = makeWorld({
        hosts: defaultHosts().map(row => (row.kind === 'ssh' ? { ...row, name } : row))
      });
      const result = await discoverManagedTarget(listedSsh, harness(world).deps);
      expect(candidate(result).sshTargetName).toBe(name);
    }
    for (const name of [
      'build box',
      '-oProxyCommand=bad',
      'user@host',
      'build;rm -rf /',
      '',
      'a'.repeat(65),
      'build/box'
    ]) {
      const world = makeWorld({
        hosts: defaultHosts().map(row => (row.kind === 'ssh' ? { ...row, name } : row))
      });
      const { deps, requests } = harness(world);
      const result = await discoverManagedTarget(listedSsh, deps);
      expect(rejectionReason(result), name).toBe('invalid_alias');
      expect(requests.length).toBeGreaterThan(0);
    }
    expect(isSafeSshDestination('build-box')).toBe(true);
    expect(isSafeSshDestination('-bad')).toBe(false);

    // Duplicate SSH target names are ambiguous even when the target ids differ.
    const duplicate = makeWorld({
      hosts: [...defaultHosts(), { kind: 'ssh', name: 'build-box', id: 'ssh-target-2', connected: true }]
    });
    expect(rejectionReason(await discoverManagedTarget(listedSsh, harness(duplicate).deps))).toBe('invalid_alias');
    const duplicateCase = makeWorld({
      hosts: [...defaultHosts(), { kind: 'ssh', name: 'BUILD-BOX', id: 'ssh-target-2', connected: true }]
    });
    expect(rejectionReason(await discoverManagedTarget(listedSsh, harness(duplicateCase).deps))).toBe(
      'invalid_alias'
    );

    // A missing or control-character target name is malformed CLI output and still fails closed.
    const missingName = makeWorld({
      hosts: defaultHosts().map(row => {
        if (row.kind !== 'ssh') return row;
        const { name: _name, ...rest } = row;
        return rest;
      })
    });
    expect(rejectionReason(await discoverManagedTarget(listedSsh, harness(missingName).deps))).toBe(
      'invalid_cli_output'
    );
    const controlName = makeWorld({
      hosts: defaultHosts().map(row => (row.kind === 'ssh' ? { ...row, name: 'build\nbox' } : row))
    });
    expect(rejectionReason(await discoverManagedTarget(listedSsh, harness(controlName).deps))).toBe(
      'invalid_cli_output'
    );
  });

  it('rejects malformed selections and unsupported hosts before calling the CLI', async () => {
    const world = makeWorld();
    const badSelections: unknown[] = [
      null,
      {},
      { kind: 'listed', workspaceId: WORKSPACE_ID, hostId: 42, path: '/srv/paper' },
      { kind: 'listed', workspaceId: WORKSPACE_ID, hostId: 'local', path: '/srv/paper', name: 'x' },
      { kind: 'listed', workspaceId: WORKSPACE_ID, hostId: `ssh:${SSH_TARGET_ID}`, path: '/srv/\0paper' },
      { kind: 'listed', workspaceId: WORKSPACE_ID, hostId: `ssh:${SSH_TARGET_ID}`, path: '/srv/\npaper' },
      { kind: 'listed', workspaceId: WORKSPACE_ID, hostId: `ssh:${SSH_TARGET_ID}`, path: '' },
      { kind: 'listed', workspaceId: WORKSPACE_ID, hostId: 'container:1', path: '/srv/paper' },
      { kind: 'listed', workspaceId: WORKSPACE_ID, hostId: 'ssh:', path: '/srv/paper' },
      { kind: 'listed', workspaceId: WORKSPACE_ID, hostId: 'runtime:', path: '/srv/paper' },
      { kind: 'listed', workspaceId: WORKSPACE_ID, hostId: 'ssh: ssh-target-1', path: '/srv/paper' }
    ];
    const expected = [
      'invalid_request',
      'invalid_request',
      'invalid_request',
      'workspace_local',
      'invalid_request',
      'invalid_request',
      'invalid_request',
      'unsupported_host',
      'unsupported_host',
      'unsupported_host',
      'unsupported_host'
    ];
    for (let index = 0; index < badSelections.length; index++) {
      const { deps, requests } = harness(world);
      const result = await discoverManagedTarget(badSelections[index] as ManagedTargetSelection, deps);
      expect(rejectionReason(result)).toBe(expected[index]);
      expect(requests).toEqual([]);
    }

    for (const hostId of [null, 'local']) {
      const { deps, requests } = harness(world);
      const result = await discoverManagedTarget(
        { kind: 'listed', workspaceId: WORKSPACE_ID, hostId, path: '/srv/paper' },
        deps
      );
      expect(rejectionReason(result)).toBe('workspace_local');
      expect(requests).toEqual([]);
    }
  });
});

describe('managed SSH discovery fails closed', () => {
  it('rejects missing, duplicate, truncated and incomplete worktree lists', async () => {
    const cases: Array<[World, string]> = [
      [makeWorld({ localWorktrees: [localWorktreeRow({ id: 'ws-2' })] }), 'worktree_missing'],
      [
        makeWorld({ localWorktrees: [localWorktreeRow(), localWorktreeRow({ path: '/srv/other' })] }),
        'worktree_duplicate'
      ],
      [makeWorld({ worktreeTruncated: true }), 'worktree_truncated'],
      [makeWorld({ worktreeTotalCount: 2 }), 'worktree_truncated'],
      [makeWorld({ localWorktrees: [] }), 'worktree_missing']
    ];
    for (const [world, reason] of cases) {
      expect(rejectionReason(await discoverManagedTarget(listedSsh, harness(world).deps))).toBe(reason);
    }
  });

  it('rejects worktrees whose host, path or host scope does not match exactly', async () => {
    const cases: Array<[ManagedTargetSelection, Partial<World>, string]> = [
      [listedSsh, { localWorktrees: [localWorktreeRow({ hostId: 'ssh:ssh-target-2' })] }, 'worktree_mismatch'],
      [listedSsh, { localWorktrees: [localWorktreeRow({ path: '/srv/moved' })] }, 'worktree_mismatch'],
      [listedSsh, { localScope: { hostIds: ['local'], omittedHostIds: [] } }, 'host_not_covered'],
      [
        listedSsh,
        {
          localScope: {
            hostIds: ['local', `ssh:${SSH_TARGET_ID}`],
            omittedHostIds: [`ssh:${SSH_TARGET_ID}`]
          }
        },
        'host_not_covered'
      ],
      [
        listedRuntime,
        { pairedWorktrees: [pairedWorktreeRow({ hostId: `ssh:${SSH_TARGET_ID}` })] },
        'worktree_mismatch'
      ],
      [listedRuntime, { pairedWorktrees: [pairedWorktreeRow({ path: '/srv/moved' })] }, 'worktree_mismatch'],
      [
        listedRuntime,
        { pairedScope: { hostIds: [`ssh:${SSH_TARGET_ID}`], omittedHostIds: [] } },
        'host_not_covered'
      ],
      [listedRuntime, { pairedScope: { hostIds: ['local'], omittedHostIds: ['local'] } }, 'host_not_covered'],
      [listedRuntime, { pairedWorktrees: [pairedWorktreeRow(), pairedWorktreeRow()] }, 'worktree_duplicate'],
      [listedRuntime, { pairedWorktrees: [] }, 'worktree_missing'],
      [listedRuntime, { worktreeTruncated: true }, 'worktree_truncated']
    ];
    for (const [selection, overrides, reason] of cases) {
      const result = await discoverManagedTarget(selection, harness(makeWorld(overrides)).deps);
      expect(rejectionReason(result)).toBe(reason);
    }
  });

  it('rejects missing, duplicate and stale runtime records', async () => {
    const cases: Array<[Partial<World>, Partial<Record<OrcaCliRequest['command'], CliHandler>>, string]> = [
      [{ environments: [] }, {}, 'runtime_missing'],
      [{ environments: [...defaultEnvironments(), ...defaultEnvironments()] }, {}, 'runtime_duplicate'],
      [
        {
          hosts: defaultHosts().filter(row => row.kind !== 'environment')
        },
        {},
        'runtime_stale'
      ],
      [
        {
          hosts: [
            ...defaultHosts(),
            { kind: 'environment', name: 'dup', id: RUNTIME_ENV_ID, selector: '--environment dup' }
          ]
        },
        {},
        'runtime_duplicate'
      ],
      [
        {
          environments: [{ ...defaultEnvironments()[0], orcadDeployment: undefined }]
        },
        {},
        'deployment_missing'
      ],
      [
        {
          environments: [{ ...defaultEnvironments()[0], orcadDeployment: {} }]
        },
        {},
        'deployment_missing'
      ],
      [
        {
          environments: [{ ...defaultEnvironments()[0], orcadDeployment: { sshTargetId: 42 } }]
        },
        {},
        'invalid_cli_output'
      ]
    ];
    for (const [overrides, handlers, reason] of cases) {
      const world = makeWorld(overrides);
      expect(rejectionReason(await discoverManagedTarget(listedRuntime, harness(world, handlers).deps))).toBe(
        reason
      );
    }

    const wrongRuntime = makeWorld({ pairedRuntimeId: 'runtime-other' });
    expect(rejectionReason(await discoverManagedTarget(listedRuntime, harness(wrongRuntime).deps))).toBe(
      'runtime_stale'
    );
  });

  it('rejects missing, duplicate and ambiguous SSH target associations', async () => {
    const cases: Array<[Partial<World>, string]> = [
      [
        {
          hosts: defaultHosts().filter(row => row.kind !== 'ssh')
        },
        'ssh_target_missing'
      ],
      [
        {
          hosts: [
            ...defaultHosts(),
            { kind: 'ssh', name: 'duplicate', id: SSH_TARGET_ID, selector: `--host ssh:${SSH_TARGET_ID}` }
          ]
        },
        'ssh_target_duplicate'
      ]
    ];
    for (const [overrides, reason] of cases) {
      expect(rejectionReason(await discoverManagedTarget(listedRuntime, harness(makeWorld(overrides)).deps))).toBe(
        reason
      );
    }

    const secondTarget = {
      ...defaultEnvironments()[0],
      id: 'env-2',
      name: 'build-runtime-2',
      runtimeId: 'runtime-env-2',
      orcadDeployment: { sshTargetId: SSH_TARGET_ID, sshTargetGeneration: 3, localPort: 41001, remotePort: 41001 }
    };
    const ambiguous = makeWorld({
      environments: [...defaultEnvironments(), secondTarget]
    });
    expect(rejectionReason(await discoverManagedTarget(listedSsh, harness(ambiguous).deps))).toBe(
      'deployment_ambiguous'
    );
    expect(rejectionReason(await discoverManagedTarget(unlisted, harness(ambiguous).deps))).toBe(
      'deployment_ambiguous'
    );

    const unassociated = makeWorld({
      environments: [
        {
          ...defaultEnvironments()[0],
          orcadDeployment: {
            sshTargetId: 'ssh-target-2',
            sshTargetGeneration: 2,
            localPort: 41000,
            remotePort: 41000
          }
        }
      ]
    });
    expect(rejectionReason(await discoverManagedTarget(listedSsh, harness(unassociated).deps))).toBe(
      'deployment_missing'
    );
  });

  it('rejects local or unsupported desktop-unlisted worktrees without guessing', async () => {
    for (const [row, reason] of [
      [localWorktreeRow({ hostId: 'local' }), 'workspace_local'],
      [localWorktreeRow({ hostId: 'runtime:env-1' }), 'unsupported_host'],
      [localWorktreeRow({ hostId: 'container:1' }), 'unsupported_host'],
      [localWorktreeRow({ hostId: '' }), 'invalid_cli_output']
    ] as const) {
      const world = makeWorld({ localWorktrees: [row] });
      expect(rejectionReason(await discoverManagedTarget(unlisted, harness(world).deps))).toBe(reason);
    }
  });

  it('rejects truncated and malformed CLI envelopes with fixed reasons', async () => {
    const truncatedHosts = harness(makeWorld({ hostListTruncated: true }));
    expect(rejectionReason(await discoverManagedTarget(listedSsh, truncatedHosts.deps))).toBe('list_truncated');

    const truncatedEnvs = harness(makeWorld({ envListTruncated: true }));
    expect(rejectionReason(await discoverManagedTarget(listedSsh, truncatedEnvs.deps))).toBe('list_truncated');

    const malformedOutputs: Array<unknown> = [
      'not json',
      JSON.stringify({ id: 'r', ok: true, result: {}, _meta: { runtimeId: 'rt' } }),
      JSON.stringify({ id: 'r', ok: true, result: { hosts: 'nope' }, _meta: { runtimeId: 'rt' } }),
      JSON.stringify({ id: 'r', ok: true, result: { hosts: [] } }),
      JSON.stringify({ id: 'r', ok: false, result: {}, _meta: { runtimeId: 'rt' } })
    ];
    const expected = [
      'invalid_cli_output',
      'invalid_cli_output',
      'invalid_cli_output',
      'invalid_cli_output',
      'cli_failed'
    ];
    for (let index = 0; index < malformedOutputs.length; index++) {
      const h = harness(makeWorld(), {
        'host list': () => malformedOutputs[index]
      });
      const result = await discoverManagedTarget(listedSsh, h.deps);
      expect(rejectionReason(result)).toBe(expected[index]);
      expect(JSON.stringify(result)).not.toContain(SECRET_CANARY);
    }

    const malformedRows: Array<Partial<World>> = [
      { environments: [{ ...defaultEnvironments()[0], runtimeId: '' }] },
      { environments: [{ ...defaultEnvironments()[0], name: 'bad\nname' }] },
      {
        localWorktrees: [localWorktreeRow({ path: '' })],
        worktreeTotalCount: 1
      },
      {
        localWorktrees: [localWorktreeRow({ path: '/srv/\0paper' })]
      },
      {
        localWorktrees: [localWorktreeRow({ hostId: 42 })]
      },
      {
        localScope: { hostIds: 'local' as unknown as string[], omittedHostIds: [] }
      }
    ];
    for (const overrides of malformedRows) {
      const result = await discoverManagedTarget(listedSsh, harness(makeWorld(overrides)).deps);
      expect(rejectionReason(result)).toBe('invalid_cli_output');
    }
  });

  it('maps CLI failures, cancellation and oversized fake output to safe reasons', async () => {
    const timeout = harness(makeWorld(), {
      'environment list': () => {
        throw new ManagedTargetError('cli_timeout');
      }
    });
    expect(rejectionReason(await discoverManagedTarget(listedSsh, timeout.deps))).toBe('cli_timeout');

    const secretError = harness(makeWorld(), {
      'environment list': () => {
        throw new Error(`runner failure ${SECRET_CANARY}`);
      }
    });
    const failed = await discoverManagedTarget(listedSsh, secretError.deps);
    expect(rejectionReason(failed)).toBe('cli_failed');
    expect(JSON.stringify(failed)).not.toContain(SECRET_CANARY);

    const controller = new AbortController();
    controller.abort();
    const abortedHarness = harness(makeWorld(), {}, { signal: controller.signal });
    expect(rejectionReason(await discoverManagedTarget(listedSsh, abortedHarness.deps))).toBe('cli_aborted');
    expect(abortedHarness.requests).toEqual([]);

    const oversized = harness(makeWorld(), {
      'environment list': () => JSON.stringify({ ok: true, result: { environments: [] }, pad: 'x'.repeat(500) })
    });
    expect(
      rejectionReason(await discoverManagedTarget(listedSsh, { ...oversized.deps, maxOutputBytes: 64 }))
    ).toBe('cli_output_too_large');
  });

  it('forwards timeout, output and abort options to an injected runner', async () => {
    const controller = new AbortController();
    const { deps, runOptions } = harness(
      makeWorld(),
      {},
      {
        signal: controller.signal,
        timeoutMs: 1234,
        maxOutputBytes: 4096
      }
    );
    await discoverManagedTarget(listedSsh, deps);
    expect(runOptions[0]).toMatchObject({ timeoutMs: 1234, maxOutputBytes: 4096 });
    expect(runOptions[0]?.signal).toBe(controller.signal);
  });

  it('never requests a paired scope for SSH-host or desktop-unlisted workspaces', async () => {
    for (const selection of [listedSsh, unlisted]) {
      const { deps, requests } = harness(makeWorld());
      expect(candidate(await discoverManagedTarget(selection, deps))).toBeDefined();
      expect(requests.every(request => request.scope.kind === 'local')).toBe(true);
    }

    const failed = harness(makeWorld({ hosts: defaultHosts().filter(row => row.kind !== 'ssh') }));
    expect(rejectionReason(await discoverManagedTarget(listedRuntime, failed.deps))).toBe('ssh_target_missing');
    expect(failed.requests.some(request => request.scope.kind === 'paired')).toBe(false);
  });
});

describe('explicit paired desktop-unlisted discovery', () => {
  it.each([[], ['local']].map(omittedHostIds => ({ omittedHostIds })))(
    'discovers and revalidates a paired project on an empty desktop with omitted hosts $omittedHostIds',
    async ({ omittedHostIds }) => {
      const { deps } = harness(
        pickedWorld({
          localWorktrees: [],
          localScope: { hostIds: [], omittedHostIds }
        })
      );
      const binding = candidate(await discoverManagedTarget(pickedRuntime, deps));
      expect(binding.projectPath).toBe('/srv/paired-only');
      expect(await revalidateManagedTarget({ binding }, deps)).toEqual({ status: 'current', binding });
    }
  );

  it('discovers an explicitly picked paired runtime using only that runtime row', async () => {
    const world = pickedWorld({
      hosts: [
        ...defaultHosts(),
        { kind: 'ssh', name: 'other-box', id: 'ssh-target-2', selector: '--host ssh:ssh-target-2' },
        { kind: 'environment', name: 'other-runtime', id: 'env-2', selector: '--environment other-runtime' }
      ],
      environments: [
        ...defaultEnvironments(),
        {
          ...defaultEnvironments()[0],
          id: 'env-2',
          name: 'other-runtime',
          runtimeId: 'runtime-env-2',
          orcadDeployment: {
            sshTargetId: 'ssh-target-2',
            sshTargetGeneration: 1,
            localPort: 41001,
            remotePort: 41001
          }
        }
      ]
    });
    const { deps, requests } = harness(world);
    const result = await discoverManagedTarget(pickedRuntime, deps);
    expect(candidate(result)).toEqual(
      expectedBinding({
        discovery: 'desktop-unlisted',
        workspaceHostId: `runtime:${RUNTIME_ENV_ID}`,
        runtimeQuery: 'paired',
        projectPath: '/srv/paired-only'
      })
    );
    expect(requests).toEqual([
      { command: 'environment list', scope: { kind: 'local' } },
      { command: 'host list', scope: { kind: 'local' } },
      { command: 'worktree list', scope: { kind: 'local' }, limit: 200 },
      {
        command: 'worktree list',
        scope: { kind: 'paired', environmentId: RUNTIME_ENV_ID },
        limit: 200
      }
    ]);
    const pairedRequests = requests.filter(request => request.scope.kind === 'paired');
    expect(pairedRequests).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(SECRET_CANARY);
    expect(JSON.stringify(result)).not.toContain('/srv/local-only');
  });

  it('selects a runtime by exact environment id even when display names are ambiguous', async () => {
    const world = pickedWorld({
      hosts: [
        ...defaultHosts(),
        { kind: 'ssh', name: 'other-box', id: 'ssh-target-2', selector: '--host ssh:ssh-target-2' },
        { kind: 'environment', name: 'other-runtime', id: 'env-2', selector: '--environment other-runtime' }
      ],
      environments: [
        ...defaultEnvironments(),
        {
          ...defaultEnvironments()[0],
          id: 'env-2',
          name: 'build-runtime',
          runtimeId: 'runtime-env-2',
          orcadDeployment: {
            sshTargetId: 'ssh-target-2',
            sshTargetGeneration: 1,
            localPort: 41001,
            remotePort: 41001
          }
        }
      ],
      pairedRuntimeId: 'runtime-env-2',
      pairedWorktrees: [pairedWorktreeRow({ id: WORKSPACE_ID, path: '/srv/env-2-paired' })]
    });
    const selected = {
      kind: 'desktop-unlisted',
      workspaceId: WORKSPACE_ID,
      environmentId: 'env-2'
    } as const;
    const result = await discoverManagedTarget(selected, harness(world).deps);
    expect(candidate(result)).toEqual(
      expectedBinding({
        discovery: 'desktop-unlisted',
        workspaceHostId: 'runtime:env-2',
        runtimeId: 'env-2',
        runtimeInstanceId: 'runtime-env-2',
        deploymentGeneration: 1,
        runtimeName: 'build-runtime',
        runtimeQuery: 'paired',
        sshTargetId: 'ssh-target-2',
        sshTargetName: 'other-box',
        projectPath: '/srv/env-2-paired'
      })
    );

    const byName = await discoverManagedTarget(
      { kind: 'desktop-unlisted', workspaceId: WORKSPACE_ID, environmentId: 'build-runtime' },
      harness(world).deps
    );
    expect(rejectionReason(byName)).toBe('runtime_missing');
  });

  it('rejects malformed or unknown explicit environment ids before any paired call', async () => {
    const world = pickedWorld();
    for (const environmentId of ['', ' env-1', '-env-1', 'env\n1', 'x'.repeat(513), 42, null]) {
      const { deps, requests } = harness(world);
      const result = await discoverManagedTarget(
        {
          kind: 'desktop-unlisted',
          workspaceId: WORKSPACE_ID,
          environmentId
        } as unknown as ManagedTargetSelection,
        deps
      );
      expect(rejectionReason(result)).toBe('invalid_request');
      expect(requests).toEqual([]);
    }
    const unknown = harness(world);
    const result = await discoverManagedTarget(
      { kind: 'desktop-unlisted', workspaceId: WORKSPACE_ID, environmentId: 'env-unknown' },
      unknown.deps
    );
    expect(rejectionReason(result)).toBe('runtime_missing');
    expect(unknown.requests.some(request => request.scope.kind === 'paired')).toBe(false);
  });

  it('requires exact runtime, deployment and SSH target associations before any paired call', async () => {
    const cases: Array<[Partial<World>, string]> = [
      [{ environments: [] }, 'runtime_missing'],
      [{ environments: [...defaultEnvironments(), ...defaultEnvironments()] }, 'runtime_duplicate'],
      [{ hosts: defaultHosts().filter(row => row.kind !== 'environment') }, 'runtime_stale'],
      [
        {
          hosts: [
            ...defaultHosts(),
            { kind: 'environment', name: 'dup', id: RUNTIME_ENV_ID, selector: '--environment dup' }
          ]
        },
        'runtime_duplicate'
      ],
      [{ environments: [{ ...defaultEnvironments()[0], orcadDeployment: undefined }] }, 'deployment_missing'],
      [
        {
          environments: [{ ...defaultEnvironments()[0], orcadDeployment: { sshTargetId: SSH_TARGET_ID } }]
        },
        'deployment_missing'
      ],
      [
        {
          environments: [
            {
              ...defaultEnvironments()[0],
              orcadDeployment: { sshTargetId: SSH_TARGET_ID, sshTargetGeneration: '2' }
            }
          ]
        },
        'invalid_cli_output'
      ],
      [
        {
          environments: [
            {
              ...defaultEnvironments()[0],
              orcadDeployment: { sshTargetId: 'ssh-target-9', sshTargetGeneration: 2 }
            }
          ]
        },
        'ssh_target_missing'
      ],
      [{ hosts: defaultHosts().filter(row => row.kind !== 'ssh') }, 'ssh_target_missing'],
      [
        {
          hosts: [
            ...defaultHosts(),
            { kind: 'ssh', name: 'duplicate', id: SSH_TARGET_ID, selector: `--host ssh:${SSH_TARGET_ID}` }
          ]
        },
        'ssh_target_duplicate'
      ],
      [
        {
          environments: [
            defaultEnvironments()[0],
            { ...defaultEnvironments()[0], id: 'env-2', name: 'other', runtimeId: 'runtime-env-2' }
          ]
        },
        'deployment_ambiguous'
      ]
    ];
    for (const [overrides, reason] of cases) {
      const { deps, requests } = harness(pickedWorld(overrides));
      expect(rejectionReason(await discoverManagedTarget(pickedRuntime, deps))).toBe(reason);
      expect(requests.some(request => request.scope.kind === 'paired')).toBe(false);
    }
  });

  it('fails closed on conflicting or now-local local inventory before any paired call', async () => {
    const cases: Array<[Partial<World>, string]> = [
      [{ localWorktrees: [localWorktreeRow({ id: WORKSPACE_ID, hostId: 'local' })] }, 'workspace_local'],
      [
        { localWorktrees: [localWorktreeRow({ id: WORKSPACE_ID, hostId: `ssh:${SSH_TARGET_ID}` })] },
        'worktree_mismatch'
      ],
      [
        {
          localWorktrees: [localWorktreeRow({ id: WORKSPACE_ID, hostId: `runtime:${RUNTIME_ENV_ID}` })]
        },
        'worktree_mismatch'
      ],
      [
        {
          localWorktrees: [
            localWorktreeRow({ id: WORKSPACE_ID }),
            localWorktreeRow({ id: WORKSPACE_ID, path: '/srv/duplicate' })
          ]
        },
        'worktree_duplicate'
      ],
      [{ worktreeTruncated: true }, 'worktree_truncated'],
      [{ localScope: { hostIds: ['local'], omittedHostIds: ['local'] } }, 'host_not_covered'],
      [{ localScope: { hostIds: ['local'], omittedHostIds: ['ssh:ssh-target-9'] } }, 'host_not_covered'],
      [{ localScope: { hostIds: [], omittedHostIds: [] } }, 'host_not_covered'],
      [{ localWorktrees: [], localScope: { hostIds: [], omittedHostIds: ['ssh:other'] } }, 'host_not_covered'],
      [
        { localWorktrees: [], localScope: { hostIds: [], omittedHostIds: [] }, worktreeTruncated: true },
        'worktree_truncated'
      ],
      [{ localWorktrees: [localWorktreeRow({ id: WORKSPACE_ID, hostId: '' })] }, 'invalid_cli_output']
    ];
    for (const [overrides, reason] of cases) {
      const { deps, requests } = harness(pickedWorld(overrides));
      expect(rejectionReason(await discoverManagedTarget(pickedRuntime, deps))).toBe(reason);
      expect(requests.some(request => request.scope.kind === 'paired')).toBe(false);
    }
  });

  it('fails closed on paired runtime identity, truncation, host coverage and row mismatches', async () => {
    const cases: Array<[Partial<World>, string]> = [
      [{ pairedRuntimeId: 'runtime-other' }, 'runtime_stale'],
      [{ pairedWorktrees: [] }, 'worktree_missing'],
      [{ pairedWorktrees: [pairedWorktreeRow({ id: 'ws-other' })] }, 'worktree_missing'],
      [{ pairedWorktrees: [pairedWorktreeRow(), pairedWorktreeRow()] }, 'worktree_duplicate'],
      [{ pairedScope: { hostIds: [], omittedHostIds: [] } }, 'host_not_covered'],
      [{ pairedScope: { hostIds: ['local'], omittedHostIds: ['local'] } }, 'host_not_covered'],
      [{ pairedScope: { hostIds: ['runtime:env-2'], omittedHostIds: [] } }, 'host_not_covered'],
      [{ pairedWorktrees: [pairedWorktreeRow({ hostId: `ssh:${SSH_TARGET_ID}` })] }, 'worktree_mismatch'],
      [{ pairedWorktrees: [pairedWorktreeRow({ hostId: 'runtime:env-2' })] }, 'worktree_mismatch'],
      [{ pairedWorktrees: [pairedWorktreeRow({ id: '' })] }, 'invalid_cli_output'],
      [{ pairedWorktrees: [pairedWorktreeRow({ hostId: '' })] }, 'invalid_cli_output'],
      [{ pairedWorktrees: [pairedWorktreeRow({ path: '' })] }, 'invalid_cli_output']
    ];
    for (const [overrides, reason] of cases) {
      expect(
        rejectionReason(await discoverManagedTarget(pickedRuntime, harness(pickedWorld(overrides)).deps))
      ).toBe(reason);
    }

    const truncatedPaired = harness(pickedWorld(), {
      'worktree list': request => {
        if (request.scope.kind !== 'paired') return undefined;
        return envelope(
          {
            worktrees: [pairedWorktreeRow({ id: WORKSPACE_ID, path: '/srv/paired-only' })],
            hostScope: { hostIds: ['local'], omittedHostIds: [] },
            totalCount: 2,
            truncated: true
          },
          PAIRED_RUNTIME_ID
        );
      }
    });
    expect(rejectionReason(await discoverManagedTarget(pickedRuntime, truncatedPaired.deps))).toBe(
      'worktree_truncated'
    );

    const incompletePaired = harness(pickedWorld(), {
      'worktree list': request => {
        if (request.scope.kind !== 'paired') return undefined;
        return envelope(
          {
            worktrees: [pairedWorktreeRow({ id: WORKSPACE_ID, path: '/srv/paired-only' })],
            hostScope: { hostIds: ['local'], omittedHostIds: [] },
            totalCount: 2,
            truncated: false
          },
          PAIRED_RUNTIME_ID
        );
      }
    });
    expect(rejectionReason(await discoverManagedTarget(pickedRuntime, incompletePaired.deps))).toBe(
      'worktree_truncated'
    );

    const runtimeHostWorld = pickedWorld({
      pairedWorktrees: [
        pairedWorktreeRow({
          id: WORKSPACE_ID,
          hostId: `runtime:${RUNTIME_ENV_ID}`,
          path: '/srv/paired-runtime-host'
        })
      ],
      pairedScope: { hostIds: [`runtime:${RUNTIME_ENV_ID}`], omittedHostIds: [] }
    });
    const runtimeHostBinding = candidate(
      await discoverManagedTarget(pickedRuntime, harness(runtimeHostWorld).deps)
    );
    expect(runtimeHostBinding).toMatchObject({
      runtimeQuery: 'paired',
      workspaceHostId: `runtime:${RUNTIME_ENV_ID}`,
      projectPath: '/srv/paired-runtime-host'
    });
  });
});

describe('managed SSH revalidation', () => {
  async function discover(world = makeWorld(), selection: ManagedTargetSelection = listedSsh) {
    const binding = candidate(await discoverManagedTarget(selection, harness(world).deps));
    return binding;
  }

  it('reports a binding as current when every record still matches', async () => {
    const binding = await discover();
    const { deps, requests } = harness(makeWorld());
    const result = await revalidateManagedTarget({ binding }, deps);
    expect(result.status).toBe('current');
    if (result.status === 'current') expect(result.binding).toEqual(binding);
    expect(requests.length).toBeGreaterThan(0);
  });

  it('accepts a fresh matching listed selection and rejects a changed one', async () => {
    const binding = await discover();
    const matching = await revalidateManagedTarget({ binding, selection: listedSsh }, harness(makeWorld()).deps);
    expect(matching.status).toBe('current');

    const changed = await revalidateManagedTarget(
      {
        binding,
        selection: { ...listedSsh, path: '/srv/other' }
      },
      harness(makeWorld()).deps
    );
    expect(changed).toEqual({ status: 'stale', reason: 'binding_changed' });

    const otherWorkspace = await revalidateManagedTarget(
      {
        binding,
        selection: { ...listedSsh, workspaceId: 'ws-2' }
      },
      harness(makeWorld()).deps
    );
    expect(otherWorkspace).toEqual({ status: 'stale', reason: 'binding_changed' });
  });

  it('fails closed when the runtime, SSH target, worktree or CLI changes', async () => {
    const sshBinding = await discover(makeWorld(), listedSsh);
    const sshCases: Array<[Partial<World>, string]> = [
      [{ environments: [] }, 'runtime_missing'],
      [
        {
          hosts: defaultHosts().filter(row => row.kind !== 'environment')
        },
        'runtime_stale'
      ],
      [
        {
          hosts: defaultHosts().filter(row => row.kind !== 'ssh')
        },
        'ssh_target_missing'
      ],
      [
        {
          environments: [
            {
              ...defaultEnvironments()[0],
              orcadDeployment: {
                sshTargetId: 'ssh-target-2',
                sshTargetGeneration: 2,
                localPort: 41000,
                remotePort: 41000
              }
            }
          ]
        },
        'deployment_missing'
      ],
      [{ localWorktrees: [] }, 'worktree_missing'],
      [{ worktreeTruncated: true }, 'worktree_truncated'],
      [{ localWorktrees: [localWorktreeRow({ path: '/srv/moved' })] }, 'worktree_mismatch']
    ];
    for (const [overrides, reason] of sshCases) {
      const result = await revalidateManagedTarget({ binding: sshBinding }, harness(makeWorld(overrides)).deps);
      expect(result).toEqual({ status: 'stale', reason });
    }

    const runtimeBinding = await discover(makeWorld(), listedRuntime);
    expect(
      await revalidateManagedTarget(
        { binding: runtimeBinding },
        harness(makeWorld({ pairedRuntimeId: 'runtime-other' })).deps
      )
    ).toEqual({ status: 'stale', reason: 'runtime_stale' });

    const changedTarget = makeWorld({
      hosts: [
        ...defaultHosts(),
        { kind: 'ssh', name: 'build-box-2', id: 'ssh-target-2', selector: '--host ssh:ssh-target-2' }
      ],
      environments: [
        {
          ...defaultEnvironments()[0],
          orcadDeployment: {
            sshTargetId: 'ssh-target-2',
            sshTargetGeneration: 3,
            localPort: 41000,
            remotePort: 41000
          }
        }
      ]
    });
    expect(await revalidateManagedTarget({ binding: runtimeBinding }, harness(changedTarget).deps)).toEqual({
      status: 'stale',
      reason: 'binding_changed'
    });

    const timeout = harness(makeWorld(), {
      'host list': () => {
        throw new ManagedTargetError('cli_timeout');
      }
    });
    expect(await revalidateManagedTarget({ binding: sshBinding }, timeout.deps)).toEqual({
      status: 'stale',
      reason: 'cli_timeout'
    });
  });

  it('detects a changed desktop-unlisted worktree path as a binding change', async () => {
    const binding = await discover(makeWorld({ localWorktrees: [localWorktreeRow()] }), unlisted);
    const moved = makeWorld({ localWorktrees: [localWorktreeRow({ path: '/srv/moved' })] });
    const result = await revalidateManagedTarget({ binding }, harness(moved).deps);
    expect(result).toEqual({ status: 'stale', reason: 'binding_changed' });
  });

  it('revalidates a picked desktop-unlisted binding implicitly against the same paired runtime', async () => {
    const binding = await discover(pickedWorld(), pickedRuntime);
    const { deps, requests } = harness(pickedWorld());
    const result = await revalidateManagedTarget({ binding }, deps);
    expect(result).toEqual({ status: 'current', binding });
    expect(requests).toEqual([
      { command: 'environment list', scope: { kind: 'local' } },
      { command: 'host list', scope: { kind: 'local' } },
      { command: 'worktree list', scope: { kind: 'local' }, limit: 200 },
      {
        command: 'worktree list',
        scope: { kind: 'paired', environmentId: RUNTIME_ENV_ID },
        limit: 200
      }
    ]);

    const matching = await revalidateManagedTarget(
      { binding, selection: pickedRuntime },
      harness(pickedWorld()).deps
    );
    expect(matching.status).toBe('current');
  });

  it('rejects an explicit different environment id for a picked binding before paired calls', async () => {
    const binding = await discover(pickedWorld(), pickedRuntime);
    const selections: ManagedTargetSelection[] = [
      { kind: 'desktop-unlisted', workspaceId: WORKSPACE_ID, environmentId: 'env-2' },
      { kind: 'desktop-unlisted', workspaceId: WORKSPACE_ID },
      { kind: 'desktop-unlisted', workspaceId: 'ws-2', environmentId: RUNTIME_ENV_ID }
    ];
    for (const selection of selections) {
      const { deps, requests } = harness(pickedWorld());
      expect(await revalidateManagedTarget({ binding, selection }, deps)).toEqual({
        status: 'stale',
        reason: 'binding_changed'
      });
      expect(requests).toEqual([]);
    }
  });

  it('fails closed when a picked runtime identity, generation, path or inventory changes', async () => {
    const binding = await discover(pickedWorld(), pickedRuntime);
    const cases: Array<[Partial<World>, string]> = [
      [
        {
          environments: [{ ...defaultEnvironments()[0], runtimeId: 'runtime-env-1-repaired' }],
          pairedRuntimeId: 'runtime-env-1-repaired'
        },
        'binding_changed'
      ],
      [
        {
          environments: [{ ...defaultEnvironments()[0], runtimeId: 'runtime-env-1-repaired' }],
          pairedRuntimeId: PAIRED_RUNTIME_ID
        },
        'runtime_stale'
      ],
      [
        {
          environments: [
            {
              ...defaultEnvironments()[0],
              orcadDeployment: {
                sshTargetId: SSH_TARGET_ID,
                sshTargetGeneration: 3,
                localPort: 41000,
                remotePort: 41000
              }
            }
          ]
        },
        'binding_changed'
      ],
      [
        { pairedWorktrees: [pairedWorktreeRow({ id: WORKSPACE_ID, path: '/srv/paired-moved' })] },
        'binding_changed'
      ],
      [{ pairedWorktrees: [] }, 'worktree_missing'],
      [{ pairedWorktrees: [pairedWorktreeRow(), pairedWorktreeRow()] }, 'worktree_duplicate'],
      [{ pairedScope: { hostIds: ['local'], omittedHostIds: ['local'] } }, 'host_not_covered'],
      [{ pairedRuntimeId: 'runtime-other' }, 'runtime_stale'],
      [{ environments: [] }, 'runtime_missing']
    ];
    for (const [overrides, reason] of cases) {
      const result = await revalidateManagedTarget({ binding }, harness(pickedWorld(overrides)).deps);
      expect(result).toEqual({ status: 'stale', reason });
    }

    const nowLocal = pickedWorld({
      localWorktrees: [localWorktreeRow({ id: WORKSPACE_ID, hostId: 'local' })],
      pairedWorktrees: [pairedWorktreeRow({ id: WORKSPACE_ID, path: '/srv/paired-only' })]
    });
    const { deps: localDeps, requests: localRequests } = harness(nowLocal);
    expect(await revalidateManagedTarget({ binding }, localDeps)).toEqual({
      status: 'stale',
      reason: 'workspace_local'
    });
    expect(localRequests.some(request => request.scope.kind === 'paired')).toBe(false);
  });

  it('rejects malformed or inconsistent bindings without calling the CLI', async () => {
    const binding = await discover();
    const malformed: unknown[] = [
      null,
      {},
      { ...binding, workspaceId: '' },
      { ...binding, requiresConfirmation: false },
      { ...binding, workspaceHostId: 'ssh:ssh-target-2' },
      { ...binding, runtimeQuery: 'paired' },
      { ...binding, projectPath: '/srv/\0paper' },
      { ...binding, discovery: 'guess' },
      { ...binding, runtimeInstanceId: '' },
      { ...binding, runtimeInstanceId: ' runtime' },
      { ...binding, deploymentGeneration: -1 },
      { ...binding, deploymentGeneration: 1.5 },
      { ...binding, deploymentGeneration: '2' },
      { ...binding, deploymentGeneration: undefined }
    ];
    for (const value of malformed) {
      const { deps, requests } = harness(makeWorld());
      const result = await revalidateManagedTarget({ binding: value as ManagedTargetBinding }, deps);
      expect(result).toEqual({ status: 'stale', reason: 'invalid_binding' });
      expect(requests).toEqual([]);
    }
    for (const sshTargetName of ['', '-bad', 'build box', 'user@host', 'build;rm']) {
      const { deps, requests } = harness(makeWorld());
      const result = await revalidateManagedTarget(
        { binding: { ...binding, sshTargetName } as ManagedTargetBinding },
        deps
      );
      expect(result, sshTargetName).toEqual({ status: 'stale', reason: 'invalid_alias' });
      expect(requests).toEqual([]);
    }
  });

  it('detects a changed, duplicated or unsafe SSH target name as a binding change', async () => {
    const binding = await discover();
    const renamed = makeWorld({
      hosts: defaultHosts().map(row => (row.kind === 'ssh' ? { ...row, name: 'renamed-box' } : row))
    });
    expect(await revalidateManagedTarget({ binding }, harness(renamed).deps)).toEqual({
      status: 'stale',
      reason: 'binding_changed'
    });
    const duplicated = makeWorld({
      hosts: [...defaultHosts(), { kind: 'ssh', name: 'build-box', id: 'ssh-target-2', connected: true }]
    });
    expect(await revalidateManagedTarget({ binding }, harness(duplicated).deps)).toEqual({
      status: 'stale',
      reason: 'invalid_alias'
    });
  });
});

describe('explicit SSH target approval', () => {
  it('approves only an exact verified binding with explicit user approval', () => {
    const binding = expectedBinding();
    const approved = approveManagedTarget({ binding, approved: true });
    expect(approved).toEqual({
      status: 'approved',
      target: {
        ...binding,
        approved: true
      }
    });
    expect(binding).not.toHaveProperty('approved');
    if (approved.status === 'approved') {
      expect(approved.target).not.toHaveProperty('sshAlias');
      expect(approved.target).not.toHaveProperty('suggestedSshAlias');
    }
  });

  it('rejects arbitrary destination or alias overrides', () => {
    const binding = expectedBinding();
    for (const override of [
      { sshAlias: 'other-box' },
      { sshAlias: undefined },
      { destination: 'other-box' },
      { destination: undefined }
    ]) {
      expect(approveManagedTarget({ binding, approved: true, ...override })).toEqual({
        status: 'rejected',
        reason: 'invalid_request'
      });
    }
  });

  it('retains the actual runtime instance and deployment generation in approved targets', () => {
    const binding = expectedBinding({
      discovery: 'desktop-unlisted',
      workspaceHostId: `runtime:${RUNTIME_ENV_ID}`,
      runtimeInstanceId: 'runtime-env-1-repaired',
      deploymentGeneration: 7,
      runtimeQuery: 'paired'
    });
    const approved = approveManagedTarget({ binding, approved: true });
    expect(approved).toEqual({
      status: 'approved',
      target: {
        ...binding,
        approved: true
      }
    });
    if (approved.status === 'approved') {
      expect(approved.target.runtimeInstanceId).toBe('runtime-env-1-repaired');
      expect(approved.target.deploymentGeneration).toBe(7);
    }
  });

  it('rejects missing approval, unsafe target names and malformed bindings', () => {
    const binding = expectedBinding();
    for (const approved of [false, undefined, 'true', 1]) {
      expect(approveManagedTarget({ binding, approved })).toEqual({
        status: 'rejected',
        reason: 'not_approved'
      });
    }
    for (const sshTargetName of [
      '',
      ' build-box',
      'build-box ',
      'build box',
      '-oProxyCommand=bad',
      'user@host',
      'a'.repeat(65),
      42,
      null
    ]) {
      expect(
        approveManagedTarget({ binding: { ...binding, sshTargetName } as ManagedTargetBinding, approved: true })
      ).toEqual({
        status: 'rejected',
        reason: 'invalid_alias'
      });
    }
    for (const badBinding of [
      null,
      {},
      { ...binding, workspaceHostId: 'ssh:ssh-target-2' },
      { ...binding, requiresConfirmation: false },
      { ...binding, runtimeQuery: 'paired' },
      { ...binding, discovery: 'unknown' },
      { ...binding, sshTargetId: '' }
    ]) {
      expect(approveManagedTarget({ binding: badBinding, approved: true })).toEqual({
        status: 'rejected',
        reason: 'invalid_binding'
      });
    }
  });

  it('copies only allowlisted fields into an approved target', () => {
    const binding = {
      ...expectedBinding(),
      endpoint: `wss://${SECRET_CANARY}.invalid`,
      token: SECRET_CANARY
    } as unknown as ManagedTargetBinding;
    const approved = approveManagedTarget({ binding, approved: true });
    expect(approved.status).toBe('approved');
    expect(JSON.stringify(approved)).not.toContain(SECRET_CANARY);
  });

  it('names the verified SSH target in one safe environment label when names differ', () => {
    expect(managedEnvironmentLabel({ runtimeName: 'build-runtime', sshTargetName: 'build-box' })).toBe(
      'build-runtime · build-box'
    );
    expect(managedEnvironmentLabel({ runtimeName: 'build-box', sshTargetName: 'build-box' })).toBe('build-box');
    expect(managedEnvironmentLabel({ runtimeName: '', sshTargetName: 'build-box' })).toBe('build-box');
  });
});

describe('managed target reasons', () => {
  it('has a fixed, path-free message for every reason', () => {
    const reasons = [
      'invalid_request',
      'invalid_binding',
      'not_approved',
      'invalid_alias',
      'workspace_local',
      'unsupported_host',
      'runtime_missing',
      'runtime_duplicate',
      'runtime_stale',
      'deployment_missing',
      'deployment_ambiguous',
      'ssh_target_missing',
      'ssh_target_duplicate',
      'worktree_missing',
      'worktree_duplicate',
      'worktree_mismatch',
      'worktree_truncated',
      'host_not_covered',
      'list_truncated',
      'cli_unavailable',
      'cli_failed',
      'cli_timeout',
      'cli_aborted',
      'cli_output_too_large',
      'invalid_cli_output',
      'binding_changed'
    ] as const;
    for (const reason of reasons) {
      const message = managedTargetMessage(reason);
      expect(message.length).toBeGreaterThan(0);
      expect(message).not.toContain('/srv/');
      expect(message).not.toContain(SECRET_CANARY);
      expect(new ManagedTargetError(reason).code).toBe(reason);
    }
  });
});
