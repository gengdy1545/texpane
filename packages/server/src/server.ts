import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import {
  MAX_REVISION_RANGE_BYTES,
  ProjectError,
  ProjectSession,
  ProjectWordCounter,
  REMOTE_PROTOCOL_VERSION,
  TEXPANE_VERSION,
  tunnelProof,
  WorkspaceSession,
  isForbiddenSegment,
  normalizeRelativePath,
  type ProjectConfigPatch
} from '@texpane/core';

export interface TexPaneServerOptions {
  projectRoot: string;
  stateDir: string;
  port?: number;
  /** Only loopback bindings are supported. */
  host?: string;
  /** Fixed session token (tests); otherwise generated per launch. */
  token?: string;
  watch?: boolean;
  externalDebounceMs?: number;
}

export interface TexPaneServerInfo {
  port: number;
  host: string;
  url: string;
  token: string;
  projectRoot: string;
  stateDir: string;
  version: string;
}

const MAX_BODY = 6 * 1024 * 1024;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_TEX_CANDIDATES = 64;
const HASH_RE = /^[0-9a-f]{64}$/;
const MAX_SELECTION_DIRECTORY_LENGTH = 1024;
const GENERATION_HEADER = 'x-texpane-generation';

function json(res: ServerResponse, status: number, body: unknown): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(data.length),
    'Cache-Control': 'no-store'
  });
  res.end(data);
}

function securityHeaders(): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  };
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function mapError(err: unknown): { status: number; body: Record<string, unknown> } {
  if (err instanceof ProjectError) {
    const map: Record<string, number> = {
      invalid_path: 400,
      bad_request: 400,
      forbidden_path: 403,
      outside_project: 403,
      not_allowed: 403,
      symlink: 403,
      not_found: 404,
      untrusted: 409,
      no_main: 409,
      conflict: 409,
      too_large: 413,
      sync_unavailable: 404,
      tool_missing: 500,
      compile_failed: 500,
      no_project: 409,
      stale_generation: 409,
      invalid_selection: 400
    };
    return {
      status: map[err.code] ?? 500,
      body: { error: { code: err.code, message: err.message, details: err.details } }
    };
  }
  if (err instanceof HttpError) {
    return { status: err.status, body: { error: { code: err.code, message: err.message } } };
  }
  return {
    status: 500,
    body: { error: { code: 'internal', message: 'Internal server error.' } }
  };
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = (req.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new HttpError(415, 'unsupported_media_type', 'Expected application/json.');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buf.length;
    if (total > MAX_BODY) throw new HttpError(413, 'payload_too_large', 'Request body too large.');
    chunks.push(buf);
  }
  if (total === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Invalid JSON request body.');
  }
}

interface ProjectTarget {
  child: ProjectSession;
  generation: number;
}

interface SelectionRequest {
  directory: string;
  generation: number;
}

function parseSelectionDirectory(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SELECTION_DIRECTORY_LENGTH) {
    throw new HttpError(400, 'invalid_params', 'A safe workspace-relative project directory is required.');
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new HttpError(400, 'invalid_params', 'A safe workspace-relative project directory is required.');
    }
  }
  if (value === '.') return '.';
  if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    throw new HttpError(400, 'invalid_params', 'A safe workspace-relative project directory is required.');
  }
  const segments = value.split('/');
  if (
    segments.some(
      segment => segment.length === 0 || segment === '.' || segment === '..' || isForbiddenSegment(segment)
    )
  ) {
    throw new HttpError(400, 'invalid_params', 'A safe workspace-relative project directory is required.');
  }
  return segments.join('/');
}

function parseSelectionGeneration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new HttpError(400, 'invalid_params', 'A valid workspace selection generation is required.');
  }
  return value;
}

