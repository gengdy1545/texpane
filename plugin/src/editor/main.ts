import { createSearchPanel } from './search-panel.js';
import { zhCN } from './zh-CN.js';
import { pdfAssets } from '../../../packages/editor/src/pdf-offline.js';
import { resolveUiLocale } from '../../../packages/editor/src/locale.js';
import {
  TexEditor,
  PdfViewer,
  translator,
  translateShell,
  type PdfStatus,
  type ReadingPosition
} from '@texpane/editor';
import type { ProjectSelection } from '@texpane/core';
import type { EditorLocationEvent, PluginState } from '../protocol';
import { computeFingerprint } from '../fingerprint';
import type {
  EditorConnection,
  EditorInitResult,
  ForwardSyncOutput,
  GotoTarget,
  PdfChunkResult,
  PreviewPosition,
  RemoteChangedEvent,
  ReverseSyncResult,
  StateChangedEvent,
  GotoEvent
} from '../protocol';
import { decodeDocument, encodeDocument, mergeLatexText } from './sync';
import { MAX_SELECTION_LENGTH, selectionInfo } from './selection-info';
import { selectionChanged, selectionHasProject, selectionIdentity } from './selection';
import { isRemoteChangeForWorkspace, parseRemoteChanged, resolveInitIdentity } from './remote-lifecycle';

const orcaApi = (globalThis as { orca?: TeXpaneFrameOrca }).orca;

let t = translator(zhCN, resolveUiLocale(orcaApi?.locale) === 'zh-CN');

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
  type: 'goto' | 'state' | 'remote';
  payload: unknown;
}

let editor: TexEditor | null = null;
let viewer: PdfViewer | null = null;
let sessionDoc: TeXpaneFrameDocument | null = null;
let disposed = false;
let initialized = false;
let initSeq = 0;
let bindPendingSeq: number | null = null;
let remoteConnectPending = false;
let bindRetry: number | undefined;
let checkingConnection = false;
let stateReadFailed = false;
let currentPath: string | null = null;
// Orca keeps saving this document through its original host session, even when
// the sidebar selects another project with an identical source file.
let confirmedWorkspacePath: string | undefined;
/** Workspace this frame is pinned to; once known it never falls back to the focused workspace. */
let pinnedWorkspaceId: string | null = null;
/** Active workspace for requests; null while unavailable/disconnected/unbound. */
let workspaceId: string | null = null;
let remoteWorkspace = false;
let remoteConnected = false;
let workspaceName: string | null = null;
let lastState: PluginState | null = null;
/** Project selection this frame is bound to; changes force a safe rebind. */
let currentSelection: ProjectSelection | null = null;
let currentSelectionKey: string | null = null;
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
let pendingPreview: PreviewPosition | null = null;
let lastJumpId = 0;
let reverseJump: { key: string; at: number; controller: AbortController; pending: boolean } | null = null;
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
  return (
    !disposed &&
    initialized &&
    Boolean(workspaceId && currentPath && currentSelection) &&
    document.visibilityState === 'visible'
  );
}

function clearLocationTimer(): void {
  if (locationTimer !== null) {
    window.clearTimeout(locationTimer);
    locationTimer = null;
  }
}

// Empty selections on the same line are identical for the sidebar. Keep range
// coordinates local and defer parsing until the sidebar actually asks for a count.
let lastLocation: { file: string; line: number; from: number; to: number; selectionId?: string } | null = null;

function sameLocation(): boolean {
  if (!lastLocation || !editor || currentPath !== lastLocation.file || lastCursor.line !== lastLocation.line)
    return false;
  const { from, to } = editor.getSelectionRange();
  return from === to
    ? lastLocation.from === lastLocation.to
    : from === lastLocation.from && to === lastLocation.to;
}

function scheduleEditorLocation(): void {
  clearLocationTimer();
  if (!canReportLocation() || sameLocation()) return;
  locationTimer = window.setTimeout(() => {
    locationTimer = null;
    void reportEditorLocation();
  }, LOCATION_DEBOUNCE_MS);
}

