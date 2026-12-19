import os from 'node:os';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_REVISION_RANGE_BYTES,
  PathError,
  ProjectSession,
  ProjectWordCounter,
  emptyStats,
  wordCategories,
  resolveAllowedProjectPath,
  type WordStats,
  type WordReport,
  type ProjectConfigPatch,
  type ProjectState
} from '@texpane/core';
import { candidateMatchesFingerprint, isValidFingerprint, normalizeEditorText } from './fingerprint';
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
  PdfChunkInput,
  PdfChunkResult,
  PluginState,
  RevealInput,
  RevealResult,
  ReverseSyncInput,
  ReverseSyncResult,
  StateWithEditorLocation,
  WordCountInput,
  WorkspaceRequest
} from './protocol';

interface WorkerOrca {
  host: { call(method: string, ...args: any[]): Promise<any> };
  panels: {
    handle(
      name: string,
      handler: (input: any, context: { panel?: { id: string }; signal?: AbortSignal }) => unknown
    ): void;
    post(event: string, payload: unknown, options?: { panel?: string }): unknown;
  };
  log?: (message: string) => void;
}

interface WorkspaceRef {
  workspaceId: string;
  root: string;
  name: string;
}

interface PendingGoto {
  target: GotoTarget;
  at: number;
}

interface StoredEditorLocation extends EditorLocation {
  root: string;
  selection?: WordStats;
  selectionTooLarge?: boolean;
}

const PENDING_GOTO_TTL_MS = 60_000;
const MAX_PENDING_GOTOS = 20;
const MAX_PDF_CHUNK_BYTES = MAX_REVISION_RANGE_BYTES;

const sessions = new Map<string, ProjectSession>();
const sessionOpens = new Map<string, Promise<ProjectSession>>();
const sessionWorkspaceIds = new Map<ProjectSession, Set<string>>();
const pendingGotos = new Map<string, PendingGoto[]>();
const lastEditorPath = new Map<string, string | null>();
const editorLocations = new Map<string, StoredEditorLocation>();
const counters = new WeakMap<ProjectSession, ProjectWordCounter>();
/** Canonical project root each workspace id is currently bound to. */
const workspaceRoots = new Map<string, string>();
let activeOrca: WorkerOrca | null = null;

function stateDir(): string {
  return process.env.TEXPANE_STATE_DIR || path.join(os.homedir(), '.texpane');
}

function codedError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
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

function requestedWorkspaceId(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const value = (input as { workspaceId?: unknown }).workspaceId;
  if (value == null) return null;
  if (typeof value === 'string' && value.trim().length > 0 && value.length <= 4096) return value;
  throw codedError('invalid_params', 'Invalid workspace identifier.');
}

/** Returns a human-readable reason when a workspace is not a local filesystem path. */
function localWorkspaceProblem(found: any): string | null {
  if (found.hostId !== null && typeof found.hostId !== 'string')
    return 'The workspace host could not be identified.';
  const hostId = typeof found.hostId === 'string' ? found.hostId : null;
  if (hostId !== null && hostId !== 'local') {
    return `This workspace lives on a remote or runtime host (${hostId}). TeXPane can only access project folders on the machine running Orca; run bin/texpane on the project host and forward its loopback port over SSH.`;
  }
  const projectPath = typeof found.path === 'string' ? found.path : '';
  if (!projectPath) return 'This workspace has no accessible folder path.';
  if (projectPath.startsWith('\\\\') || projectPath.startsWith('//')) {
    return `The workspace path is not a local filesystem path (${projectPath}). TeXPane cannot access remote or WSL shared paths here; use a local workspace or the standalone TeXPane launcher instead.`;
  }
  if (!path.isAbsolute(projectPath)) {
    return `The workspace path is not absolute (${projectPath}) and cannot be opened as a local project.`;
  }
  return null;
}

