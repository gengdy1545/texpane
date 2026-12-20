import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyStats, ProjectSession, TEXPANE_VERSION, WorkspaceSession } from '@texpane/core';
import activate, { deactivate } from '../../plugin/src/worker.js';
import { selectionInfo } from '../../plugin/src/editor/selection-info.js';
import { computeFingerprint } from '../../plugin/src/fingerprint.js';
import { makeTempDir, removeDir, waitFor, writeText } from '../helpers/fs.js';

const ORCA_CLI = process.platform === 'linux' ? 'orca-ide' : 'orca';

vi.mock('../../plugin/src/managed-assets', () => ({
  getManagedAssets: () => ({
    launcherSource: '#!/bin/sh\n# texpane-remote\n',
    payload: Buffer.from('// managed worker test payload\n'),
    sha256: 'abf9a3034eb1ce20cfc2f713e29f0c0408260c63465d302c094b7147565d643d'
  })
}));

type Handler = (
  input: any,
  context: { panel?: { id: string; surface?: string; contributionId?: string }; signal?: AbortSignal }
) => Promise<any>;

const MAIN_TEX = '\\documentclass{article}\n\\begin{document}\n\\section{Main}\nHello\n\\end{document}\n';
const SECTION_TEX = '\\section{Part A}\nBody\n';
const OTHER_TEX = '\\documentclass{article}\n\\begin{document}\nOther\n\\end{document}\n';
const FIXTURE_PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1012, 0x41), Buffer.from('\n')]);

let tmp: string;
let root: string;
let stateDir: string;
let oldPath: string | undefined;
let handlers: Map<string, Handler>;
let posts: Array<{ event: string; payload: any }>;
let openCalls: any[];
let activeWorkspaceId: string | null;
let workspaces: Array<{
  id: string;
  kind: 'worktree' | 'folder';
  path: string;
  name: string;
  hostId?: string | null;
}>;
let orca: any;

async function setupFakeOrca(): Promise<void> {
  handlers = new Map();
  posts = [];
  openCalls = [];
  activeWorkspaceId = 'ws-1';
  workspaces = [{ id: 'ws-1', kind: 'folder', path: root, name: 'project', hostId: 'local' }];
  orca = {
    events: { on: () => ({ dispose() {} }) },
    host: {
      call: async (method: string, params: any) => {
        if (method === 'statusBar.update') return { ok: true };
        if (method === 'workspace.readContext') {
          return activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null;
        }
        if (method === 'workspace.list') return { workspaces, truncated: false };
        if (method === 'editor.open') {
          openCalls.push(params);
          return { ok: true };
        }
        throw new Error(`unexpected host call ${method}`);
      }
    },
    panels: {
      handle: (name: string, fn: Handler) => handlers.set(name, fn),
      post: (event: string, payload: unknown) => {
        posts.push({ event, payload });
        return Promise.resolve();
      }
    }
  };
}

async function call(name: string, input?: any): Promise<any> {
  return callFrom('panel', name, input);
}

async function callFrom(panelId: string, name: string, input?: any): Promise<any> {
  const handler = handlers.get(name);
  if (!handler) throw new Error(`missing handler ${name}`);
  return handler(input ?? {}, {
    panel: { id: panelId, surface: 'panel', contributionId: 'texpane-panel' }
  });
}

async function callRemote(
  name: string,
  input: any,
  context: {
    panel?: { id: string; surface?: string; contributionId?: string };
    signal?: AbortSignal;
  } = { panel: { id: 'panel-1', surface: 'panel', contributionId: 'texpane-panel' } }
): Promise<any> {
  const handler = handlers.get(name);
  if (!handler) throw new Error(`missing handler ${name}`);
  return handler(input, context);
}

async function ensureSelected(workspaceId = 'ws-1', directory = '.'): Promise<any> {
  let state = await call('texpane.getState', { workspaceId });
  if (state.selection.directory === null) {
    state = await call('texpane.selectProject', {
      workspaceId,
      directory,
      generation: state.selection.generation
    });
  }
  return state;
}

async function generationOf(workspaceId = 'ws-1'): Promise<number> {
  return (await call('texpane.getState', { workspaceId })).selection.generation;
}

async function compileAndWait(workspaceId = 'ws-1'): Promise<any> {
  await ensureSelected(workspaceId);
  const generation = await generationOf(workspaceId);
  await call('texpane.updateConfig', {
    workspaceId,
    trusted: true,
    compileMode: 'manual',
    generation
  });
  await call('texpane.compile', { workspaceId, generation });
  await waitFor(async () => {
    const state = await call('texpane.getState', { workspaceId });
    return state.compile.status === 'success' && state.pdf !== null;
  }, 5000);
  return call('texpane.getState', { workspaceId });
}

function decodeChunk(result: { base64: string }): Buffer {
  return Buffer.from(result.base64, 'base64');
}

async function startWorkerRemoteServer(remoteRoot: string): Promise<{
  port: number;
  close: () => Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      const body = Buffer.from(
        JSON.stringify({ ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2, auth: false })
      );
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) });
      res.end(body);
      return;
    }
    if (req.url === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': connected\n\n');
      return;
    }
    if (req.url === '/api/state') {
      const body = Buffer.from(
        JSON.stringify({
          projectRoot: remoteRoot,
          projectName: 'remote-project',
          trusted: false,
          config: { main: null, engine: 'pdflatex', compileMode: 'manual', trusted: false },
          mainFiles: [],
          mainFile: null,
          mainSource: 'none',
          files: [],
          sourceFiles: [],
          outline: [],
          compile: {
            status: 'idle',
            running: false,
            queued: false,
            startedAt: null,
            finishedAt: null,
            exitCode: null,
            mainFile: null,
            engine: 'pdflatex',
            diagnostics: [],
            errorSummary: null,
            logTail: '',
            pdfRev: null,
            lastSuccess: null,
            runCount: 0,
            pdfStale: false
          },
          pdf: null,
          updatedAt: 1,
          watchEnabled: false,
          serverVersion: TEXPANE_VERSION,
          selection: {
            directory: '.',
            projects: ['.'],
            folders: ['.'],
            generation: 1,
            truncated: false
          }
        })
      );
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) });
      res.end(body);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}

beforeEach(async () => {
  tmp = await makeTempDir();
  root = path.join(tmp, 'project');
  stateDir = path.join(tmp, 'state');
  await fs.mkdir(root, { recursive: true });
  await writeText(root, 'main.tex', MAIN_TEX);
  await writeText(root, 'sections/a.tex', SECTION_TEX);
  await writeText(root, 'other.tex', OTHER_TEX);
  const bin = path.join(tmp, 'bin');
  await fs.mkdir(bin, { recursive: true });
  const pdf = path.join(tmp, 'fixture.pdf');
  await fs.writeFile(pdf, FIXTURE_PDF);
  await fs.writeFile(
    path.join(bin, 'latexmk'),
    `#!/bin/sh
outdir=""
last=""
for a in "$@"; do
  case "$a" in -outdir=*) outdir="\${a#-outdir=}";; esac
  last="$a"
done
base=$(basename "$last" .tex)
mkdir -p "$outdir"
cp "${pdf}" "$outdir/$base.pdf"
echo fake | gzip > "$outdir/$base.synctex.gz"
printf 'ok\\n' > "$outdir/$base.log"
`,
    { mode: 0o755 }
  );
  await fs.writeFile(
    path.join(bin, 'synctex'),
    `#!/bin/sh
root="$(cd "$(dirname "$0")/.." && pwd)/project"
if [ "$1" = "view" ]; then
  printf 'SyncTeX result begin\\nPage:2\\nx:12.5\\ny:34.5\\nW:40\\nH:8\\nSyncTeX result end\\n'
  exit 0
fi
if [ "$1" = "edit" ]; then
  printf 'SyncTeX result begin\\nInput:%s/sections/a.tex\\nLine:2\\nColumn:3\\nSyncTeX result end\\n' "$root"
  exit 0
fi
exit 1
`,
    { mode: 0o755 }
  );
  oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  process.env.TEXPANE_STATE_DIR = stateDir;
  await setupFakeOrca();
  activate(orca);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await deactivate();
  process.env.PATH = oldPath;
  delete process.env.TEXPANE_STATE_DIR;
  await removeDir(tmp);
});

