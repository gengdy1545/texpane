/**
 * Host-side preview controller: panel lifecycle, path-free state messages, bounded ordered PDF
 * chunk delivery, revision pinning, lazy navigation and SyncTeX requests. No `vscode` imports:
 * the extension wrapper injects a panel factory and the project session.
 */
import {
  MAX_PREVIEW_PDF_BYTES,
  PREVIEW_CHUNK_BYTES,
  buildAction,
  isValidRevision,
  normalizeProjectRelativeFile,
  normalizeSyncColumn,
  parsePreviewHighlight,
  parseWebviewMessage,
  type HostToWebviewMessage,
  type PreviewCompileStatus,
  type PreviewHighlight,
  type PreviewNoticeTone,
  type PreviewViewState,
  type WebviewToHostMessage
} from './preview-protocol.js';
import { isPreviewChunkError, streamRevisionChunks, type PreviewChunkFailure } from './preview-chunks.js';
import { previewTranslator, type PreviewTranslator } from './preview-i18n.js';

export interface PreviewSessionInfo {
  rev: string;
  hasSynctex: boolean;
  stale: boolean;
}

export interface PreviewSessionState {
  compile: {
    status: PreviewCompileStatus;
    running: boolean;
    queued: boolean;
  };
  mainFile: string | null;
  trusted: boolean;
}

export interface PreviewForwardHit {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PreviewReverseHit {
  file: string;
  line: number;
  column: number | null;
}

/** Structural subset of the core `ProjectSession` used by the preview host. */
export interface PreviewSession {
  compile(): void;
  stop(): void;
  getPdfInfo(): PreviewSessionInfo | null;
  getState(): PreviewSessionState;
  readRevisionRange(
    rev: string,
    offset: number,
    length: number
  ): Promise<{ bytes: Uint8Array; offset: number; size: number } | null>;
  forwardSync(file: string, line: number, column?: number): Promise<PreviewForwardHit | null>;
  reverseSync(page: number, x: number, y: number): Promise<PreviewReverseHit | null>;
  subscribeState(listener: () => void): () => void;
}

/** Abstraction over one VS Code webview panel, implemented by `TexPanePreview`. */
export interface PreviewUi {
  readonly visible: boolean;
  postMessage(message: HostToWebviewMessage): Promise<boolean> | boolean;
  reveal(preserveFocus?: boolean): void;
  dispose(): void;
  onMessage(listener: (raw: unknown) => void): () => void;
  onVisibilityChange(listener: (visible: boolean) => void): () => void;
  onDispose(listener: () => void): () => void;
}

export type PreviewSourceReveal = (file: string, line: number, column: number | null) => Promise<void>;

export interface PreviewControllerOptions {
  locale?: string;
  chunkBytes?: number;
  maxBytes?: number;
}

interface ActiveLoad {
  rev: string;
  token: number;
  abort: AbortController;
}

interface PreviewNotice {
  tone: PreviewNoticeTone;
  message: string | null;
}

const MAX_SOURCE_LINE = 1_000_000;
const MAX_SOURCE_COLUMN = 100_000;

function isCompileStatus(value: unknown): value is PreviewCompileStatus {
  return (
    value === 'idle' ||
    value === 'queued' ||
    value === 'running' ||
    value === 'success' ||
    value === 'error' ||
    value === 'stopped'
  );
}

function normalizeLine(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_SOURCE_LINE
    ? value
    : null;
}

export class PreviewController {
  private readonly session: PreviewSession;
  private readonly onSource: PreviewSourceReveal;
  private readonly createUi: () => PreviewUi;
  private readonly t: PreviewTranslator;
  private readonly chunkBytes: number;
  private readonly maxBytes: number;
  private readonly unsubscribeState: () => void;

  private ui: PreviewUi | null = null;
  private uiListeners: Array<() => void> = [];
  private disposed = false;
  private webviewReady = false;
  private webviewLoadedRev: string | null = null;
  private deliveredRev: string | null = null;
  private failedRev: string | null = null;
  private activeLoad: ActiveLoad | null = null;
  private loadToken = 0;
  private pendingHighlight: PreviewHighlight | null = null;
  private syncSeq = 0;
  private notice: PreviewNotice | null = null;
  private lastState: PreviewViewState | null = null;

