import { assert, mockEditorHost, mockHost, mount, test } from 'orca/testing';
import * as panel from './src/panel.tsx';
import { mergeLatexText } from './src/editor/sync.ts';

test('sidebar offers automatic and pinned roots and scopes configuration changes', async () => {
  const updates = [];
  const state = {
    workspaceId: 'fixture',
    projectName: 'Synthetic',
    mainFile: 'main.tex',
    mainFiles: [{ file: 'main.tex' }],
    outline: [],
    trusted: false,
    config: { main: null, engine: 'pdflatex', compileMode: 'manual' },
    compile: { diagnostics: [], runCount: 0 },
    effective: { command: [] }
  };
  const host = mockHost({
    requests: {
      'texpane.getState': state,
      'texpane.updateConfig': patch => {
        updates.push(patch);
        return { ...state, config: { ...state.config, main: patch.main } };
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    const root = { label: 'Main file' };
    assert.equal(view.valueOf(root), '@auto');
    await view.select(root, 'main.tex');
    await view.select(root, '@auto');
    assert.deepEqual(updates, [
      { workspaceId: 'fixture', main: 'main.tex' },
      { workspaceId: 'fixture', main: null }
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

test('the Orca session merges a concurrent edit before flushing', async () => {
  const host = mockEditorHost({ text: 'first\nsecond' });
  const doc = await globalThis.orca.document.session({ merge: mergeLatexText });
  try {
    doc.change('local\nsecond');
    host.replace('first\nexternal');
    await host.flush();
    assert.equal(host.text, 'local\nexternal');
  } finally {
    doc.dispose();
    host.dispose();
  }
});

test('the diagnostic row sends an exact, workspace-scoped diagnostic location', async () => {
  const calls = [];
  const state = {
    workspaceId: 'synthetic',
    projectName: 'Example',
    mainFile: 'main.tex',
    mainFiles: [{ file: 'main.tex' }],
    outline: [],
    trusted: true,
    config: { main: null, engine: 'pdflatex', compileMode: 'manual' },
    compile: {
      status: 'error',
      errorSummary: 'Failure',
      runCount: 1,
      diagnostics: [{ severity: 'error', message: 'Failure', file: 'main.tex', line: 5 }]
    },
    effective: { command: [] }
  };
  const host = mockHost({
    requests: {
      'texpane.getState': state,
      'texpane.reveal': input => {
        calls.push(input);
        return { ok: true };
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    const group = { label: 'Diagnostics (1)' };
    assert.equal(view.valueOf(group), true);
    await view.toggle(group);
    assert.equal(view.valueOf(group), false);
    await view.toggle(group);
    await view.press({ type: 'ListItem' });
    assert.deepEqual(calls, [{ workspaceId: 'synthetic', file: 'main.tex', line: 5, column: null }]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

test('one project switch controls compilation, with manual start and stop in the header', async () => {
  const calls = [];
  let state = {
    workspaceId: 'example',
    projectName: 'Hidden project name',
    mainFile: 'paper/main.tex',
    mainFiles: [{ file: 'paper/main.tex', title: 'Hidden paper title' }],
    outline: [],
    trusted: false,
    config: { main: 'paper/main.tex', engine: 'pdflatex', compileMode: 'on-save' },
    compile: { diagnostics: [], runCount: 0 }
  };
  const host = mockHost({
    requests: {
      'texpane.getState': () => state,
      'texpane.updateConfig': patch => {
        calls.push(patch);
        state = { ...state, trusted: patch.trusted ?? state.trusted, config: { ...state.config, ...patch } };
        return state;
      },
      'texpane.compile': input => {
        calls.push(['compile', input]);
        return { ...state, compile: { ...state.compile, running: true } };
      },
      'texpane.stop': input => {
        calls.push(['stop', input]);
        return state;
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    assert.equal(view.findAll({ type: 'Switch' }).length, 1);
    assert.equal(view.findAll({ type: 'Select' }).length, 3);
    assert.equal(view.findAll({ type: 'Collapsible' }).length, 3);
    assert.equal(view.find({ type: 'Tree' }), null);
    assert.equal(view.find({ type: 'Button' }), null);
    assert.doesNotMatch(JSON.stringify(view.tree()), /Hidden/);
    await view.toggle({ label: 'Enable compilation' });
    assert.equal(view.valueOf({ label: 'Enable compilation' }), true);
    assert.equal(view.find({ type: 'IconButton' }), null);
    await view.select({ label: 'Engine' }, 'xelatex');
    await view.select({ label: 'When to compile' }, 'manual');
    await view.press({ label: 'Compile' });
    await view.press({ label: 'Stop compilation' });
    await view.toggle({ label: 'Enable compilation' });
    assert.equal(view.find({ type: 'IconButton' }), null);
    assert.deepEqual(calls, [
      { workspaceId: 'example', trusted: true },
      { workspaceId: 'example', engine: 'xelatex' },
      { workspaceId: 'example', compileMode: 'manual' },
      ['compile', { workspaceId: 'example' }],
      ['stop', { workspaceId: 'example' }],
      { workspaceId: 'example', trusted: false }
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

test('outline follows the active file and only navigates on a user action', async () => {
  const jumps = [];
  const state = {
    workspaceId: 'example',
    mainFile: 'main.tex',
    mainFiles: [],
    trusted: false,
    config: { main: null, engine: 'pdflatex', compileMode: 'on-save' },
    compile: { diagnostics: [], runCount: 0 },
    editorLocation: { file: 'one.tex', line: 3 },
    outline: [
      { level: 1, title: 'Chapter', file: 'one.tex', line: 3 },
      { level: 2, title: 'Section', file: 'two.tex', line: 9 }
    ]
  };
  const host = mockHost({
    requests: {
      'texpane.getState': state,
      'texpane.reveal': input => {
        jumps.push(input);
        return { ok: true };
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    const tree = { type: 'Tree' };
    assert.deepEqual(view.expandedOf(tree), ['0']);
    assert.equal(view.valueOf(tree), '0');
    const location = { file: 'two.tex', line: 10 };
    await view.post('texpane.editorLocation', { workspaceId: 'other', ...location });
    assert.equal(view.valueOf(tree), '0');
    await view.post('texpane.editorLocation', { workspaceId: 'example', ...location });
    assert.equal(view.valueOf(tree), '1');
    await view.collapse(tree, '0');
    assert.deepEqual(view.expandedOf(tree), []);
    await view.expand(tree, '0');
    assert.deepEqual(jumps, []);
    await view.selectItem(tree, '0');
    await view.activateItem(tree, '1');
    assert.deepEqual(jumps, [
      { workspaceId: 'example', file: 'one.tex', line: 3, column: null },
      { workspaceId: 'example', file: 'two.tex', line: 9, column: null }
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

async function flush() {
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
}

async function waitFor(check, timeout = 1200) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for condition');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

function wordStats(overrides = {}) {
  const empty = {
    body: { en: 0, zh: 0 },
    abstract: { en: 0, zh: 0 },
    title: { en: 0, zh: 0 },
    headings: { en: 0, zh: 0 },
    captions: { en: 0, zh: 0 },
    tables: { en: 0, zh: 0 },
    footnotes: { en: 0, zh: 0 },
    appendix: { en: 0, zh: 0 },
    citations: { en: 0, zh: 0 },
    references: { en: 0, zh: 0 },
    math: { en: 0, zh: 0 }
  };
  return {
    words: { ...empty, ...(overrides.words ?? {}) },
    inlineMath: 0,
    displayMath: 0,
    figures: 0,
    tables: 0,
    ...overrides,
    ...(overrides.words ? { words: { ...empty, ...overrides.words } } : {})
  };
}

function wordReport(overrides = {}) {
  return {
    stats: wordStats({
      words: {
        body: { en: 900, zh: 20 },
        abstract: { en: 86, zh: 5 },
        citations: { en: 12, zh: 0 },
        references: { en: 40, zh: 10 },
        math: { en: 3, zh: 0 }
      },
      inlineMath: 7,
      displayMath: 4,
      figures: 3,
      tables: 2
    }),
    sections: [
      {
        file: 'main.tex',
        line: 10,
        title: 'Introduction',
        stats: wordStats({ words: { body: { en: 500, zh: 11 } } })
      },
      { file: 'main.tex', line: 42, title: 'Method', stats: wordStats({ words: { body: { en: 400, zh: 9 } } }) }
    ],
    notices: ['No main file; counted from the project root.'],
    texcount: 1234,
    ...overrides
  };
}

function baseState(workspaceId = 'ws1') {
  return {
    workspaceId,
    projectName: 'Synthetic',
    mainFile: 'main.tex',
    mainFiles: [{ file: 'main.tex' }],
    outline: [],
    trusted: false,
    config: { main: null, engine: 'pdflatex', compileMode: 'manual' },
    compile: { diagnostics: [], runCount: 0 },
    effective: { command: [] }
  };
}

test('word count is lazy on first open, filters units, and caches the collapsed summary', async () => {
  const calls = [];
  const host = mockHost({
    requests: {
      'texpane.getState': baseState(),
      'texpane.wordCount': input => {
        calls.push(input);
        return wordReport();
      },
      'texpane.updateConfig': patch => {
        const rest = baseState();
        delete rest.workspaceId;
        return { ...rest, trusted: patch.trusted ?? false, config: { ...rest.config, ...patch } };
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    assert.deepEqual(calls, []);
    const section = { label: 'Word count' };
    await view.toggle(section);
    assert.deepEqual(calls, [{ workspaceId: 'ws1', scope: 'project' }]);
    assert.equal(view.find({ label: 'Word count (986 words · 25 chars)' }), null);
    assert.match(JSON.stringify(view.tree()), /English words/);
    assert.match(JSON.stringify(view.tree()), /Chinese characters/);
    assert.match(JSON.stringify(view.tree()), /Inline math 7/);
    assert.match(JSON.stringify(view.tree()), /Figures 3/);
    assert.match(JSON.stringify(view.tree()), /Tables 2/);
    assert.match(JSON.stringify(view.tree()), /No main file/);

    await view.press({ label: 'Refresh' });
    assert.deepEqual(calls, [
      { workspaceId: 'ws1', scope: 'project' },
      { workspaceId: 'ws1', scope: 'project', refresh: true }
    ]);

    await view.toggle(section);
    assert.ok(view.find({ label: 'Word count (986 words · 25 chars)' }));
    await view.toggle({ label: 'Enable compilation' });
    assert.ok(view.find({ label: 'Word count (986 words · 25 chars)' }));
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

test('word count settings configure scope and categories from cached records', async () => {
  const calls = [];
  const reveals = [];
  const host = mockHost({
    requests: {
      'texpane.getState': baseState(),
      'texpane.wordCount': input => {
        calls.push(input);
        return input.scope === 'file'
          ? wordReport({ sections: [], notices: [], texcount: undefined })
          : wordReport();
      },
      'texpane.reveal': input => {
        reveals.push(input);
        return { ok: true };
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    await view.toggle({ label: 'Word count' });
    await view.press({ label: 'Count settings' });
    assert.equal(view.findAll({ type: 'Checkbox' }).length, 13);
    assert.equal(view.valueOf({ label: 'Body' }), true);
    assert.equal(view.valueOf({ label: 'Abstract' }), true);
    assert.equal(view.valueOf({ label: 'References' }), false);

    await view.toggle({ label: 'References' });
    assert.equal(calls.length, 1);
    let text = JSON.stringify(view.tree());
    assert.match(text, /"1026"/);
    assert.match(text, /"35"/);

    await view.toggle({ label: 'Citations' });
    text = JSON.stringify(view.tree());
    assert.match(text, /Citations 12/);
    assert.equal(calls.length, 1);

    await view.select({ label: 'Count scope' }, 'file');
    assert.deepEqual(calls, [
      { workspaceId: 'ws1', scope: 'project' },
      { workspaceId: 'ws1', scope: 'file' }
    ]);
    assert.equal(view.findAll({ type: 'ListItem' }).length, 0);
    await view.select({ label: 'Count scope' }, 'project');
    assert.equal(view.findAll({ type: 'ListItem' }).length, 2);
    await view.press({ label: 'Introduction' });
    assert.deepEqual(reveals, [{ workspaceId: 'ws1', file: 'main.tex', line: 10, column: null }]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

test('word count guards stale workspace responses and resets on scope changes', async () => {
  const pending = [];
  const states = [baseState('wsA'), baseState('wsB')];
  let stateCalls = 0;
  const host = mockHost({
    requests: {
      'texpane.getState': () => states[Math.min(stateCalls++, states.length - 1)],
      'texpane.wordCount': input => new Promise(resolve => pending.push({ input, resolve }))
    }
  });
  const view = await mount(panel, { host });
  try {
    const opening = view.toggle({ label: 'Word count' });
    await flush();
    assert.deepEqual(
      pending.map(p => p.input),
      [{ workspaceId: 'wsA', scope: 'project' }]
    );
    pending[0].resolve(wordReport({ stats: wordStats({ words: { body: { en: 1, zh: 2 } } }) }));
    await opening;

    // Switching scope drops the cached report and requests the new scope.
    await view.press({ label: 'Count settings' });
    const selecting = view.select({ label: 'Count scope' }, 'file');
    await flush();
    assert.deepEqual(
      pending.map(p => p.input),
      [
        { workspaceId: 'wsA', scope: 'project' },
        { workspaceId: 'wsA', scope: 'file' }
      ]
    );
    pending[1].resolve(wordReport({ stats: wordStats({ words: { body: { en: 3, zh: 4 } } }) }));
    await selecting;
    await view.toggle({ label: 'Word count' });
    assert.ok(view.find({ label: 'Word count (3 words · 4 chars)' }));

    // A workspace switch while the next request is in flight ignores the old response.
    await view.toggle({ label: 'Word count (3 words · 4 chars)' });
    const refreshing = view.press({ label: 'Refresh' });
    await flush();
    assert.deepEqual(pending[2].input, { workspaceId: 'wsA', scope: 'file', refresh: true });
    const changing = view.emit('workspace.changed', { context: { workspaceId: 'wsB' } });
    await flush();
    pending[2].resolve(wordReport({ stats: wordStats({ words: { body: { en: 77, zh: 88 } } }) }));
    await changing;
    await refreshing;
    assert.equal(view.find({ label: 'Word count (77 words · 88 chars)' }), null);
    await new Promise(resolve => setTimeout(resolve, 200));
    await view.settled();
    view.rerender();
    assert.ok(view.find({ label: 'Word count' }));
    const openingB = view.toggle({ label: 'Word count' });
    await flush();
    assert.deepEqual(pending[3].input, { workspaceId: 'wsB', scope: 'file' });
    pending[3].resolve(wordReport({ stats: wordStats({ words: { body: { en: 7, zh: 8 } } }) }));
    await openingB;
    await view.toggle({ label: 'Word count' });
    assert.ok(view.find({ label: 'Word count (7 words · 8 chars)' }));
    assert.deepEqual(view.errors, []);
  } finally {
    view.unmount();
  }
});

test('word count debounces edits and skips hidden panel changes', async () => {
  const calls = [];
  const host = mockHost({
    requests: {
      'texpane.getState': baseState(),
      'texpane.wordCount': input => {
        calls.push(input);
        return wordReport();
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    await view.toggle({ label: 'Word count' });
    await view.press({ label: 'Count settings' });
    await view.select({ label: 'Count scope' }, 'selection');
    calls.length = 0;
    await view.post('texpane.editorLocation', { workspaceId: 'ws1', file: 'main.tex', line: 3 });
    assert.equal(calls.length, 0);
    await waitFor(() => calls.length === 1);
    await view.settled();
    assert.deepEqual(calls, [{ workspaceId: 'ws1', scope: 'selection' }]);
    await view.post('texpane.editorLocation', { workspaceId: 'other', file: 'main.tex', line: 4 });
    assert.equal(calls.length, 1);

    await view.setVisible(false);
    await view.post('texpane.stateChanged', { workspaceId: 'ws1', state: baseState() });
    await view.post('texpane.editorLocation', { workspaceId: 'ws1', file: 'main.tex', line: 5 });
    await new Promise(resolve => setTimeout(resolve, 420));
    assert.equal(calls.length, 1);
    await view.setVisible(true);
    await view.post('texpane.stateChanged', { workspaceId: 'ws1', state: baseState() });
    await waitFor(() => calls.length === 2);
    await view.settled();
    assert.deepEqual(calls.at(-1), { workspaceId: 'ws1', scope: 'selection' });
    assert.equal(
      calls.some(call => call.refresh),
      false
    );
    assert.deepEqual(view.errors, []);
  } finally {
    view.unmount();
  }
});

test('clearing a selection removes the previous tally without showing a failure', async () => {
  let selected = true;
  const host = mockHost({
    requests: {
      'texpane.getState': baseState(),
      'texpane.wordCount': input => {
        if (input.scope === 'selection' && !selected) {
          throw Object.assign(new Error('Select text in the source first.'), { code: 'no_selection' });
        }
        return wordReport();
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    await view.toggle({ label: 'Word count' });
    await view.press({ label: 'Count settings' });
    await view.select({ label: 'Count scope' }, 'selection');
    assert.match(JSON.stringify(view.tree()), /English words/);
    selected = false;
    await view.press({ label: 'Refresh' });
    const tree = JSON.stringify(view.tree());
    assert.match(tree, /Select text in the source first\./);
    assert.doesNotMatch(tree, /Counting failed|English words/);
  } finally {
    view.unmount();
  }
});

test('selection notices follow worker error codes rather than message text', async () => {
  let failure = null;
  const host = mockHost({
    requests: {
      'texpane.getState': baseState(),
      'texpane.wordCount': input => {
        if (input.scope === 'selection' && failure) throw failure;
        return wordReport();
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    await view.toggle({ label: 'Word count' });
    await view.press({ label: 'Count settings' });
    await view.select({ label: 'Count scope' }, 'selection');
    failure = Object.assign(new Error('选区过大，请缩小选区或统计当前文件。'), { code: 'selection_too_large' });
    await view.press({ label: 'Refresh' });
    let tree = JSON.stringify(view.tree());
    assert.match(tree, /The selection is too large\. Narrow it or count the current file\./);
    assert.doesNotMatch(tree, /Counting failed|选区过大/);
    failure = Object.assign(new Error('请先在源码中选中文字。'), { code: 'no_selection' });
    await view.press({ label: 'Refresh' });
    tree = JSON.stringify(view.tree());
    assert.match(tree, /Select text in the source first\./);
    assert.doesNotMatch(tree, /Counting failed/);
  } finally {
    view.unmount();
  }
});

test('a selection error without a structured code is shown as a failure', async () => {
  const host = mockHost({
    requests: {
      'texpane.getState': baseState(),
      'texpane.wordCount': input => {
        if (input.scope === 'selection') throw new Error('请先在源码中选中文字。');
        return wordReport();
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    await view.toggle({ label: 'Word count' });
    await view.press({ label: 'Count settings' });
    await view.select({ label: 'Count scope' }, 'selection');
    const tree = JSON.stringify(view.tree());
    assert.match(tree, /Counting failed/);
    assert.match(tree, /请先在源码中选中文字/);
  } finally {
    view.unmount();
  }
});

test('the panel renders in Simplified Chinese when Orca locale is zh-CN', async () => {
  const calls = [];
  const state = {
    ...baseState('ws1'),
    trusted: true,
    compile: {
      status: 'error',
      errorSummary: 'Failure',
      runCount: 1,
      diagnostics: [{ severity: 'error', message: 'Failure', file: 'main.tex', line: 5 }]
    }
  };
  const host = mockHost({
    requests: {
      'texpane.getState': state,
      'texpane.wordCount': input => {
        calls.push(input);
        return wordReport();
      }
    }
  });
  const view = await mount(panel, { host, locale: 'zh-CN' });
  try {
    assert.ok(view.find({ label: '主文件' }));
    assert.ok(view.find({ label: '编译引擎' }));
    assert.ok(view.find({ label: '编译时机' }));
    assert.ok(view.find({ label: '启用编译' }));
    assert.ok(view.find({ label: '大纲' }));
    assert.ok(view.find({ label: '编译' }));
    assert.ok(view.find({ label: '诊断（1）' }));
    assert.equal(view.find({ label: 'Main file' }), null);
    await view.toggle({ label: '字数统计' });
    await view.press({ label: '统计设置' });
    assert.equal(view.valueOf({ label: '正文' }), true);
    assert.equal(view.valueOf({ label: '摘要' }), true);
    assert.equal(view.valueOf({ label: '参考文献' }), false);
    assert.ok(view.find({ label: '统计范围' }));
    const text = JSON.stringify(view.tree());
    assert.match(text, /英文单词/);
    assert.match(text, /中文字符/);
    assert.match(text, /行内公式 7/);
    assert.match(text, /图 3/);
    assert.match(text, /表 2/);
    await view.toggle({ label: '字数统计' });
    assert.ok(view.find({ label: '字数统计（986 词 · 25 字）' }));
    assert.deepEqual(calls, [{ workspaceId: 'ws1', scope: 'project' }]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});
