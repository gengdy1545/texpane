import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectSession, type ProjectSessionOptions } from '../src/project-session.js';
import { RevisionStore } from '../src/revision-store.js';
import { makeTempDir, removeDir, sleep, waitFor, writeText } from '../../../tests/helpers/fs.js';

let tmp: string;
let root: string;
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
maindir=$(dirname "$last")
mkdir -p "$outdir"
if [ -f "$maindir/sections/broken.tex" ] || grep -q "BROKEN" "$last" 2>/dev/null; then
  printf './main.tex:4: Undefined control sequence.\\nl.4 \\\\bad\\n' > "$outdir/$base.log"
  echo "FAIL $*" >> "$log"
  exit 1
fi
if [ -n "$TEXPANE_TEST_SLEEP" ]; then
  echo "SLEEP_START" >> "$log"
  sleep "$TEXPANE_TEST_SLEEP"
fi
cp "$TEXPANE_TEST_PDF" "$outdir/$base.pdf"
echo fake | gzip > "$outdir/$base.synctex.gz"
printf 'fake log\\n' > "$outdir/$base.log"
echo "OK $*" >> "$log"
exit 0
`;
  const target = path.join(binDir, 'latexmk');
  await fs.writeFile(target, script, { mode: 0o755 });
}

async function setUpProject(files: Record<string, string> = {}): Promise<void> {
  root = path.join(tmp, 'project');
  stateDir = path.join(tmp, 'state');
  await fs.mkdir(root, { recursive: true });
  const defaults: Record<string, string> = {
    'main.tex': [
      '\\documentclass{article}',
      '\\begin{document}',
      '\\section{Intro}',
      '\\input{sections/a}',
      '\\subsection{Sub}',
      'Hello',
      '\\end{document}'
    ].join('\n'),
    'sections/a.tex': '\\section{Part A}\nSome text.\n',
    'alt.tex': '\\documentclass{article}\n\\begin{document}\nAlternate\n\\end{document}\n',
    'README.md': 'not source'
  };
  for (const [rel, content] of Object.entries({ ...defaults, ...files })) {
    await writeText(root, rel, content);
  }
}

async function openSession(extra: Partial<ProjectSessionOptions> = {}): Promise<ProjectSession> {
  return ProjectSession.open({
    root,
    stateDir,
    externalDebounceMs: 120,
    watch: false,
    ...extra
  });
}

function calls(): Promise<string[]> {
  return fs
    .readFile(logFile, 'utf8')
    .then(s =>
      s
        .split('\n')
        .filter(l => l.startsWith('CALL ') || l.startsWith('OK ') || l.startsWith('FAIL ') || l === 'SLEEP_START')
    );
}

beforeEach(async () => {
  tmp = await makeTempDir();
  logFile = path.join(tmp, 'calls.log');
  await fs.writeFile(logFile, '');
  const pdf = path.join(tmp, 'fixture.pdf');
  await fs.writeFile(pdf, '%PDF-1.4 fixture\n');
  process.env.TEXPANE_TEST_LOG = logFile;
  process.env.TEXPANE_TEST_PDF = pdf;
  delete process.env.TEXPANE_TEST_SLEEP;
  await makeFakeLatexmk();
  await setUpProject();
  oldPath = process.env.PATH;
  process.env.PATH = `${binDir}:${oldPath}\n`.replace(/\n/g, '');
});

afterEach(async () => {
  process.env.PATH = oldPath;
  delete process.env.TEXPANE_TEST_LOG;
  delete process.env.TEXPANE_TEST_PDF;
  delete process.env.TEXPANE_TEST_SLEEP;
  await removeDir(tmp);
});

describe('ProjectSession', () => {
  it('detects main file, outline and files; rejects state dir inside project', async () => {
    const session = await openSession();
    try {
      const state = session.getState();
      expect(state.mainFile).toBe('main.tex');
      expect(state.mainSource).toBe('auto');
      expect(state.mainFiles.map(m => m.file)).toContain('main.tex');
      expect(state.mainFiles.map(m => m.file)).toContain('alt.tex');
      expect(state.sourceFiles).not.toContain('README.md');
      expect(state.outline.map(o => [o.title, o.file, o.line])).toEqual([
        ['Intro', 'main.tex', 3],
        ['Part A', 'sections/a.tex', 1],
        ['Sub', 'main.tex', 5]
      ]);
      expect(state.trusted).toBe(false);
      const effective = await session.getEffectiveConfig();
      expect(effective.buildDirOutsideProject).toBe(true);
      expect(effective.shellEscape).toBe(false);
      expect(effective.latexmkrc).toBe(false);
      expect(effective.synctex).toBe(true);
      expect(effective.command).toContain('-no-shell-escape');
      expect(effective.command).toContain('-norc');
      expect(effective.command).toContain('-synctex=1');
      expect(effective.latexmkPath).toBe(path.join(binDir, 'latexmk'));
    } finally {
      await session.close();
    }
    await expect(
      ProjectSession.open({ root, stateDir: path.join(root, 'state'), watch: false })
    ).rejects.toMatchObject({ code: 'not_allowed' });
  });

  it('persists per-project config outside the project and pins main/engine', async () => {
    let session = await openSession();
    await session.updateConfig({ engine: 'xelatex', compileMode: 'manual', main: 'alt.tex', trusted: true });
    await session.close();
    // No config artifacts were written into the source tree.
    const entries = await fs.readdir(root);
    expect(entries.sort()).toEqual(['README.md', 'alt.tex', 'main.tex', 'sections']);

    session = await openSession();
    try {
      const state = session.getState();
      expect(state.config).toEqual({ main: 'alt.tex', engine: 'xelatex', compileMode: 'manual', trusted: true });
      expect(state.mainFile).toBe('alt.tex');
      expect(state.mainSource).toBe('pinned');
      // A second project uses separate settings.
      const otherRoot = path.join(tmp, 'other');
      await writeText(otherRoot, 'main.tex', '\\documentclass{article}\\begin{document}x\\end{document}');
      const other = await ProjectSession.open({ root: otherRoot, stateDir, watch: false });
      expect((await other.getState()).config.trusted).toBe(false);
      expect((await other.getState()).config.main).toBeNull();
      await other.close();
      await expect(session.updateConfig({ main: '../evil.tex' })).rejects.toMatchObject({ code: 'invalid_path' });
      await expect(session.updateConfig({ main: 'README.md' })).rejects.toMatchObject({ code: 'not_allowed' });
      await expect(session.updateConfig({ engine: 'latex' as never })).rejects.toBeTruthy();
    } finally {
      await session.close();
    }
  });

  it('refuses compilation until trusted, then compiles outside the project and saves revisions', async () => {
    const session = await openSession();
    try {
      expect(() => session.enqueueCompile('manual')).toThrow(/trusted/i);
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      const start = session.enqueueCompile('manual');
      expect(start.started).toBe(true);
      await session.whenIdle();
      const state = await session.getState();
      expect(state.compile.status).toBe('success');
      expect(state.compile.mainFile).toBe('main.tex');
      expect(state.compile.lastSuccess?.engine).toBe('pdflatex');
      expect(state.pdf?.hasSynctex).toBe(true);
      expect(state.pdf?.stale).toBe(false);
      const rev = state.pdf!.rev;
      const pdfFile = await session.getRevisionFile(rev, 'pdf');
      const syncFile = await session.getRevisionFile(rev, 'synctex');
      expect(pdfFile?.startsWith(session.stateDir)).toBe(true);
      expect(syncFile).toBeTruthy();
      expect((await fs.readFile(pdfFile!)).length).toBeGreaterThan(0);
      // Project tree stays untouched by compilation.
      const entries = (await fs.readdir(root)).sort();
      expect(entries).toEqual(['README.md', 'alt.tex', 'main.tex', 'sections']);
      const logged = await calls();
      expect(logged.some(l => l.startsWith('OK ') && l.includes('-pdf') && l.includes('-synctex=1'))).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('saves with hash check and rejects stale overwrites without losing disk content', async () => {
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      const file = await session.readFile('sections/a.tex');
      const saved = await session.saveFile('sections/a.tex', '\\section{Part A}\nEdited.\n', file.hash);
      expect(saved.content).toContain('Edited.');
      // External edit on disk.
      await writeText(root, 'sections/a.tex', '\\section{Part A}\nAgent edit.\n');
      await expect(session.saveFile('sections/a.tex', 'editor text', saved.hash)).rejects.toMatchObject({
        code: 'conflict'
      });
      expect(await fs.readFile(path.join(root, 'sections/a.tex'), 'utf8')).toContain('Agent edit.');
      const fresh = await session.readFile('sections/a.tex');
      expect(fresh.content).toContain('Agent edit.');
      await expect(session.saveFile('../outside.tex', 'x')).rejects.toMatchObject({ code: 'invalid_path' });
      await expect(session.readFile('private/x.tex')).rejects.toMatchObject({ code: 'forbidden_path' });
    } finally {
      await session.close();
    }
  });

  it('preserves an external replacement while a save is staged', async () => {
    const session = await openSession();
    const chmod = fs.chmod;
    const stage = vi.spyOn(fs, 'chmod').mockImplementationOnce(async (tmpFile, mode) => {
      await chmod(tmpFile, mode);
      await writeText(root, 'external.tmp', 'new external version');
      await fs.rename(path.join(root, 'external.tmp'), path.join(root, 'main.tex'));
    });
    try {
      const file = await session.readFile('main.tex');
      await expect(session.saveFile(file.path, 'editor version', file.hash)).rejects.toMatchObject({
        code: 'conflict',
        currentContent: 'new external version'
      });
      expect((await session.readFile(file.path)).content).toBe('new external version');
      expect((await fs.readdir(root)).filter(name => name.includes('.texpane-'))).toEqual([]);
    } finally {
      stage.mockRestore();
      await session.close();
    }
  });

  it('recovers the actual file displaced after the final content check', async () => {
    const session = await openSession();
    const rename = fsSync.renameSync;
    const commit = vi.spyOn(fsSync, 'renameSync').mockImplementationOnce((from, to) => {
      const replacement = path.join(root, 'replacement.tmp');
      fsSync.writeFileSync(replacement, 'external at commit');
      rename(replacement, from);
      rename(from, to);
    });
    try {
      const file = await session.readFile('main.tex');
      await expect(session.saveFile(file.path, 'editor version', file.hash)).rejects.toMatchObject({
        code: 'conflict',
        currentContent: 'external at commit'
      });
      expect((await session.readFile(file.path)).content).toBe('external at commit');
      expect((await fs.readdir(root)).filter(name => name.includes('.texpane-'))).toEqual([]);
    } finally {
      commit.mockRestore();
      await session.close();
    }
  });

  it('never overwrites a new file created during replacement and keeps the displaced original', async () => {
    const session = await openSession();
    const rename = fsSync.renameSync;
    const commit = vi.spyOn(fsSync, 'renameSync').mockImplementationOnce((from, to) => {
      rename(from, to);
      fsSync.writeFileSync(from, 'other writer');
    });
    try {
      const file = await session.readFile('main.tex');
      await expect(session.saveFile(file.path, 'editor version', file.hash)).rejects.toMatchObject({
        code: 'conflict_busy'
      });
      expect((await session.readFile(file.path)).content).toBe('other writer');
      const recovery = (await fs.readdir(root)).filter(name => name.endsWith('.tmp.previous'));
      expect(recovery).toHaveLength(1);
      expect(await fs.readFile(path.join(root, recovery[0]!), 'utf8')).toBe(file.content);
    } finally {
      commit.mockRestore();
      await session.close();
    }
  });

  it('saves without hard-link support while still refusing to replace an existing file', async () => {
    const session = await openSession();
    const links = vi.spyOn(fsSync, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('links unavailable'), { code: 'ENOTSUP' });
    });
    try {
      const file = await session.readFile('main.tex');
      await session.saveFile(file.path, 'updated', file.hash);
      expect((await session.readFile(file.path)).content).toBe('updated');
    } finally {
      links.mockRestore();
      await session.close();
    }
  });

  it('merges independent updates across sessions without restoring revoked consent', async () => {
    const first = await openSession();
    await first.updateConfig({ trusted: true });
    const other = await openSession();
    try {
      await Promise.all([first.updateConfig({ trusted: false }), other.updateConfig({ compileMode: 'manual' })]);
      const reopened = await openSession();
      try {
        expect(reopened.getState().config).toMatchObject({ trusted: false, compileMode: 'manual' });
      } finally {
        await reopened.close();
      }
    } finally {
      await Promise.all([first.close(), other.close()]);
    }
  });

  it('rechecks persisted consent before starting a tool in another open session', async () => {
    const first = await openSession();
    await first.updateConfig({ trusted: true, compileMode: 'manual' });
    const other = await openSession();
    try {
      await first.updateConfig({ trusted: false });
      other.enqueueCompile('manual');
      await other.whenIdle();
      expect(await calls()).toEqual([]);
      expect(other.getState().trusted).toBe(false);
      expect((await other.updateConfig({ engine: 'xelatex' })).trusted).toBe(false);
    } finally {
      await Promise.all([first.close(), other.close()]);
    }
  });

  it('keeps a running build stoppable if its only main disappears', async () => {
    await fs.rm(path.join(root, 'alt.tex'));
    process.env.TEXPANE_TEST_SLEEP = '5';
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true });
      session.enqueueCompile('manual');
      await waitFor(async () => (await calls()).includes('SLEEP_START'), 3000);
      session.enqueueCompile('manual');
      await session.saveFile('main.tex', '% temporarily empty');
      expect(session.getState().compile).toMatchObject({ running: true, queued: false, status: 'running' });
      session.stopCompile();
      await session.whenIdle();
      expect(session.getState().compile.status).toBe('stopped');
    } finally {
      await session.close();
    }
  });

  it('allows only one concurrent save based on the same disk hash', async () => {
    const session = await openSession();
    try {
      const file = await session.readFile('sections/a.tex');
      const results = await Promise.allSettled([
        session.saveFile(file.path, 'first', file.hash),
        session.saveFile('./' + file.path, 'second', file.hash)
      ]);
      expect(results[0]).toMatchObject({ status: 'fulfilled' });
      expect(results[1]).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } });
      expect((await session.readFile(file.path)).content).toBe('first');
    } finally {
      await session.close();
    }
  });

  it('compile-on-save compiles edits and automatic mode compiles after save', async () => {
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'on-save' });
      const file = await session.readFile('sections/a.tex');
      await session.saveFile('sections/a.tex', '\\section{Part A}\nChanged one.\n', file.hash);
      expect(session.getState().compile.running || session.getState().compile.queued).toBe(true);
      await session.whenIdle();
      expect(session.getState().compile.status).toBe('success');
      const before = (await calls()).filter(l => l.startsWith('CALL ')).length;
      await session.updateConfig({ compileMode: 'manual' });
      const f2 = await session.readFile('sections/a.tex');
      await session.saveFile('sections/a.tex', '\\section{Part A}\nChanged two.\n', f2.hash);
      await sleep(150);
      expect(session.getState().compile.running).toBe(false);
      expect((await calls()).filter(l => l.startsWith('CALL ')).length).toBe(before);
    } finally {
      await session.close();
    }
  });

  it('keeps the last successful PDF and SyncTeX pair when a later compile fails, then recovers', async () => {
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      session.enqueueCompile('manual');
      await session.whenIdle();
      const goodRev = session.getState().pdf!.rev;
      const goodPdf = await fs.readFile((await session.getRevisionFile(goodRev, 'pdf'))!);

      await writeText(root, 'sections/broken.tex', 'BROKEN\n');
      session.enqueueCompile('manual');
      await session.whenIdle();
      let state = await session.getState();
      expect(state.compile.status).toBe('error');
      expect(state.compile.diagnostics.some(d => d.severity === 'error' && d.line === 4)).toBe(true);
      expect(state.compile.errorSummary).toBeTruthy();
      expect(state.compile.pdfRev).toBe(goodRev);
      expect(state.pdf?.rev).toBe(goodRev);
      expect(state.pdf?.stale).toBe(true);
      await session.updateConfig({ compileMode: 'manual' });
      expect(session.getState().pdf?.stale).toBe(true);
      const stillPdf = await fs.readFile((await session.getRevisionFile(goodRev, 'pdf'))!);
      expect(stillPdf.equals(goodPdf)).toBe(true);
      expect(await session.getRevisionFile(goodRev, 'synctex')).toBeTruthy();

      await fs.rm(path.join(root, 'sections/broken.tex'));
      session.enqueueCompile('manual');
      await session.whenIdle();
      state = await session.getState();
      expect(state.compile.status).toBe('success');
      expect(state.pdf?.rev).not.toBe(goodRev);
      expect(state.pdf?.stale).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('switching engine or main updates the effective command and last success becomes stale', async () => {
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      session.enqueueCompile('manual');
      await session.whenIdle();
      const first = session.getState();
      expect(first.pdf?.mainFile).toBe('main.tex');
      await session.updateConfig({ engine: 'lualatex' });
      expect((await session.getEffectiveConfig()).command).toContain('-lualatex');
      expect(session.getState().pdf?.stale).toBe(true);
      session.enqueueCompile('manual');
      await session.whenIdle();
      expect(session.getState().compile.lastSuccess?.engine).toBe('lualatex');
      await session.updateConfig({ main: 'alt.tex' });
      expect(session.getState().mainFile).toBe('alt.tex');
      expect(session.getState().pdf?.stale).toBe(true);
      session.enqueueCompile('manual');
      await session.whenIdle();
      expect(session.getState().compile.lastSuccess?.mainFile).toBe('alt.tex');
      const logged = await calls();
      expect(logged.some(l => l.includes('alt.tex') && l.includes('-lualatex'))).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('queues at most one pending compile while running', async () => {
    process.env.TEXPANE_TEST_SLEEP = '0.4';
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      expect(session.enqueueCompile('one').started).toBe(true);
      expect(session.enqueueCompile('two').queued).toBe(true);
      expect(session.enqueueCompile('three').queued).toBe(true);
      await session.whenIdle();
      const callsList = await calls();
      // One running + one coalesced queued rerun (the three requests collapse to two processes).
      expect(callsList.filter(l => l.startsWith('SLEEP_START')).length).toBe(2);
      expect(callsList.filter(l => l.startsWith('CALL ')).length).toBe(2);
      expect(session.getState().compile.status).toBe('success');
      expect(session.getState().compile.running).toBe(false);
      expect(session.getState().compile.queued).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('stops a running compile and reports stopped', async () => {
    process.env.TEXPANE_TEST_SLEEP = '5';
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      session.enqueueCompile('manual');
      await waitFor(async () => (await calls()).includes('SLEEP_START'), 3000);
      session.stopCompile();
      await session.whenIdle();
      const state = session.getState();
      expect(state.compile.status).toBe('stopped');
      expect(state.compile.running).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('watches external dependency modifications and compiles after debounce', async () => {
    const session = await openSession({ watch: true });
    try {
      await session.updateConfig({ trusted: true, compileMode: 'auto' });
      await waitFor(() => session.getState().watchEnabled, 3000);
      const events: string[] = [];
      session.on('file-changed', evt => events.push(`${evt.origin}:${evt.path}`));
      await sleep(250);
      await writeText(root, 'sections/a.tex', '\\section{Part A}\nExternal agent edit.\n');
      await waitFor(
        () => session.getState().compile.status === 'success' && session.getState().compile.runCount >= 1,
        6000
      );
      await waitFor(() => events.some(e => e === 'external:sections/a.tex'), 2000);
      expect(session.getState().compile.lastSuccess?.engine).toBe('pdflatex');
    } finally {
      await session.close();
    }
  });

  it('prunes nested repositories and compiles when a referenced figure changes', async () => {
    await writeText(root, 'resources/checkout/.git', 'gitdir: /tmp/example');
    await writeText(root, 'resources/checkout/fake.tex', '\\section{Nested}');
    await writeText(root, 'figures/plot.png', 'one');
    await writeText(
      root,
      'main.tex',
      [
        '\\documentclass{article}',
        '\\usepackage{graphicx}',
        '\\begin{document}',
        '\\includegraphics{figures/plot}',
        '\\end{document}'
      ].join('\n')
    );
    const session = await openSession({ watch: true });
    try {
      const state = session.getState();
      expect(state.files).not.toContain('resources/checkout/fake.tex');
      await session.updateConfig({ trusted: true, compileMode: 'auto' });
      await waitFor(() => session.getState().watchEnabled, 3000);
      // macOS may deliver a delayed event for the initial write after the watcher is ready.
      const watcher = session as unknown as { handleFsEvent(file: string, kind: 'change'): Promise<void> };
      await watcher.handleFsEvent(path.join(session.rootReal, 'figures/plot.png'), 'change');
      await sleep(250);
      expect(session.getState().compile.runCount).toBe(0);
      await writeText(root, 'figures/plot.png', 'two');
      await waitFor(() => session.getState().compile.runCount >= 1, 6000);
      // Output written by the fake compiler stays outside the project; no watch feedback loop.
      await sleep(500);
      expect(session.getState().compile.runCount).toBe(1);
    } finally {
      await session.close();
    }
  });

  it('serves bounded PDF revision ranges and rejects invalid ranges', async () => {
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true });
      await session.enqueueCompile('manual');
      await session.whenIdle();
      const rev = session.getState().compile.lastSuccess?.rev;
      expect(rev).toBeTruthy();
      const all = await session.readRevisionRange(rev!, 0, 1024);
      expect(all?.size).toBeGreaterThan(0);
      expect(all?.bytes.toString()).toContain('%PDF');
      const tail = await session.readRevisionRange(rev!, 5, 4);
      expect(tail?.bytes.toString()).toBe(all!.bytes.subarray(5, 9).toString());
      expect(await session.readRevisionRange(rev!, 0, 10 * 1024 * 1024)).toBeNull();
      expect(await session.readRevisionRange(rev!, -1, 10)).toBeNull();
      expect(await session.readRevisionRange('bad!', 0, 10)).toBeNull();
    } finally {
      await session.close();
    }
  });

  it('does not compile on external edits in manual mode or when untrusted', async () => {
    const session = await openSession({ watch: true });
    try {
      await waitFor(() => session.getState().watchEnabled, 3000);
      await writeText(root, 'sections/a.tex', '\\section{Part A}\nUntrusted edit.\n');
      await sleep(600);
      expect(session.getState().compile.runCount).toBe(0);
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      await writeText(root, 'sections/a.tex', '\\section{Part A}\nManual edit.\n');
      await sleep(700);
      expect(session.getState().compile.runCount).toBe(0);
    } finally {
      await session.close();
    }
  });
});

describe('ProjectSession state dir containment and races', () => {
  it('rejects state dirs inside the project reached through symlinked ancestors and missing suffixes without creating dirs', async () => {
    const alias = path.join(tmp, 'project-alias');
    await fs.symlink(root, alias);
    const viaAlias = path.join(alias, 'not-yet', 'deep', 'state');
    await expect(ProjectSession.open({ root, stateDir: viaAlias, watch: false })).rejects.toMatchObject({
      code: 'not_allowed'
    });
    await expect(fs.stat(path.join(root, 'not-yet'))).rejects.toThrow();

    // A state-dir path whose existing prefix is a symlink pointing into the project.
    const inside = path.join(root, 'out');
    await fs.mkdir(inside, { recursive: true });
    const stateLink = path.join(tmp, 'state-link');
    await fs.symlink(inside, stateLink);
    await expect(
      ProjectSession.open({ root, stateDir: path.join(stateLink, 'missing', 'state'), watch: false })
    ).rejects.toMatchObject({ code: 'not_allowed' });
    expect((await fs.readdir(inside)).length).toBe(0);

    // Direct child of the (possibly symlinked) root is rejected before any directory is created.
    await expect(
      ProjectSession.open({ root, stateDir: path.join(root, 'state'), watch: false })
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(fs.stat(path.join(root, 'state'))).rejects.toThrow();
  });

  it('canonicalizes an outside state dir reached through symlinked ancestors and missing suffix', async () => {
    const outside = path.join(tmp, 'real-state');
    await fs.mkdir(outside, { recursive: true });
    const alias = path.join(tmp, 'state-alias');
    await fs.symlink(outside, alias);
    const session = await openSession({ stateDir: path.join(alias, 'nested', 'state') });
    try {
      const canonical = path.join(await fs.realpath(outside), 'nested', 'state');
      expect(session.stateDir).toBe(canonical);
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      session.enqueueCompile('manual');
      await session.whenIdle();
      const rev = session.getState().pdf!.rev;
      const pdfFile = await session.getRevisionFile(rev, 'pdf');
      expect(pdfFile?.startsWith(canonical)).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('drops only automatic reruns on switching to manual, preserving an explicit request', async () => {
    process.env.TEXPANE_TEST_SLEEP = '0.3';
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'on-save' });
      session.enqueueCompile('panel');
      const file = await session.readFile('sections/a.tex');
      await session.saveFile(file.path, 'new contents', file.hash);
      expect(session.getState().compile.queued).toBe(true);
      await session.updateConfig({ compileMode: 'manual' });
      expect(session.getState().compile.queued).toBe(false);
      await session.updateConfig({ compileMode: 'auto' });
      session.enqueueCompile('panel');
      session.enqueueCompile('external');
      await session.updateConfig({ compileMode: 'manual' });
      expect(session.getState().compile.queued).toBe(true);
      await session.whenIdle();
      expect(session.getState().compile.runCount).toBe(2);
    } finally {
      await session.close();
    }
  });

  it('drops a queued rerun when trust is withdrawn while a compile is running', async () => {
    process.env.TEXPANE_TEST_SLEEP = '0.4';
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      expect(session.enqueueCompile('one').started).toBe(true);
      expect(session.enqueueCompile('two').queued).toBe(true);
      await session.updateConfig({ trusted: false });
      await session.whenIdle();
      const state = session.getState();
      expect(state.compile.queued).toBe(false);
      expect(state.compile.running).toBe(false);
      expect(state.compile.runCount).toBe(1);
      expect((await calls()).filter(l => l.startsWith('CALL ')).length).toBe(1);
    } finally {
      await session.close();
    }
  });

  it('ignores a debounced external compile that fires after trust is withdrawn or the session closes', async () => {
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'auto' });
      const internals = session as unknown as { scheduleExternalCompile(): void; externalCompileTimer: unknown };
      internals.scheduleExternalCompile();
      await session.updateConfig({ trusted: false });
      await sleep(250);
      expect(session.getState().compile.runCount).toBe(0);
      expect(session.isIdle()).toBe(true);
      internals.scheduleExternalCompile();
      await session.close();
      internals.scheduleExternalCompile();
      expect(internals.externalCompileTimer).toBeNull();
      await sleep(250);
      expect(session.getState().compile.runCount).toBe(0);
    } finally {
      await session.close();
    }
  });

  it('discards a queued rerun when the main file disappears during a compile and keeps running state accurate', async () => {
    process.env.TEXPANE_TEST_SLEEP = '0.4';
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      expect(session.enqueueCompile('one').started).toBe(true);
      expect(session.enqueueCompile('two').queued).toBe(true);
      await fs.rm(path.join(root, 'main.tex'));
      await fs.rm(path.join(root, 'alt.tex'));
      await session.refreshDerived();
      expect(session.getState().mainFile).toBeNull();
      await session.whenIdle();
      expect(session.getState().compile.running).toBe(false);
      expect(session.getState().compile.queued).toBe(false);
      expect((await calls()).filter(l => l.startsWith('CALL ')).length).toBe(1);
    } finally {
      await session.close();
    }
  });

  it('clears queued work and the debounce timer when stopped mid-compile', async () => {
    process.env.TEXPANE_TEST_SLEEP = '5';
    const session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      expect(session.enqueueCompile('one').started).toBe(true);
      expect(session.enqueueCompile('two').queued).toBe(true);
      await waitFor(async () => (await calls()).includes('SLEEP_START'), 3000);
      session.stopCompile();
      await session.whenIdle();
      const state = session.getState();
      expect(state.compile.status).toBe('stopped');
      expect(state.compile.queued).toBe(false);
      expect(state.compile.runCount).toBe(1);
      expect((await calls()).filter(l => l.startsWith('CALL ')).length).toBe(1);
    } finally {
      await session.close();
    }
  });
});

describe('RevisionStore', () => {
  it('prunes old revisions but never removes the protected revision, and restores last success', async () => {
    const stateDir = path.join(tmp, 'revision-state');
    const store = new RevisionStore(path.join(stateDir, 'projects', 'p1'));
    const srcPdf = path.join(tmp, 'src.pdf');
    const srcSync = path.join(tmp, 'src.synctex.gz');
    await fs.writeFile(srcPdf, '%PDF-1.4 source\n');
    await fs.writeFile(srcSync, 'sync');
    const metas = [];
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    try {
      for (let i = 0; i < 8; i++) {
        metas.push(await store.storeRevision(srcPdf, srcSync, 'main.tex', 'pdflatex'));
      }
    } finally {
      clock.mockRestore();
    }
    // Keep the six most recent writes and protect the oldest one independently.
    const protectedRev = metas[0]!.rev;
    await store.pruneRevisions(protectedRev, 6);
    const remaining = await fs.readdir(store.revisionDir);
    const revs = new Set(remaining.map(n => n.split('.')[0]));
    expect(revs.has(protectedRev)).toBe(true);
    expect(revs.size).toBe(7);
    expect(revs.has(metas[1]!.rev)).toBe(false);
    expect(revs).toEqual(new Set([protectedRev, ...metas.slice(2).map(meta => meta.rev)]));

    await store.persistLastSuccess(metas[7]!);
    const restored = await store.restoreLastSuccess();
    expect(restored).toEqual(metas[7]);
    expect((await store.getRevisionMeta(metas[7]!.rev))?.hasSynctex).toBe(true);
    expect(await store.getRevisionMeta('bad!')).toBeNull();
    expect(await store.getRevisionFile(metas[7]!.rev, 'synctex')).toBeTruthy();
  });

  it('ignores invalid last-success metadata and missing PDFs, and handles missing SyncTeX', async () => {
    const stateDir = path.join(tmp, 'revision-state-2');
    const store = new RevisionStore(path.join(stateDir, 'projects', 'p2'));
    await fs.mkdir(store.projectStateDir, { recursive: true });
    await fs.writeFile(
      store.lastSuccessMetaPath(),
      JSON.stringify({ rev: 'bad!', mainFile: 'main.tex', engine: 'pdflatex', builtAt: 1 })
    );
    expect(await store.restoreLastSuccess()).toBeNull();
    await fs.writeFile(store.lastSuccessMetaPath(), 'not json');
    expect(await store.restoreLastSuccess()).toBeNull();

    const srcPdf = path.join(tmp, 'src2.pdf');
    await fs.writeFile(srcPdf, '%PDF-1.4 no sync\n');
    const meta = await store.storeRevision(srcPdf, path.join(tmp, 'missing.synctex.gz'), 'main.tex', 'xelatex');
    expect(meta.hasSynctex).toBe(false);
    expect(await store.getRevisionFile(meta.rev, 'synctex')).toBeNull();
    expect(await store.getSyncFiles(meta.rev)).toEqual({
      pdfPath: store.revisionPath(meta.rev, '.pdf'),
      synctexPath: null
    });
    await expect(store.requireSyncFiles(meta.rev)).rejects.toMatchObject({ code: 'sync_unavailable' });
    await expect(store.requireSyncFiles('missing-rev')).rejects.toMatchObject({ code: 'sync_unavailable' });

    // Plain uncompressed .synctex is accepted as a fallback pair.
    await fs.writeFile(store.revisionPath(meta.rev, '.synctex'), 'plain');
    const pair = await store.requireSyncFiles(meta.rev);
    expect(pair.synctexPath).toBe(store.revisionPath(meta.rev, '.synctex'));

    // Persisted last success is only restored when the PDF still exists and is non-empty.
    await store.persistLastSuccess(meta);
    expect(await store.restoreLastSuccess()).toEqual(meta);
    await fs.writeFile(store.revisionPath(meta.rev, '.pdf'), '');
    expect(await store.restoreLastSuccess()).toBeNull();
  });

  it('restores the last successful PDF revision after the session is reopened', async () => {
    let session = await openSession();
    try {
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      session.enqueueCompile('manual');
      await session.whenIdle();
    } finally {
      await session.close();
    }
    session = await openSession();
    try {
      const state = session.getState();
      const rev = state.pdf!.rev;
      expect(rev).toBeTruthy();
      expect(state.compile.lastSuccess?.rev).toBe(rev);
      expect(state.compile.pdfRev).toBe(rev);
      expect(state.pdf?.hasSynctex).toBe(true);
      expect(state.pdf?.stale).toBe(false);
      expect(await session.getRevisionFile(rev, 'pdf')).toBeTruthy();
    } finally {
      await session.close();
    }
  });
});
