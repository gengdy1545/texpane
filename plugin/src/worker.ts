import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_REVISION_RANGE_BYTES,
  PathError,
  ProjectSession,
  ProjectWordCounter,
  WorkspaceSession,
  emptyStats,
  wordCategories,
  resolveAllowedProjectPath,
  type WordStats,
  type WordReport,
  type ProjectConfigPatch,
  type ProjectSelection,
  type ProjectState
} from '@texpane/core';
import { isSafeRelativePath } from '../../packages/core/src/safe-paths.js';
import { candidateMatchesFingerprint, isValidFingerprint, normalizeEditorText } from './fingerprint';
import {
  RemoteConnectionManager,
  remoteConnectionMessage,
  type RemoteConnectionLookup
} from './remote-connection';
import { getManagedAssets } from './managed-assets';
import { createOrcaCliRunner } from './managed-target';
import { RemoteProjectError } from './remote-project-client';
import {
  isFatalRemoteConnectionCode,
  sanitizeRemoteRequestError,
  selectionRequiredError,
  staleSelectionError,
  validateRemoteTargetFile,
  type WorkspaceBackend
} from './workspace-backend';
import {
  WorkspaceResolutionError,
  canonicalizeLocalWorkspace,
  requestedWorkspaceId,
  resolveWorkspace,
  type ResolvedLocalWorkspace
} from './workspace-resolution';
import type {
  CompileControlInput,
  CompileOrigin,
  ConfigPatchInput,
  ConsumeGotoInput,
  EditorInitInput,
  EditorInitResult,
  EditorLocation,
  EditorLocationEvent,
  EditorLocationResult,
  ForwardSyncInput,
  ForwardSyncOutput,
  GotoTarget,
  ListMainFilesInput,
  ListMainFilesResult,
  ManagedConnectInput,
  ManagedDiscoverInput,
  ManagedDiscoveryResult,
  PdfChunkInput,
  PdfChunkResult,
  PluginState,
  RemoteConnectionErrorCode,
  RemoteConnectionStatus,
  RemoteDisconnectInput,
  RevealInput,
  RevealResult,
  PanelStatus,
  PanelStatusRequest,
  PreviewPosition,
  ReverseSyncInput,
  ReverseSyncResult,
  SelectProjectInput,
  StateWithEditorLocation,
  WordCountInput,
  WorkspaceRequest
} from './protocol';

interface PanelRequestContext {
  panel?: { id?: unknown; surface?: unknown };
  signal?: AbortSignal;
}

interface WorkerOrca {
  host: { call(method: string, ...args: any[]): Promise<any> };
  events: {
    on(
      event: 'workspace.changed',
      handler: (event: { context: WorkspaceRequest | null }) => void
    ): { dispose(): void };
    on(
      event: 'workspace.removed',
      handler: (event: { workspaceId: string; workspaceListId?: string }) => void
    ): { dispose(): void };
  };
  panels: {
    handle(name: string, handler: (input: any, context: PanelRequestContext) => unknown): void;
    post(event: string, payload: unknown, options?: { panel?: string }): unknown;
  };
  log?: (message: string) => void;
}

interface PendingGoto {
  target: GotoTarget;
  at: number;
}

interface WorkspaceBinding {
  kind: 'local' | 'remote';
  key: string;
  /** Last observed selection identity; null until the first state arrives. */
  selectionKey: string | null;
  generation: number;
  /** Monotonic worker-local selection generation exposed to panel/editor clients. */
  exposedGeneration: number | null;
}

interface StoredEditorLocation extends EditorLocation {
  binding: number;
  generation: number;
  selectionId?: string;
  pending?: { result: Promise<void>; finish: () => void };
  selection?: WordStats;
  selectionTooLarge?: boolean;
}

interface WordCounterEntry {
  binding: number;
  counter: ProjectWordCounter;
}

const PENDING_GOTO_TTL_MS = 60_000;
const MAX_PENDING_GOTOS = 20;
const MAX_PDF_CHUNK_BYTES = MAX_REVISION_RANGE_BYTES;
const MAX_SELECTION_ENTRIES = 200;
const MAX_SELECTION_PATH_LENGTH = 1024;
const MAX_SELECTION_BYTES = 48 * 1024;

const sessions = new Map<string, WorkspaceSession>();
const sessionOpens = new Map<string, { ready: Promise<WorkspaceSession>; owners: Set<string> }>();
// The projection never contains the file tree, logs, editor selections or SSH control tokens.
const panelStates = new Map<string, PluginState>();
const sessionWorkspaceIds = new Map<WorkspaceSession, Set<string>>();
const pendingGotos = new Map<string, PendingGoto[]>();
const lastEditorPath = new Map<string, string | null>();
const editorLocations = new Map<string, StoredEditorLocation>();
const counters = new WeakMap<ProjectSession, WordCounterEntry>();
/** Current local or remote binding for each workspace id; generations isolate stale operations. */
const bindings = new Map<string, WorkspaceBinding>();
const workspaceGenerationSeq = new Map<string, number>();
let bindingSeq = 0;
let activeOrca: WorkerOrca | null = null;
let remoteConnections: RemoteConnectionManager | null = null;
const workspaceSubscriptions: { dispose(): void }[] = [];
let focusedId: string | null = null;

