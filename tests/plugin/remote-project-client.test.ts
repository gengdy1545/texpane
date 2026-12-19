import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEXPANE_VERSION, emptyStats, type ProjectState } from '@texpane/core';
import {
  startTexPaneServer,
  type TexPaneServer,
  type TexPaneServerInfo
} from '../../packages/server/src/server.js';
import { computeFingerprint } from '../../plugin/src/fingerprint.js';
import {
  RemoteProjectClient,
  RemoteProjectError,
  normalizeRemoteEndpoint
} from '../../plugin/src/remote-project-client.js';
import { makeTempDir, removeDir, waitFor, writeText } from '../helpers/fs.js';

const TOKEN = 'remote-test-token-1234567890';
const REMOTE_ROOT = '/data/workspace/remote-project';
const PDF_TEXT = '%PDF-1.4 fixture\n';

interface FakeServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

async function listen(handler: http.RequestListener): Promise<FakeServer> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}/`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}

function jsonResponse(res: http.ServerResponse, status: number, body: unknown): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': String(data.length) });
  res.end(data);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function minimalState(projectRoot = REMOTE_ROOT): Record<string, unknown> {
  return {
    projectRoot,
    projectName: 'remote-project',
    trusted: false,
    config: { main: null, engine: 'pdflatex', compileMode: 'manual', trusted: false },
    mainFiles: [],
    mainFile: null,
    mainSource: 'none',
    files: [],
    sourceFiles: [],
    outline: [],
    compile: {
      status: 'idle',
      running: false,
      queued: false,
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      mainFile: null,
      engine: 'pdflatex',
      diagnostics: [],
      errorSummary: null,
      logTail: '',
      pdfRev: null,
      lastSuccess: null,
      runCount: 0,
      pdfStale: false
    },
    pdf: null,
    updatedAt: 1,
    watchEnabled: false,
    serverVersion: TEXPANE_VERSION
  };
}

function workspaceSelection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    directory: null,
    projects: ['proj-a', 'proj-b'],
    folders: ['.'],
    generation: 1,
    truncated: false,
    ...overrides
  };
}

function workspaceState(selection: unknown = workspaceSelection()): Record<string, unknown> {
  return { ...minimalState(), selection };
}

async function snapshotTree(dir: string, rel = ''): Promise<Record<string, { content: string; mtimeMs: number }>> {
  const out: Record<string, { content: string; mtimeMs: number }> = {};
  const entries = await fs.readdir(path.join(dir, ...rel.split('/').filter(Boolean)), {
    withFileTypes: true
  });
  for (const entry of entries) {
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, await snapshotTree(dir, next));
    else if (entry.isFile()) {
      const abs = path.join(dir, ...next.split('/'));
      const stat = await fs.stat(abs);
      out[next] = { content: await fs.readFile(abs, 'utf8'), mtimeMs: stat.mtimeMs };
    }
  }
  return out;
}

async function setupFixture(tmp: string): Promise<{
  root: string;
  stateDir: string;
  staticDir: string;
  binDir: string;
}> {
  const root = path.join(tmp, 'project');
  const stateDir = path.join(tmp, 'state');
  const staticDir = path.join(tmp, 'web');
  const binDir = path.join(tmp, 'bin');
  await fs.mkdir(root, { recursive: true });
  await writeText(
    root,
    'main.tex',
    '\\documentclass{article}\n\\begin{document}\n\\section{One}\nHello\n\\end{document}\n'
  );
  await writeText(root, 'sections/a.tex', '\\section{Part}\ntext\n');
  await writeText(root, 'sections/dup1.tex', 'duplicate content\n');
  await writeText(root, 'sections/dup2.tex', 'duplicate content\n');
  await writeText(root, 'notes.txt', 'not source\n');
  await writeText(staticDir, 'index.html', '<!doctype html><title>TeXPane test</title>');
  await fs.mkdir(binDir, { recursive: true });
  const pdf = path.join(tmp, 'fixture.pdf');
  await fs.writeFile(pdf, PDF_TEXT);
  await fs.writeFile(
    path.join(binDir, 'latexmk'),
    `#!/bin/sh
outdir=""
last=""
for a in "$@"; do
  case "$a" in -outdir=*) outdir="\${a#-outdir=}";; esac
  last="$a"
done
base=$(basename "$last" .tex)
mkdir -p "$outdir"
echo "compiling $base"
cp "${pdf}" "$outdir/$base.pdf"
echo fake | gzip > "$outdir/$base.synctex.gz"
printf 'ok\\n' > "$outdir/$base.log"
exit 0
`,
    { mode: 0o755 }
  );
  await fs.writeFile(
    path.join(binDir, 'synctex'),
    `#!/bin/sh
if [ "$1" = "view" ]; then
  printf 'SyncTeX result begin\\nPage:1\\nx:72\\ny:100\\nh:100\\nv:100\\nW:200\\nH:12\\nSyncTeX result end\\n'
else
  printf 'SyncTeX result begin\\nOutput:/x/main.pdf\\nInput:${root}/./main.tex\\nLine:3\\nColumn:-1\\nSyncTeX result end\\n'
