import {
  atom,
  Box,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  env,
  Heading,
  host,
  IconButton,
  List,
  ListItem,
  on,
  plugin,
  read,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Switch,
  Text,
  Tree,
  type OrcaNode,
  type PanelContext
} from 'orca';
import type { CompileMode, Engine, ProjectConfigPatch } from '@texpane/core';
import { panelMessages, type NodeHelp, type PanelMessages } from './panel-messages.js';
import {
  MANAGED_CONNECT_TIMEOUT_MS,
  MANAGED_DISCOVER_TIMEOUT_MS,
  managedCodeFromRequestError,
  parseManagedDiscoveryResult,
  type ManagedBusy,
  type ManagedCandidate
} from './panel-managed.js';
import type {
  EditorLocation,
  EditorLocationEvent,
  PanelStatus,
  ListMainFilesResult,
  ManagedChoice,
  PluginState,
  RemoteChangedEvent,
  RemoteConnectionStatus,
  StateWithEditorLocation
} from './protocol.js';
import {
  acceptsEditorLocation,
  BROWSE_MAIN,
  currentSection,
  isSelectionChangeError,
  mainFileTree,
  mainMenu,
  outlineTree,
  projectView,
  RESTORE_MAIN
} from './sidebar-model.js';
import {
  WordCountSection,
  notifyWordCountVisible,
  resetWordCount,
  setWordScope,
  setupWordCount,
  wordOpenAtom
} from './word-panel.js';

declare const TEXPANE_TRACE_FOCUS: boolean;
let cursorLocation: EditorLocation | null = null;
const selectedSectionAtom = atom('');
let cachedOutline: ReturnType<typeof buildOutline> | null = null;
const outlineOpenAtom = atom('texpane.outline.open', true, { persist: 'workspace', version: 1 });
const slowLoadAtom = atom(false);
let progressTimer: ReturnType<typeof setTimeout> | undefined;
/** Safe workspace UI preference: which outline items are expanded. No paths or project data. */
const outlineExpandedAtom = atom<string[] | null>('texpane.outline.expanded', null, {
  persist: 'workspace',
  version: 1
});
const diagnosticsAtom = atom<{ run: number; open: boolean } | null>('texpane.diagnostics.open', null, {
  persist: 'workspace',
  version: 1
});
// Only the form shape is needed before the worker verifies focus. Never persist project
// names, contents, connection details, trust or executable controls in the initial view.
type Layout = 'single' | 'picker' | 'choose' | 'empty' | null;
const layoutAtom = atom<Layout>('texpane.panel.layout', null, { persist: 'workspace', version: 1 });

function viewPreferences() {
  return {
    layout: read(layoutAtom),
    outline: read(outlineOpenAtom),
    expanded: read(outlineExpandedAtom),
    diagnostics: read(diagnosticsAtom),
    words: read(wordOpenAtom)
  };
}

// Orca restores workspace atoms on mount. A still-mounted panel can also follow several
// workspace changes during one run. Keep only bounded disclosure preferences between them.
const views = new Map<string, ReturnType<typeof viewPreferences>>();
function switchView(previous: string | null, next: string | null): void {
  if (previous) {
    views.delete(previous);
    views.set(previous, viewPreferences());
    if (views.size > 16) views.delete(views.keys().next().value!);
  }
  const view = next ? views.get(next) : undefined;
  set(layoutAtom, view?.layout ?? null);
  set(outlineOpenAtom, view?.outline ?? true);
  set(outlineExpandedAtom, view?.expanded ?? null);
  set(diagnosticsAtom, view?.diagnostics ?? null);
  set(wordOpenAtom, view?.words ?? false);
}
const stateAtom = atom<PluginState | null>(null);
const errorAtom = atom<string | null>(null);
const busyAtom = atom<string | null>(null);
const remoteStatusAtom = atom<RemoteConnectionStatus | null>(null);
const remoteTargetTokenAtom = atom<string | null>(null);
const remoteErrorAtom = atom<string | null>(null);
const nodeHelpAtom = atom<string | null>(null);
const remoteBusyAtom = atom(false);
const managedBusyAtom = atom<ManagedBusy | null>(null);
const managedChoicesAtom = atom<ManagedChoice[] | null>(null);
const managedChoiceAtom = atom('');
const managedCandidateAtom = atom<ManagedCandidate | null>(null);
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let focusTimer: ReturnType<typeof setTimeout> | null = null;
let focusCheck = 0;
const READ_BACKOFF_MS = [250, 750];

const CONNECTION_ERROR_CODES = new Set([
  'remote_not_connected',
  'target_changed',
  'cancelled',
  'workspace_unlisted',
  'workspace_unavailable',
  'unauthorized',
  'forbidden',
  'bad_token',
  'project_mismatch',
  'version_mismatch',
  'protocol_unsupported',
  'not_texpane',
  'unreachable',
  'timeout',
  'invalid_response',
  'response_too_large',
  'unexpected_redirect',
  'too_many_connections',
  'managed_unavailable',
  'managed_no_match',
  'managed_target_changed',
  'managed_invalid_alias',
  'managed_node_required',
  'managed_node_incompatible',
  'managed_node_runtime_invalid',
  'managed_start_failed',
  'managed_tunnel_failed',
  'managed_timeout'
]);

function describeError(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { message?: string; code?: string };
    if (e.message) return e.message;
    if (e.code) return e.code;
  }
  return String(err);
}

function remoteErrorCode(err: unknown): string | null {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return null;
}

function isConnectionError(err: unknown): boolean {
  const code = remoteErrorCode(err);
  return code !== null && CONNECTION_ERROR_CODES.has(code);
}

/** A transient host/workspace lookup failure that should not erase last good panel state. */
function isBriefUnavailable(err: unknown): boolean {
  return BRIEF_UNAVAILABLE_CODES.has(remoteErrorCode(err) ?? '');
}

const BRIEF_UNAVAILABLE_CODES = new Set([
  'unavailable',
  'workspace_unavailable',
  'workspace_unlisted',
  'timeout',
  'busy'
]);

/** A status that reports only a transient workspace lookup failure, not a real target change. */
function isBriefUnavailableStatus(status: RemoteConnectionStatus): boolean {
  return status.target === 'none' && typeof status.code === 'string' && BRIEF_UNAVAILABLE_CODES.has(status.code);
}

// Render and act on the same workspace even if focus changes during a request.
let workspaceId: string | null = null;
/** Focused workspace identity from workspace.changed / readContext / state. */
let contextWorkspaceId: string | null = null;
let generation = 0;
/** Changes whenever the selected project (directory or selection generation) changes. */
let scopeEpoch = 0;
let scopeKey: string | null = null;
let actionId = 0;
let refreshId = 0;
let remoteGeneration = 0;
let remoteRequestId = 0;
let managedRequestId = 0;
let managedAbort: AbortController | null = null;
let managedToken: string | null = null;
let autoDiscoverToken: string | null = null;
let setupRequestsDone = false;
let setupEpoch = 0;
/** The adopted context id already rechecked once after the first requests saw no workspace. */
let recheckedContextId: string | null = null;
let panelStale = false;
let visibleAtom: PanelContext['visible'] | null = null;
let observedVisible = true;
let visibilityCheckQueued = false;

/** Drops everything that belongs to the previous project: cursor, counts, errors, outline and pending work. */
function resetProjectScope(): void {
  ++scopeEpoch;
  closeMainPicker();
  cachedOutline = null;
  setCursorLocation(null);
  set(diagnosticsAtom, null);
  set(outlineOpenAtom, true);
  set(outlineExpandedAtom, null);
  set(errorAtom, null);
  set(busyAtom, null);
}

/** Stores a state for the exact workspace; returns true when it belongs to a different project than before. */
function applyState(next: PluginState, id: string): boolean {
  const key = `${id}\u0000${next.selection.directory ?? ''}\u0000${next.selection.generation}`;
  const changed = scopeKey !== null && scopeKey !== key;
  if (changed) resetProjectScope();
  // Replayed watcher events and repeated reads should not rebuild the native tree.
  const previous = read(stateAtom);
  if (!changed && previous && JSON.stringify(previous) === JSON.stringify(next)) return false;
  const view = projectView(next.selection, panelMessages(env.locale));
  const layout: Layout =
    view.kind === 'empty'
      ? 'empty'
      : next.selection.directory === null
        ? 'choose'
        : view.kind === 'select'
          ? 'picker'
          : 'single';
  if (layout !== read(layoutAtom)) set(layoutAtom, layout);
  scopeKey = key;
  if (!cachedOutline || !sameOutline(cachedOutline.items, next.outline)) {
    cachedOutline = buildOutline(next.outline);
    setCursorLocation(cursorLocation);
  }
  clearTimeout(progressTimer);
  set(stateAtom, next);
  setWordScope(id, next);
  return changed;
}

