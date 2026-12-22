import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assert, hostError, mockHost, mount, mountWorker, test } from 'orca/testing';
import * as panel from './dist/panel.mjs';
import * as worker from './dist/worker.mjs';

const TARGET_TOKEN = 'target-token-7';
const ALT_TARGET_TOKEN = 'target-token-8';
const CANDIDATE_TOKEN = 'candidate-token-9';
const CHOICE_TOKEN_A = 'choice-token-alpha';
const CHOICE_TOKEN_B = 'choice-token-beta';
const WORKSPACE_ID = 'ws-remote';
const ENVIRONMENT_LABEL = 'Build runtime · build-box';

function requestCalls(host, name) {
  return host.calls
    .filter(call => call.method === 'plugin.request' && call.params?.name === name)
    .map(call => call.params);
}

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

function remoteState(overrides = {}) {
  return {
    workspaceId: WORKSPACE_ID,
    projectName: 'Remote',
    mainFile: 'main.tex',
    mainFiles: [{ file: 'main.tex' }],
    outline: [],
    trusted: false,
    config: { main: null, engine: 'pdflatex', compileMode: 'manual' },
    compile: { diagnostics: [], runCount: 0 },
    selection: selection(),
    ...overrides
  };
}

function remoteStatus(phase, overrides = {}) {
  return {
    target: 'remote',
    phase,
    canConnect: phase === 'idle' || phase === 'disconnected' || phase === 'retry',
    canDisconnect: phase === 'connected' || phase === 'connecting',
    targetToken: TARGET_TOKEN,
    ...overrides
  };
}

function idleStatus(overrides = {}) {
  return remoteStatus('idle', overrides);
}

function connectedStatus(overrides = {}) {
  return remoteStatus('connected', overrides);
}

function disconnectedStatus(overrides = {}) {
  return remoteStatus('disconnected', overrides);
}

function confirmResult(overrides = {}) {
  return {
    kind: 'confirm',
    candidateToken: CANDIDATE_TOKEN,
    environment: ENVIRONMENT_LABEL,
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

function nodeText(node) {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  return (node.children ?? []).map(nodeText).join('');
}

function buttonTexts(view) {
  return collectNodes(view.tree(), node => node.type === 'Button').map(node => nodeText(node).trim());
}

function textNodes(view) {
  return collectNodes(view.tree(), node => node.type === 'Text').map(nodeText);
}

function assertSingleConnect(view, label = 'Connect') {
  const buttons = buttonTexts(view);
  assert.equal(buttons.filter(text => text === label).length, 1, `expected one ${label} button`);
  const rows = collectNodes(
    view.tree(),
    node =>
      node.type === 'Row' && node.children.some(child => child.type === 'Button' && nodeText(child) === label)
  );
  assert.equal(rows.length, 1);
  const fields = collectNodes(
    rows[0],
    node => node.type === 'Select' || (node.type === 'Text' && nodeText(node) !== '○')
  );
  assert.equal(fields.length, 1);
  if (fields[0].type === 'Select') assert.equal(fields[0].props.labelHidden, true);
  else assert.ok(nodeText(fields[0]).length > 0);
  assert.equal(
    buttons.some(text => text.startsWith('Connect to ') || text.startsWith('连接到 ')),
    false
  );
}

function assertManagedConnection(view) {
  // Only Orca's paired environments can supply connection details.
  const inputs = collectNodes(view.tree(), node => ['TextInput', 'Input', 'TextArea'].includes(node.type));
  assert.equal(inputs.length, 0, 'Remote connection must not accept free-form host, URL or path input');
}

function assertNoWorkspaceDropdown(view) {
  const selects = collectNodes(view.tree(), node => node.type === 'Select').map(node => node.props?.label);
  assert.equal(selects.includes('Workspace'), false);
  assert.equal(selects.includes('工作区'), false);
}

function assertNoSecrets(view, host, secrets = []) {
  const tree = JSON.stringify(view.tree());
  const data = JSON.stringify(host.data());
  for (const secret of [
    TARGET_TOKEN,
    ALT_TARGET_TOKEN,
    CANDIDATE_TOKEN,
    CHOICE_TOKEN_A,
    CHOICE_TOKEN_B,
    'environment-id-secret',
    'workspace-id-secret',
    '127.0.0.1:55555',
    'auth-secret',
    ...secrets
  ]) {
    const pattern = new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    assert.doesNotMatch(tree, pattern);
    assert.doesNotMatch(data, pattern);
  }
}

async function flush() {
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
}

async function waitFor(check, timeout = 2000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for condition');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('remote panel auto-discovers a listed target, shows only an environment to confirm, and one Connect button', async () => {
  const discoverInputs = [];
  const connectInputs = [];
  const statusInputs = [];
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': input => {
        statusInputs.push(input);
        return idleStatus();
      },
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        return {
          ...confirmResult(),
          environmentId: 'environment-id-secret',
          workspaceId: 'workspace-id-secret',
          endpoint: 'http://127.0.0.1:55555',
          auth: { token: 'auth-secret' }
        };
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        return connectedStatus({ environment: ENVIRONMENT_LABEL });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-listed-confirm' });
  try {
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    assert.deepEqual(connectInputs, []);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    assert.equal(requestCalls(host, 'texpane.compile').length, 0);
    assert.equal(requestCalls(host, 'texpane.updateConfig').length, 0);
    assert.ok(statusInputs.length >= 1);
    assert.ok(
      statusInputs.every(input =>
        Object.keys(input).every(key => key === 'includeLocalState' && input[key] === true)
      )
    );

    const tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Select', label: 'Environment' }), null);
    assert.match(tree, /Build runtime · build-box/);
    assertSingleConnect(view);
    assert.doesNotMatch(textNodes(view).join(' '), /SSH/);
    assert.equal(view.find({ type: 'Input' }), null);
    assert.equal(view.find({ type: 'Spinner' }), null);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel sends only an explicit approval, shows connection state, and disconnects cleanly', async () => {
  const discoverInputs = [];
  const connectInputs = [];
  const disconnectInputs = [];
  let connected = false;
  let resolveConnect;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (!connected) throw hostError('unavailable', 'Remote workspace');
        return remoteState();
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        return confirmResult();
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        return new Promise(resolve => {
          resolveConnect = resolve;
        });
      },
      'texpane.remoteDisconnect': input => {
        disconnectInputs.push(input);
        connected = false;
        return disconnectedStatus();
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-explicit-connect' });
  try {
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    assert.deepEqual(connectInputs, []);
    assert.equal(view.find({ type: 'Input' }), null);
    assertSingleConnect(view);

    const pressing = view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => connectInputs.length === 1);
    await flush();
    assert.deepEqual(connectInputs, [
      { targetToken: TARGET_TOKEN, candidateToken: CANDIDATE_TOKEN, approved: true }
    ]);
    const connectCalls = requestCalls(host, 'texpane.managedConnect');
    assert.equal(connectCalls.length, 1);
    assert.ok(connectCalls.every(call => call.timeoutMs > 0 && call.timeoutMs <= 120000));
    assert.ok(view.find({ type: 'Spinner' }));
    assert.ok(view.find({ type: 'Button', text: 'Cancel' }));
    assert.equal(requestCalls(host, 'texpane.compile').length, 0);

    connected = true;
    resolveConnect(connectedStatus({ environment: ENVIRONMENT_LABEL }));
    await pressing;
    await waitFor(() => view.find({ text: 'Disconnect' }));
    await waitFor(() => view.find({ type: 'Select', label: 'Main file' }));
    await flush();
    const tree = JSON.stringify(view.tree());
    assert.match(tree, /Build runtime · build-box/);
    assert.ok(view.find({ text: 'Disconnect' }));
    assert.equal(view.valueOf({ label: 'Main file' }), 'main.tex');
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assert.doesNotMatch(tree, /\/srv\/papers\/thesis/);
    assert.equal(view.valueOf({ label: 'Enable compilation' }), false);
    assert.equal(requestCalls(host, 'texpane.compile').length, 0);
    assert.equal(requestCalls(host, 'texpane.updateConfig').length, 0);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host);

    await view.press({ type: 'Button', text: 'Disconnect' });
    await waitFor(() => disconnectInputs.length === 1);
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    assert.deepEqual(disconnectInputs, [{ targetToken: TARGET_TOKEN }]);
    const disconnectedTree = JSON.stringify(view.tree());
    assert.equal(view.find({ text: 'Disconnect' }), null);
    assert.equal(view.find({ type: 'Select', label: 'Main file' }), null);
    assert.match(disconnectedTree, /Build runtime · build-box/);
    assertSingleConnect(view);
    assert.equal(discoverInputs.length, 2);
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }, { targetToken: TARGET_TOKEN }]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel requires an Environment choice for an unlisted workspace, even with one choice, and sends only that token', async () => {
  const discoverInputs = [];
  const connectInputs = [];
  let connected = false;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (!connected) throw hostError('unavailable', 'Remote workspace');
        return remoteState();
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        if (input.choiceToken === undefined) {
          return {
            kind: 'choose',
            choices: [{ choiceToken: CHOICE_TOKEN_A, label: 'Alpha runtime · alpha-host' }]
          };
        }
        return confirmResult({ environment: 'Alpha runtime · alpha-host' });
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        connected = true;
        return connectedStatus({ environment: 'Alpha runtime · alpha-host' });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-choose-one' });
  try {
    await waitFor(() => view.find({ type: 'Select', label: 'Environment' }));
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    assert.equal(view.valueOf({ label: 'Environment' }), '');
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assert.equal(buttonTexts(view).includes('Connect'), false);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host);

    await view.select({ label: 'Environment' }, '0');
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    assert.deepEqual(discoverInputs, [
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN, choiceToken: CHOICE_TOKEN_A }
    ]);
    assert.equal(view.valueOf({ label: 'Environment' }), '0');
    const tree = JSON.stringify(view.tree());
    assert.match(tree, /Alpha runtime · alpha-host/);
    assertSingleConnect(view);
    assert.equal(view.find({ type: 'Input' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Connect' }).disabled, false);
    assertManagedConnection(view);
    assert.deepEqual(connectInputs, []);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);

    await view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => view.find({ text: 'Disconnect' }));
    await flush();
    assert.deepEqual(connectInputs, [
      { targetToken: TARGET_TOKEN, candidateToken: CANDIDATE_TOKEN, approved: true }
    ]);
    assert.match(JSON.stringify(view.tree()), /Alpha runtime · alpha-host/);
    assert.equal(requestCalls(host, 'texpane.compile').length, 0);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel resumes a prior explicit Environment choice on remount and re-inspects it without SSH', async () => {
  const discoverInputs = [];
  const connectInputs = [];
  let resume = false;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        if (input.choiceToken === undefined) {
          return {
            kind: 'choose',
            choices: [
              { choiceToken: CHOICE_TOKEN_A, label: 'Alpha runtime · alpha-host' },
              { choiceToken: CHOICE_TOKEN_B, label: 'Beta runtime · beta-host' }
            ],
            ...(resume ? { selectedChoiceToken: CHOICE_TOKEN_B } : {})
          };
        }
        return confirmResult({
          environment:
            input.choiceToken === CHOICE_TOKEN_B ? 'Beta runtime · beta-host' : 'Alpha runtime · alpha-host'
        });
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        return connectedStatus({ environment: 'Beta runtime · beta-host' });
      }
    }
  });

  const first = await mount(panel, { host, panelId: 'panel-remount' });
  try {
    await waitFor(() => first.find({ type: 'Select', label: 'Environment' }));
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    assert.equal(first.valueOf({ label: 'Environment' }), '');
    await first.select({ label: 'Environment' }, '1');
    await waitFor(() => buttonTexts(first).includes('Connect'));
    await flush();
    assert.deepEqual(discoverInputs, [
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN, choiceToken: CHOICE_TOKEN_B }
    ]);
    assert.match(JSON.stringify(first.tree()), /Beta runtime · beta-host/);
  } finally {
    await first.unmount();
  }

  // Orca remounts the panel on a sidebar tab switch; the fresh worker result resumes one choice.
  resume = true;
  discoverInputs.length = 0;
  const second = await mount(panel, { host, panelId: 'panel-remount' });
  try {
    await waitFor(() => buttonTexts(second).includes('Connect'));
    await flush();
    assert.deepEqual(discoverInputs, [
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN, choiceToken: CHOICE_TOKEN_B }
    ]);
    assert.equal(second.valueOf({ label: 'Environment' }), '1');
    assertSingleConnect(second);
    assert.match(JSON.stringify(second.tree()), /Beta runtime · beta-host/);
    assert.doesNotMatch(JSON.stringify(second.tree()), /\/home\/me\/alpha/);
    assert.deepEqual(connectInputs, []);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    assertNoWorkspaceDropdown(second);
    assertManagedConnection(second);
    assertNoSecrets(second, host);
    assert.deepEqual(second.errors, []);
    assert.deepEqual(second.warnings, []);
  } finally {
    await second.unmount();
  }
});

