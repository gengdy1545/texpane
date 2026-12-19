import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectSession, WorkspaceSession, type ProjectSessionOptions, type ProjectState } from '../src/index.js';
import { makeTempDir, removeDir, sleep, waitFor, writeText } from '../../../tests/helpers/fs.js';

const MAIN = '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n';

let tmp: string;
let workspace: string;
let stateDir: string;
let binDir: string;
let logFile: string;
let oldPath: string | undefined;

async function makeFakeLatexmk(): Promise<void> {
  binDir = path.join(tmp, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  const script = `#!/bin/sh
log="$TEXPANE_TEST_LOG"
echo "CALL $*" >> "$log"
outdir=""
last=""
for a in "$@"; do
  case "$a" in -outdir=*) outdir="\${a#-outdir=}";; esac
  last="$a"
done
base=$(basename "$last" .tex)
echo "SLEEP_PID $$" >> "$log"
if [ -n "$TEXPANE_TEST_SLEEP" ]; then
  echo "SLEEP_START" >> "$log"
  sleep "$TEXPANE_TEST_SLEEP"
fi
mkdir -p "$outdir"
cp "$TEXPANE_TEST_PDF" "$outdir/$base.pdf"
echo fake | gzip > "$outdir/$base.synctex.gz"
printf 'fake log\\n' > "$outdir/$base.log"
echo "OK $*" >> "$log"
exit 0
`;
  const target = path.join(binDir, 'latexmk');
  await fs.writeFile(target, script, { mode: 0o755 });
}

async function openWorkspace(extra: Partial<ProjectSessionOptions> = {}): Promise<WorkspaceSession> {
  return WorkspaceSession.open({
    root: workspace,
    stateDir,
    externalDebounceMs: 60,
    watch: false,
    ...extra
  });
}

function calls(): Promise<string[]> {
  return fs
    .readFile(logFile, 'utf8')
    .then(text =>
      text.split('\n').filter(l => l.startsWith('CALL ') || l.startsWith('OK ') || l === 'SLEEP_START')
    );
}

async function writeMain(relDir: string, name = 'main.tex', content = MAIN): Promise<void> {
  const rel = relDir === '.' ? name : `${relDir}/${name}`;
  await writeText(workspace, rel, content);
}

beforeEach(async () => {
  tmp = await makeTempDir();
  workspace = path.join(tmp, 'workspace');
  stateDir = path.join(tmp, 'state');
  await fs.mkdir(workspace, { recursive: true });
  logFile = path.join(tmp, 'calls.log');
  await fs.writeFile(logFile, '');
  const pdf = path.join(tmp, 'fixture.pdf');
  await fs.writeFile(pdf, '%PDF-1.4 fixture\n');
  process.env.TEXPANE_TEST_LOG = logFile;
  process.env.TEXPANE_TEST_PDF = pdf;
  delete process.env.TEXPANE_TEST_SLEEP;
  await makeFakeLatexmk();
  oldPath = process.env.PATH;
  process.env.PATH = `${binDir}:${oldPath}`;
});

afterEach(async () => {
  process.env.PATH = oldPath;
  delete process.env.TEXPANE_TEST_LOG;
  delete process.env.TEXPANE_TEST_PDF;
  delete process.env.TEXPANE_TEST_SLEEP;
  await removeDir(tmp);
});

describe('WorkspaceSession selection contract', () => {
  it('exports the workspace types and leaves standalone sessions without selection', async () => {
    await writeMain('.');
    const standalone = await ProjectSession.open({ root: workspace, stateDir, watch: false });
    try {
      const state = standalone.getState();
      expect(state.selection).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(state, 'selection')).toBe(false);
    } finally {
      await standalone.close();
    }
    const session = await openWorkspace();
    try {
      const state = session.getState();
      expect(state.selection).toBeDefined();
      expect(state.selection!.directory).toBe('.');
      expect(state.selection!.projects).toEqual(['.']);
      expect(state.selection!.folders).toEqual([]);
      expect(Number.isSafeInteger(state.selection!.generation)).toBe(true);
      expect(state.selection!.generation).toBeGreaterThan(0);
      expect(state.selection!.truncated).toBe(false);
      expect(state.projectRoot).toBe(await fs.realpath(workspace));
      expect(session.rootReal).toBe(await fs.realpath(workspace));
      expect(state.projectName).toBe(path.basename(await fs.realpath(workspace)));
    } finally {
      await session.close();
    }
  });

  it('auto-selects a single nested project and keeps metadata project-relative', async () => {
    await writeMain('papers/nested', 'main.tex');
    await writeText(workspace, 'papers/nested/sections/a.tex', '\\section{Part}\nBody.\n');
    await writeText(workspace, 'papers/nested/README.md', 'not source');
    const session = await openWorkspace();
    try {
      const state = session.getState();
      expect(state.selection).toMatchObject({
        directory: 'papers/nested',
        projects: ['papers/nested'],
        folders: ['.', 'papers'],
        truncated: false
      });
      expect(state.projectRoot).toBe(session.rootReal);
      expect(state.mainFile).toBe('main.tex');
      expect(state.mainFiles.map(m => m.file)).toEqual(['main.tex']);
      expect(state.sourceFiles).toEqual(['main.tex', 'sections/a.tex']);
      expect(state.files.map(node => node.name)).toEqual(['sections', 'main.tex']);
      expect(state.trusted).toBe(false);
      expect(state.watchEnabled).toBe(false);
      expect(session.current).toBeInstanceOf(ProjectSession);
      expect(session.current!.rootReal).toBe(path.join(session.rootReal, 'papers', 'nested'));
      // All operation paths stay relative to the chosen project root.
      const read = await session.current!.readFile('sections/a.tex');
      expect(read.content).toContain('Part');
      await expect(session.current!.readFile('papers/nested/sections/a.tex')).rejects.toMatchObject({
        code: 'not_found'
      });
      // No compilation started by opening or selecting.
      expect(await calls()).toEqual([]);
    } finally {
      await session.close();
    }
  });

  it('waits for an explicit choice among multiple projects with duplicate sibling names', async () => {
    await writeMain('left/thesis');
    await writeMain('right/thesis');
    const session = await openWorkspace();
    try {
      let state = session.getState();
      expect(state.selection).toEqual({
        directory: null,
        projects: ['left/thesis', 'right/thesis'],
        folders: ['.', 'left', 'right'],
        generation: 1,
        truncated: false
      });
      expect(session.current).toBeNull();
      expect(state.mainFile).toBeNull();
      expect(state.sourceFiles).toEqual([]);
      expect(state.pdf).toBeNull();
      expect(state.trusted).toBe(false);
      const labels = [...state.selection!.projects, ...state.selection!.folders];
      expect(new Set(labels).size).toBe(labels.length);

      const chosen = await session.selectProject('right/thesis', state.selection!.generation);
      expect(chosen.selection!.directory).toBe('right/thesis');
      expect(chosen.selection!.generation).toBe(2);
      expect(chosen.mainFile).toBe('main.tex');
      expect(chosen.projectRoot).toBe(session.rootReal);
      expect(session.current!.rootReal).toBe(path.join(session.rootReal, 'right', 'thesis'));

      state = await session.selectProject('left/thesis', chosen.selection!.generation);
      expect(state.selection!.directory).toBe('left/thesis');
      expect(state.selection!.generation).toBe(3);
      expect(state.mainFile).toBe('main.tex');
      expect(session.current!.rootReal).toBe(path.join(session.rootReal, 'left', 'thesis'));
    } finally {
      await session.close();
    }
  });

  it('treats multiple mains in one directory as a single project', async () => {
    await writeMain('paper', 'main.tex');
    await writeMain('paper', 'alt.tex');
    const session = await openWorkspace();
    try {
      const state = session.getState();
      expect(state.selection!.projects).toEqual(['paper']);
      expect(state.selection!.directory).toBe('paper');
      expect(state.mainFiles.map(m => m.file)).toEqual(['main.tex', 'alt.tex']);
      expect(new Set(state.selection!.folders).size).toBe(state.selection!.folders.length);
    } finally {
      await session.close();
    }
  });

  it('offers root and .tex folders when nothing is detected and allows manual selection', async () => {
    await writeText(workspace, 'chapters/one.tex', '\\section{One}\nText.\n');
    await fs.mkdir(path.join(workspace, 'empty'), { recursive: true });
    const session = await openWorkspace();
    try {
      let state = session.getState();
      expect(state.selection).toEqual({
        directory: null,
        projects: [],
        folders: ['.', 'chapters'],
        generation: 1,
        truncated: false
      });
      expect(session.current).toBeNull();
      expect(state.files).toEqual([]);
      expect(state.compile.status).toBe('idle');
      expect(state.pdf).toBeNull();

      state = await session.selectProject('.', state.selection!.generation);
      expect(state.selection!.directory).toBe('.');
      expect(state.selection!.generation).toBe(2);
      expect(state.selection!.folders).toEqual(['.', 'chapters']);
      expect(state.mainFile).toBeNull();
      expect(state.sourceFiles).toEqual(['chapters/one.tex']);
      expect(session.current).toBeInstanceOf(ProjectSession);

      state = await session.selectProject('chapters', state.selection!.generation);
      expect(state.selection!.directory).toBe('chapters');
      expect(state.selection!.generation).toBe(3);
      expect(state.sourceFiles).toEqual(['one.tex']);
      expect(state.mainFile).toBeNull();
      expect(state.selection!.projects).toEqual([]);
      expect(state.selection!.folders).toEqual(['.', 'chapters']);
    } finally {
      await session.close();
    }
  });

  it('accepts nested relative directories and keeps root selection as "."', async () => {
    await writeMain('a/b/c', 'main.tex');
    await writeMain('other', 'main.tex');
    const session = await openWorkspace();
    try {
      let state = session.getState();
      expect(state.selection!.directory).toBeNull();
      expect(state.selection!.projects).toEqual(['a/b/c', 'other']);
      state = await session.selectProject('a/b/c', state.selection!.generation);
      expect(state.selection!.directory).toBe('a/b/c');
      expect(state.selection!.projects).toEqual(['a/b/c', 'other']);
      expect(state.mainFile).toBe('main.tex');
      expect(session.current!.rootReal).toBe(path.join(session.rootReal, 'a', 'b', 'c'));
      expect(state.selection!.folders).toEqual(['.', 'a', 'a/b']);
    } finally {
      await session.close();
    }
  });

  it('isolates trust and configuration per project root and never compiles on selection', async () => {
    await writeMain('a');
    await writeMain('b');
    const session = await openWorkspace();
    try {
      let state = await session.selectProject('a', session.getState().selection!.generation);
      const genA = state.selection!.generation;
      const childA = session.current!;
      // Changing the engine or main file on a trusted project would itself start a build.
      await childA.updateConfig({ engine: 'xelatex', main: 'main.tex' });
      await childA.updateConfig({ trusted: true });
      expect(session.getState().trusted).toBe(true);
      expect(session.getState().config).toMatchObject({ trusted: true, engine: 'xelatex', main: 'main.tex' });

      state = await session.selectProject('b', genA);
      expect(state.trusted).toBe(false);
      expect(state.config).toMatchObject({ trusted: false, main: null, engine: 'pdflatex' });
      expect(session.current).not.toBe(childA);
      expect(session.current!.rootReal).toBe(path.join(session.rootReal, 'b'));

      state = await session.selectProject('a', state.selection!.generation);
      expect(state.trusted).toBe(true);
      expect(state.config).toMatchObject({ trusted: true, engine: 'xelatex', main: 'main.tex' });
      // Selecting and opening never compiled anything.
      expect(await calls()).toEqual([]);
      // Workspace source tree stays free of config/build artifacts.
      const entries = (await fs.readdir(workspace)).sort();
      expect(entries).toEqual(['a', 'b']);
    } finally {
      await session.close();
    }
  });

  it('rejects stale generations and serializes concurrent selection races', async () => {
    await writeMain('a');
    await writeMain('b');
    const session = await openWorkspace();
    try {
      const initial = session.getState();
      await expect(session.selectProject('a', initial.selection!.generation + 1)).rejects.toMatchObject({
        code: 'conflict'
      });
      expect(session.getState().selection!.directory).toBeNull();
      expect(session.current).toBeNull();

      const [first, second] = await Promise.allSettled([
        session.selectProject('a', initial.selection!.generation),
        session.selectProject('b', initial.selection!.generation)
      ]);
      expect(first.status).toBe('fulfilled');
      expect(second).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } });
      const after = session.getState();
      expect(after.selection!.directory).toBe('a');
      expect(after.selection!.generation).toBe(initial.selection!.generation + 1);
      expect(session.current!.rootReal).toBe(path.join(session.rootReal, 'a'));

      // A successful reselect of the same directory keeps the generation and child session.
      const child = session.current;
      const same = await session.selectProject('a', after.selection!.generation);
      expect(same.selection!.generation).toBe(after.selection!.generation);
      expect(session.current).toBe(child);
    } finally {
      await session.close();
    }
  });

  it('refreshes discovery, preserves a validated choice and invalidates a disappeared directory', async () => {
    await writeMain('a');
    await writeMain('b');
    const session = await openWorkspace();
    try {
      let state = await session.selectProject('a', session.getState().selection!.generation);
      const selectedGeneration = state.selection!.generation;
      const selectedChild = session.current!;

      // New sibling appears while a validated choice is preserved through refresh.
      await writeMain('c');
      await session.refreshDerived();
      state = session.getState();
      expect(state.selection).toMatchObject({
        directory: 'a',
        projects: ['a', 'b', 'c'],
        generation: selectedGeneration,
        truncated: false
      });
      expect(session.current).toBe(selectedChild);

      // The selected directory disappears: invalidate, bump generation, expose safe idle state.
      await fs.rm(path.join(workspace, 'a'), { recursive: true, force: true });
      await session.refreshDerived();
      state = session.getState();
      expect(state.selection).toMatchObject({
        directory: null,
        projects: ['b', 'c'],
        generation: selectedGeneration + 1,
        truncated: false
      });
      expect(session.current).toBeNull();
      expect(state.pdf).toBeNull();
      expect(state.trusted).toBe(false);
      expect(state.files).toEqual([]);
      expect(state.compile).toMatchObject({ status: 'idle', running: false, mainFile: null });
      expect(selectedChild.getState().watchEnabled).toBe(false);

      // Old generation is rejected after invalidation.
      await expect(session.selectProject('b', selectedGeneration)).rejects.toMatchObject({ code: 'conflict' });

      // Once only one detected project remains, refresh auto-selects it.
      await fs.rm(path.join(workspace, 'c'), { recursive: true, force: true });
      await session.refreshDerived();
      state = session.getState();
      expect(state.selection!.directory).toBe('b');
      expect(state.selection!.generation).toBe(selectedGeneration + 2);
      expect(session.current!.rootReal).toBe(path.join(session.rootReal, 'b'));
    } finally {
      await session.close();
    }
  });

  it('keeps an existing selected folder through refresh when its main disappears and drops the stale main', async () => {
    await writeMain('a');
    await writeMain('a', 'alt.tex');
    const session = await openWorkspace();
    try {
      const child = session.current!;
      await child.updateConfig({ main: 'alt.tex' });
      expect(session.getState().config.main).toBe('alt.tex');
      expect(session.getState().mainFile).toBe('alt.tex');
      const before = session.getState().selection!.generation;

      await fs.rm(path.join(workspace, 'a', 'alt.tex'));
      await session.refreshDerived();
      const state = session.getState();
      expect(state.selection!.directory).toBe('a');
      expect(state.selection!.generation).toBe(before);
      expect(state.config.main).toBeNull();
      expect(state.mainFile).toBe('main.tex');
      expect(state.mainSource).toBe('auto');
      expect(state.mainFiles.map(m => m.file)).toEqual(['main.tex']);
      expect(state.sourceFiles).toEqual(['main.tex']);
    } finally {
      await session.close();
    }
    // The cleared pin is persisted for the project root.
    const reopened = await openWorkspace();
    try {
      expect(reopened.getState().config.main).toBeNull();
      expect(reopened.getState().mainFile).toBe('main.tex');
      expect(reopened.getState().mainFiles.map(m => m.file)).toEqual(['main.tex']);
    } finally {
      await reopened.close();
    }
  });

  it('clears a pinned main after removal in a standalone session too', async () => {
    await writeMain('.', 'main.tex');
    await writeMain('.', 'alt.tex');
    let session = await ProjectSession.open({ root: workspace, stateDir, watch: false });
    try {
      await session.updateConfig({ main: 'alt.tex' });
      await fs.rm(path.join(workspace, 'alt.tex'));
      await session.refreshDerived();
      const state = session.getState();
      expect(state.config.main).toBeNull();
      expect(state.mainFile).toBe('main.tex');
      expect(state.mainFiles.map(m => m.file)).toEqual(['main.tex']);
      expect(state.sourceFiles).not.toContain('alt.tex');
    } finally {
      await session.close();
    }
    session = await ProjectSession.open({ root: workspace, stateDir, watch: false });
    try {
      const state = session.getState();
      expect(state.config.main).toBeNull();
      expect(state.mainFile).toBe('main.tex');
    } finally {
      await session.close();
    }
    // Removing the only main leaves no stale main behind.
    await fs.rm(path.join(workspace, 'main.tex'));
    const empty = await ProjectSession.open({ root: workspace, stateDir, watch: false });
    try {
      const state = empty.getState();
      expect(state.mainFile).toBeNull();
      expect(state.mainFiles).toEqual([]);
      expect(state.config.main).toBeNull();
    } finally {
      await empty.close();
    }
  });
});