async function requireWorkspace(orca: WorkerOrca, requested?: string | null): Promise<WorkspaceRef> {
  let workspaceId = requested ?? null;
  if (!workspaceId) {
    let context: any;
    try {
      context = await orca.host.call('workspace.readContext');
    } catch {
      context = null;
    }
    if (context && typeof context.workspaceId === 'string') workspaceId = context.workspaceId;
  }
  if (!workspaceId) {
    throw codedError('no_workspace', 'No Orca workspace is focused. Open a project workspace first.');
  }
  let list: any;
  try {
    list = await orca.host.call('workspace.list');
  } catch (err) {
    throw codedError('workspace_unavailable', `Could not read the workspace list: ${errorText(err)}`);
  }
  const found = Array.isArray(list?.workspaces)
    ? list.workspaces.find((w: any) => w && w.id === workspaceId)
    : null;
  if (!found || typeof found.path !== 'string') {
    throw codedError('no_workspace', 'The current workspace folder could not be found.');
  }
  const problem = localWorkspaceProblem(found);
  if (problem) throw codedError('unsupported_host', problem);
  const ws: WorkspaceRef = {
    workspaceId: found.id,
    root: await realpath(found.path),
    name: typeof found.name === 'string' ? found.name : path.basename(found.path)
  };
  bindWorkspace(ws);
  return ws;
}

/**
 * Pins a workspace id to one canonical project root. If a workspace is re-bound to a different
 * root, drop every per-workspace cache entry and detach the id from older sessions so state
 * events and editor locations never leak across projects.
 */
function bindWorkspace(ws: WorkspaceRef): void {
  const previous = workspaceRoots.get(ws.workspaceId);
  if (previous === ws.root) return;
  workspaceRoots.set(ws.workspaceId, ws.root);
  pendingGotos.delete(ws.workspaceId);
  lastEditorPath.delete(ws.workspaceId);
  editorLocations.delete(ws.workspaceId);
  for (const ids of sessionWorkspaceIds.values()) ids.delete(ws.workspaceId);
}

async function getSession(
  orca: WorkerOrca,
  requested?: string | null
): Promise<{ ws: WorkspaceRef; session: ProjectSession }> {
  const ws = await requireWorkspace(orca, requested);
  let session = sessions.get(ws.root);
  if (!session) {
    let opening = sessionOpens.get(ws.root);
    if (!opening) {
      opening = (async () => {
        try {
          const created = await ProjectSession.open({ root: ws.root, stateDir: stateDir() });
          sessions.set(ws.root, created);
          sessionWorkspaceIds.set(created, new Set<string>());
          created.on('state', state => {
            const pluginState = toPluginState(state);
            for (const id of sessionWorkspaceIds.get(created) ?? []) {
              if (workspaceRoots.get(id) !== state.projectRoot) continue;
              post('texpane.stateChanged', { workspaceId: id, state: pluginState });
            }
          });
          return created;
        } finally {
          if (sessionOpens.get(ws.root) === opening) sessionOpens.delete(ws.root);
        }
      })();
      sessionOpens.set(ws.root, opening);
    }
    session = await opening;
  }
  let ids = sessionWorkspaceIds.get(session);
  if (!ids) {
    ids = new Set<string>();
    sessionWorkspaceIds.set(session, ids);
  }
  for (const [other, otherIds] of sessionWorkspaceIds) {
    if (other !== session) otherIds.delete(ws.workspaceId);
  }
  ids.add(ws.workspaceId);
  return { ws, session };
}

