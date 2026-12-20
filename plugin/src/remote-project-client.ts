import {
  COMPILE_MODES,
  ENGINES,
  MAX_REVISION_RANGE_BYTES,
  REMOTE_PROTOCOL_VERSION,
  TEXPANE_VERSION,
  isForbiddenSegment,
  normalizeRelativePath,
  wordCategories,
  type CompileMode,
  type Engine,
  type FileChangedEvent,
  type FileContent,
  type ProjectConfig,
  type ProjectConfigPatch,
  type ProjectState,
  type SyncForwardResult,
  type SyncReverseResult,
  type WordReport,
  type WordStats
} from '@texpane/core';
import {
  candidateMatchesFingerprint,
  isValidFingerprint,
  normalizeEditorText,
  type DocumentFingerprint
} from './fingerprint';

/** Error codes safe to surface to the plugin worker around the host bridge. */
export class RemoteProjectError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = 'RemoteProjectError';
    this.code = code;
    this.status = status;
  }
}

export interface RemoteProjectEndpoint {
  /** Loopback HTTP URL, for example http://127.0.0.1:43127/. Never include the token. */
  url: string;
  /** Launch token or bearer secret, stored outside the URL. */
  token: string;
}

export interface NormalizedRemoteEndpoint {
  baseUrl: string;
  origin: string;
  port: number;
  token: string;
}

export interface RemoteProjectClientOptions {
  endpoint: RemoteProjectEndpoint;
  /** Exact canonical project root reported by the remote TeXPane service. */
  expectedProjectRoot: string;
  requestTimeoutMs?: number;
  maxResponseBytes?: number;
}

export interface RemoteIdentity {
  origin: string;
  projectRoot: string;
  projectName: string;
  serverVersion: string;
}

export interface RemotePdfChunk {
  rev: string;
  offset: number;
  size: number;
  length: number;
  base64: string;
}

export interface RemoteForwardSyncInput {
  rev: string;
  file: string;
  line: number;
  column?: number | null;
}

export interface RemoteReverseSyncInput {
  rev: string;
  page: number;
  x: number;
  y: number;
}

export interface RemoteWatchHandlers {
  onState?(state: ProjectState): void;
  onFileChanged?(event: FileChangedEvent): void;
  onCompileLog?(chunk: string): void;
  onConnected?(): void;
  onDisconnected?(error: RemoteProjectError): void;
  onFatal?(error: RemoteProjectError): void;
}

export interface RemoteWatchOptions {
  signal?: AbortSignal;
  initialReconnectMs?: number;
  maxReconnectMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface RemoteWatchHandle {
  close(): void;
}

interface RequestOptions {
  authenticated?: boolean;
  signal?: AbortSignal;
  /** Workspace project selection generation sent with project-scoped actions. */
  generation?: number;
}

const REVISION_RE = /^[a-z0-9][a-z0-9-]{3,63}$/;
const MAX_ENDPOINT_URL_LENGTH = 2048;
const MAX_TOKEN_LENGTH = 4096;
const MAX_TEX_CANDIDATES = 64;
const MAX_SELECTION_DIRECTORY_LENGTH = 1024;
const MAX_SELECTION_ITEMS = 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const DEFAULT_RECONNECT_MS = 250;
const DEFAULT_MAX_RECONNECT_MS = 5000;
const MAX_SSE_BUFFER_BYTES = 8 * 1024 * 1024;

const SKIPPABLE_FILE_ERRORS = new Set([
  'not_found',
  'too_large',
  'not_allowed',
  'invalid_path',
  'outside_project',
  'forbidden_path',
  'symlink'
]);

const FATAL_STREAM_ERRORS = new Set([
  'unauthorized',
  'forbidden',
  'bad_token',
  'bad_host',
  'bad_origin',
  'bad_fetch_site',
  'not_texpane',
  'protocol_unsupported',
  'project_mismatch',
  'version_mismatch',
  'unexpected_redirect',
  'invalid_response',
  'response_too_large',
  'not_found',
  'method_not_allowed'
]);

// Fixed client-owned messages. Remote error messages and version strings are never relayed.
const ERROR_MESSAGES: Record<string, string> = {
  unauthorized: 'Remote authentication failed; reconnect to start a new session.',
  bad_token: 'Remote authentication failed; reconnect to start a new session.',
  forbidden: 'The remote TeXPane service denied the request.',
  not_found: 'The requested remote resource was not found.',
  stale_revision: 'The remote PDF has been updated; try again.',
  no_pdf: 'The remote project has no compiled PDF yet.',
  invalid_path: 'The remote project path is invalid.',
  invalid_params: 'The remote request was invalid.',
  bad_request: 'The remote request was invalid.',
  not_allowed: 'The remote project does not allow that file.',
  too_large: 'The remote file is too large.',
  untrusted: 'The remote project is not trusted for compilation.',
  no_main: 'The remote project has no main document.',
  sync_unavailable: 'The remote project has no PDF with SyncTeX data.',
  tool_missing: 'A required TeX tool is missing on the remote host.',
  compile_failed: 'The remote compilation failed.',
  conflict: 'The remote file changed.',
  conflict_busy: 'The remote project is busy; try again.',
  no_project: 'No LaTeX project is selected in the remote workspace.',
  stale_generation: 'The remote workspace selection changed; reload and try again.',
  workspace_required: 'The remote service does not support workspace project selection.',
  protocol_unsupported: 'The remote TeXPane service does not support the required remote protocol.',
  version_mismatch: 'The remote TeXPane service version is not supported.',
  project_mismatch: 'The remote TeXPane service is serving a different project than the configured workspace.',
  unexpected_redirect: 'The remote service redirected an API request.',
  response_too_large: 'The remote response exceeds the size limit.',
  invalid_response: 'The remote TeXPane service returned an invalid response.',
  not_texpane: 'The loopback service is not TeXPane.',
  timeout: 'The remote TeXPane service did not respond in time.',
  aborted: 'The remote request was cancelled.',
  unreachable: 'Could not reach the remote TeXPane service.'
};

function messageFor(code: string, status: number): string {
  return ERROR_MESSAGES[code] ?? `The remote TeXPane service rejected the request (HTTP ${status}).`;
}

function statusCode(status: number): string {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 405) return 'method_not_allowed';
  return `http_${status}`;
}