function stateDir(): string {
  return process.env.TEXPANE_STATE_DIR || path.join(os.homedir(), '.texpane');
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isExecutableFile(candidate: string): boolean {
  if (!path.isAbsolute(candidate) || hasControlCharacters(candidate)) return false;
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name: string): boolean {
  const raw = process.env.PATH;
  if (typeof raw !== 'string' || raw.length === 0) return false;
  for (const dir of raw.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    if (isExecutableFile(path.join(dir, name))) return true;
  }
  return false;
}

/**
 * Resolves the Orca CLI executable for managed discovery. Only an absolute path provided by
 * the host environment is trusted; otherwise the platform CLI name from PATH is used, with a
 * packaged macOS app fallback when PATH lacks it. The CLI is always spawned without a shell.
 */
function resolveOrcaCliExecutable(): string | undefined {
  const name = process.platform === 'linux' ? 'orca-ide' : 'orca';
  const binDir = process.env.ORCA_CLI_BIN_DIR;
  if (typeof binDir === 'string' && path.isAbsolute(binDir) && !hasControlCharacters(binDir)) {
    const candidate = path.join(binDir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  const command = process.env.ORCA_CLI_COMMAND;
  if (typeof command === 'string' && isExecutableFile(command)) return command;
  if (findOnPath(name)) return undefined;
  if (process.platform === 'darwin') {
    const packaged = [
      path.resolve(path.dirname(process.execPath), '..', 'Resources', 'bin', name),
      `/Applications/Orca.app/Contents/Resources/bin/${name}`
    ];
    for (const candidate of packaged) {
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

function codedError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function withWorkspaceId<T extends Error>(err: T, workspaceId: string): T {
  if (!(err as T & { workspaceId?: string }).workspaceId) {
    (err as T & { workspaceId?: string }).workspaceId = workspaceId;
  }
  return err;
}

function remoteRequestError(code: RemoteConnectionErrorCode, workspaceId: string): Error {
  return withWorkspaceId(codedError(code, remoteConnectionMessage(code)), workspaceId);
}

// Store only bounded, numeric selection statistics, never document text or
// arbitrary properties from a frame.
function readSelection(input: WordStats | null | undefined): WordStats | undefined {
  if (input == null) return;
  const integer = (n: number) => {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1024 * 1024) {
      throw codedError('invalid_params', 'Invalid selection statistics.');
    }
    return n;
  };
  const result = emptyStats();
  for (const key of wordCategories) {
    result.words[key].en = integer(input.words?.[key]?.en);
    result.words[key].zh = integer(input.words?.[key]?.zh);
  }
  for (const key of ['inlineMath', 'displayMath', 'figures', 'tables'] as const) {
    result[key] = integer(input[key]);
  }
  return result;
}

// Coalesce concurrent requests and only accept a reply for the current selection.
// A frame can disappear before replying. Bound that wait without keeping the worker alive.
function requestSelection(workspaceId: string, location: StoredEditorLocation): Promise<void> {
  if (location.pending) return location.pending.result;
  let resolve!: () => void;
  const result = new Promise<void>(done => {
    resolve = done;
  });
  const finish = () => {
    clearTimeout(timer);
    delete location.pending;
    resolve();
  };
  const timer = setTimeout(finish, 1500);
  timer.unref?.();
  location.pending = { result, finish };
  const { generation, file, line, selectionId } = location;
  post('texpane.selectionRequested', { workspaceId, generation, file, line, selectionId });
  return result;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function post(event: string, payload: unknown): void {
  try {
    const result = activeOrca?.panels.post(event, payload);
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    /* no panel or editor open */
  }
}

function compileOrigin(input: unknown): CompileOrigin {
  const value = input && typeof input === 'object' ? (input as { origin?: unknown }).origin : undefined;
  if (value == null) return 'panel';
  if (value === 'panel' || value === 'editor') return value;
  throw codedError('invalid_params', 'Invalid compile origin.');
}

function requireRemotePanel(context: PanelRequestContext | undefined): string {
  const panel = context?.panel;
  if (!panel || panel.surface !== 'panel' || typeof panel.id !== 'string' || panel.id.trim().length === 0) {
    throw codedError('not_permitted', 'Only the TeXPane panel can manage remote connections.');
  }
  return panel.id;
}

function clearWorkspaceCaches(workspaceId: string): void {
  panelStates.delete(workspaceId);
  pendingGotos.delete(workspaceId);
  lastEditorPath.delete(workspaceId);
  editorLocations.delete(workspaceId);
}

function releaseLocalSession(session: WorkspaceSession): void {
  if (sessions.get(session.rootReal) === session) sessions.delete(session.rootReal);
  for (const id of sessionWorkspaceIds.get(session) ?? []) {
    bindings.delete(id);
    clearWorkspaceCaches(id);
  }
  sessionWorkspaceIds.delete(session);
  void session.close();
}

function detachLocalWorkspace(id: string): void {
  for (const { owners } of sessionOpens.values()) owners.delete(id);
  for (const [session, ids] of sessionWorkspaceIds) {
    if (ids.delete(id) && !ids.size) releaseLocalSession(session);
  }
}

function stopObservingWorkspaces(): void {
  for (const sub of workspaceSubscriptions.splice(0)) sub.dispose();
  focusedId = null;
}

/**
 * Pins a workspace id to one local root or remote connection lifetime. A new binding clears
 * every per-workspace cache and detaches older sessions so events, gotos and selections never
 * leak.
 */
function bindWorkspace(workspaceId: string, kind: 'local' | 'remote', key: string): number {
  const previous = bindings.get(workspaceId);
  if (previous && previous.kind === kind && previous.key === key) return previous.generation;
  const generation = ++bindingSeq;
  bindings.set(workspaceId, { kind, key, selectionKey: null, generation, exposedGeneration: null });
  clearWorkspaceCaches(workspaceId);
  detachLocalWorkspace(workspaceId);
  return generation;
}

function nextWorkspaceGeneration(workspaceId: string): number {
  const next = (workspaceGenerationSeq.get(workspaceId) ?? 0) + 1;
  workspaceGenerationSeq.set(workspaceId, next);
  return next;
}

function exposedGenerationOf(backend: WorkspaceBackend): number | null {
  const binding = bindings.get(backend.workspaceId);
  if (!binding || binding.generation !== backend.binding || binding.exposedGeneration === null) return null;
  return binding.exposedGeneration;
}

/**
 * Translates a worker-local generation supplied by a panel/editor request into the exact
 * project generation used by the local session or remote server transport. A reconnect or
 * selection change allocates a new worker generation, so a replayed old request cannot match
 * even when the replacement server starts its own generations over.
 */
function translateSelectionGeneration(
  backend: WorkspaceBackend,
  exposed: number,
  allowUnselected = false
): number {
  const binding = bindings.get(backend.workspaceId);
  if (
    !binding ||
    binding.generation !== backend.binding ||
    binding.exposedGeneration === null ||
    binding.exposedGeneration !== exposed
  ) {
    throw staleSelectionError();
  }
  const selection = binding.selectionKey ? parseSelectionKey(binding.selectionKey) : null;
  if (!selection) throw staleSelectionError();
  if (selection.directory === null && !allowUnselected) throw selectionRequiredError();
  return selection.generation;
}

function selectionKeyOf(selection: ProjectSelection | undefined): string | null {
  if (!selection || typeof selection !== 'object') return null;
  if (!Number.isSafeInteger(selection.generation) || selection.generation <= 0) return null;
  if (selection.directory !== null && typeof selection.directory !== 'string') return null;
  return `${selection.generation}\u0000${selection.directory ?? ''}`;
}

type SelectionObservation = 'ignored' | 'initialized' | 'same' | 'changed' | 'stale';

function parseSelectionKey(key: string): { generation: number; directory: string | null } | null {
  const split = key.indexOf('\u0000');
  if (split < 0) return null;
  const generation = Number(key.slice(0, split));
  if (!Number.isSafeInteger(generation) || generation <= 0) return null;
  const directory = key.slice(split + 1);
  return { generation, directory: directory === '' ? null : directory };
}

/**
 * Tracks the selected nested project for one binding. The first observed selection initializes
 * the key; every later newer change (including A -> B -> A) bumps the binding generation and
 * clears pending gotos, editor locations and editor paths so stale work cannot cross projects.
 * Delayed states with an older or conflicting selection generation never rewind the binding.
 */
function observeSelection(
  workspaceId: string,
  kind: 'local' | 'remote',
  key: string,
  selection: ProjectSelection | undefined
): SelectionObservation {
  const current = bindings.get(workspaceId);
  if (!current || current.kind !== kind || current.key !== key) return 'ignored';
  const nextKey = selectionKeyOf(selection);
  if (nextKey === null) return 'ignored';
  if (current.selectionKey === nextKey) return 'same';
  if (current.selectionKey === null) {
    current.selectionKey = nextKey;
    current.exposedGeneration = nextWorkspaceGeneration(workspaceId);
    return 'initialized';
  }
  const next = parseSelectionKey(nextKey);
  const previous = parseSelectionKey(current.selectionKey);
  if (!next || !previous) {
    current.selectionKey = nextKey;
    const generation = ++bindingSeq;
    bindings.set(workspaceId, {
      ...current,
      selectionKey: nextKey,
      generation,
      exposedGeneration: nextWorkspaceGeneration(workspaceId)
    });
    clearWorkspaceCaches(workspaceId);
    return 'changed';
  }
  if (next.generation < previous.generation) return 'stale';
  if (next.generation === previous.generation && next.directory !== previous.directory) return 'stale';
  const generation = ++bindingSeq;
  bindings.set(workspaceId, {
    ...current,
    selectionKey: nextKey,
    generation,
    exposedGeneration: nextWorkspaceGeneration(workspaceId)
  });
  clearWorkspaceCaches(workspaceId);
  return 'changed';
}

function clearRemoteBinding(workspaceId: string): void {
  const current = bindings.get(workspaceId);
  if (current && current.kind !== 'remote') return;
  if (current) bindings.delete(workspaceId);
  clearWorkspaceCaches(workspaceId);
}

function localKey(root: string): string {
  return `local:${root}`;
}

function remoteKey(connectionId: number): string {
  return `remote:${connectionId}`;
}

function parseGeneration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw codedError('invalid_params', 'A valid project selection generation is required.');
  }
  return value;
}

function isSelectionDirectory(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SELECTION_PATH_LENGTH) return false;
  if (value === '.') return true;
  if (value.startsWith('/') || value.endsWith('/') || value.includes('\\')) return false;
  for (const segment of value.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..' || segment.startsWith('.')) return false;
    for (let index = 0; index < segment.length; index++) {
      const code = segment.charCodeAt(index);
      if (code < 0x20 || code === 0x7f) return false;
    }
  }
  return true;
}

function joinWorkspacePath(directory: string, file: string): string {
  if (directory === '.') return file;
  return `${directory}/${file}`;
}

function boundedSelectionPaths(value: unknown, preferred: string | null): { paths: string[]; truncated: boolean } {
  if (!Array.isArray(value)) throw codedError('invalid_response', 'The project selection is invalid.');
  const valid: string[] = [];
  let truncated = false;
  for (const entry of value) {
    if (typeof entry !== 'string' || !isSelectionDirectory(entry)) {
      truncated = true;
      continue;
    }
    valid.push(entry);
  }
  if (preferred !== null) {
    const index = valid.indexOf(preferred);
    if (index > 0) {
      valid.splice(index, 1);
      valid.unshift(preferred);
    }
  }
  if (valid.length > MAX_SELECTION_ENTRIES) truncated = true;
  return { paths: valid.slice(0, MAX_SELECTION_ENTRIES), truncated };
}

function selectionByteLength(selection: ProjectSelection): number {
  return Buffer.byteLength(JSON.stringify(selection), 'utf8');
}

function prioritizeSelected(paths: readonly string[], directory: string | null): string[] {
  if (directory === null) return [...paths];
  const index = paths.indexOf(directory);
  if (index <= 0) return [...paths];
  return [directory, ...paths.slice(0, index), ...paths.slice(index + 1)];
}

function toPluginSelection(selection: ProjectSelection | undefined, generation: number): ProjectSelection {
  if (!selection || typeof selection !== 'object') {
    throw codedError('invalid_response', 'The project state is missing workspace selection.');
  }
  const directory = selection.directory;
  if (directory !== null && !isSelectionDirectory(directory)) {
    throw codedError('invalid_response', 'The project selection directory is invalid.');
  }
  if (!Number.isSafeInteger(selection.generation) || selection.generation <= 0) {
    throw codedError('invalid_response', 'The project selection generation is invalid.');
  }
  if (!Number.isSafeInteger(generation) || generation <= 0) {
    throw codedError('invalid_response', 'The project selection generation is invalid.');
  }
  const projects = boundedSelectionPaths(selection.projects, directory);
  const folders = boundedSelectionPaths(selection.folders, directory);
  let truncated = selection.truncated === true || projects.truncated || folders.truncated;
  const full: ProjectSelection = {
    directory,
    projects: projects.paths,
    folders: folders.paths,
    generation,
    truncated
  };
  if (selectionByteLength(full) <= MAX_SELECTION_BYTES) return full;

  // Truncating by serialized size must still leave the selected directory and safe choices so
  // the panel never renders an empty selector with no action. Keep selected entries first and
  // alternate between both lists until the byte cap is reached.
  truncated = true;
  const orderedProjects = prioritizeSelected(projects.paths, directory);
  const orderedFolders = prioritizeSelected(folders.paths, directory);
  const keptProjects: string[] = [];
  const keptFolders: string[] = [];
  let projectIndex = 0;
  let folderIndex = 0;
  const fits = (): boolean =>
    selectionByteLength({
      directory,
      projects: keptProjects,
      folders: keptFolders,
      generation,
      truncated
    }) <= MAX_SELECTION_BYTES;
  while (projectIndex < orderedProjects.length || folderIndex < orderedFolders.length) {
    let progressed = false;
    if (projectIndex < orderedProjects.length) {
      const candidate = orderedProjects[projectIndex]!;
      keptProjects.push(candidate);
      if (fits()) {
        projectIndex++;
        progressed = true;
      } else {
        keptProjects.pop();
        projectIndex = orderedProjects.length;
      }
    }
    if (folderIndex < orderedFolders.length) {
      const candidate = orderedFolders[folderIndex]!;
      keptFolders.push(candidate);
      if (fits()) {
        folderIndex++;
        progressed = true;
      } else {
        keptFolders.pop();
        folderIndex = orderedFolders.length;
      }
    }
    if (!progressed) break;
  }
  return {
    directory,
    projects: keptProjects,
    folders: keptFolders,
    generation,
    truncated
  };
}

function assertStateGeneration(state: ProjectState, generation: number): void {
  const selection = state.selection;
  if (!selection) throw codedError('invalid_response', 'The project state is missing workspace selection.');
  if (selection.directory === null) throw selectionRequiredError();
  if (selection.generation !== generation) throw staleSelectionError();
}

function mainFilesPage(state: ProjectState, offset: number): ListMainFilesResult {
  const selection = state.selection;
  if (!selection) throw selectionRequiredError();
  const fallback = !selection.projects.length && !!state.fallbackFiles;
  if (!fallback && selection.directory === null && selection.projects.length) throw selectionRequiredError();
  // Use the full workspace anchors, before the panel projection can truncate them.
  const prefix = !selection.directory || selection.directory === '.' ? '' : `${selection.directory}/`;
  const nested = selection.projects
    .filter(dir => dir !== selection.directory && dir.startsWith(prefix))
    .map(dir => dir.slice(prefix.length));
  const paths = new Set<string>();
  const filesToList = fallback ? state.fallbackFiles! : state.sourceFiles;
  for (const file of filesToList) {
    if (!file.toLowerCase().endsWith('.tex') || !isSafeRelativePath(file)) continue;
    try {
      // Never normalize a malformed remote entry into a different, guessed path.
      if (validateRemoteTargetFile(file) !== file) continue;
    } catch {
      continue;
    }
    if (!nested.some(dir => file === dir || file.startsWith(`${dir}/`))) paths.add(file);
  }
  const sorted = [...paths].sort();
  if (offset > sorted.length) throw codedError('invalid_params', 'Invalid main file offset.');
  const files: string[] = [];
  // Reserve the largest possible cursor, and count JSON escaping as well as UTF-8 bytes.
  let bytes = Buffer.byteLength(JSON.stringify({ files, nextOffset: Number.MAX_SAFE_INTEGER }));
  for (const file of sorted.slice(offset, offset + MAX_SELECTION_ENTRIES)) {
    bytes += Buffer.byteLength(JSON.stringify(file)) + (files.length ? 1 : 0);
    if (bytes > MAX_SELECTION_BYTES) break;
    files.push(file);
  }
  const next = offset + files.length;
  return {
    files,
    nextOffset: next < sorted.length ? next : null,
    ...(fallback ? { workspaceRelative: true } : {})
  };
}

function localBackend(
  ws: ResolvedLocalWorkspace,
  session: WorkspaceSession,
  binding: number,
  ensureCurrent: () => void,
  ensureAnchored: () => void
): WorkspaceBackend {
  const key = localKey(ws.root);
  const requireCurrent = (): ProjectSession => {
    const current = session.current;
    if (!current) throw selectionRequiredError();
    return current;
  };
  const requireSelectedGeneration = (): number => {
    const selection = session.getSelection();
    if (selection.directory === null) throw selectionRequiredError();
    return selection.generation;
  };
  const observe = (state: ProjectState): SelectionObservation =>
    observeSelection(ws.workspaceId, 'local', key, state.selection);
  const checkGeneration = (expected: number): void => {
    ensureAnchored();
    if (requireSelectedGeneration() !== expected) throw staleSelectionError();
    if (!session.current) throw selectionRequiredError();
  };
  const backend: WorkspaceBackend = {
    kind: 'local',
    workspaceId: ws.workspaceId,
    name: ws.name,
    binding,
    ensureCurrent,
    async getState() {
      ensureCurrent();
      const state = session.getState();
      observe(state);
      return state;
    },
    async refresh() {
      ensureAnchored();
      await session.refreshDerived();
      ensureAnchored();
      const state = session.getState();
      observe(state);
      return state;
    },
    async selectProject(directory, generation) {
      ensureAnchored();
      let state: ProjectState;
      try {
        state = await session.selectProject(directory, generation);
      } catch (err) {
        if ((err as { code?: string })?.code === 'conflict') throw staleSelectionError();
        throw err;
      }
      ensureAnchored();
      observe(state);
      return state;
    },
    async verifyGeneration(generation) {
      ensureCurrent();
      checkGeneration(generation);
    },
    async updateConfig(patch, generation) {
      ensureCurrent();
      checkGeneration(generation);
      const current = requireCurrent();
      await current.updateConfig(patch);
      ensureAnchored();
      if (session.getSelection().generation !== generation) throw staleSelectionError();
      return session.getState();
    },
    async compile(origin, generation) {
      ensureCurrent();
      checkGeneration(generation);
      const current = requireCurrent();
      current.enqueueCompile(origin);
      ensureAnchored();
      if (session.getSelection().generation !== generation) throw staleSelectionError();
      return session.getState();
    },
    async stop(generation) {
      ensureCurrent();
      checkGeneration(generation);
      const current = requireCurrent();
      current.stopCompile();
      ensureAnchored();
      if (session.getSelection().generation !== generation) throw staleSelectionError();
      return session.getState();
    },
    async wordCount(file, refresh, generation) {
      ensureCurrent();
      checkGeneration(generation);
      const current = requireCurrent();
      let entry = counters.get(current);
      if (!entry || entry.binding !== binding) {
        entry = { binding, counter: new ProjectWordCounter(current) };
        counters.set(current, entry);
      }
      const report = await entry.counter.count(file, refresh);
      ensureAnchored();
      if (session.getSelection().generation !== generation) throw staleSelectionError();
      return report;
    },
    async locateByFingerprint(fingerprint) {
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      const matches = await identifyByFingerprint(current, fingerprint);
      ensureAnchored();
      if (session.getSelection().generation !== expected) throw staleSelectionError();
      return matches;
    },
    async forwardSync(input) {
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      try {
        checkSyncRevision(current, input.rev);
        const hit = await current.forwardSync(input.file, input.line, input.column);
        checkSyncRevision(current, input.rev);
        ensureAnchored();
        if (session.getSelection().generation !== expected) throw staleSelectionError();
        return hit;
      } catch (err) {
        const code = (err as { code?: string })?.code ?? 'sync_failed';
        throw codedError(code, errorText(err));
      }
    },
    async reverseSync(input) {
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      try {
        checkSyncRevision(current, input.rev);
        const hit = await current.reverseSync(input.page, input.x, input.y);
        if (hit) checkSyncRevision(current, input.rev);
        ensureAnchored();
        if (session.getSelection().generation !== expected) throw staleSelectionError();
        return hit;
      } catch (err) {
        const code = (err as { code?: string })?.code ?? 'sync_failed';
        throw codedError(code, errorText(err));
      }
    },
    async readPdfChunk(rev, offset, length) {
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      const pdf = current.getPdfInfo();
      if (!pdf) throw codedError('no_pdf', 'This project has no successfully compiled PDF yet.');
      if (pdf.rev !== rev) {
        throw codedError('stale_revision', 'The PDF revision has changed; refresh the preview.');
      }
      const range = await current.readRevisionRange(rev, offset, length);
      if (!range) throw codedError('not_found', 'That PDF revision does not exist or is incomplete.');
      ensureAnchored();
      if (session.getSelection().generation !== expected) throw staleSelectionError();
      return {
        rev,
        offset: range.offset,
        size: range.size,
        length: range.bytes.length,
        base64: range.bytes.toString('base64')
      };
    },
    async resolveTargetFile(raw) {
      if (raw === null || raw === undefined) return null;
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      const file = await resolveLocalTargetFile(current, raw);
      ensureAnchored();
      if (session.getSelection().generation !== expected) throw staleSelectionError();
      return file;
    },
    async workspacePath(file, generation, rev) {
      ensureAnchored();
      const state = session.getState();
      if (observe(state) === 'stale') throw staleSelectionError();
      const selection = state.selection;
      if (!selection || selection.directory === null) throw selectionRequiredError();
      if (generation !== undefined && selection.generation !== generation) throw staleSelectionError();
      if (rev !== undefined && state.pdf?.rev !== rev)
        throw codedError('stale_revision', 'The PDF revision has changed.');
      ensureCurrent();
      return joinWorkspacePath(selection.directory, file);
    }
  };
  return backend;
}

function remoteBackend(lookup: RemoteConnectionLookup): WorkspaceBackend {
  const workspaceId = lookup.workspaceId;
  const key = remoteKey(lookup.connectionId);
  const binding = bindWorkspace(workspaceId, 'remote', key);
  const ensureAnchored = (): void => {
    const current = bindings.get(workspaceId);
    if (
      !current ||
      current.kind !== 'remote' ||
      current.key !== key ||
      !remoteConnections?.isCurrent(workspaceId, lookup.connectionId)
    ) {
      throw withWorkspaceId(
        codedError('cancelled', 'The remote connection changed. Reconnect and try again.'),
        workspaceId
      );
    }
  };
  const ensureCurrent = (): void => {
    const current = bindings.get(workspaceId);
    const connected = remoteConnections?.isCurrent(workspaceId, lookup.connectionId);
    if (!current || current.kind !== 'remote' || current.key !== key || !connected) {
      throw withWorkspaceId(
        codedError('cancelled', 'The remote connection changed. Reconnect and try again.'),
        workspaceId
      );
    }
    if (current.generation !== binding) {
      throw withWorkspaceId(staleSelectionError(), workspaceId);
    }
  };
  const mapRemoteError = (err: unknown): never => {
    if (err instanceof RemoteProjectError) {
      if (isFatalRemoteConnectionCode(err.code)) {
        remoteConnections?.reportFatalRequestError(workspaceId, lookup.connectionId, err.code);
      }
      throw withWorkspaceId(sanitizeRemoteRequestError(err), workspaceId);
    }
    throw err;
  };
  const call = async <T>(action: () => Promise<T>): Promise<T> => {
    try {
      const result = await action();
      ensureCurrent();
      return result;
    } catch (err) {
      return mapRemoteError(err);
    }
  };
  const callAnchored = async <T>(action: () => Promise<T>): Promise<T> => {
    try {
      const result = await action();
      ensureAnchored();
      return result;
    } catch (err) {
      return mapRemoteError(err);
    }
  };
  const observe = (state: ProjectState): SelectionObservation =>
    observeSelection(workspaceId, 'remote', key, state.selection);
  /**
   * Reads authoritative server state while discarding delayed responses whose selection is
   * older than the one already observed (for example an initial GET finishing after selection).
   */
  const latestState = async (fetch: () => Promise<ProjectState>): Promise<ProjectState> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const state = await fetch();
      if (observe(state) !== 'stale') return state;
    }
    throw withWorkspaceId(staleSelectionError(), workspaceId);
  };
  return {
    kind: 'remote',
    workspaceId,
    name: lookup.identity.projectName,
    binding,
    ensureCurrent,
    async getState() {
      return callAnchored(() => latestState(() => lookup.client.getState()));
    },
    async refresh() {
      return callAnchored(async () => {
        const state = await lookup.client.refresh();
        if (observe(state) !== 'stale') return state;
        return latestState(() => lookup.client.getState());
      });
    },
    async selectProject(directory, generation) {
      ensureAnchored();
      try {
        let state = await lookup.client.selectProject(directory, generation);
        ensureAnchored();
        if (observe(state) === 'stale') state = await latestState(() => lookup.client.getState());
        return state;
      } catch (err) {
        return mapRemoteError(err);
      }
    },
    async verifyGeneration(generation) {
      ensureCurrent();
      const current = bindings.get(workspaceId);
      const observed = current?.selectionKey ? parseSelectionKey(current.selectionKey) : null;
      if (!observed) throw withWorkspaceId(selectionRequiredError(), workspaceId);
      if (observed.directory === null) throw withWorkspaceId(selectionRequiredError(), workspaceId);
      if (observed.generation !== generation) throw withWorkspaceId(staleSelectionError(), workspaceId);
    },
    updateConfig: (patch, generation) =>
      call(async () => (await lookup.client.updateConfig(patch, generation)).state),
    compile: (_origin, generation) => call(() => lookup.client.compile(generation)),
    stop: generation => call(() => lookup.client.stopCompile(generation)),
    wordCount: (file, refresh, generation) => call(() => lookup.client.wordCount(file, refresh, generation)),
    locateByFingerprint: fingerprint => call(() => lookup.client.locateByFingerprint(fingerprint)),
    forwardSync: input => {
      if (typeof input.rev !== 'string') {
        throw withWorkspaceId(
          codedError('invalid_params', 'A PDF revision is required for remote SyncTeX.'),
          workspaceId
        );
      }
      return call(() =>
        lookup.client.forwardSync({
          rev: input.rev as string,
          file: input.file,
          line: input.line,
          column: input.column
        })
      );
    },
    reverseSync: input => {
      if (typeof input.rev !== 'string') {
        throw withWorkspaceId(
          codedError('invalid_params', 'A PDF revision is required for remote SyncTeX.'),
          workspaceId
        );
      }
      return call(() =>
        lookup.client.reverseSync({
          rev: input.rev as string,
          page: input.page,
          x: input.x,
          y: input.y
        })
      );
    },
    readPdfChunk: (rev, offset, length) => call(() => lookup.client.readPdfChunk(rev, offset, length)),
    async resolveTargetFile(raw) {
      ensureCurrent();
      const file = validateRemoteTargetFile(raw);
      ensureCurrent();
      return file;
    },
    async workspacePath(file, generation, rev) {
      const state = await callAnchored(() => latestState(() => lookup.client.getState()));
      const selection = state.selection;
      if (!selection) {
        throw withWorkspaceId(
          codedError('invalid_response', 'The remote project state is missing workspace selection.'),
          workspaceId
        );
      }
      if (selection.directory === null) throw withWorkspaceId(selectionRequiredError(), workspaceId);
      if (rev !== undefined && state.pdf?.rev !== rev)
        throw codedError('stale_revision', 'The PDF revision has changed.');
      if (generation !== undefined && selection.generation !== generation) {
        throw withWorkspaceId(staleSelectionError(), workspaceId);
      }
      ensureCurrent();
      return joinWorkspacePath(selection.directory, file);
    }
  };
}

async function getLocalBackend(orca: WorkerOrca, ws: ResolvedLocalWorkspace): Promise<WorkspaceBackend> {
  const key = localKey(ws.root);
  let session = sessions.get(ws.root);
  if (!session) {
    let opening = sessionOpens.get(ws.root);
    if (!opening) {
      const owners = new Set<string>();
      const ready = (async () => {
        try {
          const created = await WorkspaceSession.open({ root: ws.root, stateDir: stateDir() });
          if (!owners.size || activeOrca !== orca) {
            await created.close();
            throw codedError('cancelled', 'Workspace closed during startup.');
          }
          sessions.set(ws.root, created);
          sessionWorkspaceIds.set(created, new Set<string>());
          created.on('state', state => {
            const root = created.rootReal;
            for (const id of sessionWorkspaceIds.get(created) ?? []) {
              const current = bindings.get(id);
              if (!current || current.kind !== 'local' || current.key !== localKey(root)) continue;
              const observation = observeSelection(id, 'local', localKey(root), state.selection);
              if (observation === 'stale' || observation === 'ignored') continue;
              let pluginState: PluginState;
              try {
                pluginState = toPluginState(state, id);
                panelStates.set(id, pluginState);
              } catch {
                panelStates.delete(id);
                continue;
              }
              post('texpane.stateChanged', { workspaceId: id, state: pluginState });
            }
          });
          return created;
        } finally {
          if (sessionOpens.get(ws.root) === opening) sessionOpens.delete(ws.root);
        }
      })();
      opening = { ready, owners };
      sessionOpens.set(ws.root, opening);
    }
    opening.owners.add(ws.workspaceId);
    session = await opening.ready;
    if (!opening.owners.has(ws.workspaceId)) throw codedError('cancelled', 'Workspace closed during startup.');
  }
  const binding = bindWorkspace(ws.workspaceId, 'local', key);
  observeSelection(ws.workspaceId, 'local', key, session.getSelection());
  const generation = bindings.get(ws.workspaceId)?.generation ?? binding;
  const ensureCurrent = (): void => {
    const current = bindings.get(ws.workspaceId);
    if (!current || current.kind !== 'local' || current.key !== key) {
      throw codedError('cancelled', 'The workspace binding changed. Try again.');
    }
    if (current.generation !== generation) throw staleSelectionError();
  };
  const ensureAnchored = (): void => {
    const current = bindings.get(ws.workspaceId);
    if (!current || current.kind !== 'local' || current.key !== key) {
      throw codedError('cancelled', 'The workspace binding changed. Try again.');
    }
  };
  let ids = sessionWorkspaceIds.get(session);
  if (!ids) {
    ids = new Set<string>();
    sessionWorkspaceIds.set(session, ids);
  }
  ids.add(ws.workspaceId);
  return localBackend(ws, session, generation, ensureCurrent, ensureAnchored);
}

/**
 * Single dispatch from a panel/editor request to either a local ProjectSession or a verified
 * remote client. Explicit pinned remote requests validate the connection target before use;
 * unlisted focused sessions keep working through their pinned connection record.
 */
async function resolveBackend(orca: WorkerOrca, requested?: string | null): Promise<WorkspaceBackend> {
  const connections = remoteConnections;
  if (requested != null && connections) {
    const used = await connections.use(requested);
    if (used) {
      if (used.status === 'active') return remoteBackend(used.lookup);
      throw remoteRequestError(used.code, requested);
    }
  }
  let resolved;
  try {
    resolved = await resolveWorkspace(orca, requested);
  } catch (err) {
    if (
      err instanceof WorkspaceResolutionError &&
      err.code === 'workspace_unlisted' &&
      requested == null &&
      err.workspaceId &&
      connections
    ) {
      const used = await connections.use(err.workspaceId);
      if (used) {
        if (used.status === 'active') return remoteBackend(used.lookup);
        throw remoteRequestError(used.code, err.workspaceId);
      }
    }
    throw err;
  }
  if (resolved.kind === 'local') {
    connections?.forgetWorkspace(resolved.workspaceId);
    return getLocalBackend(orca, resolved);
  }
  if (connections) {
    const used = await connections.use(resolved.workspaceId);
    if (used) {
      if (used.status === 'active') return remoteBackend(used.lookup);
      throw remoteRequestError(used.code, resolved.workspaceId);
    }
  }
  throw remoteRequestError('remote_not_connected', resolved.workspaceId);
}

function pluginSelectionFor(workspaceId: string, selection: ProjectSelection | undefined): ProjectSelection {
  const binding = bindings.get(workspaceId);
  if (!binding || binding.exposedGeneration === null) {
    throw codedError('invalid_response', 'The project selection has not been observed yet.');
  }
  const key = selectionKeyOf(selection);
  if (key !== null && binding.selectionKey !== key) throw staleSelectionError();
  return toPluginSelection(selection, binding.exposedGeneration);
}

function toPluginState(state: ProjectState, workspaceId: string): PluginState {
  // Stay well under the 256 KiB worker post budget and never send raw roots, logs,
  // file trees or tool-probed service metadata to the panel/editor.
  const { logTail: _logTail, ...compile } = state.compile;
  return {
    trusted: state.trusted,
    config: { ...state.config },
    ...(state.fallbackFiles?.length && !state.selection?.projects.length ? { hasFallbackFiles: true } : {}),
    ...(state.wordSourceRevision !== undefined ? { wordSourceRevision: state.wordSourceRevision } : {}),
    mainFiles: state.mainFiles.slice(0, 50).map(candidate => ({ ...candidate })),
    mainFile: state.mainFile,
    outline: state.outline.slice(0, 400).map(item => ({ ...item })),
    compile: {
      ...compile,
      diagnostics: state.compile.diagnostics.slice(0, 120).map(diagnostic => ({ ...diagnostic })),
      lastSuccess: state.compile.lastSuccess ? { ...state.compile.lastSuccess } : null
    },
    pdf: state.pdf ? { ...state.pdf } : null,
    selection: pluginSelectionFor(workspaceId, state.selection)
  };
}

// Only relay bounded layout numbers between editor frames. Never forward the
// caller's object, arbitrary extra fields, or positions for a different PDF.
function readPreview(value: PreviewPosition | undefined, rev: string | undefined): PreviewPosition | undefined {
  if (!value || !rev || value.rev !== rev || rev.length > 64 || !value.viewport?.anchor) return;
  const { split } = value;
  const {
    zoom,
    zoomMode,
    scrollLeft,
    anchor: { page, fraction }
  } = value.viewport;
  if (
    ![split, zoom, scrollLeft, page, fraction].every(Number.isFinite) ||
    split < 22 ||
    split > 78 ||
    zoom < 0.2 ||
    zoom > 5 ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 1_000_000 ||
    Math.abs(fraction) > 10 ||
    Math.abs(scrollLeft) > 1e7 ||
    (zoomMode !== 'fit' && zoomMode !== 'custom')
  )
    return;
  return { rev, split, viewport: { zoom, zoomMode, scrollLeft, anchor: { page, fraction } } };
}

function prunePending(workspaceId: string): PendingGoto[] {
  const list = pendingGotos.get(workspaceId) ?? [];
  const cutoff = Date.now() - PENDING_GOTO_TTL_MS;
  const fresh = list.filter(entry => entry.at >= cutoff);
  if (fresh.length === 0) pendingGotos.delete(workspaceId);
  else pendingGotos.set(workspaceId, fresh);
  return fresh;
}

function enqueuePending(workspaceId: string, target: GotoTarget): void {
  const list = prunePending(workspaceId).filter(entry => entry.target.file !== target.file);
  list.push({ target, at: Date.now() });
  pendingGotos.set(workspaceId, list.slice(-MAX_PENDING_GOTOS));
}

function takePendingForPath(workspaceId: string, filePath: string | null, jumpId?: number): GotoTarget | null {
  if (filePath === null) return null;
  const list = prunePending(workspaceId);
  let index = list.findIndex(entry => entry.target.file === filePath);
  if (index < 0) index = list.findIndex(entry => entry.target.file === null);
  if (index < 0 || (jumpId !== undefined && list[index]?.target.jumpId !== jumpId)) return null;
  const [entry] = list.splice(index, 1);
  if (list.length === 0) pendingGotos.delete(workspaceId);
  else pendingGotos.set(workspaceId, list);
  return entry?.target ?? null;
}

function manualOpenMessage(file: string): string {
  return `Orca did not open "${file}" in the TeXPane editor. Open that file in the workspace manually to follow the jump.`;
}

/** Validates a local path inside the selected child project before it reaches editor.open. */
async function resolveLocalTargetFile(session: ProjectSession, raw: unknown): Promise<string | null> {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024) {
    throw codedError('invalid_params', 'Invalid file path.');
  }
  let resolved;
  try {
    resolved = await resolveAllowedProjectPath(session.rootReal, raw);
  } catch (err) {
    const code = err instanceof PathError ? err.code : 'invalid_path';
    throw codedError(code, `Cannot access the project file: ${errorText(err)}`);
  }
  if (!resolved.rel.toLowerCase().endsWith('.tex')) {
    throw codedError('not_allowed', 'The custom editor can only open editable .tex source files.');
  }
  return resolved.rel;
}

