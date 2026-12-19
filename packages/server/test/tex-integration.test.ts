import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findExecutable, ProjectSession } from '@texpane/core';
import { makeTempDir, removeDir, waitFor, writeText } from '../../../tests/helpers/fs.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SYNTHETIC_PAPER = path.join(REPO_ROOT, 'tests', 'fixtures', 'synthetic-paper');
const TEST_SECTION = `\\section{Introduction}
\\label{sec:intro}
This is a temporary TeXPane integration test paragraph citing prior work~\\cite{AliORC}.

\\subsection{Motivation and Goals}
\\label{sec:motivation}
Motivation text used for reverse SyncTeX lookup.

\\begin{table*}[t]
\\centering
\\caption{A temporary two-column test table}\\label{tab:test}
\\begin{tabular}{ll}\\hline
Column A & Column B \\\\ \\hline
one & two \\\\ \\hline
\\end{tabular}
\\end{table*}
`;

let tmp: string;
let project: string;
let stateDir: string;
let session: ProjectSession | null = null;

async function copyFixture(): Promise<void> {
  project = path.join(tmp, 'paper');
  stateDir = path.join(tmp, 'state');
  await fs.cp(SYNTHETIC_PAPER, project, { recursive: true });
  await writeText(project, 'sections/1-introduction.tex', TEST_SECTION);
}

async function openSession(watch = false): Promise<ProjectSession> {
  session = await ProjectSession.open({
    root: project,
    stateDir,
    watch,
    externalDebounceMs: 500
  });
  return session;
}

async function compileAndWait(s: ProjectSession, timeout = 90000): Promise<void> {
  s.enqueueCompile('test');
  await waitFor(() => s.isIdle(), timeout, 100);
}

beforeEach(async () => {
  tmp = await makeTempDir('texpane-tex-');
  await copyFixture();
});

afterEach(async () => {
  if (session) {
    await session.close();
    session = null;
  }
  await removeDir(tmp);
});