test('remote panel leaves a fresh Environment picker without preselection when selectedChoiceToken is absent or unknown', async () => {
  for (const selectedChoiceToken of [undefined, 'stale-choice-token']) {
    const discoverInputs = [];
    const host = mockHost({
      requests: {
        'texpane.getState': () => {
          throw hostError('unavailable', 'Remote workspace');
        },
        'texpane.remoteStatus': () => idleStatus(),
        'texpane.managedDiscover': input => {
          discoverInputs.push(input);
          return {
            kind: 'choose',
            choices: [
              { choiceToken: CHOICE_TOKEN_A, label: 'Alpha runtime · alpha-host' },
              { choiceToken: CHOICE_TOKEN_B, label: 'Beta runtime · beta-host' }
            ],
            ...(selectedChoiceToken ? { selectedChoiceToken } : {})
          };
        }
      }
    });
    const view = await mount(panel, { host, panelId: `panel-no-preselect-${selectedChoiceToken ?? 'none'}` });
    try {
      await waitFor(() => view.find({ type: 'Select', label: 'Environment' }));
      await flush();
      assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
      assert.equal(view.valueOf({ label: 'Environment' }), '');
      assert.equal(view.find({ type: 'Spinner' }), null);
      assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
      assertNoWorkspaceDropdown(view);
      assertManagedConnection(view);
      assertNoSecrets(view, host, selectedChoiceToken ? [selectedChoiceToken] : []);
      assert.deepEqual(view.errors, []);
      assert.deepEqual(view.warnings, []);
    } finally {
      await view.unmount();
    }
  }
});