  constructor(
    session: PreviewSession,
    onSource: PreviewSourceReveal,
    createUi: () => PreviewUi,
    options: PreviewControllerOptions = {}
  ) {
    this.session = session;
    this.onSource = onSource;
    this.createUi = createUi;
    this.t = previewTranslator(options.locale);
    this.chunkBytes =
      typeof options.chunkBytes === 'number' && Number.isFinite(options.chunkBytes) && options.chunkBytes > 0
        ? Math.trunc(options.chunkBytes)
        : PREVIEW_CHUNK_BYTES;
    this.maxBytes =
      typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
        ? Math.min(Math.trunc(options.maxBytes), MAX_PREVIEW_PDF_BYTES)
        : MAX_PREVIEW_PDF_BYTES;
    this.unsubscribeState = session.subscribeState(() => this.handleSessionState());
  }

  /** True after `dispose()`; late async results are ignored. */
  get isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * Creates the side panel lazily and reveals it. Explicit preview commands focus the panel;
   * `preserveFocus` keeps the source editor focused (used by forward SyncTeX).
   */
  async show(options: { preserveFocus?: boolean } = {}): Promise<void> {
    if (this.disposed) return;
    if (!this.ui) this.createUiIfNeeded();
    const ui = this.ui;
    if (!ui) return;
    this.failedRev = null;
    ui.reveal(options.preserveFocus === true);
    this.updateState(true);
  }