/**
 * Validates a remote endpoint before any token is sent. Only an explicitly forwarded loopback
 * HTTP port is accepted; paths, queries, fragments, credentials and non-loopback hosts are
 * rejected so a token can never leak into an HTTP request or Referer.
 */
export function normalizeRemoteEndpoint(endpoint: RemoteProjectEndpoint): NormalizedRemoteEndpoint {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new RemoteProjectError('invalid_endpoint', 'A remote TeXPane endpoint and token are required.');
  }
  const rawUrl = endpoint.url;
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_ENDPOINT_URL_LENGTH) {
    throw new RemoteProjectError('invalid_endpoint', 'The remote TeXPane endpoint URL is invalid.');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new RemoteProjectError('invalid_endpoint', 'The remote TeXPane endpoint URL is invalid.');
  }
  if (parsed.protocol !== 'http:') {
    throw new RemoteProjectError('invalid_endpoint', 'Remote TeXPane connections require local HTTP forwarding.');
  }
  if (parsed.hostname !== '127.0.0.1') {
    throw new RemoteProjectError('invalid_endpoint', 'Remote TeXPane connections must use 127.0.0.1.');
  }
  if (parsed.username || parsed.password) {
    throw new RemoteProjectError('invalid_endpoint', 'Credentials must not be embedded in the remote URL.');
  }
  if (parsed.search || parsed.hash) {
    throw new RemoteProjectError('invalid_endpoint', 'Remote endpoints must not include a query or fragment.');
  }
  if (parsed.pathname !== '/') {
    throw new RemoteProjectError(
      'invalid_endpoint',
      'The remote TeXPane endpoint must be an origin without a path.'
    );
  }
  if (!parsed.port) {
    throw new RemoteProjectError('invalid_endpoint', 'The forwarded loopback port is required.');
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RemoteProjectError('invalid_endpoint', 'The forwarded loopback port is invalid.');
  }
  const token = endpoint.token;
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > MAX_TOKEN_LENGTH ||
    !/^[\x21-\x7e]+$/.test(token)
  ) {
    throw new RemoteProjectError('invalid_token', 'The remote TeXPane token is invalid.');
  }
  return {
    baseUrl: `http://127.0.0.1:${port}/`,
    origin: `http://127.0.0.1:${port}`,
    port,
    token
  };
}

function normalizeExpectedProjectRoot(root: unknown): string {
  if (typeof root !== 'string' || root.length === 0 || root.length > 4096) {
    throw new RemoteProjectError('invalid_expected_root', 'An exact remote project root is required.');
  }
  for (let i = 0; i < root.length; i += 1) {
    const code = root.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new RemoteProjectError('invalid_expected_root', 'An exact remote project root is required.');
    }
  }
  return root;
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (timer !== null) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => finish();
    timer = setTimeout(finish, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* body already closed */
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isSyncForward(value: unknown): value is SyncForwardResult {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    typeof value.line === 'number' &&
    typeof value.page === 'number' &&
    isFiniteNonNegative(value.x) &&
    isFiniteNonNegative(value.y) &&
    isFiniteNonNegative(value.width) &&
    isFiniteNonNegative(value.height)
  );
}

function isSyncReverse(value: unknown): value is SyncReverseResult {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    typeof value.line === 'number' &&
    (value.column === null || typeof value.column === 'number')
  );
}

function isTally(value: unknown): boolean {
  return isRecord(value) && isFiniteNonNegative(value.en) && isFiniteNonNegative(value.zh);
}

function isWordStats(value: unknown): value is WordStats {
  if (!isRecord(value) || !isRecord(value.words)) return false;
  const words = value.words;
  return (
    wordCategories.every(key => isTally(words[key])) &&
    isFiniteNonNegative(value.inlineMath) &&
    isFiniteNonNegative(value.displayMath) &&
    isFiniteNonNegative(value.figures) &&
    isFiniteNonNegative(value.tables)
  );
}