function clearPanelState(): void {
  cancelReadRetry();
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  closeMainPicker();
  ++refreshId;
  workspaceId = null;
  scopeKey = null;
  ++scopeEpoch;
  cachedOutline = null;
  setCursorLocation(null);
  set(stateAtom, null);
  set(busyAtom, null);
  set(errorAtom, null);
  resetWordCount();
}

function invalidatePanelForConnectionChange(): void {
  ++generation;
  clearPanelState();
}

function cancelReadRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

/** Retry only reads, scoped to the current panel, project and request. Never replay an action or SSH launch. */
function retryRead(attempt: number, staleFocus = false): boolean {
  // A reply for the previous focus is already obsolete. Retry it once on the
  // next turn, while retaining the normal backoff for actual host failures.
  const delay = staleFocus && attempt === 0 ? 0 : READ_BACKOFF_MS[attempt];
  if (delay === undefined) return false;
  cancelReadRetry();
  const id = refreshId;
  const epoch = scopeEpoch;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (id !== refreshId || epoch !== scopeEpoch) return;
    if (!isPanelVisible()) {
      panelStale = true;
      return;
    }
    void refreshPanel(attempt + 1);
  }, delay);
  return true;
}

/** Resolve the focused target first. A disconnected paired project has no state to read. */
async function refreshPanel(attempt = 0): Promise<void> {
  cancelReadRetry();
  const start = TEXPANE_TRACE_FOCUS ? Date.now() : 0;
  const scope = scopeEpoch;
  const version = remoteGeneration;
  const pending = refreshRemoteStatus(true);
  const request = remoteRequestId;
  const status = await pending;
  if (TEXPANE_TRACE_FOCUS)
    console.log(`[texpane.focus] panel start=${start} attempt=${attempt} reply=${Date.now() - start}ms`);
  if (version !== remoteGeneration || scope !== scopeEpoch || request !== remoteRequestId) return;
  if (status?.target === 'remote' && status.phase !== 'connected') {
    if (workspaceId) invalidatePanelForConnectionChange();
    return;
  }
  if (status && isBriefUnavailableStatus(status)) {
    const stale = !!status.focusedWorkspaceId && status.focusedWorkspaceId !== contextWorkspaceId;
    if (retryRead(attempt, stale)) return;
  }
  if (status && (status.localState || status.remoteState)) {
    // Apply the connection and the matching project within one native render batch.
    // No project data or focus identifier belongs in the connection atom.
    const { localState, remoteState, focusedWorkspaceId: _focus, ...connection } = status;
    applyRemoteStatus(connection);
    await refreshState(attempt, connection.target === 'local' ? localState : remoteState);
  } else {
    await refreshState(attempt);
  }
  if (TEXPANE_TRACE_FOCUS && scope === scopeEpoch && read(stateAtom)) {
    console.log(`[texpane.focus] panel start=${start} ready=${Date.now() - start}ms`);
  }
}

async function refreshState(attempt = 0, snapshot?: StateWithEditorLocation): Promise<void> {
  cancelReadRetry();
  const id = ++refreshId;
  const epoch = scopeEpoch;
  try {
    const pinned = workspaceId ?? contextWorkspaceId;
    const next: StateWithEditorLocation =
      snapshot ?? (await plugin.request('texpane.getState', pinned ? { workspaceId: pinned } : {}));
    // A project change applied while this read was in flight makes the answer a stale snapshot.
    if (id !== refreshId || epoch !== scopeEpoch) return;
    // A newer workspace.changed event adopted a different target while this response was in flight.
    if (contextWorkspaceId !== null && next.workspaceId !== contextWorkspaceId) {
      if (!retryRead(attempt, true)) set(errorAtom, panelMessages(env.locale).workspaceUnavailable);
      return;
    }
    const switched = workspaceId !== next.workspaceId;
    workspaceId = next.workspaceId;
    contextWorkspaceId = next.workspaceId;
    const { workspaceId: resolvedId, editorLocation, ...state } = next;
    const changed = applyState(state, resolvedId);
    if (switched || changed) setCursorLocation(editorLocation ?? null);
    set(errorAtom, null);
  } catch (err) {
    if (id !== refreshId || epoch !== scopeEpoch) return;
    const status = read(remoteStatusAtom);
    const code = remoteErrorCode(err);
    // Desktop can turn the worker's workspace_unlisted error into action_failed.
    const retryable =
      isBriefUnavailable(err) ||
      (status?.phase === 'connected' &&
        (code === 'action_failed' || code === 'no_workspace' || code === 'remote_not_connected'));
    if (retryable && retryRead(attempt)) return;
    invalidatePanelForConnectionChange();
    const m = panelMessages(env.locale);
    set(
      errorAtom,
      code === 'no_workspace'
        ? m.openWorkspaceFirst
        : isBriefUnavailable(err) || status?.target === 'remote'
          ? m.workspaceUnavailable
          : describeError(err)
    );
    if (status?.target === 'remote' && !retryable) void refreshRemoteStatus();
  }
}

function scheduleRefresh(): void {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (isPanelVisible()) void refreshState();
    else panelStale = true;
  }, 140);
}

/**
 * Orca Desktop normalizes a worker's thrown stale-selection code to a generic `action_failed`.
 * Re-read state once to learn whether the selected project really changed; only a changed
 * selection suppresses the failure, otherwise the original action error stays visible.
 */
async function recoverStaleAction(err: unknown, version: number): Promise<boolean> {
  if (remoteErrorCode(err) !== 'action_failed') return false;
  const beforeWorkspace = workspaceId;
  const selection = read(stateAtom)?.selection;
  if (!beforeWorkspace || !selection || selection.directory === null) return false;
  const before = `${beforeWorkspace}\u0000${selection.directory}\u0000${selection.generation}`;
  await refreshState();
  // A refresh that failed or advanced the panel generation now owns the error state.
  if (version !== generation) return true;
  const next = read(stateAtom)?.selection;
  const after =
    next && workspaceId !== null ? `${workspaceId}\u0000${next.directory ?? ''}\u0000${next.generation}` : '';
  return workspaceId !== beforeWorkspace || after !== before;
}

async function handleActionFailure(err: unknown, version: number): Promise<void> {
  if (version !== generation) return;
  // The project changed under the request: reload it instead of reporting a failure.
  if (isSelectionChangeError(err)) {
    await refreshState();
    return;
  }
  const connection = isConnectionError(err);
  const remoteBefore = read(remoteStatusAtom);
  if (!connection && remoteBefore?.target !== 'remote') {
    if (await recoverStaleAction(err, version)) return;
    set(errorAtom, describeError(err));
    return;
  }
  const status = await refreshRemoteStatus();
  if (version !== generation) return;
  if (connection || !status || status.target !== 'remote' || status.phase !== 'connected') {
    ++generation;
    clearPanelState();
    set(errorAtom, describeError(err));
    return;
  }
  set(errorAtom, describeError(err));
}

/**
 * Runs one workspace-scoped request. Its result is applied only while the panel, the exact workspace
 * and the selected project are still the ones it started from and no newer action began.
 */
async function perform(label: string, request: (id: string) => Promise<PluginState>): Promise<void> {
  const id = workspaceId;
  if (!id) return;
  const action = ++actionId;
  const version = generation;
  const epoch = scopeEpoch;
  const current = () =>
    action === actionId && version === generation && epoch === scopeEpoch && workspaceId === id;
  ++refreshId;
  set(busyAtom, label);
  set(errorAtom, null);
  try {
    const next = await request(id);
    if (current()) applyState(next, id);
  } catch (err) {
    if (current()) await handleActionFailure(err, version);
  } finally {
    if (action === actionId && version === generation) set(busyAtom, null);
  }
}

/** Selection generation of the selected project, or null while no project is selected. */
function selectedGeneration(): number | null {
  const selection = read(stateAtom)?.selection;
  return selection && selection.directory !== null ? selection.generation : null;
}

function projectAction(label: string, name: string, input: object = {}): Promise<void> {
  const expected = selectedGeneration();
  if (expected === null) return Promise.resolve();
  return perform(label, id => plugin.request(name, { ...input, workspaceId: id, generation: expected }));
}

