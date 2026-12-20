/**
 * VS Code preview webview entry. Bundled as a browser IIFE (`dist/preview.js`) together with the
 * in-process PDF.js worker, CMaps and standard fonts. All PDF bytes arrive from the extension
 * host as bounded, ordered ArrayBuffer chunks; this script never fetches network or local files.
 */
import { PdfViewer, type PdfStatus } from '../../../packages/editor/src/pdf-viewer.js';
import { pdfAssets } from '../../../packages/editor/src/pdf-offline.js';
import { resolveUiLocale } from '../../../packages/editor/src/locale.js';
import {
  buildAction,
  parseHostMessage,
  type HostToWebviewMessage,
  type PreviewHighlight,
  type PreviewViewState
} from '../preview-protocol.js';
import { previewTranslator } from '../preview-i18n.js';

interface VsCodeWebviewApi {
  postMessage(message: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeWebviewApi;

const vscodeApi = acquireVsCodeApi();
const locale = resolveUiLocale(document.body.dataset.locale);
const t = previewTranslator(locale);

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

const appEl = byId<HTMLElement>('app');
const pdfContainer = byId<HTMLElement>('pdfContainer');
const compileBtn = byId<HTMLButtonElement>('compileBtn');
const compileLabel = byId<HTMLElement>('compileLabel');
const pdfTools = byId<HTMLElement>('pdfTools');
const noticeEl = byId<HTMLElement>('notice');
const loadStatusEl = byId<HTMLElement>('loadStatus');
const pageIndicatorEl = byId<HTMLElement>('pageIndicator');
const zoomLabelEl = byId<HTMLButtonElement>('zoomLabel');
const zoomOutBtn = byId<HTMLButtonElement>('zoomOutBtn');
const zoomInBtn = byId<HTMLButtonElement>('zoomInBtn');
const zoomFitBtn = byId<HTMLButtonElement>('zoomFitBtn');
const refreshPdfBtn = byId<HTMLButtonElement>('refreshPdfBtn');
const goToSourceBtn = byId<HTMLButtonElement>('goToSourceBtn');

const EMPTY_STATUS: PdfStatus = {
  loaded: false,
  loading: false,
  error: null,
  page: 1,
  pageCount: 0,
  zoom: 1,
  zoomMode: 'fit'
};

type Notice = { text: string; tone: 'info' | 'error' };
let notice: Notice | null = null;
let viewer: PdfViewer | null = null;
let projectState: PreviewViewState | null = null;
let lastStatus: PdfStatus = EMPTY_STATUS;
let loadedRev: string | null = null;
let pendingHighlight: PreviewHighlight | null = null;

// Incoming revision transfer state. Chunks must arrive contiguously for one pinned revision.
let receiving = false;
let expectedRev: string | null = null;
let expectedSize = 0;
let received = 0;
let buffer: Uint8Array | null = null;
let receiveSeq = 0;

function post(message: unknown): void {
  try {
    vscodeApi.postMessage(message);
  } catch {
    /* The host may have disposed the webview. */
  }
}

function resetReceiveState(): void {
  receiving = false;
  expectedRev = null;
  expectedSize = 0;
  received = 0;
  buffer = null;
}

function cancelReceive(): void {
  receiveSeq++;
  resetReceiveState();
}

function showNotice(tone: 'info' | 'error', message: string | null): void {
  notice = message ? { text: message, tone } : null;
  renderNotice();
}

function projectNotice(state: PreviewViewState | null): Notice | null {
  if (!state) return null;
  if (!state.pdfRev) {
    if (!state.trusted) return { text: t('Enable compilation in the TeXPane sidebar.'), tone: 'info' };
    if (!state.hasMain) return { text: t('Select a main file in the TeXPane sidebar.'), tone: 'info' };
  }
  if (buildAction(state) === 'stop') {
    if (state.pdfRev) return null;
    return { text: state.compileRunning ? t('Compiling…') : t('Compilation queued…'), tone: 'info' };
  }
  if (state.compileStatus === 'error') {
    return {
      text: state.pdfRev ? t('Compilation failed. Showing the last successful PDF.') : t('Compilation failed.'),
      tone: 'error'
    };
  }
  if (state.pdfRev) return null;
  if (state.compileStatus === 'stopped') return { text: t('Compilation stopped.'), tone: 'info' };
  return { text: t('Click Compile to preview the PDF.'), tone: 'info' };
}

function renderNotice(): void {
  if (!noticeEl) return;
  const current = notice ?? projectNotice(projectState);
  noticeEl.hidden = !current;
  if (!current) {
    if (noticeEl.textContent) noticeEl.textContent = '';
    return;
  }
  noticeEl.dataset.tone = current.tone;
  noticeEl.setAttribute('role', current.tone === 'error' ? 'alert' : 'status');
  if (noticeEl.textContent !== current.text) noticeEl.textContent = current.text;
}

function updateUi(): void {
  const action = buildAction(projectState);
  if (compileBtn && compileLabel) {
    const label = action === 'stop' ? t('Stop') : t('Compile');
    compileBtn.disabled = !action;
    compileBtn.classList.toggle('stopping', action === 'stop');
    compileBtn.title = action ? label : (projectNotice(projectState)?.text ?? label);
    compileBtn.setAttribute('aria-label', label);
    if (compileLabel.textContent !== label) compileLabel.textContent = label;
  }
  if (pdfTools) pdfTools.hidden = !projectState?.pdfRev;
  if (refreshPdfBtn) refreshPdfBtn.disabled = receiving || lastStatus.loading;
  for (const button of [zoomInBtn, zoomOutBtn, zoomFitBtn, zoomLabelEl]) {
    if (button) button.disabled = !lastStatus.loaded;
  }
  if (pageIndicatorEl) {
    if (lastStatus.pageCount > 0) {
      pageIndicatorEl.textContent = `${lastStatus.page} / ${lastStatus.pageCount}`;
      pageIndicatorEl.setAttribute('aria-label', t('Page {0} of {1}', lastStatus.page, lastStatus.pageCount));
    } else {
      pageIndicatorEl.textContent = '- / -';
      pageIndicatorEl.setAttribute('aria-label', t('Current page / total pages'));
    }
  }
  if (zoomLabelEl) zoomLabelEl.textContent = `${Math.round(lastStatus.zoom * 100)}%`;

  const canSync = Boolean(
    loadedRev && !receiving && viewer && lastStatus.loaded && !lastStatus.loading && !lastStatus.error
  );
  if (goToSourceBtn) {
    goToSourceBtn.hidden = !projectState?.trusted || !projectState.hasSynctex || !projectState.pdfRev;
    goToSourceBtn.disabled = !canSync || !projectState?.trusted || loadedRev !== projectState.pdfRev;
  }

  if (loadStatusEl) {
    if (receiving && expectedSize > 0) {
      const percent = Math.max(0, Math.min(100, Math.round((received / expectedSize) * 100)));
      loadStatusEl.textContent = t('Loading PDF… {0}%', percent);
    } else if (lastStatus.loading) {
      loadStatusEl.textContent = t('Loading PDF…');
    } else if (action === 'compile' && loadedRev && projectState?.compileStatus !== 'error') {
      loadStatusEl.textContent =
        projectState?.compileStatus === 'stopped' ? t('Stopped') : projectState?.stale ? t('Out of date') : '';
    } else {
      loadStatusEl.textContent = '';
    }
  }

  if (appEl) {
    appEl.dataset.pdf = loadedRev ? 'loaded' : receiving ? 'loading' : projectState?.pdfRev ? 'pending' : 'empty';
  }

  renderNotice();
}

function handleStatus(status: PdfStatus): void {
  lastStatus = status;
  updateUi();
}

function handleSyncToSource(page: number, x: number, y: number): void {
  if (
    !loadedRev ||
    receiving ||
    !projectState?.trusted ||
    !projectState.hasSynctex ||
    loadedRev !== projectState.pdfRev ||
    !viewer ||
    !viewer.getState().loaded
  )
    return;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return;
  post({
    type: 'reverse-sync',
    rev: loadedRev,
    page,
    x: Math.min(20_000, x),
    y: Math.min(20_000, y)
  });
}

function createViewer(): void {
  if (!pdfContainer) return;
  viewer = new PdfViewer(
    pdfContainer,
    {
      onStatus: handleStatus,
      onSyncToSource: handleSyncToSource
    },
    {
      locale,
      assets: pdfAssets,
      cMapUrl: null,
      standardFontDataUrl: null,
      highlightDurationMs: 1800
    }
  );
  lastStatus = viewer.getState();
}

function resetViewer(): void {
  cancelReceive();
  loadedRev = null;
  pendingHighlight = null;
  if (viewer) {
    try {
      viewer.destroy();
    } catch {
      /* ignore */
    }
    viewer = null;
  }
  if (pdfContainer) pdfContainer.replaceChildren();
  lastStatus = EMPTY_STATUS;
  updateUi();
}

function handleState(next: PreviewViewState): void {
  if (
    projectState?.pdfRev !== next.pdfRev ||
    projectState?.trusted !== next.trusted ||
    projectState?.hasMain !== next.hasMain ||
    buildAction(next) === 'stop'
  )
    notice = null;
  projectState = next;
  if (next.pdfRev === null) {
    // No revision is available: drop partial bytes and clear any previously shown document.
    if (receiving) cancelReceive();
    if (
      loadedRev !== null ||
      (viewer && (viewer.getState().loaded || viewer.getState().loading || viewer.getState().error))
    ) {
      resetViewer();
      return;
    }
    pendingHighlight = null;
  } else {
    if (receiving && expectedRev !== next.pdfRev) cancelReceive();
    if (pendingHighlight && pendingHighlight.rev !== next.pdfRev) pendingHighlight = null;
  }
  updateUi();
}

function failReceive(rev: string): void {
  cancelReceive();
  showNotice('error', t('The PDF data is incomplete or invalid.'));
  post({ type: 'load-failed', rev });
  updateUi();
}

function handleLoadStart(rev: string, size: number): void {
  cancelReceive();
  let next: Uint8Array;
  try {
    next = new Uint8Array(size);
  } catch {
    showNotice('error', t('The PDF is too large to preview.'));
    post({ type: 'load-failed', rev });
    updateUi();
    return;
  }
  expectedRev = rev;
  expectedSize = size;
  received = 0;
  buffer = next;
  receiving = true;
  showNotice('info', null);
  updateUi();
}

function handleChunk(message: Extract<HostToWebviewMessage, { type: 'chunk' }>): void {
  if (!receiving || !buffer || message.rev !== expectedRev || message.size !== expectedSize) {
    if (receiving && expectedRev !== null && message.rev === expectedRev) failReceive(message.rev);
    return;
  }
  if (message.offset !== received) {
    failReceive(message.rev);
    return;
  }
  const bytes = new Uint8Array(message.data);
  if (bytes.byteLength === 0 || message.offset + bytes.byteLength > expectedSize) {
    failReceive(message.rev);
    return;
  }
  buffer.set(bytes, message.offset);
  received += bytes.byteLength;
  updateUi();
}

async function handleLoadComplete(rev: string, size: number): Promise<void> {
  if (!receiving || !buffer || rev !== expectedRev || size !== expectedSize || received !== expectedSize) {
    if (receiving && rev === expectedRev) failReceive(rev);
    return;
  }
  const bytes = buffer;
  const seq = receiveSeq;
  resetReceiveState();
  updateUi();
  if (!viewer) createViewer();
  const target = viewer;
  if (!target) {
    post({ type: 'load-failed', rev });
    return;
  }
  try {
    await target.loadBytes(bytes, true);
  } catch {
    if (seq === receiveSeq) {
      loadedRev = null;
      showNotice('error', t('The PDF preview failed to load.'));
      post({ type: 'load-failed', rev });
      updateUi();
    }
    return;
  }
  if (seq !== receiveSeq) return;
  const status = target.getState();
  if (status.error) {
    loadedRev = null;
    showNotice('error', status.error);
    post({ type: 'load-failed', rev });
    updateUi();
    return;
  }
  loadedRev = rev;
  lastStatus = status;
  updateUi();
  post({ type: 'loaded', rev });
  const pending = pendingHighlight;
  if (pending && pending.rev === rev) {
    pendingHighlight = null;
    target.scrollToLocation(pending.page, pending.x, pending.y, pending.width, pending.height);
  }
}

function handleLoadError(rev: string, message: string): void {
  if (receiving && rev === expectedRev) cancelReceive();
  // A failed read keeps any already displayed document (for example the last successful PDF);
  // only a viewer that ended up in an error state is reset.
  if (viewer && viewer.getState().error) resetViewer();
  showNotice('error', message);
  updateUi();
}

function handleHighlight(highlight: PreviewHighlight): void {
  if (projectState && projectState.pdfRev !== highlight.rev) return;
  if (loadedRev === highlight.rev && !receiving && viewer && viewer.getState().loaded) {
    pendingHighlight = null;
    showNotice('info', null);
    viewer.scrollToLocation(highlight.page, highlight.x, highlight.y, highlight.width, highlight.height);
    return;
  }
  pendingHighlight = highlight;
}

function handleHostMessage(message: HostToWebviewMessage): void {
  switch (message.type) {
    case 'state':
      handleState(message.state);
      break;
    case 'notice':
      showNotice(message.tone === 'error' ? 'error' : 'info', message.message);
      break;
    case 'load-start':
      handleLoadStart(message.rev, message.size);
      break;
    case 'chunk':
      handleChunk(message);
      break;
    case 'load-complete':
      void handleLoadComplete(message.rev, message.size);
      break;
    case 'load-error':
      handleLoadError(message.rev, message.message);
      break;
    case 'highlight':
      handleHighlight({
        rev: message.rev,
        page: message.page,
        x: message.x,
        y: message.y,
        width: message.width,
        height: message.height
      });
      break;
    default:
      break;
  }
}

async function reverseSyncFromReadingPosition(): Promise<void> {
  const target = viewer;
  const rev = loadedRev;
  if (!target || !rev || receiving) return;
  const status = target.getState();
  if (!status.loaded || status.loading || status.error) return;
  let position;
  try {
    position = await target.getReadingPosition();
  } catch {
    position = null;
  }
  if (loadedRev !== rev || receiving) return;
  if (!position) {
    showNotice('info', t('Double-click text in the PDF to choose a location.'));
    return;
  }
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || position.x < 0 || position.y < 0) return;
  showNotice('info', null);
  post({
    type: 'reverse-sync',
    rev,
    page: position.page,
    x: Math.min(20_000, position.x),
    y: Math.min(20_000, position.y)
  });
}

window.addEventListener('message', event => {
  const message = parseHostMessage(event.data);
  if (!message) return;
  handleHostMessage(message);
});

compileBtn?.addEventListener('click', () => {
  const action = buildAction(projectState);
  if (action) post({ type: action });
});
zoomOutBtn?.addEventListener('click', () => viewer?.zoomBy(0.9));
zoomInBtn?.addEventListener('click', () => viewer?.zoomBy(1.1));
zoomLabelEl?.addEventListener('click', () => viewer?.zoomActual());
zoomFitBtn?.addEventListener('click', () => viewer?.zoomFit());
refreshPdfBtn?.addEventListener('click', () => {
  showNotice('info', null);
  post({ type: 'refresh' });
});
goToSourceBtn?.addEventListener('click', () => void reverseSyncFromReadingPosition());

window.addEventListener('pagehide', () => {
  cancelReceive();
  if (viewer) {
    try {
      viewer.destroy();
    } catch {
      /* ignore */
    }
    viewer = null;
  }
});

updateUi();
post({ type: 'ready' });
