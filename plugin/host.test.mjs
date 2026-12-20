import { assert, mockEditorHost, mockHost, mount, test } from 'orca/testing';
import * as panel from './dist/panel.mjs';
import { mergeLatexText } from './src/editor/sync.ts';

function selection(overrides = {}) {
  return {
    directory: '.',
    projects: ['.'],
    folders: [],
    generation: 1,
    truncated: false,
    ...overrides
  };
}

function baseState(workspaceId = 'ws1', overrides = {}) {
  return {
    workspaceId,
    projectName: 'Synthetic',
    mainFile: 'main.tex',
    mainFiles: [{ file: 'main.tex' }],
    outline: [],
    trusted: false,
    config: { main: null, engine: 'pdflatex', compileMode: 'manual' },
    compile: { diagnostics: [], runCount: 0 },
    effective: { command: [] },
    selection: selection(),
    ...overrides
  };
}

function collectNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) collectNodes(child, predicate, out);
  return out;
}

function selectNode(view, label) {
  const matches = collectNodes(view.tree(), node => node.type === 'Select' && node.props?.label === label);
  assert.equal(matches.length, 1, `expected one Select labelled ${label}`);
  return matches[0];
}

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

test('a hidden mount does no work and restores only layout until focus is confirmed', async () => {
  let reads = 0;
  const host = mockHost({
    results: {
      'workspace.readContext': () => ({ workspaceId: 'ws1', branch: 'main', displayName: 'Local', terminals: [] })
    },
    requests: {
      'texpane.remoteStatus': () => {
        reads++;
        return {
          target: 'local',
          phase: 'idle',
          localState: baseState('ws1', {
            outline: [{ level: 1, title: 'Private chapter', file: 'main.tex', line: 1 }]
          })
        };
      }
    }
  });
  const first = await mount(panel, { host });
  await first.toggle({ label: 'Outline' });
  const persisted = first.persisted;
  assert.doesNotMatch(JSON.stringify(persisted), /ws1|main\.tex|Private chapter|trusted|targetToken/);
  await first.unmount();
  const view = await mount(panel, { host, persisted, visible: false });
  try {
    assert.equal(reads, 1);
    const row = selectNode(view, 'Main file');
    assert.equal(row.props.disabled, true);
    assert.doesNotMatch(JSON.stringify(view.tree()), /main\.tex|Private chapter/);
    await view.setVisible(true);
    await view.settled();
    assert.equal(reads, 2);
    assert.equal(selectNode(view, 'Main file').props.value, 'main.tex');
    assert.equal(view.valueOf({ label: 'Outline' }), false);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('returning from local to SSH restores disclosure choices without a blank read or a second state RPC', async () => {
  let focus = 'remote';
  let extraReads = 0;
  const host = mockHost({
    requests: {
      'texpane.remoteStatus': () => {
        const state = baseState(focus, {
          outline: [{ level: 1, title: focus + ' heading', file: 'main.tex', line: 1 }],
          compile: { diagnostics: [{ severity: 'warning', message: focus + ' warning' }], runCount: 1 }
        });
        return focus === 'remote'
          ? {
              target: 'remote',
              phase: 'connected',
              environment: 'Build box',
              canDisconnect: true,
              targetToken: 'opaque',
              focusedWorkspaceId: focus,
              remoteState: state
            }
          : { target: 'local', phase: 'idle', focusedWorkspaceId: focus, localState: state };
      },
      'texpane.getState': () => {
        extraReads++;
        return baseState(focus);
      },
      'texpane.wordCount': () => wordReport()
    }
  });
  const view = await mount(panel, { host });
  const go = async id => {
    focus = id;
    await view.emit('workspace.changed', {
      context: { workspaceId: id, branch: 'main', displayName: id, terminals: [] }
    });
    await view.settled();
  };
  try {
    await view.toggle({ label: 'Outline' });
    await view.toggle({ label: 'Word count' });
    await view.toggle({ label: 'Diagnostics (1)' });
    await view.post('texpane.stateChanged', {
      workspaceId: 'remote',
      state: baseState('remote', {
        mainFile: 'paper.tex',
        compile: { diagnostics: [{ severity: 'warning', message: 'remote warning' }], runCount: 1 }
      })
    });
    assert.equal(selectNode(view, 'Main file').props.value, 'paper.tex');
    await go('local');
    assert.doesNotMatch(JSON.stringify(view.tree()), /Build box|remote heading|remote warning/);
    assert.equal(view.valueOf({ label: 'Outline' }), true);
    assert.equal(view.valueOf({ label: 'Word count' }), false);
    assert.equal(view.valueOf({ label: 'Diagnostics (1)' }), false);
    await go('remote');
    assert.match(JSON.stringify(view.tree()), /Build box/);
    assert.equal(view.valueOf({ label: 'Outline' }), false);
    assert.equal(view.valueOf({ label: 'Word count' }), true);
    assert.equal(view.valueOf({ label: 'Diagnostics (1)' }), true);
    assert.equal(extraReads, 0);
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
});

test('a local panel remount takes one snapshot, then applies matching state events without a second read', async () => {
  let reads = 0;
  let snapshots = 0;
  let focusReads = 0;
  const host = mockHost({
    results: {
      'workspace.readContext': () => {
        focusReads++;
        return { workspaceId: 'ws1', branch: 'main', displayName: 'Local', terminals: [] };
      }
    },
    requests: {
      'texpane.remoteStatus': input => {
        assert.deepEqual(input, { includeLocalState: true });
        snapshots++;
        return { target: 'local', phase: 'idle', localState: baseState() };
      },
      'texpane.getState': () => {
        reads++;
        return baseState();
      }
    }
  });
  for (let i = 1; i <= 2; ++i) {
    const view = await mount(panel, { host });
    try {
      assert.equal(snapshots, i);
      assert.equal(selectNode(view, 'Main file').props.value, 'main.tex');
      await view.setVisible(false);
      await view.settled();
      await view.setVisible(true);
      await view.settled();
      assert.equal(focusReads, i);
      assert.equal(snapshots, i);
      const state = baseState('ws1', {
        outline: [{ level: 1, title: 'Fresh outline', file: 'main.tex', line: 1 }]
      });
      await view.post('texpane.stateChanged', { workspaceId: 'other', state });
      assert.doesNotMatch(JSON.stringify(view.tree()), /Fresh outline/);
      await view.post('texpane.stateChanged', { workspaceId: 'ws1', state });
      await view.settled();
      assert.match(JSON.stringify(view.tree()), /Fresh outline/);
      assert.equal(reads, 0);
      assert.deepEqual(view.errors, []);
    } finally {
      await view.unmount();
    }
  }
});

test('a sole root project hides the project picker, offers the sole main file and browsing, and rescans', async () => {
  const refreshInputs = [];
  const host = mockHost({
    requests: {
      'texpane.getState': baseState(),
      'texpane.refresh': input => {
        refreshInputs.push(input);
        return baseState();
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    assert.equal(view.find({ type: 'Select', label: 'Project' }), null);
    assert.equal(view.find({ label: 'Workspace' }), null);
    const main = selectNode(view, 'Main file');
    assert.equal(main.props.value, 'main.tex');
    assert.deepEqual(main.props.options, [
      { value: 'main.tex', label: 'main.tex' },
      { value: 'browse', label: 'Choose another .tex file…' }
    ]);
    assert.equal(view.find({ type: 'Button', text: 'Change' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Other folder…' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Choose folder' }), null);
    assert.equal(view.findAll({ label: 'Scan again' }).length, 1);

    await view.press({ label: 'Scan again' });
    assert.deepEqual(refreshInputs, [{ workspaceId: 'ws1' }]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('multiple main files are disambiguated without duplicates and configuration carries the generation', async () => {
  const updates = [];
  const host = mockHost({
    requests: {
      'texpane.getState': baseState('ws1', {
        mainFile: 'paper/main.tex',
        mainFiles: [
          { file: 'main.tex' },
          { file: 'paper/main.tex' },
          { file: 'main.tex' },
          { file: 'thesis/main.tex' }
        ],
        selection: selection({ generation: 7 })
      }),
      'texpane.updateConfig': input => {
        updates.push(input);
        return baseState('ws1', {
          mainFile: input.main ?? 'paper/main.tex',
          mainFiles: [{ file: 'main.tex' }, { file: 'paper/main.tex' }, { file: 'thesis/main.tex' }],
          selection: selection({ generation: 7 })
        });
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    const main = selectNode(view, 'Main file');
    assert.equal(main.props.value, 'paper/main.tex');
    assert.deepEqual(main.props.options, [
      { value: 'main.tex', label: 'main.tex' },
      { value: 'paper/main.tex', label: 'paper/main.tex' },
      { value: 'thesis/main.tex', label: 'thesis/main.tex' },
      { value: 'browse', label: 'Choose another .tex file…' }
    ]);

    await view.select({ label: 'Main file' }, 'thesis/main.tex');
    assert.deepEqual(updates, [{ workspaceId: 'ws1', main: 'thesis/main.tex', generation: 7 }]);
    assert.deepEqual(
      selectNode(view, 'Main file').props.options.map(option => option.value),
      ['main.tex', 'paper/main.tex', 'thesis/main.tex', 'browse']
    );
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('a project without detected mains browses one page at a time and can return to automatic selection', async () => {
  const scope = { workspaceId: 'ws1', generation: 7 };
  let state = baseState('ws1', {
    mainFiles: [],
    mainFile: null,
    selection: selection({ generation: 7 })
  });
  const pages = [];
  const updates = [];
  const host = mockHost({
    requests: {
      'texpane.getState': () => state,
      'texpane.listMainFiles': input => {
        pages.push(input);
        return input.offset === 0
          ? { files: ['draft.tex', 'old.tex'], nextOffset: 2 }
          : { files: ['sub/report.tex'], nextOffset: null };
      },
      'texpane.updateConfig': input => {
        updates.push(input);
        state = { ...state, mainFile: input.main, config: { ...state.config, main: input.main } };
        return state;
      }
    }
  });
  const view = await mount(panel, { host });
  const main = { label: 'Main file' };
  const tree = { label: 'Project .tex files' };
  try {
    assert.deepEqual(pages, []);
    assert.equal(view.valueOf(main), '');
    await view.select(main, 'browse');
    await waitFor(() => view.find(tree));
    await view.selectItem(tree, 'draft.tex');
    await view.press({ text: 'Next' });
    assert.doesNotMatch(JSON.stringify(view.tree()), /draft\.tex/);
    assert.ok(view.find({ text: 'Use this file' }).disabled);
    await view.press({ text: 'Previous' });
    await view.press({ text: 'Next' });
    assert.deepEqual(
      pages,
      [0, 2, 0, 2].map(offset => ({ ...scope, offset }))
    );
    await view.expand(tree, 'sub/');
    await view.selectItem(tree, 'sub/');
    assert.ok(view.find({ text: 'Use this file' }).disabled);
    await view.selectItem(tree, 'sub/report.tex');
    assert.deepEqual(updates, []);
    await view.press({ text: 'Use this file' });
    assert.equal(view.find(tree), null);
    assert.equal(view.valueOf(main), 'sub/report.tex');
    assert.equal(selectNode(view, 'Main file').props.options.at(-1).label, 'Restore automatic selection');
    await view.select(main, 'automatic');
    assert.deepEqual(updates, [
      { ...scope, main: 'sub/report.tex' },
      { ...scope, main: null }
    ]);
    assert.equal(view.valueOf({ label: 'Enable compilation' }), false);
    assert.deepEqual(
      selectNode(view, 'Main file').props.options.map(option => option.value),
      ['browse']
    );
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('picker cancellation, project changes and unmount discard late pages', async () => {
  const pending = [];
  const updates = [];
  const state = directory =>
    baseState('ws1', {
      selection: selection({ projects: ['a', 'b'], directory, generation: directory === 'a' ? 1 : 2 })
    });
  const host = mockHost({
    requests: {
      'texpane.getState': state('a'),
      'texpane.listMainFiles': () => new Promise(resolve => pending.push(resolve)),
      'texpane.selectProject': () => state('b'),
      'texpane.updateConfig': input => updates.push(input)
    }
  });
  const view = await mount(panel, { host });
  const browse = () => view.select({ label: 'Main file' }, 'browse');
  const late = { files: ['obsolete.tex'], nextOffset: null };
  const actions = [];
  try {
    actions.push(browse());
    await waitFor(() => pending.length === 1);
    actions.push(view.press({ text: 'Cancel' }));
    await flush();
    actions.push(browse());
    await waitFor(() => pending.length === 2);
    pending[0](late);
    await flush();
    assert.doesNotMatch(JSON.stringify(view.tree()), /obsolete/);
    assert.ok(view.find({ label: 'Loading files…' }));
    actions.push(view.select({ label: 'Project' }, 'b'));
    await waitFor(() => view.valueOf({ label: 'Project' }) === 'b');
    pending[1](late);
    await flush();
    assert.equal(view.valueOf({ label: 'Project' }), 'b');
    assert.equal(view.find({ label: 'Project .tex files' }), null);
    assert.equal(view.find({ label: 'Loading files…' }), null);
    actions.push(browse());
    await waitFor(() => pending.length === 3);
  } finally {
    const unmount = view.unmount();
    await flush();
    pending.forEach(resolve => resolve(late));
    await unmount;
    await Promise.all(actions);
    await flush();
  }
  assert.equal(pending.length, 3);
  assert.deepEqual(updates, []);
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.warnings, []);
});

test('a stale listing refreshes the generation and drops the old file picker', async () => {
  let generation = 1;
  const requests = [];
  const host = mockHost({
    requests: {
      'texpane.getState': () => baseState('ws1', { selection: selection({ generation }) }),
      'texpane.listMainFiles': input => {
        requests.push(input);
        if (input.generation === 1) {
          generation++;
          throw Object.assign(new Error('old listing'), { code: 'stale_selection' });
        }
        return { files: ['new.tex'], nextOffset: null };
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    await view.select({ label: 'Main file' }, 'browse');
    assert.equal(view.find({ text: 'Cancel' }), null);
    assert.doesNotMatch(JSON.stringify(view.tree()), /old listing|Could not load project files/);
    await view.select({ label: 'Main file' }, 'browse');
    assert.ok(view.find({ label: 'Project .tex files' }));
    assert.deepEqual(requests, [
      { workspaceId: 'ws1', generation: 1, offset: 0 },
      { workspaceId: 'ws1', generation: 2, offset: 0 }
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('main picker rejects non-advancing pages, retries privately and handles an empty project', async () => {
  let calls = 0;
  const host = mockHost({
    requests: {
      'texpane.getState': baseState(),
      'texpane.listMainFiles': () => {
        calls++;
        if (calls === 1) return { files: ['draft.tex'], nextOffset: 0 };
        if (calls === 2) throw new Error('/private/path');
        return { files: [], nextOffset: null };
      }
    }
  });
  const view = await mount(panel, { host, locale: 'zh-CN' });
  try {
    await view.select({ label: '主文件' }, 'browse');
    assert.ok(view.find({ text: '无法读取项目文件。' }));
    await view.press({ text: '重试' });
    assert.doesNotMatch(JSON.stringify(view.tree()), /private/);
    await view.press({ text: '重试' });
    assert.ok(view.find({ text: '此项目中未找到 .tex 文件。' }));
    assert.equal(view.find({ text: '使用此文件' }), null);
    await view.press({ text: '取消' });
    assert.equal(view.valueOf({ label: '主文件' }), 'main.tex');
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('multiple projects choose a visual relative directory and send the observed generation', async () => {
  const selections = [];
  const states = [
    baseState('ws1', {
      mainFile: null,
      mainFiles: [],
      selection: selection({
        directory: null,
        projects: ['papers/paper', 'papers/thesis'],
        folders: ['.', 'papers'],
        generation: 3
      })
    }),
    baseState('ws1', {
      mainFile: 'main.tex',
      outline: [{ level: 1, title: 'Thesis outline', file: 'main.tex', line: 1 }],
      selection: selection({
        directory: 'papers/thesis',
        projects: ['papers/paper', 'papers/thesis'],
        folders: ['.', 'papers'],
        generation: 4
      })
    }),
    baseState('ws1', {
      mainFile: 'main.tex',
      outline: [{ level: 1, title: 'Paper outline', file: 'main.tex', line: 1 }],
      selection: selection({
        directory: 'papers/paper',
        projects: ['papers/paper', 'papers/thesis'],
        folders: ['.', 'papers'],
        generation: 5
      })
    })
  ];
  let stateIndex = 0;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        const state = states[Math.min(stateIndex, states.length - 1)];
        stateIndex++;
        return state;
      },
      'texpane.selectProject': async input => {
        selections.push(input);
        await flush();
        return states[Math.min(selections.length, states.length - 1)];
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    assert.equal(view.find({ label: 'Workspace' }), null);
    let project = selectNode(view, 'Project');
    assert.equal(project.props.value, '');
    assert.deepEqual(project.props.options, [
      { value: 'papers/paper', label: 'papers/paper' },
      { value: 'papers/thesis', label: 'papers/thesis' }
    ]);
    assert.deepEqual(
      collectNodes(view.tree(), node => node.type === 'Select').map(node => node.props.label),
      ['Project']
    );

    await view.select({ label: 'Project' }, 'papers/thesis');
    await waitFor(() => view.find({ label: 'Outline' }));
    assert.deepEqual(selections, [{ workspaceId: 'ws1', directory: 'papers/thesis', generation: 3 }]);
    project = selectNode(view, 'Project');
    assert.equal(project.props.value, 'papers/thesis');
    assert.deepEqual(
      project.props.options.map(option => option.label),
      ['papers/paper', 'papers/thesis']
    );

    await view.select({ label: 'Project' }, 'papers/paper');
    await waitFor(() => view.find({ label: 'Outline' }));
    assert.deepEqual(selections, [
      { workspaceId: 'ws1', directory: 'papers/thesis', generation: 3 },
      { workspaceId: 'ws1', directory: 'papers/paper', generation: 4 }
    ]);
    assert.equal(selectNode(view, 'Project').props.value, 'papers/paper');
    assert.match(JSON.stringify(view.tree()), /Paper outline/);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('a root plus appendix selection offers project choices without an inert folder action', async () => {
  const host = mockHost({
    requests: {
      'texpane.getState': baseState('ws1', {
        selection: selection({
          directory: '.',
          projects: ['.', 'appendix'],
          folders: [],
          generation: 2
        })
      })
    }
  });
  const view = await mount(panel, { host });
  try {
    const project = selectNode(view, 'Project');
    assert.equal(project.props.value, '.');
    assert.deepEqual(project.props.options, [
      { value: '.', label: 'Workspace root' },
      { value: 'appendix', label: 'appendix' }
    ]);
    assert.equal(view.find({ type: 'Button', text: 'Change' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Other folder…' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Choose folder' }), null);
    assert.equal(view.findAll({ label: 'Scan again' }).length, 1);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('a single nested project needs no project or folder controls', async () => {
  for (const folders of [['.'], []]) {
    const host = mockHost({
      requests: {
        'texpane.getState': baseState('ws1', {
          selection: selection({
            directory: 'paper',
            projects: ['paper'],
            folders,
            generation: 2
          })
        })
      }
    });
    const view = await mount(panel, { host });
    try {
      assert.equal(view.find({ type: 'Select', label: 'Project' }), null);
      assert.equal(view.find({ text: 'paper' }), null);
      assert.equal(view.find({ type: 'Button', text: 'Change' }), null);
      assert.equal(view.findAll({ label: 'Scan again' }).length, 1);
      assert.deepEqual(view.errors, []);
      assert.deepEqual(view.warnings, []);
    } finally {
      await view.unmount();
    }
  }
});

test('a manual main file selects its parent and rescans without a folder picker', async () => {
  const selections = [];
  const refreshInputs = [];
  const empty = baseState('ws1', {
    hasFallbackFiles: true,
    mainFile: null,
    mainFiles: [],
    selection: selection({
      directory: null,
      projects: [],
      folders: ['.', 'drafts'],
      generation: 4,
      truncated: true
    })
  });
  const chosen = baseState('ws1', {
    selection: selection({
      directory: 'drafts',
      projects: [],
      folders: ['.', 'drafts'],
      generation: 5
    })
  });
  const rescanned = baseState('ws1', {
    outline: [{ level: 1, title: 'Fresh outline', file: 'main.tex', line: 1 }],
    selection: selection({
      directory: 'fresh',
      projects: ['fresh'],
      folders: ['.'],
      generation: 6
    })
  });
  let current = empty;
  const host = mockHost({
    requests: {
      'texpane.getState': () => current,
      'texpane.listMainFiles': { files: ['drafts/main.tex'], nextOffset: null, workspaceRelative: true },
      'texpane.selectProject': async input => {
        selections.push(input);
        await flush();
        current = chosen;
        return chosen;
      },
      'texpane.refresh': async input => {
        refreshInputs.push(input);
        await flush();
        current = rescanned;
        return rescanned;
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    assert.ok(view.find({ label: 'No LaTeX project found' }));
    assert.equal(view.find({ label: 'No LaTeX project found' }).props.description, undefined);
    assert.equal(view.find({ type: 'Text', text: /Only part of this workspace/ }), null);
    assert.match(view.find({ label: 'Scan again' }).props.tooltip, /Only part of this workspace was scanned/);
    await view.press({ text: 'Choose main file' });
    await view.press({ text: 'Cancel' });
    assert.deepEqual(selections, []);
    await view.press({ text: 'Choose main file' });
    await view.selectItem({ label: 'Project .tex files' }, 'drafts/main.tex');
    await view.press({ text: 'Use this file' });
    assert.deepEqual(selections, [{ workspaceId: 'ws1', directory: 'drafts', main: 'main.tex', generation: 4 }]);
    await waitFor(() => view.find({ type: 'Select', label: 'Main file' }));
    assert.equal(view.find({ type: 'Select', label: 'Project' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Change' }), null);
    assert.equal(view.valueOf({ label: 'Main file' }), 'main.tex');
    assert.doesNotMatch(view.find({ label: 'Scan again' }).props.tooltip ?? '', /Only part/);

    await view.press({ label: 'Scan again' });
    assert.deepEqual(refreshInputs, [{ workspaceId: 'ws1' }]);
    await waitFor(() => view.find({ label: 'Outline' }));
    assert.match(JSON.stringify(view.tree()), /Fresh outline/);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('a returning empty workspace immediately restores the disabled layout and accepts a newly added project', async () => {
  let focus = 'empty';
  let finish;
  let hold = false;
  const response = state => ({ target: 'local', phase: 'idle', focusedWorkspaceId: focus, localState: state });
  const host = mockHost({
    requests: {
      'texpane.remoteStatus': () => {
        if (hold)
          return new Promise(resolve => {
            finish = resolve;
          });
        return response(
          focus === 'empty'
            ? baseState(focus, {
                mainFile: null,
                mainFiles: [],
                selection: selection({ directory: null, projects: [], folders: [] })
              })
            : baseState(focus, { mainFile: 'secret.tex' })
        );
      }
    }
  });
  const view = await mount(panel, { host });
  const switchTo = id => {
    focus = id;
    return view.emit('workspace.changed', { context: { workspaceId: id } });
  };
  try {
    await switchTo('paper');
    await view.settled();
    assert.match(JSON.stringify(view.tree()), /secret\.tex/);
    hold = true;
    const returning = switchTo('empty');
    await waitFor(() => !!finish);
    assert.ok(view.find({ label: 'No LaTeX project found' }));
    assert.equal(view.find({ label: 'Scan again' }).props.disabled, true);
    assert.doesNotMatch(JSON.stringify(view.tree()), /secret\.tex|Enable compilation/);
    assert.doesNotMatch(JSON.stringify(view.persisted), /secret\.tex|paper|trusted/);
    finish(response(baseState('empty')));
    await returning;
    await view.settled();
    assert.equal(selectNode(view, 'Main file').props.value, 'main.tex');
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    finish?.(response(baseState('empty')));
    await view.unmount();
  }
});

test('an empty workspace without folder choices keeps rescan but hides the folder picker action', async () => {
  const host = mockHost({
    requests: {
      'texpane.getState': baseState('ws1', {
        mainFile: null,
        mainFiles: [],
        selection: selection({ directory: null, projects: [], folders: [], generation: 1 })
      })
    }
  });
  const view = await mount(panel, { host });
  try {
    assert.ok(view.find({ label: 'No LaTeX project found' }));
    assert.equal(view.find({ type: 'Button', text: 'Choose folder' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Other folder…' }), null);
    assert.equal(view.findAll({ label: 'Scan again' }).length, 1);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('the Chinese empty workspace only shows an incomplete scan in the rescan tooltip', async () => {
  const empty = baseState('ws1', {
    mainFile: null,
    mainFiles: [],
    selection: selection({ directory: null, projects: [], folders: [], truncated: true })
  });
  const host = mockHost({
    requests: {
      'texpane.getState': empty,
      'texpane.refresh': { ...empty, selection: { ...empty.selection, truncated: false } }
    }
  });
  const view = await mount(panel, { host, locale: 'zh-CN' });
  try {
    const scan = { label: '重新扫描' };
    assert.equal(view.find({ label: '未找到 LaTeX 项目' }).props.description, undefined);
    assert.equal(view.find({ type: 'Text', text: /仅扫描了部分工作区/ }), null);
    assert.equal(view.find({ text: '选择主文件' }), null);
    assert.match(view.find(scan).props.tooltip, /仅扫描了部分工作区/);
    await view.press(scan);
    assert.equal(view.find(scan).props.tooltip, '重新扫描');
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('the diagnostic row sends an exact, workspace-scoped diagnostic location', async () => {
  const calls = [];
  const state = baseState('synthetic', {
    trusted: true,
    compile: {
      status: 'error',
      errorSummary: 'Failure',
      runCount: 1,
      diagnostics: [{ severity: 'error', message: 'Failure', file: 'main.tex', line: 5 }]
    }
  });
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
    assert.deepEqual(calls, [
      { workspaceId: 'synthetic', generation: 1, file: 'main.tex', line: 5, column: null }
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

test('one project switch controls compilation, with manual start and stop beside the switch', async () => {
  const calls = [];
  let state = baseState('example', {
    mainFile: 'paper/main.tex',
    mainFiles: [{ file: 'paper/main.tex', title: 'Hidden paper title' }],
    config: { main: 'paper/main.tex', engine: 'pdflatex', compileMode: 'on-save' }
  });
  const host = mockHost({
    requests: {
      'texpane.getState': () => state,
      'texpane.updateConfig': patch => {
        calls.push(patch);
        const rest = { ...patch };
        delete rest.workspaceId;
        delete rest.generation;
        state = { ...state, trusted: rest.trusted ?? state.trusted, config: { ...state.config, ...rest } };
        return state;
      },
      'texpane.compile': input => {
        calls.push(['compile', input]);
        state = { ...state, compile: { ...state.compile, running: true } };
        return state;
      },
      'texpane.stop': input => {
        calls.push(['stop', input]);
        state = { ...state, compile: { ...state.compile, running: false } };
        return state;
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    assert.equal(view.findAll({ type: 'Switch' }).length, 1);
    const controls = collectNodes(view.tree(), node => ['Switch', 'Select'].includes(node.type));
    assert.deepEqual(
      controls.map(node => node.props.label),
      ['Enable compilation', 'Main file', 'Engine', 'When to compile']
    );
    assert.equal(view.find({ type: 'Grid' }), null);
    assert.ok(controls.slice(1).every(node => node.props.labelHidden));
    assert.equal(view.findAll({ type: 'Select' }).length, 3);
    assert.equal(view.findAll({ type: 'Collapsible' }).length, 3);
    assert.equal(view.find({ type: 'Tree' }), null);
    assert.equal(view.find({ type: 'Button' }), null);
    assert.doesNotMatch(JSON.stringify(view.tree()), /Hidden paper title/);
    await view.toggle({ label: 'Enable compilation' });
    assert.equal(view.valueOf({ label: 'Enable compilation' }), true);
    assert.equal(view.find({ label: 'Compile' }), null);
    assert.equal(view.find({ label: 'Stop compilation' }), null);
    await view.select({ label: 'Engine' }, 'xelatex');
    await view.select({ label: 'When to compile' }, 'manual');
    assert.ok(view.find({ label: 'Compile' }));
    await view.press({ label: 'Compile' });
    assert.ok(view.find({ label: 'Stop compilation' }));
    await view.press({ label: 'Stop compilation' });
    assert.ok(view.find({ label: 'Compile' }));
    await view.toggle({ label: 'Enable compilation' });
    assert.equal(view.find({ label: 'Compile' }), null);
    assert.equal(view.find({ label: 'Stop compilation' }), null);
    assert.deepEqual(calls, [
      { workspaceId: 'example', trusted: true, generation: 1 },
      { workspaceId: 'example', engine: 'xelatex', generation: 1 },
      { workspaceId: 'example', compileMode: 'manual', generation: 1 },
      ['compile', { workspaceId: 'example', generation: 1 }],
      ['stop', { workspaceId: 'example', generation: 1 }],
      { workspaceId: 'example', trusted: false, generation: 1 }
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

test('outline follows the active file, sends its generation, and ignores stale location events', async () => {
  const jumps = [];
  const state = baseState('example', {
    mainFile: 'main.tex',
    mainFiles: [],
    config: { main: null, engine: 'pdflatex', compileMode: 'on-save' },
    editorLocation: { file: 'one.tex', line: 3 },
    outline: [
      { level: 1, title: 'Chapter', file: 'one.tex', line: 3 },
      { level: 2, title: 'Section', file: 'two.tex', line: 9 }
    ],
    selection: selection({ generation: 3 })
  });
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
    await view.post('texpane.editorLocation', { workspaceId: 'other', generation: 3, ...location });
    assert.equal(view.valueOf(tree), '0');
    await view.post('texpane.editorLocation', { workspaceId: 'example', generation: 2, ...location });
    assert.equal(view.valueOf(tree), '0');
    await view.post('texpane.editorLocation', { workspaceId: 'example', generation: 3, ...location });
    assert.equal(view.valueOf(tree), '1');
    await view.collapse(tree, '0');
    assert.deepEqual(view.expandedOf(tree), []);
    await view.expand(tree, '0');
    assert.deepEqual(jumps, []);
    await view.selectItem(tree, '0');
    await view.activateItem(tree, '1');
    assert.deepEqual(jumps, [
      { workspaceId: 'example', generation: 3, file: 'one.tex', line: 3, column: null },
      { workspaceId: 'example', generation: 3, file: 'two.tex', line: 9, column: null }
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

test('outline retains the latest line within a section and reselects it after an outline change', async () => {
  const outline = [
    { level: 1, title: 'Heading', file: 'main.tex', line: 1 },
    { level: 2, title: 'First', file: 'main.tex', line: 6 }
  ];
  const state = baseState('ws1', { outline, editorLocation: { file: 'main.tex', line: 7 } });
  const host = mockHost({
    requests: {
      'texpane.remoteStatus': () => ({ target: 'local', phase: 'idle', localState: state }),
      'texpane.getState': state
    }
  });
  const view = await mount(panel, { host });
  try {
    const tree = { type: 'Tree' };
    assert.equal(view.valueOf(tree), '1');
    await view.collapse(tree, '0');
    await view.post('texpane.editorLocation', { workspaceId: 'ws1', generation: 1, file: 'main.tex', line: 22 });
    assert.equal(view.valueOf(tree), '1');
    await view.post('texpane.stateChanged', {
      workspaceId: 'ws1',
      state: { ...state, outline: [...outline, { level: 2, title: 'New', file: 'main.tex', line: 20 }] }
    });
    assert.equal(view.valueOf(tree), '2');
    assert.deepEqual(view.expandedOf(tree), []);
    assert.deepEqual(view.errors, []);
  } finally {
    view.unmount();
  }
});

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
    notices: ['Skipped unreadable includes.'],
    ...overrides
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
        const rest = { ...patch };
        delete rest.workspaceId;
        delete rest.generation;
        const state = baseState();
        delete state.workspaceId;
        return { ...state, trusted: rest.trusted ?? false, config: { ...state.config, ...rest } };
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    assert.deepEqual(calls, []);
    const section = { label: 'Word count' };
    await view.toggle(section);
    assert.deepEqual(calls, [{ workspaceId: 'ws1', scope: 'project', generation: 1 }]);
    assert.equal(view.find({ label: 'Word count (986 words · 25 chars)' }), null);
    assert.match(JSON.stringify(view.tree()), /English words/);
    assert.match(JSON.stringify(view.tree()), /Chinese characters/);
    assert.doesNotMatch(JSON.stringify(view.tree()), /Inline math 7/);
    assert.equal(view.findAll({ type: 'ListItem' }).length, 0);
    await view.toggle({ label: 'Category breakdown' });
    assert.match(JSON.stringify(view.tree()), /Inline math 7/);
    assert.match(JSON.stringify(view.tree()), /Figures 3/);
    assert.match(JSON.stringify(view.tree()), /Tables 2/);
    assert.equal(view.find({ type: 'Text', text: 'Whole project' }), null);
    assert.doesNotMatch(JSON.stringify(view.tree()), /Skipped unreadable includes/);
    await view.press({ label: 'Show count notes' });
    assert.match(JSON.stringify(view.tree()), /Skipped unreadable includes/);
    await view.press({ label: 'Hide count notes' });
    assert.doesNotMatch(JSON.stringify(view.tree()), /Skipped unreadable includes/);
    assert.equal(calls.length, 1);

    await view.press({ label: 'Refresh' });
    assert.deepEqual(calls, [
      { workspaceId: 'ws1', scope: 'project', generation: 1 },
      { workspaceId: 'ws1', scope: 'project', generation: 1, refresh: true }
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
        return input.scope === 'file' ? wordReport({ sections: [], notices: [] }) : wordReport();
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
    await view.toggle({ label: 'Category breakdown' });
    await view.toggle({ label: 'Section counts' });
    await view.press({ label: 'Count settings' });
    assert.equal(view.findAll({ type: 'Checkbox' }).length, 13);
    assert.equal(view.find({ type: 'Text', text: 'Show' }), null);
    await view.press({ label: 'Show count notes' });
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
      { workspaceId: 'ws1', scope: 'project', generation: 1 },
      { workspaceId: 'ws1', scope: 'file', generation: 1 }
    ]);
    assert.equal(view.findAll({ type: 'ListItem' }).length, 0);
    assert.ok(view.find({ type: 'Text', text: 'Current file' }));
    assert.equal(view.find({ label: 'Show count notes' }), null);
    await view.select({ label: 'Count scope' }, 'project');
    assert.doesNotMatch(JSON.stringify(view.tree()), /Skipped unreadable includes/);
    assert.ok(view.find({ label: 'Show count notes' }));
    assert.equal(view.findAll({ type: 'ListItem' }).length, 2);
    await view.press({ label: 'Introduction' });
    assert.deepEqual(reveals, [{ workspaceId: 'ws1', generation: 1, file: 'main.tex', line: 10, column: null }]);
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
      [{ workspaceId: 'wsA', scope: 'project', generation: 1 }]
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
        { workspaceId: 'wsA', scope: 'project', generation: 1 },
        { workspaceId: 'wsA', scope: 'file', generation: 1 }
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
    assert.deepEqual(pending[2].input, {
      workspaceId: 'wsA',
      scope: 'file',
      generation: 1,
      refresh: true
    });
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
    assert.deepEqual(pending[3].input, { workspaceId: 'wsB', scope: 'file', generation: 1 });
    pending[3].resolve(wordReport({ stats: wordStats({ words: { body: { en: 7, zh: 8 } } }) }));
    await openingB;
    await view.toggle({ label: 'Word count' });
    assert.ok(view.find({ label: 'Word count (7 words · 8 chars)' }));
    assert.deepEqual(view.errors, []);
  } finally {
    view.unmount();
  }
});

test('word count ignores unrelated compile state and follows sources, main file and generated references', async () => {
  let calls = 0;
  let state = baseState('ws1', { wordSourceRevision: 1 });
  const host = mockHost({
    requests: {
      'texpane.remoteStatus': () => ({ target: 'local', phase: 'idle', localState: state }),
      'texpane.getState': () => state,
      'texpane.wordCount': () => wordReport({ usesBibliography: ++calls >= 3 })
    }
  });
  const view = await mount(panel, { host });
  const change = async patch => {
    state = { ...state, ...patch };
    await view.post('texpane.stateChanged', { workspaceId: 'ws1', state });
  };
  try {
    await view.toggle({ label: 'Word count' });
    assert.equal(calls, 1);
    await change({ compile: { ...state.compile, runCount: 1, running: true } });
    await change({
      compile: { ...state.compile, running: false },
      pdf: { rev: 1, builtAt: 10, mainFile: 'main.tex', engine: 'pdflatex' }
    });
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(calls, 1);
    await change({ wordSourceRevision: 2 });
    await waitFor(() => calls === 2);
    await change({ mainFile: 'other.tex' });
    await waitFor(() => calls === 3);
    await view.settled();
    await change({ pdf: { ...state.pdf, mainFile: 'other.tex', rev: 2, builtAt: 20 } });
    await waitFor(() => calls === 4);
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
    assert.ok(view.find({ type: 'Text', text: 'Selection' }));
    calls.length = 0;
    await view.post('texpane.editorLocation', {
      workspaceId: 'ws1',
      generation: 1,
      file: 'main.tex',
      line: 3
    });
    assert.equal(calls.length, 0);
    await waitFor(() => calls.length === 1);
    await view.settled();
    assert.deepEqual(calls, [{ workspaceId: 'ws1', scope: 'selection', generation: 1 }]);
    await view.post('texpane.editorLocation', {
      workspaceId: 'ws1',
      generation: 1,
      file: 'main.tex',
      line: 4,
      selectionChanged: false
    });
    await view.post('texpane.editorLocation', {
      workspaceId: 'other',
      generation: 1,
      file: 'main.tex',
      line: 4
    });
    await view.post('texpane.editorLocation', {
      workspaceId: 'ws1',
      generation: 2,
      file: 'main.tex',
      line: 5
    });
    await new Promise(resolve => setTimeout(resolve, 420));
    assert.equal(calls.length, 1);

    await view.setVisible(false);
    await view.post('texpane.stateChanged', { workspaceId: 'ws1', state: baseState() });
    await view.post('texpane.editorLocation', {
      workspaceId: 'ws1',
      generation: 1,
      file: 'main.tex',
      line: 6
    });
    await new Promise(resolve => setTimeout(resolve, 420));
    assert.equal(calls.length, 1);
    await view.setVisible(true);
    await view.post('texpane.stateChanged', { workspaceId: 'ws1', state: baseState() });
    await waitFor(() => calls.length === 2);
    await view.settled();
    assert.deepEqual(calls.at(-1), { workspaceId: 'ws1', scope: 'selection', generation: 1 });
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

test('switching projects clears stale outline and word counts and reloads the new generation', async () => {
  const wordCalls = [];
  const pending = [];
  let current = baseState('ws1', {
    outline: [{ level: 1, title: 'Alpha outline', file: 'main.tex', line: 1 }],
    selection: selection({
      directory: 'paper',
      projects: ['paper', 'thesis'],
      folders: ['.'],
      generation: 1
    })
  });
  const next = baseState('ws1', {
    outline: [{ level: 1, title: 'Beta outline', file: 'main.tex', line: 1 }],
    selection: selection({
      directory: 'thesis',
      projects: ['paper', 'thesis'],
      folders: ['.'],
      generation: 2
    })
  });
  const host = mockHost({
    requests: {
      'texpane.getState': () => current,
      'texpane.wordCount': input => {
        wordCalls.push(input);
        return new Promise(resolve => pending.push({ input, resolve }));
      }
    }
  });
  const view = await mount(panel, { host });
  let opening = null;
  let posting = null;
  let paint = null;
  try {
    assert.match(JSON.stringify(view.tree()), /Alpha outline/);
    opening = view.toggle({ label: 'Word count' });
    await flush();
    await waitFor(() => pending.length === 1);
    assert.deepEqual(pending[0].input, { workspaceId: 'ws1', scope: 'project', generation: 1 });

    current = next;
    posting = view.post('texpane.stateChanged', { workspaceId: 'ws1', state: next });
    await new Promise(resolve => setTimeout(resolve, 300));
    paint = view.rerender();
    await waitFor(() => JSON.stringify(view.tree()).includes('Beta outline'));
    assert.doesNotMatch(JSON.stringify(view.tree()), /Alpha outline/);

    pending[0].resolve(
      wordReport({ sections: [{ file: 'main.tex', line: 1, title: 'Old tally', stats: wordStats() }] })
    );
    await flush();
    assert.doesNotMatch(JSON.stringify(view.tree()), /Old tally/);

    await waitFor(() => pending.length === 2, 2500);
    assert.deepEqual(pending[1].input, { workspaceId: 'ws1', scope: 'project', generation: 2 });
    pending[1].resolve(
      wordReport({
        stats: wordStats({ words: { body: { en: 42, zh: 7 } } }),
        sections: [{ file: 'main.tex', line: 1, title: 'New tally', stats: wordStats() }]
      })
    );
    await Promise.allSettled([opening, posting, paint]);
    await view.rerender();
    await view.toggle({ label: 'Section counts' });
    await waitFor(() => JSON.stringify(view.tree()).includes('New tally'));
    const tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Old tally/);
    assert.doesNotMatch(tree, /Alpha outline/);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    for (const entry of pending) entry.resolve(wordReport());
    await Promise.allSettled([opening, posting, paint].filter(Boolean));
    await view.unmount();
  }
});

test('project switching isolates busy work and ignores late action results from the previous project', async () => {
  const compileInputs = [];
  const selectInputs = [];
  let resolveCompile;
  let resolveSelect;
  let current = baseState('ws1', {
    trusted: true,
    config: { main: null, engine: 'pdflatex', compileMode: 'manual' },
    outline: [{ level: 1, title: 'Alpha outline', file: 'main.tex', line: 1 }],
    selection: selection({
      directory: 'paper',
      projects: ['paper', 'thesis'],
      folders: ['.'],
      generation: 1
    })
  });
  const next = baseState('ws1', {
    outline: [{ level: 1, title: 'Beta outline', file: 'main.tex', line: 1 }],
    selection: selection({
      directory: 'thesis',
      projects: ['paper', 'thesis'],
      folders: ['.'],
      generation: 2
    })
  });
  const host = mockHost({
    requests: {
      'texpane.getState': () => current,
      'texpane.compile': input => {
        compileInputs.push(input);
        return new Promise(resolve => {
          resolveCompile = resolve;
        });
      },
      'texpane.selectProject': input => {
        selectInputs.push(input);
        return new Promise(resolve => {
          resolveSelect = resolve;
        });
      }
    }
  });
  const view = await mount(panel, { host });
  let pressing = null;
  let posting = null;
  let choosing = null;
  let paint = null;
  try {
    pressing = view.press({ label: 'Compile' });
    await waitFor(() => typeof resolveCompile === 'function');
    assert.deepEqual(compileInputs, [{ workspaceId: 'ws1', generation: 1 }]);
    assert.equal(view.find({ label: 'Project' }).disabled, true);

    current = next;
    posting = view.post('texpane.stateChanged', { workspaceId: 'ws1', state: next });
    await new Promise(resolve => setTimeout(resolve, 300));
    paint = view.rerender();
    await waitFor(() => JSON.stringify(view.tree()).includes('Beta outline'));
    resolveCompile(
      baseState('ws1', {
        trusted: true,
        config: { main: null, engine: 'pdflatex', compileMode: 'manual' },
        outline: [{ level: 1, title: 'Alpha late outline', file: 'main.tex', line: 1 }],
        selection: selection({
          directory: 'paper',
          projects: ['paper', 'thesis'],
          folders: ['.'],
          generation: 1
        })
      })
    );
    await Promise.allSettled([pressing, posting, paint]);
    await flush();
    await view.rerender();
    const tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Alpha late outline/);
    assert.doesNotMatch(tree, /Alpha outline/);
    assert.match(tree, /Beta outline/);

    choosing = view.select({ label: 'Project' }, 'paper');
    await waitFor(() => selectInputs.length === 1);
    assert.deepEqual(selectInputs, [{ workspaceId: 'ws1', directory: 'paper', generation: 2 }]);
    assert.equal(view.find({ label: 'Project' }).disabled, true);
    assert.equal(view.find({ label: 'Scan again' }).disabled, true);
    current = baseState('ws1', {
      outline: [{ level: 1, title: 'Paper outline', file: 'main.tex', line: 1 }],
      selection: selection({
        directory: 'paper',
        projects: ['paper', 'thesis'],
        folders: ['.'],
        generation: 3
      })
    });
    resolveSelect(current);
    await choosing;
    await waitFor(() => view.find({ text: 'Paper outline' }));
    assert.equal(selectInputs.length, 1);
    assert.equal(view.find({ label: 'Project' }).disabled, false);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    if (typeof resolveCompile === 'function') resolveCompile(current);
    if (typeof resolveSelect === 'function') resolveSelect(current);
    await Promise.allSettled([pressing, posting, choosing, paint].filter(Boolean));
    await view.unmount();
  }
});

test('a stale selection error refreshes state instead of showing an action failure', async () => {
  const updateInputs = [];
  let refreshed = false;
  let current = baseState('ws1', {
    outline: [{ level: 1, title: 'Alpha outline', file: 'main.tex', line: 1 }],
    selection: selection({
      directory: 'paper',
      projects: ['paper', 'thesis'],
      folders: ['.'],
      generation: 1
    })
  });
  const next = baseState('ws1', {
    outline: [{ level: 1, title: 'Beta outline', file: 'main.tex', line: 1 }],
    selection: selection({
      directory: 'thesis',
      projects: ['paper', 'thesis'],
      folders: ['.'],
      generation: 2
    })
  });
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (refreshed) return next;
        return current;
      },
      'texpane.updateConfig': input => {
        updateInputs.push(input);
        refreshed = true;
        throw Object.assign(new Error('Project selection changed. Refresh and try again.'), {
          code: 'stale_selection'
        });
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    assert.match(JSON.stringify(view.tree()), /Alpha outline/);
    await view.toggle({ label: 'Enable compilation' });
    await waitFor(() => view.find({ text: 'Beta outline' }));
    assert.deepEqual(updateInputs, [{ workspaceId: 'ws1', trusted: true, generation: 1 }]);
    const tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Action failed/);
    assert.doesNotMatch(tree, /Alpha outline/);
    assert.equal(selectNode(view, 'Project').props.value, 'thesis');
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    view.unmount();
  }
});

test('the panel renders in Simplified Chinese when Orca locale is zh-CN', async () => {
  const calls = [];
  const state = baseState('ws1', {
    trusted: true,
    compile: {
      status: 'error',
      errorSummary: 'Failure',
      runCount: 1,
      diagnostics: [{ severity: 'error', message: 'Failure', file: 'main.tex', line: 5 }]
    }
  });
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
    const main = selectNode(view, '主文件');
    assert.equal(main.props.value, 'main.tex');
    assert.equal(main.props.options.at(-1).label, '选择其他 .tex 文件…');
    assert.ok(view.find({ label: '编译引擎' }));
    assert.ok(view.find({ label: '编译时机' }));
    assert.ok(view.find({ label: '启用编译' }));
    assert.ok(view.find({ label: '大纲' }));
    assert.ok(view.find({ label: '编译' }));
    assert.ok(view.find({ label: '诊断（1）' }));
    assert.equal(view.find({ label: 'Main file' }), null);
    assert.equal(view.findAll({ label: '重新扫描' }).length, 1);
    await view.toggle({ label: '字数统计' });
    assert.equal(view.find({ type: 'Text', text: '整个项目' }), null);
    assert.ok(view.find({ label: '展开统计提示' }));
    assert.doesNotMatch(JSON.stringify(view.tree()), /已跳过无法读取的引用文件/);
    await view.press({ label: '展开统计提示' });
    assert.ok(view.find({ text: '已跳过无法读取的引用文件。' }));
    await view.press({ label: '收起统计提示' });
    await view.toggle({ label: '分类明细' });
    await view.press({ label: '统计设置' });
    assert.equal(view.find({ type: 'Text', text: '显示' }), null);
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
    assert.deepEqual(calls, [{ workspaceId: 'ws1', scope: 'project', generation: 1 }]);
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
