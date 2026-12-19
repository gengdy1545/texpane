import { zhCN } from './zh-CN.js';
import type { EffectiveConfig, FileNode, OutlineItem, ProjectState } from '@texpane/core';
import { ApiClient, ApiError, type SyncConflictPayload } from './api.js';
import {
  PdfViewer,
  TexEditor,
  resolveUiLocale,
  translator,
  translateShell,
  type PdfStatus
} from '@texpane/editor';

const chinese = resolveUiLocale(navigator.language) === 'zh-CN';
const t = translator(zhCN, chinese);
if (chinese) translateShell(document, zhCN);

const $id = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const authScreen = $id<HTMLDivElement>('authScreen');
const authMessage = $id<HTMLParagraphElement>('authMessage');
const projectNameEl = $id<HTMLDivElement>('projectName');
const statusPill = $id<HTMLDivElement>('statusPill');
const statusText = $id<HTMLSpanElement>('statusText');
const mainSelect = $id<HTMLSelectElement>('mainSelect');
const engineSelect = $id<HTMLSelectElement>('engineSelect');
const modeSelect = $id<HTMLSelectElement>('modeSelect');
const trustToggle = $id<HTMLInputElement>('trustToggle');
const compileBtn = $id<HTMLButtonElement>('compileBtn');
const stopBtn = $id<HTMLButtonElement>('stopBtn');
const configBtn = $id<HTMLButtonElement>('configBtn');
const buildSummary = $id<HTMLSpanElement>('buildSummary');
const pdfOnlyBtn = $id<HTMLButtonElement>('pdfOnlyBtn');
const appEl = $id<HTMLDivElement>('app');
const globalBanner = $id<HTMLDivElement>('globalBanner');
const tabFilesBtn = $id<HTMLButtonElement>('tabFilesBtn');
const tabOutlineBtn = $id<HTMLButtonElement>('tabOutlineBtn');
const collapseSidebarBtn = $id<HTMLButtonElement>('collapseSidebarBtn');
const sidebar = $id<HTMLElement>('sidebar');
const filesPane = $id<HTMLDivElement>('filesPane');
const outlinePane = $id<HTMLDivElement>('outlinePane');
const fileTreeEl = $id<HTMLDivElement>('fileTree');
const outlineListEl = $id<HTMLDivElement>('outlineList');
const outlineCountEl = $id<HTMLSpanElement>('outlineCount');
const currentFilePathEl = $id<HTMLSpanElement>('currentFilePath');
const dirtyDot = $id<HTMLSpanElement>('dirtyDot');
const saveStateEl = $id<HTMLSpanElement>('saveState');
const saveBtn = $id<HTMLButtonElement>('saveBtn');
const forwardSyncBtn = $id<HTMLButtonElement>('forwardSyncBtn');
const conflictBanner = $id<HTMLDivElement>('conflictBanner');
const conflictText = $id<HTMLSpanElement>('conflictText');
const conflictReloadBtn = $id<HTMLButtonElement>('conflictReloadBtn');
const conflictOverwriteBtn = $id<HTMLButtonElement>('conflictOverwriteBtn');
const conflictDismissBtn = $id<HTMLButtonElement>('conflictDismissBtn');
const editorHost = $id<HTMLDivElement>('editorHost');
const bottomPanel = $id<HTMLDivElement>('bottomPanel');
const diagTabBtn = $id<HTMLButtonElement>('diagTabBtn');
const logTabBtn = $id<HTMLButtonElement>('logTabBtn');
const togglePanelBtn = $id<HTMLButtonElement>('togglePanelBtn');
const diagPanel = $id<HTMLDivElement>('diagPanel');
const logPanel = $id<HTMLPreElement>('logPanel');
const diagCount = $id<HTMLSpanElement>('diagCount');
const pdfPane = $id<HTMLElement>('pdfPane');
const pdfContainer = $id<HTMLDivElement>('pdfContainer');
const pdfStaleBadge = $id<HTMLSpanElement>('pdfStaleBadge');
const zoomOutBtn = $id<HTMLButtonElement>('zoomOutBtn');
const zoomLabel = $id<HTMLButtonElement>('zoomLabel');
const zoomInBtn = $id<HTMLButtonElement>('zoomInBtn');
const zoomFitBtn = $id<HTMLButtonElement>('zoomFitBtn');
const refreshPdfBtn = $id<HTMLButtonElement>('refreshPdfBtn');
const pageIndicator = $id<HTMLSpanElement>('pageIndicator');
const splitter = $id<HTMLDivElement>('splitter');
const toastEl = $id<HTMLDivElement>('toast');
const configDialog = $id<HTMLDialogElement>('configDialog');
const configBody = $id<HTMLDivElement>('configBody');

let api: ApiClient;
let editor: TexEditor;
let viewer: PdfViewer;
let state: ProjectState | null = null;
let currentFile: string | null = null;
let savedContent = '';
let currentHash: string | null = null;
let dirty = false;
let activeSave: Promise<boolean> | null = null;
let conflictHash: string | null = null;
let conflictDeleted = false;
let requestedPdfRev: string | null = null;
let loadedPdfRev: string | null = null;
let syncSeq = 0;
let activeOutlineIndex: number | null = null;
let activeSideTab: 'files' | 'outline' = 'files';
let bootstrapped = false;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let logOpen = false;
let liveLog = '';
const collapsedDirs = new Set<string>();
let fileGeneration = 0;
let openSeq = 0;