describe('plugin worker', () => {
  it('registers the complete request contract', () => {
    expect([...handlers.keys()].sort()).toEqual([
      'texpane.compile',
      'texpane.consumeGoto',
      'texpane.editorConnection',
      'texpane.editorInit',
      'texpane.editorLocation',
      'texpane.forwardSync',
      'texpane.getState',
      'texpane.listMainFiles',
      'texpane.managedConnect',
      'texpane.managedDiscover',
      'texpane.pdfChunk',
      'texpane.refresh',
      'texpane.remoteDisconnect',
      'texpane.remoteStatus',
      'texpane.reveal',
      'texpane.reverseSync',
      'texpane.selectProject',
      'texpane.stop',
      'texpane.updateConfig',
      'texpane.wordCount'
    ]);
  });

  it('pins sidebar actions to the displayed project and rejects malformed workspace IDs', async () => {
    const state = await call('texpane.getState');
    expect(state.workspaceId).toBe('ws-1');
    activeWorkspaceId = null;
    await expect(call('texpane.refresh', { workspaceId: state.workspaceId })).resolves.toMatchObject({
      mainFile: 'main.tex'
    });
    activeWorkspaceId = 'ws-1';
    const generation = state.selection.generation;
    for (const workspaceId of ['', {}, 'w'.repeat(4097)]) {
      await expect(call('texpane.updateConfig', { workspaceId, trusted: true, generation })).rejects.toMatchObject(
        {
          code: 'invalid_params'
        }
      );
    }
    expect((await call('texpane.getState')).trusted).toBe(false);
  });

  it('serializes independent config patches and survives a rejected patch', async () => {
    const generation = await generationOf();
    await Promise.all([
      call('texpane.updateConfig', { main: 'main.tex', generation }),
      call('texpane.updateConfig', { engine: 'xelatex', generation })
    ]);
    await expect(call('texpane.updateConfig', { main: '../no.tex', generation })).rejects.toThrow();
    const state = await call('texpane.updateConfig', { compileMode: 'manual', generation });
    expect(state.config).toMatchObject({ main: 'main.tex', engine: 'xelatex', compileMode: 'manual' });
  });

  it('reports errors when no workspace is focused', async () => {
    activeWorkspaceId = null;
    await expect(call('texpane.getState')).rejects.toMatchObject({ code: 'no_workspace' });
    const init = await call('texpane.editorInit', {
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    expect(init).toMatchObject({
      path: null,
      match: 'unavailable',
      local: false,
      code: 'no_workspace'
    });
  });

  it('requires remote connections for remote hosts and rejects unsafe local workspaces', async () => {
    workspaces[0].hostId = 'ssh:build-box';
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'remote_not_connected'
    });
    const remoteInit = await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    expect(remoteInit).toMatchObject({
      match: 'unavailable',
      local: false,
      workspaceId: 'ws-1',
      code: 'remote_not_connected'
    });
    expect(remoteInit.error).toContain('remote workspace');
    expect(remoteInit.error).not.toContain('ssh:build-box');

    workspaces[0] = { id: 'ws-1', kind: 'folder', path: root, name: 'project', hostId: 'runtime:container' };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'remote_not_connected'
    });

    workspaces[0] = {
      id: 'ws-1',
      kind: 'folder',
      path: '\\\\server\\share\\project',
      name: 'project',
      hostId: 'local'
    };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });

    workspaces[0] = {
      id: 'ws-1',
      kind: 'folder',
      path: '//server/share/project',
      name: 'project',
      hostId: 'local'
    };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });

    workspaces[0] = { id: 'ws-1', kind: 'folder', path: 'relative/project', name: 'project', hostId: 'local' };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });

    // Only explicit local rows and documented hostless project groups are local.
    workspaces[0] = { id: 'ws-1', kind: 'folder', path: root, name: 'unknown' };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });
    workspaces[0] = { id: 'ws-1', kind: 'folder', path: root, name: 'project', hostId: 'local' };
    expect((await call('texpane.getState', { workspaceId: 'ws-1' })).mainFile).toBe('main.tex');
    workspaces[0] = { id: 'ws-1', kind: 'folder', path: root, name: 'project', hostId: null };
    expect((await call('texpane.getState', { workspaceId: 'ws-1' })).mainFile).toBe('main.tex');
    workspaces[0] = { id: 'ws-1', kind: 'worktree', path: root, name: 'project', hostId: null };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });
    workspaces[0] = { id: 'ws-1', kind: 'folder', path: root, name: 'project', hostId: 'local ' };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });
  });

  it('authorizes remote control from the worker panel context and ignores payload panel ids', async () => {
    const panel = { id: 'test-panel', surface: 'panel', contributionId: 'panel' };
    for (const [name, payload] of [
      ['texpane.remoteStatus', {}],
      ['texpane.remoteDisconnect', { targetToken: 'token' }],
      ['texpane.managedDiscover', { targetToken: 'token' }],
      ['texpane.managedConnect', { targetToken: 'token', candidateToken: 'token', approved: true }],
      ['texpane.listMainFiles', { workspaceId: 'ws-1', generation: 1, offset: 0 }],
      ['texpane.selectProject', { workspaceId: 'ws-1', directory: '.', generation: 1 }]
    ] as const) {
      for (const context of [
        { panel: undefined },
        { panel: null },
        { panel: { id: 'test-panel', surface: 'editor' } },
        { panel: { id: '', surface: 'panel' } },
        { panel: { id: '   ', surface: 'panel' } },
        { panel: { id: 42, surface: 'panel' } }
      ]) {
        await expect(callRemote(name, payload, context as any)).rejects.toMatchObject({
          code: 'not_permitted'
        });
      }
    }
    await expect(
      callRemote('texpane.remoteStatus', { panelId: 'texpane-panel' }, { panel })
    ).resolves.toMatchObject({ target: 'local', phase: 'idle' });
    await expect(
      callRemote(
        'texpane.managedConnect',
        { targetToken: 'missing', candidateToken: 'missing', approved: true },
        { panel }
      )
    ).resolves.toMatchObject({ target: 'none', code: 'managed_target_changed' });
    await expect(callRemote('texpane.remoteConnect', {}, { panel })).rejects.toThrow();

    workspaces[0].hostId = 'ssh:build-box';
    const status = await callRemote('texpane.remoteStatus', { panelId: 'unrelated' }, { panel });
    expect(status).toMatchObject({ target: 'remote', phase: 'idle' });
    expect(typeof status.targetToken).toBe('string');
    await expect(
      callRemote(
        'texpane.managedConnect',
        { targetToken: status.targetToken, candidateToken: 'unissued', approved: true },
        { panel }
      )
    ).resolves.toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'remote_not_connected'
    });

    const otherPanel = { id: 'other-panel', surface: 'panel', contributionId: 'panel' };
    await expect(
      callRemote('texpane.managedDiscover', { targetToken: status.targetToken }, { panel: otherPanel })
    ).resolves.toEqual({ kind: 'error', code: 'managed_target_changed' });
    await expect(
      callRemote('texpane.remoteDisconnect', { targetToken: status.targetToken }, { panel: otherPanel })
    ).resolves.toMatchObject({ target: 'none', phase: 'idle', code: 'target_changed' });
  });

  it('connects a listed workspace through the managed SSH worker path and tears it down on deactivate', async () => {
    const token = 'worker-managed-token-1234567890';
    const remoteRoot = '/srv/remote';
    const server = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        const body = Buffer.from(
          JSON.stringify({ ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2, auth: false })
        );
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) });
        res.end(body);
        return;
      }
      if (req.url === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(': connected\n\n');
        return;
      }
      if (req.url === '/api/state') {
        const body = Buffer.from(
          JSON.stringify({
            projectRoot: remoteRoot,
            projectName: 'remote-project',
            trusted: false,
            config: { main: null, engine: 'pdflatex', compileMode: 'manual', trusted: false },
            mainFiles: [],
            mainFile: null,
            mainSource: 'none',
            files: [],
            sourceFiles: [],
            outline: [],
            compile: {
              status: 'idle',
              running: false,
              queued: false,
              startedAt: null,
              finishedAt: null,
              exitCode: null,
              mainFile: null,
              engine: 'pdflatex',
              diagnostics: [],
              errorSummary: null,
              logTail: '',
              pdfRev: null,
              lastSuccess: null,
              runCount: 0,
              pdfStale: false
            },
            pdf: null,
            updatedAt: 1,
            watchEnabled: false,
            serverVersion: TEXPANE_VERSION,
            selection: {
              directory: '.',
              projects: ['.'],
              folders: ['.'],
              generation: 1,
              truncated: false
            }
          })
        );
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) });
        res.end(body);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const bin = path.join(tmp, 'bin');
    const pidDir = path.join(tmp, 'pids');
    await fs.mkdir(pidDir, { recursive: true });
    const oldBinDir = process.env.ORCA_CLI_BIN_DIR;
    const oldCommand = process.env.ORCA_CLI_COMMAND;
    const panel = { id: 'test-panel', surface: 'panel', contributionId: 'panel' };
    try {
      await fs.writeFile(
        path.join(bin, ORCA_CLI),
        `#!/bin/sh
case "$1 $2" in
  "host list") printf '%s' '{"id":"1","ok":true,"result":{"hosts":[{"kind":"local","id":"local","name":"this"},{"kind":"ssh","id":"host-1","name":"build-box","connected":true},{"kind":"environment","id":"env-1","name":"build-runtime"}]},"_meta":{"runtimeId":"runtime-local"}}' ;;
  "environment list") printf '%s' '{"id":"2","ok":true,"result":{"environments":[{"id":"env-1","name":"build-runtime","runtimeId":"runtime-1","orcadDeployment":{"kind":"ssh","sshTargetId":"host-1","sshTargetGeneration":2}}]},"_meta":{"runtimeId":"runtime-local"}}' ;;
  "worktree list") printf '%s' '{"id":"3","ok":true,"result":{"worktrees":[{"id":"ws-1","hostId":"ssh:host-1","path":"/srv/remote"}],"hostScope":{"hostIds":["local","ssh:host-1"],"omittedHostIds":[]},"totalCount":1,"truncated":false},"_meta":{"runtimeId":"runtime-local"}}' ;;
esac
`,
        { mode: 0o755 }
      );
      await fs.writeFile(
        path.join(bin, 'ssh'),
        `#!/bin/sh
case " $* " in
  *" -G "*)
    dest=""
    for a in "$@"; do dest="$a"; done
    printf 'host %s\nhostname %s\nbatchmode yes\nexitonforwardfailure yes\n' "$dest" "$dest"
    printf 'debug1: /fake/config line 1: Applying options for %s\n' "$dest" >&2
    exit 0 ;;
  *" -N "*)
    printf 'debug1: Local connections to 127.0.0.1:${port} forwarded to remote address 127.0.0.1:${port}\\ndebug1: Local forwarding listening on 127.0.0.1 port ${port}.\\ndebug1: channel 0: new port-listener [port listener] (inactive timeout: 0)\\ndebug1: Entering interactive session.\\n' >&2
    echo $$ > "${pidDir}/tunnel.pid"
    exec sleep 30
    ;;
  *)
    printf '{"url":"http://127.0.0.1:${port}/","launchUrl":"http://127.0.0.1:${port}/#token=${token}","token":"${token}","port":${port},"host":"127.0.0.1","projectRoot":"/srv/remote","stateDir":"/tmp/texpane-managed-state","version":"0.2.0"}\\n'
    echo $$ > "${pidDir}/launcher.pid"
    cat >/dev/null
    ;;
esac
`,
        { mode: 0o755 }
      );
      process.env.ORCA_CLI_BIN_DIR = bin;
      delete process.env.ORCA_CLI_COMMAND;
      activate(orca);
      workspaces = [{ id: 'ws-1', kind: 'worktree', name: 'remote', path: remoteRoot, hostId: 'ssh:host-1' }];
      const status = await callRemote('texpane.remoteStatus', {}, { panel });
      expect(status).toMatchObject({ target: 'remote', phase: 'idle' });
      expect(status.environment).toBeUndefined();
      const repeatedStatus = await callRemote('texpane.remoteStatus', {}, { panel });
      expect(repeatedStatus.targetToken).toBe(status.targetToken);
      const discovered = await callRemote(
        'texpane.managedDiscover',
        { targetToken: status.targetToken },
        { panel }
      );
      expect(discovered).toMatchObject({
        kind: 'confirm',
        environment: expect.stringMatching(/build-runtime/i)
      });
      expect(Object.keys(discovered).sort()).toEqual(['candidateToken', 'environment', 'kind']);
      expect(JSON.stringify(discovered)).not.toContain(remoteRoot);
      expect(JSON.stringify(discovered)).not.toContain('projectPath');
      expect(JSON.stringify(discovered)).not.toContain('suggestedAlias');
      const connected = await callRemote(
        'texpane.managedConnect',
        {
          targetToken: status.targetToken,
          candidateToken: discovered.candidateToken,
          approved: true
        },
        { panel }
      );
      expect(connected).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: expect.stringMatching(/build-runtime/i)
      });
      expect(connected.targetToken).toBe(status.targetToken);
      const connectedStatus = await callRemote('texpane.remoteStatus', {}, { panel });
      expect(connectedStatus).toMatchObject({
        phase: 'connected',
        environment: expect.stringMatching(/build-runtime/i)
      });
      expect(connectedStatus.targetToken).toBe(status.targetToken);
      expect(JSON.stringify(connected)).not.toContain(remoteRoot);
      expect(JSON.stringify(connected)).not.toContain(token);
      expect(JSON.stringify(connected)).not.toContain('host-1');
      expect(await call('texpane.getState', { workspaceId: 'ws-1' })).toMatchObject({
        workspaceId: 'ws-1',
        mainFile: null
      });
      const launcherPid = Number(await fs.readFile(path.join(pidDir, 'launcher.pid'), 'utf8'));
      const tunnelPid = Number(await fs.readFile(path.join(pidDir, 'tunnel.pid'), 'utf8'));
      expect(Number.isInteger(launcherPid)).toBe(true);
      expect(Number.isInteger(tunnelPid)).toBe(true);
      await deactivate();
      for (const pid of [launcherPid, tunnelPid]) {
        await waitFor(() => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        }, 5000);
      }
    } finally {
      if (oldBinDir === undefined) delete process.env.ORCA_CLI_BIN_DIR;
      else process.env.ORCA_CLI_BIN_DIR = oldBinDir;
      if (oldCommand === undefined) delete process.env.ORCA_CLI_COMMAND;
      else process.env.ORCA_CLI_COMMAND = oldCommand;
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('rejects replayed old-generation actions after reconnecting the same workspace id', async () => {
    const token = 'worker-reconnect-token-1234567890';
    const remoteRoot = '/srv/remote';
    let selection = {
      directory: '.',
      projects: ['.', 'appendix'],
      folders: ['.', 'appendix'],
      generation: 1,
      truncated: false
    };
    let config = { main: null as string | null, engine: 'pdflatex', compileMode: 'manual', trusted: false };
    const patches: any[] = [];
    const currentState = () => ({
      projectRoot: remoteRoot,
      projectName: 'remote-project',
      trusted: config.trusted,
      config: { ...config },
      mainFiles: [],
      mainFile: null,
      mainSource: 'none',
      files: [],
      sourceFiles: [],
      outline: [],
      compile: {
        status: 'idle',
        running: false,
        queued: false,
        startedAt: null,
        finishedAt: null,
        exitCode: null,
        mainFile: null,
        engine: 'pdflatex',
        diagnostics: [],
        errorSummary: null,
        logTail: '',
        pdfRev: null,
        lastSuccess: null,
        runCount: 0,
        pdfStale: false
      },
      pdf: null,
      updatedAt: 1,
      watchEnabled: false,
      serverVersion: TEXPANE_VERSION,
      selection: { ...selection }
    });
    const readBody = (req: http.IncomingMessage): Promise<any> =>
      new Promise(resolve => {
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(Buffer.from(chunk)));
        req.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
          } catch {
            resolve({});
          }
        });
      });
    const server = http.createServer((req, res) => {
      const json = (status: number, body: unknown) => {
        const data = Buffer.from(JSON.stringify(body));
        res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': String(data.length) });
        res.end(data);
      };
      if (req.url === '/api/health') {
        json(200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2, auth: false });
        return;
      }
      if (req.url === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(': connected\n\n');
        return;
      }
      if (req.url === '/api/state' && req.method === 'GET') {
        json(200, currentState());
        return;
      }
      if (req.url === '/api/select-project' && req.method === 'POST') {
        void readBody(req).then(body => {
          if (body.generation !== selection.generation) {
            json(409, { error: { code: 'stale_generation', message: 'The workspace selection changed.' } });
            return;
          }
          selection = {
            ...selection,
            directory: String(body.directory),
            generation: selection.generation + 1
          };
          json(200, { state: currentState() });
        });
        return;
      }
      if (req.url === '/api/config' && req.method === 'PATCH') {
        void readBody(req).then(body => {
          patches.push(body);
          config = { ...config, ...body };
          json(200, { config: { ...config }, state: currentState() });
        });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const bin = path.join(tmp, 'bin');
    const pidDir = path.join(tmp, 'pids-reconnect');
    await fs.mkdir(bin, { recursive: true });
    await fs.mkdir(pidDir, { recursive: true });
    const oldBinDir = process.env.ORCA_CLI_BIN_DIR;
    const oldCommand = process.env.ORCA_CLI_COMMAND;
    const panel = { id: 'test-panel', surface: 'panel', contributionId: 'panel' };
    try {
      await fs.writeFile(
        path.join(bin, ORCA_CLI),
        `#!/bin/sh
case "$1 $2" in
  "host list") printf '%s' '{"id":"1","ok":true,"result":{"hosts":[{"kind":"local","id":"local","name":"this"},{"kind":"ssh","id":"host-1","name":"build-box","connected":true},{"kind":"environment","id":"env-1","name":"build-runtime"}]},"_meta":{"runtimeId":"runtime-local"}}' ;;
  "environment list") printf '%s' '{"id":"2","ok":true,"result":{"environments":[{"id":"env-1","name":"build-runtime","runtimeId":"runtime-1","orcadDeployment":{"kind":"ssh","sshTargetId":"host-1","sshTargetGeneration":2}}]},"_meta":{"runtimeId":"runtime-local"}}' ;;
  "worktree list") printf '%s' '{"id":"3","ok":true,"result":{"worktrees":[{"id":"ws-1","hostId":"ssh:host-1","path":"/srv/remote"}],"hostScope":{"hostIds":["local","ssh:host-1"],"omittedHostIds":[]},"totalCount":1,"truncated":false},"_meta":{"runtimeId":"runtime-local"}}' ;;
esac
`,
        { mode: 0o755 }
      );
      await fs.writeFile(
        path.join(bin, 'ssh'),
        `#!/bin/sh
case " $* " in
  *" -G "*)
    dest=""
    for a in "$@"; do dest="$a"; done
    printf 'host %s\\nhostname %s\\nbatchmode yes\\nexitonforwardfailure yes\\n' "$dest" "$dest"
    printf 'debug1: /fake/config line 1: Applying options for %s\\n' "$dest" >&2
    exit 0 ;;
  *" -N "*)
    printf 'debug1: Local connections to 127.0.0.1:${port} forwarded to remote address 127.0.0.1:${port}\\ndebug1: Local forwarding listening on 127.0.0.1 port ${port}.\\ndebug1: channel 0: new port-listener [port listener] (inactive timeout: 0)\\ndebug1: Entering interactive session.\\n' >&2
    echo $$ > "${pidDir}/tunnel.pid"
    exec sleep 30
    ;;
  *)
    printf '{"url":"http://127.0.0.1:${port}/","launchUrl":"http://127.0.0.1:${port}/#token=${token}","token":"${token}","port":${port},"host":"127.0.0.1","projectRoot":"/srv/remote","stateDir":"/tmp/texpane-managed-state","version":"0.2.0"}\\n'
    echo $$ > "${pidDir}/launcher.pid"
    cat >/dev/null
    ;;
esac
`,
        { mode: 0o755 }
      );
      process.env.ORCA_CLI_BIN_DIR = bin;
      delete process.env.ORCA_CLI_COMMAND;
      activate(orca);
      workspaces = [{ id: 'ws-1', kind: 'worktree', name: 'remote', path: remoteRoot, hostId: 'ssh:host-1' }];
      const connect = async () => {
        const status = await callRemote('texpane.remoteStatus', {}, { panel });
        const discovered = await callRemote(
          'texpane.managedDiscover',
          { targetToken: status.targetToken },
          { panel }
        );
        expect(discovered.kind).toBe('confirm');
        return callRemote(
          'texpane.managedConnect',
          {
            targetToken: status.targetToken,
            candidateToken: discovered.candidateToken,
            approved: true
          },
          { panel }
        );
      };

      const first = await connect();
      expect(first).toMatchObject({ phase: 'connected' });
      const initial = await call('texpane.getState', { workspaceId: 'ws-1' });
      expect(initial.selection).toMatchObject({ directory: '.', generation: 1 });
      const selectedA = await call('texpane.selectProject', {
        workspaceId: 'ws-1',
        directory: 'appendix',
        generation: initial.selection.generation
      });
      expect(selectedA.selection).toMatchObject({ directory: 'appendix' });
      const oldGeneration = selectedA.selection.generation;
      expect(oldGeneration).not.toBe(initial.selection.generation);

      const disconnected = await callRemote(
        'texpane.remoteDisconnect',
        { targetToken: first.targetToken },
        { panel }
      );
      expect(disconnected.phase).toBe('disconnected');

      // A replacement remote session starts its own generations over at 1.
      selection = { ...selection, directory: '.', generation: 1 };
      config = { main: null, engine: 'pdflatex', compileMode: 'manual', trusted: false };
      patches.length = 0;

      const second = await connect();
      expect(second).toMatchObject({ phase: 'connected' });
      const restarted = await call('texpane.getState', { workspaceId: 'ws-1' });
      expect(restarted.selection).toMatchObject({ directory: '.', generation: 3 });
      expect(restarted.selection.generation).not.toBe(oldGeneration);
      const selectedB = await call('texpane.selectProject', {
        workspaceId: 'ws-1',
        directory: 'appendix',
        generation: restarted.selection.generation
      });
      expect(selectedB.selection).toMatchObject({ directory: 'appendix', generation: 4 });
      expect(selectedB.selection.generation).not.toBe(oldGeneration);

      await expect(
        call('texpane.updateConfig', {
          workspaceId: 'ws-1',
          trusted: true,
          generation: oldGeneration
        })
      ).rejects.toMatchObject({ code: 'stale_selection' });
      expect(patches).toHaveLength(0);
      expect((await call('texpane.getState', { workspaceId: 'ws-1' })).trusted).toBe(false);
    } finally {
      if (oldBinDir === undefined) delete process.env.ORCA_CLI_BIN_DIR;
      else process.env.ORCA_CLI_BIN_DIR = oldBinDir;
      if (oldCommand === undefined) delete process.env.ORCA_CLI_COMMAND;
      else process.env.ORCA_CLI_COMMAND = oldCommand;
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('reuses managed choices and reports continuity through the worker panel handlers', async () => {
    const token = 'worker-managed-token-2234567890';
    const remoteRoot = '/srv/remote';
    const server = await startWorkerRemoteServer(remoteRoot);
    const bin = path.join(tmp, 'bin-unlisted');
    const pidDir = path.join(tmp, 'pids-unlisted');
    await fs.mkdir(bin, { recursive: true });
    await fs.mkdir(pidDir, { recursive: true });
    const oldBinDir = process.env.ORCA_CLI_BIN_DIR;
    const oldCommand = process.env.ORCA_CLI_COMMAND;
    const oldWorkerPath = process.env.PATH;
    const panel = { id: 'test-panel', surface: 'panel', contributionId: 'panel' };
    try {
      await fs.writeFile(
        path.join(bin, ORCA_CLI),
        `#!/bin/sh
case "$1 $2" in
  "host list") printf '%s' '{"id":"1","ok":true,"result":{"hosts":[{"kind":"local","id":"local","name":"this"},{"kind":"ssh","id":"host-1","name":"build-box","connected":true},{"kind":"ssh","id":"host-2","name":"other-box","connected":true},{"kind":"environment","id":"env-1","name":"build-runtime"},{"kind":"environment","id":"env-2","name":"preview-runtime"}]},"_meta":{"runtimeId":"runtime-local"}}' ;;
  "environment list") printf '%s' '{"id":"2","ok":true,"result":{"environments":[{"id":"env-1","name":"build-runtime","runtimeId":"runtime-1","orcadDeployment":{"kind":"ssh","sshTargetId":"host-1","sshTargetGeneration":2}},{"id":"env-2","name":"preview-runtime","runtimeId":"runtime-1","orcadDeployment":{"kind":"ssh","sshTargetId":"host-2","sshTargetGeneration":2}}]},"_meta":{"runtimeId":"runtime-local"}}' ;;
  "worktree list")
    case "$4" in
      env-1|env-2) printf '%s' '{"id":"3","ok":true,"result":{"worktrees":[{"id":"ws-u","hostId":"local","path":"/srv/remote"}],"hostScope":{"hostIds":["local"],"omittedHostIds":[]},"totalCount":1,"truncated":false},"_meta":{"runtimeId":"runtime-1"}}' ;;
      *) printf '%s' '{"id":"3","ok":true,"result":{"worktrees":[],"hostScope":{"hostIds":["local"],"omittedHostIds":[]},"totalCount":0,"truncated":false},"_meta":{"runtimeId":"runtime-local"}}' ;;
    esac ;;
esac
`,
        { mode: 0o755 }
      );
      await fs.writeFile(
        path.join(bin, 'ssh'),
        `#!/bin/sh
case " $* " in
  *" -G "*)
    dest=""
    for a in "$@"; do dest="$a"; done
    printf 'host %s\nhostname %s\nbatchmode yes\nexitonforwardfailure yes\n' "$dest" "$dest"
    printf 'debug1: /fake/config line 1: Applying options for %s\n' "$dest" >&2
    exit 0 ;;
  *" -N "*)
    printf 'debug1: Local connections to 127.0.0.1:${server.port} forwarded to remote address 127.0.0.1:${server.port}\\ndebug1: Local forwarding listening on 127.0.0.1 port ${server.port}.\\ndebug1: channel 0: new port-listener [port listener] (inactive timeout: 0)\\ndebug1: Entering interactive session.\\n' >&2
    echo $$ > "${pidDir}/tunnel.pid"
    exec sleep 30
    ;;
  *)
    printf '{"url":"http://127.0.0.1:${server.port}/","launchUrl":"http://127.0.0.1:${server.port}/#token=${token}","token":"${token}","port":${server.port},"host":"127.0.0.1","projectRoot":"/srv/remote","stateDir":"/tmp/texpane-managed-state","version":"0.2.0"}\\n'
    echo $$ > "${pidDir}/launcher.pid"
    cat >/dev/null
    ;;
esac
`,
        { mode: 0o755 }
      );
      process.env.ORCA_CLI_BIN_DIR = bin;
      delete process.env.ORCA_CLI_COMMAND;
      process.env.PATH = `${bin}:${oldWorkerPath ?? ''}`;
      activate(orca);
      workspaces = [];
      activeWorkspaceId = 'ws-u';

      const status = await callRemote('texpane.remoteStatus', {}, { panel });
      expect(status).toMatchObject({ target: 'remote', phase: 'idle' });
      expect(status.environment).toBeUndefined();
      const repeatedStatus = await callRemote('texpane.remoteStatus', {}, { panel });
      expect(repeatedStatus.targetToken).toBe(status.targetToken);
      const list = await callRemote('texpane.managedDiscover', { targetToken: status.targetToken }, { panel });
      expect(list.kind).toBe('choose');
      if (list.kind !== 'choose') throw new Error('expected choose');
      expect(list.choices.map((choice: { label: string }) => choice.label)).toEqual([
        'build-runtime · build-box',
        'preview-runtime · other-box'
      ]);
      expect(JSON.stringify(list)).not.toContain('env-1');
      expect(JSON.stringify(list)).not.toContain('env-2');

      const selectA = await callRemote(
        'texpane.managedDiscover',
        { targetToken: status.targetToken, choiceToken: list.choices[0].choiceToken },
        { panel }
      );
      expect(selectA).toMatchObject({ kind: 'confirm', environment: expect.stringMatching(/build-runtime/i) });
      const selectB = await callRemote(
        'texpane.managedDiscover',
        { targetToken: status.targetToken, choiceToken: list.choices[1].choiceToken },
        { panel }
      );
      expect(selectB).toMatchObject({ kind: 'confirm', environment: expect.stringMatching(/preview-runtime/i) });
      const selectAgain = await callRemote(
        'texpane.managedDiscover',
        { targetToken: status.targetToken, choiceToken: list.choices[0].choiceToken },
        { panel }
      );
      expect(selectAgain).toMatchObject({ kind: 'confirm', environment: expect.stringMatching(/build-runtime/i) });
      const launcherPidFile = path.join(pidDir, 'launcher.pid');
      expect(
        await fs.stat(launcherPidFile).then(
          () => true,
          () => false
        )
      ).toBe(false);

      const stale = await callRemote(
        'texpane.managedConnect',
        {
          targetToken: status.targetToken,
          candidateToken: selectB.candidateToken,
          approved: true
        },
        { panel }
      );
      expect(stale).toMatchObject({ target: 'none', phase: 'idle', code: 'managed_target_changed' });
      expect(
        await fs.stat(launcherPidFile).then(
          () => true,
          () => false
        )
      ).toBe(false);

      const fresh = await callRemote('texpane.managedDiscover', { targetToken: status.targetToken }, { panel });
      if (fresh.kind !== 'choose') throw new Error('expected choose');
      expect(fresh.selectedChoiceToken).toEqual(expect.any(String));
      expect(
        fresh.choices.some((choice: { choiceToken: string }) => choice.choiceToken === fresh.selectedChoiceToken)
      ).toBe(true);
      const confirmed = await callRemote(
        'texpane.managedDiscover',
        { targetToken: status.targetToken, choiceToken: fresh.selectedChoiceToken },
        { panel }
      );
      expect(confirmed).toMatchObject({ kind: 'confirm', environment: expect.stringMatching(/build-runtime/i) });
      if (confirmed.kind !== 'confirm') throw new Error('expected confirm');
      const connected = await callRemote(
        'texpane.managedConnect',
        {
          targetToken: status.targetToken,
          candidateToken: confirmed.candidateToken,
          approved: true
        },
        { panel }
      );
      expect(connected).toMatchObject({
        target: 'remote',
        phase: 'connected',
        environment: expect.stringMatching(/build-runtime/i)
      });
      expect(connected.targetToken).toBe(status.targetToken);
      const connectedStatus = await callRemote('texpane.remoteStatus', {}, { panel });
      expect(connectedStatus).toMatchObject({
        phase: 'connected',
        environment: expect.stringMatching(/build-runtime/i)
      });
      expect(connectedStatus.targetToken).toBe(status.targetToken);
      const serialized = JSON.stringify(connected);
      for (const secret of [remoteRoot, token, 'env-1', 'host-1', 'ws-u']) {
        expect(serialized).not.toContain(secret);
      }
      const launcherPid = Number(await fs.readFile(launcherPidFile, 'utf8'));
      const tunnelPid = Number(await fs.readFile(path.join(pidDir, 'tunnel.pid'), 'utf8'));
      await deactivate();
      for (const pid of [launcherPid, tunnelPid]) {
        await waitFor(() => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        }, 5000);
      }
    } finally {
      process.env.PATH = oldWorkerPath;
      if (oldBinDir === undefined) delete process.env.ORCA_CLI_BIN_DIR;
      else process.env.ORCA_CLI_BIN_DIR = oldBinDir;
      if (oldCommand === undefined) delete process.env.ORCA_CLI_COMMAND;
      else process.env.ORCA_CLI_COMMAND = oldCommand;
      await server.close();
    }
  });

  it('shares one in-flight project session open across concurrent first requests', async () => {
    const openSpy = vi.spyOn(WorkspaceSession, 'open');
    const [stateA, init, stateB] = await Promise.all([
      call('texpane.getState', { workspaceId: 'ws-1' }),
      call('texpane.editorInit', {
        workspaceId: 'ws-1',
        fingerprint: computeFingerprint(MAIN_TEX)
      }),
      call('texpane.getState', { workspaceId: 'ws-1' })
    ]);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(stateA.projectRoot).toBe(stateB.projectRoot);
    expect(stateA.mainFile).toBe('main.tex');
    expect(init).toMatchObject({ path: 'main.tex', match: 'unique', local: true });
  });

  it('loads state and persists config changes through the session', async () => {
    const state = await call('texpane.getState');
    expect(state.mainFile).toBe('main.tex');
    expect(state.outline.map((o: any) => o.title)).toContain('Main');
    expect(state.trusted).toBe(false);

    const updated = await call('texpane.updateConfig', {
      trusted: true,
      compileMode: 'manual',
      engine: 'xelatex',
      generation: state.selection.generation
    });
    expect(updated.config).toMatchObject({ trusted: true, compileMode: 'manual', engine: 'xelatex' });
    const configFile = path.join(stateDir, 'projects');
    expect((await fs.readdir(configFile)).length).toBeGreaterThan(0);

    await writeText(root, 'fresh.tex', '\\section{Fresh}\n');
    const refreshed = await call('texpane.refresh');
    expect(refreshed.mainFile).toBe('main.tex');
    expect(refreshed).not.toHaveProperty('sourceFiles');
    const freshInit = await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint('\\section{Fresh}\n')
    });
    expect(freshInit).toMatchObject({ path: 'fresh.tex', match: 'unique' });
  });

  it('compiles through panel and editor requests and isolates workspace-scoped state events', async () => {
    const initial = await compileAndWait('ws-1');
    expect(initial.compile.status).toBe('success');
    const stateEvents = posts.filter(p => p.event === 'texpane.stateChanged');
    expect(stateEvents.length).toBeGreaterThan(0);
    for (const entry of stateEvents) {
      expect(entry.payload).toHaveProperty('workspaceId', 'ws-1');
      expect(entry.payload).toHaveProperty('state.mainFile', 'main.tex');
    }
    expect(posts.filter(p => p.event === 'texpane.goto').every(p => p.payload.workspaceId === 'ws-1')).toBe(true);

    const generation = initial.selection.generation;
    await call('texpane.stop', { generation });
    const afterEditorCompile = await call('texpane.compile', {
      workspaceId: 'ws-1',
      origin: 'editor',
      generation
    });
    expect(['success', 'running', 'queued']).toContain(afterEditorCompile.compile.status);
    await waitFor(
      async () => (await call('texpane.getState', { workspaceId: 'ws-1' })).compile.running === false,
      5000
    );
    const stopped = await call('texpane.stop', { workspaceId: 'ws-1', origin: 'editor', generation });
    expect(stopped.compile.running).toBe(false);
    await expect(
      call('texpane.compile', { workspaceId: 'ws-1', origin: 'bogus', generation })
    ).rejects.toMatchObject({
      code: 'invalid_params'
    });
    await expect(call('texpane.stop', { workspaceId: 'ws-1', origin: 'bogus', generation })).rejects.toMatchObject(
      {
        code: 'invalid_params'
      }
    );

    // A second workspace reuses the worker without crossing state events into ws-1.
    const root2 = path.join(tmp, 'project-two');
    await fs.mkdir(root2, { recursive: true });
    await writeText(root2, 'two.tex', '\\documentclass{article}\n\\begin{document}\nTwo\n\\end{document}\n');
    workspaces.push({ id: 'ws-2', kind: 'folder', path: root2, name: 'project-two', hostId: 'local' });
    posts.length = 0;
    const second = await compileAndWait('ws-2');
    expect(second.mainFile).toBe('two.tex');
    const secondEvents = posts.filter(p => p.event === 'texpane.stateChanged');
    expect(secondEvents.length).toBeGreaterThan(0);
    expect(secondEvents.every(p => p.payload.workspaceId === 'ws-2')).toBe(true);
    expect(secondEvents.every(p => p.payload.state.mainFile === 'two.tex')).toBe(true);
    expect(secondEvents.some(p => p.payload.workspaceId === 'ws-1')).toBe(false);
  });

  it('identifies editor buffers by bounded fingerprint and reports ambiguous or missing matches', async () => {
    const mainInit = await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    expect(mainInit).toMatchObject({
      path: 'main.tex',
      match: 'unique',
      ambiguous: [],
      mainFile: 'main.tex',
      workspace: 'project',
      workspaceId: 'ws-1',
      local: true,
      pendingGoto: null
    });

    // CRLF normalization in the frame fingerprint still matches the LF file on disk.
    const crlfInit = await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(MAIN_TEX.replace(/\n/g, '\r\n'))
    });
    expect(crlfInit).toMatchObject({ path: 'main.tex', match: 'unique' });

    const noneInit = await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint('not saved in the project')
    });
    expect(noneInit).toMatchObject({ path: null, match: 'none', workspaceId: 'ws-1', local: true });

    await expect(
      call('texpane.editorInit', {
        workspaceId: 'ws-1',
        fingerprint: { length: 1, hash: 'bad', head: '', tail: '' }
      })
    ).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(
      call('texpane.editorInit', {
        workspaceId: 'ws-1',
        fingerprint: { ...computeFingerprint(MAIN_TEX), head: 'x'.repeat(600) }
      })
    ).rejects.toMatchObject({ code: 'invalid_params' });

    const rootDup = path.join(tmp, 'duplicate-project');
    await fs.mkdir(rootDup, { recursive: true });
    const duplicateTex = '\\documentclass{article}\n\\begin{document}\nDuplicate\n\\end{document}\n';
    await writeText(rootDup, 'a.tex', duplicateTex);
    await writeText(rootDup, 'b.tex', duplicateTex);
    workspaces.push({ id: 'ws-3', kind: 'folder', path: rootDup, name: 'duplicate-project', hostId: 'local' });
    const ambiguous = await call('texpane.editorInit', {
      workspaceId: 'ws-3',
      fingerprint: computeFingerprint(duplicateTex)
    });
    expect(ambiguous).toMatchObject({
      path: null,
      match: 'ambiguous',
      code: 'ambiguous_document',
      workspaceId: 'ws-3',
      local: true
    });
    expect(ambiguous.ambiguous.sort()).toEqual(['a.tex', 'b.tex']);
    expect(ambiguous.error).toContain('identical content');
  });

  it('scopes reveal gotos, opens other files only when needed and validates target paths', async () => {
    const generation = await generationOf();
    await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    const revealMain = await call('texpane.reveal', {
      workspaceId: 'ws-1',
      file: 'main.tex',
      line: 4,
      column: 2,
      generation
    });
    expect(revealMain).toEqual({ ok: true, opened: false, workspaceId: 'ws-1' });
    expect(openCalls).toHaveLength(0);
    expect(posts.at(-1)).toEqual({
      event: 'texpane.goto',
      payload: { workspaceId: 'ws-1', generation, target: { file: 'main.tex', line: 4, column: 2 } }
    });
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1', generation, path: 'main.tex' })).toEqual({
      file: 'main.tex',
      line: 4,
      column: 2
    });
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1', generation, path: 'main.tex' })).toBeNull();

    // Re-revealing the same file keeps only the latest target.
    await call('texpane.reveal', { workspaceId: 'ws-1', file: 'main.tex', line: 1, generation });
    await call('texpane.reveal', { workspaceId: 'ws-1', file: 'main.tex', line: 3, generation });
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1', generation, path: 'main.tex' })).toEqual({
      file: 'main.tex',
      line: 3,
      column: null
    });

    const revealOther = await call('texpane.reveal', {
      workspaceId: 'ws-1',
      file: 'sections/a.tex',
      line: 2,
      column: 0,
      generation
    });
    expect(revealOther).toEqual({ ok: true, opened: true, workspaceId: 'ws-1' });
    expect(openCalls).toEqual([{ workspaceId: 'ws-1', path: 'sections/a.tex' }]);
    expect(posts.at(-1)).toEqual({
      event: 'texpane.goto',
      payload: { workspaceId: 'ws-1', generation, target: { file: 'sections/a.tex', line: 2, column: 0 } }
    });
    // The currently identified editor is main.tex, so it must not consume a.tex's goto.
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1', generation })).toBeNull();
    expect(
      await call('texpane.editorInit', {
        workspaceId: 'ws-1',
        fingerprint: computeFingerprint(SECTION_TEX)
      })
    ).toMatchObject({
      path: 'sections/a.tex',
      match: 'unique',
      pendingGoto: { file: 'sections/a.tex', line: 2, column: 0 }
    });

    const openCount = openCalls.length;
    await expect(
      call('texpane.reveal', { workspaceId: 'ws-1', file: '../outside.tex', line: 1, generation })
    ).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(
      call('texpane.reveal', { workspaceId: 'ws-1', file: '/etc/passwd.tex', line: 1, generation })
    ).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(
      call('texpane.reveal', { workspaceId: 'ws-1', file: 'main.pdf', line: 1, generation })
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(
      call('texpane.reveal', { workspaceId: 'ws-1', file: 'private/notes.tex', line: 1, generation })
    ).rejects.toMatchObject({ code: 'forbidden_path' });
    await expect(
      call('texpane.reveal', { workspaceId: 'ws-1', file: 'missing.tex', line: 1, generation })
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(openCalls).toHaveLength(openCount);
  });

  it('serves warm panel reads without cloning the project tree and updates from session events', async () => {
    const read = () => call('texpane.remoteStatus', { includeLocalState: true });
    const initial = (await read()).localState;
    const full = vi.spyOn(WorkspaceSession.prototype, 'getState');
    try {
      for (let i = 0; i < 5; i++) expect((await read()).localState).toEqual(initial);
      expect(full).not.toHaveBeenCalled();
      const engine = initial.config.engine === 'lualatex' ? 'pdflatex' : 'lualatex';
      await call('texpane.updateConfig', { engine, generation: initial.selection.generation });
      full.mockClear();
      expect((await read()).localState.config.engine).toBe(engine);
      expect(full).not.toHaveBeenCalled();
    } finally {
      full.mockRestore();
    }
  });

  it('starts the sidebar inventory before the focused context returns, and scopes both to the same read', async () => {
    await ensureSelected();
    let release!: () => void;
    const context = new Promise<{ workspaceId: string }>(resolve => {
      release = () => resolve({ workspaceId: 'ws-1' });
    });
    const host = vi.spyOn(orca.host, 'call').mockImplementationOnce(() => context);
    try {
      const pending = call('texpane.remoteStatus', { includeLocalState: true });
      expect(host.mock.calls.map(([method]) => method)).toEqual(['workspace.readContext', 'workspace.list']);
      release();
      expect(await pending).toMatchObject({ localState: { workspaceId: 'ws-1' } });
      activeWorkspaceId = null;
      expect(await call('texpane.remoteStatus', { includeLocalState: true })).toMatchObject({
        target: 'none',
        code: 'no_workspace'
      });
    } finally {
      release();
      host.mockRestore();
    }
  });

  it('returns a scoped local panel snapshot in one lookup and never carries it to an SSH row', async () => {
    const state = await ensureSelected();
    const host = vi.spyOn(orca.host, 'call');
    const snapshot = await call('texpane.remoteStatus', { includeLocalState: true });
    expect(snapshot).toMatchObject({ target: 'local', focusedWorkspaceId: 'ws-1', localState: state });
    expect(host.mock.calls.filter(([method]) => method === 'workspace.list')).toHaveLength(1);
    expect(host.mock.calls.filter(([method]) => method === 'workspace.readContext')).toHaveLength(1);
    expect(await call('texpane.remoteStatus')).not.toHaveProperty('localState');
    workspaces[0].hostId = 'ssh:build-box';
    const remote = await call('texpane.remoteStatus', { includeLocalState: true });
    expect(remote).toMatchObject({ target: 'remote', focusedWorkspaceId: 'ws-1' });
    expect(remote).not.toHaveProperty('localState');
    expect(await call('texpane.remoteStatus')).not.toHaveProperty('focusedWorkspaceId');
  });

  it('performs forward sync, reverse sync and cross-file editor opens', async () => {
    await expect(
      call('texpane.forwardSync', { workspaceId: 'ws-1', file: 'main.tex', line: 4, column: 2 })
    ).rejects.toMatchObject({ code: 'sync_unavailable' });

    await compileAndWait('ws-1');
    const forward = await call('texpane.forwardSync', {
      workspaceId: 'ws-1',
      file: 'main.tex',
      line: 4,
      column: 2
    });
    expect(forward).toEqual({
      page: 2,
      x: 12.5,
      y: 34.5,
      width: 40,
      height: 8,
      file: 'main.tex',
      line: 4
    });

    await expect(
      call('texpane.forwardSync', { workspaceId: 'ws-1', file: 'main.pdf', line: 1 })
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(
      call('texpane.forwardSync', { workspaceId: 'ws-1', file: 'main.tex', line: 0 })
    ).rejects.toMatchObject({ code: 'invalid_params' });

    const reverse = await call('texpane.reverseSync', {
      workspaceId: 'ws-1',
      page: 2,
      x: 12.5,
      y: 34.5
    });
    expect(reverse).toEqual({
      target: { file: 'sections/a.tex', line: 2, column: 3 },
      opened: true,
      workspaceId: 'ws-1'
    });
    expect(openCalls).toEqual([{ workspaceId: 'ws-1', path: 'sections/a.tex' }]);
    expect(posts.at(-1)).toEqual({
      event: 'texpane.goto',
      payload: { workspaceId: 'ws-1', generation: 1, target: { file: 'sections/a.tex', line: 2, column: 3 } }
    });
    expect(
      await call('texpane.editorInit', {
        workspaceId: 'ws-1',
        fingerprint: computeFingerprint(SECTION_TEX)
      })
    ).toMatchObject({
      path: 'sections/a.tex',
      pendingGoto: { file: 'sections/a.tex', line: 2, column: 3 }
    });

    await expect(call('texpane.reverseSync', { workspaceId: 'ws-1', page: 0, x: 1, y: 1 })).rejects.toMatchObject({
      code: 'invalid_params'
    });
    await expect(
      call('texpane.reverseSync', { workspaceId: 'ws-1', page: 1, x: Number.NaN, y: 1 })
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('hands off only the latest jump and its viewport, even when SyncTeX completes out of order', async () => {
    const { pdf, selection } = await compileAndWait();
    const { generation } = selection;
    const preview = {
      rev: pdf.rev,
      split: 39,
      viewport: { anchor: { page: 2, fraction: 0.42 }, zoom: 1.5, zoomMode: 'custom', scrollLeft: 8 }
    };
    const input = { workspaceId: 'ws-1', generation, sourceFile: 'main.tex', rev: pdf.rev, page: 2, x: 20, y: 30 };
    const hit = { file: 'sections/a.tex', line: 2, column: 3 };
    let finish!: () => void;
    vi.spyOn(ProjectSession.prototype, 'reverseSync')
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = () => resolve(hit);
          })
      )
      .mockResolvedValue(hit);
    const slow = call('texpane.reverseSync', input);
    await waitFor(() => !!finish, 2000);
    const latest = await call('texpane.reverseSync', {
      ...input,
      x: 25,
      preview: { ...preview, extra: 'ignore' }
    });
    finish();
    await expect(slow).rejects.toMatchObject({ code: 'cancelled' });
    expect(openCalls).toEqual([{ workspaceId: 'ws-1', path: hit.file }]);
    expect(latest.target.preview).toEqual(preview);
    expect(latest.target.jumpId).toBeGreaterThan(0);
    const consume = { workspaceId: 'ws-1', generation, path: hit.file };
    expect(await call('texpane.consumeGoto', { ...consume, jumpId: latest.target.jumpId - 1 })).toBeNull();
    const init = await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(SECTION_TEX)
    });
    expect(init.pendingGoto).toEqual(latest.target);
    expect(await call('texpane.consumeGoto', consume)).toBeNull();
    await expect(call('texpane.reverseSync', { ...input, generation: generation + 1 })).rejects.toMatchObject({
      code: 'stale_selection'
    });
    await expect(callRemote('texpane.reverseSync', input, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      code: 'cancelled'
    });
    expect(openCalls).toHaveLength(1);
  });

  it('delivers an in-file reverse jump only to its caller and rejects stale PDF coordinates', async () => {
    const { pdf } = await compileAndWait('ws-1');
    const input = { workspaceId: 'ws-1', page: 2, x: 12.5, y: 34.5, rev: pdf.rev, sourceFile: 'sections/a.tex' };
    const before = posts.filter(p => p.event === 'texpane.goto').length;
    expect(await call('texpane.reverseSync', input)).toMatchObject({
      target: { file: 'sections/a.tex', line: 2, column: 3 },
      opened: false
    });
    expect(posts.filter(p => p.event === 'texpane.goto')).toHaveLength(before);
    expect(
      await call('texpane.consumeGoto', { workspaceId: 'ws-1', generation: 1, path: input.sourceFile })
    ).toBeNull();
    await expect(
      call('texpane.reverseSync', { ...input, rev: 'old', sourceFile: 'main.tex' })
    ).rejects.toMatchObject({ code: 'stale_revision' });
    await expect(
      call('texpane.forwardSync', { workspaceId: 'ws-1', rev: 'old', file: 'main.tex', line: 4 })
    ).rejects.toMatchObject({ code: 'stale_revision' });
    expect(openCalls).toHaveLength(0);
  });

  it('transfers PDF revisions in bounded, base64-encoded chunks', async () => {
    await expect(
      call('texpane.pdfChunk', { workspaceId: 'ws-1', rev: 'abcd', offset: 0, length: 16 })
    ).rejects.toMatchObject({ code: 'no_pdf' });

    const state = await compileAndWait('ws-1');
    const rev = state.pdf.rev as string;
    expect(state.pdf.hasSynctex).toBe(true);

    const first = await call('texpane.pdfChunk', {
      workspaceId: 'ws-1',
      rev,
      offset: 0,
      length: 64
    });
    expect(first).toMatchObject({ rev, offset: 0, size: FIXTURE_PDF.length, length: 64 });
    expect(decodeChunk(first).equals(FIXTURE_PDF.subarray(0, 64))).toBe(true);

    const middle = await call('texpane.pdfChunk', {
      workspaceId: 'ws-1',
      rev,
      offset: 200,
      length: 300
    });
    expect(middle.offset).toBe(200);
    expect(middle.length).toBe(300);
    expect(decodeChunk(middle).equals(FIXTURE_PDF.subarray(200, 500))).toBe(true);

    const tail = await call('texpane.pdfChunk', {
      workspaceId: 'ws-1',
      rev,
      offset: FIXTURE_PDF.length - 10,
      length: 1000
    });
    expect(tail.length).toBe(10);
    expect(decodeChunk(tail).equals(FIXTURE_PDF.subarray(FIXTURE_PDF.length - 10))).toBe(true);

    await expect(
      call('texpane.pdfChunk', { workspaceId: 'ws-1', rev, offset: -1, length: 10 })
    ).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(
      call('texpane.pdfChunk', { workspaceId: 'ws-1', rev, offset: 0, length: 0 })
    ).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(
      call('texpane.pdfChunk', {
        workspaceId: 'ws-1',
        rev,
        offset: 0,
        length: 384 * 1024 + 1
      })
    ).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(
      call('texpane.pdfChunk', { workspaceId: 'ws-1', rev: 'bad!', offset: 0, length: 10 })
    ).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(
      call('texpane.pdfChunk', { workspaceId: 'ws-1', rev: 'wxyz', offset: 0, length: 10 })
    ).rejects.toMatchObject({ code: 'stale_revision' });
  });

  it('counts saved project and file content, and keeps selection data private to its workspace', async () => {
    const workspaceId = 'ws-1';
    const generation = await generationOf(workspaceId);
    const count = (scope: string) => call('texpane.wordCount', { workspaceId, scope, generation });
    await expect(call('texpane.wordCount', { scope: 'project' })).rejects.toMatchObject({
      code: 'invalid_params'
    });
    await expect(count('unknown')).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(count('file')).rejects.toMatchObject({ code: 'unbound_document' });
    const project = await count('project');
    expect(project.stats.words.body).toEqual({ en: 1, zh: 0 });
    expect(Object.keys(project).sort()).toEqual(['notices', 'sections', 'stats']);
    const location = { workspaceId, generation, file: 'sections/a.tex', line: 2 };
    const selection = selectionInfo({
      getSelectionRange: () => ({ from: 2, to: 18 }),
      getSelectedText: () => 'Selected words 中文'
    });
    expect(JSON.stringify(selection)).not.toContain('Selected');
    const token = { ...location, selectionId: '12-34-56-78' };
    await call('texpane.editorLocation', token);
    await call('texpane.editorLocation', token);
    expect((await count('file')).stats.words.headings.en).toEqual(2);
    expect(posts.filter(p => p.event === 'texpane.editorLocation')).toEqual([
      { event: 'texpane.editorLocation', payload: location }
    ]);
    const requests = () => posts.filter(p => p.event === 'texpane.selectionRequested');
    expect(requests()).toHaveLength(0);
    const pending = count('selection');
    await waitFor(() => requests().length > 0, 1000);
    expect(requests()).toEqual([{ event: 'texpane.selectionRequested', payload: token }]);
    await call('texpane.editorLocation', { ...token, selectionId: '45', selection: emptyStats() });
    await call('texpane.editorLocation', { ...token, ...selection });
    expect((await pending).stats.words.body).toEqual({ en: 2, zh: 2 });
    expect((await count('selection')).stats.words.body).toEqual({ en: 2, zh: 2 });
    expect(requests()).toHaveLength(1);
    const state = await call('texpane.getState', { workspaceId });
    expect(state.editorLocation).toEqual({ file: location.file, line: 2 });
    expect(state.compile.runCount).toEqual(0);
    workspaces.push({ id: 'other', kind: 'folder', path: root, name: 'same folder', hostId: 'local' });
    await expect(
      call('texpane.wordCount', { workspaceId: 'other', scope: 'selection', generation })
    ).rejects.toMatchObject({
      code: 'unbound_document'
    });

    const bad = emptyStats();
    bad.words.body.zh = -1;
    await expect(call('texpane.editorLocation', { ...location, selection: bad })).rejects.toMatchObject({
      code: 'invalid_params'
    });
    const next = { ...token, selectionId: '78-90' };
    await call('texpane.editorLocation', next);
    const stale = expect(count('selection')).rejects.toMatchObject({ code: 'no_selection' });
    await waitFor(() => requests().length === 2, 1000);
    await call('texpane.editorLocation', { ...location, selection: null });
    await stale;
    await call('texpane.editorLocation', { ...next, ...selection });
    await expect(count('selection')).rejects.toMatchObject({ code: 'no_selection' });
    await expect(count('selection')).rejects.toThrow('Select some text');
    const tooLarge = selectionInfo({
      getSelectionRange: () => ({ from: 0, to: 200000 }),
      getSelectedText: () => {
        throw new Error('must not allocate the selection');
      }
    });
    expect(tooLarge).toEqual({ selection: null, selectionTooLarge: true });
    await call('texpane.editorLocation', { ...location, ...tooLarge });
    await expect(count('selection')).rejects.toMatchObject({ code: 'selection_too_large' });
    await expect(count('selection')).rejects.toThrow('too large');
  });

  it('tracks the last editor location per workspace and includes it on getState', async () => {
    await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    posts.length = 0;
    await expect(
      call('texpane.editorLocation', {
        workspaceId: 'ws-1',
        generation: 1,
        file: 'main.tex',
        line: 4
      })
    ).resolves.toEqual({ ok: true });
    expect(posts.filter(p => p.event === 'texpane.editorLocation')).toEqual([
      {
        event: 'texpane.editorLocation',
        payload: { workspaceId: 'ws-1', generation: 1, file: 'main.tex', line: 4 }
      }
    ]);
    for (const bad of [
      { workspaceId: 'ws-1', file: 'main.tex', line: 0 },
      { workspaceId: 'ws-1', file: 'main.tex', line: 1.5 },
      { workspaceId: 'ws-1', file: 'main.tex', line: '4' },
      { workspaceId: '', file: 'main.tex', line: 1 },
      { file: 'main.tex', line: 1 }
    ]) {
      await expect(call('texpane.editorLocation', bad)).rejects.toMatchObject({ code: 'invalid_params' });
    }
    await expect(
      call('texpane.editorLocation', { workspaceId: 'ws-1', generation: 1, file: '../outside.tex', line: 1 })
    ).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(
      call('texpane.editorLocation', { workspaceId: 'ws-1', generation: 1, file: 'notes.txt', line: 1 })
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(
      call('texpane.editorLocation', { workspaceId: 'ws-missing', generation: 1, file: 'main.tex', line: 1 })
    ).rejects.toMatchObject({
      code: 'workspace_unlisted',
      message: expect.stringContaining('not in Orca')
    });

    // Every getState includes the last location; the sidebar decides when to consume it.
    const first = await callFrom('panel-new', 'texpane.getState', { workspaceId: 'ws-1' });
    expect(first.editorLocation).toEqual({ file: 'main.tex', line: 4 });
    const repeat = await callFrom('panel-new', 'texpane.getState', { workspaceId: 'ws-1' });
    expect(repeat.editorLocation).toEqual({ file: 'main.tex', line: 4 });
    const alreadyOpen = await call('texpane.getState', { workspaceId: 'ws-1' });
    expect(alreadyOpen.editorLocation).toEqual({ file: 'main.tex', line: 4 });

    // A second workspace has no location and its events stay scoped to ws-2.
    const root2 = path.join(tmp, 'project-two');
    await fs.mkdir(root2, { recursive: true });
    await writeText(root2, 'two.tex', '\\section{Two}\n');
    workspaces.push({ id: 'ws-2', kind: 'folder', path: root2, name: 'project-two', hostId: 'local' });
    activeWorkspaceId = 'ws-2';
    const otherPanel = await ensureSelected('ws-2');
    activeWorkspaceId = 'ws-1';
    expect(otherPanel).not.toHaveProperty('editorLocation');
    posts.length = 0;
    const ws2Generation = otherPanel.selection.generation;
    await call('texpane.editorLocation', {
      workspaceId: 'ws-2',
      generation: ws2Generation,
      file: 'two.tex',
      line: 2
    });
    expect(posts.filter(p => p.event === 'texpane.editorLocation')).toEqual([
      {
        event: 'texpane.editorLocation',
        payload: { workspaceId: 'ws-2', generation: ws2Generation, file: 'two.tex', line: 2 }
      }
    ]);
    expect((await callFrom('panel-3', 'texpane.getState', { workspaceId: 'ws-1' })).editorLocation).toEqual({
      file: 'main.tex',
      line: 4
    });
    expect((await callFrom('panel-4', 'texpane.getState', { workspaceId: 'ws-2' })).editorLocation).toEqual({
      file: 'two.tex',
      line: 2
    });

    // Deactivation clears session state for the next worker lifetime.
    await deactivate();
    activate(orca);
    expect(await callFrom('panel-5', 'texpane.getState', { workspaceId: 'ws-1' })).not.toHaveProperty(
      'editorLocation'
    );
  });

  it('keeps plugin state and events compact without probing tool paths', async () => {
    const effectiveConfig = vi.spyOn(ProjectSession.prototype, 'getEffectiveConfig');
    const expectPluginState = (state: any) => {
      expect(state).not.toHaveProperty('effective');
      expect(state).not.toHaveProperty('files');
      expect(state).not.toHaveProperty('sourceFiles');
      expect(state).not.toHaveProperty('projectRoot');
      expect(state).not.toHaveProperty('projectName');
      expect(state).not.toHaveProperty('mainSource');
      expect(state).not.toHaveProperty('updatedAt');
      expect(state).not.toHaveProperty('watchEnabled');
      expect(state).not.toHaveProperty('serverVersion');
      expect(state.compile).not.toHaveProperty('logTail');
      expect(state).toMatchObject({
        mainFile: 'main.tex',
        config: { engine: 'pdflatex', compileMode: 'on-save' }
      });
      expect(Array.isArray(state.mainFiles)).toBe(true);
      expect(Array.isArray(state.outline)).toBe(true);
      expect(Array.isArray(state.compile.diagnostics)).toBe(true);
      expect(state).toHaveProperty('pdf');
    };

    const initial = await call('texpane.getState', { workspaceId: 'ws-1' });
    expect(initial.trusted).toBe(false);
    expect(initial.pdf).toBeNull();
    expectPluginState(initial);
    const generation = initial.selection.generation;
    const trusted = await call('texpane.updateConfig', {
      workspaceId: 'ws-1',
      trusted: true,
      generation
    });
    expect(trusted.trusted).toBe(true);
    expectPluginState(trusted);
    expectPluginState(await call('texpane.refresh', { workspaceId: 'ws-1' }));
    expectPluginState(await call('texpane.compile', { workspaceId: 'ws-1', generation }));
    await waitFor(async () => (await call('texpane.getState')).compile.running === false, 5000);
    const stopped = await call('texpane.stop', { workspaceId: 'ws-1', generation });
    expectPluginState(stopped);
    expect(effectiveConfig).not.toHaveBeenCalled();

    const events = posts.filter(entry => entry.event === 'texpane.stateChanged');
    expect(events.length).toBeGreaterThan(0);
    for (const entry of events) {
      expect(entry.payload.state).not.toHaveProperty('effective');
      expect(entry.payload.state).not.toHaveProperty('files');
      expect(entry.payload.state).not.toHaveProperty('sourceFiles');
      expect(entry.payload.state.compile).not.toHaveProperty('logTail');
    }
  });

  it('narrows editor binding to session tex candidates and revalidates matches on disk', async () => {
    const openSpy = vi.spyOn(WorkspaceSession, 'open');
    await call('texpane.getState', { workspaceId: 'ws-1' });
    const workspace = (await openSpy.mock.results[0]!.value) as WorkspaceSession;
    const session = workspace.current!;
    const candidateSpy = vi.spyOn(session, 'findTexCandidates');
    const readSpy = vi.spyOn(session, 'readFile');
    const mainFingerprint = computeFingerprint(MAIN_TEX);

    const init = await call('texpane.editorInit', { workspaceId: 'ws-1', fingerprint: mainFingerprint });
    expect(init).toMatchObject({ path: 'main.tex', match: 'unique' });
    expect(candidateSpy).toHaveBeenCalledTimes(1);
    expect(candidateSpy).toHaveBeenCalledWith(mainFingerprint.hash);
    const candidates = candidateSpy.mock.results[0]!.value as readonly string[];
    expect(candidates).toContain('main.tex');
    const readPaths = readSpy.mock.calls.map(args => args[0]);
    expect(readPaths.every(file => candidates.includes(file))).toBe(true);
    expect(readPaths).not.toContain('other.tex');

    // A stale index entry that no longer matches the file on disk is dropped, not guessed.
    candidateSpy.mockReturnValueOnce(['sections/a.tex']);
    const stale = await call('texpane.editorInit', { workspaceId: 'ws-1', fingerprint: mainFingerprint });
    expect(stale).toMatchObject({ path: null, match: 'none' });

    // A stale multi-entry index is resolved from live disk content: only one file still matches.
    await writeText(root, 'copy.tex', '\\section{Changed}\n');
    candidateSpy.mockReturnValueOnce(['copy.tex', 'main.tex']);
    const revalidated = await call('texpane.editorInit', { workspaceId: 'ws-1', fingerprint: mainFingerprint });
    expect(revalidated).toMatchObject({ path: 'main.tex', match: 'unique' });

    // A live duplicate found by a refreshed session index is reported as ambiguous.
    await writeText(root, 'copy.tex', MAIN_TEX);
    await call('texpane.refresh', { workspaceId: 'ws-1' });
    const ambiguous = await call('texpane.editorInit', { workspaceId: 'ws-1', fingerprint: mainFingerprint });
    expect(ambiguous).toMatchObject({ path: null, match: 'ambiguous', code: 'ambiguous_document' });
    expect([...ambiguous.ambiguous].sort()).toEqual(['copy.tex', 'main.tex']);

    // Removing the duplicate on disk resolves back to the single remaining file.
    await fs.rm(path.join(root, 'copy.tex'));
    await call('texpane.refresh', { workspaceId: 'ws-1' });
    const unique = await call('texpane.editorInit', { workspaceId: 'ws-1', fingerprint: mainFingerprint });
    expect(unique).toMatchObject({ path: 'main.tex', match: 'unique' });
  });

  it('clears per-workspace state when a workspace id is rebound to another project root', async () => {
    const generation = await generationOf();
    await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    await call('texpane.editorLocation', {
      workspaceId: 'ws-1',
      generation,
      file: 'main.tex',
      line: 4
    });
    await call('texpane.reveal', { workspaceId: 'ws-1', file: 'main.tex', line: 2, generation });
    expect((await call('texpane.getState', { workspaceId: 'ws-1' })).editorLocation).toEqual({
      file: 'main.tex',
      line: 4
    });

    const reboundRoot = path.join(tmp, 'rebound');
    await fs.mkdir(reboundRoot, { recursive: true });
    const reboundTex = '\\documentclass{article}\n\\begin{document}\nRebound\n\\end{document}\n';
    await writeText(reboundRoot, 'rebound.tex', reboundTex);
    workspaces[0] = { id: 'ws-1', kind: 'folder', path: reboundRoot, name: 'rebound', hostId: 'local' };
    const rebound = await call('texpane.getState', { workspaceId: 'ws-1' });
    expect(rebound.mainFile).toBe('rebound.tex');
    expect(rebound).not.toHaveProperty('editorLocation');
    expect(
      await call('texpane.consumeGoto', { workspaceId: 'ws-1', generation: rebound.selection.generation })
    ).toBeNull();
    await expect(
      call('texpane.wordCount', {
        workspaceId: 'ws-1',
        scope: 'selection',
        generation: rebound.selection.generation
      })
    ).rejects.toMatchObject({
      code: 'unbound_document'
    });
    const init = await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(reboundTex)
    });
    expect(init).toMatchObject({ path: 'rebound.tex', match: 'unique', pendingGoto: null });

    // Old project events are no longer broadcast under the rebound workspace id.
    posts.length = 0;
    await call('texpane.refresh', { workspaceId: 'ws-1' });
    expect(
      posts
        .filter(entry => entry.event === 'texpane.stateChanged')
        .every(entry => entry.payload.state.mainFile === 'rebound.tex')
    ).toBe(true);
  });

  it('lists indexed TeX sources only within the selected project and restores automatic main selection', async () => {
    await writeText(root, 'book/main.tex', MAIN_TEX);
    await writeText(root, 'book/chapters/intro.tex', SECTION_TEX);
    await writeText(root, 'book/unusual.TEX', '\\input{wrapper}\n');
    await writeText(root, 'book/refs.bib', 'references');
    await writeText(root, 'book/sub/main.tex', OTHER_TEX);
    await writeText(root, 'book/sub/chapter.tex', SECTION_TEX);
    await writeText(root, 'book/subset/part.tex', SECTION_TEX);
    const workspaceId = 'ws-1';
    const list = (generation: number) => call('texpane.listMainFiles', { workspaceId, generation, offset: 0 });
    const initial = await call('texpane.getState');
    await expect(list(initial.selection.generation)).rejects.toMatchObject({ code: 'no_project' });
    const parent = await ensureSelected();
    expect(parent).not.toHaveProperty('sourceFiles');
    await expect(list(parent.selection.generation)).resolves.toEqual({
      files: ['main.tex', 'other.tex', 'sections/a.tex'],
      nextOffset: null
    });
    const book = await call('texpane.selectProject', {
      workspaceId,
      directory: 'book',
      generation: parent.selection.generation
    });
    await expect(list(parent.selection.generation)).rejects.toMatchObject({ code: 'stale_selection' });
    const generation = book.selection.generation;
    expect(book.mainFiles.map((entry: { file: string }) => entry.file)).toEqual(['main.tex']);
    await expect(list(generation)).resolves.toEqual({
      files: ['chapters/intro.tex', 'main.tex', 'subset/part.tex', 'unusual.TEX'],
      nextOffset: null
    });
    const pin = (main: string | null) => call('texpane.updateConfig', { workspaceId, generation, main });
    await expect(pin('chapters/intro.tex')).resolves.toMatchObject({ mainFile: 'chapters/intro.tex' });
    await expect(pin(null)).resolves.toMatchObject({ mainFile: 'main.tex', config: { main: null } });
  });

  it('selects only scanned fallback files and leaves their parent project untrusted', async () => {
    await fs.rm(path.join(root, 'main.tex'));
    await fs.rm(path.join(root, 'other.tex'));
    await writeText(root, 'drafts/wrapper.tex', '\\input{body}\n');
    await writeText(root, 'drafts/binary.tex', '\0bad');
    await fs.symlink(path.join(root, 'drafts/wrapper.tex'), path.join(root, 'link.tex'));
    const state = await call('texpane.getState');
    expect(state.selection.directory).toBeNull();
    expect(state.hasFallbackFiles).toBe(true);
    expect(state).not.toHaveProperty('fallbackFiles');
    const input = { workspaceId: 'ws-1', generation: state.selection.generation };
    expect(await call('texpane.listMainFiles', { ...input, offset: 0 })).toEqual({
      files: ['drafts/wrapper.tex', 'sections/a.tex'],
      nextOffset: null,
      workspaceRelative: true
    });
    const choose = (main: string) => call('texpane.selectProject', { ...input, directory: 'drafts', main });
    await expect(choose('../sections/a.tex')).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(choose('binary.tex')).rejects.toMatchObject({ code: 'stale_selection' });
    await expect(choose('wrapper.tex')).resolves.toMatchObject({
      selection: { directory: 'drafts' },
      mainFile: 'wrapper.tex',
      trusted: false
    });
    await expect(choose('wrapper.tex')).rejects.toMatchObject({ code: 'stale_selection' });
  });

  it('requires a focused workspace, current generation and valid offset to list main files', async () => {
    const input = { workspaceId: 'ws-1', generation: await generationOf(), offset: 0 };
    for (const patch of [
      { workspaceId: undefined },
      { generation: undefined },
      ...[undefined, null, '0', -1, 0.25, NaN, Infinity, 4, Number.MAX_SAFE_INTEGER + 1].map(offset => ({
        offset
      }))
    ]) {
      await expect(call('texpane.listMainFiles', { ...input, ...patch })).rejects.toMatchObject({
        code: 'invalid_params'
      });
    }
    workspaces.push({ ...workspaces[0], id: 'ws-2' });
    activeWorkspaceId = 'ws-2';
    await expect(call('texpane.listMainFiles', input)).rejects.toMatchObject({ code: 'stale_selection' });
  });

  it('requires host focus and a current generation for panel project selection', async () => {
    const secondRoot = path.join(tmp, 'second-workspace');
    await writeText(secondRoot, 'a/main.tex', MAIN_TEX);
    await writeText(secondRoot, 'b/main.tex', MAIN_TEX);
    workspaces.push({ id: 'ws-2', kind: 'folder', path: secondRoot, name: 'second', hostId: 'local' });

    const initial = await call('texpane.getState', { workspaceId: 'ws-2' });
    expect(initial.selection).toEqual({
      directory: null,
      projects: ['a', 'b'],
      folders: ['.'],
      generation: 1,
      truncated: false
    });
    await expect(
      call('texpane.selectProject', { workspaceId: 'ws-2', directory: 'a', generation: 1 })
    ).rejects.toMatchObject({ code: 'stale_selection' });
    expect((await call('texpane.getState', { workspaceId: 'ws-2' })).selection).toEqual(initial.selection);

    activeWorkspaceId = 'ws-2';
    const selected = await call('texpane.selectProject', {
      workspaceId: 'ws-2',
      directory: 'a',
      generation: 1
    });
    expect(selected.selection).toMatchObject({ directory: 'a', generation: 2 });
    await expect(
      call('texpane.selectProject', { workspaceId: 'ws-2', directory: 'b', generation: 1 })
    ).rejects.toMatchObject({ code: 'stale_selection' });
    await expect(
      call('texpane.selectProject', { workspaceId: 'ws-2', directory: 'b', generation: 0 })
    ).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(
      call('texpane.selectProject', { workspaceId: 'ws-2', directory: '../escape', generation: 2 })
    ).rejects.toMatchObject({ code: 'invalid_params' });

    activeWorkspaceId = 'ws-1';
    await expect(
      call('texpane.selectProject', { workspaceId: 'ws-2', directory: 'b', generation: 2 })
    ).rejects.toMatchObject({ code: 'stale_selection' });
    const unchanged = await call('texpane.getState', { workspaceId: 'ws-2' });
    expect(unchanged.selection).toMatchObject({ directory: 'a', generation: 2 });
  });

  it('keeps an identical document pinned across A to B to A without consuming B jumps', async () => {
    const project = path.join(tmp, 'duplicates');
    const content = '\\documentclass{article}\n\\begin{document}Same\\end{document}\n';
    for (const dir of ['a', 'b']) await writeText(project, dir + '/main.tex', content);
    const workspaceId = 'ws-duplicates';
    workspaces.push({ id: workspaceId, kind: 'folder', path: project, name: 'duplicates', hostId: 'local' });
    activeWorkspaceId = workspaceId;
    const input = { workspaceId, fingerprint: computeFingerprint(content) };
    const select = (directory: string, generation: number) =>
      call('texpane.selectProject', { workspaceId, directory, generation });
    await call('texpane.getState', { workspaceId });
    await select('a', 1);
    expect(await call('texpane.editorInit', input)).toMatchObject({ match: 'unique', path: 'main.tex' });
    const pinned = { ...input, expectedPath: 'a/main.tex' };
    await select('b', 2);
    await call('texpane.reveal', { workspaceId, generation: 3, file: 'main.tex', line: 2, column: 0 });
    expect(await call('texpane.editorInit', pinned)).toMatchObject({
      match: 'none',
      path: null,
      pendingGoto: null
    });
    expect(await call('texpane.editorInit', input)).toMatchObject({ match: 'unique', pendingGoto: { line: 2 } });
    await select('a', 3);
    expect(await call('texpane.editorInit', pinned)).toMatchObject({ match: 'unique', path: 'main.tex' });
  });

  it('selects nested projects, prefixes editor.open once and clears stale state across A to B to A', async () => {
    const nestedRoot = path.join(tmp, 'nested');
    const texA = '\\documentclass{article}\n\\begin{document}\n\\section{Alpha}\nAlpha\n\\end{document}\n';
    const texB = '\\documentclass{article}\n\\begin{document}\n\\section{Beta}\nBeta\n\\end{document}\n';
    await writeText(nestedRoot, 'a/main.tex', texA);
    await writeText(nestedRoot, 'b/main.tex', texB);
    await writeText(nestedRoot, 'b/chapter.tex', '\\section{B Chapter}\nBody\n');
    workspaces.push({ id: 'ws-nested', kind: 'folder', path: nestedRoot, name: 'nested', hostId: 'local' });
    activeWorkspaceId = 'ws-nested';

    const unselected = await call('texpane.getState', { workspaceId: 'ws-nested' });
    expect(unselected.selection).toMatchObject({ directory: null, projects: ['a', 'b'], generation: 1 });
    const unselectedInit = await call('texpane.editorInit', {
      workspaceId: 'ws-nested',
      fingerprint: computeFingerprint(texA)
    });
    expect(unselectedInit).toMatchObject({ path: null, match: 'none', code: 'no_project' });
    expect(unselectedInit.selection).toMatchObject({ directory: null });
    await expect(
      call('texpane.updateConfig', { workspaceId: 'ws-nested', trusted: true, generation: 1 })
    ).rejects.toMatchObject({ code: 'no_project' });
    await expect(call('texpane.compile', { workspaceId: 'ws-nested', generation: 1 })).rejects.toMatchObject({
      code: 'no_project'
    });
    await expect(call('texpane.stop', { workspaceId: 'ws-nested', generation: 1 })).rejects.toMatchObject({
      code: 'no_project'
    });
    await expect(
      call('texpane.reveal', { workspaceId: 'ws-nested', file: 'main.tex', line: 1, generation: 1 })
    ).rejects.toMatchObject({ code: 'no_project' });
    await expect(
      call('texpane.wordCount', { workspaceId: 'ws-nested', scope: 'project', generation: 1 })
    ).rejects.toMatchObject({ code: 'no_project' });
    await expect(
      call('texpane.editorLocation', {
        workspaceId: 'ws-nested',
        generation: 1,
        file: 'main.tex',
        line: 1
      })
    ).rejects.toMatchObject({ code: 'no_project' });
    expect(openCalls).toHaveLength(0);

    const stateA = await call('texpane.selectProject', {
      workspaceId: 'ws-nested',
      directory: 'a',
      generation: 1
    });
    expect(stateA.selection).toMatchObject({ directory: 'a', generation: 2 });
    const compiledA = await compileAndWait('ws-nested');
    expect(compiledA.selection).toMatchObject({ directory: 'a', generation: 2 });
    expect(compiledA.pdf).not.toBeNull();

    const initA = await call('texpane.editorInit', {
      workspaceId: 'ws-nested',
      fingerprint: computeFingerprint(texA)
    });
    expect(initA).toMatchObject({
      path: 'main.tex',
      selection: expect.objectContaining({ directory: 'a', generation: 2 })
    });
    await call('texpane.editorLocation', {
      workspaceId: 'ws-nested',
      generation: 2,
      file: 'main.tex',
      line: 3
    });
    await call('texpane.reveal', {
      workspaceId: 'ws-nested',
      file: 'main.tex',
      line: 4,
      generation: 2
    });
    expect((await call('texpane.getState', { workspaceId: 'ws-nested' })).editorLocation).toEqual({
      file: 'main.tex',
      line: 3
    });
    expect(
      await call('texpane.consumeGoto', { workspaceId: 'ws-nested', generation: 2, path: 'main.tex' })
    ).toEqual({
      file: 'main.tex',
      line: 4,
      column: null
    });

    const stateB = await call('texpane.selectProject', {
      workspaceId: 'ws-nested',
      directory: 'b',
      generation: 2
    });
    expect(stateB.selection).toMatchObject({ directory: 'b', generation: 3 });
    expect(stateB.pdf).toBeNull();
    expect(await call('texpane.getState', { workspaceId: 'ws-nested' })).not.toHaveProperty('editorLocation');
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-nested', generation: 3 })).toBeNull();
    await expect(
      call('texpane.wordCount', { workspaceId: 'ws-nested', scope: 'selection', generation: 3 })
    ).rejects.toMatchObject({ code: 'unbound_document' });
    await expect(call('texpane.compile', { workspaceId: 'ws-nested', generation: 2 })).rejects.toMatchObject({
      code: 'stale_selection'
    });
    await expect(
      call('texpane.updateConfig', { workspaceId: 'ws-nested', trusted: true, generation: 2 })
    ).rejects.toMatchObject({ code: 'stale_selection' });

    const initB = await call('texpane.editorInit', {
      workspaceId: 'ws-nested',
      fingerprint: computeFingerprint(texB)
    });
    expect(initB).toMatchObject({
      path: 'main.tex',
      selection: expect.objectContaining({ directory: 'b', generation: 3 })
    });
    openCalls.length = 0;
    await call('texpane.reveal', {
      workspaceId: 'ws-nested',
      file: 'chapter.tex',
      line: 1,
      generation: 3
    });
    expect(openCalls).toEqual([{ workspaceId: 'ws-nested', path: 'b/chapter.tex' }]);
    const chapterInit = await call('texpane.editorInit', {
      workspaceId: 'ws-nested',
      fingerprint: computeFingerprint('\\section{B Chapter}\nBody\n')
    });
    expect(chapterInit).toMatchObject({
      path: 'chapter.tex',
      selection: expect.objectContaining({ directory: 'b', generation: 3 })
    });
    await call('texpane.reveal', {
      workspaceId: 'ws-nested',
      file: 'chapter.tex',
      line: 2,
      generation: 3
    });
    await call('texpane.editorLocation', {
      workspaceId: 'ws-nested',
      generation: 3,
      file: 'main.tex',
      line: 7
    });
    await expect(
      call('texpane.editorLocation', {
        workspaceId: 'ws-nested',
        generation: 2,
        file: 'main.tex',
        line: 3
      })
    ).rejects.toMatchObject({ code: 'stale_selection' });
    expect((await call('texpane.getState', { workspaceId: 'ws-nested' })).editorLocation).toEqual({
      file: 'main.tex',
      line: 7
    });
    expect(
      await call('texpane.consumeGoto', {
        workspaceId: 'ws-nested',
        generation: 2,
        path: 'chapter.tex'
      })
    ).toBeNull();
    expect(
      await call('texpane.consumeGoto', {
        workspaceId: 'ws-nested',
        generation: 3,
        path: 'chapter.tex'
      })
    ).toEqual({ file: 'chapter.tex', line: 2, column: null });

    const stateA2 = await call('texpane.selectProject', {
      workspaceId: 'ws-nested',
      directory: 'a',
      generation: 3
    });
    expect(stateA2.selection).toMatchObject({ directory: 'a', generation: 4 });
    expect(await call('texpane.getState', { workspaceId: 'ws-nested' })).not.toHaveProperty('editorLocation');
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-nested', generation: 4 })).toBeNull();
    await expect(
      call('texpane.wordCount', { workspaceId: 'ws-nested', scope: 'selection', generation: 4 })
    ).rejects.toMatchObject({ code: 'unbound_document' });
    await expect(
      call('texpane.reveal', {
        workspaceId: 'ws-nested',
        file: 'main.tex',
        line: 1,
        generation: 3
      })
    ).rejects.toMatchObject({ code: 'stale_selection' });
    await expect(call('texpane.stop', { workspaceId: 'ws-nested', generation: 3 })).rejects.toMatchObject({
      code: 'stale_selection'
    });
    activeWorkspaceId = 'ws-1';
  });

  it('bounds the projected selection by UTF-8 size while preserving the chosen directory and choices', async () => {
    const bigRoot = path.join(tmp, 'big-selection');
    await writeText(bigRoot, 'main.tex', MAIN_TEX);
    for (let index = 0; index < 80; index++) {
      const first = `d${String(index).padStart(2, '0')}-${'a'.repeat(220)}`;
      const second = `s${'b'.repeat(220)}`;
      await writeText(bigRoot, `${first}/${second}/part.tex`, '\\section{Part}\n');
    }
    workspaces.push({ id: 'ws-big', kind: 'folder', path: bigRoot, name: 'big', hostId: 'local' });
    const state = await call('texpane.getState', { workspaceId: 'ws-big' });
    expect(state.selection.directory).toBe('.');
    expect(state.selection.projects).toContain('.');
    expect(state.selection.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(state.selection), 'utf8')).toBeLessThanOrEqual(48 * 1024);
    expect(state.selection.folders.length).toBeGreaterThan(0);
    expect(state.selection.folders.length).toBeLessThan(160);
    for (const folder of state.selection.folders) {
      expect(typeof folder).toBe('string');
      expect(folder.length).toBeGreaterThan(0);
    }
  });

  it('keeps a chosen offered folder available in the bounded selection', async () => {
    const manyRoot = path.join(tmp, 'many-selection');
    const tex = '\\documentclass{article}\n\\begin{document}\nMany\n\\end{document}\n';
    for (let index = 0; index < 205; index++) {
      await writeText(manyRoot, `p${String(index).padStart(3, '0')}/main.tex`, tex);
    }
    workspaces.push({ id: 'ws-many', kind: 'folder', path: manyRoot, name: 'many', hostId: 'local' });
    activeWorkspaceId = 'ws-many';
    const initial = await call('texpane.getState', { workspaceId: 'ws-many' });
    expect(initial.selection).toMatchObject({ directory: null, generation: 1, truncated: true });
    const target = initial.selection.folders.find(
      (folder: string) => !initial.selection.projects.includes(folder)
    );
    expect(target).toBeTruthy();
    const selected = await call('texpane.selectProject', {
      workspaceId: 'ws-many',
      directory: target,
      generation: 1
    });
    expect(selected.selection).toMatchObject({ directory: target, generation: 2, truncated: true });
    expect(selected.selection.folders).toContain(target);
    expect(Buffer.byteLength(JSON.stringify(selected.selection), 'utf8')).toBeLessThanOrEqual(48 * 1024);
    activeWorkspaceId = 'ws-1';
  });

  it('uses stable error codes and English messages for user-facing conditions', async () => {
    activeWorkspaceId = null;
    await expect(call('texpane.getState')).rejects.toMatchObject({
      code: 'no_workspace',
      message: expect.stringContaining('No Orca workspace')
    });
    activeWorkspaceId = 'ws-1';
    await expect(
      call('texpane.editorLocation', { workspaceId: 'ws-1', generation: 1, file: 'main.tex', line: 0 })
    ).rejects.toMatchObject({
      code: 'invalid_params',
      message: expect.stringContaining('Invalid editor location')
    });
    await expect(
      call('texpane.editorInit', {
        workspaceId: 'ws-1',
        fingerprint: { length: -1, hash: '', head: '', tail: '' }
      })
    ).rejects.toMatchObject({
      code: 'invalid_params',
      message: expect.stringContaining('fingerprint')
    });
    workspaces[0].hostId = 'runtime:remote-box';
    await expect(call('texpane.getState')).rejects.toMatchObject({
      code: 'remote_not_connected',
      message: expect.stringContaining('remote workspace')
    });
    workspaces[0].hostId = 'local';
    const generation = await generationOf();
    await expect(
      call('texpane.wordCount', { workspaceId: 'ws-1', scope: 'selection', generation })
    ).rejects.toMatchObject({
      code: 'unbound_document'
    });
  });
});