function isWordReport(value: unknown): value is WordReport {
  if (!isRecord(value)) return false;
  if (!isWordStats(value.stats) || !Array.isArray(value.sections) || !Array.isArray(value.notices)) {
    return false;
  }
  if (
    value.sections.length > 180 ||
    (value.usesBibliography !== undefined && typeof value.usesBibliography !== 'boolean')
  )
    return false;
  if (!value.notices.every(notice => typeof notice === 'string' && notice.length <= 2048)) return false;
  if (
    !value.sections.every(
      section =>
        isRecord(section) &&
        typeof section.file === 'string' &&
        typeof section.line === 'number' &&
        typeof section.title === 'string' &&
        isWordStats(section.stats)
    )
  ) {
    return false;
  }
  return true;
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function normalizeGeneration(generation: unknown): number | undefined {
  if (generation === undefined) return undefined;
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
    throw new RemoteProjectError('invalid_params', 'A valid workspace selection generation is required.');
  }
  return generation;
}

function isSafeSelectionDirectory(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SELECTION_DIRECTORY_LENGTH) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  if (value === '.') return true;
  if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  const segments = value.split('/');
  if (
    segments.some(
      segment => segment.length === 0 || segment === '.' || segment === '..' || isForbiddenSegment(segment)
    )
  ) {
    return false;
  }
  return segments.join('/') === value;
}

function isSelectionDirectoryList(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > MAX_SELECTION_ITEMS) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (!isSafeSelectionDirectory(item) || seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

function isProjectSelection(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.directory === null || isSafeSelectionDirectory(value.directory)) &&
    isSelectionDirectoryList(value.projects) &&
    isSelectionDirectoryList(value.folders) &&
    typeof value.generation === 'number' &&
    Number.isSafeInteger(value.generation) &&
    value.generation >= 1 &&
    typeof value.truncated === 'boolean'
  );
}

function isFiniteNumberOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function isEngine(value: unknown): value is Engine {
  return typeof value === 'string' && (ENGINES as readonly string[]).includes(value);
}

function isCompileMode(value: unknown): value is CompileMode {
  return typeof value === 'string' && (COMPILE_MODES as readonly string[]).includes(value);
}

function isProjectConfig(value: unknown): value is ProjectConfig {
  return (
    isRecord(value) &&
    (value.main === null || typeof value.main === 'string') &&
    isEngine(value.engine) &&
    isCompileMode(value.compileMode) &&
    typeof value.trusted === 'boolean'
  );
}

function isMainCandidate(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    typeof value.score === 'number' &&
    Number.isFinite(value.score) &&
    (value.title === null || typeof value.title === 'string')
  );
}

function isOutlineItem(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.level === 'number' &&
    Number.isFinite(value.level) &&
    typeof value.title === 'string' &&
    typeof value.file === 'string' &&
    typeof value.line === 'number' &&
    Number.isFinite(value.line)
  );
}

function isFileNode(value: unknown, depth = 0): boolean {
  if (depth > 128 || !isRecord(value)) return false;
  if (
    typeof value.name !== 'string' ||
    typeof value.path !== 'string' ||
    (value.type !== 'file' && value.type !== 'dir')
  ) {
    return false;
  }
  if (value.children === undefined) return true;
  return Array.isArray(value.children) && value.children.every(child => isFileNode(child, depth + 1));
}

function isDiagnostic(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.severity === 'error' || value.severity === 'warning') &&
    typeof value.message === 'string' &&
    isStringOrNull(value.file) &&
    isFiniteNumberOrNull(value.line) &&
    isFiniteNumberOrNull(value.column) &&
    (value.source === 'latex' || value.source === 'latexmk' || value.source === 'texpane')
  );
}

function isCompileSuccess(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.rev === 'string' &&
    typeof value.mainFile === 'string' &&
    isEngine(value.engine) &&
    typeof value.at === 'number' &&
    Number.isFinite(value.at)
  );
}

function isCompileState(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (
    (value.status !== 'idle' &&
      value.status !== 'queued' &&
      value.status !== 'running' &&
      value.status !== 'success' &&
      value.status !== 'error' &&
      value.status !== 'stopped') ||
    typeof value.running !== 'boolean' ||
    typeof value.queued !== 'boolean' ||
    !isFiniteNumberOrNull(value.startedAt) ||
    !isFiniteNumberOrNull(value.finishedAt) ||
    !isFiniteNumberOrNull(value.exitCode) ||
    !isStringOrNull(value.mainFile) ||
    !isEngine(value.engine) ||
    !Array.isArray(value.diagnostics) ||
    !value.diagnostics.every(isDiagnostic) ||
    !isStringOrNull(value.errorSummary) ||
    typeof value.logTail !== 'string' ||
    !isStringOrNull(value.pdfRev) ||
    !(value.lastSuccess === null || isCompileSuccess(value.lastSuccess)) ||
    typeof value.runCount !== 'number' ||
    !Number.isFinite(value.runCount) ||
    typeof value.pdfStale !== 'boolean'
  ) {
    return false;
  }
  return true;
}

function isPdfInfo(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.rev === 'string' &&
    typeof value.mainFile === 'string' &&
    isEngine(value.engine) &&
    typeof value.builtAt === 'number' &&
    Number.isFinite(value.builtAt) &&
    typeof value.hasSynctex === 'boolean' &&
    typeof value.stale === 'boolean' &&
    typeof value.url === 'string'
  );
}