describe('real TeX integration (isolated synthetic fixture)', () => {
  it('builds a fresh LuaLaTeX revision with working SyncTeX', async () => {
    const s = await openSession(false);
    await s.updateConfig({ trusted: true, engine: 'lualatex', compileMode: 'manual' });
    await compileAndWait(s);
    const state = s.getState();
    expect(state.compile.status, state.compile.errorSummary ?? state.compile.logTail.slice(-1000)).toBe('success');
    expect(state.pdf).toMatchObject({ engine: 'lualatex', hasSynctex: true, stale: false });
    const location = await s.forwardSync('sections/1-introduction.tex', 1, 0);
    expect(location?.page).toBe(1);
  }, 120000);

  it('compiles the paper, syncs both directions, recovers from errors, switches engines/main and watches dependencies', async () => {
    for (const tool of ['latexmk', 'pdflatex', 'xelatex', 'synctex']) {
      const bin = await findExecutable(tool);
      if (!bin && process.env.TEXPANE_REQUIRE_TEX === '1') throw new Error(`missing required TeX tool: ${tool}`);
    }
    const s = await openSession(false);
    await s.updateConfig({ trusted: true, compileMode: 'manual', engine: 'pdflatex' });
    const beforeEntries = (await fs.readdir(project)).sort();
    const state0 = await s.getState();
    expect(state0.mainFile).toBe('main.tex');
    expect(state0.outline.map(o => o.title)).toEqual(
      expect.arrayContaining(['Introduction', 'Motivation and Goals'])
    );

    // First pdflatex compile with bibliography.
    await compileAndWait(s);
    let state = await s.getState();
    if (state.compile.status !== 'success') {
      throw new Error(`pdflatex failed: ${state.compile.errorSummary}\n${state.compile.logTail.slice(-2000)}`);
    }
    expect(state.compile.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    expect(state.pdf?.hasSynctex).toBe(true);
    const rev1 = state.pdf!.rev;
    const rev1Path = await s.getRevisionFile(rev1, 'pdf');
    const pdfBytes = await fs.readFile(rev1Path!);
    expect(pdfBytes.subarray(0, 5).toString()).toBe('%PDF-');
    // No build artifacts in the source tree.
    expect((await fs.readdir(project)).sort()).toEqual(beforeEntries);

    // Forward and reverse SyncTeX for a section and sub-section.
    const introLines = (await s.readFile('sections/1-introduction.tex')).content.split('\n');
    const sectionLine = introLines.findIndex(l => l.startsWith('\\section{Introduction}')) + 1;
    const subLine = introLines.findIndex(l => l.startsWith('\\subsection{Motivation and Goals}')) + 1;
    const fwdSection = await s.forwardSync('sections/1-introduction.tex', sectionLine, 0);
    const fwdSub = await s.forwardSync('sections/1-introduction.tex', subLine, 0);
    expect(fwdSection).not.toBeNull();
    expect(fwdSub).not.toBeNull();
    expect(fwdSub!.page).toBeGreaterThanOrEqual(1);
    expect(fwdSub!.width).toBeGreaterThan(0);
    expect(fwdSub!.height).toBeGreaterThan(0);

    const revSection = await s.reverseSync(
      fwdSection!.page,
      fwdSection!.x + Math.max(2, fwdSection!.width / 2),
      fwdSection!.y + Math.max(1, fwdSection!.height / 2)
    );
    const revSub = await s.reverseSync(
      fwdSub!.page,
      fwdSub!.x + Math.max(2, fwdSub!.width / 2),
      fwdSub!.y + Math.max(1, fwdSub!.height / 2)
    );
    expect(revSection?.file).toBe('sections/1-introduction.tex');
    expect(Math.abs((revSection?.line ?? 0) - sectionLine)).toBeLessThanOrEqual(3);
    expect(revSub?.file).toBe('sections/1-introduction.tex');
    expect(Math.abs((revSub?.line ?? 0) - subLine)).toBeLessThanOrEqual(3);

    // Save-compile (on-save mode) produces a new revision and keeps SyncTeX paired.
    await s.updateConfig({ compileMode: 'on-save' });
    const current = await s.readFile('sections/1-introduction.tex');
    await s.saveFile(
      'sections/1-introduction.tex',
      current.content.replace('temporary TeXPane integration test', 'saved TeXPane integration test'),
      current.hash
    );
    expect(s.getState().compile.running || s.getState().compile.queued).toBe(true);
    await waitFor(() => s.isIdle(), 90000, 100);
    state = await s.getState();
    expect(state.compile.status).toBe('success');
    expect(state.pdf!.rev).not.toBe(rev1);
    expect(await s.getRevisionFile(state.pdf!.rev, 'synctex')).toBeTruthy();

    // Error recovery: broken source shows diagnostics and keeps the last good PDF + SyncTeX.
    const goodRev = state.pdf!.rev;
    const goodBytes = await fs.readFile((await s.getRevisionFile(goodRev, 'pdf'))!);
    const broken = (await s.readFile('sections/1-introduction.tex')).content.replace(
      'Motivation text used',
      '\\undefinedcommandxyz Motivation text used'
    );
    await s.saveFile(
      'sections/1-introduction.tex',
      broken,
      (await s.readFile('sections/1-introduction.tex')).hash
    );
    await waitFor(() => s.isIdle() && s.getState().compile.status !== 'running', 90000, 100);
    state = await s.getState();
    expect(state.compile.status).toBe('error');
    const errorDiag = state.compile.diagnostics.find(d => d.severity === 'error');
    expect(errorDiag).toBeTruthy();
    expect(errorDiag!.file).toContain('1-introduction.tex');
    expect(errorDiag!.line).toBeGreaterThan(0);
    expect(state.pdf?.rev).toBe(goodRev);
    expect(state.pdf?.stale).toBe(true);
    expect((await fs.readFile((await s.getRevisionFile(goodRev, 'pdf'))!)).equals(goodBytes)).toBe(true);
    expect(await s.getRevisionFile(goodRev, 'synctex')).toBeTruthy();
    // Forward SyncTeX still works against the last successful build.
    expect(await s.forwardSync('sections/1-introduction.tex', subLine, 0)).not.toBeNull();

    // Fix the error and switch engine to XeLaTeX.
    await s.saveFile(
      'sections/1-introduction.tex',
      TEST_SECTION,
      (await s.readFile('sections/1-introduction.tex')).hash
    );
    await waitFor(() => s.isIdle(), 90000, 100);
    await s.updateConfig({ engine: 'xelatex', compileMode: 'manual' });
    expect((await s.getEffectiveConfig()).command).toContain('-xelatex');
    await compileAndWait(s);
    state = await s.getState();
    if (state.compile.status !== 'success') {
      throw new Error(`xelatex failed: ${state.compile.errorSummary}\n${state.compile.logTail.slice(-2000)}`);
    }
    expect(state.compile.lastSuccess?.engine).toBe('xelatex');
    expect(state.pdf?.stale).toBe(false);

    // Pin a second main file and compile it.
    await writeText(
      project,
      'alt-main.tex',
      '\\documentclass{article}\n\\title{Alternate Main}\n\\begin{document}\n\\section{Alt Section}\nAlternate text.\n\\end{document}\n'
    );
    await s.refreshDerived();
    expect((await s.getState()).mainFiles.map(m => m.file)).toEqual(
      expect.arrayContaining(['main.tex', 'alt-main.tex'])
    );
    await s.updateConfig({ main: 'alt-main.tex', compileMode: 'manual' });
    expect(s.getState().mainFile).toBe('alt-main.tex');
    await compileAndWait(s);
    state = await s.getState();
    if (state.compile.status !== 'success') {
      throw new Error(`alt main failed: ${state.compile.errorSummary}\n${state.compile.logTail.slice(-2000)}`);
    }
    expect(state.compile.lastSuccess?.mainFile).toBe('alt-main.tex');
    const altSync = await s.forwardSync('alt-main.tex', 4, 0);
    expect(altSync).not.toBeNull();
    const altRev = await s.reverseSync(altSync!.page, altSync!.x + 2, altSync!.y + 2);
    expect(altRev?.file).toBe('alt-main.tex');

    // Back to main.tex and switch to automatic compile mode for external dependency watching.
    await s.updateConfig({ main: 'main.tex', engine: 'pdflatex', compileMode: 'manual' });
    await compileAndWait(s);
    await s.updateConfig({ compileMode: 'auto' });
    expect(s.getState().watchEnabled).toBe(false); // session opened with watch:false
    await s.close();
    session = null;

    // Open a watching session and edit an included dependency externally.
    const watching = await openSession(true);
    await waitFor(() => watching.getState().watchEnabled, 4000);
    const baseRev = watching.getState().pdf?.rev;
    const watchRunsBefore = watching.getState().compile.runCount;
    await writeText(
      project,
      'sections/1-introduction.tex',
      TEST_SECTION.replace('temporary TeXPane integration test', 'externally modified integration test')
    );
    await waitFor(
      () =>
        watching.getState().compile.runCount >= watchRunsBefore + 1 &&
        watching.getState().compile.status === 'success',
      90000,
      150
    );
    expect(watching.getState().pdf?.rev).not.toBe(baseRev);
    await watching.close();
    session = null;
  }, 240000);

  it('disables shell escape and .latexmkrc in the isolated copy', async () => {
    const marker = path.join(tmp, 'pwned-marker');
    await writeText(project, '.latexmkrc', `system("touch ${marker}");\n$pdflatex = 'touch ${marker}';\n1;\n`);
    await writeText(
      project,
      'main.tex',
      `\\documentclass{article}\n\\begin{document}\n\\immediate\\write18{touch ${marker}}\nHello.\n\\end{document}\n`
    );
    const s = await openSession(false);
    await s.updateConfig({ trusted: true, compileMode: 'manual' });
    await compileAndWait(s);
    const state = await s.getState();
    // The document may fail because \write18 is disabled, or succeed with warning; either way no marker.
    expect(['success', 'error']).toContain(state.compile.status);
    let exists = true;
    try {
      await fs.stat(marker);
    } catch {
      exists = false;
    }
    expect(exists).toBe(false);
    const effective = await s.getEffectiveConfig();
    expect(effective.command).toContain('-norc');
    expect(effective.command).toContain('-no-shell-escape');
    expect(effective.buildDirOutsideProject).toBe(true);
  }, 120000);
});