test('switching the Environment invalidates the old candidate and suppresses late inspection results', async () => {
  const discoverInputs = [];
  const connectInputs = [];
  const inspections = new Map();
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        if (input.choiceToken === undefined) {
          return {
            kind: 'choose',
            choices: [
              { choiceToken: CHOICE_TOKEN_A, label: 'Alpha runtime · alpha-host' },
              { choiceToken: CHOICE_TOKEN_B, label: 'Beta runtime · beta-host' }
            ]
          };
        }
        return new Promise(resolve => {
          inspections.set(input.choiceToken, resolve);
        });
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        return connectedStatus({ environment: 'Beta runtime · beta-host' });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-switch-environment' });
  try {
    await waitFor(() => view.find({ type: 'Select', label: 'Environment' }));
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    assert.equal(view.valueOf({ label: 'Environment' }), '');

    const selectingA = view.select({ label: 'Environment' }, '0');
    await waitFor(() => inspections.has(CHOICE_TOKEN_A));
    await flush();
    assert.ok(view.find({ type: 'Spinner' }));
    inspections.get(CHOICE_TOKEN_A)(
      confirmResult({ candidateToken: 'candidate-alpha', environment: 'Alpha runtime · alpha-host' })
    );
    await selectingA;
    await waitFor(() => buttonTexts(view).includes('Connect'));
    let tree = JSON.stringify(view.tree());
    assert.match(tree, /Alpha runtime · alpha-host/);
    assertSingleConnect(view);

    // Selecting another environment drops the old confirmation immediately and ignores late results.
    inspections.delete(CHOICE_TOKEN_A);
    const selectingB = view.select({ label: 'Environment' }, '1');
    await waitFor(() => discoverInputs.length === 3);
    await flush();
    assert.deepEqual(discoverInputs, [
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN, choiceToken: CHOICE_TOKEN_A },
      { targetToken: TARGET_TOKEN, choiceToken: CHOICE_TOKEN_B }
    ]);
    assert.deepEqual([...inspections.keys()], [CHOICE_TOKEN_B]);
    tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assert.ok(view.find({ type: 'Spinner' }));
    assert.match(tree, /Inspecting environment/);

    // A late answer for the superseded selection must not overwrite the current pending target.
    inspections.get(CHOICE_TOKEN_A)?.(
      confirmResult({ candidateToken: 'candidate-late-alpha', environment: 'Late alpha · alpha-host' })
    );
    await flush();
    tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Late alpha/);
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);

    inspections.get(CHOICE_TOKEN_B)(
      confirmResult({ candidateToken: 'candidate-beta', environment: 'Beta runtime · beta-host' })
    );
    await selectingB;
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    tree = JSON.stringify(view.tree());
    assert.match(tree, /Beta runtime · beta-host/);
    assert.doesNotMatch(tree, /Late alpha/);
    assert.equal(view.valueOf({ label: 'Environment' }), '1');
    assertSingleConnect(view);

    await view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => connectInputs.length === 1);
    assert.deepEqual(connectInputs, [
      { targetToken: TARGET_TOKEN, candidateToken: 'candidate-beta', approved: true }
    ]);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel cancels automatic discovery, ignores its late result and Retry starts a new search', async () => {
  const discoverInputs = [];
  let resolveDiscovery;
  let ready = false;
  let first = true;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': () =>
        ready ? idleStatus() : { target: 'none', phase: 'idle', canConnect: false, canDisconnect: false },
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        if (first) {
          first = false;
          return new Promise(resolve => {
            resolveDiscovery = resolve;
          });
        }
        return confirmResult();
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-cancel-discovery' });
  try {
    await waitFor(() => requestCalls(host, 'texpane.getState').length >= 1);
    await flush();
    ready = true;
    const entering = view.emit('workspace.changed', {
      context: { workspaceId: WORKSPACE_ID, branch: 'main', displayName: 'Paper', terminals: [] }
    });
    await waitFor(() => typeof resolveDiscovery === 'function');
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    assert.ok(view.find({ type: 'Spinner' }));
    assert.ok(view.find({ type: 'Button', text: 'Cancel' }));
    assertManagedConnection(view);

    const cancelling = view.press({ type: 'Button', text: 'Cancel' });
    await waitFor(() => view.find({ text: 'Connection cancelled.' }));
    await flush();
    assert.equal(view.find({ type: 'Spinner' }), null);
    assert.ok(view.find({ type: 'Button', text: 'Retry' }));
    assertManagedConnection(view);

    resolveDiscovery(confirmResult());
    await cancelling;
    await entering;
    await flush();
    await view.settled();
    let tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assert.doesNotMatch(tree, /Build runtime · build-box/);
    assert.doesNotMatch(tree, /\/srv\/papers\/thesis/);
    assert.match(tree, /Connection cancelled\./);
    assert.equal(discoverInputs.length, 1);

    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }, { targetToken: TARGET_TOKEN }]);
    tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Connection cancelled\./);
    assert.match(tree, /Build runtime · build-box/);
    assertSingleConnect(view);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel cancels an environment inspection without losing the picker and ignores its late result', async () => {
  const discoverInputs = [];
  const connectInputs = [];
  const inspections = new Map();
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        if (input.choiceToken === undefined) {
          return {
            kind: 'choose',
            choices: [
              { choiceToken: CHOICE_TOKEN_A, label: 'Alpha runtime · alpha-host' },
              { choiceToken: CHOICE_TOKEN_B, label: 'Beta runtime · beta-host' }
            ]
          };
        }
        return new Promise(resolve => {
          inspections.set(input.choiceToken, resolve);
        });
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        return connectedStatus({ environment: 'Beta runtime · beta-host' });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-cancel-inspect' });
  try {
    await waitFor(() => view.find({ type: 'Select', label: 'Environment' }));
    const selecting = view.select({ label: 'Environment' }, '0');
    await waitFor(() => inspections.has(CHOICE_TOKEN_A));
    await flush();
    assert.ok(view.find({ type: 'Spinner' }));
    assert.ok(view.find({ type: 'Button', text: 'Cancel' }));

    const cancelling = view.press({ type: 'Button', text: 'Cancel' });
    await waitFor(() => view.find({ text: 'Connection cancelled.' }));
    await flush();
    assert.equal(view.find({ type: 'Spinner' }), null);
    assert.ok(view.find({ type: 'Select', label: 'Environment' }));
    assert.ok(view.find({ type: 'Button', text: 'Retry' }));

    inspections.get(CHOICE_TOKEN_A)(
      confirmResult({ candidateToken: 'candidate-late', environment: 'Alpha runtime · alpha-host' })
    );
    await selecting;
    await cancelling;
    await flush();
    await view.settled();
    let tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assert.match(tree, /Connection cancelled\./);
    assert.equal(view.valueOf({ label: 'Environment' }), '0');
    assert.ok(view.find({ type: 'Select', label: 'Environment' }));
    assert.equal(discoverInputs.length, 2);

    // A fresh explicit pick remains available after cancelling the old inspection.
    const reselecting = view.select({ label: 'Environment' }, '1');
    await waitFor(() => inspections.has(CHOICE_TOKEN_B));
    await flush();
    assert.doesNotMatch(JSON.stringify(view.tree()), /Connection cancelled\./);
    inspections.get(CHOICE_TOKEN_B)(
      confirmResult({ candidateToken: 'candidate-beta', environment: 'Beta runtime · beta-host' })
    );
    await reselecting;
    await waitFor(() => buttonTexts(view).includes('Connect'));
    assert.match(JSON.stringify(view.tree()), /Beta runtime · beta-host/);
    assertSingleConnect(view);
    await view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => connectInputs.length === 1);
    assert.deepEqual(connectInputs, [
      { targetToken: TARGET_TOKEN, candidateToken: 'candidate-beta', approved: true }
    ]);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel cancels an in-flight connection and requires a fresh candidate for retry', async () => {
  const connectInputs = [];
  const discoverInputs = [];
  let resolveConnect;
  let connected = false;
  let attempt = 0;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (!connected) throw hostError('unavailable', 'Remote workspace');
        return remoteState();
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        return confirmResult({
          environment: 'Build machine · build-host',
          candidateToken: attempt === 0 ? CANDIDATE_TOKEN : 'candidate-token-retry'
        });
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        attempt++;
        if (attempt === 1) {
          return new Promise(resolve => {
            resolveConnect = resolve;
          });
        }
        connected = true;
        return connectedStatus({ environment: 'Build machine · build-host' });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-cancel-connect' });
  try {
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    const pressing = view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => connectInputs.length === 1);
    await flush();
    assert.ok(view.find({ type: 'Spinner' }));
    assert.ok(view.find({ type: 'Button', text: 'Cancel' }));

    const cancelling = view.press({ type: 'Button', text: 'Cancel' });
    await waitFor(() => view.find({ text: 'Connection cancelled.' }));
    await flush();
    let tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Spinner' }), null);
    assert.doesNotMatch(tree, /Build machine · build-host/);
    assert.ok(view.find({ type: 'Button', text: 'Retry' }));

    connected = true;
    resolveConnect(connectedStatus({ environment: 'Build machine · build-host' }));
    await pressing;
    await cancelling;
    await flush();
    await view.settled();
    tree = JSON.stringify(view.tree());
    assert.equal(view.find({ text: 'Disconnect' }), null);
    assert.equal(view.find({ type: 'Select', label: 'Main file' }), null);
    assert.doesNotMatch(tree, /Build machine · build-host/);
    assert.ok(view.find({ type: 'Button', text: 'Retry' }));

    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => buttonTexts(view).includes('Connect'));
    assert.equal(discoverInputs.length, 2);
    assert.equal(connectInputs.length, 1);
    await view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => view.find({ text: 'Disconnect' }));
    await flush();
    assert.deepEqual(connectInputs, [
      { targetToken: TARGET_TOKEN, candidateToken: CANDIDATE_TOKEN, approved: true },
      { targetToken: TARGET_TOKEN, candidateToken: 'candidate-token-retry', approved: true }
    ]);
    assertNoSecrets(view, host);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel reports an invalid SSH configuration as a retryable failure without an alias editor', async () => {
  const connectInputs = [];
  const discoverInputs = [];
  let attempt = 0;
  let connected = false;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (!connected) throw hostError('unavailable', 'Remote workspace');
        return remoteState();
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        return confirmResult({
          candidateToken: attempt === 0 ? CANDIDATE_TOKEN : 'candidate-token-retry',
          environment: 'Dev machine · build-box'
        });
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        attempt++;
        if (attempt === 1) {
          return remoteStatus('retry', {
            code: 'managed_invalid_alias',
            canConnect: true,
            canDisconnect: false
          });
        }
        connected = true;
        return connectedStatus({ environment: 'Dev machine · build-box' });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-alias-config-failure' });
  try {
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    await view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() =>
      view.find({ text: /The SSH configuration for this environment is not valid\. Check it and try again\./ })
    );
    await flush();
    let tree = JSON.stringify(view.tree());
    assert.equal(connectInputs.length, 1);
    assert.match(tree, /Dev machine · build-box/);
    assert.equal(view.find({ type: 'Input' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assert.ok(view.find({ type: 'Button', text: 'Retry' }));
    assertManagedConnection(view);

    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    assert.equal(discoverInputs.length, 2);
    assert.equal(view.find({ type: 'Input' }), null);
    await view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => view.find({ text: 'Disconnect' }));
    await flush();
    assert.deepEqual(connectInputs, [
      { targetToken: TARGET_TOKEN, candidateToken: CANDIDATE_TOKEN, approved: true },
      { targetToken: TARGET_TOKEN, candidateToken: 'candidate-token-retry', approved: true }
    ]);
    tree = JSON.stringify(view.tree());
    assert.match(tree, /Dev machine · build-box/);
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel keeps the confirmation after a failed connection attempt and retries with the same target token', async () => {
  const connectInputs = [];
  let attempt = 0;
  let connected = false;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (!connected) throw hostError('unavailable', 'Remote workspace');
        return remoteState();
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': () => confirmResult(),
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        attempt++;
        if (attempt === 1) {
          return remoteStatus('retry', {
            code: 'managed_tunnel_failed',
            canConnect: true,
            canDisconnect: false
          });
        }
        connected = true;
        return connectedStatus({ environment: ENVIRONMENT_LABEL });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-managed-retry' });
  try {
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    await view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => view.find({ text: 'Could not open the SSH connection to the remote host.' }));
    await flush();
    let tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /workspace changed/);
    assert.match(tree, /Build runtime · build-box/);
    assertSingleConnect(view);

    await view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => connectInputs.length === 2);
    await waitFor(() => view.find({ text: 'Disconnect' }));
    await flush();
    assert.deepEqual(connectInputs, [
      { targetToken: TARGET_TOKEN, candidateToken: CANDIDATE_TOKEN, approved: true },
      { targetToken: TARGET_TOKEN, candidateToken: CANDIDATE_TOKEN, approved: true }
    ]);
    tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Could not open the SSH connection/);
    assert.doesNotMatch(tree, /\/srv\/papers\/thesis/);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel maps managed error codes and malformed discovery results to safe messages without raw details', async () => {
  const cases = [
    ['managed_unavailable', /Managed SSH is not available for this workspace on this host\./],
    ['managed_no_match', /No matching remote environment was found for this workspace\./],
    ['managed_target_changed', /The workspace changed before the connection completed\. Try again\./],
    [
      'managed_invalid_alias',
      /The SSH configuration for this environment is not valid\. Check it and try again\./
    ],
    ['managed_node_required', /Node\.js was not found/],
    ['managed_node_incompatible', /version is too old/],
    ['managed_node_runtime_invalid', /Node\.js verification failed/],
    ['managed_start_failed', /Could not start the TeXPane service on the remote host\./],
    ['managed_tunnel_failed', /Could not open the SSH connection to the remote host\./],
    ['managed_timeout', /managed SSH connection timed out\. Try again\./],
    ['cancelled', /Connection cancelled\./]
  ];
  for (const [code, pattern] of cases) {
    const host = mockHost({
      requests: {
        'texpane.getState': () => {
          throw hostError('unavailable', 'Remote workspace');
        },
        'texpane.remoteStatus': () => idleStatus(),
        'texpane.managedDiscover': () => ({ kind: 'error', code })
      }
    });
    const view = await mount(panel, { host, panelId: `panel-error-${code}` });
    try {
      await waitFor(() => view.find({ text: pattern }));
      const tree = JSON.stringify(view.tree());
      assert.match(tree, pattern);
      if (code !== 'cancelled') assert.doesNotMatch(tree, new RegExp(code));
      if (code.startsWith('managed_node_')) {
        assert.doesNotMatch(tree, /PATH/);
        await view.press({ label: 'Show troubleshooting steps' });
        assert.match(JSON.stringify(view.tree()), /22.*PATH/);
        assertNoSecrets(view, host);
        await view.press({ label: 'Hide troubleshooting steps' });
        assert.doesNotMatch(JSON.stringify(view.tree()), /PATH/);
      } else {
        assert.equal(view.find({ label: 'Show troubleshooting steps' }), null);
      }
      assert.ok(view.find({ type: 'Button', text: 'Retry' }));
      assertNoWorkspaceDropdown(view);
      assertManagedConnection(view);
      assertNoSecrets(view, host);
    } finally {
      await view.unmount();
    }
  }

  let result = {
    kind: 'confirm',
    candidateToken: CANDIDATE_TOKEN,
    environment: '',
    projectPath: '/srv/unverified',
    suggestedAlias: 'unverified-alias'
  };
  const discoverInputs = [];
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        return result;
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-malformed' });
  try {
    await waitFor(() => view.find({ text: /Managed SSH is not available/ }));
    let tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /\/srv\/unverified/);
    assert.doesNotMatch(tree, /unverified-alias/);
    assert.doesNotMatch(tree, new RegExp(CANDIDATE_TOKEN));

    result = { kind: 'choose', choices: [] };
    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => discoverInputs.length === 2);
    await flush();
    tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Select', label: 'Environment' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assert.ok(view.find({ type: 'Button', text: 'Retry' }));

    result = { kind: 'error', code: 'secret_code' };
    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => discoverInputs.length === 3);
    await flush();
    tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /secret_code/);
    assert.match(tree, /Managed SSH is not available/);

    result = confirmResult();
    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    assert.deepEqual(discoverInputs, [
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN }
    ]);
    assertSingleConnect(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel maps thrown discovery and connection failures to safe messages without raw text', async () => {
  let discoverError = null;
  let discoverResult = { kind: 'error', code: 'managed_no_match' };
  let connectMode = 'throw';
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': () => idleStatus(),
      'texpane.managedDiscover': () => {
        if (discoverError) throw discoverError;
        return discoverResult;
      },
      'texpane.managedConnect': () => {
        if (connectMode === 'throw') {
          throw Object.assign(new Error('endpoint http://127.0.0.1:9999 secret-token'), {
            code: 'managed_tunnel_failed'
          });
        }
        return connectedStatus({ environment: 'Dev machine · dev-host' });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-thrown-errors' });
  try {
    await waitFor(() => view.find({ text: 'No matching remote environment was found for this workspace.' }));
    let tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /managed_no_match/);
    assertManagedConnection(view);

    discoverError = Object.assign(new Error('secret /srv/raw'), { code: 'managed_node_required' });
    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => view.find({ text: /Node\.js was not found/ }));
    tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /secret/);
    assert.doesNotMatch(tree, /\/srv\/raw/);
    assert.doesNotMatch(tree, /managed_node_required/);

    discoverError = null;
    discoverResult = confirmResult({ environment: 'Dev machine · dev-host' });
    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    await view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => view.find({ text: 'Could not open the SSH connection to the remote host.' }));
    await flush();
    tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /127\.0\.0\.1/);
    assert.doesNotMatch(tree, /secret-token/);
    assert.doesNotMatch(tree, /managed_tunnel_failed/);
    assert.match(tree, /Dev machine · dev-host/);
    assertSingleConnect(view);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host, ['secret-token']);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('a brief workspace lookup failure recovers in place and same-workspace tab switches stay quiet', async () => {
  let reads = 0;
  const host = mockHost({
    requests: {
      'texpane.remoteStatus': connectedStatus({ environment: ENVIRONMENT_LABEL }),
      'texpane.getState': () => {
        reads++;
        if (reads <= 2) {
          throw hostError(
            reads === 1 ? 'workspace_unlisted' : 'action_failed',
            'The focused workspace is not listed.'
          );
        }
        return remoteState();
      }
    }
  });
  const view = await mount(panel, { host, locale: 'zh-CN' });
  try {
    await waitFor(() => reads === 2);
    await view.settled();
    assert.equal(view.find({ text: '重新读取' }), null);
    assert.doesNotMatch(JSON.stringify(view.tree()), /focused workspace|无法读取项目/);
    await waitFor(() => reads === 3);
    await view.settled();
    const lookups = requestCalls(host, 'texpane.remoteStatus').length;
    for (let index = 0; index < 10; index++) {
      await view.setVisible(false);
      await view.emit('workspace.changed', { context: null });
      await view.emit('workspace.changed', { context: { workspaceId: WORKSPACE_ID } });
      await view.setVisible(true);
      assert.equal(view.valueOf({ label: '主文件' }), 'main.tex');
    }
    await flush();
    assert.equal(reads, 3);
    assert.equal(requestCalls(host, 'texpane.remoteStatus').length, lookups);
    assert.equal(requestCalls(host, 'texpane.managedConnect').length, 0);
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
});

test('a real workspace switch cancels a scheduled retry for the old remote project', async () => {
  let remote = true;
  const host = mockHost({
    requests: {
      'texpane.remoteStatus': () => (remote ? connectedStatus() : { target: 'local', phase: 'idle' }),
      'texpane.getState': () => {
        if (remote) throw hostError('workspace_unlisted', 'Workspace list is catching up.');
        return remoteState({ workspaceId: 'ws-other', mainFile: 'other.tex' });
      }
    }
  });
  const view = await mount(panel, { host });
  try {
    await view.emit('workspace.changed', { context: { workspaceId: WORKSPACE_ID } });
    await waitFor(() => requestCalls(host, 'texpane.getState').length === 1);
    await flush();
    remote = false;
    await view.emit('workspace.changed', { context: { workspaceId: 'ws-other' } });
    await waitFor(() => view.find({ label: 'Main file' }));
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(view.valueOf({ label: 'Main file' }), 'other.tex');
    assert.equal(requestCalls(host, 'texpane.getState').length, 2);
    assert.equal(requestCalls(host, 'texpane.managedConnect').length, 0);
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
});

test('a connected panel offers a private localized project reload without reconnecting', async () => {
  for (const [locale, reload, main, message] of [
    ['en', 'Reload project', 'Main file', 'Could not load project.'],
    ['zh-CN', '重新读取', '主文件', '项目读取失败']
  ]) {
    let readable = false;
    const host = mockHost({
      requests: {
        'texpane.getState': () => {
          if (!readable) throw hostError('invalid_params', 'private /srv/raw-error');
          return remoteState();
        },
        'texpane.remoteStatus': connectedStatus({ environment: ENVIRONMENT_LABEL })
      }
    });
    const view = await mount(panel, { host, locale });
    try {
      await waitFor(() => view.find({ text: reload }));
      assert.ok(view.find({ text: message }));
      assert.equal(view.find({ type: 'Callout' }), null);
      assert.doesNotMatch(JSON.stringify(view.tree()), /private|raw-error/);
      const disconnect = locale === 'en' ? 'Disconnect' : '断开连接';
      const button = collectNodes(view.tree(), node => node.type === 'Button' && nodeText(node) === disconnect);
      assert.equal(button[0].props.variant, 'ghost');
      readable = true;
      await view.press({ text: reload });
      await waitFor(() => view.find({ label: main }));
      assert.equal(view.valueOf({ label: main }), 'main.tex');
      assert.equal(view.find({ text: reload }), null);
      assert.equal(requestCalls(host, 'texpane.managedConnect').length, 0);
      assert.deepEqual(view.errors, []);
      assert.deepEqual(view.warnings, []);
    } finally {
      await view.unmount();
    }
  }
});

test('remote panel keeps Disconnect while reconnecting and clears stale state on disconnect', async () => {
  let connected = true;
  let status = connectedStatus({ environment: ENVIRONMENT_LABEL });
  const disconnectInputs = [];
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (!connected) throw hostError('unavailable', 'Remote workspace');
        return remoteState();
      },
      'texpane.remoteStatus': () => status,
      'texpane.managedDiscover': () => confirmResult(),
      'texpane.remoteDisconnect': input => {
        disconnectInputs.push(input);
        connected = false;
        status = disconnectedStatus();
        return status;
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-retry-state' });
  try {
    await waitFor(() => view.find({ text: 'Disconnect' }));
    await waitFor(() => view.find({ type: 'Select', label: 'Main file' }));
    await flush();
    let tree = JSON.stringify(view.tree());
    assert.match(tree, /Build runtime · build-box/);
    assert.ok(view.find({ text: 'Disconnect' }));

    connected = false;
    status = remoteStatus('retry', {
      code: 'unreachable',
      canConnect: false,
      canDisconnect: true,
      environment: ENVIRONMENT_LABEL
    });
    await view.post('texpane.remoteChanged', { workspaceId: WORKSPACE_ID, connected: false });
    await waitFor(() => view.find({ type: 'Spinner', label: 'Reconnecting…' }));
    await flush();
    tree = JSON.stringify(view.tree());
    assert.match(tree, /Build runtime · build-box/);
    assert.match(tree, /Reconnecting…/);
    assert.equal(view.find({ type: 'Select', label: 'Main file' }), null);
    assert.ok(view.find({ text: 'Disconnect' }));
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);

    await view.press({ type: 'Button', text: 'Disconnect' });
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await waitFor(() => disconnectInputs.length === 1);
    await flush();
    assert.deepEqual(disconnectInputs, [{ targetToken: TARGET_TOKEN }]);
    tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Select', label: 'Main file' }), null);
    assert.equal(view.find({ text: 'Disconnect' }), null);
    assert.doesNotMatch(tree, /Connection interrupted/);
    assert.match(tree, /Build runtime · build-box/);
    assertSingleConnect(view);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    assertManagedConnection(view);
    assertNoSecrets(view, host);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel leaves reconnecting after a fatal failure, shows a retryable error and resumes automatic discovery', async () => {
  let connected = true;
  let status = connectedStatus({ environment: ENVIRONMENT_LABEL });
  const discoverInputs = [];
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (!connected) throw hostError('unavailable', 'Remote workspace');
        return remoteState();
      },
      'texpane.remoteStatus': () => status,
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        return confirmResult();
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-fatal-retry' });
  try {
    await waitFor(() => view.find({ text: 'Disconnect' }));
    await flush();

    connected = false;
    status = remoteStatus('retry', { code: 'unreachable', canConnect: false, canDisconnect: true });
    await view.post('texpane.remoteChanged', { workspaceId: WORKSPACE_ID, connected: false });
    await waitFor(() => view.find({ type: 'Spinner', label: 'Reconnecting…' }));
    assert.ok(view.find({ text: 'Disconnect' }));

    status = remoteStatus('retry', {
      code: 'managed_node_required',
      canConnect: true,
      canDisconnect: false
    });
    await view.post('texpane.remoteChanged', { workspaceId: WORKSPACE_ID, connected: false });
    await waitFor(() => view.find({ text: /Node\.js was not found/ }));
    await flush();
    let tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Reconnecting…/);
    assert.doesNotMatch(tree, /Build runtime · build-box/);
    assert.ok(view.find({ type: 'Button', text: 'Retry' }));
    assert.equal(view.find({ text: 'Disconnect' }), null);
    assertManagedConnection(view);

    status = idleStatus();
    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Node\.js was not found/);
    assert.equal(view.find({ text: 'Disconnect' }), null);
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    assert.match(tree, /Build runtime · build-box/);
    assertSingleConnect(view);
    assertManagedConnection(view);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel recovers from a worker restart reported as action_failed and Retry refreshes status', async () => {
  let connected = true;
  let status = connectedStatus({ environment: ENVIRONMENT_LABEL });
  let statusError = null;
  let getStateError = null;
  let statusCalls = 0;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (getStateError) throw getStateError;
        if (!connected) throw hostError('unavailable', 'Remote workspace');
        return remoteState();
      },
      'texpane.remoteStatus': () => {
        statusCalls++;
        if (statusError) throw statusError;
        return status;
      },
      'texpane.managedDiscover': () => confirmResult()
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-action-failed' });
  try {
    await waitFor(() => view.find({ text: 'Disconnect' }));
    await waitFor(() => view.find({ type: 'Select', label: 'Main file' }));
    await flush();

    // A restarted worker's host maps custom thrown codes to action_failed.
    connected = false;
    status = idleStatus();
    getStateError = hostError('action_failed', 'The plugin action failed.');
    statusError = hostError('action_failed', 'The plugin action failed.');
    const callsBeforeFailure = statusCalls;
    // A new selection requires an authoritative read, even with the same main file.
    const changed = remoteState();
    changed.selection.generation++;
    await view.post('texpane.stateChanged', { workspaceId: WORKSPACE_ID, state: changed });
    await waitFor(() => statusCalls > callsBeforeFailure);
    await view.settled();
    await waitFor(() => view.find({ type: 'Select', label: 'Main file' }) === null);
    await flush();
    let tree = JSON.stringify(view.tree());
    assert.match(tree, /Could not load project/);
    assert.ok(view.find({ type: 'Button', text: 'Retry' }));
    assertManagedConnection(view);

    statusError = null;
    getStateError = null;
    await view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Could not load project/);
    assert.match(tree, /Build runtime · build-box/);
    assertSingleConnect(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel ignores a stale state response after the connection is invalidated', async () => {
  let connected = true;
  let status = connectedStatus({ environment: ENVIRONMENT_LABEL });
  let deferCount = 0;
  let resolvePending = null;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (deferCount > 0) {
          deferCount--;
          return new Promise(resolve => {
            resolvePending = resolve;
          });
        }
        if (!connected) {
          throw Object.assign(new Error('This remote workspace is not connected.'), {
            code: 'remote_not_connected'
          });
        }
        return remoteState();
      },
      'texpane.remoteStatus': () => status,
      'texpane.managedDiscover': () => confirmResult()
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-stale' });
  try {
    await waitFor(() => view.find({ text: 'Disconnect' }));
    await waitFor(() => view.find({ type: 'Select', label: 'Main file' }));
    await flush();

    deferCount = 1;
    const changed = remoteState();
    changed.selection.generation++;
    const statePosting = view.post('texpane.stateChanged', {
      workspaceId: WORKSPACE_ID,
      state: changed
    });
    await waitFor(() => typeof resolvePending === 'function', 1500);

    connected = false;
    status = remoteStatus('retry', {
      code: 'unreachable',
      canConnect: false,
      canDisconnect: true,
      environment: ENVIRONMENT_LABEL
    });
    const changing = view.post('texpane.remoteChanged', { workspaceId: WORKSPACE_ID, connected: false });
    await flush();
    resolvePending(remoteState());
    await statePosting;
    await changing;
    await flush();
    await view.settled();
    await waitFor(() => view.find({ type: 'Spinner', label: 'Reconnecting…' }));
    const tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Select', label: 'Main file' }), null);
    assert.match(tree, /Build runtime · build-box/);
    assert.match(tree, /Reconnecting…/);
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
});

