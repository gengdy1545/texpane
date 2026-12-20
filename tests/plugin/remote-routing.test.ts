import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyStats } from '@texpane/core';
import {
  startTexPaneServer,
  type TexPaneServer,
  type TexPaneServerInfo
} from '../../packages/server/src/server.js';
import activate, { deactivate } from '../../plugin/src/worker.js';
import { RemoteProjectClient } from '../../plugin/src/remote-project-client.js';
import { computeFingerprint } from '../../plugin/src/fingerprint.js';
import { makeTempDir, removeDir, waitFor, writeText } from '../helpers/fs.js';

const ORCA_CLI = process.platform === 'linux' ? 'orca-ide' : 'orca';

vi.mock('../../plugin/src/managed-assets', () => ({
  getManagedAssets: () => ({
    launcherSource: '#!/bin/sh\n# texpane-remote\n',
    payload: Buffer.from('// remote-routing managed test payload\n'),
    sha256: 'a61fec6cf98d173402e744e107441d9303a806c3dda441d826a7b151762f56ae'
  })
}));

type Handler = (input: any, context: any) => Promise<any>;

const TOKEN = 'remote-routing-token-1234567890';
const SSH_ALIAS = 'build-box';
const SSH_HOST_ID = `ssh:${SSH_ALIAS}`;
const PANEL_CONTEXT = {
  panel: { id: 'test-panel', surface: 'panel', contributionId: 'panel' }
};
const MAIN_TEX = '\\documentclass{article}\n\\begin{document}\n\\section{Main}\nHello\n\\end{document}\n';
const SECTION_TEX = '\\section{Part A}\nBody\n';
const FIXTURE_PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1200, 0x41), Buffer.from('\n')]);

let tmp: string;
let remoteRoot: string;
let localStateDir: string;
let remoteStateDir: string;
let staticDir: string;
let binDir: string;
let oldPath: string | undefined;
let oldCliBinDir: string | undefined;
let server: TexPaneServer;
let info: TexPaneServerInfo;
let handlers: Map<string, Handler>;
let posts: Array<{ event: string; payload: any }>;
let openCalls: any[];
let openRefuse: boolean;
let activeWorkspaceId: string | null;
let listError: unknown = null;
let workspaces: Array<{
  id: string;
  kind: 'worktree' | 'folder';
  path: string;
  name: string;
  hostId?: string | null;
}>;
let orca: any;
const workspaceEvents = new Map<string, (e: unknown) => void>();
const statusUpdates: unknown[] = [];

async function call(name: string, input: any = {}): Promise<any> {
  const handler = handlers.get(name);
  if (!handler) throw new Error(`missing handler ${name}`);
  return handler(input, PANEL_CONTEXT);
}

/**
 * Writes hermetic Orca CLI and `ssh` doubles for the managed SSH discovery/connect flow.
 * The CLI double answers `host list`, `environment list` and `worktree list` with a single
 * SSH-backed runtime bound to both the listed `ws-remote` workspace and the unlisted
 * `ws-unlisted` workspace. The ssh double answers the `-G` config preflight, the `-N` tunnel
 * (whose debug lines only need to name the already-running real server's loopback port) and
 * the launcher invocation, which reports that same real server as the "remote" endpoint. No
 * network call ever leaves the machine.
 */