fi
`,
    { mode: 0o755 }
  );
  return { root, stateDir, staticDir, binDir };
}

describe('RemoteProjectClient endpoint validation', () => {
  it('accepts only explicit loopback HTTP origins with a separate token', () => {
    expect(normalizeRemoteEndpoint({ url: 'http://127.0.0.1:43127', token: 'abc123' })).toMatchObject({
      baseUrl: 'http://127.0.0.1:43127/',
      origin: 'http://127.0.0.1:43127',
      port: 43127
    });

    const badEndpoints = [
      'https://127.0.0.1:43127/',
      'http://localhost:43127/',
      'http://192.168.1.10:43127/',
      'http://user:pass@127.0.0.1:43127/',
      'http://127.0.0.1:43127/api',
      'http://127.0.0.1:43127/?x=1',
      'http://127.0.0.1:43127/#token=secret',
      'http://127.0.0.1/',
      'ws://127.0.0.1:43127/',
      'not a url'
    ];
    for (const url of badEndpoints) {
      expect(() => normalizeRemoteEndpoint({ url, token: 'abc123' }), url).toThrow(RemoteProjectError);
      try {
        normalizeRemoteEndpoint({ url, token: 'abc123' });
      } catch (err) {
        expect((err as RemoteProjectError).code, url).toBe('invalid_endpoint');
      }
    }

    for (const token of ['', 'has space', 'line\nbreak', 'x'.repeat(4097)]) {
      expect(() => normalizeRemoteEndpoint({ url: 'http://127.0.0.1:43127/', token })).toThrow(RemoteProjectError);
    }
  });

  it('rejects invalid expected project roots and option bounds', () => {
    const endpoint = { url: 'http://127.0.0.1:43127/', token: 'abc123' };
    for (const expectedProjectRoot of ['', '/tmp/\u0000bad', 'x'.repeat(4097)]) {
      expect(() => new RemoteProjectClient({ endpoint, expectedProjectRoot })).toThrow(RemoteProjectError);
    }
    expect(
      () => new RemoteProjectClient({ endpoint, expectedProjectRoot: REMOTE_ROOT, requestTimeoutMs: 0 })
    ).toThrow(RemoteProjectError);
    expect(
      () => new RemoteProjectClient({ endpoint, expectedProjectRoot: REMOTE_ROOT, maxResponseBytes: 10 })
    ).toThrow(RemoteProjectError);
  });
});

describe('RemoteProjectClient connection and transport guards', () => {
  it('probes health without the token and refuses a non-TeXPane loopback service', async () => {
    const requests: Array<{ url: string; auth: string | undefined }> = [];
    const fake = await listen((req, res) => {
      requests.push({ url: req.url ?? '', auth: req.headers.authorization });
      jsonResponse(res, 200, { ok: true, name: 'other-service' });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      await expect(client.connect()).rejects.toMatchObject({ code: 'not_texpane' });
      expect(requests).toEqual([{ url: '/api/health', auth: undefined }]);
      expect(client.connectedIdentity).toBeNull();
      expect(client.origin).toBe(`http://127.0.0.1:${fake.port}`);
    } finally {
      await fake.close();
    }
  });

  it('verifies the exact remote project root and server version after authentication', async () => {
    let servedRoot = '/data/workspace/other-project';
    let servedVersion = TEXPANE_VERSION;
    const requests: Array<{ url: string; auth: string | undefined }> = [];
    const fake = await listen((req, res) => {
      requests.push({ url: req.url ?? '', auth: req.headers.authorization });
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2, auth: false });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, { ...minimalState(servedRoot), serverVersion: servedVersion });
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      await expect(client.connect()).rejects.toMatchObject({ code: 'project_mismatch' });
      expect(client.connectedIdentity).toBeNull();

      servedRoot = REMOTE_ROOT;
      servedVersion = '9.9.9';
      await expect(client.connect()).rejects.toMatchObject({ code: 'version_mismatch' });
      expect(client.connectedIdentity).toBeNull();

      servedVersion = TEXPANE_VERSION;
      const identity = await client.connect();
      expect(identity).toEqual({
        origin: `http://127.0.0.1:${fake.port}`,
        projectRoot: REMOTE_ROOT,
        projectName: 'remote-project',
        serverVersion: TEXPANE_VERSION
      });
      expect(requests[0]).toEqual({ url: '/api/health', auth: undefined });
      expect(requests[1]).toEqual({ url: '/api/state', auth: `Bearer ${TOKEN}` });
      expect(requests.every(entry => !entry.url.includes(TOKEN))).toBe(true);
    } finally {
      await fake.close();
    }
  });

  it('sends mutation headers and only allowed configuration fields', async () => {
    let patchBody: unknown;
    let patchHeaders: http.IncomingHttpHeaders | undefined;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      if (req.url === '/api/config' && req.method === 'PATCH') {
        patchHeaders = req.headers;
        void readBody(req).then(text => {
          patchBody = JSON.parse(text);
          jsonResponse(res, 200, {
            config: { main: null, engine: 'pdflatex', compileMode: 'manual', trusted: true },
            state: { ...minimalState(), trusted: true }
          });
        });
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      await client.connect();
      const updated = await client.updateConfig({
        trusted: true,
        ignored: 'not forwarded'
      } as never);
      expect(updated.config.trusted).toBe(true);
      expect(patchBody).toEqual({ trusted: true });
      expect(patchHeaders?.['x-texpane-request']).toBe('1');
      expect(patchHeaders?.['content-type']).toBe('application/json');
      expect(patchHeaders?.authorization).toBe(`Bearer ${TOKEN}`);
      await expect(client.updateConfig({ main: '../escape.tex' })).rejects.toMatchObject({
        code: 'invalid_path'
      });
    } finally {
      await fake.close();
    }
  });

  it('rejects redirects, oversized responses and stalled requests', async () => {
    let mode: 'redirect' | 'large' | 'ok' = 'redirect';
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        if (mode === 'redirect') {
          res.writeHead(302, { Location: 'http://127.0.0.1:1/elsewhere' });
          res.end();
        } else if (mode === 'large') {
          jsonResponse(res, 200, { ...minimalState(), padding: 'x'.repeat(4096) });
        } else {
          jsonResponse(res, 200, minimalState());
        }
        return;
      }
      if (req.url === '/api/log') {
        // Intentionally never respond.
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const redirecting = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      await expect(redirecting.connect()).rejects.toMatchObject({ code: 'unexpected_redirect', status: 302 });

      mode = 'large';
      const oversized = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT,
        maxResponseBytes: 1024
      });
      await expect(oversized.connect()).rejects.toMatchObject({ code: 'response_too_large' });

      mode = 'ok';
      const stalled = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT,
        requestTimeoutMs: 80
      });
      await expect(stalled.getLog()).rejects.toMatchObject({ code: 'timeout' });
    } finally {
      await fake.close();
    }
  });

  it('rejects a service without the required remote protocol before sending the token', async () => {
    let protocol: unknown;
    const requests: Array<{ url: string; auth: string | undefined }> = [];
    const fake = await listen((req, res) => {
      requests.push({ url: req.url ?? '', auth: req.headers.authorization });
      if (req.url === '/api/health') {
        const body: Record<string, unknown> = { ok: true, name: 'texpane', version: TEXPANE_VERSION };
        if (protocol !== undefined) body.protocol = protocol;
        jsonResponse(res, 200, body);
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      for (const value of [undefined, 1, 3, '2']) {
        protocol = value;
        await expect(client.connect(), String(value)).rejects.toMatchObject({
          code: 'protocol_unsupported'
        });
        expect(client.connectedIdentity).toBeNull();
      }
      expect(requests).toHaveLength(4);
      expect(requests.every(entry => entry.url === '/api/health' && entry.auth === undefined)).toBe(true);
      expect(requests.some(entry => entry.url === '/api/state')).toBe(false);
    } finally {
      await fake.close();
    }
  });

  it('rejects missing or mismatched health versions before sending the token', async () => {
    let health: Record<string, unknown> = {
      ok: true,
      name: 'texpane',
      version: TEXPANE_VERSION,
      protocol: 2
    };
    const requests: Array<{ url: string; auth: string | undefined }> = [];
    const fake = await listen((req, res) => {
      requests.push({ url: req.url ?? '', auth: req.headers.authorization });
      if (req.url === '/api/health') {
        jsonResponse(res, 200, health);
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ ok: true, name: 'texpane', protocol: 2 }, 'invalid_response'],
        [{ ok: true, name: 'texpane', version: 2, protocol: 2 }, 'invalid_response'],
        [{ ok: true, name: 'texpane', version: '', protocol: 2 }, 'invalid_response'],
        [{ ok: true, name: 'texpane', version: '9.9.9-secret-version', protocol: 2 }, 'version_mismatch']
      ];
      for (const [body, code] of cases) {
        health = body;
        const client = new RemoteProjectClient({
          endpoint: { url: fake.url, token: TOKEN },
          expectedProjectRoot: REMOTE_ROOT
        });
        let caught: unknown;
        try {
          await client.connect();
        } catch (err) {
          caught = err;
        }
        expect(caught, JSON.stringify(body)).toMatchObject({ code });
        expect((caught as RemoteProjectError).message).not.toContain('9.9.9-secret-version');
        expect(client.connectedIdentity).toBeNull();
      }
      expect(requests).toHaveLength(cases.length);
      expect(requests.every(entry => entry.url === '/api/health' && entry.auth === undefined)).toBe(true);
    } finally {
      await fake.close();
    }
  });

  it('rejects malformed project state before connecting', async () => {
    const compile = minimalState().compile as Record<string, unknown>;
    const malformed: Array<[string, Record<string, unknown>]> = [
      ['missing compile', { ...minimalState(), compile: null }],
      ['compile diagnostics not an array', { ...minimalState(), compile: { ...compile, diagnostics: {} } }],
      [
        'malformed compile diagnostic',
        {
          ...minimalState(),
          compile: { ...compile, diagnostics: [{ severity: 'error', message: 'broken' }] }
        }
      ],
      ['malformed mainFiles', { ...minimalState(), mainFiles: [{ file: 'main.tex' }] }],
      ['malformed outline', { ...minimalState(), outline: [{ level: 1, title: 'Intro' }] }],
      ['malformed config', { ...minimalState(), config: { engine: 'pdflatex' } }],
      ['malformed pdf', { ...minimalState(), pdf: { rev: 'abcd' } }],
      ['pdf is not an object', { ...minimalState(), pdf: 'invalid' }]
    ];
    let served = minimalState();
    const requests: string[] = [];
    const fake = await listen((req, res) => {
      requests.push(req.url ?? '');
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, served);
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      for (const [label, state] of malformed) {
        served = state;
        const client = new RemoteProjectClient({
          endpoint: { url: fake.url, token: TOKEN },
          expectedProjectRoot: REMOTE_ROOT
        });
        await expect(client.connect(), label).rejects.toMatchObject({
          code: 'invalid_response',
          message: 'The remote service returned invalid project state.'
        });
        expect(client.connectedIdentity, label).toBeNull();
      }

      served = malformed[0][1];
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const seen = { connected: 0, states: 0, fatal: [] as RemoteProjectError[] };
      const handle = client.watch(
        {
          onConnected() {
            seen.connected += 1;
          },
          onState() {
            seen.states += 1;
          },
          onFatal(error) {
            seen.fatal.push(error);
          }
        },
        { initialReconnectMs: 1, maxReconnectMs: 2, sleep: async () => undefined }
      );
      try {
        await waitFor(() => seen.fatal.length === 1, 3000);
        expect(seen.fatal[0]).toMatchObject({ code: 'invalid_response' });
        expect(seen.connected).toBe(0);
        expect(seen.states).toBe(0);
        expect(requests.filter(url => url === '/api/events')).toHaveLength(0);
      } finally {
        handle.close();
      }
    } finally {
      await fake.close();
    }
  });

  it('enforces the request timeout while reading a stalled response body', async () => {
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '1000' });
        res.write('{"projectRoot":"partial');
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT,
        requestTimeoutMs: 80
      });
      await expect(client.getState()).rejects.toMatchObject({ code: 'timeout' });
    } finally {
      await fake.close();
    }
  });

  it('cancels streaming responses as soon as the size limit is exceeded', async () => {
    let written = 0;
    let closed = false;
    let interval: ReturnType<typeof setInterval> | null = null;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        interval = setInterval(() => {
          if (closed || res.destroyed) return;
          try {
            res.write('x'.repeat(128));
            written += 128;
          } catch {
            closed = true;
          }
          if (written >= 32768) {
            if (interval) clearInterval(interval);
            interval = null;
            res.end();
          }
        }, 5);
        res.on('close', () => {
          closed = true;
          if (interval) clearInterval(interval);
          interval = null;
        });
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT,
        maxResponseBytes: 1024,
        requestTimeoutMs: 3000
      });
      await expect(client.getState()).rejects.toMatchObject({ code: 'response_too_large' });
      await waitFor(() => closed, 1000);
      expect(written).toBeLessThan(32768);
    } finally {
      if (interval) clearInterval(interval);
      await fake.close();
    }
  });

  it('never relays raw service error messages or arbitrary version strings', async () => {
    let servedVersion = '9.9.9-secret-version';
    let logMode: 'ok' | 'internal' | 'not_found' = 'ok';
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, { ...minimalState(), serverVersion: servedVersion });
        return;
      }
      if (req.url === '/api/log') {
        if (logMode === 'internal') {
          jsonResponse(res, 500, {
            error: { code: 'internal', message: 'SECRET raw service detail' }
          });
        } else if (logMode === 'not_found') {
          jsonResponse(res, 404, {
            error: { code: 'not_found', message: 'SECRET path detail' }
          });
        } else {
          jsonResponse(res, 200, { log: '', fullLog: '' });
        }
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      try {
        await client.connect();
        throw new Error('expected version mismatch');
      } catch (err) {
        expect(err).toMatchObject({ code: 'version_mismatch' });
        expect((err as RemoteProjectError).message).not.toContain('9.9.9-secret-version');
        expect((err as RemoteProjectError).message).not.toContain(TEXPANE_VERSION);
      }

      servedVersion = TEXPANE_VERSION;
      await client.connect();
      logMode = 'internal';
      try {
        await client.getLog();
        throw new Error('expected HTTP failure');
      } catch (err) {
        expect(err).toMatchObject({ code: 'http_500', status: 500 });
        expect((err as RemoteProjectError).message).not.toContain('SECRET');
      }
      logMode = 'not_found';
      try {
        await client.getLog();
        throw new Error('expected HTTP failure');
      } catch (err) {
        expect(err).toMatchObject({ code: 'not_found', status: 404 });
        expect((err as RemoteProjectError).message).not.toContain('SECRET');
      }
    } finally {
      await fake.close();
    }
  });
});

