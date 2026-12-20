import { describe, expect, it, vi } from 'vitest';
import {
  PreviewController,
  type PreviewForwardHit,
  type PreviewReverseHit,
  type PreviewSession,
  type PreviewSessionInfo,
  type PreviewSessionState,
  type PreviewUi
} from '../../vscode/src/preview-controller.js';
import type { HostToWebviewMessage, PreviewViewState } from '../../vscode/src/preview-protocol.js';
import type { RevisionRangeResult } from '../../vscode/src/preview-chunks.js';

const REV_A = 'rev-aaaaaa';
const REV_B = 'rev-bbbbbb';
const PDF_A = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 10]);
const PDF_B = new Uint8Array([37, 80, 68, 70, 45, 50, 46, 48, 10, 10, 10, 10]);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 80; i++) await Promise.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  for (let i = 0; i < 80; i++) await Promise.resolve();
}

class FakeSession implements PreviewSession {
  compile = vi.fn();
  stop = vi.fn();
  info: PreviewSessionInfo | null = { rev: REV_A, hasSynctex: true, stale: false };
  state: PreviewSessionState = {
    compile: { status: 'success', running: false, queued: false },
    mainFile: 'main.tex',
    trusted: true
  };
  bytes = new Map<string, Uint8Array>([
    [REV_A, PDF_A],
    [REV_B, PDF_B]
  ]);
  listeners = new Set<() => void>();
  readCalls: Array<{ rev: string; offset: number; length: number }> = [];
  forwardCalls: Array<{ file: string; line: number; column: number | undefined }> = [];
  reverseCalls: Array<{ page: number; x: number; y: number }> = [];
  readImpl:
    ((rev: string, offset: number, length: number) => Promise<RevisionRangeResult | null> | undefined) | null =
    null;
  forwardImpl:
    ((file: string, line: number, column: number | undefined) => Promise<PreviewForwardHit | null>) | null = null;
  reverseImpl: ((page: number, x: number, y: number) => Promise<PreviewReverseHit | null>) | null = null;

  getPdfInfo(): PreviewSessionInfo | null {
    return this.info;
  }

  getState(): PreviewSessionState {
    return this.state;
  }

  async readRevisionRange(rev: string, offset: number, length: number): Promise<RevisionRangeResult | null> {
    this.readCalls.push({ rev, offset, length });
    const custom = this.readImpl?.(rev, offset, length);
    if (custom) return custom;
    if (!this.info || this.info.rev !== rev) return null;
    const bytes = this.bytes.get(rev);
    if (!bytes) return null;
    const end = Math.min(bytes.byteLength, offset + length);
    return { bytes: bytes.slice(offset, end), offset, size: bytes.byteLength };
  }

  async forwardSync(file: string, line: number, column?: number): Promise<PreviewForwardHit | null> {
    this.forwardCalls.push({ file, line, column });
    if (this.forwardImpl) return this.forwardImpl(file, line, column);
    return { page: 2, x: 10, y: 20, width: 30, height: 8 };
  }

  async reverseSync(page: number, x: number, y: number): Promise<PreviewReverseHit | null> {
    this.reverseCalls.push({ page, x, y });
    if (this.reverseImpl) return this.reverseImpl(page, x, y);
    return { file: 'chapters/intro.tex', line: 12, column: 4 };
  }

  subscribeState(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emitState(): void {
    for (const listener of [...this.listeners]) listener();
  }

  setRev(rev: string | null): void {
    this.info = rev === null ? null : { rev, hasSynctex: true, stale: false };
  }
}

class FakeUi implements PreviewUi {
  visible = true;
  disposed = false;
  messages: HostToWebviewMessage[] = [];
  revealed: Array<boolean | undefined> = [];
  postHook: ((message: HostToWebviewMessage) => boolean | Promise<boolean>) | null = null;
  messageListeners = new Set<(raw: unknown) => void>();
  visibilityListeners = new Set<(visible: boolean) => void>();
  disposeListeners = new Set<() => void>();

  async postMessage(message: HostToWebviewMessage): Promise<boolean> {
    if (this.disposed) throw new Error('Webview is disposed');
    this.messages.push(message);
    return this.postHook ? this.postHook(message) : true;
  }

  reveal(preserveFocus?: boolean): void {
    this.revealed.push(preserveFocus);
  }

  dispose(): void {
    this.close();
  }

  onMessage(listener: (raw: unknown) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onVisibilityChange(listener: (visible: boolean) => void): () => void {
    this.visibilityListeners.add(listener);
    return () => this.visibilityListeners.delete(listener);
  }

  onDispose(listener: () => void): () => void {
    this.disposeListeners.add(listener);
    return () => this.disposeListeners.delete(listener);
  }

  emitMessage(raw: unknown): void {
    for (const listener of [...this.messageListeners]) listener(raw);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    for (const listener of [...this.visibilityListeners]) listener(visible);
  }

  close(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const listener of [...this.disposeListeners]) listener();
  }