/**
 * Finds saved .tex files whose normalized content matches the bounded editor fingerprint.
 * The session's hash index narrows the search to candidate paths; every candidate is then
 * revalidated against the file currently on disk so stale index entries are dropped and live
 * edits decide the result. Zero matches means "not on disk"; more than one is ambiguous and
 * must never be resolved by guessing.
 */
async function identifyByFingerprint(
  session: ProjectSession,
  fingerprint: EditorInitInput['fingerprint']
): Promise<string[]> {
  const matches: string[] = [];
  const seen = new Set<string>();
  for (const file of session.findTexCandidates(fingerprint.hash)) {
    if (!file.toLowerCase().endsWith('.tex') || seen.has(file)) continue;
    seen.add(file);
    try {
      const fc = await session.readFile(file);
      const normalized = normalizeEditorText(fc.content);
      if (candidateMatchesFingerprint(normalized, fingerprint)) matches.push(file);
    } catch {
      /* skip candidates that became unreadable or vanished after indexing */
    }
  }
  return matches;
}

function normalizeTarget(input: GotoTarget): GotoTarget {
  const line = Number.isInteger(input?.line) && (input.line as number) > 0 ? (input.line as number) : 1;
  const column =
    typeof input?.column === 'number' && Number.isFinite(input.column)
      ? Math.max(0, Math.trunc(input.column))
      : null;
  return { file: input?.file ?? null, line, column };
}

