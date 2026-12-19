import { describe, expect, it } from 'vitest';
import type { MainCandidate, OutlineItem, ProjectConfig, ProjectSelection } from '@texpane/core';
import { panelMessages } from '../../plugin/src/panel-messages.js';
import type { PluginState } from '../../plugin/src/protocol.js';
import {
  acceptsEditorLocation,
  currentSection,
  directoryLabel,
  isSelectionChangeError,
  mainFileTree,
  mainMenu,
  mainOptions,
  outlineTree,
  projectView
} from '../../plugin/src/sidebar-model.js';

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
  it('lists only real candidate paths with basenames when they are unique', () => {
    const options = mainOptions(
      state({
        mainFile: 'chapters/intro.tex',
        mainFiles: [candidate('main.tex', 'Paper'), candidate('chapters/intro.tex')]
      })
    );
    expect(options).toEqual([
      { value: 'main.tex', label: 'main.tex' },
      { value: 'chapters/intro.tex', label: 'intro.tex' }
    ]);
    expect(options.every(o => !('title' in o) && !o.value.startsWith('@'))).toBe(true);
  });

  it('offers one option for a single main file', () => {
    expect(mainOptions(state({ mainFile: 'main.tex', mainFiles: [candidate('main.tex')] }))).toEqual([
      { value: 'main.tex', label: 'main.tex' }
    ]);
  });

  it('disambiguates duplicate basenames with their relative paths', () => {
    const options = mainOptions(
      state({
        mainFile: 'a/main.tex',
        mainFiles: [candidate('a/main.tex'), candidate('b/main.tex'), candidate('c/unique.tex')]
      })
    );
    expect(options).toEqual([
      { value: 'a/main.tex', label: 'a/main.tex' },
      { value: 'b/main.tex', label: 'b/main.tex' },
      { value: 'c/unique.tex', label: 'unique.tex' }
    ]);
  });

  it('keeps the effective main file reachable but never a stale configured path', () => {
    const effective = mainOptions(state({ mainFile: 'other.tex', mainFiles: [candidate('main.tex')] }));
    expect(effective.map(o => o.value)).toEqual(['main.tex', 'other.tex']);
    const stale = mainOptions(
      state({ mainFile: 'main.tex', mainFiles: [candidate('main.tex')], config: { ...config, main: 'gone.tex' } })
    );
    expect(stale.map(o => o.value)).toEqual(['main.tex']);
  });

  it('does not duplicate the effective main file when it is already a candidate', () => {
    const options = mainOptions(
      state({
        mainFile: 'main.tex',
        mainFiles: [candidate('main.tex')],
        config: { ...config, main: 'main.tex' }
      })
    );
    expect(options).toHaveLength(1);
  });

  it('is empty without candidates', () => {
    expect(mainOptions(state({}))).toEqual([]);
  });
});

const en = panelMessages('en');
const zh = panelMessages('zh-CN');

describe('main file picker', () => {
  it('always offers browsing after detected files and restores automatic selection only for overrides', () => {
    expect(mainMenu(state({}), en)).toEqual([{ value: 'browse', label: 'Choose another .tex file…' }]);
    const detected = { mainFile: 'paper.tex', mainFiles: [candidate('paper.tex'), candidate('talk.tex')] };
    expect(mainMenu(state(detected), en).map(o => o.value)).toEqual(['paper.tex', 'talk.tex', 'browse']);
    const stale = state({ ...detected, config: { ...config, main: 'missing.tex' } });
    expect(mainMenu(stale, zh).map(o => o.label)).toEqual([
      'paper.tex',
      'talk.tex',
      '选择其他 .tex 文件…',
      '恢复自动选择'
    ]);
  });

  it('groups by relative directory and keeps exact file keys, including deep paths and duplicate basenames', () => {
    const deep = 'a/b/c/d/e/main.tex';
    expect(mainFileTree(['main.tex', 'a/main.tex', 'a/main.tex', deep])).toEqual([
      { key: 'main.tex', label: 'main.tex', icon: 'file-text' },
      {
        key: 'a/',
        label: 'a',
        icon: 'folder',
        children: [
          { key: 'a/main.tex', label: 'main.tex', icon: 'file-text' },
          {
            key: 'a/b/',
            label: 'b',
            icon: 'folder',
            children: [
              {
                key: 'a/b/c/d/e/',
                label: 'c/d/e',
                icon: 'folder',
                children: [{ key: deep, label: 'main.tex', icon: 'file-text' }]
              }
            ]
          }
        ]
      }
    ]);
  });
});