for (const scenario of ['first event', 'hidden', 'late failure', 'stale status', 'late focus']) {
  test(`switching to local drops a failed remote connection (${scenario})`, async () => {
    let focus = WORKSPACE_ID;
    let failConnect;
    let finishFocus;
    let returnOldStatus = scenario === 'stale status';
    const failure = remoteStatus('retry', { code: 'managed_node_required' });
    const localState = remoteState({
      workspaceId: 'local',
      mainFile: 'local.tex',
      mainFiles: [{ file: 'local.tex' }]
    });
    const host = mockHost({
      results: {
        'workspace.readContext': () => {
          const current = { workspaceId: focus, branch: 'main', displayName: 'Paper', terminals: [] };
          if (scenario !== 'late focus') return current;
          return new Promise(resolve => {
            finishFocus = () => resolve(current);
          });
        }
      },
      requests: {
        'texpane.remoteStatus': () => {
          if (focus === WORKSPACE_ID) return { ...idleStatus(), focusedWorkspaceId: focus };
          if (returnOldStatus) {
            returnOldStatus = false;
            return { ...failure, focusedWorkspaceId: WORKSPACE_ID };
          }
          return { target: 'local', phase: 'idle', focusedWorkspaceId: focus, localState };
        },
        'texpane.managedDiscover': () => confirmResult(),
        'texpane.managedConnect': () =>
          scenario === 'late failure'
            ? new Promise(resolve => {
                failConnect = () => resolve(failure);
              })
            : failure
      }
    });
    const view = await mount(panel, { host });
    try {
      await waitFor(() => buttonTexts(view).includes('Connect'));
      // No initial workspace.changed delivery. The remote attempt never gets project state.
      const pressing = view.press({ type: 'Button', text: 'Connect' });
      if (scenario === 'late failure') {
        await waitFor(() => !!failConnect);
      } else {
        await pressing;
        assert.match(JSON.stringify(view.tree()), /Node\.js/);
      }
      if (scenario === 'hidden' || scenario === 'late focus') {
        await view.setVisible(false);
        await flush();
      }
      let reveal;
      if (scenario === 'late focus') {
        reveal = view.setVisible(true);
        await waitFor(() => !!finishFocus);
      }
      focus = 'local';
      const switching =
        scenario === 'hidden'
          ? view.setVisible(true)
          : view.emit('workspace.changed', { context: { workspaceId: focus } });
      await flush();
      failConnect?.();
      finishFocus?.();
      await Promise.all([pressing, switching, reveal]);
      await waitFor(
        () => requestCalls(host, 'texpane.remoteStatus').length >= (scenario === 'stale status' ? 3 : 2)
      );
      await view.settled();
      await waitFor(() => view.find({ label: 'Main file' }));
      assert.equal(view.valueOf({ label: 'Main file' }), 'local.tex');
      assert.equal(requestCalls(host, 'texpane.remoteStatus').length, scenario === 'stale status' ? 3 : 2);
      assert.doesNotMatch(JSON.stringify(view.tree()), /Node\.js|Build runtime|Retry/);
      assert.equal(requestCalls(host, 'texpane.managedConnect').length, 1);
      assert.equal(requestCalls(host, 'texpane.managedDiscover').length, 1);
      assert.deepEqual(view.errors, []);
    } finally {
      await view.unmount();
    }
  });
}

