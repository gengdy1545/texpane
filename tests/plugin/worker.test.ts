import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyStats, ProjectSession } from '@texpane/core';
import activate, { deactivate } from '../../plugin/src/worker.js';
import { selectionInfo } from '../../plugin/src/editor/selection-info.js';
import { computeFingerprint } from '../../plugin/src/fingerprint.js';
import { makeTempDir, removeDir, waitFor, writeText } from '../helpers/fs.js';

type Handler = (input: any, context: { panel?: { id: string }; signal?: AbortSignal }) => Promise<any>;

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
let workspaces: Array<{ id: string; path: string; name: string; hostId?: string | null }>;
let orca: any;

async function setupFakeOrca(): Promise<void> {
  handlers = new Map();
  posts = [];
  openCalls = [];
  activeWorkspaceId = 'ws-1';
  workspaces = [{ id: 'ws-1', path: root, name: 'project', hostId: 'local' }];
  orca = {
    host: {
      call: async (method: string, params: any) => {
        if (method === 'workspace.readContext') {
          return activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null;
        }
        if (method === 'workspace.list') return { workspaces };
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
  return handler(input ?? {}, { panel: { id: panelId } });
}

async function compileAndWait(workspaceId = 'ws-1'): Promise<any> {
  await call('texpane.updateConfig', { workspaceId, trusted: true, compileMode: 'manual' });
  await call('texpane.compile', { workspaceId });
  await waitFor(async () => {
    const state = await call('texpane.getState', { workspaceId });
    return state.compile.status === 'success' && state.pdf !== null;
  }, 5000);
  return call('texpane.getState', { workspaceId });
}

function decodeChunk(result: { base64: string }): Buffer {
  return Buffer.from(result.base64, 'base64');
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
      'texpane.editorInit',
      'texpane.editorLocation',
      'texpane.forwardSync',
      'texpane.getState',
      'texpane.pdfChunk',
      'texpane.refresh',
      'texpane.reveal',
      'texpane.reverseSync',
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
    for (const workspaceId of ['', {}, 'w'.repeat(4097)]) {
      await expect(call('texpane.updateConfig', { workspaceId, trusted: true })).rejects.toMatchObject({
        code: 'invalid_params'
      });
    }
    expect((await call('texpane.getState')).trusted).toBe(false);
  });

  it('serializes independent config patches and survives a rejected patch', async () => {
    await Promise.all([
      call('texpane.updateConfig', { main: 'main.tex' }),
      call('texpane.updateConfig', { engine: 'xelatex' })
    ]);
    await expect(call('texpane.updateConfig', { main: '../no.tex' })).rejects.toThrow();
    const state = await call('texpane.updateConfig', { compileMode: 'manual' });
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

  it('rejects remote, runtime, UNC and relative workspaces for local-only adapters', async () => {
    workspaces[0].hostId = 'ssh:build-box';
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });
    const remoteInit = await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    expect(remoteInit).toMatchObject({
      match: 'unavailable',
      local: false,
      workspaceId: 'ws-1',
      code: 'unsupported_host'
    });
    expect(remoteInit.error).toContain('ssh:build-box');

    workspaces[0] = { id: 'ws-1', path: root, name: 'project', hostId: 'runtime:container' };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });

    workspaces[0] = { id: 'ws-1', path: '\\\\server\\share\\project', name: 'project', hostId: 'local' };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });

    workspaces[0] = { id: 'ws-1', path: '//server/share/project', name: 'project', hostId: 'local' };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });

    workspaces[0] = { id: 'ws-1', path: 'relative/project', name: 'project', hostId: 'local' };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });

    // Only explicit local rows and documented hostless project groups are local.
    workspaces[0] = { id: 'ws-1', path: root, name: 'unknown' };
    await expect(call('texpane.getState', { workspaceId: 'ws-1' })).rejects.toMatchObject({
      code: 'unsupported_host'
    });
    workspaces[0] = { id: 'ws-1', path: root, name: 'project', hostId: 'local' };
    expect((await call('texpane.getState', { workspaceId: 'ws-1' })).mainFile).toBe('main.tex');
    workspaces[0] = { id: 'ws-1', path: root, name: 'project', hostId: null };
    expect((await call('texpane.getState', { workspaceId: 'ws-1' })).mainFile).toBe('main.tex');
  });

  it('shares one in-flight project session open across concurrent first requests', async () => {
    const openSpy = vi.spyOn(ProjectSession, 'open');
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
      engine: 'xelatex'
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

    await call('texpane.stop');
    const afterEditorCompile = await call('texpane.compile', { workspaceId: 'ws-1', origin: 'editor' });
    expect(['success', 'running', 'queued']).toContain(afterEditorCompile.compile.status);
    await waitFor(
      async () => (await call('texpane.getState', { workspaceId: 'ws-1' })).compile.running === false,
      5000
    );
    const stopped = await call('texpane.stop', { workspaceId: 'ws-1', origin: 'editor' });
    expect(stopped.compile.running).toBe(false);
    await expect(call('texpane.compile', { workspaceId: 'ws-1', origin: 'bogus' })).rejects.toMatchObject({
      code: 'invalid_params'
    });
    await expect(call('texpane.stop', { workspaceId: 'ws-1', origin: 'bogus' })).rejects.toMatchObject({
      code: 'invalid_params'
    });

    // A second workspace reuses the worker without crossing state events into ws-1.
    const root2 = path.join(tmp, 'project-two');
    await fs.mkdir(root2, { recursive: true });
    await writeText(root2, 'two.tex', '\\documentclass{article}\n\\begin{document}\nTwo\n\\end{document}\n');
    workspaces.push({ id: 'ws-2', path: root2, name: 'project-two', hostId: 'local' });
    posts.length = 0;
    const second = await compileAndWait('ws-2');
    expect(second.projectRoot).toBe(await fs.realpath(root2));
    const secondEvents = posts.filter(p => p.event === 'texpane.stateChanged');
    expect(secondEvents.length).toBeGreaterThan(0);
    expect(secondEvents.every(p => p.payload.workspaceId === 'ws-2')).toBe(true);
    expect(secondEvents.every(p => p.payload.state.projectRoot === second.projectRoot)).toBe(true);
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
    await writeText(rootDup, 'a.tex', '\\section{Duplicate}\n');
    await writeText(rootDup, 'b.tex', '\\section{Duplicate}\n');
    workspaces.push({ id: 'ws-3', path: rootDup, name: 'duplicate-project', hostId: 'local' });
    const ambiguous = await call('texpane.editorInit', {
      workspaceId: 'ws-3',
      fingerprint: computeFingerprint('\\section{Duplicate}\n')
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
    await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    const revealMain = await call('texpane.reveal', {
      workspaceId: 'ws-1',
      file: 'main.tex',
      line: 4,
      column: 2
    });
    expect(revealMain).toEqual({ ok: true, opened: false, workspaceId: 'ws-1' });
    expect(openCalls).toHaveLength(0);
    expect(posts.at(-1)).toEqual({
      event: 'texpane.goto',
      payload: { workspaceId: 'ws-1', target: { file: 'main.tex', line: 4, column: 2 } }
    });
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1', path: 'main.tex' })).toEqual({
      file: 'main.tex',
      line: 4,
      column: 2
    });
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1', path: 'main.tex' })).toBeNull();

    // Re-revealing the same file keeps only the latest target.
    await call('texpane.reveal', { workspaceId: 'ws-1', file: 'main.tex', line: 1 });
    await call('texpane.reveal', { workspaceId: 'ws-1', file: 'main.tex', line: 3 });
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1', path: 'main.tex' })).toEqual({
      file: 'main.tex',
      line: 3,
      column: null
    });

    const revealOther = await call('texpane.reveal', {
      workspaceId: 'ws-1',
      file: 'sections/a.tex',
      line: 2,
      column: 0
    });
    expect(revealOther).toEqual({ ok: true, opened: true, workspaceId: 'ws-1' });
    expect(openCalls).toEqual([{ workspaceId: 'ws-1', path: 'sections/a.tex' }]);
    expect(posts.at(-1)).toEqual({
      event: 'texpane.goto',
      payload: { workspaceId: 'ws-1', target: { file: 'sections/a.tex', line: 2, column: 0 } }
    });
    // The currently identified editor is main.tex, so it must not consume a.tex's goto.
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1' })).toBeNull();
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
      call('texpane.reveal', { workspaceId: 'ws-1', file: '../outside.tex', line: 1 })
    ).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(
      call('texpane.reveal', { workspaceId: 'ws-1', file: '/etc/passwd.tex', line: 1 })
    ).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(call('texpane.reveal', { workspaceId: 'ws-1', file: 'main.pdf', line: 1 })).rejects.toMatchObject(
      { code: 'not_allowed' }
    );
    await expect(
      call('texpane.reveal', { workspaceId: 'ws-1', file: 'private/notes.tex', line: 1 })
    ).rejects.toMatchObject({ code: 'forbidden_path' });
    await expect(
      call('texpane.reveal', { workspaceId: 'ws-1', file: 'missing.tex', line: 1 })
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(openCalls).toHaveLength(openCount);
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
      payload: { workspaceId: 'ws-1', target: { file: 'sections/a.tex', line: 2, column: 3 } }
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

  it('delivers an in-file reverse jump only to its caller and rejects stale PDF coordinates', async () => {
    const { pdf } = await compileAndWait('ws-1');
    const input = { workspaceId: 'ws-1', page: 2, x: 12.5, y: 34.5, rev: pdf.rev, sourceFile: 'sections/a.tex' };
    const before = posts.filter(p => p.event === 'texpane.goto').length;
    expect(await call('texpane.reverseSync', input)).toMatchObject({
      target: { file: 'sections/a.tex', line: 2, column: 3 },
      opened: false
    });
    expect(posts.filter(p => p.event === 'texpane.goto')).toHaveLength(before);
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1', path: input.sourceFile })).toBeNull();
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
    const count = (scope: string) => call('texpane.wordCount', { workspaceId, scope });
    await expect(call('texpane.wordCount', { scope: 'project' })).rejects.toMatchObject({
      code: 'invalid_params'
    });
    await expect(count('unknown')).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(count('file')).rejects.toMatchObject({ code: 'unbound_document' });
    const project = await count('project');
    expect(project.stats.words.body).toEqual({ en: 1, zh: 0 });
    expect(project.texcount).toBeUndefined();
    const location = { workspaceId, file: 'sections/a.tex', line: 2 };
    const selection = selectionInfo({
      getSelectionRange: () => ({ from: 2, to: 18 }),
      getSelectedText: () => 'Selected words 中文'
    });
    expect(JSON.stringify(selection)).not.toContain('Selected');
    await call('texpane.editorLocation', { ...location, ...selection });
    expect((await count('file')).stats.words.headings.en).toEqual(2);
    expect((await count('selection')).stats.words.body).toEqual({ en: 2, zh: 2 });
    expect(posts.at(-1)).toEqual({ event: 'texpane.editorLocation', payload: location });
    const state = await call('texpane.getState', { workspaceId });
    expect(state.editorLocation).toEqual({ file: location.file, line: 2 });
    expect(state.compile.runCount).toEqual(0);
    workspaces.push({ id: 'other', path: root, name: 'same folder', hostId: 'local' });
    await expect(call('texpane.wordCount', { workspaceId: 'other', scope: 'selection' })).rejects.toMatchObject({
      code: 'unbound_document'
    });

    const bad = emptyStats();
    bad.words.body.zh = -1;
    await expect(call('texpane.editorLocation', { ...location, selection: bad })).rejects.toMatchObject({
      code: 'invalid_params'
    });
    await call('texpane.editorLocation', { ...location, selection: null });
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
      call('texpane.editorLocation', { workspaceId: 'ws-1', file: 'main.tex', line: 4 })
    ).resolves.toEqual({ ok: true });
    expect(posts.filter(p => p.event === 'texpane.editorLocation')).toEqual([
      { event: 'texpane.editorLocation', payload: { workspaceId: 'ws-1', file: 'main.tex', line: 4 } }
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
      call('texpane.editorLocation', { workspaceId: 'ws-1', file: '../outside.tex', line: 1 })
    ).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(
      call('texpane.editorLocation', { workspaceId: 'ws-1', file: 'notes.txt', line: 1 })
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(
      call('texpane.editorLocation', { workspaceId: 'ws-missing', file: 'main.tex', line: 1 })
    ).rejects.toMatchObject({ code: 'no_workspace' });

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
    workspaces.push({ id: 'ws-2', path: root2, name: 'project-two', hostId: 'local' });
    const otherPanel = await callFrom('panel-2', 'texpane.getState', { workspaceId: 'ws-2' });
    expect(otherPanel).not.toHaveProperty('editorLocation');
    posts.length = 0;
    await call('texpane.editorLocation', { workspaceId: 'ws-2', file: 'two.tex', line: 2 });
    expect(posts.filter(p => p.event === 'texpane.editorLocation')).toEqual([
      { event: 'texpane.editorLocation', payload: { workspaceId: 'ws-2', file: 'two.tex', line: 2 } }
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
      expect(state.compile).not.toHaveProperty('logTail');
      expect(state).toMatchObject({
        projectName: 'project',
        mainFile: 'main.tex',
        config: { engine: 'pdflatex', compileMode: 'on-save' }
      });
      expect(typeof state.updatedAt).toBe('number');
      expect(Array.isArray(state.mainFiles)).toBe(true);
      expect(Array.isArray(state.outline)).toBe(true);
      expect(Array.isArray(state.compile.diagnostics)).toBe(true);
      expect(state).toHaveProperty('pdf');
      expect(state).toHaveProperty('mainSource');
    };

    const initial = await call('texpane.getState', { workspaceId: 'ws-1' });
    expect(initial.trusted).toBe(false);
    expect(initial.pdf).toBeNull();
    expectPluginState(initial);
    const trusted = await call('texpane.updateConfig', { workspaceId: 'ws-1', trusted: true });
    expect(trusted.trusted).toBe(true);
    expectPluginState(trusted);
    expectPluginState(await call('texpane.refresh', { workspaceId: 'ws-1' }));
    expectPluginState(await call('texpane.compile', { workspaceId: 'ws-1' }));
    await waitFor(async () => (await call('texpane.getState')).compile.running === false, 5000);
    const stopped = await call('texpane.stop', { workspaceId: 'ws-1' });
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
    const openSpy = vi.spyOn(ProjectSession, 'open');
    await call('texpane.getState', { workspaceId: 'ws-1' });
    const session = (await openSpy.mock.results[0]!.value) as ProjectSession;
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
    await call('texpane.editorInit', {
      workspaceId: 'ws-1',
      fingerprint: computeFingerprint(MAIN_TEX)
    });
    await call('texpane.editorLocation', { workspaceId: 'ws-1', file: 'main.tex', line: 4 });
    await call('texpane.reveal', { workspaceId: 'ws-1', file: 'main.tex', line: 2 });
    expect((await call('texpane.getState', { workspaceId: 'ws-1' })).editorLocation).toEqual({
      file: 'main.tex',
      line: 4
    });

    const reboundRoot = path.join(tmp, 'rebound');
    await fs.mkdir(reboundRoot, { recursive: true });
    const reboundTex = '\\documentclass{article}\n\\begin{document}\nRebound\n\\end{document}\n';
    await writeText(reboundRoot, 'rebound.tex', reboundTex);
    workspaces[0] = { id: 'ws-1', path: reboundRoot, name: 'rebound', hostId: 'local' };
    const rebound = await call('texpane.getState', { workspaceId: 'ws-1' });
    expect(rebound.projectRoot).toBe(await fs.realpath(reboundRoot));
    expect(rebound.mainFile).toBe('rebound.tex');
    expect(rebound).not.toHaveProperty('editorLocation');
    expect(await call('texpane.consumeGoto', { workspaceId: 'ws-1' })).toBeNull();
    await expect(call('texpane.wordCount', { workspaceId: 'ws-1', scope: 'selection' })).rejects.toMatchObject({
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
        .every(entry => entry.payload.state.projectRoot === rebound.projectRoot)
    ).toBe(true);
  });

  it('uses stable error codes and English messages for user-facing conditions', async () => {
    activeWorkspaceId = null;
    await expect(call('texpane.getState')).rejects.toMatchObject({
      code: 'no_workspace',
      message: expect.stringContaining('No Orca workspace')
    });
    activeWorkspaceId = 'ws-1';
    await expect(
      call('texpane.editorLocation', { workspaceId: 'ws-1', file: 'main.tex', line: 0 })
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
    workspaces[0].hostId = 'remote-box';
    await expect(call('texpane.getState')).rejects.toMatchObject({
      code: 'unsupported_host',
      message: expect.stringContaining('remote-box')
    });
    workspaces[0].hostId = 'local';
    await expect(call('texpane.wordCount', { workspaceId: 'ws-1', scope: 'selection' })).rejects.toMatchObject({
      code: 'unbound_document'
    });
  });
});