describe('RemoteProjectClient event stream', () => {
  it('reconnects after a transient stream close and dispatches state, log and file events', async () => {
    let eventAttempts = 0;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      if (req.url === '/api/events') {
        eventAttempts += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        if (eventAttempts === 1) {
          res.write(': connected\r\n\r\n');
          const event = `event: state\ndata: ${JSON.stringify(minimalState())}\n\n`;
          res.write(event.slice(0, 25));
          setTimeout(() => {
            res.write(event.slice(25));
            res.end();
          }, 5);
          return;
        }
        res.write(`event: compile-log\ndata: ${JSON.stringify({ chunk: 'hello log' })}\n\n`);
        res.write(
          `event: file-changed\ndata: ${JSON.stringify({
            path: 'main.tex',
            hash: null,
            mtimeMs: null,
            origin: 'external',
            at: 1
          })}\n\n`
        );
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const seen = {
        connected: 0,
        states: [] as ProjectState[],
        logs: [] as string[],
        files: [] as string[],
        disconnected: [] as string[],
        fatal: [] as RemoteProjectError[]
      };
      const handle = client.watch(
        {
          onConnected() {
            seen.connected += 1;
          },
          onState(state) {
            seen.states.push(state);
          },
          onCompileLog(chunk) {
            seen.logs.push(chunk);
          },
          onFileChanged(event) {
            seen.files.push(event.path);
          },
          onDisconnected(error) {
            seen.disconnected.push(error.code);
          },
          onFatal(error) {
            seen.fatal.push(error);
          }
        },
        { initialReconnectMs: 5, maxReconnectMs: 20 }
      );
      try {
        await waitFor(() => seen.logs.includes('hello log') && seen.files.includes('main.tex'), 5000);
        expect(seen.connected).toBeGreaterThanOrEqual(2);
        expect(seen.states.length).toBeGreaterThanOrEqual(1);
        expect(seen.states[0]?.projectRoot).toBe(REMOTE_ROOT);
        expect(seen.disconnected).toContain('stream_closed');
        expect(seen.fatal).toHaveLength(0);
        expect(eventAttempts).toBeGreaterThanOrEqual(2);
      } finally {
        handle.close();
      }
    } finally {
      await fake.close();
    }
  });

  it('stops fatally when authentication is lost on reconnect', async () => {
    let stateCalls = 0;
    let eventCalls = 0;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        stateCalls += 1;
        if (stateCalls === 1) jsonResponse(res, 200, minimalState());
        else jsonResponse(res, 401, { error: { code: 'unauthorized', message: 'Authentication required.' } });
        return;
      }
      if (req.url === '/api/events') {
        eventCalls += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: state\ndata: ${JSON.stringify(minimalState())}\n\n`);
        res.end();
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const fatal: RemoteProjectError[] = [];
      const disconnected: string[] = [];
      const handle = client.watch(
        {
          onDisconnected(error) {
            disconnected.push(error.code);
          },
          onFatal(error) {
            fatal.push(error);
          }
        },
        { initialReconnectMs: 1, maxReconnectMs: 2, sleep: async () => undefined }
      );
      try {
        await waitFor(() => fatal.length === 1, 5000);
        await new Promise(resolve => setTimeout(resolve, 40));
        expect(fatal[0]).toMatchObject({ code: 'unauthorized', status: 401 });
        expect(eventCalls).toBe(1);
        expect(stateCalls).toBe(2);
        expect(disconnected).toContain('stream_closed');
      } finally {
        handle.close();
      }
    } finally {
      await fake.close();
    }
  });

  it('treats a mismatched project identity in a streamed state event as fatal', async () => {
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      if (req.url === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: state\ndata: ${JSON.stringify(minimalState('/data/workspace/other'))}\n\n`);
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const fatal: RemoteProjectError[] = [];
      const handle = client.watch(
        {
          onFatal(error) {
            fatal.push(error);
          }
        },
        { initialReconnectMs: 1, maxReconnectMs: 2, sleep: async () => undefined }
      );
      try {
        await waitFor(() => fatal.length === 1, 5000);
        expect(fatal[0]?.code).toBe('project_mismatch');
      } finally {
        handle.close();
      }
    } finally {
      await fake.close();
    }
  });

  it('rejects malformed state in the event stream before dispatching it', async () => {
    const malformed = { ...minimalState(), outline: [{ level: 1 }] };
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      if (req.url === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: state\ndata: ${JSON.stringify(malformed)}\n\n`);
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const seen = { states: 0, fatal: [] as RemoteProjectError[] };
      const handle = client.watch(
        {
          onState() {
            seen.states += 1;
          },
          onFatal(error) {
            seen.fatal.push(error);
          }
        },
        { initialReconnectMs: 1, maxReconnectMs: 2, sleep: async () => undefined }
      );
      try {
        await waitFor(() => seen.fatal.length === 1, 3000);
        expect(seen.fatal[0]).toMatchObject({
          code: 'invalid_response',
          message: 'The remote service returned invalid project state.'
        });
        expect(seen.states).toBe(0);
      } finally {
        handle.close();
      }

      const fatalOnly: RemoteProjectError[] = [];
      const fatalHandle = client.watch(
        {
          onFatal(error) {
            fatalOnly.push(error);
          }
        },
        { initialReconnectMs: 1, maxReconnectMs: 2, sleep: async () => undefined }
      );
      try {
        await waitFor(() => fatalOnly.length === 1, 3000);
        expect(fatalOnly[0]).toMatchObject({ code: 'invalid_response' });
      } finally {
        fatalHandle.close();
      }
    } finally {
      await fake.close();
    }
  });

  it('stops fatally when a reconnect lands on a mismatched health version before authenticating', async () => {
    let healthCalls = 0;
    let stateCalls = 0;
    let eventCalls = 0;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        healthCalls += 1;
        const version = healthCalls === 1 ? TEXPANE_VERSION : '9.9.9-secret-version';
        jsonResponse(res, 200, { ok: true, name: 'texpane', version, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        stateCalls += 1;
        jsonResponse(res, 200, minimalState());
        return;
      }
      if (req.url === '/api/events') {
        eventCalls += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: state\ndata: ${JSON.stringify(minimalState())}\n\n`);
        res.end();
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const fatal: RemoteProjectError[] = [];
      const handle = client.watch(
        {
          onFatal(error) {
            fatal.push(error);
          }
        },
        { initialReconnectMs: 1, maxReconnectMs: 2, sleep: async () => undefined }
      );
      try {
        await waitFor(() => fatal.length === 1, 3000);
        expect(fatal[0]).toMatchObject({ code: 'version_mismatch' });
        expect(fatal[0].message).not.toContain('9.9.9-secret-version');
        expect(healthCalls).toBe(2);
        expect(stateCalls).toBe(1);
        expect(eventCalls).toBe(1);
      } finally {
        handle.close();
      }
    } finally {
      await fake.close();
    }
  });

  it('times out a stalled SSE open and reconnects', async () => {
    let eventAttempts = 0;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      if (req.url === '/api/events') {
        eventAttempts += 1;
        if (eventAttempts === 1) return;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: state\ndata: ${JSON.stringify(minimalState())}\n\n`);
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT,
        requestTimeoutMs: 80
      });
      const seen = {
        connected: 0,
        states: [] as ProjectState[],
        disconnected: [] as string[],
        fatal: [] as RemoteProjectError[]
      };
      const handle = client.watch(
        {
          onConnected() {
            seen.connected += 1;
          },
          onState(state) {
            seen.states.push(state);
          },
          onDisconnected(error) {
            seen.disconnected.push(error.code);
          },
          onFatal(error) {
            seen.fatal.push(error);
          }
        },
        { initialReconnectMs: 5, maxReconnectMs: 20 }
      );
      try {
        await waitFor(() => seen.connected >= 1 && seen.states.length >= 1, 3000);
        expect(eventAttempts).toBeGreaterThanOrEqual(2);
        expect(seen.disconnected).toContain('timeout');
        expect(seen.fatal).toHaveLength(0);
      } finally {
        handle.close();
      }
    } finally {
      await fake.close();
    }
  });

  it('stops fatally when a reconnect lands on a service without the protocol capability', async () => {
    let healthCalls = 0;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        healthCalls += 1;
        if (healthCalls === 1) {
          jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        } else {
          jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION });
        }
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      if (req.url === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: state\ndata: ${JSON.stringify(minimalState())}\n\n`);
        res.end();
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const fatal: RemoteProjectError[] = [];
      const handle = client.watch(
        {
          onFatal(error) {
            fatal.push(error);
          }
        },
        { initialReconnectMs: 1, maxReconnectMs: 2, sleep: async () => undefined }
      );
      try {
        await waitFor(() => fatal.length === 1, 3000);
        expect(fatal[0]).toMatchObject({ code: 'protocol_unsupported' });
        expect(healthCalls).toBe(2);
      } finally {
        handle.close();
      }
    } finally {
      await fake.close();
    }
  });

  it('cancels open SSE requests when the watcher closes or its signal aborts', async () => {
    let opens = 0;
    let closes = 0;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      if (req.url === '/api/events') {
        opens += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(': connected\n\n');
        res.on('close', () => {
          closes += 1;
        });
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const first = { connected: 0, disconnected: [] as string[], fatal: [] as RemoteProjectError[] };
      const handle = client.watch(
        {
          onConnected() {
            first.connected += 1;
          },
          onDisconnected(error) {
            first.disconnected.push(error.code);
          },
          onFatal(error) {
            first.fatal.push(error);
          }
        },
        { initialReconnectMs: 5, maxReconnectMs: 10 }
      );
      await waitFor(() => first.connected >= 1 && opens === 1, 2000);
      handle.close();
      await waitFor(() => closes >= 1, 2000);
      const attemptsAfterClose = opens;
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(opens).toBe(attemptsAfterClose);
      expect(first.fatal).toHaveLength(0);
      expect(first.disconnected).toHaveLength(0);

      const controller = new AbortController();
      const second = { connected: 0, fatal: [] as RemoteProjectError[] };
      const abortedHandle = client.watch(
        {
          onConnected() {
            second.connected += 1;
          },
          onFatal(error) {
            second.fatal.push(error);
          }
        },
        { signal: controller.signal, initialReconnectMs: 5, maxReconnectMs: 10 }
      );
      await waitFor(() => second.connected >= 1 && opens === 2, 2000);
      controller.abort();
      await waitFor(() => closes >= 2, 2000);
      abortedHandle.close();
      expect(second.fatal).toHaveLength(0);
    } finally {
      await fake.close();
    }
  });
});

