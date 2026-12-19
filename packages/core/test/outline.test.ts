import { describe, expect, it } from 'vitest';
import {
  cleanOutlineTitle,
  extractDocumentTitle,
  extractOutlineEvents,
  relativeOutlineLevels,
  scoreMainCandidate,
  stripTexComment
} from '../src/outline.js';

import { buildFileMetadata, buildOutlineFromIndex, ProjectIndex } from '../src/project-index.js';

function outline(files: Record<string, string>, main: string) {
  const index = new ProjectIndex();
  for (const [file, text] of Object.entries(files))
    index.setEntry(file, buildFileMetadata(file, Buffer.from(text), process.cwd()));
  return buildOutlineFromIndex(index, main);
}

describe('outline parsing', () => {
  it('strips comments while respecting escaped percent signs', () => {
    expect(stripTexComment('50\\% done % trailing')).toBe('50\\% done ');
    expect(stripTexComment('100% comment')).toBe('100');
    expect(stripTexComment('no comment')).toBe('no comment');
  });

  it('cleans titles', () => {
    expect(cleanOutlineTitle('A {B} \\label{sec:x} \\protect\\texorpdfstring{X}{Y}')).toBe('A {B} X');
    expect(cleanOutlineTitle('  ')).toBe('(Untitled section)');
  });

  it('parses nested sections, comments and multiline titles', () => {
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
      'sections/impl.tex': '\\section{Implementation}\n\\subsubsection{Details}\n'
    };
    const items = outline(files, 'main.tex');
    expect(items.map(i => [i.level, i.title, i.file, i.line])).toEqual([
      [2, 'Introduction', 'main.tex', 3],
      [3, 'Background and Motivation', 'main.tex', 5],
      [2, 'Implementation', 'sections/impl.tex', 1],
      [4, 'Details', 'sections/impl.tex', 2],
      [2, 'Conclusion', 'main.tex', 8]
    ]);
    expect(relativeOutlineLevels(items).map(i => i.indent)).toEqual([0, 1, 0, 2, 0]);
  });

  it('keeps every line of a wrapped title and the command following it', () => {
    expect(extractOutlineEvents('\\section{One\ntwo\nthree}\\input{next}\\subsection{Four}')).toEqual([
      { kind: 'section', title: 'One two three', line: 1, level: 2 },
      { kind: 'include', target: 'next' },
      { kind: 'section', title: 'Four', line: 3, level: 3 }
    ]);
  });

  it('bounds repeated includes but preserves ordinary repetitions in document order', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 14; i++) files[i + '.tex'] = ('\\input{' + (i + 1) + '}').repeat(2);
    files['14.tex'] = '\\section{Repeated}';
    expect(outline(files, '13.tex').map(item => item.title)).toEqual(['Repeated', 'Repeated']);
    expect(outline(files, '0.tex').length).toBeLessThanOrEqual(4096);
  });

  it('survives include cycles and missing includes', () => {
    const files: Record<string, string> = {
      'a.tex': '\\section{A}\\input{b}\\input{missing}',
      'b.tex': '\\section{B}\\input{a}'
    };
    const items = outline(files, 'a.tex');
    expect(items.map(i => i.title)).toEqual(['A', 'B']);
  });
});

describe('main detection', () => {
  it('scores main candidates', () => {
    expect(scoreMainCandidate('main.tex', 'text only')).toBe(-1);
    expect(scoreMainCandidate('main.tex', '\\documentclass{article}\\begin{document}')).toBeGreaterThan(
      scoreMainCandidate('sections/part.tex', '\\documentclass{article}\\begin{document}')
    );
    expect(scoreMainCandidate('sections/x.tex', '\\documentclass{article}')).toBeLessThan(
      scoreMainCandidate('main.tex', '\\documentclass{article}')
    );
    expect(
      scoreMainCandidate('paper.tex', '\\documentclass{article}\\begin{document}\\input{a}\\input{b}')
    ).toBeGreaterThan(scoreMainCandidate('other.tex', '\\documentclass{article}\\begin{document}'));
  });

  it('ignores commented-out document classes and includes when scoring mains', () => {
    expect(scoreMainCandidate('part.tex', '% \\documentclass{article}\n\\section{Part}')).toBe(-1);
    expect(scoreMainCandidate('part.tex', '%\\documentclass{article}\n\\section{Part}')).toBe(-1);
    expect(scoreMainCandidate('part.tex', '\\\\% \\documentclass{article}')).toBe(-1);
    // An escaped percent sign does not start a comment, so the document class stays visible.
    expect(scoreMainCandidate('part.tex', '50\\% \\documentclass{article}')).toBeGreaterThan(0);
    expect(scoreMainCandidate('part.tex', '\\\\\\% \\documentclass{article}')).toBeGreaterThan(0);
    const plain = scoreMainCandidate(
      'paper.tex',
      '\\documentclass{article}\n\\begin{document}\n\\input{real}\n\\end{document}'
    );
    const commented = scoreMainCandidate(
      'paper.tex',
      '\\documentclass{article}\n\\begin{document}\n% \\input{fake}\n\\end{document}'
    );
    expect(commented).toBeLessThan(plain);
  });

  it('extracts document titles', () => {
    expect(extractDocumentTitle('\\title{A {Nested} Title}\\begin{document}')).toBe('A {Nested} Title');
    expect(extractDocumentTitle('\\title{\\bfseries Example}')).toBe('Example');
    expect(extractDocumentTitle('no title')).toBeNull();
  });
});
