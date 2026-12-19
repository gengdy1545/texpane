import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/paths.js';
import { ProjectIndex, buildFileMetadata, buildOutlineFromIndex } from '../src/project-index.js';
import { ProjectSession } from '../src/project-session.js';
import { makeTempDir, removeDir, sleep, waitFor, writeText } from '../../../tests/helpers/fs.js';

let tmp: string;
let root: string;
let stateDir: string;

function normalizedHash(content: string): string {
  return sha256Hex(Buffer.from(content.replace(/\r\n/g, '\n'), 'utf8'));
}

function rawHash(content: string): string {
  return sha256Hex(Buffer.from(content, 'utf8'));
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
      '\\end{document}'
    ].join('\n'),
    'sections/a.tex': '\\section{Part A}\nOriginal text.\n',
    'alt.tex': '\\documentclass{article}\n\\begin{document}\n\\section{Alt}\nAlternate\n\\end{document}\n',
    'README.md': 'not source'
  };
  for (const [rel, content] of Object.entries({ ...defaults, ...files })) {
    await writeText(root, rel, content);
  }
}

async function openSession(): Promise<ProjectSession> {
  return ProjectSession.open({ root, stateDir, watch: false });
}

function projectReadSpy(reads: string[], realRoot: string): ReturnType<typeof vi.spyOn> {
  const original = fs.readFile;
  return vi.spyOn(fs, 'readFile').mockImplementation((async (p: unknown, ...rest: unknown[]) => {
    if (typeof p === 'string' && p.startsWith(realRoot + path.sep)) reads.push(p);
    return (original as (...args: unknown[]) => Promise<unknown>)(p, ...rest);
  }) as typeof fs.readFile);
}

beforeEach(async () => {
  tmp = await makeTempDir();
  await setUpProject();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeDir(tmp);
});

describe('ProjectIndex', () => {
  it('indexes bounded metadata and finds duplicate .tex paths by CRLF-normalized hash', async () => {
    const lf = '\\section{One}\ntext\n';
    const crlf = '\\section{One}\r\ntext\r\n';
    const index = new ProjectIndex();
    index.setEntry('a.tex', buildFileMetadata('a.tex', Buffer.from(crlf, 'utf8'), tmp));
    index.setEntry('dir/b.tex', buildFileMetadata('dir/b.tex', Buffer.from(lf, 'utf8'), tmp));
    index.setEntry('notes.bib', buildFileMetadata('notes.bib', Buffer.from(lf, 'utf8'), tmp));
    index.setEntry('plain.tex', buildFileMetadata('plain.tex', Buffer.from('other', 'utf8'), tmp));
    const hash = normalizedHash(lf);
    expect(index.findTexCandidates(hash)).toEqual(['a.tex', 'dir/b.tex']);
    expect(index.findTexCandidates(normalizedHash('other'))).toEqual(['plain.tex']);
    expect(index.findTexCandidates('missing')).toEqual([]);
    // Bounded metadata never carries source text.
    expect(JSON.stringify(index.get('a.tex'))).not.toContain('\\section{One}');

    // Dirty entries are omitted conservatively until their update completes.
    index.markDirty('a.tex');
    expect(index.findTexCandidates(hash)).toEqual(['dir/b.tex']);
    index.clearDirty('a.tex');
    expect(index.findTexCandidates(hash)).toEqual(['a.tex', 'dir/b.tex']);

    // A full scan reset hides stale matches while in flight.
    index.beginReset();
    expect(index.findTexCandidates(hash)).toEqual([]);
    index.endReset();

    // Reset replaces entries and rebuilds the reverse map.
    index.reset(new Map([['c.tex', buildFileMetadata('c.tex', Buffer.from(lf, 'utf8'), tmp)]]));
    expect(index.findTexCandidates(hash)).toEqual(['c.tex']);
    expect(index.paths()).toEqual(['c.tex']);
  });

  it('assembles outlines from metadata without disk reads, matching include and comment rules', async () => {
    const files: Record<string, string> = {
      'main.tex': [
        '\\documentclass{article}',
        '\\begin{document}',
        '\\section{Introduction}',
        '% \\subsection{Commented Out}',
        '\\subsection{Background',
        '  and Motivation}',
        '\\input{sections/impl}',
        '\\section*{Conclusion}',
        '\\end{document}'
      ].join('\n'),
      'sections/impl.tex': '\\section{Implementation}\n\\input{../main}\n\\subsubsection{Details}\n'
    };
    const index = new ProjectIndex();
    for (const [rel, content] of Object.entries(files)) {
      index.setEntry(rel, buildFileMetadata(rel, Buffer.from(content, 'utf8'), tmp));
    }
    const outline = buildOutlineFromIndex(index, 'main.tex');
    expect(outline.map(o => [o.level, o.title, o.file, o.line])).toEqual([
      [2, 'Introduction', 'main.tex', 3],
      [3, 'Background and Motivation', 'main.tex', 5],
      [2, 'Implementation', 'sections/impl.tex', 1],
      [4, 'Details', 'sections/impl.tex', 3],
      [2, 'Conclusion', 'main.tex', 8]
    ]);
  });
});