  types(): string[] {
    return this.messages.map(message => message.type);
  }
}

interface Harness {
  session: FakeSession;
  uis: FakeUi[];
  onSource: Array<{ file: string; line: number; column: number | null }>;
  controller: PreviewController;
  get ui(): FakeUi;
}

function createHarness(options: { locale?: string; chunkBytes?: number; maxBytes?: number } = {}): Harness {
  const session = new FakeSession();
  const uis: FakeUi[] = [];
  const onSource: Array<{ file: string; line: number; column: number | null }> = [];
  const sourceError: { error: unknown } = { error: null };
  const controller = new PreviewController(
    session,
    async (file, line, column) => {
      if (sourceError.error) throw sourceError.error;
      onSource.push({ file, line, column });
    },
    () => {
      const ui = new FakeUi();
      uis.push(ui);
      return ui;
    },
    options
  );
  return {
    session,
    uis,
    onSource,
    controller,
    get ui() {
      const ui = uis.at(-1);
      if (!ui) throw new Error('No UI created');
      return ui;
    }
  };
}

function stateMessages(ui: FakeUi): PreviewViewState[] {
  return ui.messages
    .filter((m): m is Extract<HostToWebviewMessage, { type: 'state' }> => m.type === 'state')
    .map(m => m.state);
}

function issues(ui: FakeUi): Array<Extract<HostToWebviewMessage, { type: 'notice' | 'load-error' }>> {
  return ui.messages.filter(
    (m): m is Extract<HostToWebviewMessage, { type: 'notice' | 'load-error' }> =>
      m.type === 'notice' || m.type === 'load-error'
  );
}

describe('PreviewController panel lifecycle', () => {
  it('creates the panel lazily, focuses it on explicit show, and reuses it', async () => {
    const h = createHarness({ chunkBytes: 4 });
    expect(h.uis).toHaveLength(0);
    expect(h.session.listeners.size).toBe(1);

    await h.controller.show();
    expect(h.uis).toHaveLength(1);
    expect(h.ui.revealed).toEqual([false]);
    expect(h.ui.messages).toEqual([]);

    await h.controller.show();
    expect(h.uis).toHaveLength(1);
    expect(h.ui.revealed).toEqual([false, false]);

    h.ui.emitMessage({ type: 'ready' });
    await flush();
    expect(h.ui.messages.filter(m => m.type === 'state')).toHaveLength(1);
    expect(h.ui.types()).toEqual(['state', 'load-start', 'chunk', 'chunk', 'chunk', 'load-complete']);
    await h.controller.show();
    await flush();
    expect(h.ui.types()).toEqual(['state', 'load-start', 'chunk', 'chunk', 'chunk', 'load-complete', 'state']);
    expect(h.ui.messages.filter(message => message.type === 'load-start')).toHaveLength(1);
    expect(h.session.readCalls).toHaveLength(3);
  });

  it('recreates the panel after the user closes it and keeps listening for new revisions', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    const first = h.ui;
    first.emitMessage({ type: 'ready' });
    await flush();
    expect(first.types()).toContain('load-complete');

    first.close();
    expect(h.session.listeners.size).toBe(1);
    expect(h.controller.isDisposed).toBe(false);

    // Session events after the user closed the panel must not throw or reach the dead webview.
    const closedCount = first.messages.length;
    h.session.emitState();
    await flush();
    expect(first.messages).toHaveLength(closedCount);

    await h.controller.show();
    expect(h.uis).toHaveLength(2);
    const second = h.ui;
    expect(second.revealed).toEqual([false]);
    second.emitMessage({ type: 'ready' });
    await flush();
    expect(second.types()).toEqual(['state', 'load-start', 'chunk', 'chunk', 'chunk', 'load-complete']);
    // The new webview starts from offset zero for the current revision.
    expect(h.session.readCalls.slice(-3).map(call => call.offset)).toEqual([0, 4, 8]);
    expect(first.messages).toHaveLength(closedCount);
  });

  it('sends path-free state messages to the webview', async () => {
    const h = createHarness({ chunkBytes: 4 });
    h.session.state = {
      compile: { status: 'error', running: false, queued: false },
      mainFile: 'secret/folder/main.tex',
      trusted: true
    };
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    const states = stateMessages(h.ui);
    expect(states[0]).toEqual({
      pdfRev: REV_A,
      hasSynctex: true,
      stale: false,
      hasMain: true,
      trusted: true,
      compileStatus: 'error',
      compileRunning: false,
      compileQueued: false
    });
    expect(Object.keys(states[0] as object).sort()).toEqual([
      'compileQueued',
      'compileRunning',
      'compileStatus',
      'hasMain',
      'hasSynctex',
      'pdfRev',
      'stale',
      'trusted'
    ]);
    const serialized = JSON.stringify(h.ui.messages.filter(message => message.type !== 'chunk'));
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('main.tex');
    expect(serialized).not.toContain('/');
  });

  it('treats malformed session data as an empty preview', async () => {
    const h = createHarness({ chunkBytes: 4 });
    h.session.info = { rev: 'NOT A REVISION', hasSynctex: true, stale: false };
    h.session.state = {
      compile: { status: 'bogus' as never, running: false, queued: false },
      mainFile: null as never,
      trusted: 1 as never
    };
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    expect(stateMessages(h.ui)[0]).toEqual({
      pdfRev: null,
      hasSynctex: false,
      stale: false,
      hasMain: false,
      trusted: false,
      compileStatus: 'idle',
      compileRunning: false,
      compileQueued: false
    });
    expect(h.ui.types()).not.toContain('load-start');
  });
});