  /**
   * Source position -> PDF highlight. Opens/reveals the preview without stealing focus, then
   * delivers the highlight once the webview and matching PDF revision are ready.
   */
  async forward(file: string, line: number, column: number): Promise<void> {
    if (this.disposed) return;
    const rel = normalizeProjectRelativeFile(file);
    const normalizedLine = normalizeLine(line);
    const normalizedColumn = normalizeSyncColumn(column);
    const showing = this.show({ preserveFocus: true });
    const panel = this.ui;
    await showing;
    if (this.disposed || !panel || panel !== this.ui) return;
    const token = ++this.syncSeq;
    if (rel === null || normalizedLine === null) {
      this.setNotice('error', this.t('Invalid SyncTeX location.'));
      return;
    }
    const info = this.session.getPdfInfo();
    if (!info || !isValidRevision(info.rev)) {
      this.setNotice('info', null);
      return;
    }
    const rev = info.rev;
    let hit: PreviewForwardHit | null;
    try {
      hit = await this.session.forwardSync(rel, normalizedLine, normalizedColumn);
    } catch (err) {
      if (this.disposed || token !== this.syncSeq) return;
      this.setNotice('error', this.syncErrorMessage(err, 'Could not locate the PDF position.'));
      return;
    }
    if (this.disposed || token !== this.syncSeq) return;
    const current = this.session.getPdfInfo();
    if (!current || current.rev !== rev) {
      // A newer build superseded this lookup; its state event loads the new revision.
      this.updateState(true);
      return;
    }
    if (!hit || typeof hit !== 'object') {
      this.setNotice('info', this.t('SyncTeX found no matching PDF location.'));
      return;
    }
    const highlight = parsePreviewHighlight({
      rev,
      page: hit.page,
      x: hit.x,
      y: hit.y,
      width: hit.width,
      height: hit.height
    });
    if (!highlight) {
      this.setNotice('error', this.t('Could not locate the PDF position.'));
      return;
    }
    this.setNotice('info', null);
    if (this.webviewReady && this.ui?.visible && this.webviewLoadedRev === rev) {
      const delivered = await this.post({ type: 'highlight', ...highlight });
      if (this.disposed || token !== this.syncSeq) return;
      if (delivered) {
        this.pendingHighlight = null;
      } else if (!this.disposed) {
        this.pendingHighlight = highlight;
        this.maybeStartLoad();
      }
    } else {
      this.pendingHighlight = highlight;
      this.maybeStartLoad();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadToken++;
    this.syncSeq++;
    try {
      this.unsubscribeState();
    } catch {
      /* ignore */
    }
    const ui = this.ui;
    this.ui = null;
    this.webviewReady = false;
    this.webviewLoadedRev = null;
    this.deliveredRev = null;
    this.failedRev = null;
    this.pendingHighlight = null;
    const active = this.activeLoad;
    this.activeLoad = null;
    active?.abort.abort();
    for (const off of this.uiListeners.splice(0)) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
    if (ui) {
      try {
        ui.dispose();
      } catch {
        /* ignore */
      }
    }
  }

  // ------------------------------------------------------------- panel lifecycle

  private createUiIfNeeded(): void {
    if (this.disposed || this.ui) return;
    let ui: PreviewUi;
    try {
      ui = this.createUi();
    } catch {
      return;
    }
    this.ui = ui;
    this.webviewReady = false;
    this.webviewLoadedRev = null;
    this.deliveredRev = null;
    this.failedRev = null;
    this.uiListeners.push(ui.onMessage(raw => this.handleRawMessage(raw)));
    this.uiListeners.push(ui.onVisibilityChange(visible => this.handleVisibility(visible)));
    this.uiListeners.push(ui.onDispose(() => this.handleUiDisposed(ui)));
  }

  private handleUiDisposed(ui: PreviewUi): void {
    if (this.ui !== ui) return;
    this.releaseUi(false);
  }

  private releaseUi(disposePanel: boolean): void {
    const ui = this.ui;
    if (!ui) return;
    this.ui = null;
    this.syncSeq++;
    this.pendingHighlight = null;
    this.loadToken++;
    const active = this.activeLoad;
    this.activeLoad = null;
    active?.abort.abort();
    for (const off of this.uiListeners.splice(0)) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
    this.webviewReady = false;
    this.webviewLoadedRev = null;
    this.deliveredRev = null;
    this.failedRev = null;
    if (disposePanel) {
      try {
        ui.dispose();
      } catch {
        /* ignore */
      }
    }
  }

  private handleVisibility(visible: boolean): void {
    if (this.disposed || !this.ui) return;
    if (!visible) {
      // Hidden webviews lose their context (retainContextWhenHidden is false): stop work and
      // wait for the fresh `ready` message when the panel is shown again.
      this.webviewReady = false;
      this.webviewLoadedRev = null;
      this.deliveredRev = null;
      this.failedRev = null;
      this.loadToken++;
      const active = this.activeLoad;
      this.activeLoad = null;
      active?.abort.abort();
      return;
    }
    this.maybeStartLoad();
  }

  // ------------------------------------------------------------- messages in

  private handleRawMessage(raw: unknown): void {
    if (this.disposed || !this.ui) return;
    const message = parseWebviewMessage(raw);
    if (!message) return;
    this.handleMessage(message);
  }

  private handleMessage(message: WebviewToHostMessage): void {
    switch (message.type) {
      case 'ready':
        this.handleReady();
        break;
      case 'refresh':
        void this.refresh();
        break;
      case 'compile':
      case 'stop':
        // Only a visible preview can act on its own, already authorized project.
        if (!this.webviewReady || !this.ui?.visible) return;
        if (message.type !== buildAction(this.readViewState())) {
          this.updateState(false);
          return;
        }
        this.setNotice('info', null);
        try {
          if (message.type === 'compile') this.session.compile();
          else this.session.stop();
        } catch {
          this.setNotice(
            'error',
            message.type === 'compile'
              ? this.t('Could not start compilation.')
              : this.t('Could not stop compilation.')
          );
        }
        break;
      case 'reverse-sync':
        void this.handleReverseSync(message);
        break;
      case 'loaded':
        this.handleLoaded(message.rev);
        break;
      case 'load-failed':
        this.handleLoadFailed(message.rev);
        break;
      default:
        break;
    }
  }

  private handleReady(): void {
    if (this.disposed || !this.ui) return;
    this.webviewReady = true;
    this.webviewLoadedRev = null;
    this.deliveredRev = null;
    this.failedRev = null;
    this.loadToken++;
    const active = this.activeLoad;
    this.activeLoad = null;
    active?.abort.abort();
    this.updateState(false);
    if (this.notice) {
      void this.post({ type: 'notice', tone: this.notice.tone, message: this.notice.message });
    }
    this.maybeStartLoad();
  }

  private handleLoaded(rev: string): void {
    if (this.disposed || !this.webviewReady) return;
    const info = this.session.getPdfInfo();
    if (!info || info.rev !== rev) return;
    this.webviewLoadedRev = rev;
    this.deliveredRev = rev;
    this.failedRev = null;
    const pending = this.pendingHighlight;
    if (pending && pending.rev === rev && this.ui?.visible) {
      this.pendingHighlight = null;
      const token = this.syncSeq;
      void this.post({ type: 'highlight', ...pending }).then(delivered => {
        if (token !== this.syncSeq) return;
        if (!delivered && !this.disposed && this.pendingHighlight === null && this.webviewLoadedRev === rev) {
          this.pendingHighlight = pending;
        }
      });
    }
  }

  private handleLoadFailed(rev: string): void {
    if (this.disposed || !this.webviewReady) return;
    if (this.webviewLoadedRev === rev) this.webviewLoadedRev = null;
    if (this.deliveredRev === rev) this.deliveredRev = null;
    this.failedRev = rev;
  }

  // ------------------------------------------------------------- state and loading

  private handleSessionState(): void {
    if (this.disposed) return;
    this.updateState(true);
  }

  private readViewState(): PreviewViewState {
    let info: PreviewSessionInfo | null;
    try {
      info = this.session.getPdfInfo();
    } catch {
      info = null;
    }
    let state: PreviewSessionState | null;
    try {
      state = this.session.getState();
    } catch {
      state = null;
    }
    const compile = state?.compile;
    const status = compile && isCompileStatus(compile.status) ? compile.status : 'idle';
    const validInfo = info && isValidRevision(info.rev) ? info : null;
    return {
      pdfRev: validInfo?.rev ?? null,
      hasSynctex: Boolean(validInfo?.hasSynctex),
      stale: Boolean(validInfo?.stale),
      hasMain: typeof state?.mainFile === 'string' && state.mainFile.length > 0,
      trusted: state?.trusted === true,
      compileStatus: status,
      compileRunning: compile?.running === true,
      compileQueued: compile?.queued === true
    };
  }

  /** Re-reads path-free state, resets per-revision caches and notifies the webview. */
  private updateState(triggerLoad: boolean): PreviewViewState {
    const state = this.readViewState();
    const previousRev = this.lastState?.pdfRev ?? null;
    if (
      previousRev !== state.pdfRev ||
      this.lastState?.trusted !== state.trusted ||
      this.lastState?.hasMain !== state.hasMain ||
      buildAction(state) === 'stop'
    ) {
      this.setNotice('info', null);
    }
    this.lastState = state;
    if (previousRev !== state.pdfRev) {
      this.webviewLoadedRev = null;
      this.deliveredRev = null;
      this.failedRev = null;
      if (this.pendingHighlight && this.pendingHighlight.rev !== state.pdfRev) this.pendingHighlight = null;
      if (state.pdfRev === null) {
        this.loadToken++;
        const active = this.activeLoad;
        this.activeLoad = null;
        active?.abort.abort();
      }
    }
    if (this.webviewReady) void this.post({ type: 'state', state });
    if (triggerLoad) this.maybeStartLoad();
    return state;
  }

  private maybeStartLoad(force = false): void {
    const ui = this.ui;
    if (this.disposed || !ui || !this.webviewReady || !ui.visible) return;
    const info = this.session.getPdfInfo();
    if (!info || !isValidRevision(info.rev)) {
      const active = this.activeLoad;
      if (active) {
        this.loadToken++;
        this.activeLoad = null;
        active.abort.abort();
      }
      return;
    }
    const rev = info.rev;
    if (!force) {
      if (this.webviewLoadedRev === rev || this.deliveredRev === rev || this.failedRev === rev) return;
      const active = this.activeLoad;
      if (active && active.rev === rev && !active.abort.signal.aborted) return;
    }
    this.startLoad(rev);
  }

  private startLoad(rev: string): void {
    const previous = this.activeLoad;
    const token = ++this.loadToken;
    const abort = new AbortController();
    this.activeLoad = { rev, token, abort };
    if (previous) previous.abort.abort();
    void this.runLoad(rev, token, abort.signal);
  }

  private async runLoad(rev: string, token: number, signal: AbortSignal): Promise<void> {
    const uiAtStart = this.ui;
    const isActive = (): boolean =>
      !this.disposed &&
      uiAtStart !== null &&
      this.ui === uiAtStart &&
      this.webviewReady &&
      uiAtStart.visible &&
      token === this.loadToken &&
      !signal.aborted;
    let announced = false;
    try {
      const total = await streamRevisionChunks(this.session, rev, {
        chunkBytes: this.chunkBytes,
        maxBytes: this.maxBytes,
        signal,
        isActive,
        onChunk: async (offset, size, data) => {
          if (!announced) {
            announced = true;
            const started = await this.post({ type: 'load-start', rev, size });
            if (!started) return false;
          }
          return this.post({ type: 'chunk', rev, offset, size, data });
        }
      });
      if (!isActive()) return;
      const completed = await this.post({ type: 'load-complete', rev, size: total });
      if (completed && isActive()) this.deliveredRev = rev;
    } catch (err) {
      const reportable = this.isCurrentLoad(token);
      if (this.activeLoad?.token === token) this.activeLoad = null;
      if (isPreviewChunkError(err)) {
        if (err.code === 'aborted') return;
        if (err.code === 'stale_revision') {
          if (!this.disposed) this.updateState(true);
          return;
        }
        if (!reportable) return;
        this.failedRev = rev;
        this.deliveredRev = null;
        this.webviewLoadedRev = null;
        await this.post({ type: 'load-error', rev, message: this.loadErrorMessage(err.code) });
        return;
      }
      if (!reportable) return;
      this.failedRev = rev;
      this.deliveredRev = null;
      this.webviewLoadedRev = null;
      await this.post({ type: 'load-error', rev, message: this.t('The PDF preview failed to load.') });
      return;
    } finally {
      if (this.activeLoad?.token === token) this.activeLoad = null;
    }
  }

  private isCurrentLoad(token: number): boolean {
    return (
      !this.disposed &&
      this.activeLoad?.token === token &&
      this.webviewReady &&
      this.ui !== null &&
      this.ui.visible
    );
  }

  private loadErrorMessage(code: PreviewChunkFailure): string {
    if (code === 'too_large') {
      return this.t('The PDF is too large to preview (limit {0} MB).', Math.round(this.maxBytes / (1024 * 1024)));
    }
    if (code === 'unavailable') {
      return this.t('The PDF file is unavailable. Compile again to refresh the preview.');
    }
    return this.t('Could not read the PDF data. Compile again to refresh the preview.');
  }

  private async refresh(): Promise<void> {
    if (this.disposed || !this.ui) return;
    this.failedRev = null;
    this.webviewLoadedRev = null;
    this.deliveredRev = null;
    this.loadToken++;
    const active = this.activeLoad;
    this.activeLoad = null;
    active?.abort.abort();
    this.updateState(false);
    this.setNotice('info', null);
    this.maybeStartLoad(true);
  }

  // ------------------------------------------------------------- SyncTeX

  private async handleReverseSync(message: { rev: string; page: number; x: number; y: number }): Promise<void> {
    if (this.disposed) return;
    const info = this.session.getPdfInfo();
    if (!info || info.rev !== message.rev) {
      this.setNotice('info', this.t('The PDF revision changed. Try again.'));
      this.updateState(true);
      return;
    }
    const token = ++this.syncSeq;
    let hit: PreviewReverseHit | null;
    try {
      hit = await this.session.reverseSync(message.page, message.x, message.y);
    } catch (err) {
      if (this.disposed || token !== this.syncSeq) return;
      this.setNotice('error', this.syncErrorMessage(err, 'Could not locate the source.'));
      return;
    }
    if (this.disposed || token !== this.syncSeq) return;
    const current = this.session.getPdfInfo();
    if (!current || current.rev !== message.rev) return;
    if (!hit || typeof hit !== 'object') {
      this.setNotice('info', this.t('SyncTeX found no matching source line.'));
      return;
    }
    const file = normalizeProjectRelativeFile(hit.file);
    const line = normalizeLine(hit.line);
    const column =
      hit.column === null || hit.column === undefined
        ? null
        : typeof hit.column === 'number' &&
            Number.isSafeInteger(hit.column) &&
            hit.column >= 0 &&
            hit.column <= MAX_SOURCE_COLUMN
          ? hit.column
          : null;
    if (file === null || line === null) {
      this.setNotice('error', this.t('Could not locate the source.'));
      return;
    }
    try {
      this.setNotice('info', null);
      await this.onSource(file, line, column);
    } catch {
      if (!this.disposed && token === this.syncSeq) {
        this.setNotice('error', this.t('Could not open the source file.'));
      }
    }
  }

  private syncErrorMessage(err: unknown, fallbackKey: string): string {
    const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
    if (code === 'sync_unavailable') {
      return this.t('SyncTeX data is unavailable for this PDF. Compile again to generate it.');
    }
    if (code === 'tool_missing') {
      return this.t('SyncTeX is unavailable. Check that the synctex tool is installed.');
    }
    if (code === 'stale_revision' || code === 'no_pdf') {
      return this.t('The PDF revision changed. Try again.');
    }
    return this.t(fallbackKey);
  }

  // ------------------------------------------------------------- outgoing

  private setNotice(tone: PreviewNoticeTone, message: string | null): void {
    if (message === null) {
      if (this.notice === null) return;
      this.notice = null;
    } else {
      this.notice = { tone, message };
    }
    if (this.webviewReady) void this.post({ type: 'notice', tone, message });
  }

  private async post(message: HostToWebviewMessage): Promise<boolean> {
    const ui = this.ui;
    if (this.disposed || !ui || !this.webviewReady) return false;
    try {
      const delivered = await ui.postMessage(message);
      return delivered !== false;
    } catch {
      return false;
    }
  }
}
