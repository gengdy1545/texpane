import { describe, expect, it } from 'vitest';
import { parseWordEvents } from '../src/word-parser.js';
import type { CountEvent, WordStats } from '../src/word-count-types.js';

function statsEvents(events: CountEvent[]): WordStats[] {
  return events.filter((e): e is { kind: 'stats'; stats: WordStats } => e.kind === 'stats').map(e => e.stats);
}

function onlyStats(events: CountEvent[]): WordStats {
  const stats = statsEvents(events);
  expect(stats).toHaveLength(1);
  return stats[0];
}

function summary(events: CountEvent[]): unknown[] {
  return events.map(e => {
    if (e.kind === 'stats') {
      const words: Record<string, { en: number; zh: number }> = {};
      for (const [key, tally] of Object.entries(e.stats.words)) {
        if (tally.en !== 0 || tally.zh !== 0) words[key] = { ...tally };
      }
      return {
        kind: 'stats',
        words,
        inlineMath: e.stats.inlineMath,
        displayMath: e.stats.displayMath,
        figures: e.stats.figures,
        tables: e.stats.tables
      };
    }
    return e.kind === 'include' ? { kind: e.kind, path: e.path } : e;
  });
}

describe('word parser: text counting', () => {
  it('counts Han characters separately and handles hyphens, apostrophes and numbers', () => {
    const events = parseWordEvents(
      [
        "The state-of-the-art model don't count 2024 or 3.14, but GPT-4 does.",
        '中文测试。',
        'See \\cite{alpha,beta} and \\ref{sec:x}.'
      ].join('\n'),
      { fragment: true }
    );
    const s = onlyStats(events);
    expect(s.words.body).toEqual({ en: 11, zh: 4 });
    expect(s.words.citations).toEqual({ en: 2, zh: 0 });
  });

  it('counts Han and English adjacent in one token stream', () => {
    const s = onlyStats(parseWordEvents('Hello世界2024年', { fragment: true }));
    expect(s.words.body).toEqual({ en: 1, zh: 3 });
  });

  it('handles escaped symbols and formatting commands without losing prose', () => {
    const s = onlyStats(parseWordEvents('50\\% of \\{x\\} and \\textbf{bold} \\emph{text}', { fragment: true }));
    // 50 is not a word; of, x, and, bold, text
    expect(s.words.body).toEqual({ en: 5, zh: 0 });
  });

  it('counts accents as part of the same word', () => {
    const s = onlyStats(parseWordEvents('caf\\\'e and na\\"{i}ve', { fragment: true }));
    expect(s.words.body).toEqual({ en: 3, zh: 0 });
  });

  it('counts inline and display math as one unit per expression', () => {
    const s = onlyStats(
      parseWordEvents(
        [
          'Inline \\(a+b\\) and \\[c=d\\] and $$e=f$$ and $g$ and',
          '\\begin{align*}',
          'x &= y',
          '\\end{align*}'
        ].join('\n'),
        { fragment: true }
      )
    );
    expect(s.inlineMath).toBe(2);
    expect(s.displayMath).toBe(3);
    expect(s.words.math).toEqual({ en: 5, zh: 0 });
    expect(s.words.body).toEqual({ en: 5, zh: 0 });
  });
});