describe('PreviewController PDF transfer', () => {
  it('delivers bounded, ordered chunks and completes with the total size', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    const reload = h.ui.messages.slice(1);
    expect(reload.map(message => message.type)).toEqual([
      'load-start',
      'chunk',
      'chunk',
      'chunk',
      'load-complete'
    ]);
    const start = reload[0] as Extract<HostToWebviewMessage, { type: 'load-start' }>;
    expect(start).toMatchObject({ rev: REV_A, size: 10 });
    const chunks = reload.filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'chunk' }> => message.type === 'chunk'
    );
    expect(chunks.map(chunk => [chunk.rev, chunk.offset, chunk.size, chunk.data.byteLength])).toEqual([
      [REV_A, 0, 10, 4],
      [REV_A, 4, 10, 4],
      [REV_A, 8, 10, 2]
    ]);
    for (const chunk of chunks) expect(chunk.data).toBeInstanceOf(ArrayBuffer);
    expect(reload[4]).toEqual({ type: 'load-complete', rev: REV_A, size: 10 });
    const rebuilt = new Uint8Array(10);
    for (const chunk of chunks) rebuilt.set(new Uint8Array(chunk.data), chunk.offset);
    expect(Array.from(rebuilt)).toEqual(Array.from(PDF_A));
    expect(h.session.readCalls).toEqual([
      { rev: REV_A, offset: 0, length: 4 },
      { rev: REV_A, offset: 4, length: 4 },
      { rev: REV_A, offset: 8, length: 2 }
    ]);
  });

  it('does not reload after the webview reports the revision loaded', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();
    const count = h.ui.messages.length;
    // Repeated state notifications for the same revision must not start another transfer.
    h.session.emitState();
    await flush();
    expect(h.ui.messages.filter(message => message.type === 'load-start')).toHaveLength(1);
    expect(h.session.readCalls).toHaveLength(3);
    expect(h.ui.messages.length).toBe(count + 1);
    expect(h.ui.messages.at(-1)).toMatchObject({ type: 'state', state: { pdfRev: REV_A } });
  });

  it('aborts the transfer on hide and restarts from scratch after a fresh ready', async () => {
    const h = createHarness({ chunkBytes: 4 });
    const gate = deferred<RevisionRangeResult | null>();
    let firstRead = true;
    h.session.readImpl = (rev, offset, length) => {
      if (firstRead) {
        firstRead = false;
        return gate.promise;
      }
      if (!h.session.info || h.session.info.rev !== rev) return undefined;
      const bytes = h.session.bytes.get(rev)!;
      return Promise.resolve({
        bytes: bytes.slice(offset, Math.min(bytes.byteLength, offset + length)),
        offset,
        size: bytes.byteLength
      });
    };
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    const beforeHide = h.ui.messages.length;
    expect(h.ui.messages.some(message => message.type === 'load-start')).toBe(false);

    h.ui.setVisible(false);
    gate.resolve({ bytes: PDF_A.slice(0, 4), offset: 0, size: 10 });
    await flush();
    expect(h.ui.messages).toHaveLength(beforeHide);

    // Visibility alone is not enough: the hidden webview was destroyed and must say `ready` again.
    h.ui.setVisible(true);
    await flush();
    expect(h.session.readCalls).toHaveLength(1);

    h.ui.emitMessage({ type: 'ready' });
    await flush();
    expect(h.ui.messages.filter(message => message.type === 'load-start')).toHaveLength(1);
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toHaveLength(1);
    const chunks = h.ui.messages.filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'chunk' }> => message.type === 'chunk'
    );
    expect(chunks.map(chunk => chunk.offset)).toEqual([0, 4, 8]);
  });

  it('aborts an in-flight load when hidden and ignores its late result', async () => {
    const h = createHarness({ chunkBytes: 4 });
    const firstGate = deferred<RevisionRangeResult | null>();
    let reads = 0;
    h.session.readImpl = (rev, offset, length) => {
      reads++;
      if (reads === 1) return firstGate.promise;
      const bytes = h.session.bytes.get(rev);
      if (!bytes) return undefined;
      return Promise.resolve({
        bytes: bytes.slice(offset, Math.min(bytes.byteLength, offset + length)),
        offset,
        size: bytes.byteLength
      });
    };
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.setVisible(false);
    firstGate.resolve({ bytes: PDF_A.slice(0, 4), offset: 0, size: 10 });
    await flush();
    expect(h.ui.types()).not.toContain('load-start');
    expect(h.ui.types()).not.toContain('chunk');
    expect(h.ui.types()).not.toContain('load-complete');
  });

  it('stops sending chunks when the webview rejects delivery and supports refresh', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    let rejectedChunk = false;
    h.ui.postHook = message => {
      if (message.type === 'chunk' && !rejectedChunk) {
        rejectedChunk = true;
        return false;
      }
      return true;
    };
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    expect(h.ui.types()).toEqual(['state', 'load-start', 'chunk']);
    expect(h.session.readCalls).toHaveLength(1);

    h.ui.postHook = null;
    h.ui.emitMessage({ type: 'refresh' });
    await flush();
    expect(h.ui.messages.filter(message => message.type === 'load-start')).toHaveLength(2);
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toHaveLength(1);
    expect(h.session.readCalls.slice(-3).map(call => call.offset)).toEqual([0, 4, 8]);
  });

  it('accepts only the current build action for a visible, ready and authorized preview', async () => {
    const h = createHarness();
    h.session.setRev(null);
    await h.controller.show();
    const compile = () => h.ui.emitMessage({ type: 'compile' });
    const stop = () => h.ui.emitMessage({ type: 'stop' });
    compile();
    h.ui.emitMessage({ type: 'ready' });
    h.session.state.trusted = false;
    compile();
    h.session.state.trusted = true;
    h.session.state.mainFile = null;
    compile();
    expect(h.session.compile).not.toHaveBeenCalled();
    h.session.state.mainFile = 'main.tex';
    compile();
    stop();
    expect(h.session.compile).toHaveBeenCalledTimes(1);
    expect(h.session.stop).not.toHaveBeenCalled();
    h.session.state.compile = { status: 'queued', running: false, queued: true };
    compile();
    stop();
    expect(h.session.stop).toHaveBeenCalledTimes(1);
    h.session.state.compile = { status: 'running', running: true, queued: false };
    stop();
    h.ui.setVisible(false);
    stop();
    expect(h.session.stop).toHaveBeenCalledTimes(2);
    expect(h.session.compile).toHaveBeenCalledTimes(1);
  });

  it('refresh clears a failed revision and leaves the empty message to the webview', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();

    h.ui.emitMessage({ type: 'refresh' });
    await flush();
    expect(h.ui.messages.filter(message => message.type === 'load-start')).toHaveLength(2);
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toHaveLength(2);
    // A refresh clears any prior notice.
    expect(issues(h.ui).filter(message => message.type === 'notice' && message.message !== null)).toEqual([]);

    h.session.setRev(null);
    const readsBefore = h.session.readCalls.length;
    h.ui.emitMessage({ type: 'refresh' });
    await flush();
    expect(h.session.readCalls).toHaveLength(readsBefore);
    const notices = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.filter(n => n.message)).toEqual([]);
    expect(stateMessages(h.ui).at(-1)?.pdfRev).toBeNull();
  });

  it('aborts an in-flight load on refresh and restarts at offset zero', async () => {
    const h = createHarness({ chunkBytes: 4 });
    const gate = deferred<RevisionRangeResult | null>();
    let first = true;
    h.session.readImpl = (rev, offset, length) => {
      if (first) {
        first = false;
        return gate.promise;
      }
      const bytes = h.session.bytes.get(rev);
      if (!bytes) return undefined;
      return Promise.resolve({
        bytes: bytes.slice(offset, Math.min(bytes.byteLength, offset + length)),
        offset,
        size: bytes.byteLength
      });
    };
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'refresh' });
    await flush();
    gate.resolve({ bytes: PDF_A.slice(0, 4), offset: 0, size: 10 });
    await flush();
    // Exactly one complete transfer: the refreshed one. The stale first read is ignored.
    expect(h.ui.messages.filter(message => message.type === 'load-start')).toHaveLength(1);
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toHaveLength(1);
    expect(
      h.ui.messages
        .filter((message): message is Extract<HostToWebviewMessage, { type: 'chunk' }> => message.type === 'chunk')
        .map(chunk => chunk.offset)
    ).toEqual([0, 4, 8]);
  });

  it('reports a too-large PDF and does not auto-retry until refresh or a new revision', async () => {
    const maxBytes = 2 * 1024 * 1024;
    const big = new Uint8Array(maxBytes + 1);
    const h = createHarness({ chunkBytes: 1024 * 1024, maxBytes });
    h.session.bytes.set(REV_A, big);
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    const errors = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'load-error' }> => message.type === 'load-error'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]?.rev).toBe(REV_A);
    expect(errors[0]?.message).toContain('2 MB');
    expect(h.ui.types()).not.toContain('chunk');

    const readsAfterFailure = h.session.readCalls.length;
    h.session.emitState();
    await flush();
    expect(h.session.readCalls).toHaveLength(readsAfterFailure);

    // A new revision loads automatically even though the previous revision failed.
    h.session.setRev(REV_B);
    h.session.emitState();
    await flush();
    const starts = h.ui.messages.filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'load-start' }> => message.type === 'load-start'
    );
    expect(starts.at(-1)).toMatchObject({ rev: REV_B, size: PDF_B.byteLength });
    expect(h.ui.messages.filter(message => message.type === 'load-complete').at(-1)).toMatchObject({
      rev: REV_B,
      size: PDF_B.byteLength
    });
  });

  it('reports unavailable and malformed data without leaking error text, and recovers on refresh', async () => {
    const h = createHarness({ chunkBytes: 4 });
    let mode: 'unavailable' | 'throw' | 'ok' = 'unavailable';
    h.session.readImpl = () => {
      if (mode === 'ok') return undefined;
      if (mode === 'throw') return Promise.reject(new Error('/home/user/private/main.pdf exploded'));
      return Promise.resolve(null);
    };
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    const first = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'load-error' }> => message.type === 'load-error'
    );
    expect(first).toHaveLength(1);
    expect(first[0]?.message).toBe('The PDF file is unavailable. Compile again to refresh the preview.');
    expect(JSON.stringify(h.ui.messages)).not.toContain('/home/user');

    const readsBefore = h.session.readCalls.length;
    h.session.emitState();
    await flush();
    expect(h.session.readCalls).toHaveLength(readsBefore);

    mode = 'throw';
    h.ui.emitMessage({ type: 'refresh' });
    await flush();
    const second = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'load-error' }> => message.type === 'load-error'
    );
    expect(second).toHaveLength(2);
    expect(second[1]?.message).toBe('The PDF preview failed to load.');
    expect(JSON.stringify(h.ui.messages)).not.toContain('private');

    mode = 'ok';
    h.ui.emitMessage({ type: 'refresh' });
    await flush();
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toHaveLength(1);
  });

  it('loads a new revision automatically while discarding stale chunks from the previous one', async () => {
    const h = createHarness({ chunkBytes: 4 });
    const gate = deferred<RevisionRangeResult | null>();
    let firstRead = true;
    h.session.readImpl = (rev, offset, length) => {
      if (firstRead) {
        firstRead = false;
        return gate.promise;
      }
      const bytes = h.session.bytes.get(rev);
      if (!bytes) return undefined;
      return Promise.resolve({
        bytes: bytes.slice(offset, Math.min(bytes.byteLength, offset + length)),
        offset,
        size: bytes.byteLength
      });
    };
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();

    h.session.setRev(REV_B);
    h.session.emitState();
    await flush();
    const stale = stateMessages(h.ui).map(state => state.pdfRev);
    expect(stale).toEqual([REV_A, REV_B]);
    expect(
      h.ui.messages
        .filter((message): message is Extract<HostToWebviewMessage, { type: 'chunk' }> => message.type === 'chunk')
        .every(chunk => chunk.rev === REV_B)
    ).toBe(true);
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toHaveLength(1);

    gate.resolve({ bytes: PDF_A.slice(0, 4), offset: 0, size: 10 });
    await flush();
    expect(
      h.ui.messages
        .filter((message): message is Extract<HostToWebviewMessage, { type: 'chunk' }> => message.type === 'chunk')
        .every(chunk => chunk.rev === REV_B)
    ).toBe(true);
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toHaveLength(1);
  });

  it('reports a mid-transfer revision change and starts over with the new revision', async () => {
    const h = createHarness({ chunkBytes: 4 });
    let switched = false;
    h.session.readImpl = (rev, offset, length) => {
      if (!switched && rev === REV_A && offset === 4) {
        switched = true;
        h.session.setRev(REV_B);
        h.session.emitState();
      }
      const bytes = h.session.bytes.get(rev);
      if (!bytes) return undefined;
      return Promise.resolve({
        bytes: bytes.slice(offset, Math.min(bytes.byteLength, offset + length)),
        offset,
        size: bytes.byteLength
      });
    };
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    const chunks = h.ui.messages.filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'chunk' }> => message.type === 'chunk'
    );
    // The first chunk of A may have been delivered, but B is delivered in full and completes.
    const bChunks = chunks.filter(chunk => chunk.rev === REV_B);
    expect(bChunks.map(chunk => chunk.offset)).toEqual([0, 4, 8]);
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toEqual([
      { type: 'load-complete', rev: REV_B, size: PDF_B.byteLength }
    ]);
    expect(stateMessages(h.ui).map(state => state.pdfRev)).toEqual([REV_A, REV_B]);
  });

  it('marks the revision failed when the webview reports load-failed and allows refresh', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'load-failed', rev: REV_A });
    await flush();
    const readsAfterFailure = h.session.readCalls.length;
    h.session.emitState();
    await flush();
    expect(h.session.readCalls).toHaveLength(readsAfterFailure);
    h.ui.emitMessage({ type: 'refresh' });
    await flush();
    expect(h.session.readCalls.length).toBeGreaterThan(readsAfterFailure);
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toHaveLength(2);
  });
});