function updateConfig(patch: ProjectConfigPatch): Promise<void> {
  return projectAction('config', 'texpane.updateConfig', patch);
}

function compile(): Promise<void> {
  return projectAction('compile', 'texpane.compile');
}

function stop(): Promise<void> {
  return projectAction('stop', 'texpane.stop');
}

function chooseProject(directory: string, main?: string): Promise<void> {
  const selection = read(stateAtom)?.selection;
  if (!selection) return Promise.resolve();
  if (selection.directory === directory) return main ? updateConfig({ main }) : Promise.resolve();
  const expected = selection.generation;
  return perform('project', id =>
    plugin.request('texpane.selectProject', {
      workspaceId: id,
      directory,
      generation: expected,
      ...(main ? { main } : {})
    })
  );
}

function rescanProjects(): Promise<void> {
  return perform('scan', id => plugin.request('texpane.refresh', { workspaceId: id }));
}

function clearManagedInputs(): void {
  set(managedChoicesAtom, null);
  set(managedChoiceAtom, '');
  set(managedCandidateAtom, null);
}

function resetManagedFlow(): void {
  set(nodeHelpAtom, null);
  ++managedRequestId;
  managedAbort?.abort();
  managedAbort = null;
  managedToken = null;
  set(managedBusyAtom, null);
  clearManagedInputs();
}

function resetRemoteConnection(): void {
  ++remoteGeneration;
  ++remoteRequestId;
  resetManagedFlow();
  autoDiscoverToken = null;
  set(remoteErrorAtom, null);
  set(remoteBusyAtom, false);
  set(remoteStatusAtom, null);
  set(remoteTargetTokenAtom, null);
}

function maybeAutoDiscover(status: RemoteConnectionStatus): void {
  if (status.target !== 'remote') return;
  const token = status.targetToken;
  if (!token) return;
  if (!status.canConnect || (status.phase !== 'idle' && status.phase !== 'disconnected')) return;
  if (status.code) return;
  if (autoDiscoverToken === token) return;
  if (read(managedBusyAtom) || read(remoteBusyAtom)) return;
  if (read(managedCandidateAtom) || read(managedChoicesAtom)) return;
  if (read(remoteErrorAtom) !== null) return;
  autoDiscoverToken = token;
  void discoverManaged();
}

function applyRemoteStatus(next: RemoteConnectionStatus): void {
  const previousToken = read(remoteTargetTokenAtom);
  const nextToken = next.target === 'remote' ? (next.targetToken ?? null) : null;
  const code = typeof next.code === 'string' ? next.code : undefined;
  const lostCode = code === 'target_changed' || code === 'managed_target_changed';
  const targetLost = next.target !== 'remote' || lostCode;
  const tokenChanged = next.target === 'remote' && previousToken !== null && nextToken !== previousToken;
  const connected = next.target === 'remote' && next.phase === 'connected';
  if (targetLost || tokenChanged || connected) {
    resetManagedFlow();
    autoDiscoverToken = null;
    set(remoteErrorAtom, null);
  }
  if (JSON.stringify(read(remoteStatusAtom)) !== JSON.stringify(next)) set(remoteStatusAtom, next);
  set(remoteTargetTokenAtom, nextToken);
  maybeAutoDiscover(next);
}

async function refreshRemoteStatus(includeLocalState = false): Promise<PanelStatus | null> {
  const id = ++remoteRequestId;
  const version = remoteGeneration;
  try {
    // Focus-scoped so the exact focused target (including unlisted paired workspaces) keeps one
    // stable target token across consecutive status calls.
    const response: PanelStatus = await plugin.request(
      'texpane.remoteStatus',
      includeLocalState ? { includeLocalState: true } : {}
    );
    const { localState, remoteState, focusedWorkspaceId, ...next } = response;
    if (id !== remoteRequestId || version !== remoteGeneration) return null;
    // A status can arrive after workspace.changed but still describe the old
    // focus. Never render it or begin discovery using its target token.
    const resolved = focusedWorkspaceId ?? localState?.workspaceId ?? remoteState?.workspaceId;
    if (resolved && contextWorkspaceId && resolved !== contextWorkspaceId) {
      return {
        focusedWorkspaceId: resolved,
        target: 'none',
        phase: 'idle',
        code: 'workspace_unavailable',
        canConnect: false,
        canDisconnect: false
      };
    }
    if (resolved) contextWorkspaceId = resolved;
    // A returned (not thrown) brief lookup failure on the same target keeps the last good status.
    const existing = read(remoteStatusAtom);
    if (existing !== null && existing.target !== 'none' && isBriefUnavailableStatus(next)) return next;
    if (includeLocalState && (next.target === 'local' ? localState : next.phase === 'connected' && remoteState)) {
      return response;
    }
    applyRemoteStatus(next);
    return next;
  } catch (err) {
    if (id !== remoteRequestId || version !== remoteGeneration) return null;
    const existing = read(remoteStatusAtom);
    if (isBriefUnavailable(err) && existing !== null) return existing;
    resetManagedFlow();
    autoDiscoverToken = null;
    set(remoteStatusAtom, null);
    set(remoteTargetTokenAtom, null);
    return null;
  }
}

function clearStaleRemoteError(): void {
  set(nodeHelpAtom, null);
  set(remoteErrorAtom, null);
  const current = read(remoteStatusAtom);
  if (!current || current.target !== 'remote' || !current.code) return;
  const { code: _code, ...rest } = current;
  set(remoteStatusAtom, {
    ...rest,
    phase: rest.phase === 'retry' ? 'idle' : rest.phase
  });
}

function retryManaged(): void {
  if (read(managedBusyAtom) || read(remoteBusyAtom)) return;
  set(remoteErrorAtom, null);
  clearStaleRemoteError();
  autoDiscoverToken = null;
  const current = read(remoteStatusAtom);
  const token = read(remoteTargetTokenAtom);
  if (current && current.target === 'remote' && current.canConnect && token) {
    autoDiscoverToken = token;
    void discoverManaged();
  } else {
    void refreshRemoteStatus();
  }
}

function selectManagedChoice(value: string): void {
  if (read(remoteBusyAtom) || read(managedBusyAtom) === 'connect') return;
  const choices = read(managedChoicesAtom);
  const index = Number(value);
  if (!choices || value === '' || !Number.isInteger(index) || index < 0 || index >= choices.length) return;
  const choice = choices[index];
  if (!choice) return;
  set(managedChoiceAtom, value);
  set(remoteErrorAtom, null);
  clearStaleRemoteError();
  // Selecting an environment immediately inspects it; the Select stays in place to switch again.
  void discoverManaged(choice.choiceToken);
}

function cancelManaged(): void {
  const busy = read(managedBusyAtom);
  if (!busy) return;
  ++managedRequestId;
  managedAbort?.abort();
  managedAbort = null;
  set(managedBusyAtom, null);
  // A cancelled connection consumes the candidate. An interrupted inspection
  // still has a valid environment picker and can inspect another choice.
  if (busy !== 'inspect') {
    managedToken = null;
    clearManagedInputs();
    const token = read(remoteTargetTokenAtom);
    if (token) autoDiscoverToken = token;
  }
  set(remoteErrorAtom, 'cancelled');
}

/**
 * Finds the managed environment for the verified target. With a choiceToken it inspects that one
 * choice; `silent` marks the automatic re-inspection of a choice the worker restored after a
 * remount, whose failure quietly falls back to the unselected picker instead of showing an error.
 */
