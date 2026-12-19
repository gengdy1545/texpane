import { zhCN } from './zh-CN.js';
import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs';
import { pdfAssets } from './pdf-assets';
import {
  TexEditor,
  PdfViewer,
  translator,
  translateShell,
  type PdfStatus,
  type ReadingPosition
} from '@texpane/editor';
import type { PluginState } from '../protocol';
import { isChinese } from '../locale';
import { computeFingerprint } from '../fingerprint';
import type {
  EditorInitResult,
  ForwardSyncOutput,
  GotoTarget,
  PdfChunkResult,
  ReverseSyncResult,
  StateChangedEvent,
  GotoEvent
} from '../protocol';
import { decodeDocument, encodeDocument, mergeLatexText } from './sync';
import { selectionInfo } from './selection-info';

// Force PDF.js' in-process (fake) worker: the bundled local ESM WorkerMessageHandler is
// available synchronously, so PDF.js never calls `new Worker` or a dynamic import under
// Orca's isolated frame CSP. No eval, no network, no external binary assets.
(globalThis as unknown as { pdfjsWorker?: { WorkerMessageHandler: unknown } }).pdfjsWorker = {
  WorkerMessageHandler
};

const orcaApi = (globalThis as { orca?: TeXpaneFrameOrca }).orca;

let t = translator(zhCN, isChinese(orcaApi?.locale));

const byId = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
const appEl = byId<HTMLElement>('app');
const fileLabel = byId<HTMLElement>('fileLabel');
const workspaceLabel = byId<HTMLElement>('workspaceLabel');
const cursorLabel = byId<HTMLElement>('cursorLabel');
const statusLabel = byId<HTMLElement>('statusLabel');
const compileBtn = byId<HTMLButtonElement>('compileBtn');
const buildState = byId<HTMLElement>('buildState');
const forwardSyncBtn = byId<HTMLButtonElement>('forwardSyncBtn');
const forwardSyncCompactBtn = byId<HTMLButtonElement>('forwardSyncCompactBtn');
const reverseSyncCompactBtn = byId<HTMLButtonElement>('reverseSyncCompactBtn');
const pdfOnlyBtn = byId<HTMLButtonElement>('pdfOnlyBtn');
const bindBanner = byId<HTMLElement>('bindBanner');
const compileBanner = byId<HTMLElement>('banner');
const editorHost = byId<HTMLElement>('editorHost');
const splitter = byId<HTMLElement>('splitter');
const pdfContainer = byId<HTMLElement>('pdfContainer');
const pdfFallback = byId<HTMLElement>('pdfFallback');
const pageIndicator = byId<HTMLElement>('pageIndicator');
const zoomLabel = byId<HTMLElement>('zoomLabel');
const zoomOutBtn = byId<HTMLButtonElement>('zoomOutBtn');
const zoomInBtn = byId<HTMLButtonElement>('zoomInBtn');
const zoomFitBtn = byId<HTMLButtonElement>('zoomFitBtn');
const refreshPdfBtn = byId<HTMLButtonElement>('refreshPdfBtn');
const toastEl = byId<HTMLElement>('toast');
const reverseSyncBtn = byId<HTMLButtonElement>('reverseSyncBtn');

interface BufferedEvent {
  type: 'goto' | 'state';
  payload: unknown;
}

let editor: TexEditor | null = null;
let viewer: PdfViewer | null = null;
let sessionDoc: TeXpaneFrameDocument | null = null;
let disposed = false;
let initialized = false;
let initSeq = 0;
let currentPath: string | null = null;
let workspaceId: string | null = null;
let workspaceName: string | null = null;
let lastState: PluginState | null = null;
let lastCursor: { line: number; column: number } = { line: 1, column: 0 };
let pdfOnly = false;

let pdfLoadSeq = 0;
let attemptedPdfRev: string | null = null;
let loadingPdfRev: string | null = null;
let loadedPdfRev: string | null = null;
let failedPdfRev: string | null = null;
let pdfFailureMessage: string | null = null;
let suppressAutoPdf = false;

let bindNotice: { text: string; tone: 'warning' | 'danger' } | null = null;
let readOnlyNotice = false;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let syncSeq = 0;
let locationTimer: number | null = null;
const bufferedEvents: BufferedEvent[] = [];

const PDF_CHUNK_BYTES = 256 * 1024; // <= 384 KiB core limit; base64 response stays under 1 MiB
const MAX_PDF_BYTES = 512 * 1024 * 1024;

function errorText(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { message?: unknown; code?: unknown };
    if (typeof e.message === 'string' && e.message.length > 0) return e.message;
    if (typeof e.code === 'string' && e.code.length > 0) return e.code;
  }
  return String(err);
}