// Source locations and page coordinates must describe the same PDF revision.
function checkSyncRevision(session: ProjectSession, rev: string | undefined): void {
  if (rev !== undefined && session.getPdfInfo()?.rev !== rev) {
    throw codedError('stale_revision', 'The PDF has been updated; locate again.');
  }
}

function editorInitUnavailable(
  err: unknown,
  requested: string | null,
  fallbackWorkspaceId?: string
): EditorInitResult {
  const failure = err as { code?: string; workspaceId?: string };
  const code = failure?.code ?? 'workspace_unavailable';
  const workspaceId = failure?.workspaceId ?? fallbackWorkspaceId ?? requested ?? null;
  return {
    path: null,
    match: 'unavailable',
    ...(workspaceId && remoteConnections?.isConnected(workspaceId) ? { remoteConnected: true } : {}),
    ambiguous: [],
    mainFile: null,
    workspace: null,
    workspaceId,
    local: false,
    pendingGoto: null,
    selection: null,
    error: errorText(err),
    code
  };
}

export default function activate(orca: WorkerOrca): void {
  stopObservingWorkspaces();
  activeOrca = orca;
  remoteConnections?.closeAll(true);
  for (const [workspaceId, binding] of bindings) {
    if (binding.kind !== 'remote') continue;
    bindings.delete(workspaceId);
    pendingGotos.delete(workspaceId);
    lastEditorPath.delete(workspaceId);
    editorLocations.delete(workspaceId);
  }
  // A status bar contribution lets Orca keep the worker alive while the sidebar is closed.
  // Show only the session count, never host names, workspace paths or credentials.
  let lastCount: number | undefined;
  const showConnections = () => {
    const count = connections.activeCount();
    if (count === lastCount) return;
    lastCount = count;
    void orca.host
      .call('statusBar.update', {
        id: 'texpane-ssh',
        visible: count > 0,
        text: `TeXPane SSH · ${count}`
      })
      .catch(() => {
        if (lastCount === count) lastCount = undefined;
      });
  };
  const connections = new RemoteConnectionManager(
    orca,
    {
      onConnectionChanged: (workspaceId, connected, connectionId) => {
        if (remoteConnections !== connections) return;
        showConnections();
        if (connected && connectionId !== undefined) {
          bindWorkspace(workspaceId, 'remote', remoteKey(connectionId));
        } else {
          clearRemoteBinding(workspaceId);
        }
        post('texpane.remoteChanged', { workspaceId, connected });
      },
      onStateSkipped: (workspaceId, connectionId) => {
        if (bindings.get(workspaceId)?.key === remoteKey(connectionId)) panelStates.delete(workspaceId);
      },
      onState: (workspaceId, connectionId, state) => {
        const key = remoteKey(connectionId);
        const binding = bindings.get(workspaceId);
        if (!binding || binding.kind !== 'remote' || binding.key !== key) return;
        const observation = observeSelection(workspaceId, 'remote', key, state.selection);
        if (observation === 'stale' || observation === 'ignored') return;
        let pluginState: PluginState;
        try {
          pluginState = toPluginState(state, workspaceId);
          panelStates.set(workspaceId, pluginState);
        } catch {
          panelStates.delete(workspaceId);
          return;
        }
        post('texpane.stateChanged', { workspaceId, state: pluginState });
      }
    },
    {
      managed: {
        cli: createOrcaCliRunner({ executable: resolveOrcaCliExecutable() }),
        assets: getManagedAssets
      }
    }
  );
  remoteConnections = connections;
  showConnections();
  // Opt-in development measurements. Never log workspace ids, host names or file data.
  const tracing = process.env.TEXPANE_TRACE_FOCUS === '1';
  let focusAt = 0;
  let focusSequence = 0;
  workspaceSubscriptions.push(
    orca.events.on('workspace.changed', ({ context }) => {
      const id = context?.workspaceId;
      // A null context is also sent during window transitions. It proves no change of target.
      if (!id || id === focusedId) return;
      focusedId = id;
      if (tracing) {
        focusAt = performance.now();
        console.log(`[texpane.focus] event=${++focusSequence} at=${Date.now()}`);
      }
      connections.noteFocus(id, true);
    }),
    orca.events.on('workspace.removed', ({ workspaceId, workspaceListId }) => {
      const id = workspaceListId ?? workspaceId;
      if (!id) return;
      if (id === focusedId) focusedId = null;
      connections.forgetWorkspace(id);
      bindings.delete(id);
      clearWorkspaceCaches(id);
      detachLocalWorkspace(id);
    })
  );

  orca.panels.handle(
    'texpane.remoteStatus',
    async (input: PanelStatusRequest, context: PanelRequestContext): Promise<PanelStatus> => {
      const panelId = requireRemotePanel(context);
      // Remounting a native panel must not repeat the focused workspace lookup.
      // Only reuse the exact local row classified by this status request.
      const requested = requestedWorkspaceId(input);
      const started = tracing ? performance.now() : 0;
      const sequence = focusSequence;
      const sinceEvent = focusAt ? Math.round(started - focusAt) : null;
      let resolvedAt = started;
      let local: ResolvedLocalWorkspace | undefined;
      let focus: string | undefined;
      const status = await connections.status(panelId, requested, (id, row) => {
        focus = id;
        local = row;
        if (tracing) resolvedAt = performance.now();
      });
      const validatedAt = tracing ? performance.now() : 0;
      const trace = (source: string) => {
        if (!tracing) return;
        console.log(
          '[texpane.focus]',
          JSON.stringify({
            event: sequence,
            sinceEvent,
            target: status.target,
            source,
            inventory: Math.round(resolvedAt - started),
            validation: Math.round(validatedAt - resolvedAt),
            state: Math.round(performance.now() - validatedAt)
          })
        );
      };
      if (input?.includeLocalState !== true || requested != null || !focus || status.target === 'none') {
        trace('status');
        return status;
      }
      // Use the exact target of this read, even for a disconnected SSH session.
      // Do not attach this panel metadata to connection replies or control tokens.
      const snapshot = { ...status, focusedWorkspaceId: focus };
      if (status.target === 'remote' && bindings.get(focus)?.kind === 'local') {
        bindings.delete(focus);
        clearWorkspaceCaches(focus);
        detachLocalWorkspace(focus);
      }
      if (status.target === 'remote' && status.phase === 'connected') {
        // status() already verified this exact target. Read through that connection, never
        // re-resolve an unpinned workspace between status and the panel's first render.
        const lookup = connections.lookup(focus);
        if (lookup) {
          try {
            const backend = remoteBackend(lookup);
            // Only a verified stream can seed the remote cache. A missed event,
            // disconnect or selection change forces a fresh authoritative read.
            const streamed = panelStates.get(focus);
            if (streamed) {
              backend.ensureCurrent();
              trace('stream');
              return { ...snapshot, remoteState: withLocation(backend, streamed) };
            }
            const remoteState = await panelState(backend);
            backend.ensureCurrent();
            trace('fetch');
            return { ...snapshot, remoteState };
          } catch {
            // Fall back to the regular read/retry path with the confirmed workspace ID.
          }
        }
        trace('fallback');
        return snapshot;
      }
      if (!local || status.target !== 'local') {
        trace('status');
        return snapshot;
      }
      try {
        const workspace = await canonicalizeLocalWorkspace(local);
        const backend = await getLocalBackend(orca, workspace);
        backend.ensureCurrent();
        let state = panelStates.get(focus);
        const cached = !!state;
        if (!state) {
          state = toPluginState(await backend.getState(), focus);
          backend.ensureCurrent();
          panelStates.set(focus, state);
        }
        trace(cached ? 'cache' : 'session');
        return { ...snapshot, localState: withLocation(backend, state) };
      } catch {
        // Preserve the normal getState retry and error handling on transient failures.
        trace('fallback');
        return snapshot;
      }
    }
  );

  orca.panels.handle(
    'texpane.remoteDisconnect',
    async (input: RemoteDisconnectInput, context: PanelRequestContext): Promise<RemoteConnectionStatus> => {
      const panelId = requireRemotePanel(context);
      return connections.disconnect(panelId, {
        requested: requestedWorkspaceId(input),
        targetToken: input?.targetToken
      });
    }
  );

  orca.panels.handle(
    'texpane.managedDiscover',
    async (input: ManagedDiscoverInput, context: PanelRequestContext): Promise<ManagedDiscoveryResult> => {
      const panelId = requireRemotePanel(context);
      return connections.managedDiscover(
        panelId,
        { targetToken: input?.targetToken, choiceToken: input?.choiceToken },
        context?.signal
      );
    }
  );

  orca.panels.handle(
    'texpane.managedConnect',
    async (input: ManagedConnectInput, context: PanelRequestContext): Promise<RemoteConnectionStatus> => {
      const panelId = requireRemotePanel(context);
      return connections.managedConnect(panelId, input, context?.signal);
    }
  );

  orca.panels.handle(
    'texpane.listMainFiles',
    async (input: ListMainFilesInput, context: PanelRequestContext): Promise<ListMainFilesResult> => {
      requireRemotePanel(context);
      const workspaceId = requestedWorkspaceId(input);
      if (!workspaceId) throw codedError('invalid_params', 'A workspace identifier is required.');
      const exposedGeneration = parseGeneration(input?.generation);
      const offset = input.offset;
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw codedError('invalid_params', 'Invalid main file offset.');
      }
      const backend = await resolveBackend(orca, null);
      if (backend.workspaceId !== workspaceId) throw staleSelectionError();
      const generation = translateSelectionGeneration(backend, exposedGeneration, true);
      backend.ensureCurrent();
      const state = await backend.getState();
      backend.ensureCurrent();
      if (state.selection?.generation !== generation) throw staleSelectionError();
      const focused = await orca.host.call('workspace.readContext');
      backend.ensureCurrent();
      if (focused?.workspaceId !== workspaceId) throw staleSelectionError();
      return mainFilesPage(state, offset);
    }
  );

  orca.panels.handle(
    'texpane.selectProject',
    async (input: SelectProjectInput, context: PanelRequestContext): Promise<PluginState> => {
      requireRemotePanel(context);
      const workspaceId = requestedWorkspaceId(input);
      if (!workspaceId) throw codedError('invalid_params', 'A workspace identifier is required.');
      if (!isSelectionDirectory(input?.directory)) {
        throw codedError('invalid_params', 'Invalid project directory.');
      }
      const exposedGeneration = parseGeneration(input?.generation);
      // Panel selection follows the actual focused host workspace, not merely a listed id.
      const backend = await resolveBackend(orca, null);
      if (backend.workspaceId !== workspaceId) {
        throw codedError('stale_selection', 'The focused workspace changed. Refresh and try again.');
      }
      const generation = translateSelectionGeneration(backend, exposedGeneration, true);
      const before = bindings.get(backend.workspaceId)?.selectionKey ?? null;
      const main = input.main;
      if (main !== undefined) {
        if (
          typeof main !== 'string' ||
          main.includes('/') ||
          !isSafeRelativePath(main) ||
          !main.toLowerCase().endsWith('.tex')
        )
          throw codedError('invalid_params', 'Invalid main file.');
        const prior = await backend.getState();
        backend.ensureCurrent();
        const file = input.directory === '.' ? main : `${input.directory}/${main}`;
        if (
          prior.selection?.generation !== generation ||
          prior.selection.projects.length ||
          !prior.fallbackFiles?.includes(file)
        )
          throw staleSelectionError();
      }
      let state = await backend.selectProject(input.directory, generation);
      if (main !== undefined) {
        const selected = state.selection;
        if (!selected || selected.directory !== input.directory || !state.sourceFiles.includes(main))
          throw staleSelectionError();
        // Selecting a directory replaces the backend generation. Recheck focus and the
        // worker generation before writing a main file, without changing compilation trust.
        const exposed = pluginSelectionFor(workspaceId, selected).generation;
        const current = await resolveBackend(orca, null);
        if (current.workspaceId !== workspaceId) throw staleSelectionError();
        const expected = translateSelectionGeneration(current, exposed);
        state = await current.updateConfig({ main }, expected);
        current.ensureCurrent();
        assertStateGeneration(state, expected);
      }
      const result = toPluginState(state, backend.workspaceId);
      const after = bindings.get(backend.workspaceId)?.selectionKey ?? null;
      if (after !== null && before !== after) {
        post('texpane.stateChanged', { workspaceId: backend.workspaceId, state: result });
      }
      return result;
    }
  );

  async function panelState(backend: WorkspaceBackend): Promise<StateWithEditorLocation> {
    return withLocation(backend, toPluginState(await backend.getState(), backend.workspaceId));
  }

  function withLocation(backend: WorkspaceBackend, state: PluginState): StateWithEditorLocation {
    const result = { ...state, workspaceId: backend.workspaceId };
    const stored = editorLocations.get(backend.workspaceId);
    if (!stored || stored.binding !== backend.binding) return result;
    return { ...result, editorLocation: { file: stored.file, line: stored.line } };
  }

  orca.panels.handle('texpane.getState', async (input: WorkspaceRequest): Promise<StateWithEditorLocation> => {
    return panelState(await resolveBackend(orca, requestedWorkspaceId(input)));
  });

  orca.panels.handle('texpane.wordCount', async (input: WordCountInput): Promise<WordReport> => {
    const requested = requestedWorkspaceId(input);
    if (!requested || !['project', 'file', 'selection'].includes(input.scope)) {
      throw codedError('invalid_params', 'Select a valid workspace and word count scope.');
    }
    const exposedGeneration = parseGeneration(input?.generation);
    const backend = await resolveBackend(orca, requested);
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    await backend.verifyGeneration(generation);
    const active = editorLocations.get(backend.workspaceId);
    const current = active && active.binding === backend.binding ? active : undefined;
    if (input.scope !== 'project' && !current) {
      throw codedError('unbound_document', 'Open a recognized source file in TeXPane first.');
    }
    if (input.scope === 'selection') {
      if (current?.selectionId && !current.selection) {
        await requestSelection(backend.workspaceId, current);
        backend.ensureCurrent();
        if (editorLocations.get(backend.workspaceId) !== current)
          throw codedError('no_selection', 'The selection changed.');
      }
      if (!current?.selection) {
        if (current?.selectionTooLarge) {
          throw codedError(
            'selection_too_large',
            'The selection is too large to count. Select a smaller range or count the current file.'
          );
        }
        throw codedError('no_selection', 'Select some text in the source editor first.');
      }
      return { stats: current.selection, sections: [], notices: [] };
    }
    const report = await backend.wordCount(
      input.scope === 'file' ? current?.file : undefined,
      input.refresh === true,
      generation
    );
    backend.ensureCurrent();
    return report;
  });

  orca.panels.handle('texpane.refresh', async (input: WorkspaceRequest): Promise<PluginState> => {
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const state = await backend.refresh();
    return toPluginState(state, backend.workspaceId);
  });

  orca.panels.handle('texpane.updateConfig', async (patch: ConfigPatchInput): Promise<PluginState> => {
    const exposedGeneration = parseGeneration(patch?.generation);
    const backend = await resolveBackend(orca, requestedWorkspaceId(patch));
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    const { workspaceId: _ignored, generation: _generation, ...configPatch } = (patch ?? {}) as ConfigPatchInput;
    const state = await backend.updateConfig(configPatch as ProjectConfigPatch, generation);
    assertStateGeneration(state, generation);
    backend.ensureCurrent();
    return toPluginState(state, backend.workspaceId);
  });

  orca.panels.handle('texpane.compile', async (input: CompileControlInput): Promise<PluginState> => {
    const origin = compileOrigin(input);
    const exposedGeneration = parseGeneration(input?.generation);
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    const state = await backend.compile(origin, generation);
    assertStateGeneration(state, generation);
    backend.ensureCurrent();
    return toPluginState(state, backend.workspaceId);
  });

  orca.panels.handle('texpane.stop', async (input: CompileControlInput): Promise<PluginState> => {
    compileOrigin(input);
    const exposedGeneration = parseGeneration(input?.generation);
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    const state = await backend.stop(generation);
    assertStateGeneration(state, generation);
    backend.ensureCurrent();
    return toPluginState(state, backend.workspaceId);
  });

  orca.panels.handle('texpane.reveal', async (input: RevealInput): Promise<RevealResult> => {
    const exposedGeneration = parseGeneration(input?.generation);
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    await backend.verifyGeneration(generation);
    const file = await backend.resolveTargetFile(input?.file ?? null);
    const target = normalizeTarget({
      file,
      line: input?.line,
      column: input?.column ?? null
    });
    backend.ensureCurrent();
    const current = lastEditorPath.get(backend.workspaceId) ?? null;
    let openPath: string | null = null;
    if (file && current !== file) {
      openPath = await backend.workspacePath(file, generation);
      backend.ensureCurrent();
    }
    enqueuePending(backend.workspaceId, target);
    let opened = false;
    let openError: string | undefined;
    if (file && openPath !== null) {
      try {
        await orca.host.call('editor.open', { workspaceId: backend.workspaceId, path: openPath });
        opened = true;
      } catch {
        opened = false;
        openError = manualOpenMessage(file);
      }
      backend.ensureCurrent();
    }
    post('texpane.goto', { workspaceId: backend.workspaceId, generation: exposedGeneration, target });
    return openError
      ? { ok: true, opened, workspaceId: backend.workspaceId, error: openError }
      : { ok: true, opened, workspaceId: backend.workspaceId };
  });

  // Editors cannot use the panel's remoteStatus (it mints a connection control token).
  orca.panels.handle('texpane.editorConnection', (input: WorkspaceRequest) => {
    const id = requestedWorkspaceId(input);
    if (!id) throw codedError('invalid_params', 'A workspace identifier is required.');
    const connected = connections.isConnected(id);
    const binding = bindings.get(id);
    return { connected, generation: connected && binding?.kind === 'remote' ? binding.exposedGeneration : null };
  });

  orca.panels.handle('texpane.editorInit', async (input: EditorInitInput): Promise<EditorInitResult> => {
    const requested = requestedWorkspaceId(input);
    let backend: WorkspaceBackend;
    try {
      backend = await resolveBackend(orca, requested);
    } catch (err) {
      return editorInitUnavailable(err, requested);
    }
    const fingerprint = input?.fingerprint;
    if (!isValidFingerprint(fingerprint)) {
      throw codedError('invalid_params', 'The document fingerprint is invalid or exceeds the length limit.');
    }
    let state: ProjectState | null = null;
    let selection: ProjectSelection | null = null;
    let matches: string[];
    try {
      state = await backend.getState();
      if (!state.selection) {
        throw codedError('invalid_response', 'The project state is missing workspace selection.');
      }
      selection = pluginSelectionFor(backend.workspaceId, state.selection);
      if (selection.directory === null) {
        editorLocations.delete(backend.workspaceId);
        lastEditorPath.set(backend.workspaceId, null);
        return {
          path: null,
          match: 'none',
          ambiguous: [],
          mainFile: state.mainFile,
          workspace: backend.name,
          workspaceId: backend.workspaceId,
          local: backend.kind === 'local',
          pendingGoto: null,
          selection,
          code: 'no_project',
          error: 'Select a project in the TeXPane sidebar.'
        };
      }
      matches = await backend.locateByFingerprint(fingerprint);
      if (input.expectedPath !== undefined) {
        const directory = selection.directory;
        matches = matches.filter(file => joinWorkspacePath(directory, file) === input.expectedPath);
        if (!matches.length) {
          // A background tab from another project must not consume its jump or
          // replace the active editor location with a same-content match.
          return {
            path: null,
            match: 'none',
            ambiguous: [],
            mainFile: state.mainFile,
            workspace: backend.name,
            workspaceId: backend.workspaceId,
            local: backend.kind === 'local',
            pendingGoto: null,
            selection,
            code: 'document_mismatch'
          };
        }
      }
      backend.ensureCurrent();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'candidate_limit') {
        editorLocations.delete(backend.workspaceId);
        lastEditorPath.set(backend.workspaceId, null);
        return {
          path: null,
          match: 'ambiguous',
          ambiguous: [],
          mainFile: state?.mainFile ?? null,
          workspace: backend.name,
          workspaceId: backend.workspaceId,
          local: backend.kind === 'local',
          pendingGoto: null,
          selection,
          code: 'ambiguous_document',
          error: 'Too many remote files share this content hash; resolve the document manually.'
        };
      }
      if (code === 'stale_selection' || code === 'cancelled') {
        editorLocations.delete(backend.workspaceId);
        lastEditorPath.set(backend.workspaceId, null);
        return {
          path: null,
          match: 'none',
          ambiguous: [],
          mainFile: state?.mainFile ?? null,
          workspace: backend.name,
          workspaceId: backend.workspaceId,
          local: backend.kind === 'local',
          pendingGoto: null,
          selection,
          code,
          error: 'The selected project changed. Refresh and try again.'
        };
      }
      if (backend.kind === 'remote' && code !== 'invalid_params') {
        return {
          ...editorInitUnavailable(err, requested, backend.workspaceId),
          failedStep: selection ? 'document' : 'project'
        };
      }
      throw err;
    }
    const workspaceId = backend.workspaceId;
    const currentState = state;
    editorLocations.delete(workspaceId);
    if (matches.length > 1) {
      lastEditorPath.set(workspaceId, null);
      return {
        path: null,
        match: 'ambiguous',
        ambiguous: matches.slice(0, 20),
        mainFile: currentState.mainFile,
        workspace: backend.name,
        workspaceId,
        local: backend.kind === 'local',
        pendingGoto: null,
        selection,
        code: 'ambiguous_document',
        error: `${matches.length} .tex files have identical content, so the edited file cannot be identified safely.`
      };
    }
    const filePath = matches[0] ?? null;
    lastEditorPath.set(workspaceId, filePath);
    const pending = filePath ? takePendingForPath(workspaceId, filePath) : null;
    // A successful recompile between editor.open and editorInit invalidates the
    // preview coordinates, but the source line is still useful.
    if (pending?.preview && pending.preview.rev !== currentState.pdf?.rev) delete pending.preview;
    return {
      path: filePath,
      match: filePath ? 'unique' : 'none',
      ambiguous: [],
      mainFile: currentState.mainFile,
      workspace: backend.name,
      workspaceId,
      local: backend.kind === 'local',
      pendingGoto: pending,
      selection
    };
  });

  orca.panels.handle('texpane.consumeGoto', async (input: ConsumeGotoInput): Promise<GotoTarget | null> => {
    const exposedGeneration = parseGeneration(input?.generation);
    let backend: WorkspaceBackend;
    try {
      backend = await resolveBackend(orca, requestedWorkspaceId(input));
    } catch {
      return null;
    }
    try {
      const generation = translateSelectionGeneration(backend, exposedGeneration);
      await backend.verifyGeneration(generation);
    } catch {
      return null;
    }
    let filePath: string | null;
    if (typeof input?.path === 'string') {
      try {
        filePath = await backend.resolveTargetFile(input.path);
      } catch {
        return null;
      }
    } else {
      filePath = lastEditorPath.get(backend.workspaceId) ?? null;
    }
    try {
      backend.ensureCurrent();
    } catch {
      return null;
    }
    if (filePath !== null) return takePendingForPath(backend.workspaceId, filePath, input.jumpId);
    if (input.jumpId !== undefined) return null;
    const list = prunePending(backend.workspaceId);
    if (list.length === 0) return null;
    const entry = list.shift();
    if (list.length === 0) pendingGotos.delete(backend.workspaceId);
    else pendingGotos.set(backend.workspaceId, list);
    return entry?.target ?? null;
  });

  orca.panels.handle(
    'texpane.editorLocation',
    async (input: EditorLocationEvent): Promise<EditorLocationResult> => {
      const requested = requestedWorkspaceId(input);
      if (!requested) throw codedError('invalid_params', 'A workspace identifier is required.');
      const { line } = input;
      if (!Number.isSafeInteger(line) || line < 1) {
        throw codedError('invalid_params', 'Invalid editor location.');
      }
      const exposedGeneration = parseGeneration(input?.generation);
      const selectionId = input.selectionId;
      if (selectionId !== undefined && (typeof selectionId !== 'string' || !/^[0-9-]{1,48}$/.test(selectionId))) {
        throw codedError('invalid_params', 'Invalid selection identifier.');
      }
      if (input.selection != null) {
        const stats = readSelection(input.selection);
        const current = editorLocations.get(requested);
        if (
          selectionId &&
          current?.pending &&
          current.generation === exposedGeneration &&
          current.selectionId === selectionId &&
          current.file === input.file &&
          current.line === line
        ) {
          current.selection = stats;
          current.pending.finish();
        }
        return { ok: true };
      }
      const backend = await resolveBackend(orca, requested);
      const generation = translateSelectionGeneration(backend, exposedGeneration);
      await backend.verifyGeneration(generation);
      const file = await backend.resolveTargetFile(input.file);
      if (!file) throw codedError('invalid_params', 'A source file is required.');
      backend.ensureCurrent();
      const previous = editorLocations.get(backend.workspaceId);
      const sameBinding = previous?.binding === backend.binding && previous.generation === exposedGeneration;
      const selectionTooLarge = input.selectionTooLarge === true;
      const sameSelection =
        sameBinding && previous.selectionId === selectionId && previous.selectionTooLarge === selectionTooLarge;
      if (sameSelection && previous.file === file && previous.line === line) return { ok: true };
      previous?.pending?.finish();
      const location = { file, line, generation: exposedGeneration };
      editorLocations.set(backend.workspaceId, {
        binding: backend.binding,
        ...location,
        selectionId,
        selectionTooLarge
      });
      post('texpane.editorLocation', {
        workspaceId: backend.workspaceId,
        ...location,
        ...(sameSelection && !selectionId ? { selectionChanged: false } : {})
      });
      return { ok: true };
    }
  );

  orca.panels.handle('texpane.forwardSync', async (input: ForwardSyncInput): Promise<ForwardSyncOutput> => {
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const file = await backend.resolveTargetFile(input?.file ?? null);
    if (!file) throw codedError('invalid_params', 'A .tex file is required to locate.');
    const line = input?.line;
    if (!Number.isInteger(line) || (line as number) < 1) {
      throw codedError('invalid_params', 'Invalid line number.');
    }
    const column =
      typeof input?.column === 'number' && Number.isFinite(input.column) ? Math.trunc(input.column) : 0;
    const hit = await backend.forwardSync({
      rev: typeof input?.rev === 'string' ? input.rev : undefined,
      file,
      line: line as number,
      column
    });
    backend.ensureCurrent();
    return hit;
  });

  // Reserve the order before any asynchronous workspace lookup. A slow SyncTeX
  // response must not open a tab once a more recent jump has taken its place.
  // An editor can survive an idle worker restart.
  let nextJumpId = Date.now();
  const latestJump = new Map<string | null, number>();
  orca.panels.handle(
    'texpane.reverseSync',
    async (input: ReverseSyncInput, context: PanelRequestContext): Promise<ReverseSyncResult> => {
      const requested = requestedWorkspaceId(input) ?? null;
      const page = input?.page;
      const x = input?.x;
      const y = input?.y;
      if (!Number.isInteger(page) || (page as number) < 1) {
        throw codedError('invalid_params', 'Invalid page number.');
      }
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
        throw codedError('invalid_params', 'Invalid PDF coordinates.');
      }
      const jumpId = ++nextJumpId;
      latestJump.set(requested, jumpId);
      try {
        const backend = await resolveBackend(orca, requested);
        const generation =
          input.generation === undefined
            ? undefined
            : translateSelectionGeneration(backend, parseGeneration(input.generation));
        const checkJump = (): void => {
          if (context?.signal?.aborted || latestJump.get(requested) !== jumpId) {
            throw codedError('cancelled', 'The source jump was superseded.');
          }
          backend.ensureCurrent();
        };
        checkJump();
        const hit = await backend.reverseSync({
          rev: typeof input?.rev === 'string' ? input.rev : undefined,
          page: page as number,
          x,
          y
        });
        checkJump();
        if (!hit) return { target: null, opened: false, workspaceId: backend.workspaceId };
        const file = await backend.resolveTargetFile(hit.file);
        checkJump();
        if (!file) return { target: null, opened: false, workspaceId: backend.workspaceId };
        const target = normalizeTarget({ file, line: hit.line, column: hit.column });
        // A bound frame handles the reply itself. Broadcasting and queuing the
        // same jump would refocus it twice and replay it on the next file open.
        if (input.sourceFile === file) {
          takePendingForPath(backend.workspaceId, file);
          return { target, opened: false, workspaceId: backend.workspaceId };
        }
        const preview = readPreview(input.preview, input.rev);
        if (input.generation !== undefined) target.jumpId = jumpId;
        if (preview) target.preview = preview;
        // Last initialized tab may no longer have focus. Prefer the requesting frame.
        const current = input.sourceFile ?? lastEditorPath.get(backend.workspaceId) ?? null;
        let opened = false;
        let openError: string | undefined;
        const openPath = current !== file ? await backend.workspacePath(file, generation, input.rev) : null;
        checkJump();
        enqueuePending(backend.workspaceId, target);
        if (openPath !== null) {
          try {
            await orca.host.call('editor.open', { workspaceId: backend.workspaceId, path: openPath });
            opened = true;
          } catch (err) {
            const code = (err as { code?: string })?.code;
            if (code === 'cancelled' || code === 'stale_selection' || code === 'no_project') {
              if (target.jumpId) takePendingForPath(backend.workspaceId, file, target.jumpId);
              throw err;
            }
            openError = manualOpenMessage(file);
          }
          if (target.jumpId && (context?.signal?.aborted || latestJump.get(requested) !== jumpId)) {
            takePendingForPath(backend.workspaceId, file, target.jumpId);
          }
          checkJump();
        }
        const exposed = exposedGenerationOf(backend);
        // editorInit may have already consumed the jump while editor.open was pending.
        if (exposed !== null && prunePending(backend.workspaceId).some(entry => entry.target === target)) {
          post('texpane.goto', { workspaceId: backend.workspaceId, generation: exposed, target });
        }
        return openError
          ? { target, opened, workspaceId: backend.workspaceId, error: openError }
          : { target, opened, workspaceId: backend.workspaceId };
      } finally {
        if (latestJump.get(requested) === jumpId) latestJump.delete(requested);
      }
    }
  );

  orca.panels.handle('texpane.pdfChunk', async (input: PdfChunkInput): Promise<PdfChunkResult> => {
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const rev = typeof input?.rev === 'string' ? input.rev : '';
    if (!/^[a-z0-9][a-z0-9-]{3,63}$/.test(rev)) {
      throw codedError('invalid_params', 'Invalid PDF revision identifier.');
    }
    const offset = input?.offset;
    const length = input?.length;
    if (!Number.isSafeInteger(offset) || (offset as number) < 0) {
      throw codedError('invalid_params', 'Invalid PDF chunk offset.');
    }
    if (!Number.isSafeInteger(length) || (length as number) <= 0 || (length as number) > MAX_PDF_CHUNK_BYTES) {
      throw codedError('invalid_params', `PDF chunk length must be between 1 and ${MAX_PDF_CHUNK_BYTES} bytes.`);
    }
    const result = await backend.readPdfChunk(rev, offset as number, length as number);
    backend.ensureCurrent();
    return result;
  });
}

export async function deactivate(): Promise<void> {
  stopObservingWorkspaces();
  const connections = remoteConnections;
  const closing = connections?.closeAll(true);
  remoteConnections = null;
  activeOrca = null;
  await closing;
  await Promise.allSettled([...sessionOpens.values()].map(entry => entry.ready));
  const active = [...sessions.values()];
  sessions.clear();
  sessionOpens.clear();
  sessionWorkspaceIds.clear();
  panelStates.clear();
  pendingGotos.clear();
  lastEditorPath.clear();
  editorLocations.clear();
  bindings.clear();
  workspaceGenerationSeq.clear();
  await Promise.all(
    active.map(async session => {
      try {
        await session.close();
      } catch {
        /* best effort */
      }
    })
  );
}