describe('RemoteProjectClient backend primitives', () => {
  it('queries only the hash index and revalidates only candidate files', async () => {
    const content = 'duplicate content\n';
    const fingerprint = computeFingerprint(content);
    const candidates = ['sections/dup1.tex', 'sections/dup2.tex', 'sections/stale.tex', 'sections/missing.tex'];
    const files: Record<string, string> = {
      'sections/dup1.tex': content,
      'sections/dup2.tex': content,
      'sections/stale.tex': 'changed on disk\n',
      'main.tex': 'unrelated main\n',
      'other.tex': 'unrelated other\n'
    };
    const candidateUrls: string[] = [];
    const fileRequests: string[] = [];
    let truncated = false;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url?.startsWith('/api/tex-candidates?')) {
        candidateUrls.push(req.url);
        expect(req.headers.authorization).toBe(`Bearer ${TOKEN}`);
        jsonResponse(res, 200, { hash: fingerprint.hash, candidates, truncated });
        return;
      }
      if (req.url?.startsWith('/api/file?path=')) {
        const requested = new URL(req.url, 'http://127.0.0.1').searchParams.get('path') ?? '';
        fileRequests.push(requested);
        if (requested === 'sections/missing.tex') {
          jsonResponse(res, 404, { error: { code: 'not_found', message: 'SECRET missing detail' } });
          return;
        }
        const text = files[requested] ?? '';
        jsonResponse(res, 200, {
          path: requested,
          content: text,
          hash: 'file-hash',
          mtimeMs: 1,
          size: text.length
        });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, {
          ...minimalState(),
          sourceFiles: ['main.tex', 'other.tex', ...candidates]
        });
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      expect(await client.locateByFingerprint(fingerprint)).toEqual(['sections/dup1.tex', 'sections/dup2.tex']);
      expect(candidateUrls).toEqual([`/api/tex-candidates?hash=${fingerprint.hash}`]);
      expect(fileRequests).toEqual(candidates);
      expect(fileRequests).not.toContain('main.tex');
      expect(fileRequests).not.toContain('other.tex');

      truncated = true;
      await expect(client.locateByFingerprint(fingerprint)).rejects.toMatchObject({
        code: 'candidate_limit'
      });
    } finally {
      await fake.close();
    }
  });

  it('accepts EOF chunks but rejects empty chunks before EOF and malformed ranges', async () => {
    let response: Record<string, unknown> = { rev: 'abcd', offset: 17, size: 17, length: 0, base64: '' };
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url?.startsWith('/api/pdf/abcd/chunk?')) {
        jsonResponse(res, 200, response);
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      expect(await client.readPdfChunk('abcd', 17, 4)).toEqual({
        rev: 'abcd',
        offset: 17,
        size: 17,
        length: 0,
        base64: ''
      });
      response = { rev: 'abcd', offset: 25, size: 17, length: 0, base64: '' };
      expect(await client.readPdfChunk('abcd', 25, 4)).toEqual({
        rev: 'abcd',
        offset: 25,
        size: 17,
        length: 0,
        base64: ''
      });
      response = { rev: 'abcd', offset: 0, size: 0, length: 0, base64: '' };
      expect(await client.readPdfChunk('abcd', 0, 4)).toEqual({
        rev: 'abcd',
        offset: 0,
        size: 0,
        length: 0,
        base64: ''
      });

      response = { rev: 'abcd', offset: 0, size: 17, length: 0, base64: '' };
      await expect(client.readPdfChunk('abcd', 0, 4)).rejects.toMatchObject({
        code: 'invalid_response'
      });
      response = { rev: 'abcd', offset: 0, size: 17, length: 5, base64: Buffer.from('12345').toString('base64') };
      await expect(client.readPdfChunk('abcd', 0, 4)).rejects.toMatchObject({
        code: 'invalid_response'
      });
      response = { rev: 'abcd', offset: 0, size: 17, length: 4, base64: '!!!!' };
      await expect(client.readPdfChunk('abcd', 0, 4)).rejects.toMatchObject({
        code: 'invalid_response'
      });
    } finally {
      await fake.close();
    }
  });

  it('refreshes state and validates project or file word count responses', async () => {
    const report = { stats: emptyStats(), sections: [], notices: [] };
    const refreshBodies: unknown[] = [];
    let refreshHeaders: http.IncomingHttpHeaders | undefined;
    const wordBodies: unknown[] = [];
    let wordHeaders: http.IncomingHttpHeaders | undefined;
    let malformedRefresh = false;
    let malformedReport = false;
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, minimalState());
        return;
      }
      if (req.url === '/api/refresh' && req.method === 'POST') {
        refreshHeaders = req.headers;
        void readBody(req).then(text => {
          refreshBodies.push(JSON.parse(text));
          jsonResponse(res, 200, { state: malformedRefresh ? {} : minimalState() });
        });
        return;
      }
      if (req.url === '/api/word-count' && req.method === 'POST') {
        wordHeaders = req.headers;
        void readBody(req).then(text => {
          wordBodies.push(JSON.parse(text));
          jsonResponse(res, 200, {
            report: malformedReport ? { stats: {}, sections: [], notices: [] } : report
          });
        });
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      await client.connect();
      const state = await client.refresh();
      expect(state.projectRoot).toBe(REMOTE_ROOT);
      expect(refreshHeaders?.['x-texpane-request']).toBe('1');
      expect(refreshHeaders?.['content-type']).toBe('application/json');
      expect(refreshHeaders?.authorization).toBe(`Bearer ${TOKEN}`);
      expect(refreshBodies).toEqual([{}]);

      expect(await client.wordCount()).toEqual(report);
      expect(await client.wordCount('sections/a.tex', true)).toEqual(report);
      expect(wordHeaders?.['x-texpane-request']).toBe('1');
      expect(wordHeaders?.['content-type']).toBe('application/json');
      expect(wordHeaders?.authorization).toBe(`Bearer ${TOKEN}`);
      expect(wordBodies).toEqual([{ refresh: false }, { file: 'sections/a.tex', refresh: true }]);

      await expect(client.wordCount('../escape.tex')).rejects.toMatchObject({ code: 'invalid_path' });
      await expect(client.wordCount('main.tex', 'yes' as never)).rejects.toMatchObject({
        code: 'invalid_params'
      });
      malformedRefresh = true;
      await expect(client.refresh()).rejects.toMatchObject({ code: 'invalid_response' });
      malformedReport = true;
      await expect(client.wordCount()).rejects.toMatchObject({ code: 'invalid_response' });
    } finally {
      await fake.close();
    }
  });
});