export class TexPaneServer {
  private readonly options: Required<Pick<TexPaneServerOptions, 'port' | 'host' | 'watch'>> & TexPaneServerOptions;
  private readonly server: http.Server;
  private workspaceSession!: WorkspaceSession;
  private readonly wordCounters = new WeakMap<ProjectSession, ProjectWordCounter>();
  private selectionChain: Promise<void> = Promise.resolve();
  private readonly token: string;
  private readonly sockets = new Set<import('node:net').Socket>();
  private readonly sseClients = new Set<ServerResponse>();
  private actualPort = 0;
  private allowedHosts = new Set<string>();
  private allowedOrigins = new Set<string>();
  private closing = false;

  constructor(options: TexPaneServerOptions) {
    const host = options.host ?? '127.0.0.1';
    if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
      throw new Error('TeXPane requires a loopback address.');
    }
    this.options = {
      ...options,
      host,
      port: options.port ?? 0,
      watch: options.watch !== false
    };
    this.token = options.token ?? crypto.randomBytes(24).toString('base64url');
    this.server = http.createServer((req, res) => {
      void this.handle(req, res).catch(err => {
        if (!res.headersSent) {
          const mapped = mapError(err);
          json(res, mapped.status, mapped.body);
        } else {
          res.end();
        }
      });
    });
    this.server.on('connection', socket => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
  }

  get url(): string {
    return `http://127.0.0.1:${this.actualPort}/`;
  }

  get info(): TexPaneServerInfo {
    return {
      port: this.actualPort,
      host: '127.0.0.1',
      url: this.url,
      token: this.token,
      projectRoot: this.workspaceSession?.rootReal ?? this.options.projectRoot,
      stateDir: this.options.stateDir,
      version: TEXPANE_VERSION
    };
  }

