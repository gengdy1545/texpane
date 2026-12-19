import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ConflictError,
  ProjectError,
  ProjectSession,
  TEXPANE_VERSION,
  type ProjectConfigPatch
} from '@texpane/core';

export interface TexPaneServerOptions {
  projectRoot: string;
  stateDir: string;
  port?: number;
  /** Only loopback bindings are supported. */
  host?: string;
  staticDir?: string;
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
const COOKIE_NAME = 'texpane_session';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {}
): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(data.length),
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(data);
}

function securityHeaders(): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  };
}

function defaultStaticDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../web'),
    path.resolve(process.cwd(), 'dist/web'),
    path.resolve(process.cwd(), 'packages/web/dist')
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(path.join(candidate, 'index.html'))) return candidate;
    } catch {
      /* ignore */
    }
  }
  return candidates[0] ?? path.resolve(process.cwd(), 'dist/web');
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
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
  if (err instanceof ConflictError) {
    return {
      status: 409,
      body: {
        error: { code: err.code, message: err.message },
        currentContent: err.currentContent,
        currentHash: err.currentHash
      }
    };
  }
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
      conflict_busy: 409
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

export class TexPaneServer {
  private readonly options: Required<Pick<TexPaneServerOptions, 'port' | 'host' | 'staticDir' | 'watch'>> &
    TexPaneServerOptions;
  private readonly server: http.Server;
  private session!: ProjectSession;
  private readonly token: string;
  private readonly sessions = new Set<string>();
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
      staticDir: options.staticDir ?? defaultStaticDir(),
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
      projectRoot: this.session?.rootReal ?? this.options.projectRoot,
      stateDir: this.options.stateDir,
      version: TEXPANE_VERSION
    };
  }

  async start(): Promise<TexPaneServerInfo> {
    this.session = await ProjectSession.open({
      root: this.options.projectRoot,
      stateDir: this.options.stateDir,
      watch: this.options.watch,
      externalDebounceMs: this.options.externalDebounceMs,
      serverVersion: TEXPANE_VERSION
    });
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

  /**
   * Authenticated launch URL. The launch token is carried only in the URL fragment
   * (`#token=...`), which browsers never send in HTTP requests, referrers or logs;
   * the web app reads it once and exchanges it for an HttpOnly session cookie.
   */
  launchUrl(): string {
    return `${this.url}#token=${encodeURIComponent(this.token)}`;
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
    if (this.session) await this.session.close();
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
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies[COOKIE_NAME];
    if (sid && this.sessions.has(sid)) return true;
    const headerToken = req.headers['x-texpane-token'];
    if (typeof headerToken === 'string' && safeEqual(headerToken, this.token)) return true;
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
    if (this.closing && !res.writableEnded) {
      // allow close to proceed
    }
    this.validateHost(req);
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const pathname = url.pathname;

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      for (const [key, value] of Object.entries(securityHeaders())) res.setHeader(key, value);
      if (MUTATING_METHODS.has(method) && pathname !== '/api/auth') {
        this.requireMutationGuard(req);
      }
      await this.handleApi(req, res, method, pathname, url);
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      throw new HttpError(405, 'method_not_allowed', 'Method Not Allowed');
    }
    await this.handleStatic(res, pathname, method === 'HEAD');
  }

  private async handleStatic(res: ServerResponse, pathname: string, headOnly: boolean): Promise<void> {
    const files: Record<string, { file: string; type: string }> = {
      '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
      '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
      '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
      '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
      '/pdf.worker.min.mjs': { file: 'pdf.worker.min.mjs', type: 'text/javascript; charset=utf-8' }
    };
    if (pathname === '/favicon.ico') {
      res.writeHead(204, { 'Cache-Control': 'public, max-age=3600' });
      res.end();
      return;
    }
    let entry = files[pathname] as { file: string; type: string } | undefined;
    let cacheControl = 'no-cache';
    if (!entry && pathname.startsWith('/pdf-assets/')) {
      // Only PDF.js static data (cmaps / standard fonts) is served from this subtree.
      let decoded: string;
      try {
        decoded = decodeURIComponent(pathname.slice('/pdf-assets/'.length));
      } catch {
        decoded = '';
      }
      const assetRoot = path.resolve(this.options.staticDir, 'pdf-assets');
      const candidate = path.resolve(assetRoot, decoded);
      const relative = path.relative(assetRoot, candidate);
      if (
        decoded.length > 0 &&
        relative.length > 0 &&
        !relative.startsWith('..') &&
        !path.isAbsolute(relative) &&
        (relative.startsWith(`standard_fonts${path.sep}`) ||
          relative.startsWith(`cmaps${path.sep}`) ||
          relative.startsWith('standard_fonts/') ||
          relative.startsWith('cmaps/'))
      ) {
        const ext = path.extname(candidate).toLowerCase();
        const type =
          ext === '.ttf'
            ? 'font/ttf'
            : ext === '.otf'
              ? 'font/otf'
              : ext === '.woff'
                ? 'font/woff'
                : ext === '.woff2'
                  ? 'font/woff2'
                  : ext === '.pfb'
                    ? 'application/octet-stream'
                    : 'application/octet-stream';
        entry = { file: path.relative(this.options.staticDir, candidate), type };
        cacheControl = 'public, max-age=86400';
      }
    }
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...securityHeaders() });
      res.end('Not Found');
      return;
    }
    const full = path.join(this.options.staticDir, entry.file);
    let data: Buffer;
    try {
      data = await fsp.readFile(full);
    } catch {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', ...securityHeaders() });
      res.end('Run npm run build to build the TeXPane web app.');
      return;
    }
    const headers: Record<string, string> = {
      'Content-Type': entry.type,
      'Content-Length': String(data.length),
      'Cache-Control': cacheControl,
      ...securityHeaders()
    };
    res.writeHead(200, headers);
    if (headOnly) res.end();
    else res.end(data);
  }

  private async handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string,
    url: URL
  ): Promise<void> {
    if (pathname === '/api/health' && method === 'GET') {
      json(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, auth: this.isAuthenticated(req) });
      return;
    }
    if (pathname === '/api/auth' && method === 'POST') {
      const body = await readJsonBody(req);
      const candidate = typeof body.token === 'string' ? body.token : '';
      if (!candidate || !safeEqual(candidate, this.token)) {
        await new Promise(r => setTimeout(r, 120));
        throw new HttpError(401, 'bad_token', 'Invalid token.');
      }
      const sid = crypto.randomBytes(32).toString('base64url');
      this.sessions.add(sid);
      json(
        res,
        200,
        { ok: true },
        {
          'Set-Cookie': `${COOKIE_NAME}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`
        }
      );
      return;
    }
    if (pathname === '/api/logout' && method === 'POST') {
      const cookies = parseCookies(req.headers.cookie);
      const sid = cookies[COOKIE_NAME];
      if (sid) this.sessions.delete(sid);
      json(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` }
      );
      return;
    }

    this.requireAuth(req);

    if (pathname === '/api/state' && method === 'GET') {
      json(res, 200, this.session.getState());
      return;
    }
    if (pathname === '/api/config' && method === 'GET') {
      json(res, 200, await this.session.getEffectiveConfig());
      return;
    }
    if (pathname === '/api/config' && method === 'PATCH') {
      const body = await readJsonBody(req);
      const patch: ProjectConfigPatch = {};
      if ('main' in body) patch.main = body.main as string | null;
      if ('engine' in body) patch.engine = body.engine as ProjectConfigPatch['engine'];
      if ('compileMode' in body) patch.compileMode = body.compileMode as ProjectConfigPatch['compileMode'];
      if ('trusted' in body) patch.trusted = body.trusted as boolean;
      const config = await this.session.updateConfig(patch);
      json(res, 200, { config, state: this.session.getState() });
      return;
    }
    if (pathname === '/api/file' && method === 'GET') {
      const rel = url.searchParams.get('path') ?? '';
      const file = await this.session.readFile(rel);
      json(res, 200, file);
      return;
    }
    if (pathname === '/api/file' && method === 'PUT') {
      const body = await readJsonBody(req);
      const rel = typeof body.path === 'string' ? body.path : '';
      const content = typeof body.content === 'string' ? body.content : '';
      const expectedHash = typeof body.expectedHash === 'string' ? body.expectedHash : null;
      const file = await this.session.saveFile(rel, content, expectedHash);
      json(res, 200, { file });
      return;
    }
    if (pathname === '/api/compile' && method === 'POST') {
      await readJsonBody(req);
      const info = this.session.enqueueCompile('manual');
      json(res, 202, { ...info, state: this.session.getState() });
      return;
    }
    if (pathname === '/api/compile/stop' && method === 'POST') {
      await readJsonBody(req);
      this.session.stopCompile();
      json(res, 200, { ok: true, state: this.session.getState() });
      return;
    }
    if (pathname === '/api/log' && method === 'GET') {
      json(res, 200, { log: this.session.getLogTail(), fullLog: this.session.getFullLog() });
      return;
    }
    if (pathname.startsWith('/api/pdf/') && method === 'GET') {
      const rev = decodeURIComponent(pathname.slice('/api/pdf/'.length));
      const file = await this.session.getRevisionFile(rev, 'pdf');
      if (!file) throw new HttpError(404, 'not_found', 'PDF not found.');
      const stat = await fsp.stat(file);
      const headers: Record<string, string> = {
        'Content-Type': 'application/pdf',
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-store',
        'Content-Disposition': 'inline; filename="document.pdf"'
      };
      res.writeHead(200, headers);
      await new Promise<void>((resolve, reject) => {
        const stream = fs.createReadStream(file);
        stream.on('error', reject);
        stream.on('end', resolve);
        stream.pipe(res);
      });
      return;
    }
    if (pathname === '/api/sync/forward' && method === 'POST') {
      const body = await readJsonBody(req);
      const file = typeof body.file === 'string' ? body.file : '';
      const line = typeof body.line === 'number' ? body.line : NaN;
      const column = typeof body.column === 'number' ? body.column : 0;
      const result = await this.session.forwardSync(file, line, column);
      json(res, 200, { result });
      return;
    }
    if (pathname === '/api/sync/reverse' && method === 'POST') {
      const body = await readJsonBody(req);
      const page = typeof body.page === 'number' ? body.page : NaN;
      const x = typeof body.x === 'number' ? body.x : NaN;
      const y = typeof body.y === 'number' ? body.y : NaN;
      const result = await this.session.reverseSync(page, x, y);
      json(res, 200, { result });
      return;
    }
    if (pathname === '/api/events' && method === 'GET') {
      this.handleSse(req, res);
      return;
    }
    throw new HttpError(404, 'not_found', 'Endpoint not found.');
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
    const offState = this.session.on('state', state => send('state', state));
    const offFile = this.session.on('file-changed', evt => send('file-changed', evt));
    const offLog = this.session.on('compile-log', chunk => send('compile-log', { chunk }));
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
    send('state', this.session.getState());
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