async function discoverManaged(choiceToken?: string, silent = false): Promise<void> {
  const current = read(remoteStatusAtom);
  const targetToken = read(remoteTargetTokenAtom);
  if (!current || current.target !== 'remote' || !current.canConnect || !targetToken) {
    set(remoteErrorAtom, 'managed_target_changed');
    void refreshRemoteStatus();
    return;
  }
  if (choiceToken === undefined) {
    managedToken = targetToken;
    autoDiscoverToken = targetToken;
  } else if (managedToken !== targetToken) {
    set(remoteErrorAtom, 'managed_target_changed');
    void refreshRemoteStatus();
    return;
  }
  if (managedAbort) managedAbort.abort();
  const controller = new AbortController();
  managedAbort = controller;
  const id = ++managedRequestId;
  const version = remoteGeneration;
  set(managedBusyAtom, choiceToken === undefined ? 'discover' : 'inspect');
  clearStaleRemoteError();
  if (choiceToken === undefined) {
    clearManagedInputs();
  } else {
    // Switching environments drops the previous confirmation.
    set(managedCandidateAtom, null);
  }
  try {
    const input = choiceToken === undefined ? { targetToken } : { targetToken, choiceToken };
    const raw = await plugin.request('texpane.managedDiscover', input, {
      timeoutMs: MANAGED_DISCOVER_TIMEOUT_MS,
      signal: controller.signal
    });
    if (id !== managedRequestId || version !== remoteGeneration) return;
    if (read(remoteTargetTokenAtom) !== targetToken) {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set(remoteErrorAtom, 'managed_target_changed');
      void refreshRemoteStatus();
      return;
    }
    const parsed = parseManagedDiscoveryResult(raw);
    if (!parsed) {
      failManagedInspection(choiceToken === undefined ? 'managed_unavailable' : 'managed_no_match', silent);
      return;
    }
    if (parsed.kind === 'error') {
      if (parsed.code === 'managed_target_changed') {
        set(remoteErrorAtom, parsed.code);
        resetManagedFlow();
        autoDiscoverToken = targetToken;
        void refreshRemoteStatus();
      } else {
        failManagedInspection(parsed.code, silent);
      }
      return;
    }
    if (parsed.kind === 'choose') {
      set(managedChoicesAtom, parsed.choices);
      set(managedCandidateAtom, null);
      // Only a fresh discovery may restore the worker's verified selection. An answer to an
      // inspection never triggers another inspection, so this cannot loop.
      const restored =
        choiceToken === undefined && parsed.selectedChoiceToken !== undefined
          ? parsed.choices.findIndex(choice => choice.choiceToken === parsed.selectedChoiceToken)
          : -1;
      const restoredChoice = restored >= 0 ? parsed.choices[restored] : undefined;
      if (restoredChoice) {
        set(managedChoiceAtom, String(restored));
        // Re-inspect that single choice; it never connects.
        void discoverManaged(restoredChoice.choiceToken, true);
        return;
      }
      const previous = read(managedChoiceAtom);
      const index = Number(previous);
      if (silent || previous === '' || !Number.isInteger(index) || index < 0 || index >= parsed.choices.length) {
        set(managedChoiceAtom, '');
      }
      return;
    }
    set(managedCandidateAtom, { candidateToken: parsed.candidateToken, environment: parsed.environment });
    set(remoteErrorAtom, null);
  } catch (err) {
    if (id !== managedRequestId || version !== remoteGeneration) return;
    const code = managedCodeFromRequestError(
      err,
      choiceToken === undefined ? 'managed_unavailable' : 'managed_start_failed'
    );
    if (code === 'managed_target_changed') {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set(remoteErrorAtom, code);
      void refreshRemoteStatus();
      return;
    }
    failManagedInspection(code, silent);
  } finally {
    if (id === managedRequestId) {
      managedAbort = null;
      set(managedBusyAtom, null);
    }
  }
}

/** A silent re-inspection that fails drops the restored selection without surfacing an error. */
function failManagedInspection(code: string, silent: boolean): void {
  if (silent) {
    set(managedChoiceAtom, '');
    set(managedCandidateAtom, null);
    return;
  }
  set(remoteErrorAtom, code);
}

async function connectManaged(): Promise<void> {
  if (read(managedBusyAtom) || read(remoteBusyAtom)) return;
  const current = read(remoteStatusAtom);
  const candidate = read(managedCandidateAtom);
  const targetToken = read(remoteTargetTokenAtom);
  if (!current || current.target !== 'remote' || !candidate || !targetToken || managedToken !== targetToken) {
    set(remoteErrorAtom, 'managed_target_changed');
    void refreshRemoteStatus();
    return;
  }
  if (managedAbort) managedAbort.abort();
  const controller = new AbortController();
  managedAbort = controller;
  const id = ++managedRequestId;
  const version = remoteGeneration;
  set(managedBusyAtom, 'connect');
  clearStaleRemoteError();
  try {
    const next = (await plugin.request(
      'texpane.managedConnect',
      { targetToken, candidateToken: candidate.candidateToken, approved: true },
      { timeoutMs: MANAGED_CONNECT_TIMEOUT_MS, signal: controller.signal }
    )) as RemoteConnectionStatus;
    if (id !== managedRequestId || version !== remoteGeneration) return;
    if (!next || typeof next !== 'object') {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set(remoteErrorAtom, 'managed_target_changed');
      void refreshRemoteStatus();
      return;
    }
    const statusCode = typeof next.code === 'string' ? next.code : '';
    if (next.target !== 'remote') {
      const code =
        statusCode === 'target_changed'
          ? 'managed_target_changed'
          : managedCodeFromRequestError(next, 'managed_target_changed');
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set(remoteErrorAtom, code);
      void refreshRemoteStatus();
      return;
    }
    if (statusCode === 'target_changed' || statusCode === 'managed_target_changed') {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set(remoteErrorAtom, 'managed_target_changed');
      void refreshRemoteStatus();
      return;
    }
    set(remoteStatusAtom, next);
    set(remoteTargetTokenAtom, next.targetToken ?? targetToken);
    if (next.phase !== 'connected' && next.targetToken && next.targetToken !== targetToken) {
      // The worker replaced the target token; the old confirmation is no longer valid.
      resetManagedFlow();
      autoDiscoverToken = next.targetToken;
      maybeAutoDiscover(next);
      return;
    }
    if (next.phase === 'connected') {
      resetManagedFlow();
      autoDiscoverToken = null;
      set(remoteErrorAtom, null);
      invalidatePanelForConnectionChange();
      await refreshState();
    } else if (statusCode) {
      // Keep the confirmation form for an explicit retry; the status carries the safe code.
      set(remoteErrorAtom, null);
    }
  } catch (err) {
    if (id !== managedRequestId || version !== remoteGeneration) return;
    const code = managedCodeFromRequestError(err, 'managed_start_failed');
    if (code === 'managed_target_changed') {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set(remoteErrorAtom, code);
      void refreshRemoteStatus();
      return;
    }
    set(remoteErrorAtom, code);
  } finally {
    if (id === managedRequestId) {
      managedAbort = null;
      set(managedBusyAtom, null);
    }
  }
}

async function disconnectRemote(): Promise<void> {
  const targetToken = read(remoteTargetTokenAtom);
  if (!targetToken) {
    set(remoteErrorAtom, 'target_changed');
    void refreshRemoteStatus();
    return;
  }
  const version = remoteGeneration;
  resetManagedFlow();
  autoDiscoverToken = null;
  set(remoteErrorAtom, null);
  set(remoteBusyAtom, true);
  let discoveredAfterDisconnect: RemoteConnectionStatus | null = null;
  try {
    const next = (await plugin.request('texpane.remoteDisconnect', {
      targetToken
    })) as RemoteConnectionStatus;
    if (version !== remoteGeneration) return;
    if (!next || next.target !== 'remote') {
      resetManagedFlow();
      autoDiscoverToken = null;
      set(remoteStatusAtom, null);
      set(remoteTargetTokenAtom, null);
      set(remoteErrorAtom, next?.code ?? 'target_changed');
      void refreshRemoteStatus();
    } else {
      resetManagedFlow();
      autoDiscoverToken = null;
      set(remoteStatusAtom, next);
      set(remoteTargetTokenAtom, next.targetToken ?? targetToken);
      discoveredAfterDisconnect = next;
    }
    invalidatePanelForConnectionChange();
    void refreshRemoteStatus();
  } catch (err) {
    if (version !== remoteGeneration) return;
    set(remoteErrorAtom, remoteErrorCode(err) ?? 'connect_failed');
    void refreshRemoteStatus();
  } finally {
    if (version === remoteGeneration) {
      set(remoteBusyAtom, false);
      if (discoveredAfterDisconnect) {
        maybeAutoDiscover(read(remoteStatusAtom) ?? discoveredAfterDisconnect);
      }
    }
  }
}