function normalizeContent(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function clearAutoSave(): void {
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
}

function scheduleAutoSave(): void {
  clearAutoSave();
  if (!state?.trusted || state.config.compileMode !== 'auto') return;
  if (!dirty || conflictHash || conflictDeleted) return;
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    if (dirty) void saveCurrent(false);
  }, 900);
}

function syncAutoSave(): void {
  if (!state?.trusted || state.config.compileMode !== 'auto' || !dirty || conflictHash || conflictDeleted) {
    clearAutoSave();
  } else if (!autoSaveTimer) {
    scheduleAutoSave();
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

function showToast(message: string, duration = 2800): void {
  toastEl.textContent = message;
  toastEl.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.add('hidden');
    toastTimer = null;
  }, duration);
}

function showGlobalBanner(message: string, isError = false): void {
  globalBanner.textContent = message;
  globalBanner.classList.toggle('error', isError);
  globalBanner.classList.remove('hidden');
}

function hideGlobalBanner(): void {
  globalBanner.classList.add('hidden');
}

function showAuthScreen(message: string): void {
  authMessage.textContent = message;
  authScreen.classList.remove('hidden');
}

function setDirty(next: boolean): void {
  const wasDirty = dirty;
  dirty = next;
  dirtyDot.classList.toggle('hidden', !dirty);
  if (dirty) setSaveState(t('Unsaved'));
  else if (wasDirty) setSaveState('');
  if (state) renderFiles();
}

function setSaveState(text: string, cls: 'ok' | 'error' | '' = ''): void {
  saveStateEl.textContent = text;
  saveStateEl.className = `save-state${cls ? ` ${cls}` : ''}`;
}

// ------------------------------------------------------------------ auth/bootstrap

