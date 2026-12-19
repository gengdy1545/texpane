// Run the packaged worker in this process with an isolated local workspace.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import activate, { deactivate } from '../plugin/dist/worker.mjs';

const read = fs.readFile;
let reads = 0;
fs.readFile = (...args) => {
  if (String(args[0]).endsWith('.tex')) reads++;
  return read(...args);
};

async function measure(action) {
  reads = 0;
  const start = performance.now();
  const result = await action();
  return { ms: Number((performance.now() - start).toFixed(2)), reads, result };
}

async function run(count) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'texpane-bench-'));
  const root = path.join(tmp, 'project');
  const id = 'benchmark';
  const handlers = new Map();
  let latest;
  const request = (name, data = {}) =>
    handlers.get('texpane.' + name)({ workspaceId: id, ...data }, { panel: { id: 'editor' } });
  const target = 'part-1.tex';
  const section = i => '\\section{Part ' + i + '}\n' + 'A short paragraph. 中文。\n'.repeat(20);
  try {
    process.env.TEXPANE_STATE_DIR = path.join(tmp, 'state');
    await fs.mkdir(root);
    const lines = ['\\documentclass{article}', '\\begin{document}'];
    for (let i = 1; i < count; i++) {
      await fs.writeFile(path.join(root, 'part-' + i + '.tex'), section(i));
      // Use the same bounded include graph for counting in large projects.
      if (i <= 100) lines.push('\\input{part-' + i + '}');
    }
    await fs.writeFile(path.join(root, 'main.tex'), [...lines, '\\end{document}'].join('\n'));
    activate({
      events: { on: () => ({ dispose() {} }) },
      host: {
        call: async method => {
          if (method === 'statusBar.update') return { ok: true };
          if (method === 'workspace.list')
            return {
              workspaces: [{ id, kind: 'folder', hostId: 'local', path: root, name: 'benchmark' }],
              truncated: false
            };
          if (method === 'workspace.readContext') return { workspaceId: id };
          throw new Error(method);
        }
      },
      panels: {
        handle: (key, fn) => handlers.set(key, fn),
        post: async (name, payload) => {
          if (name === 'texpane.stateChanged') latest = payload.state;
        }
      }
    });
    const open = await measure(() => request('getState'));
    assert.equal(open.result.mainFile, 'main.tex');
    const generation = open.result.selection.generation;
    assert.equal(typeof generation, 'number');
    const stateBytes = Buffer.byteLength(JSON.stringify(open.result));
    const text = section(1);
    const fingerprint = {
      length: text.length,
      hash: createHash('sha256').update(text).digest('hex'),
      head: text.slice(0, 512),
      tail: text.slice(-512)
    };
    const bind = await measure(() => request('editorInit', { fingerprint }));
    assert.equal(bind.result.path, target);
    const mode = await measure(() => request('updateConfig', { compileMode: 'manual', generation }));
    assert.equal(mode.result.config.compileMode, 'manual');
    const words = await measure(() => request('wordCount', { scope: 'project', generation }));
    assert.equal(words.result.stats.words.body.zh, Math.min(count - 1, 100) * 40);
    const edit = await measure(async () => {
      const start = performance.now();
      await fs.writeFile(path.join(root, target), text.replace('Part 1', 'Updated'));
      while (!latest?.outline.some(item => item.title === 'Updated')) {
        if (performance.now() - start > 10000) throw new Error('Outline did not update');
        await sleep(10);
      }
    });
    const metrics = { files: count, stateBytes };
    for (const [action, { ms, reads }] of Object.entries({ open, bind, mode, words, edit }))
      metrics[action] = { ms, reads };
    console.log(JSON.stringify(metrics));
    if (process.argv.includes('--check')) {
      assert.equal(mode.reads, 0, 'Changing compile mode read source files');
      assert.ok(bind.reads <= 1, 'Binding scanned unrelated files');
      assert.ok(edit.reads <= 3, 'A single edit caused excessive source reads');
    }
  } finally {
    await deactivate();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

try {
  for (const count of [10, 100, 1000]) await run(count);
} finally {
  fs.readFile = read;
}