describe('word parser: document structure', () => {
  const doc = [
    '\\documentclass{article}',
    '\\usepackage{amsmath}',
    '\\author{Alice}',
    '\\title{A Short {Title} with \\LaTeX{} and 中文}',
    '\\begin{document}',
    '\\begin{abstract}',
    'This abstract has five words.',
    '\\end{abstract}',
    '\\section{Introduction}',
    'Body text here.',
    '\\input{sections/impl}',
    '\\section*{Method}',
    '\\label{sec:method}',
    'We use $x+y$ and',
    '\\begin{equation}',
    'a=b',
    '\\end{equation}',
    'as shown in \\cref{eq:one}.',
    '\\appendix',
    '\\section{Extra}',
    'After appendix words.',
    '\\end{document}'
  ].join('\n');

  it('emits chunks in document order with headings, includes, appendix and line numbers', () => {
    const events = parseWordEvents(doc);
    expect(summary(events)).toEqual([
      {
        kind: 'stats',
        words: { title: { en: 6, zh: 2 }, abstract: { en: 5, zh: 0 } },
        inlineMath: 0,
        displayMath: 0,
        figures: 0,
        tables: 0
      },
      { kind: 'heading', title: 'Introduction', line: 9 },
      {
        kind: 'stats',
        words: { body: { en: 3, zh: 0 }, headings: { en: 1, zh: 0 } },
        inlineMath: 0,
        displayMath: 0,
        figures: 0,
        tables: 0
      },
      { kind: 'include', path: 'sections/impl' },
      { kind: 'heading', title: 'Method', line: 12 },
      {
        kind: 'stats',
        words: {
          body: { en: 6, zh: 0 },
          headings: { en: 1, zh: 0 },
          citations: { en: 1, zh: 0 },
          math: { en: 2, zh: 0 }
        },
        inlineMath: 1,
        displayMath: 1,
        figures: 0,
        tables: 0
      },
      { kind: 'appendix' },
      { kind: 'heading', title: 'Extra', line: 20 },
      {
        kind: 'stats',
        words: { body: { en: 3, zh: 0 }, headings: { en: 1, zh: 0 } },
        inlineMath: 0,
        displayMath: 0,
        figures: 0,
        tables: 0
      }
    ]);
  });

  it('splits chunks at includes and headings without emitting per-word events', () => {
    const events = parseWordEvents('Alpha.\n\\input{one}\nBeta.\n\\section{Next}\nGamma.', {
      fragment: true
    });
    expect(summary(events)).toEqual([
      {
        kind: 'stats',
        words: { body: { en: 1, zh: 0 } },
        inlineMath: 0,
        displayMath: 0,
        figures: 0,
        tables: 0
      },
      { kind: 'include', path: 'one' },
      {
        kind: 'stats',
        words: { body: { en: 1, zh: 0 } },
        inlineMath: 0,
        displayMath: 0,
        figures: 0,
        tables: 0
      },
      { kind: 'heading', title: 'Next', line: 4 },
      {
        kind: 'stats',
        words: { body: { en: 1, zh: 0 }, headings: { en: 1, zh: 0 } },
        inlineMath: 0,
        displayMath: 0,
        figures: 0,
        tables: 0
      }
    ]);
  });

  it('ignores preamble boilerplate and comments but keeps the title', () => {
    const events = parseWordEvents(
      [
        '\\documentclass{article}',
        '\\newcommand{\\foo}{bar baz}',
        '\\author{Alice Smith}',
        '\\title{Only Title}',
        '\\begin{document}',
        '% comment words are ignored',
        'Real text.',
        '\\end{document}'
      ].join('\n')
    );
    const s = onlyStats(events);
    expect(s.words.title).toEqual({ en: 2, zh: 0 });
    expect(s.words.body).toEqual({ en: 2, zh: 0 });
  });

  it('cleans heading titles, skips optional short titles and handles nested braces', () => {
    const events = parseWordEvents('\\section[Short]{Long \\textbf{Title}\n with {nested {braces}}}', {
      fragment: true
    });
    const heading = events.find(e => e.kind === 'heading');
    expect(heading).toEqual({
      kind: 'heading',
      title: 'Long Title with nested braces',
      line: 1
    });
    const s = onlyStats(events);
    expect(s.words.headings).toEqual({ en: 5, zh: 0 });
  });

  it('emits a notice for a non-literal include and does not emit an include event', () => {
    const events = parseWordEvents('\\input{\\figdir/plot}', { fragment: true });
    expect(events.some(e => e.kind === 'include')).toBe(false);
    expect(events.some(e => e.kind === 'notice')).toBe(true);
  });
});