async function writeManagedDoubles(): Promise<void> {
  await fs.writeFile(
    path.join(binDir, ORCA_CLI),
    `#!/bin/sh
case "$1 $2" in
  "host list") printf '%s' '{"id":"1","ok":true,"result":{"hosts":[{"kind":"local","id":"local","name":"this"},{"kind":"ssh","id":"${SSH_ALIAS}","name":"${SSH_ALIAS}","connected":true},{"kind":"environment","id":"env-1","name":"build-runtime"}]},"_meta":{"runtimeId":"runtime-local"}}' ;;
  "environment list") printf '%s' '{"id":"2","ok":true,"result":{"environments":[{"id":"env-1","name":"build-runtime","runtimeId":"runtime-1","orcadDeployment":{"kind":"ssh","sshTargetId":"${SSH_ALIAS}","sshTargetGeneration":2}}]},"_meta":{"runtimeId":"runtime-local"}}' ;;
  "worktree list") printf '%s' '{"id":"3","ok":true,"result":{"worktrees":[{"id":"ws-remote","hostId":"${SSH_HOST_ID}","path":"${info.projectRoot}"},{"id":"ws-unlisted","hostId":"${SSH_HOST_ID}","path":"${info.projectRoot}"}],"hostScope":{"hostIds":["local","${SSH_HOST_ID}"],"omittedHostIds":[]},"totalCount":2,"truncated":false},"_meta":{"runtimeId":"runtime-local"}}' ;;
esac
`,
    { mode: 0o755 }
  );
  await fs.writeFile(
    path.join(binDir, 'ssh'),
    `#!/bin/sh
case " $* " in
  *" -G "*)
    dest=""
    for a in "$@"; do dest="$a"; done
    printf 'host %s\nhostname 10.0.0.1\nbatchmode yes\nexitonforwardfailure yes\n' "$dest"
    printf 'debug1: /etc/ssh/ssh_config line 1: Applying options for %s\n' "$dest" >&2
    exit 0 ;;
  *" -N "*)
    printf 'debug1: Local connections to 127.0.0.1:${info.port} forwarded to remote address 127.0.0.1:${info.port}\\ndebug1: Local forwarding listening on 127.0.0.1 port ${info.port}.\\ndebug1: channel 0: new port-listener [port listener] (inactive timeout: 0)\\ndebug1: Entering interactive session.\\n' >&2
    exec sleep 30
    ;;
  *)
    printf '{"url":"http://127.0.0.1:${info.port}/","launchUrl":"http://127.0.0.1:${info.port}/#token=${TOKEN}","token":"${TOKEN}","port":${info.port},"host":"127.0.0.1","projectRoot":"${info.projectRoot}","stateDir":"/tmp/texpane-managed-state","version":"0.2.0"}\\n'
    cat >/dev/null
    ;;
esac
`,
    { mode: 0o755 }
  );
}

/** Confirms the sole discovered managed candidate and connects through the managed SSH double. */
async function managedConnect(targetToken: string): Promise<any> {
  const discovered = await call('texpane.managedDiscover', { targetToken });
  if (discovered.kind !== 'confirm') {
    throw new Error(`managedDiscover did not confirm a candidate: ${JSON.stringify(discovered)}`);
  }
  return call('texpane.managedConnect', {
    targetToken,
    candidateToken: discovered.candidateToken,
    approved: true
  });
}

async function generationOf(workspaceId = 'ws-remote'): Promise<number> {
  return (await call('texpane.getState', { workspaceId })).selection.generation;
}

/** Connects the focused (or explicit) target through the full discover -> confirm -> connect flow. */
async function connect(workspaceId?: string): Promise<any> {
  const status = await call('texpane.remoteStatus', workspaceId ? { workspaceId } : {});
  return managedConnect(status.targetToken);
}