test('remote panel retains state across same-workspace events and hide/reveal, then invalidates on a real change', async () => {
  let status = idleStatus();
  const discoverInputs = [];
  const host = mockHost({
    results: {
      'workspace.readContext': () => ({
        workspaceId: WORKSPACE_ID,
        branch: 'main',
        displayName: 'Paper',
        terminals: []
      })
    },
    requests: {
      'texpane.getState': () => {
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': () => status,
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        if (input.targetToken === ALT_TARGET_TOKEN) {
          return confirmResult({ environment: 'Other runtime · other-host' });
        }
        return confirmResult({ environment: 'Paper runtime · paper-host' });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-workspace-events' });
  try {
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    const statusCallsBefore = requestCalls(host, 'texpane.remoteStatus').length;
    assert.match(JSON.stringify(view.tree()), /Paper runtime · paper-host/);

    const sameContext = { workspaceId: WORKSPACE_ID, branch: 'main', displayName: 'Paper', terminals: [] };
    await view.emit('workspace.changed', { context: sameContext });
    await flush();
    await view.emit('workspace.changed', { context: sameContext });
    await flush();
    assert.equal(requestCalls(host, 'texpane.remoteStatus').length, statusCallsBefore);
    assert.equal(discoverInputs.length, 1);
    let tree = JSON.stringify(view.tree());
    assert.match(tree, /Paper runtime · paper-host/);
    assertSingleConnect(view);
    assert.equal(view.find({ type: 'Spinner' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Retry' }), null);

    // Hiding defers events; revealing refreshes status without wiping or re-fetching the confirm.
    await view.setVisible(false);
    await flush();
    const hiddenStatusCalls = requestCalls(host, 'texpane.remoteStatus').length;
    await view.post('texpane.remoteChanged', { workspaceId: WORKSPACE_ID, connected: false });
    await flush();
    assert.equal(requestCalls(host, 'texpane.remoteStatus').length, hiddenStatusCalls);
    assert.equal(discoverInputs.length, 1);
    await view.setVisible(true);
    await waitFor(() => requestCalls(host, 'texpane.remoteStatus').length > hiddenStatusCalls);
    await flush();
    await view.settled();
    assert.equal(discoverInputs.length, 1);
    tree = JSON.stringify(view.tree());
    assert.match(tree, /Paper runtime · paper-host/);
    assertSingleConnect(view);
    assert.equal(view.find({ type: 'Spinner' }), null);
    assert.equal(view.find({ type: 'Button', text: 'Retry' }), null);

    // A different focused workspace invalidates the old confirmation and auto-discovers the new target.
    status = idleStatus({ targetToken: ALT_TARGET_TOKEN });
    await view.emit('workspace.changed', {
      context: { workspaceId: 'ws-other', branch: 'main', displayName: 'Other', terminals: [] }
    });
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    tree = JSON.stringify(view.tree());
    assert.match(tree, /Other runtime · other-host/);
    assert.doesNotMatch(tree, /Paper runtime · paper-host/);
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }, { targetToken: ALT_TARGET_TOKEN }]);
    assertSingleConnect(view);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel suppresses late discovery and connection results when the focused workspace changes', async () => {
  const discoverInputs = [];
  const connectInputs = [];
  let targetToken = TARGET_TOKEN;
  let resolveDiscovery;
  let resolveConnect;
  let deferConnect = false;
  let servedInitialError = false;
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': () => remoteStatus('idle', { targetToken }),
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        if (input.targetToken === TARGET_TOKEN) {
          if (!servedInitialError) {
            servedInitialError = true;
            return { kind: 'error', code: 'managed_no_match' };
          }
          return new Promise(resolve => {
            resolveDiscovery = resolve;
          });
        }
        return confirmResult({ environment: `Environment ${input.targetToken}` });
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        if (deferConnect) {
          return new Promise(resolve => {
            resolveConnect = resolve;
          });
        }
        return connectedStatus({ environment: 'Other environment' });
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-stale-workspace' });
  try {
    await waitFor(() => discoverInputs.length === 1);
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    await view.emit('workspace.changed', {
      context: { workspaceId: WORKSPACE_ID, branch: 'main', displayName: 'Paper', terminals: [] }
    });
    await flush();

    const retrying = view.press({ type: 'Button', text: 'Retry' });
    await waitFor(() => typeof resolveDiscovery === 'function');
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }, { targetToken: TARGET_TOKEN }]);

    targetToken = ALT_TARGET_TOKEN;
    const switching = view.emit('workspace.changed', {
      context: { workspaceId: 'ws-other', branch: 'main', displayName: 'Other', terminals: [] }
    });
    await flush();
    resolveDiscovery(confirmResult({ environment: 'Old environment' }));
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    await retrying;
    await switching;
    await view.settled();
    let tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Old environment/);
    assert.match(tree, /Environment target-token-8/);
    assert.equal(view.find({ type: 'Button', text: 'Retry' }), null);
    assert.deepEqual(discoverInputs, [
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN },
      { targetToken: ALT_TARGET_TOKEN }
    ]);
    assertSingleConnect(view);

    deferConnect = true;
    const pressing = view.press({ type: 'Button', text: 'Connect' });
    await waitFor(() => connectInputs.length === 1);
    await flush();
    assert.deepEqual(connectInputs, [
      { targetToken: ALT_TARGET_TOKEN, candidateToken: CANDIDATE_TOKEN, approved: true }
    ]);
    targetToken = 'target-token-third';
    const switchingThird = view.emit('workspace.changed', {
      context: { workspaceId: 'ws-third', branch: 'main', displayName: 'Third', terminals: [] }
    });
    await flush();
    resolveConnect(connectedStatus({ environment: 'Other environment' }));
    await pressing;
    await switchingThird;
    await flush();
    await view.settled();
    await waitFor(() => buttonTexts(view).includes('Connect'));
    await flush();
    tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Select', label: 'Main file' }), null);
    assert.doesNotMatch(tree, /Environment target-token-8/);
    assert.doesNotMatch(tree, /Other environment/);
    assert.match(tree, /Environment target-token-third/);
    assert.equal(view.find({ text: 'Disconnect' }), null);
    assert.deepEqual(discoverInputs, [
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN },
      { targetToken: ALT_TARGET_TOKEN },
      { targetToken: 'target-token-third' }
    ]);
    assert.equal(connectInputs.length, 1);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel recovers from a transient no_workspace on a newly opened remote workspace', async () => {
  let ready = false;
  const statusInputs = [];
  const discoverInputs = [];
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (!ready) throw hostError('no_workspace', 'Open a workspace first.');
        throw hostError('unavailable', 'Remote workspace');
      },
      'texpane.remoteStatus': input => {
        statusInputs.push(input);
        if (!ready) {
          return { target: 'none', phase: 'idle', canConnect: false, canDisconnect: false, code: 'no_workspace' };
        }
        return idleStatus();
      },
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        return {
          kind: 'choose',
          choices: [{ choiceToken: CHOICE_TOKEN_A, label: 'Alpha runtime · alpha-host' }]
        };
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-no-workspace' });
  try {
    await waitFor(() => statusInputs.length >= 1 && requestCalls(host, 'texpane.getState').length >= 1);
    await flush();
    ready = true;
    await view.emit('workspace.changed', {
      context: { workspaceId: WORKSPACE_ID, branch: 'main', displayName: 'Paper', terminals: [] }
    });
    await waitFor(() => view.find({ type: 'Select', label: 'Environment' }));
    await flush();
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    assert.equal(view.valueOf({ label: 'Environment' }), '');
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

test('remote panel distinguishes missing, outdated and unverified Node.js in Chinese', async () => {
  for (const [code, text] of [
    ['managed_node_required', /未找到 Node\.js/],
    ['managed_node_incompatible', /版本过低/],
    ['managed_node_runtime_invalid', /校验失败/]
  ]) {
    const host = mockHost({
      requests: {
        'texpane.remoteStatus': () => idleStatus(),
        'texpane.managedDiscover': () => confirmResult(),
        'texpane.managedConnect': () => remoteStatus('retry', { code })
      }
    });
    const view = await mount(panel, { host, locale: 'zh-CN' });
    try {
      await waitFor(() => view.find({ type: 'Button', text: '连接' }));
      await view.press({ type: 'Button', text: '连接' });
      await waitFor(() => view.find({ text }));
      assert.doesNotMatch(JSON.stringify(view.tree()), /PATH/);
      await view.press({ label: '查看解决方法' });
      assert.match(JSON.stringify(view.tree()), /22.*PATH/);
      if (code === 'managed_node_runtime_invalid') assert.match(JSON.stringify(view.tree()), /权限/);
      assertNoSecrets(view, host);
      await view.press({ label: '收起解决方法' });
      assert.doesNotMatch(JSON.stringify(view.tree()), /PATH/);
      await view.press({ label: '查看解决方法' });
      await view.press({ type: 'Button', text: '连接' });
      assert.doesNotMatch(JSON.stringify(view.tree()), /PATH/);
      assert.ok(view.find({ label: '查看解决方法' }));
    } finally {
      await view.unmount();
    }
  }
});

test('remote panel uses Chinese labels for Environment selection, connection, status and errors', async () => {
  let status = idleStatus();
  let connected = false;
  const connectInputs = [];
  const discoverInputs = [];
  const host = mockHost({
    requests: {
      'texpane.getState': () => {
        if (!connected) throw hostError('unavailable', '远程工作区');
        return remoteState();
      },
      'texpane.remoteStatus': () => status,
      'texpane.managedDiscover': input => {
        discoverInputs.push(input);
        if (input.choiceToken === undefined) {
          return {
            kind: 'choose',
            choices: [
              { choiceToken: CHOICE_TOKEN_A, label: '构建环境 · build-box' },
              { choiceToken: CHOICE_TOKEN_B, label: '测试环境 · test-box' }
            ]
          };
        }
        return confirmResult({ environment: '构建环境 · build-box' });
      },
      'texpane.managedConnect': input => {
        connectInputs.push(input);
        connected = true;
        status = connectedStatus({ environment: '构建环境 · build-box' });
        return status;
      }
    }
  });
  const view = await mount(panel, { host, panelId: 'panel-managed-cn', locale: 'zh-CN' });
  try {
    await waitFor(() => view.find({ type: 'Select', label: '环境' }));
    await flush();
    assert.deepEqual(discoverInputs, [{ targetToken: TARGET_TOKEN }]);
    assert.equal(view.valueOf({ label: '环境' }), '');
    assert.equal(view.find({ type: 'Button', text: '连接' }), null);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assertNoSecrets(view, host);

    await view.select({ label: '环境' }, '0');
    await waitFor(() => buttonTexts(view).includes('连接'));
    await flush();
    assert.deepEqual(discoverInputs, [
      { targetToken: TARGET_TOKEN },
      { targetToken: TARGET_TOKEN, choiceToken: CHOICE_TOKEN_A }
    ]);
    let tree = JSON.stringify(view.tree());
    assert.match(tree, /环境/);
    assert.match(tree, /构建环境 · build-box/);
    assert.doesNotMatch(textNodes(view).join(' '), /SSH/);
    assert.equal(view.find({ type: 'Input' }), null);
    assert.equal(view.find({ text: '通过 SSH 连接' }), null);
    assert.equal(connectInputs.length, 0);
    assertSingleConnect(view, '连接');

    await view.press({ type: 'Button', text: '连接' });
    await waitFor(() => view.find({ text: '断开连接' }));
    await waitFor(() => view.find({ type: 'Select', label: '主文件' }));
    await flush();
    assert.deepEqual(connectInputs, [
      { targetToken: TARGET_TOKEN, candidateToken: CANDIDATE_TOKEN, approved: true }
    ]);
    tree = JSON.stringify(view.tree());
    assert.match(tree, /构建环境 · build-box/);
    assert.ok(view.find({ text: '断开连接' }));
    assert.doesNotMatch(tree, /\/srv\/lunwen/);

    status = remoteStatus('retry', {
      code: 'project_mismatch',
      canConnect: false,
      canDisconnect: true,
      environment: '构建环境 · build-box'
    });
    await view.post('texpane.remoteChanged', { workspaceId: WORKSPACE_ID, connected: false });
    await waitFor(() => view.find({ type: 'Spinner', label: '重连中…' }));
    tree = JSON.stringify(view.tree());
    assert.match(tree, /重连中…/);
    assert.match(tree, /构建环境 · build-box/);
    assert.ok(view.find({ text: '断开连接' }));

    status = remoteStatus('retry', {
      code: 'project_mismatch',
      canConnect: true,
      canDisconnect: false
    });
    await view.post('texpane.remoteChanged', { workspaceId: WORKSPACE_ID, connected: false });
    await waitFor(() => view.find({ text: '远程服务提供的项目不一致，请重试。' }));
    await flush();
    tree = JSON.stringify(view.tree());
    assert.match(tree, /远程服务提供的项目不一致，请重试。/);
    assert.ok(view.find({ type: 'Button', text: '重试' }));
    assert.doesNotMatch(tree, /连接中断/);
    assert.equal(view.find({ text: '断开连接' }), null);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
  } finally {
    await view.unmount();
  }
});

const CLI_SCRIPT = `import { appendFileSync, readFileSync } from 'node:fs';
const world = JSON.parse(readFileSync(process.env.TEXPANE_TEST_CLI_WORLD, 'utf8'));
const args = process.argv.slice(2);
if (world.logPath) appendFileSync(world.logPath, JSON.stringify(args) + '\\n');
const envelope = (result, runtimeId) => JSON.stringify({ ok: true, result, _meta: { runtimeId } });
const command = args[0] + ' ' + args[1];
if (command === 'host list') {
  process.stdout.write(envelope({ hosts: world.hosts }, 'runtime-local'));
} else if (command === 'environment list') {
  process.stdout.write(envelope({ environments: world.environments }, 'runtime-local'));
} else if (command === 'worktree list') {
  const selector = args[args.indexOf('--environment') + 1];
  const table = selector === 'local' ? world.local : world.paired;
  const runtimeId = selector === 'local' ? 'runtime-local' : world.pairedRuntimeId;
  process.stdout.write(
    envelope(
      { worktrees: table.rows, hostScope: table.scope, totalCount: table.rows.length, truncated: false },
      runtimeId
    )
  );
} else {
  process.stderr.write('unsupported command\\n');
  process.exit(1);
}
`;

async function installCliDouble(world) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'texpane-cli-double-'));
  const worldPath = path.join(dir, 'world.json');
  const scriptPath = path.join(dir, 'cli.mjs');
  const wrapperPath = path.join(dir, 'orca');
  const logPath = path.join(dir, 'calls.jsonl');
  const quote = value => `'${value.replace(/'/g, `'\\''`)}'`;
  await writeFile(worldPath, JSON.stringify({ ...world, logPath }));
  await writeFile(scriptPath, CLI_SCRIPT);
  await writeFile(wrapperPath, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(scriptPath)} "$@"\n`);
  await chmod(wrapperPath, 0o755);
  const previous = {
    command: process.env.ORCA_CLI_COMMAND,
    binDir: process.env.ORCA_CLI_BIN_DIR,
    world: process.env.TEXPANE_TEST_CLI_WORLD
  };
  delete process.env.ORCA_CLI_BIN_DIR;
  process.env.ORCA_CLI_COMMAND = wrapperPath;
  process.env.TEXPANE_TEST_CLI_WORLD = worldPath;
  return {
    async calls() {
      try {
        const text = await readFile(logPath, 'utf8');
        return text
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line));
      } catch {
        return [];
      }
    },
    async restore() {
      const entries = [
        ['ORCA_CLI_COMMAND', previous.command],
        ['ORCA_CLI_BIN_DIR', previous.binDir],
        ['TEXPANE_TEST_CLI_WORLD', previous.world]
      ];
      for (const [key, value] of entries) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(dir, { recursive: true, force: true });
    }
  };
}

