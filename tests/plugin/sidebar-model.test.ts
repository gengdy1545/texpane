import { describe, expect, it } from 'vitest';
import type { MainCandidate, OutlineItem, ProjectConfig } from '@texpane/core';
import { currentSection, mainOptions, outlineTree } from '../../plugin/src/sidebar-model.js';
import type { PluginState } from '../../plugin/src/protocol.js';

const config: ProjectConfig = { main: null, engine: 'pdflatex', compileMode: 'on-save', trusted: false };

function candidate(file: string, title: string | null = null): MainCandidate {
  return { file, score: 1, title };
}

function state(
  partial: Partial<Pick<PluginState, 'mainFile' | 'mainFiles' | 'config'>>
): Pick<PluginState, 'mainFile' | 'mainFiles' | 'config'> {
  return {
    mainFile: partial.mainFile ?? null,
    mainFiles: partial.mainFiles ?? [],
    config: partial.config ?? config
  };
}

function item(level: number, title: string, file = 'main.tex', line = 1): OutlineItem {
  return { level, title, file, line };
}

describe('sidebar main options', () => {
  it('offers auto first and basenames for unique candidates', () => {
    const options = mainOptions(
      state({
        mainFile: 'chapters/intro.tex',
        mainFiles: [candidate('main.tex', 'Paper'), candidate('chapters/intro.tex')]
      })
    );
    expect(options).toEqual([
      { value: '@auto', label: 'intro.tex' },
      { value: 'main.tex', label: 'main.tex' },
      { value: 'chapters/intro.tex', label: 'Pin as intro.tex' }
    ]);
    expect(options.every(o => !('title' in o))).toBe(true);
  });

  it('omits the detected filename from the auto option when pinned', () => {
    const options = mainOptions(
      state({
        mainFile: 'a/main.tex',
        mainFiles: [candidate('a/main.tex')],
        config: { ...config, main: 'a/main.tex' }
      })
    );
    expect(options[0]).toEqual({ value: '@auto', label: 'Auto-detect' });
  });

  it('uses relative paths when basenames collide', () => {
    const options = mainOptions(
      state({
        mainFile: 'a/main.tex',
        mainFiles: [candidate('a/main.tex'), candidate('b/main.tex'), candidate('c/unique.tex')]
      })
    );
    expect(options).toEqual([
      { value: '@auto', label: 'a/main.tex' },
      { value: 'a/main.tex', label: 'Pin as a/main.tex' },
      { value: 'b/main.tex', label: 'b/main.tex' },
      { value: 'c/unique.tex', label: 'unique.tex' }
    ]);
  });

  it('keeps a pinned path reachable when it is not a candidate', () => {
    const options = mainOptions(
      state({
        mainFile: 'other.tex',
        mainFiles: [candidate('main.tex')],
        config: { ...config, main: 'other.tex' }
      })
    );
    expect(options.map(o => o.value)).toEqual(['@auto', 'main.tex', 'other.tex']);
    expect(options[2]).toEqual({ value: 'other.tex', label: 'other.tex' });
  });

  it('does not duplicate a pinned path that is already a candidate', () => {
    const options = mainOptions(
      state({
        mainFile: 'main.tex',
        mainFiles: [candidate('main.tex')],
        config: { ...config, main: 'main.tex' }
      })
    );
    expect(options).toHaveLength(2);
  });

  it('handles an empty state', () => {
    expect(mainOptions(state({}))).toEqual([{ value: '@auto', label: 'Auto-detect' }]);
  });

  it('uses Simplified Chinese labels for Chinese locales', () => {
    const options = mainOptions(
      state({
        mainFile: 'chapters/intro.tex',
        mainFiles: [candidate('main.tex'), candidate('chapters/intro.tex')]
      }),
      'zh-CN'
    );
    expect(options).toEqual([
      { value: '@auto', label: 'intro.tex' },
      { value: 'main.tex', label: 'main.tex' },
      { value: 'chapters/intro.tex', label: '固定为 intro.tex' }
    ]);
    expect(mainOptions(state({}), 'zh-CN')).toEqual([{ value: '@auto', label: '自动识别' }]);
  });

  it('defaults to English for absent or unsupported locales', () => {
    expect(mainOptions(state({}), undefined)).toEqual([{ value: '@auto', label: 'Auto-detect' }]);
    expect(mainOptions(state({}), 'en-US')).toEqual([{ value: '@auto', label: 'Auto-detect' }]);
    expect(mainOptions(state({}), 'fr-FR')).toEqual([{ value: '@auto', label: 'Auto-detect' }]);
  });

  it('uses relative labels for a pinned path that collides with a candidate basename', () => {
    const options = mainOptions(
      state({
        mainFile: 'a/main.tex',
        mainFiles: [candidate('a/main.tex')],
        config: { ...config, main: 'b/main.tex' }
      })
    );
    expect(options.slice(1)).toEqual([
      { value: 'a/main.tex', label: 'a/main.tex' },
      { value: 'b/main.tex', label: 'b/main.tex' }
    ]);
  });
});