beforeEach(async () => {
  tmp = await makeTempDir();
  remoteRoot = path.join(tmp, 'remote-project');
  localStateDir = path.join(tmp, 'local-state');
  remoteStateDir = path.join(tmp, 'remote-state');
  staticDir = path.join(tmp, 'web');
  binDir = path.join(tmp, 'bin');
  await fs.mkdir(remoteRoot, { recursive: true });
  await writeText(remoteRoot, 'main.tex', MAIN_TEX);
  await writeText(remoteRoot, 'sections/a.tex', SECTION_TEX);
  await writeText(remoteRoot, 'notes.txt', 'not source\n');
  await writeText(staticDir, 'index.html', '<!doctype html><title>TeXPane test</title>');
  await fs.mkdir(binDir, { recursive: true });
  const pdf = path.join(tmp, 'fixture.pdf');
  await fs.writeFile(pdf, FIXTURE_PDF);
  await fs.writeFile(
    path.join(binDir, 'latexmk'),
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
    path.join(binDir, 'synctex'),
    `#!/bin/sh
root="$(cd "$(dirname "$0")/.." && pwd)/remote-project"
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
  process.env.PATH = `${binDir}:${oldPath}`;
  oldCliBinDir = process.env.ORCA_CLI_BIN_DIR;
  process.env.ORCA_CLI_BIN_DIR = binDir;
  process.env.TEXPANE_STATE_DIR = localStateDir;
  const started = await startTexPaneServer({
    projectRoot: remoteRoot,
    workspace: true,
    stateDir: remoteStateDir,
    staticDir,
    token: TOKEN,
    watch: false,
    port: 0
  });
  server = started.server;
  info = started.info;
  await writeManagedDoubles();

  handlers = new Map();
  posts = [];
  openCalls = [];
  openRefuse = false;
  activeWorkspaceId = 'ws-remote';
  statusUpdates.length = 0;
  workspaceEvents.clear();
  listError = null;
  workspaces = [
    { id: 'ws-remote', kind: 'worktree', path: info.projectRoot, name: 'remote-project', hostId: SSH_HOST_ID },
    { id: 'ws-local', kind: 'folder', path: info.projectRoot, name: 'local-project', hostId: 'local' }
  ];
  orca = {
    events: {
      on(name: string, handler: (e: unknown) => void) {
        workspaceEvents.set(name, handler);
        return { dispose: () => workspaceEvents.delete(name) };
      }
    },
    host: {
      call: async (method: string, params: any) => {
        if (method === 'statusBar.update') {
          statusUpdates.push(params);
          return { ok: true };
        }
        if (method === 'workspace.readContext') {
          return activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null;
        }
        if (method === 'workspace.list') {
          if (listError) throw listError;
          return { workspaces, truncated: false };
        }
        if (method === 'editor.open') {
          openCalls.push(params);
          if (openRefuse) throw new Error('Orca refused to open the file.');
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
  activate(orca);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await deactivate();
  if (oldPath !== undefined) process.env.PATH = oldPath;
  if (oldCliBinDir !== undefined) process.env.ORCA_CLI_BIN_DIR = oldCliBinDir;
  else delete process.env.ORCA_CLI_BIN_DIR;
  delete process.env.TEXPANE_STATE_DIR;
  await server.close();
  await removeDir(tmp);
});

describe('remote worker routing integration', () => {
  it('reports a connected workspace when only document matching or project reading failed', async () => {
    expect((await connect()).phase).toBe('connected');
    const init = () =>
      call('texpane.editorInit', { workspaceId: 'ws-remote', fingerprint: computeFingerprint(MAIN_TEX) });
    for (const [method, failedStep] of [
      ['locateByFingerprint', 'document'],
      ['getState', 'project']
    ] as const) {
      const spy = vi.spyOn(RemoteProjectClient.prototype, method).mockRejectedValueOnce(new Error('unavailable'));
      try {
        expect(await init()).toMatchObject({ match: 'unavailable', remoteConnected: true, failedStep });
        expect(await call('texpane.editorConnection', { workspaceId: 'ws-remote' })).toMatchObject({
          connected: true
        });
        expect(await init()).toMatchObject({ match: 'unique', path: 'main.tex' });
      } finally {
        spy.mockRestore();
      }
    }
  });

  it('retains local watchers across days away and closes them on explicit removal', async () => {
    const focus = workspaceEvents.get('workspace.changed')!;
    const local = { workspaceId: 'ws-local' };
    const other = { workspaceId: 'ws-remote' };
    const read = async () => (await call('texpane.getState', local)).selection.generation;
    focus({ context: local });
    const generation = await read();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      focus({ context: null });
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
      focus({ context: other });
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
      focus({ context: local });
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
      expect(await read()).toBe(generation);
      focus({ context: other });
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    } finally {
      vi.useRealTimers();
    }
    focus({ context: local });
    const reopened = await read();
    expect(reopened).toBe(generation);
    workspaceEvents.get('workspace.removed')!(local);
    expect(await read()).toBeGreaterThan(reopened);
  });

  it('keeps one verified session across focus changes and releases it when Orca removes the workspace', async () => {
    const focus = workspaceEvents.get('workspace.changed')!;
    expect(statusUpdates).toEqual([expect.objectContaining({ id: 'texpane-ssh', visible: false })]);
    focus({ context: { workspaceId: 'ws-remote' } });
    expect((await connect()).phase).toBe('connected');
    const initial = await call('texpane.getState');
    await waitFor(() =>
      posts.some(p => p.event === 'texpane.stateChanged' && p.payload.workspaceId === 'ws-remote')
    );
    const fetch = vi.spyOn(RemoteProjectClient.prototype, 'getState');
    try {
      expect(await call('texpane.remoteStatus', { includeLocalState: true })).toMatchObject({
        focusedWorkspaceId: 'ws-remote',
        target: 'remote',
        phase: 'connected',
        remoteState: initial
      });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
    expect(await call('texpane.remoteStatus')).not.toHaveProperty('remoteState');
    for (let i = 0; i < 10; i++) {
      focus({ context: null });
      focus({ context: { workspaceId: 'ws-local' } });
      focus({ context: { workspaceId: 'ws-remote' } });
      expect(await call('texpane.remoteStatus')).toMatchObject({ phase: 'connected' });
    }
    expect((await call('texpane.getState')).selection).toEqual(initial.selection);
    expect(statusUpdates).toHaveLength(2);
    expect(statusUpdates[1]).toEqual({ id: 'texpane-ssh', visible: true, text: 'TeXPane SSH · 1' });
    const remove = workspaceEvents.get('workspace.removed')!;
    remove({ workspaceId: 'ws-remote', workspaceListId: 'other' });
    expect((await call('texpane.remoteStatus')).phase).toBe('connected');
    remove({ workspaceId: 'legacy', workspaceListId: 'ws-remote' });
    expect(statusUpdates.at(-1)).toMatchObject({ visible: false });
    expect(await call('texpane.remoteStatus')).toMatchObject({ phase: 'idle', canConnect: true });
    await expect(call('texpane.getState')).rejects.toMatchObject({ code: 'remote_not_connected' });
    await deactivate();
    expect(workspaceEvents.size).toBe(0);
  });

  it('pages safe remote main files by count and encoded bytes without exposing source metadata', async () => {
    await connect();
    const workspaceId = 'ws-remote';
    const generation = await generationOf();
    const list = (offset: number) => call('texpane.listMainFiles', { workspaceId, generation, offset });
    await expect(list(0)).resolves.toEqual({ files: ['main.tex', 'sections/a.tex'], nextOffset: null });

    const short = Array.from({ length: 210 }, (_, i) => `a${i}.tex`);
    const long = Array.from({ length: 190 }, (_, i) => `z${'章'.repeat(75)}/${'"'.repeat(100)}${i}.tex`);
    const expected = [...short, ...long].sort();
    const getState = RemoteProjectClient.prototype.getState;
    vi.spyOn(RemoteProjectClient.prototype, 'getState').mockImplementation(async function (
      this: RemoteProjectClient
    ) {
      const state = await getState.call(this);
      return {
        ...state,
        sourceFiles: [
          ...long,
          ...short,
          short[0],
          'not.tex.bib',
          '/root.tex',
          '../outside.tex',
          'a//file.tex',
          './file.tex',
          'C:/file.tex',
          'a\\file.tex',
          `${'界'.repeat(90)}.tex`,
          `${'dir/'.repeat(65)}deep.tex`,
          'private/key.tex',
          '.git/main.tex',
          'bad\nname.tex'
        ]
      };
    });
    const seen: string[] = [];
    do {
      const page = await list(seen.length);
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(48 * 1024);
      expect(page.files.length).toBeGreaterThan(0);
      expect(page.files.length).toBeLessThanOrEqual(200);
      seen.push(...page.files);
      expect(page.nextOffset).toBe(seen.length < expected.length ? seen.length : null);
      if (page.nextOffset === null) break;
    } while (seen.length < expected.length);
    expect(seen).toEqual(expected);
  });

  it('drops remote main file results if focus or the selected project changes during the read', async () => {
    await connect();
    const workspaceId = 'ws-remote';
    await writeText(remoteRoot, 'second/main.tex', MAIN_TEX);
    await writeText(remoteRoot, 'second/part.tex', SECTION_TEX);
    const { selection } = await call('texpane.refresh', { workspaceId });
    const input = { workspaceId, generation: selection.generation, offset: 0 };
    const getState = RemoteProjectClient.prototype.getState;
    const reads = vi.spyOn(RemoteProjectClient.prototype, 'getState');
    reads.mockImplementationOnce(async function (this: RemoteProjectClient) {
      const state = await getState.call(this);
      activeWorkspaceId = 'ws-local';
      return state;
    });
    await expect(call('texpane.listMainFiles', input)).rejects.toMatchObject({ code: 'stale_selection' });
    activeWorkspaceId = workspaceId;
    reads.mockImplementationOnce(async function (this: RemoteProjectClient) {
      const state = await getState.call(this);
      await call('texpane.selectProject', { workspaceId, generation: input.generation, directory: 'second' });
      return state;
    });
    await expect(call('texpane.listMainFiles', input)).rejects.toMatchObject({ code: 'stale_selection' });
    await expect(call('texpane.listMainFiles', { ...input, generation: await generationOf() })).resolves.toEqual({
      files: ['main.tex', 'part.tex'],
      nextOffset: null
    });
  });

  it('routes listed remote requests through a real server and isolates a local same-root workspace', async () => {
    await expect(call('texpane.getState', { workspaceId: 'ws-remote' })).rejects.toMatchObject({
      code: 'remote_not_connected'
    });
    expect((await call('texpane.getState', { workspaceId: 'ws-local' })).mainFile).toBe('main.tex');

    const connected = await connect();
    expect(connected).toMatchObject({
      target: 'remote',
      phase: 'connected',
      canConnect: false,
      canDisconnect: true
    });
    expect(JSON.stringify(connected)).not.toContain(TOKEN);
    expect(JSON.stringify(connected)).not.toContain(info.projectRoot);
    expect(posts).toContainEqual({
      event: 'texpane.remoteChanged',
      payload: { workspaceId: 'ws-remote', connected: true }
    });
    const state = await call('texpane.getState', { workspaceId: 'ws-remote' });
    expect(state).toMatchObject({ workspaceId: 'ws-remote', mainFile: 'main.tex' });
    for (const omitted of [
      'projectRoot',
      'projectName',
      'mainSource',
      'updatedAt',
      'watchEnabled',
      'serverVersion'
    ]) {
      expect(state).not.toHaveProperty(omitted);
    }
    expect(state.compile).not.toHaveProperty('logTail');

    expect(await call('texpane.editorConnection', { workspaceId: 'ws-remote' })).toMatchObject({
      connected: true
    });
    expect(await call('texpane.editorConnection', { workspaceId: 'ws-local' })).toEqual({
      connected: false,
      generation: null
    });
    const remoteInit = await call('texpane.editorInit', {
      workspaceId: 'ws-remote',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    expect(remoteInit).toMatchObject({
      path: 'main.tex',
      match: 'unique',
      local: false,
      workspaceId: 'ws-remote'
    });
    const localInit = await call('texpane.editorInit', {
      workspaceId: 'ws-local',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    expect(localInit).toMatchObject({
      path: 'main.tex',
      match: 'unique',
      local: true,
      workspaceId: 'ws-local'
    });

    const generation = await generationOf('ws-remote');
    const configured = await call('texpane.updateConfig', {
      workspaceId: 'ws-remote',
      trusted: true,
      compileMode: 'manual',
      generation
    });
    expect(configured).toMatchObject({ trusted: true, config: { compileMode: 'manual' } });

    await writeText(
      info.projectRoot,
      'later.tex',
      '\\documentclass{article}\n\\begin{document}\n\\section{Later}\nText\n\\end{document}\n'
    );
    const refreshed = await call('texpane.refresh', { workspaceId: 'ws-remote' });
    expect(JSON.stringify(refreshed.mainFiles)).toContain('later.tex');

    const selection = emptyStats();
    selection.words.body.en = 3;
    const location = {
      workspaceId: 'ws-remote',
      generation,
      file: 'sections/a.tex',
      line: 2,
      selectionId: '123-55'
    };
    await call('texpane.editorLocation', location);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const pending = call('texpane.wordCount', {
      workspaceId: 'ws-remote',
      scope: 'selection',
      generation
    });
    await waitFor(() => posts.some(p => p.event === 'texpane.selectionRequested'), 1000);
    await call('texpane.editorLocation', { ...location, selection });
    const selected = await pending;
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(selected.stats.words.body.en).toBe(3);
    fetchSpy.mockRestore();
    const fileWords = await call('texpane.wordCount', {
      workspaceId: 'ws-remote',
      scope: 'file',
      generation
    });
    expect(fileWords.sections.map((section: any) => section.file)).toEqual(['sections/a.tex']);
    expect(fileWords.stats.words.body.en).toBe(1);
    const projectWords = await call('texpane.wordCount', {
      workspaceId: 'ws-remote',
      scope: 'project',
      generation
    });
    expect(projectWords.sections.map((section: any) => section.file)).toContain('main.tex');

    for (const [file, code] of [
      ['../escape.tex', 'invalid_path'],
      ['/etc/passwd.tex', 'invalid_path'],
      ['notes.txt', 'not_allowed'],
      ['private/notes.tex', 'forbidden_path']
    ] as const) {
      await expect(
        call('texpane.editorLocation', { workspaceId: 'ws-remote', generation, file, line: 1 })
      ).rejects.toMatchObject({
        code
      });
    }
    expect(openCalls).toHaveLength(0);

    await call('texpane.editorLocation', {
      workspaceId: 'ws-local',
      generation: 1,
      file: 'main.tex',
      line: 9
    });
    expect((await call('texpane.getState', { workspaceId: 'ws-local' })).editorLocation).toEqual({
      file: 'main.tex',
      line: 9
    });
    expect((await call('texpane.getState', { workspaceId: 'ws-remote' })).editorLocation).toEqual({
      file: 'sections/a.tex',
      line: 2
    });

    posts.length = 0;
    const reveal = await call('texpane.reveal', {
      workspaceId: 'ws-remote',
      file: 'sections/a.tex',
      line: 2,
      column: 4,
      generation
    });
    expect(reveal).toEqual({ ok: true, opened: true, workspaceId: 'ws-remote' });
    expect(openCalls).toEqual([{ workspaceId: 'ws-remote', path: 'sections/a.tex' }]);
    expect(
      await call('texpane.consumeGoto', { workspaceId: 'ws-remote', generation, path: 'sections/a.tex' })
    ).toEqual({
      file: 'sections/a.tex',
      line: 2,
      column: 4
    });

    openRefuse = true;
    const refused = await call('texpane.reveal', {
      workspaceId: 'ws-remote',
      file: 'sections/a.tex',
      line: 5,
      generation
    });
    expect(refused).toMatchObject({
      ok: true,
      opened: false,
      workspaceId: 'ws-remote',
      error: expect.stringContaining('Open that file in the workspace manually')
    });
    expect(
      await call('texpane.consumeGoto', { workspaceId: 'ws-remote', generation, path: 'sections/a.tex' })
    ).toEqual({
      file: 'sections/a.tex',
      line: 5,
      column: null
    });
    openRefuse = false;

    posts.length = 0;
    await call('texpane.compile', { workspaceId: 'ws-remote', generation });
    let compiled: any = null;
    await waitFor(async () => {
      compiled = await call('texpane.getState', { workspaceId: 'ws-remote' });
      return compiled.compile.status === 'success' && compiled.pdf !== null;
    }, 8000);
    expect(compiled.compile).not.toHaveProperty('logTail');
    const rev = compiled.pdf.rev as string;
    await waitFor(
      () =>
        posts.some(
          entry =>
            entry.event === 'texpane.stateChanged' &&
            entry.payload.workspaceId === 'ws-remote' &&
            entry.payload.state.pdf?.rev === rev
        ),
      5000
    );
    const stateEvent = posts.find(
      entry => entry.event === 'texpane.stateChanged' && entry.payload.state.pdf?.rev === rev
    );
    expect(stateEvent?.payload.state).not.toHaveProperty('projectRoot');
    expect(stateEvent?.payload.state).not.toHaveProperty('projectName');
    expect(JSON.stringify(stateEvent?.payload)).not.toContain(TOKEN);
    expect(JSON.stringify(stateEvent?.payload)).not.toContain(info.projectRoot);

    const stopped = await call('texpane.stop', { workspaceId: 'ws-remote', generation });
    expect(stopped).not.toHaveProperty('projectRoot');

    const chunk = await call('texpane.pdfChunk', {
      workspaceId: 'ws-remote',
      rev,
      offset: 0,
      length: 64
    });
    expect(chunk).toMatchObject({ rev, offset: 0, size: FIXTURE_PDF.length, length: 64 });
    expect(Buffer.from(chunk.base64, 'base64').equals(FIXTURE_PDF.subarray(0, 64))).toBe(true);
    await expect(
      call('texpane.pdfChunk', { workspaceId: 'ws-remote', rev: 'bad!', offset: 0, length: 8 })
    ).rejects.toMatchObject({ code: 'invalid_params' });

    const forward = await call('texpane.forwardSync', {
      workspaceId: 'ws-remote',
      rev,
      file: 'main.tex',
      line: 4,
      column: 2
    });
    expect(forward).toMatchObject({
      page: 2,
      x: 12.5,
      y: 34.5,
      width: 40,
      height: 8,
      file: 'main.tex',
      line: 4
    });
    await expect(
      call('texpane.forwardSync', {
        workspaceId: 'ws-remote',
        rev: 'old-rev',
        file: 'main.tex',
        line: 4
      })
    ).rejects.toMatchObject({ code: 'stale_revision' });

    const reverse = await call('texpane.reverseSync', {
      workspaceId: 'ws-remote',
      rev,
      page: 2,
      x: 12.5,
      y: 34.5
    });
    expect(reverse).toMatchObject({
      target: { file: 'sections/a.tex', line: 2, column: 3 },
      opened: true,
      workspaceId: 'ws-remote'
    });
    expect(openCalls.at(-1)).toEqual({ workspaceId: 'ws-remote', path: 'sections/a.tex' });
    const reverseInit = await call('texpane.editorInit', {
      workspaceId: 'ws-remote',
      fingerprint: computeFingerprint(SECTION_TEX)
    });
    expect(reverseInit).toMatchObject({
      path: 'sections/a.tex',
      local: false,
      pendingGoto: { file: 'sections/a.tex', line: 2, column: 3 }
    });

    const disconnected = await call('texpane.remoteDisconnect', {
      targetToken: connected.targetToken
    });
    expect(disconnected).toMatchObject({ target: 'remote', phase: 'disconnected' });
    expect(await call('texpane.editorConnection', { workspaceId: 'ws-remote' })).toEqual({
      connected: false,
      generation: null
    });
    expect(posts).toContainEqual({
      event: 'texpane.remoteChanged',
      payload: { workspaceId: 'ws-remote', connected: false }
    });
    await expect(call('texpane.getState', { workspaceId: 'ws-remote' })).rejects.toMatchObject({
      code: 'remote_not_connected'
    });
    expect((await call('texpane.getState', { workspaceId: 'ws-local' })).workspaceId).toBe('ws-local');

    const reconnected = await connect('ws-remote');
    expect(reconnected.phase).toBe('connected');
    expect(await call('texpane.getState', { workspaceId: 'ws-remote' })).not.toHaveProperty('editorLocation');

    posts.length = 0;
    await deactivate();
    expect(posts).toContainEqual({
      event: 'texpane.remoteChanged',
      payload: { workspaceId: 'ws-remote', connected: false }
    });
    activate(orca);
    await expect(call('texpane.getState', { workspaceId: 'ws-remote' })).rejects.toMatchObject({
      code: 'remote_not_connected'
    });
  });

  it('keeps an unlisted focused workspace working on focused and pinned requests after connect', async () => {
    activeWorkspaceId = 'ws-unlisted';
    const status = await call('texpane.remoteStatus');
    expect(status).toMatchObject({
      target: 'remote',
      phase: 'idle',
      canConnect: true
    });
    const connected = await managedConnect(status.targetToken);
    expect(connected).toMatchObject({
      target: 'remote',
      phase: 'connected'
    });
    expect(JSON.stringify(connected)).not.toContain(info.projectRoot);
    expect(posts).toContainEqual({
      event: 'texpane.remoteChanged',
      payload: { workspaceId: 'ws-unlisted', connected: true }
    });
    const focused = await call('texpane.getState');
    expect(focused).toMatchObject({ workspaceId: 'ws-unlisted', mainFile: 'main.tex' });
    const pinned = await call('texpane.getState', { workspaceId: 'ws-unlisted' });
    expect(pinned.mainFile).toBe('main.tex');
    const init = await call('texpane.editorInit', {
      workspaceId: 'ws-unlisted',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    expect(init).toMatchObject({
      path: 'main.tex',
      match: 'unique',
      local: false,
      workspaceId: 'ws-unlisted'
    });
    const generation = await generationOf('ws-unlisted');
    const configured = await call('texpane.updateConfig', {
      workspaceId: 'ws-unlisted',
      trusted: true,
      compileMode: 'manual',
      generation
    });
    expect(configured.trusted).toBe(true);
    await call('texpane.compile', { workspaceId: 'ws-unlisted', generation });
    await waitFor(async () => {
      const state = await call('texpane.getState', { workspaceId: 'ws-unlisted' });
      return state.compile.status === 'success' && state.pdf !== null;
    }, 8000);

    const disconnected = await call('texpane.remoteDisconnect', {
      targetToken: connected.targetToken
    });
    expect(disconnected.phase).toBe('disconnected');
    await expect(call('texpane.getState')).rejects.toMatchObject({ code: 'remote_not_connected' });
    await expect(call('texpane.getState', { workspaceId: 'ws-unlisted' })).rejects.toMatchObject({
      code: 'remote_not_connected'
    });
  });

  it('keeps a remote connection after a transient workspace list failure on a PDF chunk', async () => {
    const connected = await connect();
    expect(connected.phase).toBe('connected');
    const generation = await generationOf('ws-remote');
    await call('texpane.updateConfig', {
      workspaceId: 'ws-remote',
      trusted: true,
      compileMode: 'manual',
      generation
    });
    await call('texpane.compile', { workspaceId: 'ws-remote', generation });
    let compiled: any = null;
    await waitFor(async () => {
      compiled = await call('texpane.getState', { workspaceId: 'ws-remote' });
      return compiled.compile.status === 'success' && compiled.pdf !== null;
    }, 8000);
    const rev = compiled.pdf.rev as string;
    posts.length = 0;

    listError = Object.assign(new Error('Rate limited.'), {
      code: 'rate_limited',
      retryable: true,
      retryAfterMs: 1000
    });
    await expect(
      call('texpane.pdfChunk', { workspaceId: 'ws-remote', rev, offset: 0, length: 16 })
    ).rejects.toMatchObject({ code: 'workspace_unavailable' });
    expect(posts).not.toContainEqual({
      event: 'texpane.remoteChanged',
      payload: { workspaceId: 'ws-remote', connected: false }
    });

    listError = null;
    const chunk = await call('texpane.pdfChunk', { workspaceId: 'ws-remote', rev, offset: 0, length: 16 });
    expect(chunk).toMatchObject({ rev, offset: 0, size: FIXTURE_PDF.length, length: 16 });
    expect(Buffer.from(chunk.base64, 'base64').equals(FIXTURE_PDF.subarray(0, 16))).toBe(true);

    workspaces[0].path = path.join(tmp, 'moved-project');
    await expect(
      call('texpane.pdfChunk', { workspaceId: 'ws-remote', rev, offset: 0, length: 16 })
    ).rejects.toMatchObject({ code: 'target_changed' });
    expect(posts).toContainEqual({
      event: 'texpane.remoteChanged',
      payload: { workspaceId: 'ws-remote', connected: false }
    });
  });

  it('invalidates a remote binding on classification changes and requires an explicit reconnect', async () => {
    const connected = await connect();
    expect(connected.phase).toBe('connected');

    workspaces[0].hostId = 'local';
    posts.length = 0;
    const localStatus = await call('texpane.remoteStatus', {
      workspaceId: 'ws-remote'
    });
    expect(localStatus).toMatchObject({ target: 'local', phase: 'idle' });
    expect(posts).toContainEqual({
      event: 'texpane.remoteChanged',
      payload: { workspaceId: 'ws-remote', connected: false }
    });
    expect((await call('texpane.getState', { workspaceId: 'ws-remote' })).mainFile).toBe('main.tex');

    workspaces[0].hostId = SSH_HOST_ID;
    await expect(call('texpane.getState', { workspaceId: 'ws-remote' })).rejects.toMatchObject({
      code: 'remote_not_connected'
    });
    const status = await call('texpane.remoteStatus', {
      workspaceId: 'ws-remote'
    });
    expect(status).toMatchObject({ target: 'remote', phase: 'idle', canConnect: true });
    const reconnected = await managedConnect(status.targetToken);
    expect(reconnected.phase).toBe('connected');
    expect(await call('texpane.getState', { workspaceId: 'ws-remote' })).toMatchObject({
      workspaceId: 'ws-remote',
      mainFile: 'main.tex'
    });
  });
});