function readLaunchToken(): string | null {
  const hash = window.location.hash.replace(/^#/, '');
  if (!hash) return null;
  return new URLSearchParams(hash).get('token');
}

async function bootstrap(): Promise<void> {
  const token = readLaunchToken();
  // The launch token is carried only in the fragment and stays valid for the process lifetime.
  // Drop it from the address bar and browser history before any network request.
  try {
    window.history.replaceState(null, '', window.location.pathname);
  } catch {
    /* ignore */
  }
  api = new ApiClient(token);
  try {
    const ok = await api.authenticate();
    if (!ok) {
      showAuthScreen(t('Open the complete launch URL from the terminal, including its token.'));
      return;
    }
  } catch {
    showAuthScreen(t('Could not connect to TeXPane. Check that the local server is running.'));
    return;
  }
  initUI();
  connectEvents();
  try {
    applyState(await api.getState());
  } catch (err) {
    showGlobalBanner(t('Could not load the project. {0}', errorMessage(err)), true);
  }
}

function connectEvents(): void {
  const source = new EventSource('/api/events');
  source.onopen = () => hideGlobalBanner();
  source.onerror = () => showGlobalBanner(t('Disconnected. Reconnecting…'));
  source.addEventListener('state', event => {
    try {
      applyState(JSON.parse((event as MessageEvent).data) as ProjectState);
    } catch {
      /* ignore malformed event */
    }
  });
  source.addEventListener('file-changed', event => {
    try {
      const payload = JSON.parse((event as MessageEvent).data) as {
        path: string;
        hash: string | null;
        origin: 'save' | 'external' | 'delete';
      };
      void handleFileChanged(payload);
    } catch {
      /* ignore */
    }
  });
  source.addEventListener('compile-log', event => {
    try {
      const payload = JSON.parse((event as MessageEvent).data) as { chunk: string };
      if (logOpen) {
        liveLog = (liveLog + payload.chunk).slice(-200000);
        logPanel.textContent = liveLog;
        logPanel.scrollTop = logPanel.scrollHeight;
      }
    } catch {
      /* ignore */
    }
  });
}

// ------------------------------------------------------------------ init UI

function initUI(): void {
  editor = new TexEditor(editorHost, {
    onChange: onEditorChange,
    onSave: () => void saveCurrent(true)
  });
  viewer = new PdfViewer(
    pdfContainer,
    {
      onStatus: onPdfStatus,
      onSyncToSource: (page, x, y) => void reverseSync(page, x, y)
    },
    { locale: navigator.language }
  );

  mainSelect.addEventListener('change', () => {
    const value = mainSelect.value;
    void updateConfig({ main: value === '' ? null : value });
  });
  engineSelect.addEventListener('change', () => void updateConfig({ engine: engineSelect.value }));
  modeSelect.addEventListener('change', () => {
    clearAutoSave();
    void updateConfig({ compileMode: modeSelect.value }).then(() => syncAutoSave());
  });
  trustToggle.addEventListener('change', () => {
    const trusted = trustToggle.checked;
    if (!trusted) clearAutoSave();
    void updateConfig({ trusted }).then(() => {
      syncAutoSave();
      showToast(trusted ? t('Compilation enabled for this project.') : t('Compilation disabled.'));
    });
  });
  pdfOnlyBtn.addEventListener('click', () => {
    const pdfOnly = appEl.classList.toggle('pdf-only');
    pdfOnlyBtn.classList.toggle('active', pdfOnly);
    pdfOnlyBtn.setAttribute('aria-pressed', String(pdfOnly));
    pdfOnlyBtn.textContent = pdfOnly ? t('Split view') : t('PDF only');
  });
  compileBtn.addEventListener('click', () => void doCompile());
  stopBtn.addEventListener('click', () => void stopCompile());
  configBtn.addEventListener('click', () => void openConfigDialog());

  tabFilesBtn.addEventListener('click', () => switchSideTab('files'));
  tabOutlineBtn.addEventListener('click', () => switchSideTab('outline'));
  collapseSidebarBtn.addEventListener('click', () => {
    const collapsed = sidebar.classList.toggle('collapsed');
    collapseSidebarBtn.textContent = collapsed ? '»' : '«';
  });

  saveBtn.addEventListener('click', () => void saveCurrent(true));
  forwardSyncBtn.addEventListener('click', () => void forwardSyncFromCursor());
  conflictReloadBtn.addEventListener('click', () => void conflictReload());
  conflictOverwriteBtn.addEventListener('click', () => void conflictOverwrite());
  conflictDismissBtn.addEventListener('click', () => {
    hideConflict();
  });

  diagTabBtn.addEventListener('click', () => switchBottomTab('diag'));
  logTabBtn.addEventListener('click', () => switchBottomTab('log'));
  togglePanelBtn.addEventListener('click', () => {
    const collapsed = bottomPanel.classList.toggle('collapsed');
    togglePanelBtn.textContent = collapsed ? '▸' : '▾';
  });

  zoomInBtn.addEventListener('click', () => viewer.zoomBy(1.15));
  zoomOutBtn.addEventListener('click', () => viewer.zoomBy(1 / 1.15));
  zoomFitBtn.addEventListener('click', () => viewer.zoomFit());
  zoomLabel.addEventListener('click', () => viewer.zoomActual());
  refreshPdfBtn.addEventListener('click', () => {
    if (!state?.pdf) {
      showToast(t('Compile a PDF before refreshing.'));
      return;
    }
    void viewer.reload();
  });

  initSplitter();
}

function initSplitter(): void {
  let dragging = false;
  let startX = 0;
  let startWidth = 0;
  splitter.addEventListener('pointerdown', event => {
    dragging = true;
    startX = event.clientX;
    startWidth = pdfPane.getBoundingClientRect().width;
    splitter.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing');
    event.preventDefault();
  });
  splitter.addEventListener('pointermove', event => {
    if (!dragging) return;
    const dx = startX - event.clientX;
    const maxWidth = Math.max(320, window.innerWidth * 0.74);
    const next = Math.max(280, Math.min(maxWidth, startWidth + dx));
    pdfPane.style.flex = '0 0 auto';
    pdfPane.style.width = `${next}px`;
  });
  const stop = (event: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('resizing');
    try {
      splitter.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
  };
  splitter.addEventListener('pointerup', stop);
  splitter.addEventListener('pointercancel', stop);
}

function switchSideTab(tab: 'files' | 'outline'): void {
  activeSideTab = tab;
  const showOutline = tab === 'outline';
  tabFilesBtn.classList.toggle('active', !showOutline);
  tabOutlineBtn.classList.toggle('active', showOutline);
  filesPane.classList.toggle('hidden', showOutline);
  outlinePane.classList.toggle('hidden', !showOutline);
  if (sidebar.classList.contains('collapsed')) {
    sidebar.classList.remove('collapsed');
    collapseSidebarBtn.textContent = '«';
  }
}

function switchBottomTab(tab: 'diag' | 'log'): void {
  logOpen = tab === 'log';
  diagTabBtn.classList.toggle('active', !logOpen);
  logTabBtn.classList.toggle('active', logOpen);
  diagPanel.classList.toggle('hidden', logOpen);
  logPanel.classList.toggle('hidden', !logOpen);
  if (bottomPanel.classList.contains('collapsed')) {
    bottomPanel.classList.remove('collapsed');
    togglePanelBtn.textContent = '▾';
  }
  if (logOpen) void refreshLog();
}

async function refreshLog(): Promise<void> {
  try {
    const result = await api.getLog();
    const text = result.fullLog || result.log || '';
    liveLog = text.slice(-200000);
    logPanel.textContent = liveLog;
    logPanel.scrollTop = logPanel.scrollHeight;
  } catch (err) {
    showToast(t('Could not read the log. {0}', errorMessage(err)));
  }
}

// ------------------------------------------------------------------ config

async function updateConfig(patch: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await api.updateConfig(patch);
    applyState(res.state);
    return true;
  } catch (err) {
    showToast(t('Could not save settings. {0}', errorMessage(err)));
    syncHeaderControls();
    return false;
  }
}

function syncHeaderControls(): void {
  if (!state) return;
  engineSelect.value = state.config.engine;
  modeSelect.value = state.config.compileMode;
  trustToggle.checked = state.trusted;
  const pinned = state.config.main ?? '';
  if (Array.from(mainSelect.options).some(o => o.value === pinned)) mainSelect.value = pinned;
  const modeLabel =
    state.config.compileMode === 'on-save'
      ? t('On save')
      : state.config.compileMode === 'auto'
        ? t('After a pause')
        : t('Manual');
  buildSummary.textContent = `${state.mainFile ?? t('No main document')} · ${state.config.engine} · ${modeLabel}`;
  buildSummary.title = buildSummary.textContent;
}

async function openConfigDialog(): Promise<void> {
  try {
    renderConfigDialog(await api.getConfig());
  } catch (err) {
    showToast(t('Could not load settings. {0}', errorMessage(err)));
    return;
  }
  if (typeof configDialog.showModal === 'function') configDialog.showModal();
  else configDialog.setAttribute('open', 'open');
}

function renderConfigDialog(eff: EffectiveConfig): void {
  configBody.innerHTML = '';
  const rows: Array<[string, string, string?]> = [
    [t('Project directory'), eff.projectRoot],
    [t('Allow compilation'), eff.trusted ? t('Yes') : t('No (disabled)'), eff.trusted ? 'ok-text' : 'warn-text'],
    [
      t('Main document'),
      eff.mainFile
        ? `${eff.mainFile} (${eff.mainSource === 'pinned' ? t('Pinned') : t('Automatic')})`
        : t('No main document found'),
      eff.mainFile ? '' : 'error-text'
    ],
    [t('Compiler'), eff.engine],
    [
      t('Build mode'),
      eff.compileMode === 'on-save' ? t('On save') : eff.compileMode === 'auto' ? t('After a pause') : t('Manual')
    ],
    ['latexmk', eff.latexmkPath ?? t('Not found on PATH'), eff.latexmkPath ? '' : 'error-text'],
    [t('Compiler executable'), eff.engineBinary ?? t('Not found on PATH'), eff.engineBinary ? '' : 'error-text'],
    ['synctex', eff.synctexPath ?? t('Not found on PATH'), eff.synctexPath ? '' : 'error-text'],
    ['shell escape', t('Disabled'), 'ok-text'],
    ['latexmkrc', t('Disabled'), 'ok-text'],
    ['SyncTeX', eff.synctex ? t('On') : t('Off'), 'ok-text'],
    [
      t('Output directory'),
      `${eff.buildDir} (${eff.buildDirOutsideProject ? t('Outside project') : t('Inside project')})`
    ],
    [t('State directory'), eff.stateDir],
    [t('Watch files'), eff.watched ? t('On') : t('Off')]
  ];
  const table = document.createElement('table');
  table.className = 'config-table';
  const tbody = document.createElement('tbody');
  for (const [label, value, cls] of rows) {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.textContent = label;
    const td = document.createElement('td');
    td.textContent = value;
    if (cls) td.className = cls;
    tr.append(th, td);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  configBody.appendChild(table);

  const cmdTitle = document.createElement('div');
  cmdTitle.className = 'side-title';
  cmdTitle.style.paddingLeft = '0';
  cmdTitle.textContent = t('Command run in the project directory');
  const cmd = document.createElement('code');
  cmd.className = 'config-command';
  cmd.textContent = eff.command.map(part => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ');
  configBody.append(cmdTitle, cmd);

  const note = document.createElement('div');
  note.className = 'config-note';
  note.textContent = t(
    'TeXPane disables shell escape and latexmkrc. Build output and PDF revisions stay outside the project. Only compile documents you trust.'
  );
  configBody.appendChild(note);
}

// ------------------------------------------------------------------ state application

function applyState(next: ProjectState): void {
  if (!next) return;
  const prev = state;
  state = next;
  projectNameEl.textContent = next.projectName;
  projectNameEl.title = next.projectRoot;

  // header controls
  syncHeaderControls();
  rebuildMainSelect();
  updateCompileUI();

  renderFiles();
  renderOutline();
  renderDiagnostics();
  updatePdfBadge();
  syncAutoSave();

  if (logOpen && prev?.compile.running && !next.compile.running) void refreshLog();

  if (currentFile && !next.sourceFiles.includes(currentFile)) {
    // File disappeared from project; keep banner until user acts.
    conflictDeleted = true;
    showConflict(t('This file was removed from the project.'));
  }

  if (!bootstrapped) {
    bootstrapped = true;
    const initial =
      next.mainFile ?? next.sourceFiles.find(f => f.toLowerCase().endsWith('.tex')) ?? next.sourceFiles[0] ?? null;
    if (initial) void openFile(initial);
  }

  if (requestedPdfRev !== (next.pdf?.rev ?? null)) {
    requestedPdfRev = next.pdf?.rev ?? null;
    loadedPdfRev = null;
    ++syncSeq;
    if (next.pdf) void viewer.load(`${next.pdf.url}?v=${encodeURIComponent(next.pdf.rev)}`, true);
  }
}

function rebuildMainSelect(): void {
  if (!state) return;
  const current = state;
  const options: Array<{ value: string; label: string }> = [
    { value: '', label: current.mainFile ? t('Automatic ({0})', current.mainFile) : t('Automatic') }
  ];
  for (const candidate of current.mainFiles) options.push({ value: candidate.file, label: candidate.file });
  const pinned = current.config.main;
  if (pinned && !options.some(o => o.value === pinned)) {
    options.push({ value: pinned, label: pinned });
  }
  const signature = options.map(o => `${o.value}:${o.label}`).join('|');
  if (mainSelect.dataset.signature !== signature) {
    mainSelect.innerHTML = '';
    for (const option of options) {
      const el = document.createElement('option');
      el.value = option.value;
      el.textContent = option.label;
      mainSelect.appendChild(el);
    }
    mainSelect.dataset.signature = signature;
  }
  const target = current.config.main ?? '';
  if (document.activeElement !== mainSelect) mainSelect.value = target;
}

function updateCompileUI(): void {
  if (!state) return;
  const c = state.compile;
  let label: string;
  let cls = '';
  if (!state.trusted && c.status === 'idle') {
    label = t('Disabled');
  } else {
    switch (c.status) {
      case 'queued':
        label = t('Queued');
        cls = 'running';
        break;
      case 'running':
        label = c.queued ? t('Compiling · Queued') : t('Compiling');
        cls = 'running';
        break;
      case 'success':
        label = t('Compiled');
        cls = 'success';
        break;
      case 'error':
        label = t('Compilation failed');
        cls = 'error';
        break;
      case 'stopped':
        label = t('Stopped');
        cls = 'stopped';
        break;
      default:
        label = t('Ready');
    }
  }
  statusPill.className = `status-pill${cls ? ` ${cls}` : ''}`;
  statusText.textContent = label;
  statusPill.title = c.errorSummary ?? '';
  compileBtn.disabled = c.running;
  stopBtn.disabled = !c.running;
  compileBtn.title = state.trusted
    ? t('Compile the main document')
    : t('Enable compilation for this trusted project first.');
}

function updatePdfBadge(): void {
  if (!state || !state.pdf) {
    pdfStaleBadge.classList.add('hidden');
    return;
  }
  const pdf = state.pdf;
  const otherMain = pdf.mainFile !== state.mainFile || pdf.engine !== state.config.engine;
  if (otherMain) {
    pdfStaleBadge.textContent = t('Showing {0} · {1}', pdf.mainFile, pdf.engine);
    pdfStaleBadge.title = t(
      'The preview uses {0} ({1}). Compile to apply the new settings.',
      pdf.mainFile,
      pdf.engine
    );
    pdfStaleBadge.classList.remove('hidden');
  } else if (pdf.stale) {
    pdfStaleBadge.textContent = t('Last successful PDF');
    pdfStaleBadge.title = t('The last build failed. The previous PDF and its SyncTeX data are still available.');
    pdfStaleBadge.classList.remove('hidden');
  } else {
    pdfStaleBadge.classList.add('hidden');
  }
}

// ------------------------------------------------------------------ sidebar rendering

function renderFiles(): void {
  if (!state) return;
  fileTreeEl.innerHTML = '';
  if (state.files.length === 0) {
    const note = document.createElement('div');
    note.className = 'empty-note';
    note.textContent = t('No editable LaTeX files in this project.');
    fileTreeEl.appendChild(note);
    return;
  }
  const buildNodes = (nodes: FileNode[], depth: number): DocumentFragment => {
    const frag = document.createDocumentFragment();
    for (const node of nodes) {
      if (node.type === 'dir') {
        const row = document.createElement('button');
        row.className = 'tree-row';
        row.style.paddingLeft = `${6 + depth * 12}px`;
        row.title = node.path;
        const twisty = document.createElement('span');
        twisty.className = 'twisty';
        const collapsed = collapsedDirs.has(node.path);
        twisty.textContent = collapsed ? '▸' : '▾';
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = node.name;
        row.append(twisty, name);
        const children = document.createElement('div');
        children.className = `tree-children${collapsed ? ' collapsed' : ''}`;
        children.appendChild(buildNodes(node.children ?? [], depth + 1));
        row.addEventListener('click', () => {
          if (collapsedDirs.has(node.path)) collapsedDirs.delete(node.path);
          else collapsedDirs.add(node.path);
          renderFiles();
        });
        frag.append(row, children);
      } else {
        const row = document.createElement('button');
        row.className = `tree-row${currentFile === node.path ? ' active' : ''}`;
        row.style.paddingLeft = `${8 + depth * 12 + 6}px`;
        row.title = node.path;
        const twisty = document.createElement('span');
        twisty.className = 'twisty';
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = node.name;
        row.append(twisty, name);
        if (node.path === state?.mainFile) {
          const tag = document.createElement('span');
          tag.className = 'tag main';
          tag.textContent = t('Main');
          tag.title = state?.mainSource === 'pinned' ? t('Pinned main document') : t('Detected main document');
          row.appendChild(tag);
        }
        if (node.path === currentFile && dirty) {
          const tag = document.createElement('span');
          tag.className = 'tag';
          tag.textContent = '●';
          row.appendChild(tag);
        }
        row.addEventListener('click', () => void openFile(node.path));
        frag.appendChild(row);
      }
    }
    return frag;
  };
  fileTreeEl.appendChild(buildNodes(state.files, 0));
}

function renderOutline(): void {
  if (!state) return;
  outlineListEl.innerHTML = '';
  const items = state.outline;
  outlineCountEl.textContent = items.length > 0 ? `(${items.length})` : '';
  if (items.length === 0) {
    const note = document.createElement('div');
    note.className = 'empty-note';
    note.textContent = t('No headings in the main document.');
    outlineListEl.appendChild(note);
    return;
  }
  const minLevel = Math.min(...items.map(item => item.level));
  items.forEach((item, index) => {
    const button = document.createElement('button');
    button.className = `outline-item${activeOutlineIndex === index ? ' active' : ''}`;
    button.style.paddingLeft = `${8 + Math.max(0, Math.min(5, item.level - minLevel)) * 14}px`;
    button.textContent = item.title;
    button.title = `${item.file}:${item.line}`;
    button.dataset.file = item.file;
    button.dataset.line = String(item.line);
    button.addEventListener('click', () => {
      activeOutlineIndex = index;
      renderOutline();
      void openFile(item.file, item.line);
    });
    outlineListEl.appendChild(button);
  });
}

function renderDiagnostics(): void {
  if (!state) return;
  const c = state.compile;
  const diags = c.diagnostics;
  diagCount.textContent = String(diags.length);
  diagPanel.innerHTML = '';
  if (!c.running && c.errorSummary) {
    const summary = document.createElement('div');
    summary.className = 'diag-summary';
    summary.textContent = c.errorSummary;
    diagPanel.appendChild(summary);
  }
  if (diags.length === 0) {
    const note = document.createElement('div');
    note.className = 'empty-note';
    note.textContent = c.running
      ? t('Compiling…')
      : c.status === 'success'
        ? t('No problems found.')
        : t('No diagnostics yet.');
    diagPanel.appendChild(note);
    return;
  }
  for (const diag of diags) {
    const file = diag.file && state.sourceFiles.includes(diag.file) ? diag.file : null;
    const item = document.createElement('button');
    item.className = `diag-item ${diag.severity}${file ? '' : ' nonclickable'}`;
    const icon = document.createElement('span');
    icon.className = 'diag-icon';
    icon.textContent = diag.severity === 'error' ? '✕' : '!';
    const message = document.createElement('span');
    message.className = 'diag-message';
    message.textContent = diag.message;
    const loc = document.createElement('span');
    loc.className = 'diag-loc';
    const displayFile = file ?? diag.file ?? '';
    loc.textContent = diag.line ? `${displayFile}:${diag.line}` : displayFile;
    item.append(icon, message, loc);
    item.title = file ? t('Go to the source line') : diag.message;
    if (file) {
      item.addEventListener(
        'click',
        () => void openFile(file, diag.line ?? 1, Math.max(0, (diag.column ?? 1) - 1))
      );
    }
    diagPanel.appendChild(item);
  }
}

// ------------------------------------------------------------------ editor & files

function onEditorChange(): void {
  const nowDirty = editor.getDoc() !== savedContent;
  setDirty(nowDirty);
  if (!nowDirty) {
    clearAutoSave();
    return;
  }
  if (conflictHash || conflictDeleted) return;
  if (state?.trusted && state.config.compileMode === 'auto') scheduleAutoSave();
}

function updateActiveFileUI(): void {
  currentFilePathEl.textContent = currentFile ?? t('No file open');
  currentFilePathEl.title = currentFile ?? '';
  renderFiles();
  if (activeSideTab === 'outline' || state) renderOutline();
}

async function openFile(
  path: string,
  line?: number,
  column = 0,
  stillCurrent: () => boolean = () => true
): Promise<boolean> {
  const seq = ++openSeq;
  if (currentFile === path) {
    if (line) editor.gotoLine(line, column, true);
    else editor.focus();
    return true;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    if (seq !== openSeq || !stillCurrent()) return false;
    if (currentFile && dirty) {
      if (conflictHash || conflictDeleted) {
        showToast(t('Resolve the conflict before switching files.'));
        return false;
      }
      const ok = await saveCurrent(false);
      if (seq !== openSeq || !stillCurrent()) return false;
      if (!ok) {
        showToast(t('Resolve the conflict before switching files.'));
        return false;
      }
    }
    if (seq !== openSeq || !stillCurrent()) return false;
    // User edits typed while a save was in flight leave the buffer dirty; flush once more.
    if (currentFile && editor.getDoc() !== savedContent) continue;
    const fileAtStart = currentFile;
    const generationAtStart = fileGeneration;
    let data;
    try {
      data = await api.getFile(path);
    } catch (err) {
      if (seq === openSeq && stillCurrent()) showToast(t('Could not open the file. {0}', errorMessage(err)));
      return false;
    }
    if (seq !== openSeq || !stillCurrent()) return false;
    if (currentFile !== fileAtStart || fileGeneration !== generationAtStart) return false;
    if (currentFile && (dirty || editor.getDoc() !== savedContent)) {
      // New edits landed while the target file was loading: save them and re-read instead of
      // replacing the editor under the user.
      continue;
    }
    const typedWhileInitialLoad = currentFile === null && editor.getDoc() !== savedContent;
    fileGeneration++;
    currentFile = data.path;
    currentHash = data.hash;
    savedContent = normalizeContent(data.content);
    activeOutlineIndex = null;
    conflictHash = null;
    conflictDeleted = false;
    hideConflict();
    clearAutoSave();
    if (typedWhileInitialLoad) {
      // Keep text typed into the initially empty editor as unsaved edits for this file, but
      // reset history so Undo can never restore the empty pre-load buffer.
      editor.setDoc(editor.getDoc(), false, true);
      setDirty(editor.getDoc() !== savedContent);
    } else {
      editor.setDoc(savedContent, false, true);
      setDirty(false);
      setSaveState('');
    }
    updateActiveFileUI();
    if (line) editor.gotoLine(line, column, true);
    else editor.focus();
    return true;
  }
  if (seq === openSeq && stillCurrent())
    showToast(t('The file is still changing. Your edits are preserved in this tab.'));
  return false;
}

async function saveCurrent(manual: boolean): Promise<boolean> {
  if (!currentFile) return false;
  if (activeSave) {
    const ok = await activeSave;
    if (!ok) return false;
    if (manual && currentFile && dirty && editor.getDoc() !== savedContent && !conflictHash && !conflictDeleted) {
      return saveCurrent(true);
    }
    return ok;
  }
  const fileAtStart = currentFile;
  const generationAtStart = fileGeneration;
  const content = editor.getDoc();
  if (!dirty && !manual) return true;
  if (conflictDeleted) {
    showToast(t('This file was deleted and cannot be saved.'));
    return false;
  }
  clearAutoSave();
  setSaveState(t('Saving…'));
  const hashAtStart = currentHash;
  const task = (async (): Promise<boolean> => {
    try {
      const res = await api.saveFile(fileAtStart, content, hashAtStart);
      if (currentFile !== fileAtStart || fileGeneration !== generationAtStart) {
        // The old file was saved on disk; keep the newly opened file's state untouched.
        return true;
      }
      currentHash = res.file.hash;
      savedContent = normalizeContent(res.file.content);
      conflictHash = null;
      conflictDeleted = false;
      hideConflict();
      const stillDirty = editor.getDoc() !== savedContent;
      setDirty(stillDirty);
      setSaveState(stillDirty ? t('Unsaved') : t('Saved'), stillDirty ? '' : 'ok');
      if (stillDirty) syncAutoSave();
      return true;
    } catch (err) {
      if (currentFile !== fileAtStart || fileGeneration !== generationAtStart) {
        return false;
      }
      if (err instanceof ApiError && err.status === 409 && err.code === 'conflict') {
        const payload = err.payload as SyncConflictPayload | null;
        if (payload && typeof payload.currentHash === 'string') {
          conflictHash = payload.currentHash;
        }
        setSaveState(t('Save conflict'), 'error');
        showConflict(t('This file changed on disk. Reload it or overwrite the disk copy with your edits.'));
        return false;
      }
      setSaveState(t('Save failed'), 'error');
      showToast(t('Could not save. {0}', errorMessage(err)));
      return false;
    }
  })();
  activeSave = task;
  try {
    return await task;
  } finally {
    if (activeSave === task) activeSave = null;
  }
}

function showConflict(message: string): void {
  clearAutoSave();
  conflictText.textContent = message;
  conflictOverwriteBtn.classList.toggle('hidden', conflictDeleted);
  conflictBanner.classList.remove('hidden');
}

function hideConflict(): void {
  conflictBanner.classList.add('hidden');
  conflictHash = null;
  conflictDeleted = false;
}

async function conflictReload(): Promise<void> {
  const fileAtStart = currentFile;
  if (!fileAtStart) return;
  const generationAtStart = fileGeneration;
  const docAtStart = editor.getDoc();
  try {
    // A second external edit may have superseded the original conflict.
    const { content, hash } = await api.getFile(fileAtStart);
    if (currentFile !== fileAtStart || fileGeneration !== generationAtStart) return;
    if (editor.getDoc() !== docAtStart || activeSave) {
      showToast(t('The document changed during reload. Your edits are preserved.'));
      return;
    }
    savedContent = normalizeContent(content);
    currentHash = hash;
    editor.setDoc(savedContent, false, true);
    setDirty(false);
    hideConflict();
    clearAutoSave();
    setSaveState(t('Reloaded'), 'ok');
  } catch (err) {
    showToast(t('Could not reload from disk. {0}', errorMessage(err)));
  }
}

async function conflictOverwrite(): Promise<void> {
  const fileAtStart = currentFile;
  if (!fileAtStart) return;
  if (activeSave) {
    const ok = await activeSave;
    if (!ok) return;
  }
  if (
    currentFile !== fileAtStart ||
    conflictBanner.classList.contains('hidden') ||
    conflictDeleted ||
    !conflictHash
  )
    return;
  const expectedHash = conflictHash;
  const generationAtStart = fileGeneration;
  const content = editor.getDoc();
  clearAutoSave();
  setSaveState(t('Saving…'));
  const task = (async (): Promise<boolean> => {
    try {
      const res = await api.saveFile(fileAtStart, content, expectedHash);
      if (currentFile !== fileAtStart || fileGeneration !== generationAtStart) return true;
      currentHash = res.file.hash;
      savedContent = normalizeContent(res.file.content);
      conflictHash = null;
      conflictDeleted = false;
      hideConflict();
      const stillDirty = editor.getDoc() !== savedContent;
      setDirty(stillDirty);
      setSaveState(stillDirty ? t('Unsaved') : t('Saved'), stillDirty ? '' : 'ok');
      if (stillDirty) syncAutoSave();
      return true;
    } catch (err) {
      if (currentFile === fileAtStart && fileGeneration === generationAtStart) {
        if (err instanceof ApiError && err.code === 'conflict') {
          const payload = err.payload as SyncConflictPayload | null;
          if (payload?.currentHash) conflictHash = payload.currentHash;
          setSaveState(t('Save conflict'), 'error');
          showConflict(t('This file changed on disk. Reload it or overwrite the disk copy with your edits.'));
          return false;
        }
        setSaveState(t('Save failed'), 'error');
        showToast(t('Could not overwrite the file. {0}', errorMessage(err)));
      }
      return false;
    }
  })();
  activeSave = task;
  try {
    await task;
  } finally {
    if (activeSave === task) activeSave = null;
  }
}

async function handleFileChanged(payload: {
  path: string;
  hash: string | null;
  origin: 'save' | 'external' | 'delete';
}): Promise<void> {
  const fileAtStart = currentFile;
  if (!fileAtStart || payload.path !== fileAtStart) return;
  const generationAtStart = fileGeneration;
  if (payload.origin === 'delete') {
    if (!conflictDeleted) {
      conflictDeleted = true;
      showConflict(t('This file was deleted on disk.'));
    }
    return;
  }
  if (payload.origin === 'save' && activeSave) {
    // Our own save response carries the authoritative hash; avoid treating its SSE echo as
    // an external conflict while the response is still in flight.
    return;
  }
  if (payload.origin === 'save' && payload.hash === currentHash) return;
  if (payload.hash === currentHash) return;
  if (dirty || activeSave || editor.getDoc() !== savedContent) {
    conflictDeleted = false;
    conflictHash = payload.hash;
    showConflict(t('The file changed on disk while you were editing. Reload it or overwrite the disk copy.'));
    return;
  }
  try {
    const data = await api.getFile(fileAtStart);
    if (currentFile !== fileAtStart || fileGeneration !== generationAtStart) return;
    if (data.path !== fileAtStart) return;
    if (data.hash === currentHash) return;
    if (dirty || activeSave || editor.getDoc() !== savedContent) {
      conflictDeleted = false;
      conflictHash = data.hash;
      showConflict(t('The file changed on disk while you were editing. Reload it or overwrite the disk copy.'));
      return;
    }
    savedContent = normalizeContent(data.content);
    currentHash = data.hash;
    editor.setDoc(savedContent, true);
    setDirty(false);
    setSaveState(t('Synced from disk'), 'ok');
  } catch {
    /* file may be gone; delete event will follow */
  }
}

// ------------------------------------------------------------------ compile & sync

async function doCompile(): Promise<void> {
  if (!state) return;
  if (!state.trusted) {
    showToast(t('Only enable compilation if you trust this project.'));
    return;
  }
  if (currentFile && (dirty || editor.getDoc() !== savedContent)) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const ok = await saveCurrent(false);
      if (!ok) return;
      if (!currentFile || !dirty || editor.getDoc() === savedContent) break;
    }
    if (state.config.compileMode !== 'manual') return; // save already triggered a compile
    if (dirty && currentFile) {
      showToast(t('The document changed while saving. Try compiling again.'));
      return;
    }
  }
  try {
    const res = await api.compile();
    applyState(res.state);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'untrusted') {
      showToast(t('Enable compilation for this project first.'));
    } else if (err instanceof ApiError && err.code === 'no_main') {
      showToast(t('Choose a main document in Build settings.'));
    } else {
      showToast(t('Could not start compilation. {0}', errorMessage(err)));
    }
  }
}