describe('word parser: captions, floats, notes, references, verbatim', () => {
  it('classifies captions, table text, footnotes, figures and references', () => {
    const events = parseWordEvents(
      [
        '\\section{Results}',
        '\\begin{figure}[htbp]',
        '\\includegraphics[width=\\linewidth]{plot.pdf}',
        'Stray figure words',
        '\\caption{Figure caption has four words.}',
        '\\end{figure}',
        '\\begin{table}[t]',
        '\\caption{Table caption two}',
        '\\begin{tabular}{ll}',
        'Alpha & beta 123 \\\\',
        '\\end{tabular}',
        '\\end{table}',
        '\\footnote{Footnote text here.}',
        '\\begin{thebibliography}{9}',
        '\\bibitem{ref1} Smith and Jones. A paper title.',
        '\\end{thebibliography}'
      ].join('\n'),
      { fragment: true }
    );
    const s = onlyStats(events);
    expect(s.words.headings).toEqual({ en: 1, zh: 0 });
    expect(s.words.captions).toEqual({ en: 8, zh: 0 });
    expect(s.words.tables).toEqual({ en: 2, zh: 0 });
    expect(s.words.footnotes).toEqual({ en: 3, zh: 0 });
    expect(s.words.references).toEqual({ en: 6, zh: 0 });
    expect(s.words.body).toEqual({ en: 0, zh: 0 });
    expect(s.figures).toBe(1);
    expect(s.tables).toBe(1);
  });

  it('treats a bibliography fragment as references when the option is set', () => {
    const bbl = [
      '\\begin{thebibliography}{1}',
      '\\bibitem{a} Author One and Author Two. Title of Paper. 2020.',
      '\\end{thebibliography}'
    ].join('\n');
    const s = onlyStats(parseWordEvents(bbl, { bibliography: true }));
    expect(s.words.references).toEqual({ en: 8, zh: 0 });
  });

  it('ignores verbatim, code, definitions, comment environments and TC:ignore regions', () => {
    const events = parseWordEvents(
      [
        '\\section{Code}',
        '\\newcommand{\\foo}[1]{ignored words}',
        '\\def\\bar#1{more ignored}',
        '\\begin{verbatim}',
        'not counted at all',
        '\\end{verbatim}',
        '\\begin{lstlisting}[language=Python]',
        'def f(): return 1',
        '\\end{lstlisting}',
        '% a comment with many words',
        'Kept text % trailing comment words',
        '\\begin{comment}',
        'hidden environment words',
        '\\end{comment}',
        '%TC:ignore',
        'Ignored by directive words.',
        '\\section{Not a heading}',
        '%TC:endignore',
        'Final words.'
      ].join('\n'),
      { fragment: true }
    );
    expect(events.filter(e => e.kind === 'heading')).toHaveLength(1);
    const s = onlyStats(events);
    expect(s.words.headings).toEqual({ en: 1, zh: 0 });
    expect(s.words.body).toEqual({ en: 4, zh: 0 });
  });

  it('stays bounded on deeply nested environments', () => {
    const depth = 300;
    const text = '\\begin{center}'.repeat(depth) + 'deep words' + '\\end{center}'.repeat(depth);
    let events: CountEvent[] = [];
    expect(() => {
      events = parseWordEvents(text, { fragment: true });
    }).not.toThrow();
    expect(events.some(e => e.kind === 'notice')).toBe(true);
  });

  it('does not throw on unclosed environments, groups or math', () => {
    for (const text of ['\\begin{itemize} words', '\\section{Unclosed', '$x+y', '\\begin{table}']) {
      expect(() => parseWordEvents(text, { fragment: true })).not.toThrow();
    }
  });
});

describe('word parser: drawing exclusion and reference prose', () => {
  it('ignores tikzpicture drawing source, path expressions and node labels but keeps captions', () => {
    const events = parseWordEvents(
      [
        '\\begin{figure}[t]',
        '\\begin{tikzpicture}[x=1.54cm,y=1.7cm]',
        '\\draw[gray!20,step=1] (0,-1) grid (8,1);',
        '\\draw[->] (0,-1.15) -- (0,1.25) node[left] {$x/A$};',
        '\\foreach \\t in {0,2,4,6,8}',
        '  \\node[below,gray] at (\\t,-1.05) {\\t};',
        '\\node[wave] at (2.7,1.38) {无阻尼振动};',
        '\\end{tikzpicture}',
        '\\caption{Measured curves over time.}',
        '\\end{figure}',
        'Stray \\tikz \\draw (0,0) -- (1,1) node {ignored}; text.'
      ].join('\n'),
      { fragment: true }
    );
    const s = onlyStats(events);
    expect(s.words.body).toEqual({ en: 2, zh: 0 });
    expect(s.words.captions).toEqual({ en: 4, zh: 0 });
    expect(s.words.math).toEqual({ en: 0, zh: 0 });
    expect(s.figures).toBe(1);
  });

  it('keeps prose after a braced path from the url package', () => {
    const stats = onlyStats(parseWordEvents('See \\path{src/main.tex} for details. 更多说明。'));
    expect(stats.words.body).toEqual({ en: 4, zh: 4 });
  });

  it('counts bibliography prose as English words and Han characters, not entries or keys', () => {
    const bbl = [
      '\\begin{thebibliography}{99}',
      '\\bibitem{zh1} 张三 and Alice. 一个标题 with English words. 2024.',
      '\\bibitem[Label]{en2} Smith, J. Another paper title.',
      '\\end{thebibliography}'
    ].join('\n');
    const s = onlyStats(parseWordEvents(bbl, { fragment: true }));
    expect(s.words.references).toEqual({ en: 10, zh: 6 });
    expect(s.words.citations).toEqual({ en: 0, zh: 0 });
    expect(s.words.body).toEqual({ en: 0, zh: 0 });
  });
});
