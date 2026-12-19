import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir, removeDir, writeText } from '../../../tests/helpers/fs.js';
import { ProjectSession } from '../src/project-session.js';
import { ProjectWordCounter } from '../src/word-count.js';

let tmp: string;
let root: string;
let session: ProjectSession;
let counter: ProjectWordCounter;

async function open(source: string) {
  await writeText(
    root,
    'main.tex',
    '\\documentclass{article}\n\\begin{document}\n' + source + '\n\\end{document}'
  );
  session = await ProjectSession.open({ root, stateDir: path.join(tmp, 'state'), watch: false });
  counter = new ProjectWordCounter(session);
}

beforeEach(async () => {
  tmp = await makeTempDir();
  root = path.join(tmp, 'project');
  await fs.mkdir(root);
});
afterEach(async () => {
  await session?.close();
  await removeDir(tmp);
});

describe('saved-source word counts', () => {
  it('uses the build root before the including directory for outline and counts', async () => {
    await writeText(root, 'sections/a.tex', '\\input{item}');
    await writeText(root, 'sections/item.tex', '\\section{Nested}\nWrong chapter.');
    await writeText(root, 'item.tex', '\\section{Root}\nCorrect.');
    await open('\\input{sections/a}');
    expect(session.getState().outline.map(s => s.file)).toEqual(['item.tex']);
    const report = await counter.count();
    expect(report.sections.map(s => s.file)).toEqual(['item.tex']);
    expect(report.stats.words.body.en).toBe(1);
  });

  it('follows includes in order, assigns sections to their source lines and tracks changed content', async () => {
    await writeText(root, 'sections/a.tex', '\\section{First}\nOne two 中文.\n\\input{nested}');
    await writeText(root, 'sections/nested.tex', 'Three.');
    await writeText(root, 'b.tex', '\\section{Second}\nFour.');
    await writeText(root, 'unused.tex', 'Ignore this entire file.');
    await open('\\input{sections/a}\n\\include{b}\n\\appendix\n\\section{Extra}\nSupplement text.');
    const first = await counter.count();
    expect(first.notices).toEqual([]);
    expect(first.stats.words.body).toEqual({ en: 4, zh: 2 });
    expect(first.stats.words.appendix.en).toBe(2);
    expect(first.sections.map(s => [s.file, s.line, s.title, s.stats.words.body.en])).toEqual([
      ['sections/a.tex', 1, 'First', 3],
      ['b.tex', 1, 'Second', 1],
      ['main.tex', 6, 'Extra', 0]
    ]);
    expect((await counter.count('sections/a.tex')).stats.words.body.en).toBe(2);
    await writeText(root, 'sections/nested.tex', 'Three more words.');
    expect((await counter.count()).stats.words.body.en).toBe(6);
    expect((await counter.count()).stats.words.appendix.en).toBe(2);
  });

  it('limits recursive and unsafe inputs and refuses to read unreferenced bibliography databases', async () => {
    await writeText(root, 'loop.tex', 'Safe.\\input{main}');
    await writeText(root, 'all.bib', '@book{x, title={Not cited}}');
    await writeText(tmp, 'outside.tex', 'Private and unrelated.');
    await fs.symlink(path.join(tmp, 'outside.tex'), path.join(root, 'escape.tex'));
    await open('\\input{loop}\n\\input{../outside}\n\\input{escape}\n\\bibliography{all}');
    const result = await counter.count();
    expect(result.notices.join(' ')).toMatch(/circular/);
    expect(result.notices.join(' ')).toMatch(/references/);
    expect(result.stats.words.body.en).toBe(1);
    expect(result.stats.words.references.en).toBe(0);
    await expect(counter.count('../outside.tex')).rejects.toThrow();
    await expect(counter.count('all.bib')).rejects.toThrow();
  });

  it('counts a matching BibTeX result only while it is current and actually requested', async () => {
    await open('Some prose.\\bibliography{myrefs}');
    const state = session.getState();
    state.pdf = {
      rev: 'one',
      mainFile: 'main.tex',
      engine: state.config.engine,
      builtAt: Date.now(),
      hasSynctex: false,
      stale: false,
      url: ''
    };
    const getState = vi.spyOn(session, 'getState').mockReturnValue(state);
    try {
      const buildDir = session.buildDirFor(state.mainFile!, state.config.engine);
      await fs.mkdir(buildDir, { recursive: true });
      const file = path.join(buildDir, 'main.bbl');
      await fs.writeFile(
        file,
        '\\begin{thebibliography}{1}\n\\bibitem{x} Two words 中文.\n\\end{thebibliography}'
      );
      expect((await counter.count()).stats.words.references).toEqual({ en: 2, zh: 2 });
      state.pdf.stale = true;
      expect((await counter.count()).stats.words.references.en).toBe(0);
      state.pdf.stale = false;
      await writeText(root, 'main.tex', 'Body. % \\bibliography{myrefs}\n\\verb|\\printbibliography|');
      const result = await counter.count();
      expect(result.stats.words.references.en).toBe(0);
      expect(result.notices).toEqual([]);
    } finally {
      getState.mockRestore();
    }
  });

  it('executes an optional TeXcount reference only after trust and reuses matching results', async () => {
    await writeText(root, 'child.tex', 'world.');
    await open('Hello \\input{child}\n%TC:incbib');
    const bin = path.join(tmp, 'bin');
    await fs.mkdir(bin);
    const oldPath = process.env.PATH;
    const marker = path.join(bin, 'calls');
    try {
      await fs.writeFile(path.join(bin, 'texcount'), '#!/bin/sh\ncat > input.tex\necho run >> calls\nprintf 2\n', {
        mode: 0o755
      });
      process.env.PATH = bin + path.delimiter + oldPath;
      expect((await counter.count()).texcount).toBeUndefined();
      await expect(fs.stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
      await session.updateConfig({ trusted: true, compileMode: 'manual' });
      expect((await counter.count()).texcount).toBe(2);
      expect((await counter.count()).texcount).toBe(2);
      expect((await fs.readFile(marker, 'utf8')).trim()).toBe('run');
      const source = await fs.readFile(path.join(bin, 'input.tex'), 'utf8');
      expect(source).toMatch(/Hello\s+world\.\s+%\s+\\end\{document\}/);
      expect(source).not.toContain('\\input{child}');
      expect(source).not.toContain('TC:incbib');
      await session.updateConfig({ trusted: false });
      expect((await counter.count()).texcount).toBeUndefined();
    } finally {
      process.env.PATH = oldPath;
    }
  });
});