async function stopCompile(): Promise<void> {
  try {
    const res = await api.stopCompile();
    applyState(res.state);
  } catch (err) {
    showToast(t('Could not stop compilation. {0}', errorMessage(err)));
  }
}

function beginSync(): { rev: string; current: () => boolean } | null {
  const rev = loadedPdfRev;
  if (!rev || rev !== state?.pdf?.rev) {
    showToast(
      state?.pdf ? t('Wait for the PDF to load or refresh the preview.') : t('Compile a PDF before navigating.')
    );
    return null;
  }
  const seq = ++syncSeq;
  return { rev, current: () => seq === syncSeq && rev === loadedPdfRev && rev === state?.pdf?.rev };
}

async function forwardSyncFromCursor(): Promise<void> {
  if (!state || !currentFile) return;
  const generation = fileGeneration;
  const opening = openSeq;
  if (dirty) {
    const ok = await saveCurrent(false);
    if (generation !== fileGeneration || opening !== openSeq) return;
    if (!ok || dirty) {
      showToast(t('Save the file or resolve the conflict before navigating to the PDF.'));
      return;
    }
  }
  const sync = beginSync();
  if (!sync) return;
  const cursor = editor.getCursor();
  const current = () => sync.current() && generation === fileGeneration && opening === openSeq;
  try {
    const { result } = await api.forwardSync(currentFile, cursor.line, cursor.column + 1, sync.rev);
    if (!current()) return;
    if (!result) {
      showToast(t('SyncTeX found no match. Try compiling again.'));
      return;
    }
    viewer.scrollToLocation(result.page, result.x, result.y, result.width, result.height);
    showToast(t('Found on PDF page {0}', result.page));
  } catch (err) {
    if (current()) showToast(t('Could not locate the PDF position. {0}', errorMessage(err)));
  }
}

