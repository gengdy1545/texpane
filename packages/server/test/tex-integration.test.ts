import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findExecutable, ProjectSession, ProjectWordCounter, type SyncForwardResult } from '@texpane/core';
import altMainFixture from '../../../tests/helpers/alt-main.json';
import { makeTempDir, removeDir, waitFor, writeText } from '../../../tests/helpers/fs.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHOWCASE = path.join(REPO_ROOT, 'examples', 'texpane');
const QUICK_START = 'sections/01-quick-start.tex';
const QUICK_HEADING = '\\section{Quick start}';
const SYNC_SECTION = 'sections/02-sync.tex';
const SYNC_HEADING = '\\section{SyncTeX and project settings}';
const QUICK_SENTENCE = 'The project stays small.';
const SHOWCASE_OUTLINE = ['Quick start', 'SyncTeX and project settings', 'Remote projects', 'Try it'];

let tmp: string;
let project: string;
let stateDir: string;
let session: ProjectSession | null = null;

async function requireTools(tools: string[]): Promise<void> {
  if (process.env.TEXPANE_REQUIRE_TEX !== '1') return;
  for (const tool of tools) {
    if (!(await findExecutable(tool))) throw new Error(`missing required TeX tool: ${tool}`);
  }
}

async function listProjectTree(root: string, rel = ''): Promise<string[]> {
  const dir = rel ? path.join(root, ...rel.split('/')) : root;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(`${child}/`);
      out.push(...(await listProjectTree(root, child)));
    } else {
      out.push(child);
    }
  }
  return out;
}

async function copyShowcase(): Promise<void> {
  project = path.join(tmp, 'paper');
  stateDir = path.join(tmp, 'state');
  await fs.cp(SHOWCASE, project, { recursive: true });
}