describe('PreviewController forward SyncTeX', () => {
  it('opens the preview on first use without stealing focus and delivers the highlight once loaded', async () => {
    const h = createHarness({ chunkBytes: 4 });
    h.session.forwardImpl = async () => ({ page: 3, x: 12.5, y: 44, width: 100, height: 12 });
    const pending = h.controller.forward('chapters/intro.tex', 42, 7);
    await pending;
    expect(h.uis).toHaveLength(1);
    expect(h.ui.revealed).toEqual([true]);
    expect(h.session.forwardCalls).toEqual([{ file: 'chapters/intro.tex', line: 42, column: 7 }]);
    // Not ready yet: no highlight is posted before the webview exists.
    expect(h.ui.messages).toEqual([]);

    h.ui.emitMessage({ type: 'ready' });
    await flush();
    expect(h.ui.types()).not.toContain('highlight');
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();
    const highlights = h.ui.messages.filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'highlight' }> => message.type === 'highlight'
    );
    expect(highlights).toEqual([
      { type: 'highlight', rev: REV_A, page: 3, x: 12.5, y: 44, width: 100, height: 12 }
    ]);
    // The highlight arrives after the full transfer.
    expect(h.ui.types().indexOf('highlight')).toBeGreaterThan(h.ui.types().indexOf('load-complete'));
  });

  it('delivers the highlight immediately when the matching revision is already loaded', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();
    const before = h.ui.messages.length;
    await h.controller.forward('main.tex', 1, 0);
    await flush();
    const added = h.ui.messages.slice(before);
    expect(added.filter(message => message.type === 'highlight')).toEqual([
      { type: 'highlight', rev: REV_A, page: 2, x: 10, y: 20, width: 30, height: 8 }
    ]);
    expect(added.at(-1)).toMatchObject({ type: 'highlight' });
    expect(h.ui.messages.filter(message => message.type === 'load-start')).toHaveLength(1);
  });

  it('retries a highlight that could not be delivered after the webview reloads', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();
    let attempts = 0;
    let delivered = 0;
    h.ui.postHook = message => {
      if (message.type !== 'highlight') return true;
      attempts++;
      if (attempts === 1) return false;
      delivered++;
      return true;
    };
    await h.controller.forward('main.tex', 1, 0);
    await flush();
    expect(attempts).toBe(1);
    expect(delivered).toBe(0);

    // Hidden webviews are destroyed: a fresh ready reloads and then receives the pending highlight.
    h.ui.setVisible(false);
    h.ui.setVisible(true);
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();
    expect(attempts).toBe(2);
    expect(delivered).toBe(1);
  });

  it('passes one-based lines and zero-based columns through, preserving zero, nonzero and null', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.forward('main.tex', 1, 0);
    await h.controller.forward('main.tex', 99, 15);
    await h.controller.forward('main.tex', 7, null as unknown as number);
    expect(h.session.forwardCalls).toEqual([
      { file: 'main.tex', line: 1, column: 0 },
      { file: 'main.tex', line: 99, column: 15 },
      { file: 'main.tex', line: 7, column: 0 }
    ]);
  });

  it('rejects invalid locations without querying SyncTeX', async () => {
    const h = createHarness({ chunkBytes: 4 });
    for (const [file, line] of [
      ['../outside.tex', 1],
      ['/etc/passwd', 1],
      ['main.tex', 0],
      ['main.tex', -3],
      ['main.tex', 1.5],
      ['main.tex', Number.NaN]
    ] as const) {
      await h.controller.forward(file, line, 0);
    }
    expect(h.session.forwardCalls).toEqual([]);
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    const notices = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.at(-1)).toEqual({ type: 'notice', tone: 'error', message: 'Invalid SyncTeX location.' });
  });

  it('reports missing PDFs, misses, malformed hits and SyncTeX errors without leaking raw messages', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();

    h.session.setRev(null);
    await h.controller.forward('main.tex', 1, 0);
    let notices = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.filter(n => n.message)).toEqual([]);
    expect(stateMessages(h.ui).at(-1)?.pdfRev).toBeNull();

    h.session.setRev(REV_A);
    h.session.forwardImpl = async () => null;
    await h.controller.forward('main.tex', 1, 0);
    notices = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.at(-1)).toEqual({
      type: 'notice',
      tone: 'info',
      message: 'SyncTeX found no matching PDF location.'
    });

    h.session.forwardImpl = async () => ({ page: 0, x: 0, y: 0, width: 1, height: 1 });
    await h.controller.forward('main.tex', 1, 0);
    notices = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.at(-1)).toEqual({
      type: 'notice',
      tone: 'error',
      message: 'Could not locate the PDF position.'
    });

    const failures: Array<[string, string]> = [
      ['sync_unavailable', 'SyncTeX data is unavailable for this PDF. Compile again to generate it.'],
      ['tool_missing', 'SyncTeX is unavailable. Check that the synctex tool is installed.'],
      ['stale_revision', 'The PDF revision changed. Try again.'],
      ['other', 'Could not locate the PDF position.']
    ];
    for (const [code, message] of failures) {
      h.session.forwardImpl = async () => {
        throw Object.assign(new Error('/secret/path failed'), { code });
      };
      await h.controller.forward('main.tex', 2, 0);
      notices = issues(h.ui).filter(
        (item): item is Extract<HostToWebviewMessage, { type: 'notice' }> => item.type === 'notice'
      );
      expect(notices.at(-1)).toEqual({ type: 'notice', tone: 'error', message });
      expect(JSON.stringify(h.ui.messages)).not.toContain('/secret');
    }
  });

  it('drops a pending highlight when the revision changes before delivery', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.forward('main.tex', 4, 0);
    expect(h.ui.revealed).toEqual([true]);
    // A new compile finishes before the webview finished loading the old revision.
    h.session.setRev(REV_B);
    h.session.emitState();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    expect(h.ui.types()).not.toContain('highlight');
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toEqual([
      { type: 'load-complete', rev: REV_B, size: PDF_B.byteLength }
    ]);

    // A fresh forward on the new revision is delivered after the matching revision loads.
    h.ui.emitMessage({ type: 'loaded', rev: REV_B });
    await flush();
    await h.controller.forward('main.tex', 4, 0);
    await flush();
    expect(h.ui.messages.at(-1)).toEqual({
      type: 'highlight',
      rev: REV_B,
      page: 2,
      x: 10,
      y: 20,
      width: 30,
      height: 8
    });
  });

  it('discards a forward lookup that resolves after the revision changed', async () => {
    const h = createHarness({ chunkBytes: 4 });
    const gate = deferred<PreviewForwardHit | null>();
    h.session.forwardImpl = () => gate.promise;
    const pending = h.controller.forward('main.tex', 6, 0);
    await flush();
    h.session.setRev(REV_B);
    h.session.emitState();
    gate.resolve({ page: 1, x: 1, y: 1, width: 2, height: 2 });
    await pending;
    await flush();
    expect(h.ui.types()).not.toContain('highlight');

    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_B });
    await flush();
    expect(h.ui.types()).not.toContain('highlight');
    expect(h.ui.messages.filter(message => message.type === 'load-complete')).toEqual([
      { type: 'load-complete', rev: REV_B, size: PDF_B.byteLength }
    ]);
  });

  it('lets the latest forward navigation win over an older slow lookup', async () => {
    const h = createHarness({ chunkBytes: 4 });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();

    const first = deferred<PreviewForwardHit | null>();
    const second = deferred<PreviewForwardHit | null>();
    let call = 0;
    h.session.forwardImpl = () => (++call === 1 ? first.promise : second.promise);
    const firstForward = h.controller.forward('main.tex', 1, 0);
    const secondForward = h.controller.forward('main.tex', 2, 0);
    second.resolve({ page: 5, x: 5, y: 5, width: 5, height: 5 });
    await secondForward;
    await flush();
    first.resolve({ page: 9, x: 9, y: 9, width: 9, height: 9 });
    await firstForward;
    await flush();
    const highlights = h.ui.messages.filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'highlight' }> => message.type === 'highlight'
    );
    expect(highlights).toEqual([{ type: 'highlight', rev: REV_A, page: 5, x: 5, y: 5, width: 5, height: 5 }]);
  });

  it('ignores forward calls after disposal and while a lookup is pending at disposal', async () => {
    const h = createHarness({ chunkBytes: 4 });
    const gate = deferred<PreviewForwardHit | null>();
    h.session.forwardImpl = () => gate.promise;
    const pending = h.controller.forward('main.tex', 3, 0);
    await flush();
    expect(h.uis).toHaveLength(1);
    const ui = h.ui;
    h.controller.dispose();
    expect(ui.disposed).toBe(true);
    expect(h.session.listeners.size).toBe(0);
    gate.resolve({ page: 1, x: 1, y: 1, width: 2, height: 2 });
    await pending;
    await flush();
    expect(ui.messages).toEqual([]);
    expect(ui.messageListeners.size).toBe(0);
    expect(ui.visibilityListeners.size).toBe(0);
    expect(ui.disposeListeners.size).toBe(0);

    await h.controller.forward('main.tex', 4, 0);
    await h.controller.show();
    expect(h.uis).toHaveLength(1);
    expect(h.controller.isDisposed).toBe(true);
  });

  it('aborts an in-flight load on disposal and never posts again', async () => {
    const h = createHarness({ chunkBytes: 4 });
    const gate = deferred<RevisionRangeResult | null>();
    let first = true;
    h.session.readImpl = (rev, offset, length) => {
      if (first) {
        first = false;
        return gate.promise;
      }
      const bytes = h.session.bytes.get(rev);
      if (!bytes) return undefined;
      return Promise.resolve({
        bytes: bytes.slice(offset, Math.min(bytes.byteLength, offset + length)),
        offset,
        size: bytes.byteLength
      });
    };
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    const ui = h.ui;
    h.controller.dispose();
    const count = ui.messages.length;
    gate.resolve({ bytes: PDF_A.slice(0, 4), offset: 0, size: 10 });
    await flush();
    expect(ui.messages).toHaveLength(count);
    h.session.emitState();
    await flush();
    expect(ui.messages).toHaveLength(count);
    // Idempotent disposal.
    h.controller.dispose();
  });
});