function connectionCodeMessage(code: string, m: PanelMessages): string | NodeHelp {
  switch (code) {
    case 'unauthorized':
    case 'forbidden':
    case 'bad_token':
    case 'invalid_token':
      return m.remoteAuthFailed;
    case 'project_mismatch':
      return m.remoteProjectMismatch;
    case 'not_texpane':
      return m.remoteNotTexPane;
    case 'version_mismatch':
    case 'protocol_unsupported':
      return m.remoteVersionMismatch;
    case 'unreachable':
    case 'timeout':
    case 'aborted':
      return m.remoteUnreachable;
    case 'too_many_connections':
      return m.remoteTooManyConnections;
    case 'target_changed':
    case 'managed_target_changed':
      return m.managedTargetChanged;
    case 'managed_unavailable':
      return m.managedUnavailable;
    case 'managed_no_match':
      return m.managedNoMatch;
    case 'managed_invalid_alias':
      return m.managedInvalidAlias;
    case 'managed_node_required':
      return m.managedNodeRequired;
    case 'managed_node_incompatible':
      return m.managedNodeIncompatible;
    case 'managed_node_runtime_invalid':
      return m.managedNodeRuntimeInvalid;
    case 'managed_start_failed':
      return m.managedStartFailed;
    case 'managed_tunnel_failed':
      return m.managedTunnelFailed;
    case 'managed_timeout':
      return m.managedTimeout;
    case 'cancelled':
      return m.managedCancelled;
    default:
      return m.remoteRetry;
  }
}

function connectionError(code: string, m: PanelMessages) {
  const message = connectionCodeMessage(code, m);
  if (typeof message === 'string') return <Text tone="danger">{message}</Text>;
  const open = read(nodeHelpAtom) === code;
  const label = open ? m.hideNodeHelp : m.showNodeHelp;
  return (
    <Stack gap="xs">
      <Row align="center" gap="xs">
        <Box grow minWidth={0}>
          <Text tone="danger">{message.summary}</Text>
        </Box>
        <IconButton
          icon="info"
          label={label}
          tooltip={label}
          size="sm"
          variant="ghost"
          onPress={() => set(nodeHelpAtom, open ? null : code)}
        />
      </Row>
      {open && (
        <Text size="sm" muted>
          {message.detail}
        </Text>
      )}
    </Stack>
  );
}

async function reveal(file: string | null, line: number | null, column?: number | null): Promise<void> {
  const id = workspaceId;
  const expected = read(stateAtom)?.selection.generation;
  if (!id || expected === undefined) return;
  const version = generation;
  const epoch = scopeEpoch;
  try {
    const result = await plugin.request('texpane.reveal', {
      workspaceId: id,
      generation: expected,
      file,
      line: line ?? 1,
      column: column ?? null
    });
    if (result.error) throw new Error(result.error);
  } catch (err) {
    if (epoch !== scopeEpoch) return;
    await handleActionFailure(err, version);
  }
}

function handleRemoteChanged(event: RemoteChangedEvent): void {
  if (!event || typeof event.workspaceId !== 'string' || typeof event.connected !== 'boolean') return;
  const contextId = contextWorkspaceId ?? workspaceId;
  if (contextId && event.workspaceId !== contextId) return;
  // The initiating panel already awaits the authoritative result. The worker broadcasts
  // just before replying, so treating that echo as a new connection cancels our own request.
  if ((event.connected && read(managedBusyAtom) === 'connect') || (!event.connected && read(remoteBusyAtom)))
    return;
  if (!isPanelVisible()) {
    panelStale = true;
    return;
  }
  const current = read(remoteStatusAtom);
  if (!event.connected) {
    resetManagedFlow();
    autoDiscoverToken = null;
    set(remoteErrorAtom, null);
    if (workspaceId || (current && current.target === 'remote')) {
      invalidatePanelForConnectionChange();
    }
    void refreshPanel();
    return;
  }
  resetManagedFlow();
  autoDiscoverToken = null;
  set(remoteErrorAtom, null);
  void refreshPanel();
}

function workspaceChangedContextId(event: unknown): string | null {
  if (!event || typeof event !== 'object') return null;
  const context = (event as { context?: unknown }).context;
  if (!context || typeof context !== 'object' || Array.isArray(context)) return null;
  const id = (context as { workspaceId?: unknown }).workspaceId;
  return typeof id === 'string' && id.trim().length > 0 ? id : null;
}

/**
 * A focused context exists but the panel still has neither a project nor a remote target: the first
 * requests (or a subscription race) saw no workspace. Re-ask once per adopted id; never loops and
 * does nothing when the panel already holds state or a local/remote target.
 */
function recheckMissingContext(): void {
  const id = contextWorkspaceId;
  if (id === null || recheckedContextId === id) return;
  if (workspaceId !== null || read(stateAtom) !== null) return;
  const remote = read(remoteStatusAtom);
  if (remote !== null && remote.target !== 'none') return;
  recheckedContextId = id;
  void refreshPanel();
}

function switchWorkspace(previous: string | null = workspaceId): void {
  switchView(previous, contextWorkspaceId);
  ++generation;
  clearPanelState();
  resetRemoteConnection();
  recheckedContextId = null;
  panelStale = !isPanelVisible();
  if (!panelStale) void initialRead(setupEpoch);
}

function handleWorkspaceChanged(event: unknown): void {
  ++focusCheck;
  const nextId = workspaceChangedContextId(event);
  const previousId = contextWorkspaceId ?? workspaceId;
  if (nextId === null) {
    if (previousId === null || focusTimer) return;
    // Orca can briefly publish a null context between two windows on the same workspace.
    focusTimer = setTimeout(() => {
      focusTimer = null;
      ++focusCheck;
      contextWorkspaceId = null;
      switchWorkspace(previousId);
    }, 180);
    return;
  }
  if (focusTimer) clearTimeout(focusTimer);
  focusTimer = null;
  if (previousId === null) {
    // Each new subscription receives the current context immediately; adopt it without
    // discarding the initial focus-scoped requests already in flight. If those are still running,
    // their completion performs the recheck.
    contextWorkspaceId = nextId;
    const remote = read(remoteStatusAtom);
    if (
      remote?.target === 'remote' &&
      (remote.code || (read(managedCandidateAtom) && read(remoteErrorAtom)) || read(managedBusyAtom) === 'connect')
    ) {
      switchWorkspace();
    } else if (setupRequestsDone) recheckMissingContext();
    return;
  }
  if (nextId === previousId) {
    // Repeated event for the same workspace (initial event, terminal rename): keep state,
    // selected environment and outline expansion; avoid RPCs.
    contextWorkspaceId = nextId;
    return;
  }
  contextWorkspaceId = nextId;
  switchWorkspace(previousId);
}

function isPanelVisible(): boolean {
  if (!visibleAtom) return true;
  try {
    return read(visibleAtom);
  } catch {
    return true;
  }
}

async function handlePanelVisible(): Promise<void> {
  // An initially hidden mount has not adopted any workspace yet. Its first
  // status read resolves focus and must preserve the hydrated disclosures.
  if (!setupRequestsDone && panelStale && !workspaceId) {
    panelStale = false;
    await initialRead(setupEpoch);
    return;
  }
  // A hidden panel can miss events. A read-only focus check avoids opening a
  // project, rediscovering SSH, or clearing the tree when nothing changed.
  const check = ++focusCheck;
  const epoch = setupEpoch;
  let context: unknown;
  try {
    context = await host.call('workspace.readContext');
  } catch {
    // A failed lookup is not evidence that the user switched workspaces.
  }
  if (epoch !== setupEpoch || !isPanelVisible()) return;
  // A newer workspace event wins over this response. We still need to flush
  // changes buffered while hidden if that event repeated the same ID.
  const next = check === focusCheck ? workspaceChangedContextId({ context }) : null;
  if (next) {
    if (focusTimer) clearTimeout(focusTimer);
    focusTimer = null;
    if (next !== (contextWorkspaceId ?? workspaceId)) {
      const previous = contextWorkspaceId ?? workspaceId;
      contextWorkspaceId = next;
      switchWorkspace(previous);
      return;
    }
  }
  try {
    notifyWordCountVisible();
  } catch {
    /* word count visibility is best effort */
  }
  if (panelStale) {
    panelStale = false;
    void initialRead(epoch);
  }
}

function scheduleVisibilityCheck(): void {
  if (!visibleAtom || visibilityCheckQueued) return;
  visibilityCheckQueued = true;
  queueMicrotask(() => {
    visibilityCheckQueued = false;
    const current = isPanelVisible();
    if (current === observedVisible) return;
    const becameVisible = current && !observedVisible;
    observedVisible = current;
    if (becameVisible) void handlePanelVisible();
    else ++focusCheck;
  });
}