describe('sidebar outline tree', () => {
  it('nests by levels in document order using index keys', () => {
    const tree = outlineTree([
      item(1, 'Chapter'),
      item(2, 'Section'),
      item(3, 'Subsection'),
      item(2, 'Section 2'),
      item(1, 'Chapter 2')
    ]);
    expect(tree).toEqual([
      {
        key: '0',
        label: 'Chapter',
        children: [
          { key: '1', label: 'Section', children: [{ key: '2', label: 'Subsection' }] },
          { key: '3', label: 'Section 2' }
        ]
      },
      { key: '4', label: 'Chapter 2' }
    ]);
  });

  it('attaches skipped levels under the nearest shallower heading', () => {
    const tree = outlineTree([item(0, 'Part'), item(3, 'Deep'), item(4, 'Deeper'), item(2, 'Mid')]);
    expect(tree).toEqual([
      {
        key: '0',
        label: 'Part',
        children: [
          {
            key: '1',
            label: 'Deep',
            children: [{ key: '2', label: 'Deeper' }]
          },
          { key: '3', label: 'Mid' }
        ]
      }
    ]);
  });

  it('treats an initial deep heading as a root without numbering labels', () => {
    const tree = outlineTree([item(3, 'First'), item(4, 'Child')]);
    expect(tree).toEqual([{ key: '0', label: 'First', children: [{ key: '1', label: 'Child' }] }]);
  });

  it('handles empty input and single items', () => {
    expect(outlineTree([])).toEqual([]);
    expect(outlineTree([item(2, 'Only')])).toEqual([{ key: '0', label: 'Only' }]);
  });
});

describe('sidebar current section', () => {
  const items: OutlineItem[] = [
    item(1, 'A', 'main.tex', 10),
    item(2, 'A1', 'main.tex', 20),
    item(1, 'B', 'main.tex', 40),
    item(2, 'X', 'sub/ch.tex', 5),
    item(3, 'Y', 'sub/ch.tex', 30),
    item(1, 'C', 'main.tex', 60)
  ];

  it('returns the nearest preceding heading in the requested file', () => {
    expect(currentSection(items, 'main.tex', 10)).toBe('0');
    expect(currentSection(items, 'main.tex', 19)).toBe('0');
    expect(currentSection(items, 'main.tex', 20)).toBe('1');
    expect(currentSection(items, 'main.tex', 45)).toBe('2');
    expect(currentSection(items, 'main.tex', 999)).toBe('5');
  });

  it('handles the same file appearing in several included sections', () => {
    const repeated: OutlineItem[] = [
      item(1, 'One', 'main.tex', 1),
      item(2, 'Shared first', 'shared.tex', 3),
      item(1, 'Two', 'main.tex', 5),
      item(2, 'Shared second', 'shared.tex', 8),
      item(2, 'Shared third', 'shared.tex', 20)
    ];
    expect(currentSection(repeated, 'shared.tex', 4)).toBe('1');
    expect(currentSection(repeated, 'shared.tex', 9)).toBe('3');
    expect(currentSection(repeated, 'shared.tex', 25)).toBe('4');
    expect(currentSection(repeated, 'shared.tex', 2)).toBeUndefined();
    expect(currentSection(repeated, 'main.tex', 4)).toBe('0');
  });

  it('returns undefined for unknown files, before any heading, and empty input', () => {
    expect(currentSection(items, 'missing.tex', 100)).toBeUndefined();
    expect(currentSection(items, 'main.tex', 9)).toBeUndefined();
    expect(currentSection([], 'main.tex', 1)).toBeUndefined();
  });

  it('keys match outlineTree keys', () => {
    const tree = outlineTree(items);
    const flat = (nodes: ReturnType<typeof outlineTree>): string[] =>
      nodes.flatMap(n => [n.key, ...flat(n.children ?? [])]);
    expect(flat(tree)).toEqual(items.map((_, index) => String(index)));
    expect(currentSection(items, 'sub/ch.tex', 30)).toBe('4');
  });
});