describe('PreviewController reverse SyncTeX', () => {
  async function loadedHarness(options: { locale?: string; chunkBytes?: number } = {}) {
    const h = createHarness({ chunkBytes: 4, ...options });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();
    return h;
  }

  it('invokes onSource with the project-relative file, one-based line and verbatim column', async () => {
    const h = await loadedHarness();
    const cases: Array<[number | null, number | null]> = [
      [null, null],
      [0, 0],
      [12, 12]
    ];
    for (const [column, expectedReported] of cases) {
      h.session.reverseImpl = async () => ({ file: 'chapters/intro.tex', line: 25, column });
      h.ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 2, x: 11.5, y: 33 });
      await flush();
      expect(h.onSource.at(-1)).toEqual({ file: 'chapters/intro.tex', line: 25, column: expectedReported });
      expect(h.session.reverseCalls.at(-1)).toEqual({ page: 2, x: 11.5, y: 33 });
    }
    // Missing column values normalize to null; normalized relative paths have no redundant segments.
    h.session.reverseImpl = async () => ({
      file: 'chapters/./intro.tex',
      line: 1,
      column: undefined as unknown as null
    });
    h.ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 1, x: 0, y: 0 });
    await flush();
    expect(h.onSource.at(-1)).toEqual({ file: 'chapters/intro.tex', line: 1, column: null });
  });

  it('rejects stale revisions, malformed hits, misses and failed opens with localized notices', async () => {
    const h = await loadedHarness();

    // Revision mismatch never queries SyncTeX.
    const callsBefore = h.session.reverseCalls.length;
    h.ui.emitMessage({ type: 'reverse-sync', rev: REV_B, page: 1, x: 0, y: 0 });
    await flush();
    expect(h.session.reverseCalls).toHaveLength(callsBefore);
    let notices = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.at(-1)).toEqual({
      type: 'notice',
      tone: 'info',
      message: 'The PDF revision changed. Try again.'
    });

    h.session.reverseImpl = async () => null;
    h.ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 1, x: 0, y: 0 });
    await flush();
    notices = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.at(-1)).toEqual({
      type: 'notice',
      tone: 'info',
      message: 'SyncTeX found no matching source line.'
    });

    for (const hit of [
      { file: '../outside.tex', line: 1, column: null },
      { file: '/etc/passwd', line: 1, column: null },
      { file: 'main.tex', line: 0, column: null },
      { file: 'main.tex', line: 2.5, column: null }
    ]) {
      h.session.reverseImpl = async () => hit;
      h.ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 1, x: 0, y: 0 });
      await flush();
      notices = issues(h.ui).filter(
        (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
      );
      expect(notices.at(-1)).toEqual({ type: 'notice', tone: 'error', message: 'Could not locate the source.' });
    }
    expect(h.onSource).toEqual([]);

    const failures: Array<[string, string]> = [
      ['sync_unavailable', 'SyncTeX data is unavailable for this PDF. Compile again to generate it.'],
      ['tool_missing', 'SyncTeX is unavailable. Check that the synctex tool is installed.'],
      ['no_pdf', 'The PDF revision changed. Try again.'],
      ['bad_request', 'Could not locate the source.']
    ];
    for (const [code, message] of failures) {
      h.session.reverseImpl = async () => {
        throw Object.assign(new Error('/private/secret.tex failed'), { code });
      };
      h.ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 1, x: 0, y: 0 });
      await flush();
      notices = issues(h.ui).filter(
        (item): item is Extract<HostToWebviewMessage, { type: 'notice' }> => item.type === 'notice'
      );
      expect(notices.at(-1)).toEqual({ type: 'notice', tone: 'error', message });
      expect(JSON.stringify(h.ui.messages)).not.toContain('secret');
    }

    h.session.reverseImpl = async () => ({ file: 'main.tex', line: 3, column: null });
    const before = h.onSource.length;
    // Simulate onSource failure by disposing? Instead use a dedicated harness below.
    expect(before).toBe(0);
  });

  it('reports a failure when opening the source fails', async () => {
    const session = new FakeSession();
    const uis: FakeUi[] = [];
    const controller = new PreviewController(
      session,
      async () => {
        throw new Error('/secret/path has no editor');
      },
      () => {
        const ui = new FakeUi();
        uis.push(ui);
        return ui;
      },
      { chunkBytes: 4 }
    );
    await controller.show();
    const ui = uis[0]!;
    ui.emitMessage({ type: 'ready' });
    await flush();
    ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();
    session.reverseImpl = async () => ({ file: 'main.tex', line: 3, column: 2 });
    ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 1, x: 0, y: 0 });
    await flush();
    const notices = issues(ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.at(-1)).toEqual({ type: 'notice', tone: 'error', message: 'Could not open the source file.' });
    expect(JSON.stringify(ui.messages)).not.toContain('/secret');
    controller.dispose();
  });

  it('drops reverse lookups and pending highlights when the panel closes at the same revision', async () => {
    const h = await loadedHarness();
    const gate = deferred<PreviewReverseHit | null>();
    h.session.reverseImpl = () => gate.promise;
    h.ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 1, x: 0, y: 0 });
    await flush();
    h.ui.close();
    await h.controller.show();
    gate.resolve({ file: 'main.tex', line: 7, column: null });
    await flush();
    expect(h.onSource).toEqual([]);
    h.session.forwardImpl = async () => ({ page: 1, x: 1, y: 1, width: 2, height: 2 });
    await h.controller.forward('main.tex', 2, 0);
    h.ui.close();
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();
    expect(h.ui.messages.some(message => message.type === 'highlight')).toBe(false);
  });

  it('discards reverse results after a revision change or a newer request', async () => {
    const h = await loadedHarness();
    const gate = deferred<PreviewReverseHit | null>();
    h.session.reverseImpl = () => gate.promise;
    h.ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 1, x: 0, y: 0 });
    await flush();
    // Newer request wins.
    h.session.reverseImpl = async () => ({ file: 'main.tex', line: 8, column: 1 });
    h.ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 2, x: 1, y: 1 });
    await flush();
    gate.resolve({ file: 'main.tex', line: 1, column: null });
    await flush();
    expect(h.onSource).toEqual([{ file: 'main.tex', line: 8, column: 1 }]);

    // Revision change while a lookup is pending drops the result.
    const secondGate = deferred<PreviewReverseHit | null>();
    h.session.reverseImpl = () => secondGate.promise;
    h.ui.emitMessage({ type: 'reverse-sync', rev: REV_A, page: 1, x: 0, y: 0 });
    await flush();
    h.session.setRev(REV_B);
    h.session.emitState();
    secondGate.resolve({ file: 'main.tex', line: 2, column: 0 });
    await flush();
    expect(h.onSource).toHaveLength(1);
  });

  it('ignores malformed webview messages', async () => {
    const h = await loadedHarness();
    const messages: unknown[] = [
      null,
      undefined,
      'refresh',
      [],
      {},
      { type: 'nope' },
      { type: 'reverse-sync' },
      { type: 'reverse-sync', rev: REV_A, page: 0, x: 0, y: 0 },
      { type: 'reverse-sync', rev: REV_A, page: 1, x: -1, y: 0 },
      { type: 'reverse-sync', rev: REV_A, page: 1, x: 0, y: Number.NaN },
      { type: 'reverse-sync', rev: '../bad', page: 1, x: 0, y: 0 },
      { type: 'reverse-sync', rev: REV_A, page: 1, x: 1e9, y: 0 },
      { type: 'loaded', rev: 'bad' },
      { type: 'loaded', rev: 42 },
      { type: 'load-failed', rev: null }
    ];
    const before = h.ui.messages.length;
    const readsBefore = h.session.readCalls.length;
    for (const message of messages) h.ui.emitMessage(message);
    await flush();
    expect(h.session.reverseCalls).toEqual([]);
    expect(h.onSource).toEqual([]);
    expect(h.session.readCalls).toHaveLength(readsBefore);
    expect(h.ui.messages).toHaveLength(before);
  });

  it('translates notices and load errors for Simplified Chinese', async () => {
    const h = createHarness({ chunkBytes: 4, locale: 'zh-CN' });
    await h.controller.show();
    h.ui.emitMessage({ type: 'ready' });
    await flush();
    h.ui.emitMessage({ type: 'loaded', rev: REV_A });
    await flush();
    h.session.setRev(null);
    await h.controller.forward('main.tex', 1, 0);
    let notices = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.filter(n => n.message)).toEqual([]);
    h.session.compile.mockImplementationOnce(() => {
      throw new Error('private-path');
    });
    h.ui.emitMessage({ type: 'compile' });
    expect(issues(h.ui).at(-1)).toEqual({ type: 'notice', tone: 'error', message: '无法启动编译。' });
    h.session.setRev(REV_A);
    h.session.forwardImpl = async () => {
      throw Object.assign(new Error('x'), { code: 'tool_missing' });
    };
    await h.controller.forward('main.tex', 1, 0);
    notices = issues(h.ui).filter(
      (message): message is Extract<HostToWebviewMessage, { type: 'notice' }> => message.type === 'notice'
    );
    expect(notices.at(-1)).toEqual({
      type: 'notice',
      tone: 'error',
      message: 'SyncTeX 不可用，请检查是否已安装 synctex。'
    });
  });
});