async function initialRead(epoch: number): Promise<void> {
  const initialFocus = contextWorkspaceId;
  if (read(stateAtom) === null) {
    clearTimeout(progressTimer);
    set(slowLoadAtom, false);
    progressTimer = setTimeout(() => {
      if (epoch === setupEpoch && isPanelVisible() && !read(stateAtom)) set(slowLoadAtom, true);
    }, 180);
  }
  await refreshPanel();
  if (epoch !== setupEpoch || (initialFocus && initialFocus !== contextWorkspaceId)) return;
  setupRequestsDone = true;
  recheckMissingContext();
}

async function retryPanel(): Promise<void> {
  set(errorAtom, null);
  await refreshPanel();
}

function defaultOutlineExpanded(outline: PluginState['outline']): string[] {
  return outline.flatMap((item, i) => ((outline[i + 1]?.level ?? item.level) > item.level ? [String(i)] : []));
}

function sameOutline(a: PluginState['outline'], b: PluginState['outline']): boolean {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((item, index) => {
        const other = b[index]!;
        return (
          item.file === other.file &&
          item.line === other.line &&
          item.level === other.level &&
          item.title === other.title
        );
      }))
  );
}

function buildOutline(items: PluginState['outline']) {
  const tree = outlineTree(items);
  const defaults = defaultOutlineExpanded(items);
  const validKeys = new Set(items.map((_, index) => String(index)));
  let previous: string[] | null = null;
  let expanded = defaults;
  return {
    items,
    tree,
    expandedKeys(stored: string[] | null) {
      if (previous !== stored) {
        previous = stored;
        expanded = Array.isArray(stored) ? stored.filter(key => validKeys.has(key)) : defaults;
      }
      return expanded;
    }
  };
}

// Keep the exact line for subsequent outline changes without repainting on every line.
function setCursorLocation(cursor: EditorLocation | null): void {
  cursorLocation = cursor;
  const key = cursor && cachedOutline ? (currentSection(cachedOutline.items, cursor.file, cursor.line) ?? '') : '';
  if (key !== read(selectedSectionAtom)) set(selectedSectionAtom, key);
}

function toggleOutlineItem(key: string, expanded: boolean): void {
  if (!cachedOutline) return;
  const base = new Set(cachedOutline.expandedKeys(read(outlineExpandedAtom)));
  if (expanded) base.add(key);
  else base.delete(key);
  set(outlineExpandedAtom, [...base]);
}

export function setup(ctx: PanelContext): void {
  views.clear();
  ++generation;
  workspaceId = null;
  contextWorkspaceId = null;
  visibleAtom = ctx.visible;
  observedVisible = read(ctx.visible);
  panelStale = false;
  visibilityCheckQueued = false;
  setupRequestsDone = false;
  recheckedContextId = null;
  const epoch = ++setupEpoch;
  clearTimeout(progressTimer);
  set(slowLoadAtom, false);
  if (focusTimer) clearTimeout(focusTimer);
  focusTimer = null;
  clearPanelState();
  resetRemoteConnection();
  ctx.subscriptions.push(
    plugin.on('texpane.stateChanged', event => {
      if (workspaceId && event.workspaceId === workspaceId) {
        if (!isPanelVisible()) {
          panelStale = true;
          return;
        }
        const current = read(stateAtom);
        const status = read(remoteStatusAtom);
        if (
          (status?.target === 'local' || (status?.target === 'remote' && status.phase === 'connected')) &&
          current &&
          event.state?.selection?.generation === current.selection.generation &&
          event.state.selection.directory === current.selection.directory &&
          !read(busyAtom)
        ) {
          ++refreshId;
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = null;
          applyState(event.state, workspaceId);
        } else {
          scheduleRefresh();
        }
      }
    })
  );
  ctx.subscriptions.push(
    plugin.on('texpane.editorLocation', (event: EditorLocationEvent) => {
      if (acceptsEditorLocation(event, workspaceId, selectedGeneration())) {
        setCursorLocation({ file: event.file, line: event.line });
      }
    })
  );
  ctx.subscriptions.push(
    plugin.on('texpane.remoteChanged', (event: RemoteChangedEvent) => handleRemoteChanged(event))
  );
  ctx.subscriptions.push(on('workspace.changed', (event: unknown) => handleWorkspaceChanged(event)));
  setupWordCount(ctx);
  ctx.subscriptions.push({
    dispose() {
      ++generation;
      ++refreshId;
      ++setupEpoch;
      clearTimeout(progressTimer);
      cancelReadRetry();
      if (focusTimer) clearTimeout(focusTimer);
      focusTimer = null;
      workspaceId = null;
      contextWorkspaceId = null;
      visibleAtom = null;
      autoDiscoverToken = null;
      panelStale = false;
      resetRemoteConnection();
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
    }
  });
  if (observedVisible) void initialRead(epoch);
  else panelStale = true;
}

interface MainPicker {
  epoch: number;
  request: number;
  offsets: number[];
  page: ListMainFilesResult | null;
  failed: boolean;
  choice: string | null;
}

const shownPathAtom = atom<string | null>(null);
const mainPickerAtom = atom<MainPicker | null>(null);
let mainRequest = 0;

function closeMainPicker(): void {
  ++mainRequest;
  set(shownPathAtom, null);
  set(mainPickerAtom, null);
}

/** Keep only the current page in the native Tree, even for very large projects. */
async function loadMainPage(offsets: number[]): Promise<void> {
  const id = workspaceId;
  const expected = read(stateAtom)?.selection.generation;
  if (!id || expected === undefined) return;
  const version = generation;
  const epoch = scopeEpoch;
  const request = ++mainRequest;
  const current = () =>
    request === mainRequest && version === generation && epoch === scopeEpoch && id === workspaceId;
  const offset = offsets.at(-1)!;
  const pending: MainPicker = { epoch, request, offsets, page: null, failed: false, choice: null };
  set(mainPickerAtom, pending);
  try {
    const page: ListMainFilesResult = await plugin.request('texpane.listMainFiles', {
      workspaceId: id,
      generation: expected,
      offset
    });
    if (!current()) return;
    const { files, nextOffset } = page;
    if (
      !Array.isArray(files) ||
      !files.every(file => typeof file === 'string' && file.toLowerCase().endsWith('.tex')) ||
      (nextOffset !== null && (!Number.isSafeInteger(nextOffset) || nextOffset <= offset || !files.length))
    ) {
      set(mainPickerAtom, { ...pending, failed: true });
      return;
    }
    set(mainPickerAtom, { ...pending, page });
  } catch (err) {
    if (!current()) return;
    if (isSelectionChangeError(err) || remoteErrorCode(err) === 'action_failed') await refreshState();
    if (current()) set(mainPickerAtom, { ...pending, failed: true });
  }
}

/** Native labels have a fixed, very small gap. Keep the accessible Select label
 * and space its visible counterpart separately from the control. */
function field(label: string, control: OrcaNode, path?: string | null) {
  return (
    <Box minWidth={0} gap="sm">
      {path && (path.includes('/') || path.length > 16) ? (
        <Row align="center" justify="between" gap="sm">
          <Text weight="medium">{label}</Text>
          <IconButton
            label={path}
            tooltip={path}
            variant="ghost"
            icon="info"
            size="sm"
            onPress={() => set(shownPathAtom, read(shownPathAtom) === path ? null : path)}
          />
        </Row>
      ) : (
        <Text weight="medium">{label}</Text>
      )}
      {path && read(shownPathAtom) === path && (
        <Text size="sm" muted>
          {path}
        </Text>
      )}
      {control}
    </Box>
  );
}