async function writeProject(name: string, files: Record<string, string>): Promise<void> {
  project = path.join(tmp, name);
  stateDir = path.join(tmp, `${name}-state`);
  for (const [rel, content] of Object.entries(files)) await writeText(project, rel, content);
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

function findLine(source: string, text: string): number {
  const line = source.split('\n').findIndex(l => l.startsWith(text)) + 1;
  expect(line).toBeGreaterThan(0);
  return line;
}

async function reverseAt(s: ProjectSession, hit: SyncForwardResult) {
  return s.reverseSync(hit.page, hit.x + Math.max(2, hit.width / 2), hit.y + Math.max(1, hit.height / 2));
}

beforeEach(async () => {
  tmp = await makeTempDir('texpane-tex-');
});

afterEach(async () => {
  if (session) {
    await session.close();
    session = null;
  }
  await removeDir(tmp);
});

describe('real TeX integration', () => {
  it('builds the showcase with a fresh LuaLaTeX revision and working SyncTeX', async () => {
    await requireTools(['latexmk', 'lualatex', 'synctex']);
    await copyShowcase();
    const before = await listProjectTree(project);
    const s = await openSession(false);
    await s.updateConfig({ trusted: true, engine: 'lualatex', compileMode: 'manual' });
    await compileAndWait(s);
    const state = s.getState();
    expect(state.compile.status, state.compile.errorSummary ?? state.compile.logTail.slice(-1000)).toBe('success');
    expect(state.pdf).toMatchObject({ engine: 'lualatex', hasSynctex: true, stale: false });
    const sectionLine = findLine((await s.readFile(QUICK_START)).content, QUICK_HEADING);
    const location = await s.forwardSync(QUICK_START, sectionLine, 0);
    expect(location?.page).toBe(1);
    expect(await listProjectTree(project)).toEqual(before);
  }, 120000);

  it('compiles the showcase, syncs both directions, recovers from errors, switches engines/main and watches dependencies', async () => {
    await requireTools(['latexmk', 'pdflatex', 'xelatex', 'synctex']);
    await copyShowcase();
    const quickSource = await fs.readFile(path.join(project, QUICK_START), 'utf8');
    const syncSource = await fs.readFile(path.join(project, SYNC_SECTION), 'utf8');
    const quickLine = findLine(quickSource, QUICK_HEADING);
    const syncLine = findLine(syncSource, SYNC_HEADING);
    const beforeTree = await listProjectTree(project);
    const s = await openSession(false);
    await s.updateConfig({ trusted: true, compileMode: 'manual', engine: 'pdflatex' });
    const state0 = await s.getState();
    expect(state0.mainFile).toBe('main.tex');
    expect(state0.outline.map(o => o.title)).toEqual(expect.arrayContaining(SHOWCASE_OUTLINE));

    // First pdfLaTeX compile of the real English showcase.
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
    expect(await listProjectTree(project)).toEqual(beforeTree);

    // Forward and reverse SyncTeX for sections on the first and second pages.
    const fwdQuick = await s.forwardSync(QUICK_START, quickLine, 0);
    const fwdSync = await s.forwardSync(SYNC_SECTION, syncLine, 0);
    expect(fwdQuick).not.toBeNull();
    expect(fwdSync).not.toBeNull();
    expect(fwdQuick!.page).toBe(1);
    expect(fwdSync!.page).toBe(2);
    expect(fwdSync!.width).toBeGreaterThan(0);
    expect(fwdSync!.height).toBeGreaterThan(0);

    const revQuick = await reverseAt(s, fwdQuick!);
    const revSync = await reverseAt(s, fwdSync!);
    expect(revQuick?.file).toBe(QUICK_START);
    expect(Math.abs((revQuick?.line ?? 0) - quickLine)).toBeLessThanOrEqual(3);
    expect(revSync?.file).toBe(SYNC_SECTION);
    expect(Math.abs((revSync?.line ?? 0) - syncLine)).toBeLessThanOrEqual(3);

    // Forward and reverse SyncTeX for the lead paragraph in main.tex.
    const mainSource = (await s.readFile('main.tex')).content;
    const leadLine = findLine(mainSource, 'TeXPane ');
    const fwdLead = await s.forwardSync('main.tex', leadLine, 0);
    expect(fwdLead).not.toBeNull();
    expect(fwdLead!.page).toBe(1);
    const revLead = await reverseAt(s, fwdLead!);
    expect(revLead?.file).toBe('main.tex');
    expect(Math.abs((revLead?.line ?? 0) - leadLine)).toBeLessThanOrEqual(3);

    // Save-compile (on-save mode) produces a new revision and keeps SyncTeX paired.
    await s.updateConfig({ compileMode: 'on-save' });
    const current = await s.readFile(QUICK_START);
    expect(current.content).toContain(QUICK_SENTENCE);
    await s.saveFile(
      QUICK_START,
      current.content.replace(QUICK_SENTENCE, 'The project stays compact.'),
      current.hash
    );
    expect(s.getState().compile.running || s.getState().compile.queued).toBe(true);
    await waitFor(() => s.isIdle(), 90000, 100);
    state = await s.getState();
    expect(state.compile.status).toBe('success');
    expect(state.pdf!.rev).not.toBe(rev1);
    expect(await s.getRevisionFile(state.pdf!.rev, 'synctex')).toBeTruthy();
    expect(await listProjectTree(project)).toEqual(beforeTree);

    // Error recovery: broken source shows diagnostics and keeps the last good PDF + SyncTeX.
    const goodRev = state.pdf!.rev;
    const goodBytes = await fs.readFile((await s.getRevisionFile(goodRev, 'pdf'))!);
    const edited = await s.readFile(QUICK_START);
    const broken = edited.content.replace(
      'The project stays compact.',
      '\\undefinedcommandxyz The project stays compact.'
    );
    await s.saveFile(QUICK_START, broken, edited.hash);
    await waitFor(() => s.isIdle() && s.getState().compile.status === 'error', 90000, 100);
    state = await s.getState();
    expect(state.compile.status).toBe('error');
    const errorDiag = state.compile.diagnostics.find(d => d.severity === 'error');
    expect(errorDiag).toBeTruthy();
    expect(errorDiag!.file).toContain('01-quick-start.tex');
    expect(errorDiag!.line).toBeGreaterThan(0);
    expect(state.pdf?.rev).toBe(goodRev);
    expect(state.pdf?.stale).toBe(true);
    expect((await fs.readFile((await s.getRevisionFile(goodRev, 'pdf'))!)).equals(goodBytes)).toBe(true);
    expect(await s.getRevisionFile(goodRev, 'synctex')).toBeTruthy();
    // Forward SyncTeX still works against the last successful build.
    expect(await s.forwardSync(QUICK_START, quickLine, 0)).not.toBeNull();

    // Fix the error and switch engine to XeLaTeX.
    const brokenFile = await s.readFile(QUICK_START);
    await s.saveFile(QUICK_START, quickSource, brokenFile.hash);
    await waitFor(() => s.isIdle() && s.getState().compile.status === 'success', 90000, 100);
    await s.updateConfig({ engine: 'xelatex', compileMode: 'manual' });
    expect((await s.getEffectiveConfig()).command).toContain('-xelatex');
    await compileAndWait(s);
    state = await s.getState();
    if (state.compile.status !== 'success') {
      throw new Error(`xelatex failed: ${state.compile.errorSummary}\n${state.compile.logTail.slice(-2000)}`);
    }
    expect(state.compile.lastSuccess?.engine).toBe('xelatex');
    expect(state.compile.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    expect(state.pdf?.stale).toBe(false);

    // Pin a generated second main file and compile it.
    await writeText(project, 'alt-main.tex', altMainFixture.source);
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
    const altLine = findLine(
      await fs.readFile(path.join(project, 'alt-main.tex'), 'utf8'),
      '\\section{Alt Section}'
    );
    const altSync = await s.forwardSync('alt-main.tex', altLine, 0);
    expect(altSync).not.toBeNull();
    const altRev = await reverseAt(s, altSync!);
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
      QUICK_START,
      quickSource.replace(QUICK_SENTENCE, 'The externally edited project stays small.')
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

  it('disables shell escape and .latexmkrc in a generated project', async () => {
    await requireTools(['latexmk', 'pdflatex']);
    const marker = path.join(tmp, 'pwned-marker');
    await writeProject('untrusted-shell', {
      '.latexmkrc': `system("touch ${marker}");\n$pdflatex = 'touch ${marker}';\n1;\n`,
      'main.tex': `\\documentclass{article}\n\\begin{document}\n\\immediate\\write18{touch ${marker}}\nHello.\n\\end{document}\n`
    });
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

  it('builds a simplified Chinese XeLaTeX document with ctex, Fandol fonts and SyncTeX', async () => {
    await requireTools(['latexmk', 'xelatex', 'synctex']);
    await writeProject('chinese', {
      'main.tex': [
        '\\documentclass[UTF8,fontset=fandol,10pt]{ctexart}',
        '\\begin{document}',
        '\\section{中文排版}',
        '\\label{sec:cjk}',
        '这是中文测试段落，用于验证 XeLaTeX 与 SyncTeX。',
        'English words appear here too.',
        '\\end{document}',
        ''
      ].join('\n')
    });
    const before = await listProjectTree(project);
    const s = await openSession(false);
    await s.updateConfig({ trusted: true, engine: 'xelatex', compileMode: 'manual' });
    await compileAndWait(s);
    const state = await s.getState();
    if (state.compile.status !== 'success') {
      throw new Error(`xelatex failed: ${state.compile.errorSummary}\n${state.compile.logTail.slice(-2000)}`);
    }
    expect(state.compile.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    expect(state.pdf).toMatchObject({ engine: 'xelatex', hasSynctex: true, stale: false });
    const bytes = await fs.readFile((await s.getRevisionFile(state.pdf!.rev, 'pdf'))!);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(await listProjectTree(project)).toEqual(before);

    const fwd = await s.forwardSync('main.tex', 3, 0);
    expect(fwd).not.toBeNull();
    expect(fwd!.page).toBe(1);
    const rev = await reverseAt(s, fwd!);
    expect(rev?.file).toBe('main.tex');
    expect(Math.abs((rev?.line ?? 0) - 3)).toBeLessThanOrEqual(2);

    const report = await new ProjectWordCounter(s).count();
    expect(report.stats.words.body.zh).toBeGreaterThan(0);
    expect(report.stats.words.body.en).toBeGreaterThan(0);
  }, 120000);

  it('compiles a generated two-column document with bibliography and SyncTeX', async () => {
    await requireTools(['latexmk', 'pdflatex', 'bibtex', 'synctex']);
    await writeProject('two-column', {
      'main.tex': [
        '\\documentclass[twocolumn]{article}',
        '\\begin{document}',
        '\\section{Columns}',
        'Two columns cite prior work~\\cite{AliORC}.',
        '\\bibliographystyle{plain}',
        '\\bibliography{refs}',
        '\\end{document}',
        ''
      ].join('\n'),
      'refs.bib': [
        '@inproceedings{AliORC,',
        '  author = {Ali, Example and Doe, Jane},',
        '  title = {A Small Reference for Portable Tests},',
        '  booktitle = {Proceedings of the Test Symposium},',
        '  year = {2024},',
        '  pages = {1--6}',
        '}',
        ''
      ].join('\n')
    });
    const before = await listProjectTree(project);
    const s = await openSession(false);
    await s.updateConfig({ trusted: true, engine: 'pdflatex', compileMode: 'manual' });
    await compileAndWait(s);
    const state = await s.getState();
    if (state.compile.status !== 'success') {
      throw new Error(`pdflatex failed: ${state.compile.errorSummary}\n${state.compile.logTail.slice(-2000)}`);
    }
    expect(state.compile.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    expect(state.pdf?.hasSynctex).toBe(true);
    expect(await listProjectTree(project)).toEqual(before);
    const buildDir = s.buildDirFor('main.tex', 'pdflatex');
    const finalLog = await fs.readFile(path.join(buildDir, 'main.log'), 'utf8');
    expect(finalLog).not.toMatch(/Citation .* undefined|There were undefined references/);
    const bbl = await fs.readFile(path.join(buildDir, 'main.bbl'), 'utf8');
    expect(bbl).toContain('\\bibitem{AliORC}');

    const fwd = await s.forwardSync('main.tex', 3, 0);
    expect(fwd).not.toBeNull();
    expect(fwd!.page).toBe(1);
    const rev = await reverseAt(s, fwd!);
    expect(rev?.file).toBe('main.tex');
    expect(Math.abs((rev?.line ?? 0) - 3)).toBeLessThanOrEqual(2);
  }, 120000);
});