async function reverseSync(page: number, x: number, y: number): Promise<void> {
  const sync = beginSync();
  if (!sync) return;
  const opening = openSeq;
  try {
    const { result } = await api.reverseSync(page, x, y, sync.rev);
    if (!sync.current() || opening !== openSeq) return;
    if (!result) {
      showToast(t('No source line matches this location.'));
      return;
    }
    const opened = await openFile(result.file, result.line, result.column ?? 0, sync.current);
    if (opened && sync.current()) showToast(t('Opened {0} at line {1}', result.file, result.line));
  } catch (err) {
    if (sync.current()) showToast(t('Could not locate the source. {0}', errorMessage(err)));
  }
}

function onPdfStatus(status: PdfStatus): void {
  // The viewer suppresses status callbacks from superseded loads. A failed or
  // refreshing PDF has no usable SyncTeX coordinates.
  if (loadedPdfRev && status.loading) ++syncSeq;
  loadedPdfRev = status.loaded && !status.loading && !status.error ? requestedPdfRev : null;
  zoomLabel.textContent = `${Math.round(status.zoom * 100)}%`;
  pageIndicator.textContent = status.loaded ? `${status.page} / ${status.pageCount}` : '- / -';
}

window.addEventListener('beforeunload', event => {
  if (dirty) {
    event.preventDefault();
    event.returnValue = '';
  }
});

void bootstrap();

// Keep outline type import referenced for tooling clarity.
export type { OutlineItem };