function selection(partial: Partial<ProjectSelection>): ProjectSelection {
  return { directory: null, projects: [], folders: ['.'], generation: 1, truncated: false, ...partial };
}

describe('sidebar project view', () => {
  it('hides the selector for a unique root project', () => {
    expect(projectView(selection({ directory: '.', projects: ['.'] }), en)).toEqual({ kind: 'hidden' });
  });

  it('hides the selector for a single nested or manually selected project', () => {
    expect(projectView(selection({ directory: 'papers/a', projects: ['papers/a'] }), en)).toEqual({
      kind: 'hidden'
    });
    expect(projectView(selection({ directory: 'notes', projects: [] }), zh)).toEqual({ kind: 'hidden' });
  });

  it('offers a dropdown for several projects with the root first and localized', () => {
    const view = projectView(selection({ directory: 'b', projects: ['b', '.', 'a'] }), zh);
    expect(view).toEqual({
      kind: 'select',
      options: [
        { value: '.', label: '工作区根目录' },
        { value: 'a', label: 'a' },
        { value: 'b', label: 'b' }
      ],
      value: 'b'
    });
  });

  it('keeps a manually chosen folder selectable next to detected projects', () => {
    const view = projectView(selection({ directory: 'notes', projects: ['a', 'b'] }), en);
    expect(view.kind === 'select' && view.options.map(o => o.value)).toEqual(['a', 'b', 'notes']);
    expect(view.kind === 'select' && view.value).toBe('notes');
  });

  it('starts unselected: no value, even for one detected project', () => {
    expect(projectView(selection({ directory: null, projects: ['a', 'b'] }), en)).toMatchObject({
      kind: 'select',
      value: ''
    });
    expect(projectView(selection({ directory: null, projects: ['.'] }), en)).toEqual({
      kind: 'select',
      options: [{ value: '.', label: 'Workspace root' }],
      value: ''
    });
  });

  it('reports an empty workspace without detected projects or selection', () => {
    expect(projectView(selection({}), en)).toEqual({ kind: 'empty' });
  });

  it('keeps labels unique when a real folder reads like the localized root', () => {
    const view = projectView(selection({ directory: '.', projects: ['.', 'Workspace root'] }), en);
    expect(view.kind === 'select' && view.options.map(o => o.label)).toEqual([
      'Workspace root',
      './Workspace root'
    ]);
    expect(directoryLabel('.', en)).toBe('Workspace root');
    expect(directoryLabel('src', en)).toBe('src');
  });
});

describe('editor location scoping', () => {
  const event = { workspaceId: 'ws', generation: 4 };

  it('accepts only the exact workspace and selected project generation', () => {
    expect(acceptsEditorLocation(event, 'ws', 4)).toBe(true);
    expect(acceptsEditorLocation(event, 'ws', 5)).toBe(false);
    expect(acceptsEditorLocation(event, 'other', 4)).toBe(false);
  });

  it('rejects events without a generation and any event while no project is selected', () => {
    expect(acceptsEditorLocation({ workspaceId: 'ws' }, 'ws', 4)).toBe(false);
    expect(acceptsEditorLocation({ workspaceId: 'ws', generation: '4' }, 'ws', 4)).toBe(false);
    expect(acceptsEditorLocation(event, 'ws', null)).toBe(false);
    expect(acceptsEditorLocation(event, null, 4)).toBe(false);
  });
});

describe('selection change errors', () => {
  it('recognizes only stale or missing project selections', () => {
    for (const code of ['stale_selection', 'stale_generation', 'no_project']) {
      expect(isSelectionChangeError(Object.assign(new Error('x'), { code }))).toBe(true);
    }
    for (const code of ['unreachable', 'invalid_params', undefined]) {
      expect(isSelectionChangeError(Object.assign(new Error('x'), { code }))).toBe(false);
    }
    expect(isSelectionChangeError(null)).toBe(false);
    expect(isSelectionChangeError('stale_selection')).toBe(false);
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