describe('WorkspaceSession boundary protection', () => {
  it('skips hidden, forbidden, symlinked, binary and oversized entries; root repos still work', async () => {
    const outside = path.join(tmp, 'outside');
    await writeText(outside, 'main.tex', MAIN);

    await writeMain('.');
    await fs.mkdir(path.join(workspace, '.git'), { recursive: true });
    await fs.mkdir(path.join(workspace, '.hidden'), { recursive: true });
    await writeText(workspace, '.hidden/main.tex', MAIN);
    await writeText(workspace, 'private/main.tex', MAIN);
    await writeText(workspace, 'docs/main.tex', MAIN);
    await writeText(workspace, 'node_modules/main.tex', MAIN);
    await writeText(workspace, 'nested/.git', 'gitdir: /tmp/example');
    await writeText(workspace, 'nested/main.tex', MAIN);
    await fs.symlink(outside, path.join(workspace, 'linked'));
    await fs.mkdir(path.join(workspace, 'real'), { recursive: true });
    await fs.symlink(path.join(outside, 'main.tex'), path.join(workspace, 'real', 'evil.tex'));
    await writeText(
      workspace,
      'binary/main.tex',
      Buffer.concat([Buffer.from([0, 1, 2, 3]), Buffer.from(MAIN)]).toString('latin1')
    );
    await writeText(workspace, 'large/main.tex', `${MAIN}${' '.repeat(5 * 1024 * 1024)}`);
    await writeText(workspace, 'real/notes.md', 'not source');

    const session = await openWorkspace();
    try {
      const state = session.getState();
      expect(state.selection!.projects).toEqual(['.']);
      expect(state.selection!.folders).not.toContain('linked');
      expect(state.selection!.folders).not.toContain('nested');
      expect(state.selection!.folders).not.toContain('.hidden');
      expect(state.selection!.folders).not.toContain('private');
      expect(state.selection!.folders).not.toContain('docs');
      expect(state.selection!.folders).not.toContain('node_modules');
      expect(state.selection!.projects).toEqual(['.']);
      expect(state.sourceFiles).not.toContain('real/evil.tex');
      expect(state.sourceFiles).not.toContain('nested/main.tex');
      expect(state.selection!.folders).not.toContain('real');
      expect(state.selection!.folders).toEqual(['binary', 'large']);
    } finally {
      await session.close();
    }
    // Outside content was never indexed or selectable through the symlink.
    const onlyOutside = path.join(tmp, 'only-outside');
    const ws2 = path.join(tmp, 'ws2');
    await fs.mkdir(ws2, { recursive: true });
    await fs.symlink(outside, path.join(ws2, 'linked'));
    const second = await WorkspaceSession.open({ root: ws2, stateDir, watch: false });
    try {
      const state = second.getState();
      expect(state.selection!.projects).toEqual([]);
      expect(state.selection!.folders).toEqual(['.']);
      expect(onlyOutside).toBeTruthy();
    } finally {
      await second.close();
    }
  });

  it('rejects forged paths, forbidden folders, nested repos and symlink escapes', async () => {
    await writeMain('a');
    await writeMain('b');
    await writeText(workspace, 'repo/.git', 'gitdir: /tmp/example');
    await writeText(workspace, 'repo/main.tex', MAIN);
    await writeText(workspace, 'private/secret.tex', 'x');
    const outside = path.join(tmp, 'outside');
    await writeText(outside, 'main.tex', MAIN);
    await fs.symlink(outside, path.join(workspace, 'escape'));
    await fs.symlink(path.join(workspace, 'a'), path.join(workspace, 'inner-link'));

    const session = await openWorkspace();
    try {
      const gen = session.getState().selection!.generation;
      const cases: Array<[unknown, string]> = [
        ['../x', 'invalid_path'],
        ['/etc', 'invalid_path'],
        ['C:/x', 'invalid_path'],
        ['a/../b', 'invalid_path'],
        ['a\\b', 'invalid_path'],
        ['', 'invalid_path'],
        ['./a', 'invalid_path'],
        ['a/', 'invalid_path'],
        ['a//b', 'invalid_path'],
        ['.hidden', 'forbidden_path'],
        ['.git', 'forbidden_path'],
        ['private', 'forbidden_path'],
        ['docs', 'forbidden_path'],
        ['node_modules', 'forbidden_path'],
        ['repo', 'forbidden_path'],
        ['repo/main.tex', 'forbidden_path'],
        ['a/main.tex', 'not_allowed'],
        ['missing', 'not_found'],
        ['escape', 'outside_project'],
        ['inner-link', 'symlink'],
        [null, 'invalid_path'],
        [123, 'invalid_path']
      ];
      for (const [input, code] of cases) {
        await expect(session.selectProject(input as string, gen)).rejects.toMatchObject({ code });
        expect(session.getState().selection!.directory).toBeNull();
        expect(session.getState().selection!.generation).toBe(gen);
        expect(session.current).toBeNull();
      }
    } finally {
      await session.close();
    }
  });

  it('detects symlink replacement since discovery and invalidates a replaced selection', async () => {
    const outside = path.join(tmp, 'outside');
    await writeText(outside, 'main.tex', MAIN);

    // Multi-project workspace: replace a discovered directory before selecting it.
    await writeMain('a');
    await writeMain('b');
    const session = await openWorkspace();
    try {
      const gen = session.getState().selection!.generation;
      await fs.rm(path.join(workspace, 'a'), { recursive: true, force: true });
      await fs.symlink(outside, path.join(workspace, 'a'));
      await expect(session.selectProject('a', gen)).rejects.toMatchObject({ code: 'outside_project' });
      expect(session.getState().selection!.directory).toBeNull();
      expect(session.current).toBeNull();
      await session.refreshDerived();
      const refreshed = session.getState();
      expect(refreshed.selection!.projects).toEqual(['b']);
      expect(refreshed.selection!.directory).toBe('b');
    } finally {
      await session.close();
    }

    // Single selected project replaced after selection: refresh invalidates instead of reading outside.
    const ws2 = path.join(tmp, 'ws2');
    await writeMain('project');
    await fs.rename(path.join(workspace, 'project'), path.join(tmp, 'unused-a'));
    await writeText(ws2, 'project/main.tex', MAIN);
    const second = await WorkspaceSession.open({ root: ws2, stateDir, watch: false });
    try {
      const before = second.getState();
      expect(before.selection!.directory).toBe('project');
      const oldChild = second.current!;
      const gen = before.selection!.generation;
      await fs.rm(path.join(ws2, 'project'), { recursive: true, force: true });
      await fs.symlink(outside, path.join(ws2, 'project'));
      await second.refreshDerived();
      const after = second.getState();
      expect(after.selection!.directory).toBeNull();
      expect(after.selection!.generation).toBe(gen + 1);
      expect(after.selection!.projects).toEqual([]);
      expect(second.current).toBeNull();
      expect(after.mainFile).toBeNull();
      expect(after.sourceFiles).toEqual([]);
      expect(after.pdf).toBeNull();
      expect(oldChild.getState().watchEnabled).toBe(false);
      await expect(second.selectProject('project', after.selection!.generation)).rejects.toMatchObject({
        code: 'outside_project'
      });
    } finally {
      await second.close();
    }
  });

  it('invalidates the current child when reselecting a replaced directory fails validation', async () => {
    const outside = path.join(tmp, 'outside');
    await writeText(outside, 'main.tex', MAIN);
    const ws2 = path.join(tmp, 'ws3');
    await writeText(ws2, 'project/main.tex', MAIN);
    const session = await WorkspaceSession.open({ root: ws2, stateDir, watch: false });
    try {
      const before = session.getState();
      expect(before.selection!.directory).toBe('project');
      const gen = before.selection!.generation;
      const oldChild = session.current!;
      await fs.rm(path.join(ws2, 'project'), { recursive: true, force: true });
      await fs.symlink(outside, path.join(ws2, 'project'));
      await expect(session.selectProject('project', gen)).rejects.toMatchObject({ code: 'outside_project' });
      const after = session.getState();
      expect(after.selection!.directory).toBeNull();
      expect(after.selection!.generation).toBe(gen + 1);
      expect(session.current).toBeNull();
      expect(oldChild.getState().watchEnabled).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('ignores a main file replaced by an outside symlink after discovery', async () => {
    const outside = path.join(tmp, 'outside');
    await writeText(outside, 'main.tex', MAIN);
    await writeMain('paper');
    await writeMain('paper', 'alt.tex');
    const session = await openWorkspace();
    try {
      await session.current!.updateConfig({ main: 'alt.tex' });
      await fs.rm(path.join(workspace, 'paper', 'alt.tex'));
      await fs.symlink(path.join(outside, 'main.tex'), path.join(workspace, 'paper', 'alt.tex'));
      await session.refreshDerived();
      const state = session.getState();
      expect(state.selection!.directory).toBe('paper');
      expect(state.mainFile).toBe('main.tex');
      expect(state.config.main).toBeNull();
      expect(state.mainFiles.map(m => m.file)).toEqual(['main.tex']);
      expect(state.sourceFiles).not.toContain('alt.tex');
      expect(state.files.some(node => node.name === 'alt.tex')).toBe(false);
      await expect(session.current!.readFile('alt.tex')).rejects.toMatchObject({ code: 'outside_project' });
    } finally {
      await session.close();
    }
  });

  it('marks truncated scans and does not auto-select when discovery is incomplete', async () => {
    await writeMain('.');
    let deep = workspace;
    for (let i = 0; i < 20; i++) {
      deep = path.join(deep, `d${i}`);
    }
    await writeText(deep, 'main.tex', MAIN);
    const session = await openWorkspace();
    try {
      const state = session.getState();
      expect(state.selection!.truncated).toBe(true);
      expect(state.selection!.projects).toEqual(['.']);
      expect(state.selection!.directory).toBeNull();
      expect(session.current).toBeNull();
      expect(state.mainFile).toBeNull();
      expect(state.selection!.folders).not.toContain('d0/d1/d2');
      // Explicit selection still works for a validated directory.
      const selected = await session.selectProject('.', state.selection!.generation);
      expect(selected.selection!.directory).toBe('.');
      expect(selected.mainFile).toBe('main.tex');
      expect(selected.selection!.truncated).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('rejects state directories inside the workspace before creating anything', async () => {
    await writeMain('.');
    await expect(
      WorkspaceSession.open({ root: workspace, stateDir: path.join(workspace, 'state'), watch: false })
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(fs.stat(path.join(workspace, 'state'))).rejects.toThrow();
    await expect(
      WorkspaceSession.open({ root: path.join(tmp, 'missing'), stateDir, watch: false })
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('WorkspaceSession nested project main filtering', () => {
  it('limits parent main choices to own mains and rejects nested project mains', async () => {
    const parentMain =
      '\\documentclass{article}\n\\begin{document}\nParent \\input{chapters/sec}\n\\end{document}\n';
    await writeMain('.', 'main.tex', parentMain);
    await writeMain(
      '.',
      'alt.tex',
      '\\documentclass{article}\n\\begin{document}\nAlt \\input{chapters/sec}\n\\end{document}\n'
    );
    await writeText(workspace, 'chapters/sec.tex', '\\section{Legit section}\nText.\n');
    await writeMain('appendix', 'main.tex', MAIN);
    await writeText(
      workspace,
      'appendix/part.tex',
      '\\documentclass{article}\n\\begin{document}\nAppendix part\n\\end{document}\n'
    );
    const session = await openWorkspace();
    try {
      let state = session.getState();
      expect(state.selection!.projects).toEqual(['.', 'appendix']);
      expect(state.selection!.directory).toBeNull();

      state = await session.selectProject('.', state.selection!.generation);
      expect(state.selection!.directory).toBe('.');
      expect(state.mainFiles.map(m => m.file)).toEqual(['main.tex', 'alt.tex']);
      expect(state.mainFile).toBe('main.tex');
      expect(state.outline.map(o => [o.title, o.file])).toContainEqual(['Legit section', 'chapters/sec.tex']);
      await expect(session.current!.updateConfig({ main: 'appendix/main.tex' })).rejects.toMatchObject({
        code: 'not_allowed'
      });
      await expect(session.current!.updateConfig({ main: 'appendix/part.tex' })).rejects.toMatchObject({
        code: 'not_allowed'
      });
      expect(session.current!.getState().config.main).toBeNull();
      expect(session.current!.getState().mainFile).toBe('main.tex');
      expect((await session.current!.readFile('chapters/sec.tex')).content).toContain('Legit section');
      await session.current!.updateConfig({ main: 'alt.tex' });
      expect(session.current!.getState().mainFile).toBe('alt.tex');
      expect(session.current!.getState().mainSource).toBe('pinned');

      state = await session.selectProject('appendix', state.selection!.generation);
      expect(state.selection!.directory).toBe('appendix');
      expect(state.mainFiles.map(m => m.file)).toEqual(['main.tex', 'part.tex']);
      expect(state.mainFile).toBe('main.tex');
      await expect(session.current!.updateConfig({ main: 'main.tex' })).resolves.toMatchObject({
        main: 'main.tex'
      });
    } finally {
      await session.close();
    }
  });

  it('clears a persisted pinned main that belongs to a nested project', async () => {
    await writeMain('.', 'main.tex');
    await writeMain('appendix', 'main.tex', MAIN);
    const legacy = await ProjectSession.open({ root: workspace, stateDir, watch: false });
    try {
      await legacy.updateConfig({ main: 'appendix/main.tex', engine: 'xelatex' });
      expect(legacy.getState().mainFile).toBe('appendix/main.tex');
    } finally {
      await legacy.close();
    }
    const session = await openWorkspace();
    try {
      const state = await session.selectProject('.', session.getState().selection!.generation);
      expect(state.config).toMatchObject({ main: null, engine: 'xelatex' });
      expect(state.mainFile).toBe('main.tex');
      expect(state.mainSource).toBe('auto');
      expect(state.mainFiles.map(m => m.file)).toEqual(['main.tex']);
    } finally {
      await session.close();
    }
    const standalone = await ProjectSession.open({ root: workspace, stateDir, watch: false });
    try {
      expect(standalone.getState().config.main).toBeNull();
      expect(standalone.getState().config.engine).toBe('xelatex');
    } finally {
      await standalone.close();
    }
  });

  it('supports manually selecting a folder whose only sources belong to a nested project', async () => {
    await writeMain('appendix', 'main.tex', MAIN);
    await writeText(workspace, 'appendix/sections/part.tex', '\\section{Nested section}\n');
    const session = await openWorkspace();
    try {
      let state = session.getState();
      expect(state.selection!.projects).toEqual(['appendix']);
      expect(state.selection!.folders).toEqual(['.']);
      expect(state.selection!.directory).toBe('appendix');

      state = await session.selectProject('.', state.selection!.generation);
      expect(state.selection!.directory).toBe('.');
      expect(state.mainFiles).toEqual([]);
      expect(state.mainFile).toBeNull();
      expect(state.sourceFiles).toEqual(['appendix/main.tex', 'appendix/sections/part.tex']);
      expect((await session.current!.readFile('appendix/sections/part.tex')).content).toContain('Nested section');
      await expect(
        session.current!.saveFile('appendix/sections/part.tex', '\\section{Edited}\n')
      ).resolves.toMatchObject({ path: 'appendix/sections/part.tex' });
      expect((await session.current!.readFile('appendix/sections/part.tex')).content).toContain('Edited');
    } finally {
      await session.close();
    }
  });

  it('keeps ordinary standalone project semantics for nested mains', async () => {
    await writeMain('.', 'main.tex');
    await writeMain('appendix', 'main.tex', MAIN);
    const standalone = await ProjectSession.open({ root: workspace, stateDir, watch: false });
    try {
      expect(standalone.getState().mainFiles.map(m => m.file)).toContain('appendix/main.tex');
      await standalone.updateConfig({ main: 'appendix/main.tex' });
      expect(standalone.getState().mainFile).toBe('appendix/main.tex');
      expect(standalone.getState().mainSource).toBe('pinned');
    } finally {
      await standalone.close();
    }
  });
});

describe('WorkspaceSession discovery filtering and selection boundaries', () => {
  it('ignores commented-out document classes and keeps valid projects and visual folders', async () => {
    await writeMain('paper', 'main.tex', MAIN);
    await writeText(workspace, 'paper/sections/fake.tex', '% \\documentclass{article}\n\\section{Not a main}\n');
    await writeText(workspace, 'extra/unused.tex', '% \\documentclass{book}\n\\section{Unused}\n');
    const session = await openWorkspace();
    try {
      let state = session.getState();
      expect(state.selection!.projects).toEqual(['paper']);
      expect(state.selection!.directory).toBe('paper');
      expect(state.mainFiles.map(m => m.file)).toEqual(['main.tex']);
      expect(state.selection!.folders).toEqual(['.', 'extra']);

      state = await session.selectProject('extra', state.selection!.generation);
      expect(state.selection!.directory).toBe('extra');
      expect(state.mainFiles).toEqual([]);
      expect(state.sourceFiles).toEqual(['unused.tex']);
      expect(state.mainFile).toBeNull();
      expect((await session.current!.readFile('unused.tex')).content).toContain('Unused');
    } finally {
      await session.close();
    }
  });

  it('filters noncanonical directory names without poisoning valid choices', async () => {
    await writeMain('paper', 'main.tex', MAIN);
    const badNewline = 'bad\nfolder';
    const badControl = 'bad\u0001folder';
    await writeText(workspace, `${badNewline}/main.tex`, MAIN);
    await writeText(workspace, `${badControl}/main.tex`, MAIN);
    await writeText(workspace, 'chapters/one.tex', '\\section{One}\n');
    const session = await openWorkspace();
    try {
      let state = session.getState();
      expect(state.selection!.projects).toEqual(['paper']);
      expect(state.selection!.folders).toEqual(['.', 'chapters']);
      for (const label of [...state.selection!.projects, ...state.selection!.folders]) {
        for (let index = 0; index < label.length; index++) {
          const code = label.charCodeAt(index);
          expect(code < 0x20 || code === 0x7f).toBe(false);
        }
      }
      expect(JSON.stringify(state.selection)).not.toContain('bad\\nfolder');
      const gen = state.selection!.generation;
      await expect(session.selectProject(badNewline, gen)).rejects.toMatchObject({ code: 'invalid_path' });
      await expect(session.selectProject(badControl, gen)).rejects.toMatchObject({ code: 'invalid_path' });
      expect(session.getState().selection!.directory).toBe('paper');
      state = await session.selectProject('paper', gen);
      expect(state.selection!.directory).toBe('paper');
    } finally {
      await session.close();
    }
  });

  it('rejects existing folders that were not offered', async () => {
    await writeMain('paper');
    await writeText(workspace, 'unrelated/foo.csv', 'unrelated');
    await fs.mkdir(path.join(workspace, 'empty'), { recursive: true });
    const session = await openWorkspace();
    try {
      const state = session.getState();
      expect(state.selection!.directory).toBe('paper');
      expect(state.selection!.folders).toEqual(['.']);
      const gen = state.selection!.generation;
      for (const label of ['unrelated', 'empty']) {
        await expect(session.selectProject(label, gen)).rejects.toMatchObject({ code: 'not_allowed' });
      }
      expect(session.getState().selection!.directory).toBe('paper');
    } finally {
      await session.close();
    }
  });

  it('bounds folder choices, rejects omitted existing folders, and keeps the current choice', async () => {
    await writeMain('.');
    for (let index = 0; index <= 200; index++) {
      await writeText(workspace, `f${String(index).padStart(3, '0')}/part.tex`, '\\section{Part}\n');
    }
    const session = await openWorkspace();
    try {
      let state = session.getState();
      expect(state.selection!.truncated).toBe(true);
      expect(state.selection!.directory).toBeNull();
      expect(state.selection!.projects).toEqual(['.']);
      expect(state.selection!.folders).toHaveLength(200);
      expect(state.selection!.folders).toContain('f000');
      expect(state.selection!.folders).not.toContain('f200');
      const gen = state.selection!.generation;
      await expect(session.selectProject('f200', gen)).rejects.toMatchObject({ code: 'not_allowed' });

      state = await session.selectProject('f199', gen);
      expect(state.selection!.directory).toBe('f199');
      expect(state.selection!.generation).toBe(gen + 1);
      expect(state.selection!.folders).toContain('f199');

      await writeText(workspace, 'a000/part.tex', '\\section{Earlier}\n');
      await session.refreshDerived();
      const refreshed = session.getState();
      expect(refreshed.selection).toMatchObject({
        directory: 'f199',
        generation: gen + 1,
        truncated: true
      });
      expect(refreshed.selection!.folders).toContain('f199');
      expect(refreshed.selection!.folders).not.toContain('f198');
      expect(session.current).not.toBeNull();
    } finally {
      await session.close();
    }
  });
});

describe('WorkspaceSession root identity pinning', () => {
  it('rejects an active project directory replaced by another project symlink and keeps config per root', async () => {
    const mainA = '\\documentclass{article}\n\\begin{document}\nAAA\n\\end{document}\n';
    const mainB = '\\documentclass{article}\n\\begin{document}\nBBB\n\\end{document}\n';
    await writeMain('a', 'main.tex', mainA);
    await writeMain('b', 'main.tex', mainB);
    const session = await openWorkspace();
    try {
      let state = await session.selectProject('a', session.getState().selection!.generation);
      const gen = state.selection!.generation;
      const child = session.current!;
      await child.updateConfig({ engine: 'xelatex', compileMode: 'manual' });

      const backup = path.join(tmp, 'a-backup');
      await fs.rename(path.join(workspace, 'a'), backup);
      await fs.symlink(path.join(workspace, 'b'), path.join(workspace, 'a'));

      await expect(child.readFile('main.tex')).rejects.toMatchObject({ code: 'symlink' });
      await expect(child.saveFile('main.tex', 'hacked')).rejects.toMatchObject({ code: 'symlink' });
      await expect(child.updateConfig({ trusted: true })).rejects.toMatchObject({ code: 'symlink' });
      let compileError: unknown;
      try {
        child.enqueueCompile('manual');
      } catch (err) {
        compileError = err;
      }
      expect(compileError).toMatchObject({ code: 'symlink' });
      expect(child.getState()).toMatchObject({
        trusted: false,
        config: { engine: 'xelatex', trusted: false }
      });
      expect(await fs.readFile(path.join(workspace, 'b', 'main.tex'), 'utf8')).toBe(mainB);
      expect(await calls()).toEqual([]);

      await session.refreshDerived();
      state = session.getState();
      expect(state.selection).toMatchObject({
        directory: 'b',
        projects: ['b'],
        generation: gen + 1
      });
      expect(state.projectRoot).toBe(session.rootReal);
      expect(state.trusted).toBe(false);
      expect(state.config).toMatchObject({ engine: 'pdflatex', trusted: false });
      expect((await session.current!.readFile('main.tex')).content).toBe(mainB);

      // Restoring the legitimate root preserves its saved configuration.
      await fs.unlink(path.join(workspace, 'a'));
      await fs.rename(backup, path.join(workspace, 'a'));
      await session.refreshDerived();
      expect(session.getState().selection).toMatchObject({ directory: 'b', projects: ['a', 'b'] });
      state = await session.selectProject('a', session.getState().selection!.generation);
      expect(state.config).toMatchObject({ engine: 'xelatex', trusted: false, main: null });
      expect((await session.current!.readFile('main.tex')).content).toBe(mainA);
      expect(await calls()).toEqual([]);
    } finally {
      await session.close();
    }
  });

  it('rejects an active project directory replaced outside the workspace and denies trust and compilation', async () => {
    const ws = path.join(tmp, 'ws-out');
    await writeText(ws, 'paper/main.tex', MAIN);
    const outside = path.join(tmp, 'outside-out');
    await writeText(outside, 'main.tex', '\\documentclass{article}\n\\begin{document}\nSECRET\n\\end{document}\n');
    const session = await WorkspaceSession.open({
      root: ws,
      stateDir,
      watch: false,
      externalDebounceMs: 60
    });
    try {
      const child = session.current!;
      expect(session.getState().selection!.directory).toBe('paper');
      await child.updateConfig({ trusted: true, compileMode: 'manual' });

      const backup = path.join(tmp, 'paper-backup');
      await fs.rename(path.join(ws, 'paper'), backup);
      await fs.symlink(outside, path.join(ws, 'paper'));

      await expect(child.readFile('main.tex')).rejects.toMatchObject({ code: 'outside_project' });
      await expect(child.updateConfig({ trusted: false })).rejects.toMatchObject({
        code: 'outside_project'
      });
      expect(child.getState().trusted).toBe(true);
      let compileError: unknown;
      try {
        child.enqueueCompile('manual');
      } catch (err) {
        compileError = err;
      }
      expect(compileError).toMatchObject({ code: 'outside_project' });
      const enqueueSpy = vi.spyOn(child, 'enqueueCompile');
      (child as unknown as { scheduleExternalCompile(): void }).scheduleExternalCompile();
      await sleep(150);
      expect(enqueueSpy).not.toHaveBeenCalled();
      enqueueSpy.mockRestore();
      await expect(child.refreshDerived()).rejects.toMatchObject({ code: 'outside_project' });
      expect(await calls()).toEqual([]);

      const before = session.getState().selection!.generation;
      await session.refreshDerived();
      const state = session.getState();
      expect(state.selection!.directory).toBeNull();
      expect(state.selection!.generation).toBe(before + 1);
      expect(state.selection!.projects).toEqual([]);
      expect(state.trusted).toBe(false);
      expect(state.mainFile).toBeNull();
      expect(state.files).toEqual([]);
      expect(session.current).toBeNull();
    } finally {
      await session.close();
    }
  });

  it('revalidates the active root per operation without rescanning the project tree', async () => {
    await writeMain('paper');
    const session = await openWorkspace();
    try {
      const child = session.current!;
      const readdirSpy = vi.spyOn(fs, 'readdir');
      const lstatSpy = vi.spyOn(fs, 'lstat');
      const realpathSpy = vi.spyOn(fs, 'realpath');
      try {
        await child.readFile('main.tex');
        await child.updateConfig({ engine: 'xelatex' });
        child.getState();
        expect(readdirSpy).not.toHaveBeenCalled();
        expect(lstatSpy.mock.calls.some(([target]) => target === child.rootReal)).toBe(true);
        expect(realpathSpy.mock.calls.some(([target]) => target === child.rootReal)).toBe(true);
      } finally {
        vi.restoreAllMocks();
      }
    } finally {
      await session.close();
    }
  });
});

describe('WorkspaceSession state isolation', () => {
  it('clones deep file trees safely and isolates state snapshots', async () => {
    const dirs = Array.from({ length: 12 }, (_, index) => `d${index}`);
    const deepRel = dirs.join('/');
    await writeMain('.', 'main.tex', '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nHello\n');
    await writeText(workspace, `${deepRel}/section.tex`, '\\section{Deep}\n');
    const session = await openWorkspace();
    try {
      let state = session.getState();
      expect(state.selection!.directory).toBe('.');
      expect(state.sourceFiles).toContain(`${deepRel}/section.tex`);
      const first = session.current!.getState();
      const second = session.current!.getState();
      expect(first.files).not.toBe(second.files);
      let cursor = first.files[0]!;
      for (const name of dirs.slice(0, -1)) {
        expect(cursor.name).toBe(name);
        cursor = cursor.children![0]!;
      }
      expect(cursor.name).toBe(dirs.at(-1));
      const leaf = cursor.children![0]!;
      expect(leaf).toMatchObject({ type: 'file', name: 'section.tex', path: `${deepRel}/section.tex` });
      leaf.name = 'tampered.tex';
      cursor.children!.push({ name: 'extra.tex', path: 'extra.tex', type: 'file' });
      const firstFromWorkspace = state;
      firstFromWorkspace.files[0]!.name = 'tampered-workspace';
      (firstFromWorkspace.sourceFiles as string[]).push('tampered.tex');
      firstFromWorkspace.outline.length = 0;

      state = session.getState();
      let fresh = state.files[0]!;
      for (const name of dirs) {
        expect(fresh.name).toBe(name);
        fresh = fresh.children![0]!;
      }
      expect(fresh).toMatchObject({ type: 'file', name: 'section.tex', path: `${deepRel}/section.tex` });
      expect(state.files.map(node => node.name)).toEqual(['d0', 'main.tex']);
      expect(state.sourceFiles).toEqual([`${deepRel}/section.tex`, 'main.tex']);
      expect(state.sourceFiles).not.toContain('tampered.tex');
      expect(state.outline.map(item => item.title)).toContain('Intro');
      expect(second.files[0]!.name).toBe('d0');
    } finally {
      await session.close();
    }
  });
});

describe('WorkspaceSession switching lifecycle', () => {
  it('forwards outward state events anchored to the workspace and clones selection', async () => {
    await writeMain('a');
    await writeMain('b');
    const session = await openWorkspace();
    try {
      const events: ProjectState[] = [];
      const off = session.on('state', state => events.push(state));
      await session.selectProject('a', session.getState().selection!.generation);
      expect(events.length).toBeGreaterThan(0);
      expect(events.at(-1)!.selection!.directory).toBe('a');
      expect(events.at(-1)!.projectRoot).toBe(session.rootReal);

      const childState = session.current!.getState();
      const before = events.length;
      await session.current!.updateConfig({ engine: 'xelatex' });
      expect(events.length).toBe(before + 1);
      const event = events.at(-1)!;
      expect(event).not.toBe(childState);
      expect(event.projectRoot).toBe(session.rootReal);
      expect(event.projectRoot).not.toBe(session.current!.rootReal);
      expect(event.selection!.directory).toBe('a');
      expect(event.config.engine).toBe('xelatex');

      event.selection!.projects.push('tampered');
      event.selection!.folders.push('tampered');
      expect(session.getState().selection!.projects).toEqual(['a', 'b']);

      off();
      await session.current!.updateConfig({ engine: 'lualatex' });
      expect(events.length).toBe(before + 1);
      expect(session.getState().config.engine).toBe('lualatex');
      expect(session.getState().selection!.projects).toEqual(['a', 'b']);
    } finally {
      await session.close();
    }
  });

  it('switches projects safely, closes obsolete sessions and ignores late old events', async () => {
    await writeMain('a');
    await writeMain('b');
    const session = await openWorkspace({ watch: true });
    try {
      let state = await session.selectProject('a', session.getState().selection!.generation);
      const childA = session.current!;
      await waitFor(() => childA.getState().watchEnabled, 4000);
      await childA.updateConfig({ trusted: true, compileMode: 'manual' });

      const events: ProjectState[] = [];
      const logs: string[] = [];
      const files: string[] = [];
      const offState = session.on('state', s => events.push(s));
      const offLog = session.on('compile-log', chunk => logs.push(chunk));
      const offFile = session.on('file-changed', event => files.push(event.path));

      process.env.TEXPANE_TEST_SLEEP = '0.4';
      childA.enqueueCompile('manual');
      await waitFor(async () => (await calls()).includes('SLEEP_START'), 4000);
      const beforeSwitch = events.length;

      state = await session.selectProject('b', state.selection!.generation);
      expect(state.selection!.directory).toBe('b');
      expect(state.mainFile).toBe('main.tex');
      expect(state.trusted).toBe(false);
      expect(state.pdf).toBeNull();
      expect(session.current).not.toBe(childA);
      const childB = session.current!;
      expect(childB.rootReal).toBe(path.join(session.rootReal, 'b'));
      // Old watcher and build were stopped before the switch resolved.
      expect(childA.getState().watchEnabled).toBe(false);
      expect(childA.getState().compile.running).toBe(false);
      expect(childA.isIdle()).toBe(true);

      // Late events emitted by the detached old child cannot overwrite the new choice.
      const eventsAfterSwitch = events.length;
      const logsAfterSwitch = logs.length;
      const filesAfterSwitch = files.length;
      (childA as unknown as { emitState(): void }).emitState();
      (childA as unknown as { emitter: { emit(name: string, value: unknown): void } }).emitter.emit(
        'compile-log',
        'old log'
      );
      (childA as unknown as { emitter: { emit(name: string, value: unknown): void } }).emitter.emit(
        'file-changed',
        { path: 'main.tex', hash: null, mtimeMs: null, origin: 'delete', at: Date.now() }
      );
      await childA.whenIdle();
      await sleep(80);
      expect(events.length).toBe(eventsAfterSwitch);
      expect(logs.length).toBe(logsAfterSwitch);
      expect(files.length).toBe(filesAfterSwitch);
      expect(session.getState().selection!.directory).toBe('b');
      expect(events.slice(beforeSwitch).every(e => e.selection!.directory === 'b')).toBe(true);

      // Switching back restores the genuine per-root config and stops B's watcher too.
      state = await session.selectProject('a', state.selection!.generation);
      expect(state.trusted).toBe(true);
      expect(state.config.compileMode).toBe('manual');
      expect(childB.getState().watchEnabled).toBe(false);
      expect((await fs.readdir(workspace)).sort()).toEqual(['a', 'b']);

      offState();
      offLog();
      offFile();
    } finally {
      delete process.env.TEXPANE_TEST_SLEEP;
      await session.close();
    }
  });

  it('keeps old builds isolated per project and restores genuine last success per root', async () => {
    await writeMain('a');
    await writeMain('b');
    const session = await openWorkspace();
    try {
      let state = await session.selectProject('a', session.getState().selection!.generation);
      await session.current!.updateConfig({ trusted: true, compileMode: 'manual' });
      session.current!.enqueueCompile('manual');
      await session.current!.whenIdle();
      const compiled = session.getState();
      expect(compiled.pdf).not.toBeNull();
      const revA = compiled.pdf!.rev;
      const callsAfterA = (await calls()).filter(l => l.startsWith('CALL ')).length;

      state = await session.selectProject('b', compiled.selection!.generation);
      expect(state.pdf).toBeNull();
      expect(state.compile.runCount).toBe(0);
      expect(state.mainFile).toBe('main.tex');
      expect((await calls()).filter(l => l.startsWith('CALL ')).length).toBe(callsAfterA);

      state = await session.selectProject('a', state.selection!.generation);
      expect(state.pdf?.rev).toBe(revA);
      expect(state.config.trusted).toBe(true);
    } finally {
      await session.close();
    }
  });
});