function errorCode(err: unknown): string | null {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return null;
}

function setBindingState(state: string): void {
  if (appEl) appEl.dataset.binding = state;
}

function renderBindBanner(): void {
  if (!bindBanner) return;
  const parts: string[] = [];
  if (editor?.getDoc().includes('<<<<<<< LOCAL')) parts.push(t('Resolve the conflict markers before saving.'));
  if (bindNotice) parts.push(bindNotice.text);
  if (readOnlyNotice) parts.push(t('This file is read-only.'));
  if (parts.length === 0) {
    bindBanner.hidden = true;
    bindBanner.textContent = '';
    return;
  }
  bindBanner.textContent = parts.join('\n');
  bindBanner.dataset.tone = bindNotice?.tone === 'danger' ? 'danger' : 'warning';
  bindBanner.hidden = false;
}

function setBindNotice(text: string | null, tone: 'warning' | 'danger' = 'warning'): void {
  bindNotice = text ? { text, tone } : null;
  renderBindBanner();
}

function showCompileBanner(message: string | null, tone: 'warning' | 'danger' = 'danger'): void {
  if (!compileBanner) return;
  if (!message) {
    compileBanner.hidden = true;
    compileBanner.textContent = '';
    return;
  }
  compileBanner.textContent = message;
  compileBanner.dataset.tone = tone;
  compileBanner.hidden = false;
}

function showToast(message: string): void {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastTimer = null;
    if (toastEl) toastEl.hidden = true;
  }, 2800);
}

function updateCursor(pos: { line: number; column: number }): void {
  lastCursor = pos;
  if (cursorLabel) cursorLabel.textContent = t('Line {0}, column {1}', pos.line, pos.column + 1);
  scheduleEditorLocation();
}

const LOCATION_DEBOUNCE_MS = 250;

function canReportLocation(): boolean {
  return !disposed && initialized && Boolean(workspaceId && currentPath) && document.visibilityState === 'visible';
}

function clearLocationTimer(): void {
  if (locationTimer !== null) {
    window.clearTimeout(locationTimer);
    locationTimer = null;
  }
}

// Best-effort cursor tracking for a uniquely bound, visible TeXPane frame.
// Report coordinates and aggregate counts only. The selection stays in this frame.
function scheduleEditorLocation(): void {
  clearLocationTimer();
  if (!canReportLocation()) return;
  locationTimer = window.setTimeout(() => {
    locationTimer = null;
    void reportEditorLocation();
  }, LOCATION_DEBOUNCE_MS);
}

async function reportEditorLocation(): Promise<void> {
  if (!canReportLocation() || !editor) return;
  const ws = workspaceId;
  const file = currentPath;
  const line = lastCursor.line;
  if (!ws || !file || !Number.isInteger(line) || line < 1) return;
  // Every report carries the current selection statistics so same-line selection
  // changes and selection clearing always reach the sidebar.
  try {
    await request('texpane.editorLocation', { workspaceId: ws, file, line, ...selectionInfo(editor) });
  } catch {
    /* location tracking is best effort */
  }
}

function updateWorkspaceLabel(): void {
  if (!workspaceLabel) return;
  workspaceLabel.textContent = workspaceName ?? '';
  workspaceLabel.title = workspaceName ?? '';
}

function updateFileLabel(): void {
  if (fileLabel) {
    fileLabel.textContent = currentPath ?? (workspaceName ? t('{0} (unbound)', workspaceName) : t('TeX source'));
    fileLabel.title = currentPath ?? '';
  }
  updateSyncControls();
}

function updateSyncControls(): void {
  const pdf = lastState?.pdf;
  const available = Boolean(
    workspaceId && pdf?.hasSynctex && pdf.rev === loadedPdfRev && !loadingPdfRev && !failedPdfRev
  );
  const canForward = available && Boolean(currentPath);
  if (forwardSyncBtn) forwardSyncBtn.disabled = !canForward;
  if (forwardSyncCompactBtn) forwardSyncCompactBtn.disabled = !canForward;
  if (reverseSyncBtn) reverseSyncBtn.disabled = !available;
  if (reverseSyncCompactBtn) reverseSyncCompactBtn.disabled = !available;
}

function setPdfFallback(message: string | null): void {
  if (pdfFallback) {
    pdfFallback.hidden = !message;
    pdfFallback.textContent = message ?? '';
  }
  if (pdfContainer) pdfContainer.style.display = message ? 'none' : '';
}