function mainFileControl(state: PluginState, disabled: boolean, m: PanelMessages) {
  const epoch = scopeEpoch;
  const options = mainMenu(state, m);
  const picker = read(mainPickerAtom);
  const change = (value: string) => {
    if (!workspaceId || epoch !== scopeEpoch || read(busyAtom) || !options.some(option => option.value === value))
      return;
    if (value === BROWSE_MAIN) {
      void loadMainPage([0]);
    } else {
      closeMainPicker();
      void updateConfig({ main: value === RESTORE_MAIN ? null : value });
    }
  };
  const select =
    state.selection.directory === null ? (
      <Button size="sm" variant="outline" disabled={disabled} onPress={() => void loadMainPage([0])}>
        {m.projectChooseMain}
      </Button>
    ) : (
      field(
        m.mainFile,
        <Select
          label={m.mainFile}
          labelHidden
          value={state.mainFile ?? ''}
          placeholder={m.mainFileNone}
          options={options}
          disabled={disabled}
          onChange={change}
        />,
        state.mainFile
      )
    );
  if (!picker || picker.epoch !== epoch) return select;

  const { page, failed, choice, offsets, request } = picker;
  const active = () => epoch === scopeEpoch && request === mainRequest && !!workspaceId;
  const useFile = (key: string | null) => {
    if (!active() || read(busyAtom) || !key || !page?.files.includes(key)) return;
    closeMainPicker();
    if (page.workspaceRelative) {
      const slash = key.lastIndexOf('/');
      void chooseProject(slash < 0 ? '.' : key.slice(0, slash), key.slice(slash + 1));
    } else {
      void updateConfig({ main: key });
    }
  };
  const load = (next: number[]) => {
    if (active()) void loadMainPage(next);
  };
  const next = page?.nextOffset ?? null;
  return (
    <Stack gap="sm">
      {state.selection.directory !== null && select}
      <Box minWidth={0} gap="sm" padding="sm" border radius="md">
        {page ? (
          page.files.length ? (
            <Tree
              label={m.mainTree}
              items={mainFileTree(page.files)}
              maxHeight="md"
              selected={choice ?? ''}
              onSelect={({ key }: { key: string }) => {
                if (active()) set(mainPickerAtom, { ...picker, choice: page.files.includes(key) ? key : null });
              }}
              onAction={({ key }: { key: string }) => useFile(key)}
            />
          ) : (
            <Text size="sm" muted>
              {m.mainEmpty}
            </Text>
          )
        ) : failed ? (
          <Text size="sm" tone="danger">
            {m.mainLoadFailed}
          </Text>
        ) : (
          <Spinner label={m.mainLoading} />
        )}
        {(page || failed) && (offsets.length > 1 || next !== null) && (
          <Row align="center" justify="between" gap="xs">
            <Button
              size="sm"
              variant="ghost"
              disabled={offsets.length === 1}
              onPress={() => load(offsets.slice(0, -1))}
            >
              {m.previousPage}
            </Button>
            <Text size="sm" muted>
              {String(offsets.length)}
            </Text>
            <Button
              size="sm"
              variant="ghost"
              disabled={next === null}
              onPress={() => next !== null && load([...offsets, next])}
            >
              {m.nextPage}
            </Button>
          </Row>
        )}
        <Row justify="end" gap="xs">
          <Button size="sm" variant="ghost" onPress={closeMainPicker}>
            {m.cancel}
          </Button>
          {failed && (
            <Button size="sm" variant="outline" onPress={() => load(offsets)}>
              {m.retry}
            </Button>
          )}
          {page && page.files.length > 0 && (
            <Button size="sm" variant="solid" disabled={disabled || !choice} onPress={() => useFile(choice)}>
              {m.mainUse}
            </Button>
          )}
        </Row>
      </Box>
    </Stack>
  );
}

/** Compile and trust controls of the selected project; absent while no project is selected. */
function compileControls(state: PluginState, disabled: boolean, m: PanelMessages) {
  const canStop = state.compile.running || state.compile.queued;
  const canStart = state.trusted && state.mainFile && state.config.compileMode === 'manual';
  return (
    <Row gap="sm" align="center" justify="between">
      <Box grow minWidth={0}>
        <Switch
          label={m.enableCompile}
          checked={state.trusted}
          disabled={disabled}
          onChange={(trusted: boolean) => void updateConfig({ trusted })}
        />
      </Box>
      {(canStop || canStart) && (
        <IconButton
          size="sm"
          variant={canStop ? 'outline' : 'solid'}
          label={canStop ? m.stopCompile : m.compile}
          tooltip={canStop ? m.stopCompile : m.compileMainFile}
          icon={canStop ? 'stop' : 'play'}
          disabled={disabled}
          onPress={() => void (canStop ? stop() : compile())}
        />
      )}
    </Row>
  );
}

/** Everything scoped to the selected project: main file, settings, outline, word count, diagnostics. */
function projectBody(state: PluginState, disabled: boolean, m: PanelMessages) {
  const c = state.compile;
  const outline = state.outline;
  const selected = read(selectedSectionAtom);
  const model = cachedOutline ?? buildOutline(outline);
  const tree = model.tree;
  const expanded = model.expandedKeys(read(outlineExpandedAtom));
  const toggleOutline = ({ key, expanded: open }: { key: string; expanded: boolean }) =>
    toggleOutlineItem(key, open);
  const jump = ({ key }: { key: string }) => {
    const item = outline[Number(key)];
    if (!item) return;
    setCursorLocation({ file: item.file, line: item.line });
    void reveal(item.file, item.line);
  };
  const diagnostics = c.diagnostics;
  const summary =
    c.status === 'error' && !diagnostics.some(d => d.severity === 'error')
      ? c.errorSummary || m.compileFailed
      : null;
  const count = diagnostics.length + (summary ? 1 : 0);
  const disclosure = read(diagnosticsAtom);
  const open =
    disclosure && disclosure.run === c.runCount
      ? disclosure.open
      : Boolean(summary) || diagnostics.some(d => d.severity === 'error');

  return (
    <Stack gap="lg">
      {compileControls(state, disabled, m)}
      {mainFileControl(state, disabled, m)}
      {field(
        m.engine,
        <Select
          label={m.engine}
          labelHidden
          value={state.config.engine}
          options={[
            { value: 'pdflatex', label: 'pdfLaTeX' },
            { value: 'xelatex', label: 'XeLaTeX' },
            { value: 'lualatex', label: 'LuaLaTeX' }
          ]}
          disabled={disabled}
          onChange={(value: string) => void updateConfig({ engine: value as Engine })}
        />
      )}
      {field(
        m.compileTiming,
        <Select
          label={m.compileTiming}
          labelHidden
          value={state.config.compileMode}
          options={[
            { value: 'on-save', label: m.compileModeOnSave },
            { value: 'auto', label: m.compileModeAuto },
            { value: 'manual', label: m.compileModeManual }
          ]}
          disabled={disabled}
          onChange={(value: string) => void updateConfig({ compileMode: value as CompileMode })}
        />
      )}
      <Separator />
      <Stack gap="xs">
        <Collapsible
          title={m.outline}
          disabled={!outline.length}
          open={outline.length > 0 && read(outlineOpenAtom)}
          onChange={(value: boolean) => set(outlineOpenAtom, value)}
        >
          {outline.length > 0 && (
            <Tree
              label={m.documentOutline}
              items={tree}
              selected={selected}
              expanded={expanded}
              onToggle={toggleOutline}
              maxHeight="lg"
              onSelect={jump}
              onAction={jump}
            />
          )}
        </Collapsible>

        <WordCountSection />

        <Collapsible
          title={m.diagnosticsTitle(count)}
          disabled={!count}
          open={count > 0 && open}
          onChange={(value: boolean) => set(diagnosticsAtom, { run: c.runCount, open: value })}
        >
          {count > 0 && (
            <List>
              {summary && <ListItem title={summary} icon="error" />}
              {diagnostics.map((d, idx) => (
                <ListItem
                  key={`d-${idx}-${d.file ?? ''}-${d.line ?? 0}`}
                  icon={d.severity === 'error' ? 'error' : 'warning'}
                  onPress={
                    d.file?.toLowerCase().endsWith('.tex')
                      ? () => void reveal(d.file, d.line, d.column)
                      : undefined
                  }
                >
                  <Stack gap="xs">
                    <Text tone={d.severity === 'error' ? 'danger' : 'warning'}>{d.message}</Text>
                    {d.file && <Text size="sm" muted>{`${d.file}:${d.line ?? 1}`}</Text>}
                  </Stack>
                </ListItem>
              ))}
            </List>
          )}
        </Collapsible>
      </Stack>
    </Stack>
  );
}

export default function Panel() {
  return (
    <Box minWidth={0} paddingX="sm" paddingY="xs">
      {panelContents()}
    </Box>
  );
}