describe('RemoteProjectClient synthetic project round trip', () => {
  let tmp: string | null = null;
  let server: TexPaneServer | null = null;
  let info: TexPaneServerInfo;
  let oldPath: string | undefined;

  afterEach(async () => {
    if (oldPath !== undefined) process.env.PATH = oldPath;
    if (server) {
      await server.close();
      server = null;
    }
    if (tmp) {
      await removeDir(tmp);
      tmp = null;
    }
  });

  it('indexes, configures, compiles, transfers PDF chunks, syncs and watches over loopback HTTP', async () => {
    tmp = await makeTempDir();
    const fixture = await setupFixture(tmp);
    oldPath = process.env.PATH;
    process.env.PATH = `${fixture.binDir}:${oldPath}`;
    const started = await startTexPaneServer({
      projectRoot: fixture.root,
      stateDir: fixture.stateDir,
      staticDir: fixture.staticDir,
      token: TOKEN,
      watch: false,
      port: 0
    });
    server = started.server;
    info = started.info;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: info.url, token: TOKEN },
        expectedProjectRoot: info.projectRoot
      });
      const identity = await client.connect();
      expect(identity).toMatchObject({
        origin: `http://127.0.0.1:${info.port}`,
        projectRoot: info.projectRoot,
        serverVersion: TEXPANE_VERSION
      });

      const initial = await client.getState();
      expect(initial.mainFile).toBe('main.tex');
      expect(initial.sourceFiles).toContain('sections/a.tex');
      expect(initial.projectRoot).toBe(info.projectRoot);

      await writeText(fixture.root, 'later.tex', '\\section{Later}\nText\n');
      const refreshed = await client.refresh();
      expect(refreshed.sourceFiles).toContain('later.tex');
      expect(await client.locateByFingerprint(computeFingerprint('\\section{Later}\nText\n'))).toEqual([
        'later.tex'
      ]);
      const projectWords = await client.wordCount();
      expect(projectWords.sections.map(section => [section.file, section.title])).toEqual([['main.tex', 'One']]);
      expect(projectWords.stats.words.body.en).toBe(1);
      const fileWords = await client.wordCount('sections/a.tex', true);
      expect(fileWords.sections.map(section => [section.file, section.title])).toEqual([
        ['sections/a.tex', 'Part']
      ]);
      expect(fileWords.stats.words.body.en).toBe(1);
      await expect(client.wordCount('notes.txt')).rejects.toMatchObject({ code: 'invalid_params' });
      await expect(client.wordCount('../escape.tex')).rejects.toMatchObject({ code: 'invalid_path' });

      const aContent = '\\section{Part}\ntext\n';
      expect(await client.locateByFingerprint(computeFingerprint(aContent.replace(/\n/g, '\r\n')))).toEqual([
        'sections/a.tex'
      ]);
      expect(await client.locateByFingerprint(computeFingerprint('duplicate content\n'))).toEqual([
        'sections/dup1.tex',
        'sections/dup2.tex'
      ]);
      expect(await client.locateByFingerprint(computeFingerprint('not present\n'))).toEqual([]);
      await expect(
        client.locateByFingerprint({ length: 1, hash: 'nope', head: '', tail: '' })
      ).rejects.toMatchObject({ code: 'invalid_params' });

      const file = await client.readFile('sections/a.tex');
      expect(file.content).toBe(aContent);
      await expect(client.readFile('../escape.tex')).rejects.toMatchObject({ code: 'invalid_path' });
      await expect(client.readFile('/etc/passwd')).rejects.toMatchObject({ code: 'invalid_path' });

      const updated = await client.updateConfig({ trusted: true, compileMode: 'manual' });
      expect(updated.config).toMatchObject({ trusted: true, compileMode: 'manual' });
      expect(updated.state.trusted).toBe(true);

      const startedCompile = await client.compile();
      expect(['queued', 'running', 'success']).toContain(startedCompile.compile.status);
      let compiled = startedCompile;
      await waitFor(async () => {
        compiled = await client.getState();
        return compiled.compile.status === 'success' && compiled.pdf !== null;
      }, 8000);
      const rev = compiled.pdf!.rev;
      const log = await client.getLog();
      expect(log.fullLog).toContain('compiling main');

      const pieces: Buffer[] = [];
      let offset = 0;
      let total: number | null = null;
      for (;;) {
        const chunk = await client.readPdfChunk(rev, offset, 5);
        if (total === null) total = chunk.size;
        expect(chunk).toMatchObject({ rev, offset, size: total });
        const bytes = Buffer.from(chunk.base64, 'base64');
        expect(bytes.length).toBe(chunk.length);
        pieces.push(bytes);
        offset += bytes.length;
        if (offset >= total) break;
      }
      expect(Buffer.concat(pieces).toString('utf8')).toBe(PDF_TEXT);
      const tail = await client.readPdfChunk(rev, 14, 100);
      expect(Buffer.from(tail.base64, 'base64').toString('utf8')).toBe(PDF_TEXT.slice(14));
      const pdfSize = Buffer.byteLength(PDF_TEXT);
      expect(await client.readPdfChunk(rev, pdfSize, 100)).toEqual({
        rev,
        offset: pdfSize,
        size: pdfSize,
        length: 0,
        base64: ''
      });
      expect(await client.readPdfChunk(rev, pdfSize + 8, 100)).toEqual({
        rev,
        offset: pdfSize + 8,
        size: pdfSize,
        length: 0,
        base64: ''
      });
      await expect(client.readPdfChunk(rev, -1, 4)).rejects.toMatchObject({ code: 'invalid_params' });
      await expect(client.readPdfChunk(rev, 0, 0)).rejects.toMatchObject({ code: 'invalid_params' });
      await expect(client.readPdfChunk('bad!', 0, 4)).rejects.toMatchObject({ code: 'invalid_params' });
      await expect(client.readPdfChunk('stale-rev', 0, 4)).rejects.toMatchObject({
        code: 'stale_revision',
        status: 409
      });

      const forward = await client.forwardSync({ rev, file: 'main.tex', line: 3 });
      expect(forward).toMatchObject({ page: 1, x: 100, y: 88, width: 200, height: 12, file: 'main.tex', line: 3 });
      const reverse = await client.reverseSync({ rev, page: 1, x: 100, y: 200 });
      expect(reverse).toMatchObject({ file: 'main.tex', line: 3 });
      await expect(client.forwardSync({ rev: 'stale-rev', file: 'main.tex', line: 3 })).rejects.toMatchObject({
        code: 'stale_revision',
        status: 409
      });
      await expect(client.reverseSync({ rev: 'stale-rev', page: 1, x: 100, y: 200 })).rejects.toMatchObject({
        code: 'stale_revision',
        status: 409
      });

      const seen = {
        connected: 0,
        states: [] as ProjectState[],
        fatal: [] as RemoteProjectError[]
      };
      const handle = client.watch(
        {
          onConnected() {
            seen.connected += 1;
          },
          onState(state) {
            seen.states.push(state);
          },
          onFatal(error) {
            seen.fatal.push(error);
          }
        },
        { initialReconnectMs: 10, maxReconnectMs: 50 }
      );
      try {
        await waitFor(() => seen.connected >= 1 && seen.states.length >= 1, 5000);
        expect(seen.states[0]?.projectRoot).toBe(info.projectRoot);
        await client.updateConfig({ compileMode: 'auto' });
        await waitFor(() => seen.states.some(state => state.config.compileMode === 'auto'), 5000);
        expect(seen.fatal).toHaveLength(0);
      } finally {
        handle.close();
      }

      const calls = fetchSpy.mock.calls;
      expect(calls.some(([, init]) => (init?.method ?? 'GET').toUpperCase() === 'PUT')).toBe(false);
      expect(calls.some(([url]) => String(url).includes(TOKEN))).toBe(false);
      expect(calls.some(([url]) => String(url).includes('#'))).toBe(false);
      expect(
        Object.getOwnPropertyNames(RemoteProjectClient.prototype).some(name => /save|write/i.test(name))
      ).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('RemoteProjectClient workspace selection validation', () => {
  it('validates bounded project selection data in state responses and keeps root/version checks', async () => {
    const valid = workspaceSelection({
      directory: 'proj-a',
      projects: ['.', 'proj-a'],
      folders: ['.'],
      generation: 3
    });
    let served: Record<string, unknown> = workspaceState(valid);
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, served);
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      await client.connect();
      expect((await client.getState()).selection).toEqual(valid);

      const { directory: _directory, ...withoutDirectory } = valid;
      const { projects: _projects, ...withoutProjects } = valid;
      const { folders: _folders, ...withoutFolders } = valid;
      const { generation: _generation, ...withoutGeneration } = valid;
      const { truncated: _truncated, ...withoutTruncated } = valid;
      const badDirectories: unknown[] = [
        '',
        '/absolute',
        '../escape',
        'a/../b',
        'a//b',
        './a',
        'a/',
        '.git',
        'node_modules',
        'docs/paper',
        'a\\b',
        'a\u0000b',
        'a\nb',
        'x'.repeat(1025),
        42,
        ['proj-a']
      ];
      const malformed: Array<[string, Record<string, unknown>]> = [
        ['selection null', { ...minimalState(), selection: null }],
        ['selection string', { ...minimalState(), selection: 'proj-a' }],
        ['selection array', { ...minimalState(), selection: [] }],
        ['missing directory', { ...minimalState(), selection: withoutDirectory }],
        ['missing projects', { ...minimalState(), selection: withoutProjects }],
        ['missing folders', { ...minimalState(), selection: withoutFolders }],
        ['missing generation', { ...minimalState(), selection: withoutGeneration }],
        ['missing truncated', { ...minimalState(), selection: withoutTruncated }],
        ['generation zero', { ...minimalState(), selection: { ...valid, generation: 0 } }],
        ['generation negative', { ...minimalState(), selection: { ...valid, generation: -1 } }],
        ['generation fraction', { ...minimalState(), selection: { ...valid, generation: 1.5 } }],
        ['generation string', { ...minimalState(), selection: { ...valid, generation: '1' } }],
        ['generation null', { ...minimalState(), selection: { ...valid, generation: null } }],
        [
          'generation unsafe',
          { ...minimalState(), selection: { ...valid, generation: Number.MAX_SAFE_INTEGER + 1 } }
        ],
        ['truncated string', { ...minimalState(), selection: { ...valid, truncated: 'false' } }],
        ['projects not array', { ...minimalState(), selection: { ...valid, projects: 'proj-a' } }],
        ['folders not array', { ...minimalState(), selection: { ...valid, folders: {} } }],
        [
          'too many projects',
          {
            ...minimalState(),
            selection: {
              ...valid,
              projects: Array.from({ length: 1025 }, (_, index) => `p${index}`)
            }
          }
        ],
        [
          'too many folders',
          {
            ...minimalState(),
            selection: {
              ...valid,
              folders: Array.from({ length: 1025 }, (_, index) => `f${index}`)
            }
          }
        ],
        ['duplicate projects', { ...minimalState(), selection: { ...valid, projects: ['proj-a', 'proj-a'] } }],
        ['duplicate folders', { ...minimalState(), selection: { ...valid, folders: ['.', '.'] } }],
        ['malformed project entry', { ...minimalState(), selection: { ...valid, projects: ['../x'] } }],
        ['malformed folder entry', { ...minimalState(), selection: { ...valid, folders: ['/x'] } }],
        ['non-string project entry', { ...minimalState(), selection: { ...valid, projects: [1] } }],
        ['non-string folder entry', { ...minimalState(), selection: { ...valid, folders: [1] } }]
      ];
      for (const directory of badDirectories) {
        malformed.push([
          `directory ${JSON.stringify(directory)}`,
          { ...minimalState(), selection: { ...valid, directory } }
        ]);
      }
      for (const [label, state] of malformed) {
        served = state;
        const candidate = new RemoteProjectClient({
          endpoint: { url: fake.url, token: TOKEN },
          expectedProjectRoot: REMOTE_ROOT
        });
        await expect(candidate.connect(), label).rejects.toMatchObject({
          code: 'invalid_response',
          message: 'The remote service returned invalid project state.'
        });
        expect(candidate.connectedIdentity, label).toBeNull();
      }

      // A root directory selection is valid.
      served = workspaceState({ ...valid, directory: '.' });
      const rootClient = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      expect((await rootClient.connect()).projectRoot).toBe(REMOTE_ROOT);
      expect((await rootClient.getState()).selection?.directory).toBe('.');

      // Exact root and version checks remain in force for workspace states.
      served = { ...minimalState('/data/workspace/other'), selection: valid };
      const wrongRoot = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      await expect(wrongRoot.connect()).rejects.toMatchObject({ code: 'project_mismatch' });

      served = { ...workspaceState(valid), serverVersion: '9.9.9-secret' };
      const wrongVersion = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const caught = await wrongVersion.connect().catch((err: unknown) => err);
      expect(caught).toMatchObject({ code: 'version_mismatch' });
      expect((caught as RemoteProjectError).message).not.toContain('9.9.9-secret');
    } finally {
      await fake.close();
    }
  });

  it('selects a project with the expected generation and validated response', async () => {
    const requests: Array<{
      method: string | undefined;
      url: string;
      headers: http.IncomingHttpHeaders;
      body: unknown;
    }> = [];
    const servedState: Record<string, unknown> = workspaceState(workspaceSelection());
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, servedState);
        return;
      }
      if (req.url === '/api/select-project' && req.method === 'POST') {
        void readBody(req).then(text => {
          const body = JSON.parse(text) as { directory: string; generation: number };
          requests.push({ method: req.method, url: req.url ?? '', headers: req.headers, body });
          if (body.directory === 'mismatch') {
            jsonResponse(res, 200, {
              state: workspaceState(workspaceSelection({ directory: 'proj-a', generation: body.generation + 1 }))
            });
            return;
          }
          if (body.directory === 'missing-selection') {
            jsonResponse(res, 200, { state: minimalState() });
            return;
          }
          if (body.directory === 'malformed-selection') {
            jsonResponse(res, 200, {
              state: workspaceState(workspaceSelection({ directory: '../escape', generation: 2 }))
            });
            return;
          }
          if (body.directory === 'stale') {
            jsonResponse(res, 409, {
              error: { code: 'stale_generation', message: 'secret remote detail' }
            });
            return;
          }
          jsonResponse(res, 200, {
            state: workspaceState(
              workspaceSelection({
                directory: body.directory,
                generation: body.generation + 1
              })
            )
          });
        });
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      await client.connect();

      const badDirectories: unknown[] = [
        '',
        '/absolute',
        '../escape',
        'a/../b',
        'a//b',
        './a',
        'a/',
        '.git',
        'docs/paper',
        'a\\b',
        'a\u0000b',
        'x'.repeat(1025),
        42,
        null
      ];
      for (const directory of badDirectories) {
        await expect(
          client.selectProject(directory as unknown as string, 1),
          JSON.stringify(directory)
        ).rejects.toMatchObject({ code: 'invalid_params' });
      }
      for (const generation of [0, -1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1]) {
        await expect(
          client.selectProject('proj-a', generation as unknown as number),
          JSON.stringify(generation)
        ).rejects.toMatchObject({ code: 'invalid_params' });
      }
      expect(requests).toHaveLength(0);

      const selected = await client.selectProject('proj-a', 1);
      expect(selected.selection).toMatchObject({ directory: 'proj-a', generation: 2 });
      expect(selected.projectRoot).toBe(REMOTE_ROOT);
      expect(client.connectedIdentity?.projectRoot).toBe(REMOTE_ROOT);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        method: 'POST',
        url: '/api/select-project',
        body: { directory: 'proj-a', generation: 1 }
      });
      expect(requests[0]?.headers['x-texpane-request']).toBe('1');
      expect(requests[0]?.headers['content-type']).toBe('application/json');
      expect(requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(requests[0]?.url.includes(TOKEN)).toBe(false);

      await expect(client.selectProject('mismatch', 1)).rejects.toMatchObject({
        code: 'invalid_response',
        message: 'The remote service returned an invalid project selection.'
      });
      await expect(client.selectProject('missing-selection', 1)).rejects.toMatchObject({
        code: 'invalid_response',
        message: 'The remote service returned an invalid project selection.'
      });
      await expect(client.selectProject('malformed-selection', 1)).rejects.toMatchObject({
        code: 'invalid_response',
        message: 'The remote service returned invalid project state.'
      });
      const stale = await client.selectProject('stale', 1).catch((err: unknown) => err);
      expect(stale).toMatchObject({ code: 'stale_generation', status: 409 });
      expect((stale as RemoteProjectError).message).not.toContain('secret');
      expect((stale as RemoteProjectError).message).toBe(
        'The remote workspace selection changed; reload and try again.'
      );
      expect(Object.getOwnPropertyNames(RemoteProjectClient.prototype)).toContain('selectProject');
    } finally {
      await fake.close();
    }
  });

  it('sends explicit generation headers for project actions and validates them locally', async () => {
    const requests: Array<{
      method: string | undefined;
      url: string;
      headers: http.IncomingHttpHeaders;
      body: unknown;
    }> = [];
    const state = workspaceState(workspaceSelection({ directory: 'proj-a', generation: 7 }));
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, state);
        return;
      }
      if (req.method === 'PATCH' && req.url === '/api/config') {
        void readBody(req).then(text => {
          const body = JSON.parse(text) as unknown;
          requests.push({ method: req.method, url: req.url ?? '', headers: req.headers, body });
          jsonResponse(res, 200, {
            config: { main: null, engine: 'pdflatex', compileMode: 'manual', trusted: true },
            state: { ...state, trusted: true }
          });
        });
        return;
      }
      if (req.method === 'POST' && (req.url === '/api/compile' || req.url === '/api/compile/stop')) {
        void readBody(req).then(text => {
          const body = JSON.parse(text) as unknown;
          requests.push({ method: req.method, url: req.url ?? '', headers: req.headers, body });
          jsonResponse(
            res,
            req.url === '/api/compile' ? 202 : 200,
            req.url === '/api/compile' ? { started: true, queued: false, state } : { ok: true, state }
          );
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/api/word-count') {
        void readBody(req).then(text => {
          const body = JSON.parse(text) as unknown;
          requests.push({ method: req.method, url: req.url ?? '', headers: req.headers, body });
          jsonResponse(res, 200, {
            report: { stats: emptyStats(), sections: [], notices: [] }
          });
        });
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      await client.connect();

      const invalidGenerations: unknown[] = [0, -1, 1.5, '7', null, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1];
      for (const generation of invalidGenerations) {
        await expect(
          client.updateConfig({ trusted: true }, generation as unknown as number),
          `updateConfig ${String(generation)}`
        ).rejects.toMatchObject({ code: 'invalid_params' });
        await expect(
          client.compile(generation as unknown as number),
          `compile ${String(generation)}`
        ).rejects.toMatchObject({ code: 'invalid_params' });
        await expect(
          client.stopCompile(generation as unknown as number),
          `stopCompile ${String(generation)}`
        ).rejects.toMatchObject({ code: 'invalid_params' });
        await expect(
          client.wordCount(undefined, false, generation as unknown as number),
          `wordCount ${String(generation)}`
        ).rejects.toMatchObject({ code: 'invalid_params' });
      }
      expect(requests).toHaveLength(0);

      // Without a generation, no header is sent (standalone server compatibility).
      await client.updateConfig({ trusted: true });
      await client.compile();
      await client.stopCompile();
      await client.wordCount('main.tex', true);
      expect(requests).toHaveLength(4);
      expect(requests.every(entry => entry.headers['x-texpane-generation'] === undefined)).toBe(true);

      requests.length = 0;
      await client.updateConfig({ trusted: true, ignored: 'not forwarded' } as never, 7);
      await client.compile(7);
      await client.stopCompile(7);
      await client.wordCount(undefined, false, 7);
      await client.wordCount('main.tex', true, 7);
      expect(requests).toHaveLength(5);
      expect(requests.map(entry => [entry.method, entry.url])).toEqual([
        ['PATCH', '/api/config'],
        ['POST', '/api/compile'],
        ['POST', '/api/compile/stop'],
        ['POST', '/api/word-count'],
        ['POST', '/api/word-count']
      ]);
      expect(requests.every(entry => entry.headers['x-texpane-generation'] === '7')).toBe(true);
      expect(requests.every(entry => entry.headers['x-texpane-request'] === '1')).toBe(true);
      expect(requests.every(entry => entry.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
      expect(requests.every(entry => !entry.url.includes(TOKEN))).toBe(true);
      expect(requests[0]?.body).toEqual({ trusted: true });
      expect(requests[1]?.body).toEqual({});
      expect(requests[2]?.body).toEqual({});
      expect(requests[3]?.body).toEqual({ refresh: false });
      expect(requests[4]?.body).toEqual({ refresh: true, file: 'main.tex' });
    } finally {
      await fake.close();
    }
  });

  it('rejects malformed selection data in the event stream before dispatching it', async () => {
    const validEvent = workspaceState(workspaceSelection({ directory: 'proj-a', generation: 2 }));
    const malformedEvent = workspaceState(workspaceSelection({ directory: '../escape', generation: 3 }));
    const fake = await listen((req, res) => {
      if (req.url === '/api/health') {
        jsonResponse(res, 200, { ok: true, name: 'texpane', version: TEXPANE_VERSION, protocol: 2 });
        return;
      }
      if (req.url === '/api/state') {
        jsonResponse(res, 200, workspaceState());
        return;
      }
      if (req.url === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: state\ndata: ${JSON.stringify(validEvent)}\n\n`);
        res.write(`event: state\ndata: ${JSON.stringify(malformedEvent)}\n\n`);
        return;
      }
      jsonResponse(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
    });
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: fake.url, token: TOKEN },
        expectedProjectRoot: REMOTE_ROOT
      });
      const seen = { states: [] as ProjectState[], fatal: [] as RemoteProjectError[] };
      const handle = client.watch(
        {
          onState(state) {
            seen.states.push(state);
          },
          onFatal(error) {
            seen.fatal.push(error);
          }
        },
        { initialReconnectMs: 1, maxReconnectMs: 2, sleep: async () => undefined }
      );
      try {
        await waitFor(() => seen.fatal.length === 1, 3000);
        expect(seen.states).toHaveLength(1);
        expect(seen.states[0]?.selection).toMatchObject({ directory: 'proj-a', generation: 2 });
        expect(seen.fatal[0]).toMatchObject({
          code: 'invalid_response',
          message: 'The remote service returned invalid project state.'
        });
      } finally {
        handle.close();
      }
    } finally {
      await fake.close();
    }
  });
});

describe('RemoteProjectClient workspace flow', () => {
  let tmp: string | null = null;
  let server: TexPaneServer | null = null;
  let info: TexPaneServerInfo;
  let oldPath: string | undefined;

  afterEach(async () => {
    if (oldPath !== undefined) process.env.PATH = oldPath;
    if (server) {
      await server.close();
      server = null;
    }
    if (tmp) {
      await removeDir(tmp);
      tmp = null;
    }
  });

  it('switches projects within one connection with root, trust, stale-generation and SSE isolation', async () => {
    tmp = await makeTempDir();
    const fixture = await setupFixture(tmp);
    const workspace = path.join(tmp, 'workspace');
    await writeText(
      workspace,
      'proj-a/main.tex',
      '\\documentclass{article}\n\\begin{document}\n\\section{Alpha}\nAlpha body\n\\end{document}\n'
    );
    await writeText(workspace, 'proj-a/a-only.tex', '\\section{A Only}\nA only body\n');
    await writeText(
      workspace,
      'proj-b/main.tex',
      '\\documentclass{article}\n\\begin{document}\n\\section{Beta}\nBeta body\n\\end{document}\n'
    );
    await writeText(workspace, 'proj-b/b-only.tex', '\\section{B Only}\nB only body\n');
    oldPath = process.env.PATH;
    process.env.PATH = `${fixture.binDir}:${oldPath}`;
    const started = await startTexPaneServer({
      projectRoot: workspace,
      workspace: true,
      stateDir: fixture.stateDir,
      staticDir: fixture.staticDir,
      token: TOKEN,
      watch: false,
      port: 0
    });
    server = started.server;
    info = started.info;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const client = new RemoteProjectClient({
        endpoint: { url: info.url, token: TOKEN },
        expectedProjectRoot: info.projectRoot
      });
      const identity = await client.connect();
      expect(identity.projectRoot).toBe(info.projectRoot);
      let state = await client.getState();
      expect(state.projectRoot).toBe(info.projectRoot);
      expect(state.selection).toEqual({
        directory: null,
        projects: ['proj-a', 'proj-b'],
        folders: ['.'],
        generation: 1,
        truncated: false
      });

      // No selection fails cleanly for project-scoped calls, while refresh rescans discovery.
      await expect(client.readFile('main.tex')).rejects.toMatchObject({ code: 'no_project', status: 409 });
      await expect(client.compile()).rejects.toMatchObject({ code: 'no_project', status: 409 });
      await expect(client.wordCount()).rejects.toMatchObject({ code: 'no_project', status: 409 });
      await writeText(
        workspace,
        'proj-c/main.tex',
        '\\documentclass{article}\n\\begin{document}\n\\section{Gamma}\nGamma body\n\\end{document}\n'
      );
      const refreshed = await client.refresh();
      expect(refreshed.selection).toMatchObject({
        directory: null,
        projects: ['proj-a', 'proj-b', 'proj-c'],
        generation: 1
      });

      // Record the project sources; selection and reads must not write to them.
      const beforeSources = await snapshotTree(workspace);

      await expect(client.selectProject('proj-a', 2)).rejects.toMatchObject({
        code: 'stale_generation',
        status: 409
      });
      await expect(client.selectProject('../proj-a', 1)).rejects.toMatchObject({ code: 'invalid_params' });

      // The workspace root itself is a valid manual folder choice.
      const rootSelected = await client.selectProject('.', 1);
      expect(rootSelected.projectRoot).toBe(info.projectRoot);
      expect(rootSelected.selection).toMatchObject({ directory: '.', generation: 2 });
      expect((await client.readFile('proj-a/a-only.tex')).content).toContain('A only body');

      // Select project A.
      state = await client.selectProject('proj-a', 2);
      expect(state.projectRoot).toBe(info.projectRoot);
      expect(state.selection).toMatchObject({ directory: 'proj-a', generation: 3 });
      expect(state.mainFile).toBe('main.tex');
      expect(state.sourceFiles).toContain('a-only.tex');
      expect(state.sourceFiles).not.toContain('b-only.tex');
      expect(state.trusted).toBe(false);
      expect((await client.readFile('a-only.tex')).content).toBe('\\section{A Only}\nA only body\n');
      await expect(client.readFile('b-only.tex')).rejects.toMatchObject({ code: 'not_found' });

      const updated = await client.updateConfig({ trusted: true, compileMode: 'manual' }, 3);
      expect(updated.state.projectRoot).toBe(info.projectRoot);
      expect(updated.state.selection).toMatchObject({ directory: 'proj-a', generation: 3 });
      expect(updated.config.trusted).toBe(true);
      expect(updated.state.trusted).toBe(true);
      let compiled = await client.compile(3);
      expect(compiled.projectRoot).toBe(info.projectRoot);
      expect(compiled.selection).toMatchObject({ directory: 'proj-a', generation: 3 });
      await waitFor(async () => {
        compiled = await client.getState();
        return compiled.compile.status === 'success' && compiled.pdf !== null;
      }, 8000);
      expect(compiled.projectRoot).toBe(info.projectRoot);
      expect(compiled.selection).toMatchObject({ directory: 'proj-a', generation: 3 });
      expect(compiled.pdf).toMatchObject({ mainFile: 'main.tex' });
      expect((await client.getLog()).fullLog).toContain('compiling main');
      expect((await client.wordCount(undefined, false, 3)).sections.map(section => section.title)).toEqual([
        'Alpha'
      ]);

      // Switch to project B: same transport root, separate files, no inherited trust.
      state = await client.selectProject('proj-b', 3);
      expect(state.projectRoot).toBe(info.projectRoot);
      expect(state.selection).toMatchObject({ directory: 'proj-b', generation: 4 });
      expect(state.mainFile).toBe('main.tex');
      expect(state.sourceFiles).toContain('b-only.tex');
      expect(state.sourceFiles).not.toContain('a-only.tex');
      expect(state.trusted).toBe(false);
      expect(state.config.trusted).toBe(false);
      expect(state.pdf).toBeNull();
      expect((await client.readFile('b-only.tex')).content).toBe('\\section{B Only}\nB only body\n');
      await expect(client.readFile('a-only.tex')).rejects.toMatchObject({ code: 'not_found' });

      // Delayed actions carrying project A's generation (or none) are rejected before side
      // effects: project B's trust and build state remain untouched.
      await expect(client.updateConfig({ trusted: true }, 3)).rejects.toMatchObject({
        code: 'stale_generation',
        status: 409
      });
      await expect(client.updateConfig({ trusted: true })).rejects.toMatchObject({
        code: 'stale_generation',
        status: 409
      });
      await expect(client.compile(3)).rejects.toMatchObject({ code: 'stale_generation', status: 409 });
      await expect(client.compile()).rejects.toMatchObject({ code: 'stale_generation', status: 409 });
      await expect(client.stopCompile(3)).rejects.toMatchObject({ code: 'stale_generation', status: 409 });
      await expect(client.stopCompile()).rejects.toMatchObject({ code: 'stale_generation', status: 409 });
      await expect(client.wordCount(undefined, false, 3)).rejects.toMatchObject({
        code: 'stale_generation',
        status: 409
      });
      await expect(client.wordCount()).rejects.toMatchObject({ code: 'stale_generation', status: 409 });
      const afterRejected = await client.getState();
      expect(afterRejected.selection).toMatchObject({ directory: 'proj-b', generation: 4 });
      expect(afterRejected.trusted).toBe(false);
      expect(afterRejected.config.trusted).toBe(false);
      expect(afterRejected.compile).toMatchObject({
        status: 'idle',
        running: false,
        runCount: 0,
        pdfRev: null
      });
      expect(afterRejected.pdf).toBeNull();

      await expect(client.compile(4)).rejects.toMatchObject({ code: 'untrusted', status: 409 });
      expect((await client.wordCount(undefined, false, 4)).sections.map(section => section.title)).toEqual([
        'Beta'
      ]);
      await expect(client.selectProject('proj-a', 3)).rejects.toMatchObject({
        code: 'stale_generation',
        status: 409
      });
      expect((await client.getState()).selection).toMatchObject({
        directory: 'proj-b',
        generation: 4
      });

      // Switching back restores project A's own trust decision and files.
      state = await client.selectProject('proj-a', 4);
      expect(state.projectRoot).toBe(info.projectRoot);
      expect(state.selection).toMatchObject({ directory: 'proj-a', generation: 5 });
      expect(state.trusted).toBe(true);
      expect(state.sourceFiles).toContain('a-only.tex');
      expect((await client.readFile('a-only.tex')).content).toBe('\\section{A Only}\nA only body\n');

      // No project source was written or touched by selection, reads, config or compilation.
      expect(await snapshotTree(workspace)).toEqual(beforeSources);

      // SSE events stay anchored to the workspace and follow selection changes.
      const seen = {
        connected: 0,
        states: [] as ProjectState[],
        fatal: [] as RemoteProjectError[]
      };
      const handle = client.watch(
        {
          onConnected() {
            seen.connected += 1;
          },
          onState(next) {
            seen.states.push(next);
          },
          onFatal(error) {
            seen.fatal.push(error);
          }
        },
        { initialReconnectMs: 10, maxReconnectMs: 50 }
      );
      try {
        await waitFor(() => seen.connected >= 1 && seen.states.length >= 1, 5000);
        expect(seen.states[0]?.projectRoot).toBe(info.projectRoot);
        expect(seen.states[0]?.selection).toMatchObject({ directory: 'proj-a', generation: 5 });
        state = await client.selectProject('proj-b', 5);
        expect(state.selection).toMatchObject({ directory: 'proj-b', generation: 6 });
        await waitFor(
          () =>
            seen.states.some(
              entry =>
                entry.projectRoot === info.projectRoot &&
                entry.selection?.directory === 'proj-b' &&
                entry.selection.generation === 6
            ),
          5000
        );
        expect(
          seen.states
            .filter(entry => entry.selection?.directory === 'proj-b')
            .every(entry => entry.projectRoot === info.projectRoot)
        ).toBe(true);
        expect(seen.fatal).toHaveLength(0);
      } finally {
        handle.close();
      }

      const calls = fetchSpy.mock.calls;
      expect(calls.some(([url]) => String(url).endsWith('/api/select-project'))).toBe(true);
      expect(calls.some(([, init]) => (init?.method ?? 'GET').toUpperCase() === 'PUT')).toBe(false);
      expect(calls.some(([url]) => String(url).includes(TOKEN))).toBe(false);
      expect(calls.some(([url]) => String(url).includes('#'))).toBe(false);
      expect(
        Object.getOwnPropertyNames(RemoteProjectClient.prototype).some(name => /save|write/i.test(name))
      ).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