function toPluginState(state: ProjectState): PluginState {
  // Stay well under the 256 KiB worker post budget: omit the file tree, source list,
  // tool-probed effective configuration and raw log tail, and bound the remaining lists.
  const { logTail: _logTail, ...compile } = state.compile;
  return {
    projectRoot: state.projectRoot,
    projectName: state.projectName,
    trusted: state.trusted,
    config: { ...state.config },
    mainFiles: state.mainFiles.slice(0, 50).map(candidate => ({ ...candidate })),
    mainFile: state.mainFile,
    mainSource: state.mainSource,
    outline: state.outline.slice(0, 400).map(item => ({ ...item })),
    compile: {
      ...compile,
      diagnostics: state.compile.diagnostics.slice(0, 120).map(diagnostic => ({ ...diagnostic })),
      lastSuccess: state.compile.lastSuccess ? { ...state.compile.lastSuccess } : null
    },
    pdf: state.pdf ? { ...state.pdf } : null,
    updatedAt: state.updatedAt,
    watchEnabled: state.watchEnabled,
    serverVersion: state.serverVersion
  };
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

function takePendingForPath(workspaceId: string, filePath: string | null): GotoTarget | null {
  if (filePath === null) return null;
  const list = prunePending(workspaceId);
  let index = list.findIndex(entry => entry.target.file === filePath);
  if (index < 0) index = list.findIndex(entry => entry.target.file === null);
  if (index < 0) return null;
  const [entry] = list.splice(index, 1);
  if (list.length === 0) pendingGotos.delete(workspaceId);
  else pendingGotos.set(workspaceId, list);
  return entry?.target ?? null;
}

/** Validates a path from a panel/editor request before it reaches editor.open. */
async function resolveTargetFile(ws: WorkspaceRef, raw: unknown): Promise<string | null> {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024) {
    throw codedError('invalid_params', 'Invalid file path.');
  }
  let resolved;
  try {
    resolved = await resolveAllowedProjectPath(ws.root, raw);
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

export default function activate(orca: WorkerOrca): void {
  activeOrca = orca;

  orca.panels.handle('texpane.getState', async (input: WorkspaceRequest): Promise<StateWithEditorLocation> => {
    const { ws, session } = await getSession(orca, requestedWorkspaceId(input));
    const state: StateWithEditorLocation = { ...toPluginState(session.getState()), workspaceId: ws.workspaceId };
    const stored = editorLocations.get(ws.workspaceId);
    if (!stored || stored.root !== ws.root) return state;
    return { ...state, editorLocation: { file: stored.file, line: stored.line } };
  });

  orca.panels.handle('texpane.wordCount', async (input: WordCountInput): Promise<WordReport> => {
    const requested = requestedWorkspaceId(input);
    if (!requested || !['project', 'file', 'selection'].includes(input.scope)) {
      throw codedError('invalid_params', 'Select a valid workspace and word count scope.');
    }
    const { ws, session } = await getSession(orca, requested);
    const active = editorLocations.get(ws.workspaceId);
    if (input.scope !== 'project' && active?.root !== ws.root) {
      throw codedError('unbound_document', 'Open a recognized source file in TeXPane first.');
    }
    if (input.scope === 'selection') {
      if (!active?.selection) {
        if (active?.selectionTooLarge) {
          throw codedError(
            'selection_too_large',
            'The selection is too large to count. Select a smaller range or count the current file.'
          );
        }
        throw codedError('no_selection', 'Select some text in the source editor first.');
      }
      return { stats: active.selection, sections: [], notices: [] };
    }
    let counter = counters.get(session);
    if (!counter) {
      counter = new ProjectWordCounter(session);
      counters.set(session, counter);
    }
    return counter.count(input.scope === 'file' ? active?.file : undefined, input.refresh === true);
  });

  orca.panels.handle('texpane.refresh', async (input: WorkspaceRequest): Promise<PluginState> => {
    const { session } = await getSession(orca, requestedWorkspaceId(input));
    await session.refreshDerived();
    return toPluginState(session.getState());
  });

  orca.panels.handle('texpane.updateConfig', async (patch: ConfigPatchInput): Promise<PluginState> => {
    const { session } = await getSession(orca, requestedWorkspaceId(patch));
    const { workspaceId: _ignored, ...configPatch } = (patch ?? {}) as ConfigPatchInput;
    await session.updateConfig(configPatch as ProjectConfigPatch);
    return toPluginState(session.getState());
  });

  orca.panels.handle('texpane.compile', async (input: CompileControlInput): Promise<PluginState> => {
    const origin = compileOrigin(input);
    const { session } = await getSession(orca, requestedWorkspaceId(input));
    session.enqueueCompile(origin);
    return toPluginState(session.getState());
  });

  orca.panels.handle('texpane.stop', async (input: CompileControlInput): Promise<PluginState> => {
    compileOrigin(input);
    const { session } = await getSession(orca, requestedWorkspaceId(input));
    session.stopCompile();
    return toPluginState(session.getState());
  });

  orca.panels.handle('texpane.reveal', async (input: RevealInput): Promise<RevealResult> => {
    const { ws } = await getSession(orca, requestedWorkspaceId(input));
    const file = await resolveTargetFile(ws, input?.file ?? null);
    const target = normalizeTarget({
      file,
      line: input?.line,
      column: input?.column ?? null
    });
    enqueuePending(ws.workspaceId, target);
    const current = lastEditorPath.get(ws.workspaceId) ?? null;
    let opened = false;
    let openError: string | undefined;
    if (file && current !== file) {
      try {
        await orca.host.call('editor.open', { workspaceId: ws.workspaceId, path: file });
        opened = true;
      } catch (err) {
        opened = false;
        openError = errorText(err);
      }
    }
    post('texpane.goto', { workspaceId: ws.workspaceId, target });
    return openError
      ? { ok: true, opened, workspaceId: ws.workspaceId, error: openError }
      : { ok: true, opened, workspaceId: ws.workspaceId };
  });

  orca.panels.handle('texpane.editorInit', async (input: EditorInitInput): Promise<EditorInitResult> => {
    const requested = requestedWorkspaceId(input);
    let ws: WorkspaceRef;
    let session: ProjectSession;
    try {
      ({ ws, session } = await getSession(orca, requested));
    } catch (err) {
      const code = (err as { code?: string })?.code ?? 'workspace_unavailable';
      return {
        path: null,
        match: 'unavailable',
        ambiguous: [],
        mainFile: null,
        workspace: null,
        workspaceId: requested,
        local: false,
        pendingGoto: null,
        error: errorText(err),
        code
      };
    }
    const fingerprint = input?.fingerprint;
    if (!isValidFingerprint(fingerprint)) {
      throw codedError('invalid_params', 'The document fingerprint is invalid or exceeds the length limit.');
    }
    const matches = await identifyByFingerprint(session, fingerprint);
    const state = session.getState();
    editorLocations.delete(ws.workspaceId);
    if (matches.length > 1) {
      lastEditorPath.set(ws.workspaceId, null);
      return {
        path: null,
        match: 'ambiguous',
        ambiguous: matches.slice(0, 20),
        mainFile: state.mainFile,
        workspace: ws.name,
        workspaceId: ws.workspaceId,
        local: true,
        pendingGoto: null,
        code: 'ambiguous_document',
        error: `${matches.length} .tex files have identical content, so the edited file cannot be identified safely.`
      };
    }
    const filePath = matches[0] ?? null;
    lastEditorPath.set(ws.workspaceId, filePath);
    const pending = filePath ? takePendingForPath(ws.workspaceId, filePath) : null;
    return {
      path: filePath,
      match: filePath ? 'unique' : 'none',
      ambiguous: [],
      mainFile: state.mainFile,
      workspace: ws.name,
      workspaceId: ws.workspaceId,
      local: true,
      pendingGoto: pending
    };
  });

  orca.panels.handle('texpane.consumeGoto', async (input: ConsumeGotoInput): Promise<GotoTarget | null> => {
    let ws: WorkspaceRef;
    try {
      ({ ws } = await getSession(orca, requestedWorkspaceId(input)));
    } catch {
      return null;
    }
    let filePath: string | null;
    if (typeof input?.path === 'string') {
      try {
        filePath = await resolveTargetFile(ws, input.path);
      } catch {
        return null;
      }
    } else {
      filePath = lastEditorPath.get(ws.workspaceId) ?? null;
    }
    if (filePath !== null) return takePendingForPath(ws.workspaceId, filePath);
    const list = prunePending(ws.workspaceId);
    if (list.length === 0) return null;
    const entry = list.shift();
    if (list.length === 0) pendingGotos.delete(ws.workspaceId);
    else pendingGotos.set(ws.workspaceId, list);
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
      const ws = await requireWorkspace(orca, requested);
      const file = await resolveTargetFile(ws, input.file);
      if (!file) throw codedError('invalid_params', 'A source file is required.');
      const location: EditorLocation = { file, line };
      editorLocations.set(ws.workspaceId, {
        root: ws.root,
        ...location,
        selection: readSelection(input.selection),
        selectionTooLarge: input.selectionTooLarge === true
      });
      post('texpane.editorLocation', { workspaceId: ws.workspaceId, ...location });
      return { ok: true };
    }
  );

  orca.panels.handle('texpane.forwardSync', async (input: ForwardSyncInput): Promise<ForwardSyncOutput> => {
    const { ws, session } = await getSession(orca, requestedWorkspaceId(input));
    const file = await resolveTargetFile(ws, input?.file ?? null);
    if (!file) throw codedError('invalid_params', 'A .tex file is required to locate.');
    const line = input?.line;
    if (!Number.isInteger(line) || (line as number) < 1) {
      throw codedError('invalid_params', 'Invalid line number.');
    }
    const column =
      typeof input?.column === 'number' && Number.isFinite(input.column) ? Math.trunc(input.column) : 0;
    try {
      checkSyncRevision(session, input.rev);
      const hit = await session.forwardSync(file, line as number, column);
      checkSyncRevision(session, input.rev);
      return hit;
    } catch (err) {
      const code = (err as { code?: string })?.code ?? 'sync_failed';
      throw codedError(code, errorText(err));
    }
  });

  orca.panels.handle('texpane.reverseSync', async (input: ReverseSyncInput): Promise<ReverseSyncResult> => {
    const { ws, session } = await getSession(orca, requestedWorkspaceId(input));
    const page = input?.page;
    const x = input?.x;
    const y = input?.y;
    if (!Number.isInteger(page) || (page as number) < 1) {
      throw codedError('invalid_params', 'Invalid page number.');
    }
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw codedError('invalid_params', 'Invalid PDF coordinates.');
    }
    let hit;
    try {
      checkSyncRevision(session, input.rev);
      hit = await session.reverseSync(page as number, x, y);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? 'sync_failed';
      throw codedError(code, errorText(err));
    }
    if (!hit) return { target: null, opened: false, workspaceId: ws.workspaceId };
    const file = await resolveTargetFile(ws, hit.file);
    if (!file) return { target: null, opened: false, workspaceId: ws.workspaceId };
    checkSyncRevision(session, input.rev);
    const target = normalizeTarget({ file, line: hit.line, column: hit.column });
    // A bound frame handles the reply itself. Broadcasting and queuing the
    // same jump would refocus it twice and replay it on the next file open.
    if (input.sourceFile === file) {
      takePendingForPath(ws.workspaceId, file);
      return { target, opened: false, workspaceId: ws.workspaceId };
    }
    enqueuePending(ws.workspaceId, target);
    // Last initialized tab may no longer have focus. Prefer the requesting frame.
    const current = input.sourceFile ?? lastEditorPath.get(ws.workspaceId) ?? null;
    let opened = false;
    let openError: string | undefined;
    if (current !== file) {
      try {
        await orca.host.call('editor.open', { workspaceId: ws.workspaceId, path: file });
        opened = true;
      } catch (err) {
        opened = false;
        openError = errorText(err);
      }
    }
    post('texpane.goto', { workspaceId: ws.workspaceId, target });
    return openError
      ? { target, opened, workspaceId: ws.workspaceId, error: openError }
      : { target, opened, workspaceId: ws.workspaceId };
  });

  orca.panels.handle('texpane.pdfChunk', async (input: PdfChunkInput): Promise<PdfChunkResult> => {
    const { session } = await getSession(orca, requestedWorkspaceId(input));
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
    const current = session.getPdfInfo();
    if (!current) throw codedError('no_pdf', 'This project has no successfully compiled PDF yet.');
    if (current.rev !== rev) {
      throw codedError('stale_revision', 'The PDF revision has changed; refresh the preview.');
    }
    const range = await session.readRevisionRange(rev, offset as number, length as number);
    if (!range) throw codedError('not_found', 'That PDF revision does not exist or is incomplete.');
    return {
      rev,
      offset: range.offset,
      size: range.size,
      length: range.bytes.length,
      base64: range.bytes.toString('base64')
    };
  });
}

export async function deactivate(): Promise<void> {
  activeOrca = null;
  await Promise.allSettled(sessionOpens.values());
  const active = [...sessions.values()];
  sessions.clear();
  sessionOpens.clear();
  sessionWorkspaceIds.clear();
  pendingGotos.clear();
  lastEditorPath.clear();
  editorLocations.clear();
  workspaceRoots.clear();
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