function applyState(state: PluginState): void {
  lastState = state;
  const running = Boolean(state.compile.running || state.compile.queued);
  if (compileBtn) compileBtn.disabled = !running && (!state.trusted || !state.mainFile);
  showCompileBanner(state.compile.errorSummary ?? null, 'danger');
  if (!suppressAutoPdf && state.pdf && state.pdf.rev !== attemptedPdfRev) {
    void startPdfLoad(state.pdf.rev);
  }
  updateBuildState(lastState);
}

interface BuildStatusView {
  kind: 'idle' | 'untrusted' | 'running' | 'success' | 'stale' | 'error' | 'stopped';
  label: string;
  detail: string;
}

function describeBuildStatus(state: PluginState | null): BuildStatusView {
  if (!state) return { kind: 'idle', label: t('Ready'), detail: t('Connecting to the project…') };
  const running = Boolean(state.compile.running || state.compile.queued);
  if (running) {
    return {
      kind: 'running',
      label: state.compile.queued ? t('Queued') : t('Compiling…'),
      detail: t('Click to stop compilation.')
    };
  }
  const pdf = state.pdf;
  const mismatch = Boolean(pdf && (pdf.mainFile !== state.mainFile || pdf.engine !== state.config.engine));
  if (pdfFailureMessage) return { kind: 'error', label: t('PDF unavailable'), detail: pdfFailureMessage };
  if (state.compile.status === 'error') {
    return {
      kind: 'error',
      label: t('Compilation failed'),
      detail:
        state.compile.errorSummary ??
        (pdf ? t('Compilation failed. Showing the last successful PDF.') : t('The last build failed.'))
    };
  }
  if (state.compile.status === 'stopped')
    return { kind: 'stopped', label: t('Stopped'), detail: t('Compilation stopped.') };
  if (pdf && (pdf.stale || mismatch)) {
    return {
      kind: 'stale',
      label: t('Previous PDF'),
      detail: mismatch
        ? t(
            'Showing {0} ({1}). Compile to preview {2} ({3}).',
            pdf.mainFile,
            pdf.engine,
            state.mainFile ?? t('Unknown'),
            state.config.engine
          )
        : t('The document or settings changed. Compile to update the preview.')
    };
  }
  if (!state.trusted)
    return {
      kind: 'untrusted',
      label: t('Compilation disabled'),
      detail: t('Enable compilation in the sidebar.')
    };
  if (pdf || state.compile.status === 'success') {
    return { kind: 'success', label: t('Compiled'), detail: t('The preview is up to date.') };
  }
  if (!state.mainFile)
    return { kind: 'error', label: t('No main document'), detail: t('Choose a main document in the sidebar.') };
  return { kind: 'idle', label: t('Ready'), detail: t('Compile to preview the PDF.') };
}

function updateBuildState(state: PluginState | null): void {
  updateSyncControls();
  const view = describeBuildStatus(state);
  const running = Boolean(state?.compile.running || state?.compile.queued);
  if (compileBtn) {
    compileBtn.classList.toggle('is-stop', running);
    const label = running ? t('Stop') : t('Compile');
    const title = running ? t('Stop compilation') : t('Compile saved files (⌘/Ctrl+S to save)');
    compileBtn.setAttribute('aria-label', running ? t('Stop compilation') : t('Compile'));
    compileBtn.title =
      running || view.kind === 'idle'
        ? title
        : compileBtn.disabled
          ? view.detail
          : `${title}\n${view.label} · ${view.detail}`;
    const text = compileBtn.querySelector('.build-label');
    if (text) text.textContent = label;
  }
  if (!buildState) return;
  if (statusLabel && statusLabel.textContent !== view.label) statusLabel.textContent = view.label;
  buildState.dataset.state = view.kind;
  buildState.setAttribute('aria-label', view.label);
  buildState.title = view.detail ? `${view.label} · ${view.detail}` : view.label;
}

function handleViewerStatus(status: PdfStatus): void {
  if (pageIndicator) {
    pageIndicator.title =
      status.pageCount > 0 ? t('Page {0} of {1}', status.page, status.pageCount) : t('Current page / total pages');
    pageIndicator.textContent = status.pageCount > 0 ? `${status.page} / ${status.pageCount}` : '- / -';
  }
  if (zoomLabel) zoomLabel.textContent = `${Math.round(status.zoom * 100)}%`;
}