function cliWorld(overrides = {}) {
  return {
    hosts: [
      { kind: 'local', id: 'local', name: 'this machine' },
      { kind: 'ssh', id: 'build-host', name: 'build-box', connected: true },
      { kind: 'environment', id: 'env-build', name: 'Build runtime' }
    ],
    environments: [
      {
        id: 'env-build',
        name: 'Build runtime',
        runtimeId: 'runtime-build',
        orcadDeployment: { kind: 'ssh', sshTargetId: 'build-host', sshTargetGeneration: 2 }
      }
    ],
    pairedRuntimeId: 'runtime-build',
    local: { rows: [], scope: { hostIds: ['local'], omittedHostIds: [] } },
    paired: { rows: [], scope: { hostIds: ['local'], omittedHostIds: [] } },
    ...overrides
  };
}

function worktreeSelectors(calls) {
  return calls
    .filter(args => args[0] === 'worktree' && args[1] === 'list')
    .map(args => args[args.indexOf('--environment') + 1]);
}

test('mounted worker and bundled panel auto-confirm a listed remote workspace with one Connect button', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': () => ({
        workspaceId: 'ws-listed',
        branch: 'main',
        displayName: 'Paper',
        terminals: []
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-listed',
            kind: 'worktree',
            name: 'Paper',
            path: '/srv/paper',
            hostId: 'ssh:build-host',
            branch: 'main'
          }
        ],
        truncated: false
      })
    }
  });
  const cli = await installCliDouble(
    cliWorld({
      local: {
        rows: [{ id: 'ws-listed', hostId: 'ssh:build-host', path: '/srv/paper' }],
        scope: { hostIds: ['local', 'ssh:build-host'], omittedHostIds: [] }
      }
    })
  );
  const mountedWorker = await mountWorker(worker, { host });
  const view = await mount(panel, { host, panelId: 'panel-mounted-listed' });
  try {
    await waitFor(() => buttonTexts(view).includes('Connect'), 5000);
    await flush();
    const tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Select', label: 'Environment' }), null);
    assert.match(tree, /Build runtime · build-box/);
    assert.doesNotMatch(textNodes(view).join(' '), /SSH/);
    assert.equal(view.find({ type: 'Input' }), null);
    assert.equal(view.find({ text: 'Edit' }), null);
    assert.equal(view.find({ text: 'Done' }), null);
    assertSingleConnect(view);
    assert.doesNotMatch(tree, /Could not load the project/);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assert.equal(requestCalls(host, 'texpane.managedConnect').length, 0);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    assert.equal(worktreeSelectors(await cli.calls()).includes('local'), true);
    assert.doesNotMatch(tree, /ws-listed|env-build/);
    assertNoSecrets(view, host, ['ws-listed', 'env-build']);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(mountedWorker.refusals, []);
  } finally {
    await view.unmount();
    await mountedWorker.deactivate();
    await cli.restore();
  }
});