/** A remounted native panel can draw its usual rows immediately, with no stale values or actions. */
function pendingProject(m: PanelMessages, layout: NonNullable<Layout>) {
  const row = (label: string) =>
    field(label, <Select label={label} labelHidden disabled options={[]} placeholder="—" />);
  const header = (
    <Row justify="between" align="center" gap="sm">
      <Heading level={2}>TeXPane</Heading>
      <IconButton size="sm" variant="ghost" icon="refresh" label={m.projectRescan} disabled />
    </Row>
  );
  if (layout === 'empty' || layout === 'choose') {
    return (
      <Stack gap="lg">
        {header}
        {layout === 'empty' ? <EmptyState icon="folder" title={m.projectNone} /> : row(m.project)}
      </Stack>
    );
  }
  return (
    <Stack gap="lg">
      {header}
      {layout === 'picker' && row(m.project)}
      <Stack gap="lg">
        <Text>{m.enableCompile}</Text>
        {row(m.mainFile)}
        {row(m.engine)}
        {row(m.compileTiming)}
        <Separator />
        <Stack gap="xs">
          <Collapsible title={m.outline} disabled open={false} />
          <Collapsible title={m.wordCount} disabled open={false} />
          <Collapsible title={m.diagnosticsTitle(0)} disabled open={false} />
        </Stack>
      </Stack>
      {read(slowLoadAtom) && <Spinner label={m.loadingProject} />}
    </Stack>
  );
}

function panelContents() {
  const m = panelMessages(env.locale);
  if (visibleAtom) read(visibleAtom);
  scheduleVisibilityCheck();
  const state = read(stateAtom);
  const error = read(errorAtom);
  const busy = read(busyAtom);
  const remote = read(remoteStatusAtom);
  const remoteTargetToken = read(remoteTargetTokenAtom);
  const remoteBusy = read(remoteBusyAtom);
  const remoteError = read(remoteErrorAtom);
  const managedBusy = read(managedBusyAtom);
  const managedChoices = read(managedChoicesAtom);
  const managedChoice = read(managedChoiceAtom);
  const managedCandidate = read(managedCandidateAtom);
  const disabled = busy !== null;
  const remoteIsRemote = Boolean(remote && remote.target === 'remote');
  const statusCode = remote && remote.target === 'remote' && typeof remote.code === 'string' ? remote.code : null;
  const errorCode = remoteError ?? statusCode;
  const errorNotice = errorCode ? connectionError(errorCode, m) : null;
  const configFailure = errorCode === 'managed_invalid_alias';
  const connected = Boolean(remote && remote.target === 'remote' && remote.phase === 'connected');
  const reconnecting = Boolean(
    remote && remote.target === 'remote' && remote.phase === 'retry' && remote.canDisconnect
  );
  const connecting = Boolean(remote && remote.target === 'remote' && remote.phase === 'connecting');

  const retryBlock = errorNotice ? (
    <Stack gap="xs">
      {errorNotice}
      <Row gap="xs">
        <Button size="sm" variant="outline" onPress={retryManaged}>
          {m.retry}
        </Button>
      </Row>
    </Stack>
  ) : null;

  let remoteSection = null;
  if (remoteIsRemote && remote) {
    if (connected || reconnecting || connecting) {
      const reconnectProgress = reconnecting ? <Spinner label={m.remoteReconnecting} /> : null;
      remoteSection = (
        <Row align="center" gap="sm">
          {connected && (
            <Text tone="success" size="xs">
              ●
            </Text>
          )}
          <Box grow minWidth={0}>
            {connecting ? (
              <Spinner label={m.remoteConnecting} />
            ) : reconnecting && !remote.environment ? (
              reconnectProgress
            ) : (
              <Text weight="medium" truncate>
                {remote.environment ?? m.remoteEnvironment}
              </Text>
            )}
          </Box>
          {remote.environment && reconnectProgress}
          {remote.canDisconnect && (
            <Button
              size="sm"
              variant="ghost"
              disabled={remoteBusy || !remoteTargetToken}
              onPress={() => void disconnectRemote()}
            >
              {m.remoteDisconnect}
            </Button>
          )}
        </Row>
      );
    } else if (remote.canConnect && (managedChoices || managedCandidate)) {
      const busyLabel = managedBusy === 'connect' ? m.managedConnecting : m.managedInspecting;
      remoteSection = (
        <Stack gap="xs">
          <Row gap="sm" align="center">
            {!managedChoices && (
              <Text size="xs" muted>
                ○
              </Text>
            )}
            <Box grow minWidth={0}>
              {managedChoices ? (
                <Select
                  label={m.managedEnvironment}
                  labelHidden
                  value={managedChoice}
                  placeholder={m.managedChoosePlaceholder}
                  options={managedChoices.map((choice, index) => ({ value: String(index), label: choice.label }))}
                  disabled={managedBusy === 'connect' || remoteBusy}
                  onChange={selectManagedChoice}
                />
              ) : (
                <Text weight="medium" truncate>
                  {managedCandidate?.environment}
                </Text>
              )}
            </Box>
            {managedBusy ? (
              <Row gap="xs" align="center">
                <Spinner label={busyLabel} labelHidden />
                <Button size="sm" variant="ghost" onPress={cancelManaged}>
                  {m.cancel}
                </Button>
              </Row>
            ) : managedCandidate && !configFailure ? (
              <Button
                size="sm"
                variant="solid"
                tooltip={`${managedCandidate.environment} · ${m.managedConnectTooltip}`}
                disabled={remoteBusy || !remoteTargetToken}
                onPress={() => void connectManaged()}
              >
                {m.managedConnect}
              </Button>
            ) : null}
          </Row>
          {!managedBusy && (!managedCandidate || configFailure ? retryBlock : errorNotice)}
        </Stack>
      );
    } else if (remote.canConnect && (managedBusy === 'discover' || !errorNotice)) {
      remoteSection = (
        <Row gap="sm" align="center" justify="between">
          <Spinner label={m.managedFinding} />
          {managedBusy === 'discover' && (
            <Button size="sm" variant="ghost" onPress={cancelManaged}>
              {m.cancel}
            </Button>
          )}
        </Row>
      );
    } else {
      remoteSection = retryBlock;
    }
  }

  if (!state) {
    const layout = read(layoutAtom);
    if (layout && !remoteSection && !error && !remoteError) return pendingProject(m, layout);
    if (remoteSection) {
      return (
        <Stack gap="md">
          <Heading level={2}>TeXPane</Heading>
          {remoteSection}
          {connected && !error && read(slowLoadAtom) && <Spinner label={m.loadingProject} />}
          {error && connected && (
            <Stack gap="sm">
              <Text size="sm" muted>
                {m.connectedProjectFailed}
              </Text>
              <Button size="sm" variant="outline" icon="refresh" onPress={() => void retryPanel()}>
                {m.reloadProject}
              </Button>
            </Stack>
          )}
        </Stack>
      );
    }
    return (
      <Stack gap="sm">
        <Heading level={2}>TeXPane</Heading>
        {error ? (
          <Callout tone="danger" title={m.loadProjectFailed}>
            {error}
          </Callout>
        ) : (
          read(slowLoadAtom) && <Spinner label={m.loadingProject} />
        )}
        {error && (
          <Row gap="xs">
            <Button size="sm" variant="outline" icon="refresh" onPress={() => void retryPanel()}>
              {m.retry}
            </Button>
          </Row>
        )}
      </Stack>
    );
  }

  const selection = state.selection;
  const hasProject = selection.directory !== null;
  const view = projectView(selection, m);
  const rescan = (
    <Row gap="xs" align="center">
      {busy === 'scan' && <Spinner label={m.projectScanning} labelHidden />}
      <IconButton
        size="sm"
        variant="ghost"
        icon="refresh"
        label={m.projectRescan}
        tooltip={selection.truncated ? `${m.projectRescan} · ${m.folderTruncated}` : m.projectRescan}
        disabled={disabled}
        onPress={() => {
          closeMainPicker();
          void rescanProjects();
        }}
      />
    </Row>
  );
  let projectSection = null;
  if (view.kind === 'select') {
    projectSection = field(
      m.project,
      <Select
        label={m.project}
        labelHidden
        value={view.value}
        placeholder={m.projectChoose}
        options={view.options}
        disabled={disabled}
        onChange={(value: string) => {
          closeMainPicker();
          void chooseProject(value);
        }}
      />,
      view.value
    );
  } else if (view.kind === 'empty') {
    projectSection = (
      <Stack gap="md">
        <EmptyState icon="folder" title={m.projectNone} />
        {state.hasFallbackFiles && mainFileControl(state, disabled, m)}
      </Stack>
    );
  }

  return (
    <Stack gap="lg">
      <Row justify="between" align="center" gap="sm">
        <Heading level={2}>TeXPane</Heading>
        {rescan}
      </Row>

      {remoteSection}
      {remoteSection && <Separator />}

      {error && (
        <Callout tone="danger" title={m.actionFailed}>
          {error}
        </Callout>
      )}

      {projectSection}
      {hasProject && projectBody(state, disabled, m)}
    </Stack>
  );
}