function isProjectState(value: unknown): value is ProjectState {
  return (
    isRecord(value) &&
    typeof value.projectRoot === 'string' &&
    value.projectRoot.length > 0 &&
    typeof value.projectName === 'string' &&
    typeof value.trusted === 'boolean' &&
    isProjectConfig(value.config) &&
    Array.isArray(value.mainFiles) &&
    value.mainFiles.every(isMainCandidate) &&
    isStringOrNull(value.mainFile) &&
    (value.mainSource === 'pinned' || value.mainSource === 'auto' || value.mainSource === 'none') &&
    Array.isArray(value.files) &&
    value.files.every(node => isFileNode(node)) &&
    (value.fallbackFiles === undefined ||
      (Array.isArray(value.fallbackFiles) &&
        value.fallbackFiles.length <= 1000 &&
        value.fallbackFiles.every(file => typeof file === 'string'))) &&
    Array.isArray(value.sourceFiles) &&
    value.sourceFiles.every(file => typeof file === 'string') &&
    Array.isArray(value.outline) &&
    value.outline.every(isOutlineItem) &&
    isCompileState(value.compile) &&
    (value.pdf === null || isPdfInfo(value.pdf)) &&
    typeof value.updatedAt === 'number' &&
    Number.isFinite(value.updatedAt) &&
    (value.wordSourceRevision === undefined ||
      (Number.isSafeInteger(value.wordSourceRevision) && Number(value.wordSourceRevision) >= 0)) &&
    typeof value.watchEnabled === 'boolean' &&
    typeof value.serverVersion === 'string' &&
    (value.selection === undefined || isProjectSelection(value.selection))
  );
}

interface RequestSignal {
  controller: AbortController;
  timedOut(): boolean;
  clearTimer(): void;
  release(): void;
}