test('mounted worker and bundled panel require selecting the only unlisted Environment before inspecting it', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': () => ({
        workspaceId: 'ws-unlisted',
        branch: 'main',
        displayName: 'Paper',
        terminals: []
      }),
      'workspace.list': () => ({ workspaces: [], truncated: false })
    }
  });
  const cli = await installCliDouble(
    cliWorld({
      local: { rows: [], scope: { hostIds: [], omittedHostIds: ['local'] } },
      paired: {
        rows: [{ id: 'ws-unlisted', hostId: 'local', path: '/srv/unlisted' }],
        scope: { hostIds: ['local'], omittedHostIds: [] }
      }
    })
  );
  const mountedWorker = await mountWorker(worker, { host });
  const view = await mount(panel, { host, panelId: 'panel-mounted-unlisted' });
  try {
    await waitFor(() => view.find({ type: 'Select', label: 'Environment' }), 5000);
    await flush();
    assert.equal(view.valueOf({ label: 'Environment' }), '');
    let tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /\/srv\/unlisted/);
    assert.equal(view.find({ type: 'Button', text: 'Connect' }), null);
    assert.equal(view.find({ text: 'Find remote project' }), null);
    assert.equal(view.find({ text: 'Inspect selected runtime' }), null);
    assert.equal(view.find({ label: 'Runtime' }), null);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    const beforeSelect = worktreeSelectors(await cli.calls());
    assert.equal(beforeSelect.includes('env-build'), false);
    assert.doesNotMatch(JSON.stringify(view.tree()), /ws-unlisted|env-build/);

    await view.select({ label: 'Environment' }, '0');
    await waitFor(() => buttonTexts(view).includes('Connect'), 5000);
    await flush();
    tree = JSON.stringify(view.tree());
    assert.match(tree, /Build runtime · build-box/);
    assert.equal(view.valueOf({ label: 'Environment' }), '0');
    assert.equal(view.find({ type: 'Input' }), null);
    assert.equal(view.find({ text: 'Edit' }), null);
    assertSingleConnect(view);
    assert.equal(view.find({ type: 'Select', label: 'Main file' }), null);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);
    assert.doesNotMatch(tree, /ws-unlisted|env-build/);
    assertNoSecrets(view, host, ['ws-unlisted', 'env-build']);
    assert.equal(requestCalls(host, 'texpane.managedConnect').length, 0);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    const afterSelect = worktreeSelectors(await cli.calls());
    assert.equal(afterSelect.includes('env-build'), true);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(mountedWorker.refusals, []);
  } finally {
    await view.unmount();
    await mountedWorker.deactivate();
    await cli.restore();
  }
});

test('mounted worker and bundled panel use Chinese labels for the unlisted Environment and confirmation flow', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': () => ({
        workspaceId: 'ws-unlisted',
        branch: 'main',
        displayName: 'Paper',
        terminals: []
      }),
      'workspace.list': () => ({ workspaces: [], truncated: false })
    }
  });
  const cli = await installCliDouble(
    cliWorld({
      paired: {
        rows: [{ id: 'ws-unlisted', hostId: 'local', path: '/srv/unlisted' }],
        scope: { hostIds: ['local'], omittedHostIds: [] }
      }
    })
  );
  const mountedWorker = await mountWorker(worker, { host });
  const view = await mount(panel, { host, panelId: 'panel-mounted-unlisted-cn', locale: 'zh-CN' });
  try {
    await waitFor(() => view.find({ type: 'Select', label: '环境' }), 5000);
    await flush();
    assert.equal(view.valueOf({ label: '环境' }), '');
    assert.equal(view.find({ text: '查找远程项目' }), null);
    assert.equal(view.find({ text: '检查所选环境' }), null);
    assertNoWorkspaceDropdown(view);
    assertManagedConnection(view);

    await view.select({ label: '环境' }, '0');
    await waitFor(() => buttonTexts(view).includes('连接'), 5000);
    await flush();
    const tree = JSON.stringify(view.tree());
    assert.match(tree, /环境/);
    assert.match(tree, /Build runtime · build-box/);
    assert.doesNotMatch(textNodes(view).join(' '), /SSH/);
    assert.equal(view.find({ text: '编辑' }), null);
    assert.equal(view.find({ text: '完成' }), null);
    assert.equal(view.find({ type: 'Input' }), null);
    assert.equal(view.find({ type: 'Select', label: 'Main file' }), null);
    assert.equal(view.find({ type: 'Select', label: '主文件' }), null);
    assert.doesNotMatch(tree, /ws-unlisted|env-build/);
    assertNoSecrets(view, host, ['ws-unlisted', 'env-build']);
    assert.equal(requestCalls(host, 'texpane.managedConnect').length, 0);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    assertSingleConnect(view, '连接');
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(mountedWorker.refusals, []);
  } finally {
    await view.unmount();
    await mountedWorker.deactivate();
    await cli.restore();
  }
});