function decodeBase64(input: string): Uint8Array {
  const binary = atob(input);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function requestPayload(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const obj = input as Record<string, unknown>;
  if ('workspaceId' in obj) return obj;
  if (workspaceId) return { ...obj, workspaceId };
  return obj;
}

async function request<T>(name: string, input: unknown = {}): Promise<T> {
  if (!orcaApi?.plugin?.request) throw new Error('Orca plugin API unavailable');
  return (await orcaApi.plugin.request(name, requestPayload(input))) as T;
}

async function readContextWorkspaceId(): Promise<string | null> {
  try {
    const ctx = await orcaApi?.host?.call('workspace.readContext');
    if (ctx && typeof ctx === 'object' && typeof (ctx as { workspaceId?: unknown }).workspaceId === 'string') {
      return (ctx as { workspaceId: string }).workspaceId;
    }
  } catch {
    /* fall back to worker-side focused workspace */
  }
  return null;
}

async function fetchRevisionBytes(rev: string, seq: number): Promise<Uint8Array | null> {
  let out: Uint8Array | undefined;
  let offset = 0;
  let total: number | null = null;
  for (;;) {
    if (seq !== pdfLoadSeq || disposed) return null;
    const length: number = total === null ? PDF_CHUNK_BYTES : Math.min(PDF_CHUNK_BYTES, total - offset);
    if (total !== null && length <= 0) break;
    const res: PdfChunkResult = await request<PdfChunkResult>('texpane.pdfChunk', {
      workspaceId,
      rev,
      offset,
      length
    });
    if (seq !== pdfLoadSeq || disposed) return null;
    if (!res || typeof res !== 'object') throw new Error('Invalid PDF chunk response.');
    if (res.rev !== rev) {
      throw Object.assign(new Error('The PDF revision changed.'), { code: 'stale_revision' });
    }
    if (res.offset !== offset) throw new Error('Incorrect PDF chunk offset.');
    const bytes = decodeBase64(res.base64);
    if (bytes.length !== res.length) throw new Error('Incorrect PDF chunk length.');
    if (total === null) {
      if (!Number.isSafeInteger(res.size) || res.size <= 0 || res.size > MAX_PDF_BYTES) {
        throw new Error('Invalid PDF size or preview size limit exceeded.');
      }
      total = res.size;
      out = new Uint8Array(total);
    }
    if (!out || res.size !== total || bytes.length > length || offset + bytes.length > total) {
      throw new Error('PDF chunk exceeds the revision bounds.');
    }
    if (bytes.length === 0) throw new Error('Empty PDF chunk.');
    out.set(bytes, offset);
    offset += bytes.length;
    if (offset >= total) break;
  }
  if (!out || offset !== total) throw new Error('Incomplete PDF data.');
  return out;
}

async function startPdfLoad(rev: string, force = false): Promise<void> {
  if (disposed || !viewer) return;
  if (!force) {
    if (loadedPdfRev === rev || loadingPdfRev === rev || failedPdfRev === rev) return;
  }
  const seq = ++pdfLoadSeq;
  attemptedPdfRev = rev;
  loadingPdfRev = rev;
  failedPdfRev = null;
  pdfFailureMessage = null;
  updateBuildState(lastState);
  try {
    const bytes = await fetchRevisionBytes(rev, seq);
    if (seq !== pdfLoadSeq || disposed || !viewer || !bytes) return;
    await viewer.loadBytes(bytes, true);
    if (seq !== pdfLoadSeq || disposed) return;
    const status = viewer.getState();
    if (status.error) {
      failedPdfRev = rev;
      pdfFailureMessage = status.error;
    } else {
      loadedPdfRev = rev;
      failedPdfRev = null;
      pdfFailureMessage = null;
    }
  } catch (err) {
    if (seq !== pdfLoadSeq || disposed) return;
    const message = errorText(err);
    if (errorCode(err) === 'stale_revision') {
      attemptedPdfRev = null;
      loadingPdfRev = null;
      pdfFailureMessage = null;
      updateBuildState(lastState);
      void refreshState();
      return;
    }
    failedPdfRev = rev;
    pdfFailureMessage = message;
  } finally {
    if (seq === pdfLoadSeq) loadingPdfRev = null;
    updateBuildState(lastState);
  }
}

async function refreshState(): Promise<void> {
  const ws = workspaceId;
  if (!ws) return;
  try {
    const prior = lastState;
    const state = await request<PluginState>('texpane.getState', { workspaceId: ws });
    if (lastState !== prior) return;
    if (disposed || workspaceId !== ws) return;
    applyState(state);
  } catch (err) {
    if (!disposed && workspaceId === ws && !bindNotice) {
      setBindNotice(t('Could not read project state. {0}', errorText(err)), 'warning');
    }
  }
}

async function manualRefreshPdf(): Promise<void> {
  if (!workspaceId || !currentPath) {
    await bindDocument();
    return;
  }
  pdfLoadSeq++;
  loadingPdfRev = null;
  failedPdfRev = null;
  pdfFailureMessage = null;
  attemptedPdfRev = null;
  suppressAutoPdf = true;
  try {
    await refreshState();
  } finally {
    suppressAutoPdf = false;
  }
  const rev = lastState?.pdf?.rev;
  if (rev) {
    await startPdfLoad(rev, true);
  } else {
    updateBuildState(lastState);
  }
}

function handleGoto(target: GotoTarget | null): void {
  if (!target || !editor) return;
  if (target.file !== null && target.file !== currentPath) return;
  editor.gotoLine(target.line || 1, target.column ?? 0, true);
}

function deliverEvent(type: 'goto' | 'state', payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  if (!workspaceId) return;
  if ((payload as { workspaceId?: unknown }).workspaceId !== workspaceId) return;
  if (type === 'goto') {
    const event = payload as GotoEvent;
    handleGoto(event.target ?? null);
  } else {
    const event = payload as StateChangedEvent;
    if (event.state) applyState(event.state);
  }
}

function onScopedEvent(type: 'goto' | 'state', payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  if (!initialized) {
    if (bufferedEvents.length < 100) bufferedEvents.push({ type, payload });
    return;
  }
  deliverEvent(type, payload);
}

function replayBufferedEvents(): void {
  const pending = bufferedEvents.splice(0, bufferedEvents.length);
  for (const event of pending) deliverEvent(event.type, event.payload);
}

async function bindDocument(): Promise<void> {
  if (!editor || !sessionDoc || disposed) return;
  clearLocationTimer();
  const seq = ++initSeq;
  let fingerprint;
  try {
    fingerprint = computeFingerprint(editor.getDoc());
  } catch (err) {
    setBindingState('error');
    setBindNotice(t('Could not identify this document. {0}', errorText(err)), 'danger');
    return;
  }
  const requestedWorkspace = workspaceId ?? (await readContextWorkspaceId());
  if (seq !== initSeq || disposed) return;
  let init: EditorInitResult;
  try {
    init = await request<EditorInitResult>('texpane.editorInit', {
      workspaceId: requestedWorkspace,
      fingerprint
    });
  } catch (err) {
    if (seq !== initSeq || disposed) return;
    setBindingState('error');
    setBindNotice(t('Could not connect to the local workspace. {0}', errorText(err)), 'warning');
    return;
  }
  if (seq !== initSeq || disposed || !init) return;
  workspaceId = init.workspaceId ?? requestedWorkspace ?? null;
  workspaceName = init.workspace ?? workspaceName;
  updateWorkspaceLabel();

  if (init.match === 'unavailable' || init.match === 'none') {
    currentPath = null;
    ++pdfLoadSeq;
    lastState = null;
    updateBuildState(null);
    attemptedPdfRev = loadingPdfRev = loadedPdfRev = null;
    if (compileBtn) compileBtn.disabled = true;
    if (init.match === 'none') {
      // Orca exposes focused workspace metadata, not the document path. Never show
      // another project's PDF or allow builds when the buffer did not match.
      workspaceId = null;
      workspaceName = null;
      updateWorkspaceLabel();
      setBindingState('none');
      setBindNotice(t('Save this document and reopen it in its workspace.'));
      setPdfFallback(t('Open the correct workspace and refresh to connect this document.'));
      updateFileLabel();
      bufferedEvents.length = 0;
      return;
    }
    workspaceId = null;
    setBindingState('unavailable');
    setBindNotice(
      init.code === 'unsupported_host'
        ? t('This workspace cannot run TeXPane locally.')
        : (init.error ?? t('Open a local project in Orca to use TeXPane.')),
      'danger'
    );
    setPdfFallback(t('Run bin/texpane on the project host and forward its loopback port over SSH.'));
    updateFileLabel();
    initialized = true;
    bufferedEvents.length = 0;
    return;
  }

  setPdfFallback(null);
  setBindingState(init.match);
  if (init.match === 'unique' && init.path) {
    currentPath = init.path;
    setBindNotice(null);
  } else if (init.match === 'ambiguous') {
    currentPath = null;
    const candidates = init.ambiguous.slice(0, 6).join(', ');
    setBindNotice(
      [
        t('Multiple TeX files have identical contents.'),
        candidates,
        t('Make their contents distinct and reopen the file.')
      ]
        .filter(Boolean)
        .join(' '),
      'warning'
    );
  }
  updateFileLabel();
  initialized = true;
  replayBufferedEvents();

  if (init.path && init.match === 'unique' && init.pendingGoto) {
    handleGoto(init.pendingGoto);
  }
  if (init.match === 'unique' && currentPath && workspaceId) scheduleEditorLocation();
  if (workspaceId && currentPath) {
    try {
      const pending = await request<GotoTarget | null>('texpane.consumeGoto', {
        workspaceId,
        path: currentPath
      });
      if (seq === initSeq && !disposed && pending) handleGoto(pending);
    } catch {
      /* pending goto is best effort */
    }
  }
  void refreshState();
}

function handleDocumentReplace(value: string): void {
  if (!editor || disposed) return;
  const previous = editor.getDoc();
  editor.setDoc(value, true, value !== previous);
  if (sessionDoc) {
    editor.setReadOnly(sessionDoc.readOnly);
    readOnlyNotice = sessionDoc.readOnly;
    renderBindBanner();
  }
  updateCursor(editor.getCursor());
  if (value !== previous) {
    currentPath = null;
    updateFileLabel();
    void bindDocument();
  }
}

async function flushEditorToHost(): Promise<void> {
  if (!editor || !sessionDoc || disposed || sessionDoc.readOnly) return;
  // change() only schedules a debounced edit. Wait for host acceptance before save.
  // onChange already supplied each user edit. Replaying the buffer here can
  // replace a concurrent host update or change line endings on an untouched file.
  await sessionDoc.flush?.();
}

// Ignore replies from an earlier jump, document binding or PDF revision.
function startJump(): () => boolean {
  const id = ++syncSeq;
  const binding = initSeq;
  const load = pdfLoadSeq;
  return () => !disposed && id === syncSeq && binding === initSeq && load === pdfLoadSeq;
}

async function runForwardSync(): Promise<void> {
  if (!currentPath || !workspaceId || !editor || !viewer || !loadedPdfRev) return;
  const pos = editor.getCursor();
  const current = startJump();
  try {
    const hit = await request<ForwardSyncOutput>('texpane.forwardSync', {
      workspaceId,
      file: currentPath,
      rev: loadedPdfRev,
      line: pos.line,
      column: pos.column
    });
    if (!current()) return;
    const cursor = editor.getCursor();
    if (pos.line !== cursor.line || pos.column !== cursor.column) return;
    if (!hit) {
      showToast(t('SyncTeX found no matching PDF location.'));
      return;
    }
    viewer.scrollToLocation(hit.page, hit.x, hit.y, hit.width, hit.height);
  } catch (err) {
    if (current()) showToast(t('Could not locate the PDF position. {0}', errorText(err)));
  }
}

async function runReverseSync(point?: ReadingPosition): Promise<void> {
  if (!workspaceId || !viewer || !loadedPdfRev || loadingPdfRev || failedPdfRev) return;
  const current = startJump();
  try {
    // A double-click supplies an exact point. The arrow uses the current view.
    const target = point ?? (await viewer.getReadingPosition());
    if (!current()) return;
    if (!target) {
      showToast(t('Double-click text in the PDF to choose a location.'));
      return;
    }
    const res = await request<ReverseSyncResult>('texpane.reverseSync', {
      workspaceId,
      sourceFile: currentPath,
      rev: loadedPdfRev,
      ...target
    });
    if (!current()) return;
    if (res.error) {
      showToast(t('Could not open the source file. {0}', res.error));
      return;
    }
    if (!res.target) {
      showToast(t('SyncTeX found no matching source line.'));
      return;
    }
    if (res.target.file === null || res.target.file === currentPath) {
      if (pdfOnly) setPdfOnly(false);
      handleGoto(res.target);
    } else {
      showToast(
        t(
          'Opened {0} at line {1}. If needed, switch to TeXPane to follow the jump.',
          res.target.file,
          res.target.line
        )
      );
    }
    // When target.file differs, the worker opens it with editor.open and queues the goto;
    // the newly attached editor consumes it during editorInit (or on document replacement).
  } catch (err) {
    if (current()) showToast(t('Could not locate the source. {0}', errorText(err)));
  }
}

async function compileProject(): Promise<void> {
  if (!workspaceId) {
    showToast(t('Connect the editor to a local workspace first.'));
    return;
  }
  try {
    const state = await request<PluginState>('texpane.compile', { workspaceId, origin: 'editor' });
    if (state) applyState(state);
  } catch (err) {
    showToast(t('Could not compile. {0}', errorText(err)));
  }
}

async function stopProject(): Promise<void> {
  if (!workspaceId) return;
  try {
    const state = await request<PluginState>('texpane.stop', { workspaceId, origin: 'editor' });
    if (state) applyState(state);
  } catch (err) {
    showToast(t('Could not stop compilation. {0}', errorText(err)));
  }
}

function setPdfOnly(next: boolean): void {
  pdfOnly = next;
  appEl?.classList.toggle('pdf-only', pdfOnly);
  if (pdfOnlyBtn) {
    pdfOnlyBtn.setAttribute('aria-pressed', String(pdfOnly));
    pdfOnlyBtn.setAttribute('aria-label', pdfOnly ? t('Show editor and PDF') : t('PDF only'));
    pdfOnlyBtn.title = pdfOnly ? t('Show editor and PDF') : t('Show PDF only');
    pdfOnlyBtn.classList.toggle('active', pdfOnly);
  }
}

function wireUi(): void {
  const returnToSource = () => {
    void runReverseSync();
  };
  reverseSyncBtn?.addEventListener('click', returnToSource);
  reverseSyncCompactBtn?.addEventListener('click', returnToSource);
  // Orca can emit two detail-1 clicks instead of a native dblclick. Native
  // detail-2 clicks go through PdfViewer only. Single clicks never jump.
  let previousClick: (ReadingPosition & { time: number; load: number }) | undefined;
  pdfContainer?.addEventListener('click', event => {
    const last = previousClick;
    previousClick = undefined;
    if (event.detail !== 1 || !(event.target instanceof Element)) return;
    const page = event.target.closest<HTMLElement>('.pdf-page');
    if (!page || !viewer) return;
    const rect = page.getBoundingClientRect();
    const { zoom } = viewer.getState();
    const point = {
      page: Number(page.dataset.page),
      x: (event.clientX - rect.left) / zoom,
      y: (event.clientY - rect.top) / zoom
    };
    if (
      last &&
      last.load === pdfLoadSeq &&
      last.page === point.page &&
      event.timeStamp - last.time <= 400 &&
      Math.hypot(last.x - point.x, last.y - point.y) * zoom <= 5
    ) {
      void runReverseSync(point);
    } else {
      previousClick = { ...point, load: pdfLoadSeq, time: event.timeStamp };
    }
  });
  compileBtn?.addEventListener('click', () => {
    if (lastState?.compile.running || lastState?.compile.queued) void stopProject();
    else void compileProject();
  });
  forwardSyncBtn?.addEventListener('click', () => void runForwardSync());
  forwardSyncCompactBtn?.addEventListener('click', () => void runForwardSync());
  pdfOnlyBtn?.addEventListener('click', () => setPdfOnly(!pdfOnly));
  zoomOutBtn?.addEventListener('click', () => viewer?.zoomBy(0.9));
  zoomInBtn?.addEventListener('click', () => viewer?.zoomBy(1.1));
  zoomLabel?.addEventListener('click', () => viewer?.zoomActual());
  zoomFitBtn?.addEventListener('click', () => viewer?.zoomFit());
  refreshPdfBtn?.addEventListener('click', () => void manualRefreshPdf());
  if (splitter && appEl && !pdfOnly) {
    let dragging = false;
    const update = (event: PointerEvent): void => {
      const bodyEl = byId<HTMLElement>('body');
      if (!bodyEl) return;
      const rect = bodyEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((event.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.max(22, Math.min(78, pct));
      appEl.style.setProperty('--split', `${clamped}%`);
    };
    splitter.addEventListener('pointerdown', event => {
      if (pdfOnly) return;
      // Buttons stacked over the divider keep their own clicks and never start a drag.
      if (event.target instanceof Element && event.target.closest('button')) return;
      dragging = true;
      try {
        splitter.setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      document.body.classList.add('resizing');
      update(event);
      event.preventDefault();
    });
    splitter.addEventListener('pointermove', event => {
      if (dragging) update(event);
    });
    const end = (event: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove('resizing');
      try {
        splitter.releasePointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
    };
    splitter.addEventListener('pointerup', end);
    splitter.addEventListener('pointercancel', end);
  }
}

function showFallbackHost(reason: string): void {
  setBindingState('unavailable');
  setBindNotice(reason, 'danger');
  setPdfFallback(t('Use Orca Desktop or launch the standalone workspace with bin/texpane.'));
  if (compileBtn) compileBtn.disabled = true;
  if (forwardSyncBtn) forwardSyncBtn.disabled = true;
  if (forwardSyncCompactBtn) forwardSyncCompactBtn.disabled = true;
}

async function syncTypography(): Promise<void> {
  if (!orcaApi?.host?.has?.('editor.readTypography')) return;
  try {
    const font = await orcaApi.host.call('editor.readTypography');
    const style = document.documentElement.style;
    style.setProperty('--font-mono', font.cssFontFamily);
    style.setProperty('--font-size-editor', font.fontSize + 'px');
    style.setProperty('--editor-weight', font.fontWeight);
    style.setProperty(
      '--editor-line-height',
      font.lineHeight > 4 ? font.lineHeight + 'px' : String(font.lineHeight)
    );
  } catch {
    /* Keep theme defaults on older hosts. */
  }
}

async function bootstrap(): Promise<void> {
  wireUi();
  updateSyncControls();

  if (!orcaApi || !orcaApi.document || typeof orcaApi.document.session !== 'function') {
    showFallbackHost(t('Open this document in the TeXPane editor in Orca Desktop.'));
    return;
  }
  if (!orcaApi.plugin || typeof orcaApi.plugin.request !== 'function') {
    showFallbackHost(t('Orca cannot connect to the TeXPane worker.'));
    return;
  }
  if (!editorHost) {
    showFallbackHost(t('Missing editor container.'));
    return;
  }

  orcaApi.plugin.on('texpane.goto', payload => onScopedEvent('goto', payload));
  orcaApi.plugin.on('texpane.stateChanged', payload => onScopedEvent('state', payload));
  orcaApi.on?.('editor.flush', flushEditorToHost);

  void syncTypography();
  orcaApi.on?.('editor.typography.changed', syncTypography);
  editor = new TexEditor(editorHost, {
    readOnly: true,
    bindSave: false,
    onChange: () => {
      if (!sessionDoc || !editor) return;
      try {
        sessionDoc.change(editor.getDoc());
        if (bindBanner && !bindBanner.hidden) renderBindBanner();
      } catch (err) {
        showToast(t('Could not send changes to Orca. {0}', errorText(err)));
      }
    },
    onSave: () => undefined,
    onCursor: pos => updateCursor(pos)
  });

  let doc: TeXpaneFrameDocument;
  try {
    doc = await orcaApi.document.session<string>({
      decode: content => decodeDocument(content as { kind: 'text' | 'bytes'; text?: string }),
      encode: text => encodeDocument(text),
      merge: (base, outside, mine) => mergeLatexText(base, outside, mine)
    });
  } catch (err) {
    showFallbackHost(t('Could not open the document. {0}', errorText(err)));
    return;
  }
  // document.session resolves after Orca has supplied the editor locale.
  const chinese = isChinese(orcaApi.locale);
  t = translator(zhCN, chinese);
  if (chinese) translateShell(document, zhCN);
  if (pdfContainer) {
    viewer = new PdfViewer(
      pdfContainer,
      {
        onStatus: handleViewerStatus,
        onSyncToSource: (page, x, y) => void runReverseSync({ page, x, y })
      },
      {
        locale: orcaApi.locale,
        assets: pdfAssets,
        highlightDurationMs: 1500,
        cMapUrl: null,
        standardFontDataUrl: null
      }
    );
  }
  sessionDoc = doc;
  readOnlyNotice = doc.readOnly;
  editor.setDoc(doc.value, false, true);
  editor.setReadOnly(doc.readOnly);
  updateCursor(editor.getCursor());
  renderBindBanner();

  doc.onReplace(value => handleDocumentReplace(value));

  // Orca can reap idle Node workers, taking their file watchers with them.
  // Renew only a visible, trusted session that depends on automatic compilation.
  const renew = () => {
    if (
      document.visibilityState === 'visible' &&
      currentPath &&
      lastState?.trusted &&
      (lastState.compile.running || lastState.config.compileMode !== 'manual')
    )
      void refreshState();
  };
  const onVisibilityChange = () => {
    renew();
    if (document.visibilityState === 'visible') {
      scheduleEditorLocation();
    } else {
      clearLocationTimer();
    }
  };
  const renewal = window.setInterval(renew, 60_000);
  document.addEventListener('visibilitychange', onVisibilityChange);

  window.addEventListener('beforeunload', () => {
    if (disposed) return;
    disposed = true;
    clearInterval(renewal);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (toastTimer) clearTimeout(toastTimer);
    clearLocationTimer();
    try {
      editor?.destroy();
    } catch {
      /* ignore */
    }
    try {
      viewer?.destroy();
    } catch {
      /* ignore */
    }
    try {
      void sessionDoc?.dispose();
    } catch {
      /* ignore */
    }
  });

  await bindDocument();
}

void bootstrap().catch(err => {
  showFallbackHost(t('Could not start the editor. {0}', errorText(err)));
});