function requestSignal(parent: AbortSignal | undefined, timeoutMs: number): RequestSignal {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener('abort', onParentAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const clearTimer = () => clearTimeout(timer);
  return {
    controller,
    timedOut: () => timedOut,
    clearTimer,
    release: () => {
      clearTimer();
      parent?.removeEventListener('abort', onParentAbort);
    }
  };
}

/**
 * Remote project backend over the existing authenticated loopback server.
 *
 * The server owns indexing, compilation, revisions and SyncTeX on the project host. This client
 * only speaks HTTP over a forwarded loopback port. It deliberately exposes no file-write method:
 * Orca owns the open document and disk saves, and the remote server observes those saves.
 */
export class RemoteProjectClient {
  private readonly endpoint: NormalizedRemoteEndpoint;
  private readonly expectedProjectRoot: string;
  private readonly requestTimeoutMs: number;
  private readonly maxResponseBytes: number;
  private identity: RemoteIdentity | null = null;

  constructor(options: RemoteProjectClientOptions) {
    if (!options || typeof options !== 'object') {
      throw new RemoteProjectError('invalid_options', 'Remote project client options are required.');
    }
    this.endpoint = normalizeRemoteEndpoint(options.endpoint);
    this.expectedProjectRoot = normalizeExpectedProjectRoot(options.expectedProjectRoot);
    const timeout = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0 || timeout > 600_000) {
      throw new RemoteProjectError('invalid_options', 'The remote request timeout is invalid.');
    }
    this.requestTimeoutMs = timeout;
    const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024) {
      throw new RemoteProjectError('invalid_options', 'The remote response limit is invalid.');
    }
    this.maxResponseBytes = maxBytes;
  }

  /** The forwarded loopback origin; the bearer token is never exposed. */
  get origin(): string {
    return this.endpoint.origin;
  }

  /** Exact remote project root this client is bound to. */
  get projectRoot(): string {
    return this.expectedProjectRoot;
  }

  get connectedIdentity(): RemoteIdentity | null {
    return this.identity ? { ...this.identity } : null;
  }

  /**
   * Preflights service identity and remote protocol support without credentials, then
   * authenticates via /api/state and verifies the exact project root and server version.
   * The health probe is only a protocol/identity preflight, not authentication.
   */
  async connect(): Promise<RemoteIdentity> {
    await this.preflight();
    await this.getState();
    return this.connectedIdentity!;
  }

  async getState(): Promise<ProjectState> {
    return this.remember(this.verifyState(await this.requestJson('GET', 'api/state')));
  }

  async refresh(): Promise<ProjectState> {
    return this.stateFrom('POST', 'api/refresh', {});
  }

  /**
   * Selects the workspace project directory using the generation from the latest verified state.
   * The returned state is validated as a workspace state whose selection matches the request.
   */
  async selectProject(directory: string, generation: number): Promise<ProjectState> {
    if (!isSafeSelectionDirectory(directory)) {
      throw new RemoteProjectError('invalid_params', 'A safe workspace-relative project directory is required.');
    }
    if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
      throw new RemoteProjectError('invalid_params', 'A valid workspace selection generation is required.');
    }
    const data = await this.requestJson('POST', 'api/select-project', { directory, generation });
    const state = this.verifyState(data.state);
    if (!state.selection || state.selection.directory !== directory) {
      throw new RemoteProjectError(
        'invalid_response',
        'The remote service returned an invalid project selection.'
      );
    }
    return this.remember(state);
  }

  async wordCount(file?: string, refresh = false, generation?: number): Promise<WordReport> {
    if (typeof refresh !== 'boolean') {
      throw new RemoteProjectError('invalid_params', 'Invalid word count refresh flag.');
    }
    const expectedGeneration = normalizeGeneration(generation);
    const body: Record<string, unknown> = { refresh };
    if (file !== undefined) body.file = this.normalizeProjectPath(file);
    const data = await this.requestJson('POST', 'api/word-count', body, {
      generation: expectedGeneration
    });
    if (!isWordReport(data.report)) {
      throw new RemoteProjectError('invalid_response', 'The remote service returned an invalid word count.');
    }
    return data.report;
  }

  async updateConfig(
    patch: ProjectConfigPatch,
    generation?: number
  ): Promise<{ config: ProjectConfig; state: ProjectState }> {
    const expectedGeneration = normalizeGeneration(generation);
    const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    const body: Record<string, unknown> = {};
    for (const key of ['main', 'engine', 'compileMode', 'trusted'] as const) {
      if (Object.prototype.hasOwnProperty.call(input, key)) {
        body[key] = input[key];
      }
    }
    if (typeof body.main === 'string') {
      try {
        body.main = normalizeRelativePath(body.main);
      } catch {
        throw new RemoteProjectError('invalid_path', 'The main file path is invalid.');
      }
    }
    const data = await this.requestJson('PATCH', 'api/config', body, {
      generation: expectedGeneration
    });
    const state = this.verifyState(data.state);
    if (!isProjectConfig(data.config)) {
      throw new RemoteProjectError(
        'invalid_response',
        'The remote service returned invalid project configuration.'
      );
    }
    return { config: data.config, state };
  }

  async compile(generation?: number): Promise<ProjectState> {
    const expectedGeneration = normalizeGeneration(generation);
    return this.stateFrom('POST', 'api/compile', {}, expectedGeneration);
  }

  async stopCompile(generation?: number): Promise<ProjectState> {
    const expectedGeneration = normalizeGeneration(generation);
    return this.stateFrom('POST', 'api/compile/stop', {}, expectedGeneration);
  }

  async getLog(): Promise<{ log: string; fullLog: string }> {
    const data = await this.requestJson('GET', 'api/log');
    if (typeof data.log !== 'string' || typeof data.fullLog !== 'string') {
      throw new RemoteProjectError('invalid_response', 'The remote service returned an invalid compile log.');
    }
    return { log: data.log, fullLog: data.fullLog };
  }

  async readFile(relInput: string): Promise<FileContent> {
    const rel = this.normalizeProjectPath(relInput);
    const data = await this.requestJson('GET', `api/file?path=${encodeURIComponent(rel)}`);
    if (
      data.path !== rel ||
      typeof data.content !== 'string' ||
      typeof data.hash !== 'string' ||
      typeof data.size !== 'number'
    ) {
      throw new RemoteProjectError('invalid_response', 'The remote service returned invalid file content.');
    }
    return data as unknown as FileContent;
  }

  /**
   * Queries the remote hash index for candidate .tex paths and revalidates only those candidates
   * against the bounded fingerprint. Only the content hash is sent; editor text and excerpts
   * never leave the client. Ambiguous matches are returned together rather than guessed.
   */
  async locateByFingerprint(fingerprint: DocumentFingerprint): Promise<string[]> {
    if (!isValidFingerprint(fingerprint)) {
      throw new RemoteProjectError(
        'invalid_params',
        'The document fingerprint is invalid or exceeds the length limit.'
      );
    }
    const data = await this.requestJson('GET', `api/tex-candidates?hash=${fingerprint.hash}`);
    if (
      data.hash !== fingerprint.hash ||
      !Array.isArray(data.candidates) ||
      data.candidates.length > MAX_TEX_CANDIDATES ||
      typeof data.truncated !== 'boolean'
    ) {
      throw new RemoteProjectError('invalid_response', 'The remote service returned invalid candidate paths.');
    }
    if (data.truncated) {
      throw new RemoteProjectError(
        'candidate_limit',
        'Too many remote files share this content hash; resolve the document manually.'
      );
    }
    const invalidCandidates = (): RemoteProjectError =>
      new RemoteProjectError('invalid_response', 'The remote service returned invalid candidate paths.');
    const candidates: string[] = [];
    for (const item of data.candidates) {
      if (typeof item !== 'string' || !item.toLowerCase().endsWith('.tex')) throw invalidCandidates();
      let rel: string;
      try {
        rel = normalizeRelativePath(item);
      } catch {
        throw invalidCandidates();
      }
      if (rel !== item) throw invalidCandidates();
      if (!candidates.includes(rel)) candidates.push(rel);
    }
    const matches: string[] = [];
    for (const file of candidates) {
      try {
        const fc = await this.readFile(file);
        if (candidateMatchesFingerprint(normalizeEditorText(fc.content), fingerprint)) matches.push(file);
      } catch (err) {
        if (err instanceof RemoteProjectError && SKIPPABLE_FILE_ERRORS.has(err.code)) continue;
        throw err;
      }
    }
    return matches.sort((a, b) => a.localeCompare(b));
  }

  async readPdfChunk(rev: string, offset: number, length: number): Promise<RemotePdfChunk> {
    this.assertRevision(rev);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new RemoteProjectError('invalid_params', 'Invalid PDF chunk offset.');
    }
    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_REVISION_RANGE_BYTES) {
      throw new RemoteProjectError(
        'invalid_params',
        `PDF chunk length must be between 1 and ${MAX_REVISION_RANGE_BYTES} bytes.`
      );
    }
    const data = await this.requestJson(
      'GET',
      `api/pdf/${encodeURIComponent(rev)}/chunk?offset=${offset}&length=${length}`
    );
    if (
      data.rev !== rev ||
      data.offset !== offset ||
      typeof data.size !== 'number' ||
      !Number.isSafeInteger(data.size) ||
      data.size < 0 ||
      typeof data.length !== 'number' ||
      !Number.isSafeInteger(data.length) ||
      data.length < 0 ||
      typeof data.base64 !== 'string' ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data.base64) ||
      data.base64.length % 4 !== 0
    ) {
      throw new RemoteProjectError('invalid_response', 'The remote service returned an invalid PDF chunk.');
    }
    const bytes = Buffer.from(data.base64, 'base64');
    if (data.length !== bytes.length) {
      throw new RemoteProjectError('invalid_response', 'The remote service returned an invalid PDF chunk.');
    }
    if (bytes.length === 0) {
      // revision-store returns an empty range at or beyond EOF; the local worker passes it through.
      if (offset < data.size) {
        throw new RemoteProjectError('invalid_response', 'The remote PDF chunk is empty before end of file.');
      }
    } else if (bytes.length > length || offset + bytes.length > data.size) {
      throw new RemoteProjectError('invalid_response', 'The remote PDF chunk exceeds the revision bounds.');
    }
    return {
      rev,
      offset,
      size: data.size,
      length: bytes.length,
      base64: bytes.toString('base64')
    };
  }

  async forwardSync(input: RemoteForwardSyncInput): Promise<SyncForwardResult | null> {
    const rev = input?.rev;
    this.assertRevision(rev);
    const file = this.normalizeProjectPath(input?.file);
    const line = input?.line;
    if (!Number.isInteger(line) || line < 1 || line > 1_000_000) {
      throw new RemoteProjectError('invalid_params', 'Invalid line number.');
    }
    const column =
      typeof input.column === 'number' && Number.isFinite(input.column) ? Math.trunc(input.column) : 0;
    const data = await this.requestJson('POST', 'api/sync/forward', { file, line, column, rev });
    return this.syncResult(data, isSyncForward);
  }

  async reverseSync(input: RemoteReverseSyncInput): Promise<SyncReverseResult | null> {
    const rev = input?.rev;
    this.assertRevision(rev);
    const page = input?.page;
    const x = input?.x;
    const y = input?.y;
    if (!Number.isInteger(page) || page < 1 || page > 10_000) {
      throw new RemoteProjectError('invalid_params', 'Invalid page number.');
    }
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RemoteProjectError('invalid_params', 'Invalid PDF coordinates.');
    }
    const data = await this.requestJson('POST', 'api/sync/reverse', { page, x, y, rev });
    return this.syncResult(data, isSyncReverse);
  }

  /**
   * Watches the remote project's SSE stream. Transient connection failures retry with bounded
   * backoff; authentication loss, identity/version/protocol mismatch and malformed responses
   * stop the watcher through `onFatal` so the worker can ask the user to reconnect.
   */
  watch(handlers: RemoteWatchHandlers, options: RemoteWatchOptions = {}): RemoteWatchHandle {
    const initial = options.initialReconnectMs ?? DEFAULT_RECONNECT_MS;
    const maximum = options.maxReconnectMs ?? DEFAULT_MAX_RECONNECT_MS;
    if (!Number.isFinite(initial) || initial < 0 || !Number.isFinite(maximum) || maximum < initial) {
      throw new RemoteProjectError('invalid_options', 'The reconnect timing is invalid.');
    }
    const sleep = options.sleep ?? defaultSleep;
    const stop = new AbortController();
    let active = true;
    const onParentAbort = () => stop.abort();
    if (options.signal) {
      if (options.signal.aborted) stop.abort();
      else options.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const close = () => {
      if (!active) return;
      active = false;
      stop.abort();
    };
    void this.runWatch(handlers, stop.signal, () => active, { initial, maximum, sleep })
      .catch(() => undefined)
      .finally(() => {
        active = false;
        options.signal?.removeEventListener('abort', onParentAbort);
      });
    return { close };
  }

  private async runWatch(
    handlers: RemoteWatchHandlers,
    signal: AbortSignal,
    isActive: () => boolean,
    timing: {
      initial: number;
      maximum: number;
      sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    }
  ): Promise<void> {
    let delay = timing.initial;
    while (!signal.aborted && isActive()) {
      try {
        // Revalidate protocol capability, identity and authentication before every attempt.
        await this.preflight();
        await this.getState();
        const opened = await this.openEventStream(signal);
        try {
          const { response } = opened;
          if (response.status >= 300 && response.status < 400) {
            await cancelBody(response);
            throw new RemoteProjectError(
              'unexpected_redirect',
              messageFor('unexpected_redirect', response.status),
              response.status
            );
          }
          if (!response.ok) {
            await cancelBody(response);
            const code = statusCode(response.status);
            throw new RemoteProjectError(code, messageFor(code, response.status), response.status);
          }
          const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
          if (!contentType.includes('text/event-stream')) {
            await cancelBody(response);
            throw new RemoteProjectError(
              'invalid_response',
              'The remote event stream returned an unexpected content type.'
            );
          }
          delay = timing.initial;
          handlers.onConnected?.();
          await this.consumeEventStream(response, handlers, signal);
          if (signal.aborted || !isActive()) return;
          handlers.onDisconnected?.(new RemoteProjectError('stream_closed', 'The remote event stream closed.'));
        } finally {
          opened.release();
        }
      } catch (err) {
        if (signal.aborted || !isActive()) return;
        const remoteError =
          err instanceof RemoteProjectError
            ? err
            : new RemoteProjectError('unreachable', messageFor('unreachable', 0));
        if (FATAL_STREAM_ERRORS.has(remoteError.code)) {
          handlers.onFatal?.(remoteError);
          return;
        }
        handlers.onDisconnected?.(remoteError);
      }
      if (signal.aborted || !isActive()) return;
      await timing.sleep(delay, signal);
      delay = Math.min(timing.maximum, Math.max(timing.initial, delay > 0 ? delay * 2 : timing.initial));
    }
  }

  private async openEventStream(signal: AbortSignal): Promise<{ response: Response; release: () => void }> {
    const request = requestSignal(signal, this.requestTimeoutMs);
    try {
      const response = await fetch(`${this.endpoint.baseUrl}api/events`, {
        method: 'GET',
        headers: { Accept: 'text/event-stream', Authorization: `Bearer ${this.endpoint.token}` },
        redirect: 'manual',
        signal: request.controller.signal
      });
      request.clearTimer();
      return { response, release: request.release };
    } catch {
      request.release();
      if (signal.aborted) throw new RemoteProjectError('aborted', messageFor('aborted', 0));
      if (request.timedOut()) {
        throw new RemoteProjectError('timeout', 'The remote event stream did not open in time.');
      }
      throw new RemoteProjectError('unreachable', messageFor('unreachable', 0));
    }
  }

  private async consumeEventStream(
    response: Response,
    handlers: RemoteWatchHandlers,
    signal: AbortSignal
  ): Promise<void> {
    const body = response.body;
    if (!body) throw new RemoteProjectError('invalid_response', 'The remote event stream has no body.');
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    try {
      for (;;) {
        if (signal.aborted) return;
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        if (buffer.length > MAX_SSE_BUFFER_BYTES) {
          throw new RemoteProjectError('invalid_response', 'The remote event stream exceeded the buffer limit.');
        }
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          this.dispatchEventBlock(block, handlers);
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof RemoteProjectError) throw err;
      throw new RemoteProjectError('unreachable', 'The remote event stream disconnected.');
    } finally {
      signal.removeEventListener('abort', onAbort);
      try {
        await reader.cancel();
      } catch {
        /* stream already closed */
      }
    }
  }

  private dispatchEventBlock(block: string, handlers: RemoteWatchHandlers): void {
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') dataLines.push(value);
    }
    if (dataLines.length === 0) return;
    let payload: unknown;
    try {
      payload = JSON.parse(dataLines.join('\n'));
    } catch {
      throw new RemoteProjectError('invalid_response', 'The remote event stream sent invalid JSON.');
    }
    if (event === 'state') {
      const verified = this.verifyState(payload);
      handlers.onState?.(verified);
    } else if (event === 'file-changed') {
      if (!isRecord(payload) || typeof payload.path !== 'string') {
        throw new RemoteProjectError('invalid_response', 'The remote event stream sent an invalid file event.');
      }
      handlers.onFileChanged?.(payload as unknown as FileChangedEvent);
    } else if (event === 'compile-log') {
      if (isRecord(payload) && typeof payload.chunk === 'string') handlers.onCompileLog?.(payload.chunk);
    }
  }

  private async preflight(): Promise<void> {
    const health = await this.requestJson('GET', 'api/health', undefined, { authenticated: false });
    if (health.ok !== true || health.name !== 'texpane') {
      throw new RemoteProjectError('not_texpane', messageFor('not_texpane', 200));
    }
    if (typeof health.version !== 'string' || health.version.length === 0) {
      throw new RemoteProjectError('invalid_response', 'The remote service returned an invalid health response.');
    }
    if (health.version !== TEXPANE_VERSION) {
      throw new RemoteProjectError('version_mismatch', messageFor('version_mismatch', 200));
    }
    if (health.protocol !== REMOTE_PROTOCOL_VERSION) {
      throw new RemoteProjectError('protocol_unsupported', messageFor('protocol_unsupported', 200));
    }
  }

  private remember(state: ProjectState): ProjectState {
    this.identity = {
      origin: this.endpoint.origin,
      projectRoot: state.projectRoot,
      projectName: state.projectName,
      serverVersion: TEXPANE_VERSION
    };
    return state;
  }

  private async stateFrom(
    method: 'POST',
    path: string,
    body: Record<string, unknown>,
    generation?: number
  ): Promise<ProjectState> {
    return this.remember(this.verifyState((await this.requestJson(method, path, body, { generation })).state));
  }

  private syncResult<T>(data: Record<string, unknown>, valid: (value: unknown) => value is T): T | null {
    if (!Object.prototype.hasOwnProperty.call(data, 'result')) {
      throw new RemoteProjectError('invalid_response', 'The remote service returned an invalid sync result.');
    }
    if (data.result === null) return null;
    if (!valid(data.result)) {
      throw new RemoteProjectError('invalid_response', 'The remote service returned an invalid sync result.');
    }
    return data.result;
  }

  private verifyState(value: unknown): ProjectState {
    if (!isProjectState(value)) {
      throw new RemoteProjectError('invalid_response', 'The remote service returned invalid project state.');
    }
    if (value.serverVersion !== TEXPANE_VERSION) {
      throw new RemoteProjectError('version_mismatch', messageFor('version_mismatch', 200));
    }
    if (value.projectRoot !== this.expectedProjectRoot) {
      throw new RemoteProjectError('project_mismatch', messageFor('project_mismatch', 200));
    }
    return value;
  }

  private normalizeProjectPath(input: unknown): string {
    if (typeof input !== 'string') {
      throw new RemoteProjectError('invalid_path', 'A project-relative path is required.');
    }
    try {
      return normalizeRelativePath(input);
    } catch {
      throw new RemoteProjectError('invalid_path', 'A project-relative path is required.');
    }
  }

  private assertRevision(rev: unknown): asserts rev is string {
    if (typeof rev !== 'string' || !REVISION_RE.test(rev)) {
      throw new RemoteProjectError('invalid_params', 'Invalid PDF revision identifier.');
    }
  }

  private async requestJson(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
    options: RequestOptions = {}
  ): Promise<Record<string, unknown>> {
    const request = requestSignal(options.signal, this.requestTimeoutMs);
    const classify = (err: unknown): RemoteProjectError => {
      if (err instanceof RemoteProjectError) return err;
      if (options.signal?.aborted) return new RemoteProjectError('aborted', messageFor('aborted', 0));
      if (request.timedOut()) return new RemoteProjectError('timeout', messageFor('timeout', 0));
      return new RemoteProjectError('unreachable', messageFor('unreachable', 0));
    };
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (options.authenticated !== false) {
        headers.Authorization = `Bearer ${this.endpoint.token}`;
      }
      if (options.generation !== undefined) {
        headers['X-TexPane-Generation'] = String(options.generation);
      }
      let payload: string | undefined;
      if (method !== 'GET') {
        headers['Content-Type'] = 'application/json';
        headers['X-TexPane-Request'] = '1';
        payload = JSON.stringify(body ?? {});
      }
      const response = await fetch(`${this.endpoint.baseUrl}${path.replace(/^\//, '')}`, {
        method,
        headers,
        body: payload,
        redirect: 'manual',
        signal: request.controller.signal
      });
      if (response.status >= 300 && response.status < 400) {
        await cancelBody(response);
        throw new RemoteProjectError(
          'unexpected_redirect',
          messageFor('unexpected_redirect', response.status),
          response.status
        );
      }
      if (!response.ok) {
        let code = statusCode(response.status);
        try {
          const data = await this.readBoundedJson(response);
          const remoteCode = isRecord(data) && isRecord(data.error) ? data.error.code : undefined;
          if (typeof remoteCode === 'string' && Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, remoteCode)) {
            code = remoteCode;
          }
        } catch (err) {
          const mapped = classify(err);
          if (mapped.code === 'timeout' || mapped.code === 'aborted') throw mapped;
        }
        throw new RemoteProjectError(code, messageFor(code, response.status), response.status);
      }
      const data = await this.readBoundedJson(response);
      if (!isRecord(data)) {
        throw new RemoteProjectError('invalid_response', 'The remote service returned an invalid response.');
      }
      return data;
    } catch (err) {
      throw classify(err);
    } finally {
      request.release();
    }
  }

  private async readBoundedJson(response: Response): Promise<unknown> {
    const lengthHeader = response.headers.get('content-length');
    if (lengthHeader !== null) {
      const declared = Number(lengthHeader);
      if (Number.isFinite(declared) && declared > this.maxResponseBytes) {
        await cancelBody(response);
        throw new RemoteProjectError('response_too_large', messageFor('response_too_large', 413));
      }
    }
    const body = response.body;
    if (!body) return null;
    const reader = body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        total += value.length;
        if (total > this.maxResponseBytes) {
          throw new RemoteProjectError('response_too_large', messageFor('response_too_large', 413));
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        /* body already closed */
      }
    }
    if (total === 0) return null;
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new RemoteProjectError('invalid_response', 'The remote service returned invalid JSON.');
    }
  }
}