test('mounted worker resumes a verified unlisted Environment choice when the panel remounts', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': () => ({
        workspaceId: 'ws-unlisted',
        branch: 'main',
        displayName: 'Paper',
        terminals: []
      }),
      'workspace.list': () => ({ workspaces: [], truncated: false })
    }
  });
  const cli = await installCliDouble(
    cliWorld({
      paired: {
        rows: [{ id: 'ws-unlisted', hostId: 'local', path: '/srv/unlisted' }],
        scope: { hostIds: ['local'], omittedHostIds: [] }
      }
    })
  );
  const mountedWorker = await mountWorker(worker, { host });
  const first = await mount(panel, { host, panelId: 'panel-mounted-remount' });
  try {
    await waitFor(() => first.find({ type: 'Select', label: 'Environment' }), 5000);
    await flush();
    assert.equal(first.valueOf({ label: 'Environment' }), '');
    await first.select({ label: 'Environment' }, '0');
    await waitFor(() => buttonTexts(first).includes('Connect'), 5000);
    await flush();
    assert.equal(first.find({ type: 'Select', label: 'Main file' }), null);
  } finally {
    await first.unmount();
  }
  const second = await mount(panel, { host, panelId: 'panel-mounted-remount' });
  try {
    await waitFor(() => buttonTexts(second).includes('Connect'), 5000);
    await flush();
    assert.equal(second.valueOf({ label: 'Environment' }), '0');
    assert.match(JSON.stringify(second.tree()), /Build runtime · build-box/);
    assertSingleConnect(second);
    assert.equal(second.find({ type: 'Select', label: 'Main file' }), null);
    assert.equal(requestCalls(host, 'texpane.managedConnect').length, 0);
    assert.equal(requestCalls(host, 'texpane.remoteConnect').length, 0);
    assertNoWorkspaceDropdown(second);
    assertManagedConnection(second);
    assertNoSecrets(second, host, ['ws-unlisted', 'env-build']);
    assert.deepEqual(second.errors, []);
    assert.deepEqual(second.warnings, []);
    assert.deepEqual(mountedWorker.refusals, []);
  } finally {
    await second.unmount();
    await mountedWorker.deactivate();
    await cli.restore();
  }
});

async function withTempWorkspace() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'texpane-workspace-'));
  const root = path.join(base, 'workspace');
  const stateDir = path.join(base, 'state');
  await mkdir(root, { recursive: true });
  await mkdir(stateDir, { recursive: true });
  const previous = process.env.TEXPANE_STATE_DIR;
  process.env.TEXPANE_STATE_DIR = stateDir;
  return {
    root,
    async cleanup() {
      if (previous === undefined) delete process.env.TEXPANE_STATE_DIR;
      else process.env.TEXPANE_STATE_DIR = previous;
      await rm(base, { recursive: true, force: true });
    }
  };
}

function localWorkspaceHost(root, workspaceId = 'ws-local') {
  return mockHost({
    results: {
      'workspace.readContext': () => ({
        workspaceId,
        branch: 'main',
        displayName: 'Paper',
        terminals: []
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: workspaceId,
            kind: 'worktree',
            name: 'Paper',
            path: root,
            hostId: 'local',
            branch: 'main'
          }
        ],
        truncated: false
      }),
      'editor.open': () => ({ ok: true })
    }
  });
}

const MAIN_TEX = heading =>
  `\\documentclass{article}\n\\begin{document}\n\\section{${heading}}\nText.\n\\end{document}\n`;

test('mounted local workspace selects projects, isolates trust, and shows the current main file', async () => {
  const temp = await withTempWorkspace();
  await mkdir(path.join(temp.root, 'paper'));
  await mkdir(path.join(temp.root, 'thesis'));
  await writeFile(path.join(temp.root, 'paper', 'main.tex'), MAIN_TEX('Paper Heading'));
  await writeFile(path.join(temp.root, 'thesis', 'main.tex'), MAIN_TEX('Thesis Heading'));
  const host = localWorkspaceHost(temp.root);
  const mountedWorker = await mountWorker(worker, { host });
  const view = await mount(panel, { host, panelId: 'panel-mounted-local-projects' });
  try {
    await waitFor(() => view.find({ type: 'Select', label: 'Project' }), 5000);
    await flush();
    let tree = JSON.stringify(view.tree());
    assert.equal(view.valueOf({ label: 'Project' }), '');
    assert.match(tree, /paper/);
    assert.match(tree, /thesis/);
    assertNoWorkspaceDropdown(view);
    assert.equal(view.find({ type: 'Select', label: 'Main file' }), null);

    await view.select({ label: 'Project' }, 'thesis');
    await waitFor(() => view.find({ text: 'Thesis Heading' }), 5000);
    await waitFor(() => view.find({ type: 'Select', label: 'Main file' }), 5000);
    await flush();
    tree = JSON.stringify(view.tree());
    assert.equal(view.valueOf({ label: 'Main file' }), 'main.tex');
    assert.equal(view.valueOf({ label: 'Enable compilation' }), false);
    assert.match(tree, /Scan again/);
    assertManagedConnection(view);

    await view.toggle({ label: 'Enable compilation' });
    await waitFor(() => view.valueOf({ label: 'Enable compilation' }) === true);
    await flush();
    assert.equal(view.valueOf({ label: 'Enable compilation' }), true);

    await view.select({ label: 'Project' }, 'paper');
    await waitFor(() => view.find({ text: 'Paper Heading' }), 5000);
    await flush();
    tree = JSON.stringify(view.tree());
    assert.doesNotMatch(tree, /Thesis Heading/);
    assert.equal(view.valueOf({ label: 'Enable compilation' }), false);
    assert.equal(view.valueOf({ label: 'Main file' }), 'main.tex');
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(mountedWorker.refusals, []);
  } finally {
    await view.unmount();
    await mountedWorker.deactivate();
    await temp.cleanup();
  }
});

test('mounted worker lists a non-candidate source on demand and restores the detected main', async () => {
  const temp = await withTempWorkspace();
  await mkdir(path.join(temp.root, 'body'));
  await writeFile(path.join(temp.root, 'main.tex'), MAIN_TEX('Main Heading'));
  await writeFile(path.join(temp.root, 'body', 'fragment.tex'), '\\section{Fragment Heading}\n');
  await writeFile(path.join(temp.root, 'body', 'refs.bib'), '');
  const host = localWorkspaceHost(temp.root);
  const mountedWorker = await mountWorker(worker, { host });
  const view = await mount(panel, { host, panelId: 'texpane-panel' });
  const main = { label: 'Main file' };
  const tree = { label: 'Project .tex files' };
  try {
    await waitFor(() => view.find(main), 5000);
    assert.equal(view.valueOf(main), 'main.tex');
    assert.doesNotMatch(JSON.stringify(view.tree()), /fragment\.tex/);
    await view.select(main, 'browse');
    await waitFor(() => view.find(tree), 5000);
    assert.doesNotMatch(JSON.stringify(view.tree()), /refs\.bib/);
    await view.expand(tree, 'body/');
    await view.activateItem(tree, 'body/fragment.tex');
    await waitFor(() => view.valueOf(main) === 'body/fragment.tex', 5000);
    assert.equal(view.find(tree), null);
    assert.equal(view.valueOf({ label: 'Enable compilation' }), false);
    await view.select(main, 'automatic');
    await waitFor(() => view.valueOf(main) === 'main.tex', 5000);
    assert.doesNotMatch(JSON.stringify(view.tree()), /Restore automatic selection/);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(mountedWorker.refusals, []);
  } finally {
    await view.unmount();
    await mountedWorker.deactivate();
    await temp.cleanup();
  }
});

test('mounted local workspace keeps rescan available while no project exists and detects a new project', async () => {
  const temp = await withTempWorkspace();
  const host = localWorkspaceHost(temp.root, 'ws-empty');
  const mountedWorker = await mountWorker(worker, { host });
  const view = await mount(panel, { host, panelId: 'panel-mounted-empty-workspace' });
  try {
    await waitFor(() => view.find({ label: 'No LaTeX project found' }), 5000);
    await flush();
    assert.equal(view.findAll({ label: 'Scan again' }).length, 1);
    assert.equal(view.find({ type: 'Select', label: 'Project' }), null);
    assertNoWorkspaceDropdown(view);

    await mkdir(path.join(temp.root, 'fresh'));
    await writeFile(path.join(temp.root, 'fresh', 'main.tex'), MAIN_TEX('Fresh Heading'));
    await view.press({ label: 'Scan again' });
    await waitFor(() => view.find({ text: 'Fresh Heading' }), 5000);
    await waitFor(() => view.find({ type: 'Select', label: 'Main file' }), 5000);
    await flush();
    const tree = JSON.stringify(view.tree());
    assert.equal(view.find({ type: 'Select', label: 'Project' }), null);
    assert.equal(view.valueOf({ label: 'Main file' }), 'main.tex');
    assert.match(tree, /fresh/);
    assertManagedConnection(view);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.warnings, []);
    assert.deepEqual(mountedWorker.refusals, []);
  } finally {
    await view.unmount();
    await mountedWorker.deactivate();
    await temp.cleanup();
  }
});