describe('ProjectSession incremental index', () => {
  it('exposes findTexCandidates with CRLF normalization, duplicates, security and edit updates', async () => {
    const shared = '\\section{Shared}\nBody\n';
    await setUpProject({
      'copies/one.tex': shared.replace(/\n/g, '\r\n'),
      'copies/two.tex': shared,
      'private/hidden.tex': shared,
      'resources/checkout/.git': 'gitdir: /tmp/example',
      'resources/checkout/nested.tex': shared,
      'notes.bib': shared
    });
    const session = await openSession();
    try {
      const hash = normalizedHash(shared);
      expect(session.findTexCandidates(hash)).toEqual(['copies/one.tex', 'copies/two.tex']);
      expect(session.findTexCandidates(hash)).not.toContain('private/hidden.tex');
      expect(session.findTexCandidates(hash)).not.toContain('resources/checkout/nested.tex');
      expect(session.findTexCandidates(hash)).not.toContain('notes.bib');

      // Saving an allowed .tex file updates the index without a full rescan.
      await session.saveFile('sections/a.tex', shared, rawHash('\\section{Part A}\nOriginal text.\n'));
      expect(session.findTexCandidates(hash)).toEqual(['copies/one.tex', 'copies/two.tex', 'sections/a.tex']);

      // Changing a file removes its old hash match and adds the new one.
      const updated = '\\section{Updated}\r\nBody\r\n';
      const previousRaw = rawHash(shared);
      await session.saveFile('sections/a.tex', updated, previousRaw);
      expect(session.findTexCandidates(hash)).toEqual(['copies/one.tex', 'copies/two.tex']);
      expect(session.findTexCandidates(normalizedHash(updated))).toEqual(['sections/a.tex']);

      // A manual refresh keeps the complete result.
      await session.refreshDerived();
      expect(session.findTexCandidates(normalizedHash(updated))).toEqual(['sections/a.tex']);
      expect(session.getState().outline.map(o => o.title)).toEqual(['Intro', 'Updated']);
    } finally {
      await session.close();
    }
  });

  it('avoids full project reads for config changes and redundant outline reads, and updates incrementally', async () => {
    const reads: string[] = [];
    const realRoot = await fs.realpath(root);
    const spy = projectReadSpy(reads, realRoot);
    const session = await openSession();
    try {
      // Initial discovery reads each allowed source file once (outline uses cached metadata).
      expect(reads.length).toBe(3);
      expect([...new Set(reads)].length).toBe(3);
      const state = session.getState();
      expect(state.outline.map(o => o.title)).toEqual(['Intro', 'Part A']);
      expect(state.sourceFiles).toEqual(['alt.tex', 'main.tex', 'sections/a.tex']);

      // Config-only change: no project file reads, outline still recomputed from the index.
      reads.length = 0;
      await session.updateConfig({ main: 'alt.tex', engine: 'xelatex', trusted: true, compileMode: 'manual' });
      expect(reads).toEqual([]);
      expect(session.getState().mainFile).toBe('alt.tex');
      expect(session.getState().outline.map(o => o.title)).toEqual(['Alt']);

      // Check the same file before and after staging, without rescanning unrelated sources.
      reads.length = 0;
      const oldContent = '\\section{Part A}\nOriginal text.\n';
      await session.saveFile('sections/a.tex', '\\section{Part A}\nSaved text.\n', rawHash(oldContent));
      expect(reads).toEqual([path.join(realRoot, 'sections/a.tex'), path.join(realRoot, 'sections/a.tex')]);

      // Watched external edit: one read for change detection, incremental index update after.
      reads.length = 0;
      const external = '\\documentclass{article}\n\\begin{document}\n\\section{Alt}\nWatched\n\\end{document}\n';
      await writeText(root, 'alt.tex', external);
      const watcher = session as unknown as {
        handleFsEvent(file: string, kind: 'change' | 'unlink'): Promise<void>;
      };
      await watcher.handleFsEvent(path.join(realRoot, 'alt.tex'), 'change');
      await waitFor(() => session.findTexCandidates(normalizedHash(external)).includes('alt.tex'), 2000);
      expect(reads).toEqual([path.join(realRoot, 'alt.tex')]);
      expect(session.getState().outline.map(o => o.title)).toEqual(['Alt']);

      // Manual refresh remains complete.
      reads.length = 0;
      await session.refreshDerived();
      expect([...reads].sort()).toEqual([
        path.join(realRoot, 'alt.tex'),
        path.join(realRoot, 'main.tex'),
        path.join(realRoot, 'sections/a.tex')
      ]);
    } finally {
      await session.close();
      spy.mockRestore();
    }
  });

  it('treats in-flight saves as dirty and exposes no stale hash after completion', async () => {
    const session = await openSession();
    const realRoot = await fs.realpath(root);
    const originalRead = fs.readFile;
    const oldContent = '\\section{Part A}\nOriginal text.\n';
    const newContent = '\\section{Part A}\nIn flight text.\n';
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let intercepted = false;
    const spy = vi.spyOn(fs, 'readFile').mockImplementation((async (p: unknown, ...rest: unknown[]) => {
      if (!intercepted && typeof p === 'string' && p === path.join(realRoot, 'sections/a.tex')) {
        intercepted = true;
        await gate;
      }
      return (originalRead as (...args: unknown[]) => Promise<unknown>)(p, ...rest);
    }) as typeof fs.readFile);
    try {
      const save = session.saveFile('sections/a.tex', newContent, rawHash(oldContent));
      await waitFor(() => intercepted, 2000);
      // While the save is in flight the old hash must not be reported for this path.
      expect(session.findTexCandidates(normalizedHash(oldContent))).not.toContain('sections/a.tex');
      release();
      await save;
      spy.mockRestore();
      expect(session.findTexCandidates(normalizedHash(newContent))).toEqual(['sections/a.tex']);
      expect(session.findTexCandidates(normalizedHash(oldContent))).not.toContain('sections/a.tex');
    } finally {
      spy.mockRestore();
      await session.close();
    }
  });

  it('handles simultaneous save, config update and manual reset without stale results', async () => {
    const session = await openSession();
    const realRoot = await fs.realpath(root);
    try {
      const oldContent = '\\section{Part A}\nOriginal text.\n';
      const newContent = '\\section{Part A}\nConcurrent edit.\n';
      const altContent =
        '\\documentclass{article}\n\\begin{document}\n\\section{Alt}\nAlternate\n\\end{document}\n';
      const results = await Promise.all([
        session.saveFile('sections/a.tex', newContent, rawHash(oldContent)),
        session.updateConfig({ main: 'alt.tex', engine: 'xelatex', trusted: true, compileMode: 'manual' }),
        session.refreshDerived()
      ]);
      expect(results[0].content).toBe(newContent);
      const state = session.getState();
      expect(state.mainFile).toBe('alt.tex');
      expect(state.mainSource).toBe('pinned');
      expect(state.config.engine).toBe('xelatex');
      expect(state.sourceFiles).toEqual(['alt.tex', 'main.tex', 'sections/a.tex']);
      expect(state.outline.map(o => o.title)).toEqual(['Alt']);
      expect(session.findTexCandidates(normalizedHash(newContent))).toEqual(['sections/a.tex']);
      expect(session.findTexCandidates(normalizedHash(oldContent))).not.toContain('sections/a.tex');

      // A watched change racing with a full reset converges on the latest content.
      const watchedAlt = altContent.replace('Alternate', 'Watched race');
      await writeText(root, 'alt.tex', watchedAlt);
      const watcher = session as unknown as {
        handleFsEvent(file: string, kind: 'change' | 'unlink'): Promise<void>;
      };
      const handling = watcher.handleFsEvent(path.join(realRoot, 'alt.tex'), 'change');
      await Promise.all([handling, session.refreshDerived()]);
      await sleep(200);
      expect(session.findTexCandidates(normalizedHash(watchedAlt))).toEqual(['alt.tex']);
      expect(session.findTexCandidates(normalizedHash(altContent))).not.toContain('alt.tex');
      expect(session.getState().outline.map(o => o.title)).toEqual(['Alt']);

      // Deletion followed by a reset removes the path and its candidates.
      const extra = '\\section{Extra}\nTemporary\n';
      await writeText(root, 'extra.tex', extra);
      await session.refreshDerived();
      expect(session.findTexCandidates(normalizedHash(extra))).toEqual(['extra.tex']);
      await fs.rm(path.join(root, 'extra.tex'));
      await Promise.all([
        watcher.handleFsEvent(path.join(realRoot, 'extra.tex'), 'unlink'),
        session.refreshDerived()
      ]);
      await sleep(200);
      expect(session.getState().sourceFiles).not.toContain('extra.tex');
      expect(session.findTexCandidates(normalizedHash(extra))).toEqual([]);
    } finally {
      await session.close();
    }
  });
});