  async start(): Promise<TexPaneServerInfo> {
    const sessionOptions = {
      root: this.options.projectRoot,
      stateDir: this.options.stateDir,
      watch: this.options.watch,
      externalDebounceMs: this.options.externalDebounceMs,
      serverVersion: TEXPANE_VERSION
    };
    this.workspaceSession = await WorkspaceSession.open(sessionOptions);
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => reject(err);
      this.server.once('error', onError);
      this.server.listen(this.options.port, this.options.host, () => {
        this.server.off('error', onError);
        const addr = this.server.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Could not determine the listening port.'));
          return;
        }
        this.actualPort = addr.port;
        const hosts = [`127.0.0.1:${this.actualPort}`, `localhost:${this.actualPort}`];
        if (this.options.host === '::1') hosts.push(`[::1]:${this.actualPort}`);
        this.allowedHosts = new Set(hosts);
        this.allowedOrigins = new Set(hosts.map(h => `http://${h}`));
        resolve();
      });
    });
    return this.info;
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    this.sseClients.clear();
    for (const socket of this.sockets) {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
    await new Promise<void>(resolve => {
      this.server.close(() => resolve());
    });
    await this.workspaceSession?.close();
  }

  private requestedGeneration(req: IncomingMessage): number | undefined {
    const raw = req.headers[GENERATION_HEADER];
    if (raw === undefined) return undefined;
    if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw)) {
      throw new HttpError(400, 'invalid_params', 'A valid workspace selection generation is required.');
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new HttpError(400, 'invalid_params', 'A valid workspace selection generation is required.');
    }
    return value;
  }

  /**
   * Captures the selected child for one request. An explicit generation header
   * pins the request to the selection the caller acted on; mutating actions require it so a
   * delayed request can never be applied to a different project selected in the meantime.
   */
  private captureTarget(req: IncomingMessage, requireGeneration = false): ProjectTarget {
    const workspace = this.workspaceSession;
    const state = workspace.getState();
    const selection = state.selection;
    const child = workspace.current;
    if (!child || !selection || selection.directory === null) {
      throw new HttpError(409, 'no_project', 'No LaTeX project is selected in this workspace.');
    }
    const expected = this.requestedGeneration(req);
    if (requireGeneration && expected === undefined) {
      throw new HttpError(409, 'stale_generation', 'A project selection generation is required.');
    }
    if (expected !== undefined && expected !== selection.generation) {
      throw new HttpError(409, 'stale_generation', 'The selected project changed. Reload and try again.');
    }
    return { child, generation: selection.generation };
  }

  private assertTargetCurrent(target: ProjectTarget): ProjectSession {
    const state = this.workspaceSession.getState();
    if (
      this.workspaceSession.current !== target.child ||
      !state.selection ||
      state.selection.directory === null ||
      state.selection.generation !== target.generation
    ) {
      throw new HttpError(409, 'stale_generation', 'The selected project changed. Reload and try again.');
    }
    return target.child;
  }

  private counterFor(child: ProjectSession): ProjectWordCounter {
    let counter = this.wordCounters.get(child);
    if (!counter) {
      counter = new ProjectWordCounter(child);
      this.wordCounters.set(child, counter);
    }
    return counter;
  }

  private selectWorkspaceProject(
    workspace: WorkspaceSession,
    request: SelectionRequest
  ): Promise<ReturnType<ProjectSession['getState']>> {
    const run = this.selectionChain.then(async () => {
      const before = workspace.getState();
      if (!before.selection || before.selection.generation !== request.generation) {
        throw new HttpError(409, 'stale_generation', 'The workspace selection changed. Reload and try again.');
      }
      let selected: Awaited<ReturnType<WorkspaceSession['selectProject']>>;
      try {
        selected = await workspace.selectProject(request.directory, request.generation);
      } catch (err) {
        if (err instanceof ProjectError && err.code === 'conflict') {
          throw new HttpError(409, 'stale_generation', 'The workspace selection changed. Reload and try again.');
        }
        throw err;
      }
      const latest = workspace.getState();
      if (
        !selected.selection ||
        selected.selection.directory !== request.directory ||
        !latest.selection ||
        latest.selection.directory !== request.directory ||
        latest.selection.generation !== selected.selection.generation ||
        workspace.current === null
      ) {
        throw new HttpError(409, 'stale_generation', 'The workspace selection changed. Reload and try again.');
      }
      return selected;
    });
    this.selectionChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  // -------------------------------------------------------------- request guards

  private validateHost(req: IncomingMessage): void {
    const host = (req.headers.host ?? '').toLowerCase();
    if (!host || !this.allowedHosts.has(host)) {
      throw new HttpError(403, 'bad_host', 'Invalid Host header.');
    }
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0) {
      if (!this.allowedOrigins.has(origin.toLowerCase())) {
        throw new HttpError(403, 'bad_origin', 'Invalid origin.');
      }
    }
    const site = req.headers['sec-fetch-site'];
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
      throw new HttpError(403, 'bad_fetch_site', 'Cross-site request denied.');
    }
  }

  private isAuthenticated(req: IncomingMessage): boolean {
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      const bearer = auth.slice(7).trim();
      if (safeEqual(bearer, this.token)) return true;
    }
    return false;
  }

  private requireAuth(req: IncomingMessage): void {
    if (!this.isAuthenticated(req)) {
      throw new HttpError(401, 'unauthorized', 'Authentication required.');
    }
  }

  private requireMutationGuard(req: IncomingMessage): void {
    if (req.headers['x-texpane-request'] !== '1') {
      throw new HttpError(403, 'missing_request_header', 'Missing TeXPane request header.');
    }
  }

  // -------------------------------------------------------------- routing

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.validateHost(req);
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const pathname = url.pathname;

    if (!pathname.startsWith('/api/')) throw new HttpError(404, 'not_found', 'Endpoint not found.');
    for (const [key, value] of Object.entries(securityHeaders())) res.setHeader(key, value);
    if (MUTATING_METHODS.has(method)) this.requireMutationGuard(req);
    await this.handleApi(req, res, method, pathname, url);
  }

  private async handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string,
    url: URL
  ): Promise<void> {
    if (pathname === '/api/health' && method === 'HEAD') {
      const challenge = req.headers['x-texpane-challenge'];
      if (typeof challenge !== 'string' || !/^[a-f0-9]{64}$/.test(challenge)) {
        throw new HttpError(400, 'invalid_challenge', 'Invalid tunnel challenge.');
      }
      res.setHeader('X-TeXPane-Proof', tunnelProof(this.token, challenge));
      res.end();
      return;
    }
    if (pathname === '/api/health' && method === 'GET') {
      json(res, 200, {
        ok: true,
        name: 'texpane',
        version: TEXPANE_VERSION,
        protocol: REMOTE_PROTOCOL_VERSION,
        auth: this.isAuthenticated(req)
      });
      return;
    }
    this.requireAuth(req);

    if (pathname === '/api/state' && method === 'GET') {
      json(res, 200, this.workspaceSession.getState());
      return;
    }
    if (pathname === '/api/select-project' && method === 'POST') {
      const workspace = this.workspaceSession;
      const body = await readJsonBody(req);
      const request: SelectionRequest = {
        directory: parseSelectionDirectory(body.directory),
        generation: parseSelectionGeneration(body.generation)
      };
      const state = await this.selectWorkspaceProject(workspace, request);
      json(res, 200, { state });
      return;
    }
    if (pathname === '/api/tex-candidates' && method === 'GET') {
      const target = this.captureTarget(req);
      const hash = url.searchParams.get('hash') ?? '';
      if (!HASH_RE.test(hash)) {
        throw new HttpError(400, 'invalid_params', 'Invalid content hash.');
      }
      const all = target.child.findTexCandidates(hash);
      const candidates = all
        .filter((file): file is string => typeof file === 'string' && file.toLowerCase().endsWith('.tex'))
        .slice(0, MAX_TEX_CANDIDATES);
      json(res, 200, { hash, candidates, truncated: all.length > MAX_TEX_CANDIDATES });
      return;
    }
    if (pathname === '/api/refresh' && method === 'POST') {
      const workspace = this.workspaceSession;
      await readJsonBody(req);
      await workspace.refreshDerived();
      json(res, 200, { state: workspace.getState() });
      return;
    }
    if (pathname === '/api/word-count' && method === 'POST') {
      const target = this.captureTarget(req, true);
      const body = await readJsonBody(req);
      this.assertTargetCurrent(target);
      let file: string | undefined;
      if (body.file !== undefined) {
        if (typeof body.file !== 'string' || body.file.length === 0) {
          throw new HttpError(400, 'invalid_params', 'Open a source file in TeXPane.');
        }
        try {
          file = normalizeRelativePath(body.file);
        } catch {
          throw new HttpError(400, 'invalid_params', 'Open a source file in TeXPane.');
        }
      }
      if (body.refresh !== undefined && typeof body.refresh !== 'boolean') {
        throw new HttpError(400, 'invalid_params', 'Invalid word count refresh flag.');
      }
      const refresh = body.refresh === true;
      const child = target.child;
      try {
        const report = await this.counterFor(child).count(file, refresh);
        this.assertTargetCurrent(target);
        json(res, 200, { report });
      } catch (err) {
        this.assertTargetCurrent(target);
        if (err instanceof ProjectError) throw err;
        if (
          err instanceof Error &&
          (err.message === 'Open a source file in TeXPane.' || err.message === 'Select a main document.')
        ) {
          throw new HttpError(400, 'invalid_params', err.message);
        }
        throw err;
      }
      return;
    }
    if (pathname === '/api/config' && method === 'PATCH') {
      const target = this.captureTarget(req, true);
      const body = await readJsonBody(req);
      this.assertTargetCurrent(target);
      const patch: ProjectConfigPatch = {};
      if ('main' in body) patch.main = body.main as string | null;
      if ('engine' in body) patch.engine = body.engine as ProjectConfigPatch['engine'];
      if ('compileMode' in body) patch.compileMode = body.compileMode as ProjectConfigPatch['compileMode'];
      if ('trusted' in body) patch.trusted = body.trusted as boolean;
      let config: Awaited<ReturnType<ProjectSession['updateConfig']>>;
      try {
        config = await target.child.updateConfig(patch);
      } catch (err) {
        this.assertTargetCurrent(target);
        throw err;
      }
      this.assertTargetCurrent(target);
      json(res, 200, { config, state: this.workspaceSession.getState() });
      return;
    }
    if (pathname === '/api/file' && method === 'GET') {
      const target = this.captureTarget(req);
      const rel = url.searchParams.get('path') ?? '';
      let file: Awaited<ReturnType<ProjectSession['readFile']>>;
      try {
        file = await target.child.readFile(rel);
      } catch (err) {
        this.assertTargetCurrent(target);
        throw err;
      }
      this.assertTargetCurrent(target);
      json(res, 200, file);
      return;
    }
    if (pathname === '/api/file' && method === 'PUT') {
      throw new HttpError(403, 'forbidden', 'Only Orca can save source files.');
    }
    if (pathname === '/api/compile' && method === 'POST') {
      const target = this.captureTarget(req, true);
      await readJsonBody(req);
      this.assertTargetCurrent(target);
      const info = target.child.enqueueCompile('manual');
      this.assertTargetCurrent(target);
      json(res, 202, { ...info, state: this.workspaceSession.getState() });
      return;
    }
    if (pathname === '/api/compile/stop' && method === 'POST') {
      const target = this.captureTarget(req, true);
      await readJsonBody(req);
      this.assertTargetCurrent(target);
      target.child.stopCompile();
      this.assertTargetCurrent(target);
      json(res, 200, { ok: true, state: this.workspaceSession.getState() });
      return;
    }
    if (pathname === '/api/log' && method === 'GET') {
      const target = this.captureTarget(req);
      json(res, 200, { log: target.child.getLogTail(), fullLog: target.child.getFullLog() });
      return;
    }
    if (pathname.startsWith('/api/pdf/') && pathname.endsWith('/chunk') && method === 'GET') {
      const target = this.captureTarget(req);
      const rest = pathname.slice('/api/pdf/'.length);
      let rev: string;
      try {
        rev = decodeURIComponent(rest.slice(0, -'/chunk'.length));
      } catch {
        throw new HttpError(400, 'invalid_params', 'Invalid PDF revision identifier.');
      }
      if (!/^[a-z0-9][a-z0-9-]{3,63}$/.test(rev)) {
        throw new HttpError(400, 'invalid_params', 'Invalid PDF revision identifier.');
      }
      const offsetRaw = url.searchParams.get('offset');
      const lengthRaw = url.searchParams.get('length');
      const offset = offsetRaw === null ? NaN : Number(offsetRaw);
      const length = lengthRaw === null ? NaN : Number(lengthRaw);
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new HttpError(400, 'invalid_params', 'Invalid PDF chunk offset.');
      }
      if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_REVISION_RANGE_BYTES) {
        throw new HttpError(
          400,
          'invalid_params',
          `PDF chunk length must be between 1 and ${MAX_REVISION_RANGE_BYTES} bytes.`
        );
      }
      const child = this.assertTargetCurrent(target);
      const current = child.getPdfInfo();
      if (!current) {
        throw new HttpError(409, 'no_pdf', 'This project has no successfully compiled PDF yet.');
      }
      if (current.rev !== rev) {
        throw new HttpError(409, 'stale_revision', 'The PDF revision has changed; refresh the preview.');
      }
      let range: Awaited<ReturnType<ProjectSession['readRevisionRange']>>;
      try {
        range = await child.readRevisionRange(rev, offset, length);
      } catch (err) {
        this.assertTargetCurrent(target);
        throw err;
      }
      this.assertTargetCurrent(target);
      if (!range || (range.bytes.length === 0 && range.offset < range.size)) {
        // If a newer PDF landed while the range was being read, report the stale revision
        // rather than a misleading missing-revision error. An empty range is valid only at
        // or beyond EOF, matching revision-store and the local worker.
        this.requireSyncRevision(target, rev);
        throw new HttpError(404, 'not_found', 'That PDF revision does not exist or is incomplete.');
      }
      this.requireSyncRevision(target, rev);
      json(res, 200, {
        rev,
        offset: range.offset,
        size: range.size,
        length: range.bytes.length,
        base64: range.bytes.toString('base64')
      });
      return;
    }
    if (pathname === '/api/sync/forward' && method === 'POST') {
      const target = this.captureTarget(req);
      const body = await readJsonBody(req);
      this.assertTargetCurrent(target);
      const file = typeof body.file === 'string' ? body.file : '';
      const line = typeof body.line === 'number' ? body.line : NaN;
      const column = typeof body.column === 'number' ? body.column : 0;
      const result = await this.withSyncRevision(target, body.rev, () =>
        target.child.forwardSync(file, line, column)
      );
      json(res, 200, { result });
      return;
    }
    if (pathname === '/api/sync/reverse' && method === 'POST') {
      const target = this.captureTarget(req);
      const body = await readJsonBody(req);
      this.assertTargetCurrent(target);
      const page = typeof body.page === 'number' ? body.page : NaN;
      const x = typeof body.x === 'number' ? body.x : NaN;
      const y = typeof body.y === 'number' ? body.y : NaN;
      const result = await this.withSyncRevision(target, body.rev, () => target.child.reverseSync(page, x, y));
      json(res, 200, { result });
      return;
    }
    if (pathname === '/api/events' && method === 'GET') {
      this.handleSse(req, res);
      return;
    }
    throw new HttpError(404, 'not_found', 'Endpoint not found.');
  }

  /** When a client pins a SyncTeX lookup to a PDF revision, reject stale lookups. */
  private requireSyncRevision(target: ProjectTarget, value: unknown): void {
    if (value === undefined) return;
    const child = this.assertTargetCurrent(target);
    if (typeof value !== 'string' || child.getPdfInfo()?.rev !== value) {
      throw new HttpError(409, 'stale_revision', 'The PDF has been updated; locate again.');
    }
  }

  /**
   * Runs a SyncTeX lookup pinned to a revision and rechecks after it settles. A compile can
   * finish while the lookup is in flight; both a late result and a late failure must report
   * `stale_revision` instead of returning data or an error from the previous PDF.
   */
  private async withSyncRevision<T>(target: ProjectTarget, value: unknown, lookup: () => Promise<T>): Promise<T> {
    this.requireSyncRevision(target, value);
    try {
      const result = await lookup();
      this.requireSyncRevision(target, value);
      return result;
    } catch (err) {
      this.requireSyncRevision(target, value);
      throw err;
    }
  }

  private handleSse(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');
    this.sseClients.add(res);
    let closed = false;
    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      this.sseClients.delete(res);
      offState();
      offFile();
      offLog();
    };
    const send = (event: string, payload: unknown): void => {
      if (closed) return;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        cleanup();
      }
    };
    const workspace = this.workspaceSession;
    const offState = workspace.on('state', state => send('state', state));
    const offFile = workspace.on('file-changed', evt => send('file-changed', evt));
    const offLog = workspace.on('compile-log', chunk => send('compile-log', { chunk }));
    const heartbeat = setInterval(() => {
      if (!closed) {
        try {
          res.write(': ping\n\n');
        } catch {
          cleanup();
        }
      }
    }, 15000);
    req.on('close', cleanup);
    res.on('close', cleanup);
    send('state', this.workspaceSession.getState());
  }
}

export async function startTexPaneServer(options: TexPaneServerOptions): Promise<{
  server: TexPaneServer;
  info: TexPaneServerInfo;
}> {
  const server = new TexPaneServer(options);
  const info = await server.start();
  return { server, info };
}