async function reportEditorLocation(): Promise<void> {
  if (!canReportLocation() || !editor || !workspaceId || !currentPath || !currentSelection || sameLocation())
    return;
  const line = lastCursor.line;
  if (!Number.isInteger(line) || line < 1) return;
  const { from, to } = editor.getSelectionRange();
  const selectionTooLarge = to - from > MAX_SELECTION_LENGTH;
  const selectionId =
    to > from && !selectionTooLarge ? crypto.getRandomValues(new Uint32Array(4)).join('-') : undefined;
  const location = { file: currentPath, line, from, to, selectionId };
  lastLocation = location;
  try {
    await request('texpane.editorLocation', {
      workspaceId,
      generation: currentSelection.generation,
      file: currentPath,
      line,
      ...(selectionId ? { selectionId } : {}),
      selectionTooLarge,
      selection: null
    });
  } catch {
    if (lastLocation === location) lastLocation = null;
  }
}

function sendSelectionStats(payload: unknown): void {
  const input = payload as Partial<EditorLocationEvent> | null;
  if (
    !canReportLocation() ||
    !editor ||
    !input?.selectionId ||
    input.workspaceId !== workspaceId ||
    input.generation !== currentSelection?.generation ||
    input.file !== currentPath ||
    input.selectionId !== lastLocation?.selectionId ||
    !sameLocation()
  )
    return;
  const { selection } = selectionInfo(editor);
  if (selection)
    void request('texpane.editorLocation', {
      workspaceId,
      generation: input.generation,
      file: currentPath,
      line: lastCursor.line,
      selectionId: input.selectionId,
      selection
    }).catch(() => undefined);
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
  const selected = selectionHasProject(currentSelection);
  const available = Boolean(
    workspaceId && selected && pdf?.hasSynctex && pdf.rev === loadedPdfRev && !loadingPdfRev && !failedPdfRev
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

function isRemoteDisconnected(): boolean {
  return remoteWorkspace && Boolean(pinnedWorkspaceId) && !remoteConnected;
}

function applyState(state: PluginState): void {
  if (disposed) return;
  const nextKey = selectionIdentity(state.selection);
  if (nextKey !== null) {
    if (selectionChanged(currentSelectionKey, state.selection)) {
      currentSelection = state.selection;
      currentSelectionKey = nextKey;
      handleSelectionChanged();
      return;
    }
    currentSelection = state.selection;
    currentSelectionKey = nextKey;
  }
  if (!workspaceId) return;
  if (stateReadFailed) {
    stateReadFailed = false;
    setBindNotice(null);
  }
  lastState = state;
  const running = Boolean(state.compile.running || state.compile.queued);
  if (compileBtn) {
    compileBtn.disabled = !running && (!state.trusted || !state.mainFile || !selectionHasProject(state.selection));
  }
  showCompileBanner(state.compile.errorSummary ?? null, 'danger');
  if (
    !suppressAutoPdf &&
    document.visibilityState === 'visible' &&
    state.pdf &&
    state.pdf.rev !== attemptedPdfRev
  ) {
    void startPdfLoad(state.pdf.rev);
  }
  updateBuildState(lastState);
}

// The selected nested project changed: drop every bound view and in-flight call before
// identifying the open buffer again inside the new project.
function handleSelectionChanged(): void {
  if (disposed) return;
  clearLocationTimer();
  workspaceId = null;
  resetPreviewView();
  setBindNotice(null);
  setBindingState('pending');
  void bindDocument();
}

interface BuildStatusView {
  kind: 'idle' | 'untrusted' | 'running' | 'success' | 'stale' | 'error' | 'stopped' | 'disconnected';
  label: string;
  detail: string;
}

function describeBuildStatus(state: PluginState | null): BuildStatusView {
  if (isRemoteDisconnected()) {
    return {
      kind: 'disconnected',
      label: t('Disconnected'),
      detail: t('Connect this remote workspace in the TeXPane sidebar to compile and preview.')
    };
  }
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
    return { kind: 'success', label: t('Compiled'), detail: t('Preview of the last successful build.') };
  }
  if (!state.mainFile)
    return { kind: 'error', label: t('No main document'), detail: t('Choose a main document in the sidebar.') };
  return { kind: 'idle', label: t('Ready'), detail: t('Compile to preview the PDF.') };
}

function updateBuildState(state: PluginState | null): void {
  // Until the first project state and any existing PDF arrive, we don't yet
  // know whether the document has a build. Keep the empty message out of view.
  pdfContainer?.setAttribute('aria-busy', String(!state || !!loadingPdfRev));
  updateSyncControls();
  const view = describeBuildStatus(state);
  const running = Boolean(state?.compile.running || state?.compile.queued);
  if (compileBtn) {
    compileBtn.classList.toggle('is-stop', running);
    const label = running ? t('Stop') : t('Compile');
    const title = running ? t('Stop compilation') : t('Compile');
    compileBtn.setAttribute('aria-label', title);
    compileBtn.title = compileBtn.disabled && !running ? view.detail : title;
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
    pageIndicator.setAttribute(
      'aria-label',
      status.pageCount > 0 ? t('Page {0} of {1}', status.page, status.pageCount) : t('Current page / total pages')
    );
    pageIndicator.textContent = status.pageCount > 0 ? `${status.page} / ${status.pageCount}` : '- / -';
  }
  if (zoomLabel) zoomLabel.textContent = `${Math.round(status.zoom * 100)}%`;
}

function createViewer(): void {
  if (!pdfContainer || !orcaApi) return;
  pdfContainer.setAttribute('aria-busy', 'true');
  viewer = new PdfViewer(
    pdfContainer,
    {
      onStatus: handleViewerStatus,
      onSyncToSource: (page, x, y) => void runReverseSync({ page, x, y })
    },
    {
      locale: orcaApi.locale,
      assets: pdfAssets,
      highlightDurationMs: 1500
    }
  );
}

// Drops the rendered pages, canvases, pending PDF.js tasks and reading state with the
// viewer instance so a disconnected project cannot leave stale preview content on screen.
function recreateViewer(): void {
  if (viewer) {
    try {
      viewer.destroy();
    } catch {
      /* ignore */
    }
    viewer = null;
  }
  if (pdfContainer) pdfContainer.replaceChildren();
  createViewer();
  handleViewerStatus({
    loaded: false,
    loading: false,
    error: null,
    page: 1,
    pageCount: 0,
    zoom: 1,
    zoomMode: 'fit'
  });
}

function resetPreviewView(): void {
  ++pdfLoadSeq;
  ++syncSeq;
  cancelReverseJump();
  pendingPreview = null;
  lastJumpId = 0;
  currentPath = null;
  stateReadFailed = false;
  lastState = null;
  attemptedPdfRev = loadingPdfRev = loadedPdfRev = failedPdfRev = null;
  pdfFailureMessage = null;
  suppressAutoPdf = false;
  clearLocationTimer();
  showCompileBanner(null);
  if (compileBtn) compileBtn.disabled = true;
  recreateViewer();
  updateBuildState(null);
  updateFileLabel();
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
  const scoped = workspaceId ?? pinnedWorkspaceId;
  if (scoped) return { ...obj, workspaceId: scoped };
  return obj;
}

async function request<T>(name: string, input: unknown = {}, signal?: AbortSignal): Promise<T> {
  if (!orcaApi?.plugin?.request) throw new Error('Orca plugin API unavailable');
  return (await orcaApi.plugin.request(name, requestPayload(input), signal ? { signal } : undefined)) as T;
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
  cancelReverseJump();
  const seq = ++pdfLoadSeq;
  attemptedPdfRev = rev;
  loadingPdfRev = rev;
  failedPdfRev = null;
  pdfFailureMessage = null;
  updateBuildState(lastState);
  try {
    const bytes = await fetchRevisionBytes(rev, seq);
    if (seq !== pdfLoadSeq || disposed || !viewer || !bytes) return;
    const initial = pendingPreview;
    await viewer.loadBytes(bytes, initial?.rev === rev ? initial.viewport : true);
    if (seq !== pdfLoadSeq || disposed) return;
    const status = viewer.getState();
    if (status.error) {
      failedPdfRev = rev;
      pdfFailureMessage = status.error;
    } else {
      loadedPdfRev = rev;
      // A newer navigation can arrive while PDF.js is painting the first viewport.
      if (pendingPreview !== initial && pendingPreview?.rev === rev) {
        viewer.restoreViewport(pendingPreview.viewport);
      }
      pendingPreview = null;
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

async function refreshState(retryCancelled = true): Promise<void> {
  const ws = workspaceId;
  const binding = initSeq;
  if (!ws) return;
  try {
    const prior = lastState;
    const state = await request<PluginState>('texpane.getState', { workspaceId: ws });
    if (disposed || workspaceId !== ws || binding !== initSeq) return;
    if (lastState !== prior) return;
    applyState(state);
  } catch (err) {
    if (disposed || workspaceId !== ws || binding !== initSeq) return;
    // The frame may become visible just before Orca announces focus. That event
    // invalidates in-flight reads until the worker verifies the same workspace again.
    if (retryCancelled && remoteWorkspace && remoteConnected && errorCode(err) === 'cancelled') {
      return refreshState(false);
    }
    if (remoteWorkspace && errorCode(err) === 'remote_not_connected') {
      handleRemoteDisconnected();
    } else if (!bindNotice) {
      stateReadFailed = true;
      setBindNotice(t('Could not read project state. {0}', errorText(err)), 'warning');
    }
  }
}

async function manualRefreshPdf(): Promise<void> {
  if (!workspaceId || !currentPath) {
    await bindDocument();
    return;
  }
  const ws = workspaceId;
  const binding = initSeq;
  cancelReverseJump();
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
  if (disposed || workspaceId !== ws || binding !== initSeq) return;
  const rev = lastState?.pdf?.rev;
  if (rev) {
    await startPdfLoad(rev, true);
  } else {
    updateBuildState(lastState);
  }
}

function capturePreview(): PreviewPosition | null {
  if (!loadedPdfRev || loadingPdfRev) return null;
  const viewport = viewer?.captureViewport();
  if (!viewport) return null;
  const split = parseFloat(appEl?.style.getPropertyValue('--split') ?? '') || 50;
  return { rev: loadedPdfRev, viewport, split };
}

function handleGoto(target: GotoTarget | null): void {
  if (!target || !editor) return;
  if (target.file !== null && target.file !== currentPath) return;
  if (target.jumpId !== undefined) {
    if (target.jumpId <= lastJumpId) return;
    lastJumpId = target.jumpId;
  }
  if (pdfOnly) setPdfOnly(false);
  const preview = target.preview;
  if (preview && (!lastState || lastState.pdf?.rev === preview.rev)) {
    appEl?.style.setProperty('--split', `${preview.split}%`);
    if (loadedPdfRev === preview.rev && !loadingPdfRev) viewer?.restoreViewport(preview.viewport);
    else pendingPreview = preview;
  }
  editor.gotoLine(target.line || 1, target.column ?? 0, true);
}

function deliverEvent(type: 'goto' | 'state', payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  const eventWorkspaceId = (payload as { workspaceId?: unknown }).workspaceId;
  if (type === 'goto') {
    if (!workspaceId || eventWorkspaceId !== workspaceId) return;
    const event = payload as GotoEvent;
    if (!currentSelection || event.generation !== currentSelection.generation) return;
    handleGoto(event.target ?? null);
    // A live tab consumed the notification. Acknowledge only this exact jump,
    // so a later editorInit cannot replay it or lose a newer pending target.
    if (event.target?.jumpId && event.target.file === currentPath) {
      void request('texpane.consumeGoto', {
        workspaceId,
        generation: event.generation,
        path: currentPath,
        jumpId: event.target.jumpId
      }).catch(() => undefined);
    }
    return;
  }
  // State events also reach an unbound frame so a later project selection can rebind it.
  const scoped = workspaceId ?? pinnedWorkspaceId;
  if (!scoped || eventWorkspaceId !== scoped) return;
  const event = payload as StateChangedEvent;
  if (!event.state) return;
  if (remoteWorkspace && !remoteConnected) {
    // A state notification may outlive a disconnect. Check the worker before rebinding.
    void checkConnection();
    return;
  }
  applyState(event.state);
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
  for (const event of pending) {
    if (event.type === 'remote') {
      const remote = parseRemoteChanged(event.payload);
      if (remote) deliverRemoteChange(remote);
    } else {
      deliverEvent(event.type, event.payload);
    }
  }
}

function deliverRemoteChange(event: RemoteChangedEvent): void {
  if (!isRemoteChangeForWorkspace(event, pinnedWorkspaceId)) return;
  if (event.connected) handleRemoteConnected();
  else handleRemoteDisconnected();
}

function onRemoteChanged(payload: unknown): void {
  const event = parseRemoteChanged(payload);
  if (!event) return;
  if (!initialized) {
    if (bufferedEvents.length < 100) bufferedEvents.push({ type: 'remote', payload: event });
    return;
  }
  deliverRemoteChange(event);
}

function handleRemoteConnected(): void {
  if (!pinnedWorkspaceId) return;
  if (bindPendingSeq !== null) {
    // A connect can complete while editorInit for the disconnected state is still in
    // flight. Remember the event and rebind once that attempt settles instead of dropping it.
    remoteConnectPending = true;
    return;
  }
  remoteConnectPending = false;
  if (remoteConnected && workspaceId) {
    void refreshState();
    return;
  }
  remoteWorkspace = true;
  remoteConnected = true;
  setBindingState('pending');
  setBindNotice(null);
  setPdfFallback(t('Connecting to the remote workspace…'));
  void bindDocument();
}

function handleRemoteDisconnected(): void {
  if (!pinnedWorkspaceId || !remoteWorkspace) return;
  remoteConnectPending = false;
  const hadActiveState =
    remoteConnected ||
    workspaceId !== null ||
    currentPath !== null ||
    lastState !== null ||
    loadedPdfRev !== null ||
    loadingPdfRev !== null ||
    attemptedPdfRev !== null ||
    failedPdfRev !== null;
  remoteConnected = false;
  workspaceId = null;
  ++initSeq;
  cancelBindRetry();
  bindPendingSeq = null;
  clearLocationTimer();
  if (hadActiveState) {
    resetPreviewView();
  } else {
    updateSyncControls();
    if (compileBtn) compileBtn.disabled = true;
    updateBuildState(null);
  }
  setBindingState('unavailable');
  setBindNotice(null);
  setPdfFallback(t('Connect this remote workspace in the TeXPane sidebar to compile and preview.'));
  updateFileLabel();
  initialized = true;
  bufferedEvents.length = 0;
}

// Read only the connection and selection generation for this frame's original workspace. Never start SSH or read
// project data on the timer. A full bind still validates the target and fingerprint.
async function checkConnection(): Promise<void> {
  const id = pinnedWorkspaceId;
  if (
    !id ||
    disposed ||
    !remoteWorkspace ||
    checkingConnection ||
    bindPendingSeq !== null ||
    document.visibilityState !== 'visible'
  )
    return;
  const seq = initSeq;
  checkingConnection = true;
  try {
    const priorSelection = currentSelectionKey;
    const status = await request<EditorConnection>('texpane.editorConnection', { workspaceId: id });
    if (
      disposed ||
      seq !== initSeq ||
      priorSelection !== currentSelectionKey ||
      document.visibilityState !== 'visible'
    )
      return;
    if (status.connected === true && !remoteConnected) handleRemoteConnected();
    else if (status.connected === false && remoteConnected) handleRemoteDisconnected();
    else if (
      status.connected &&
      currentSelection &&
      status.generation !== null &&
      status.generation !== currentSelection.generation
    )
      handleSelectionChanged();
  } catch {
    // A failed bridge request is not proof of disconnection.
  } finally {
    checkingConnection = false;
  }
}

function cancelBindRetry(): void {
  window.clearTimeout(bindRetry);
  bindRetry = undefined;
}

function retryBinding(attempt: number): void {
  const delay = [350, 1200][attempt];
  if (delay === undefined || document.visibilityState !== 'visible') return;
  bindRetry = window.setTimeout(() => {
    if (document.visibilityState === 'visible') void bindDocument(attempt + 1);
  }, delay);
}

async function bindDocument(attempt = 0): Promise<void> {
  lastLocation = null;
  if (!editor || !sessionDoc || disposed) return;
  clearLocationTimer();
  cancelBindRetry();
  cancelReverseJump();
  const seq = ++initSeq;
  bindPendingSeq = seq;
  try {
    let fingerprint;
    try {
      fingerprint = computeFingerprint(editor.getDoc());
    } catch (err) {
      setBindingState('error');
      setBindNotice(t('Could not identify this document. {0}', errorText(err)), 'danger');
      return;
    }
    const requestedWorkspace = pinnedWorkspaceId ?? (await readContextWorkspaceId());
    if (seq !== initSeq || disposed) return;
    if (requestedWorkspace && !pinnedWorkspaceId) pinnedWorkspaceId = requestedWorkspace;
    let init: EditorInitResult;
    try {
      init = await request<EditorInitResult>('texpane.editorInit', {
        workspaceId: requestedWorkspace,
        // Orca validates JSON before dispatch; an unset path must be absent on first bind.
        ...(confirmedWorkspacePath !== undefined ? { expectedPath: confirmedWorkspacePath } : {}),
        fingerprint
      });
    } catch (err) {
      if (seq !== initSeq || disposed) return;
      workspaceId = null;
      resetPreviewView();
      setBindingState('error');
      setBindNotice(null);
      setPdfFallback(t('Could not connect to the workspace. {0}', errorText(err)));
      retryBinding(attempt);
      initialized = true;
      replayBufferedEvents();
      return;
    }
    if (seq !== initSeq || disposed || !init) return;

    const identity = resolveInitIdentity(init, requestedWorkspace, pinnedWorkspaceId);
    if (!identity.ok) {
      setBindingState('error');
      setBindNotice(t('This editor is bound to a different workspace.'), 'danger');
      return;
    }
    pinnedWorkspaceId = identity.identity.pinnedWorkspaceId;
    remoteWorkspace = identity.identity.remoteWorkspace;
    remoteConnected = identity.identity.remoteConnected;
    workspaceId = pinnedWorkspaceId;
    workspaceName = init.workspace ?? workspaceName;
    updateWorkspaceLabel();
    if (init.selection) {
      currentSelection = init.selection;
      currentSelectionKey = selectionIdentity(init.selection);
    } else if (init.match === 'unavailable') {
      currentSelection = null;
      currentSelectionKey = null;
    }

    if (init.match === 'unavailable') {
      workspaceId = null;
      if (remoteWorkspace && pinnedWorkspaceId) {
        resetPreviewView();
        setBindingState('unavailable');
        setBindNotice(null);
        if (remoteConnected) {
          setPdfFallback(
            init.failedStep === 'document'
              ? t('Could not identify this document. Refresh the preview to try again.')
              : t('Could not read the remote project. Refresh the preview to try again.')
          );
          retryBinding(attempt);
        } else {
          setPdfFallback(t('Connect this remote workspace in the TeXPane sidebar to compile and preview.'));
        }
      } else {
        resetPreviewView();
        setBindingState('unavailable');
        setBindNotice(
          init.code === 'unsupported_host'
            ? t('This workspace cannot be opened as a local project.')
            : (init.error ?? t('Open a local project or connect a remote workspace in the TeXPane sidebar.')),
          'danger'
        );
        setPdfFallback(t('Open a local project or connect a remote workspace in the TeXPane sidebar.'));
        updateFileLabel();
      }
      initialized = true;
      replayBufferedEvents();
      return;
    }

    const directory = init.selection?.directory;
    const matchedPath =
      init.match === 'unique' && init.path && directory
        ? directory === '.'
          ? init.path
          : `${directory}/${init.path}`
        : undefined;
    if (init.match === 'none' || (confirmedWorkspacePath && confirmedWorkspacePath !== matchedPath)) {
      // Orca exposes focused workspace metadata, not the document path. Never show
      // another project's PDF or allow builds when the buffer did not match.
      workspaceId = null;
      resetPreviewView();
      setBindingState('none');
      if (init.code === 'no_project') {
        setBindNotice(null);
        setPdfFallback(t('Select a project in the TeXPane sidebar to preview the PDF.'));
      } else if (init.code === 'stale_selection' || init.code === 'cancelled') {
        setBindingState('pending');
        setBindNotice(null);
        retryBinding(attempt);
        setPdfFallback(t('Connecting to the selected project…'));
      } else {
        setBindNotice(null);
        setPdfFallback(
          t(
            'This file did not match a file in the selected project. Check the project, save the file and refresh the preview.'
          )
        );
      }
      updateFileLabel();
      initialized = true;
      replayBufferedEvents();
      return;
    }

    setPdfFallback(null);
    setBindingState(init.match);
    if (init.match === 'unique' && init.path) {
      confirmedWorkspacePath ??= matchedPath;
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
    if (init.path && init.match === 'unique' && init.pendingGoto) handleGoto(init.pendingGoto);
    replayBufferedEvents();
    if (seq !== initSeq || disposed) return;
    // editorInit has already verified the revision. Overlap fetching the first
    // PDF chunk with the pending navigation and project state checks.
    if (!lastState && pendingPreview) void startPdfLoad(pendingPreview.rev);
    if (init.match === 'unique' && currentPath && workspaceId) scheduleEditorLocation();
    if (workspaceId && currentPath && currentSelection) {
      const generation = currentSelection.generation;
      try {
        const pending = await request<GotoTarget | null>('texpane.consumeGoto', {
          workspaceId,
          generation,
          path: currentPath
        });
        if (seq === initSeq && !disposed && pending) handleGoto(pending);
      } catch {
        /* pending goto is best effort */
      }
    }
    void refreshState();
  } finally {
    if (bindPendingSeq === seq) {
      bindPendingSeq = null;
      if (remoteConnectPending) {
        remoteConnectPending = false;
        if (pinnedWorkspaceId && (!remoteConnected || !workspaceId)) {
          handleRemoteConnected();
        }
      }
    }
  }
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

function cancelReverseJump(): void {
  if (reverseJump?.pending) reverseJump.controller.abort();
  reverseJump = null;
}

// Ignore replies from an earlier jump, document binding or PDF revision.
function startJump(): () => boolean {
  cancelReverseJump();
  ++syncSeq;
  return jumpGuard();
}

function jumpGuard(): () => boolean {
  const id = syncSeq;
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
  let current = jumpGuard();
  let jump: typeof reverseJump = null;
  try {
    // Resolve the arrow first. Two rapid presses after scrolling to a different
    // page are distinct jumps, even though the same button dispatched both.
    const target = point ?? (await viewer.getReadingPosition());
    if (!current()) return;
    if (!target) {
      showToast(t('Double-click text in the PDF to choose a location.'));
      return;
    }
    const key = `${target.page}:${Math.round(target.x)}:${Math.round(target.y)}`;
    const at = performance.now();
    if (reverseJump?.key === key && (reverseJump.pending || at - reverseJump.at < 350)) return;
    current = startJump();
    jump = { key, at, controller: new AbortController(), pending: true };
    reverseJump = jump;
    const preview = capturePreview();
    const res = await request<ReverseSyncResult>(
      'texpane.reverseSync',
      {
        workspaceId,
        sourceFile: currentPath,
        rev: loadedPdfRev,
        ...(currentSelection && { generation: currentSelection.generation }),
        ...(preview && { preview }),
        ...target
      },
      jump.controller.signal
    );
    if (!current()) return;
    const jumpTarget = res.target;
    if (jumpTarget && jumpTarget.file !== null && jumpTarget.file !== currentPath && (res.error || !res.opened)) {
      // The host refused to open another editor tab. Keep the target visible so the
      // reader can reach it manually instead of losing the SyncTeX result.
      showToast(
        t(
          'Could not open {0}. Open it in Orca and use Go to source to reach line {1}.',
          jumpTarget.file,
          jumpTarget.line
        )
      );
      return;
    }
    if (res.error) {
      showToast(t('Could not open the source file. {0}', res.error));
      return;
    }
    if (!jumpTarget) {
      showToast(t('SyncTeX found no matching source line.'));
      return;
    }
    if (jumpTarget.file === null || jumpTarget.file === currentPath) {
      handleGoto(jumpTarget);
    }
    // When target.file differs, the worker opens it with editor.open and queues the goto;
    // the newly attached editor consumes it during editorInit (or on document replacement).
  } catch (err) {
    if (current()) showToast(t('Could not locate the source. {0}', errorText(err)));
  } finally {
    if (jump) jump.pending = false;
  }
}

async function compileProject(): Promise<void> {
  if (!workspaceId) {
    showToast(t('Connect the editor to a workspace first.'));
    return;
  }
  if (!currentSelection || currentSelection.directory === null) {
    showToast(t('Select a project in the TeXPane sidebar to edit and compile.'));
    return;
  }
  const generation = currentSelection.generation;
  const ws = workspaceId;
  const binding = initSeq;
  try {
    const state = await request<PluginState>('texpane.compile', {
      workspaceId: ws,
      origin: 'editor',
      generation
    });
    if (disposed || workspaceId !== ws || binding !== initSeq) return;
    if (state) applyState(state);
  } catch (err) {
    if (!disposed && workspaceId === ws && binding === initSeq) {
      showToast(t('Could not compile. {0}', errorText(err)));
    }
  }
}

async function stopProject(): Promise<void> {
  if (!workspaceId || !currentSelection || currentSelection.directory === null) return;
  const generation = currentSelection.generation;
  const ws = workspaceId;
  const binding = initSeq;
  try {
    const state = await request<PluginState>('texpane.stop', {
      workspaceId: ws,
      origin: 'editor',
      generation
    });
    if (disposed || workspaceId !== ws || binding !== initSeq) return;
    if (state) applyState(state);
  } catch (err) {
    if (!disposed && workspaceId === ws && binding === initSeq) {
      showToast(t('Could not stop compilation. {0}', errorText(err)));
    }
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
  setPdfFallback(t('Open this document in the TeXPane editor in Orca Desktop.'));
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
    // Orca uses 0 for automatic spacing. Remove any previous override to restore the editor default.
    const height = font.lineHeight;
    if (Number.isFinite(height) && height > 0) {
      style.setProperty('--editor-line-height', height > 4 ? height + 'px' : String(height));
    } else {
      style.removeProperty('--editor-line-height');
    }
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

  orcaApi.plugin.on('texpane.selectionRequested', sendSelectionStats);
  orcaApi.plugin.on('texpane.goto', payload => onScopedEvent('goto', payload));
  orcaApi.plugin.on('texpane.stateChanged', payload => onScopedEvent('state', payload));
  orcaApi.plugin.on('texpane.remoteChanged', payload => onRemoteChanged(payload));
  orcaApi.on?.('editor.flush', flushEditorToHost);

  void syncTypography();
  orcaApi.on?.('editor.typography.changed', syncTypography);
  editor = new TexEditor(editorHost, {
    createSearchPanel: view => createSearchPanel(view, t),
    readOnly: true,
    bindSave: false,
    onChange: () => {
      if (lastLocation?.selectionId) lastLocation = null;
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
  const chinese = resolveUiLocale(orcaApi.locale) === 'zh-CN';
  t = translator(zhCN, chinese);
  if (chinese) translateShell(document, zhCN);
  createViewer();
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
  // Keep bitmaps through quick tab switches. Only a long-hidden document loses its rasters.
  let releasePages: ReturnType<typeof setTimeout> | undefined;
  const resume = () => {
    if (document.visibilityState !== 'visible' || disposed) return;
    clearTimeout(releasePages);
    viewer?.setRenderingSuspended(false);
    if (bindPendingSeq !== null) return;
    if (!workspaceId && pinnedWorkspaceId) {
      if (isRemoteDisconnected()) void checkConnection();
      else void bindDocument();
    } else if (workspaceId) {
      // A manual local session can also be reaped while hidden. Reconcile on
      // resume without keeping that session alive on the periodic timer.
      void refreshState();
    }
    lastLocation = null;
    scheduleEditorLocation();
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') return resume();
    clearLocationTimer();
    clearTimeout(releasePages);
    releasePages = setTimeout(() => {
      if (!disposed && document.visibilityState === 'hidden') viewer?.setRenderingSuspended(true);
    }, 30_000);
  };
  const renewal = window.setInterval(renew, 60_000);
  // Isolated editor frames may miss the sidebar's connect/disconnect event even
  // while visible. This probe does not touch the remote host.
  const connectionCheck = window.setInterval(() => void checkConnection(), 5000);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', resume);

  window.addEventListener('beforeunload', () => {
    if (disposed) return;
    disposed = true;
    cancelReverseJump();
    clearTimeout(releasePages);
    clearInterval(renewal);
    clearInterval(connectionCheck);
    cancelBindRetry();
    window.removeEventListener('focus', resume);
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
