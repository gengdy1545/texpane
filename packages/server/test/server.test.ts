import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_REVISION_RANGE_BYTES,
  ProjectError,
  sha256Hex,
  type ProjectSession,
  type WorkspaceSession
} from '@texpane/core';
import { startTexPaneServer, TexPaneServer, type TexPaneServerInfo } from '../src/server.js';
import { makeTempDir, removeDir, waitFor, writeText } from '../../../tests/helpers/fs.js';

let tmp: string;
let root: string;
let stateDir: string;
let staticDir: string;
let binDir: string;
let server: TexPaneServer | null = null;
let info: TexPaneServerInfo;
let oldPath: string | undefined;
const TOKEN = 'test-token-1234567890';

async function setupTools(): Promise<void> {
  binDir = path.join(tmp, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  const pdf = path.join(tmp, 'fixture.pdf');
  await fs.writeFile(pdf, '%PDF-1.4 fixture\n');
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
if grep -q "BROKEN" "$last"; then
  printf './main.tex:2: Undefined control sequence.\\nl.2 \\\\bad\\n' > "$outdir/$base.log"
  exit 1
fi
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
}

async function setupStatic(): Promise<void> {
  staticDir = path.join(tmp, 'web');
  await writeText(staticDir, 'index.html', '<!doctype html><title>TeXPane test</title>');
  await writeText(staticDir, 'app.js', 'console.log("app");');
  await writeText(staticDir, 'pdf-assets/standard_fonts/a.pfb', 'font');
  await writeText(staticDir, 'secret.txt', 'nope');
}

async function start(extra: Record<string, unknown> = {}): Promise<TexPaneServerInfo> {
  const started = await startTexPaneServer({
    projectRoot: root,
    stateDir,
    staticDir,
    token: TOKEN,
    watch: false,
    port: 0,
    ...extra
  });
  server = started.server;
  info = started.info;
  return info;
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${TOKEN}`, ...extra };
}

function mutationHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...authHeaders(),
    'X-TexPane-Request': '1',
    'Content-Type': 'application/json',
    ...extra
  };
}

async function login(): Promise<string> {
  const res = await fetch(`${info.url}api/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-TexPane-Request': '1' },
    body: JSON.stringify({ token: TOKEN })
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie') ?? '';
  expect(cookie).toContain(`texpane_session_${info.port}=`);
  expect(cookie.toLowerCase()).toContain('httponly');
  expect(cookie.toLowerCase()).toContain('samesite=strict');
  return cookie.split(';')[0]!;
}

function rawRequest(
  options: http.RequestOptions,
  body?: string
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(options, res => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
          headers: res.headers
        })
      );
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

beforeEach(async () => {
  tmp = await makeTempDir();
  root = path.join(tmp, 'project');
  stateDir = path.join(tmp, 'state');
  await fs.mkdir(root, { recursive: true });
  await writeText(
    root,
    'main.tex',
    '\\documentclass{article}\n\\begin{document}\n\\section{One}\nHello\n\\end{document}\n'
  );
  await writeText(root, 'sections/a.tex', '\\section{Part}\ntext\n');
  await writeText(root, 'private/secret.tex', 'secret');
  await writeText(root, '.git/config.tex', 'secret');
  await writeText(root, 'notes.txt', 'not source');
  await setupTools();
  await setupStatic();
  oldPath = process.env.PATH;
  process.env.PATH = `${binDir}:${oldPath}`;
});

afterEach(async () => {
  process.env.PATH = oldPath;
  if (server) {
    await server.close();
    server = null;
  }
  await removeDir(tmp);
});

describe('TexPaneServer security', () => {
  it('rejects non-loopback hosts at construction', () => {
    expect(() => new TexPaneServer({ projectRoot: root, stateDir, host: '0.0.0.0' })).toThrow(/loopback/);
  });

  it('requires authentication for API and accepts cookie or bearer token', async () => {
    await start();
    let res = await fetch(`${info.url}api/state`);
    expect(res.status).toBe(401);
    res = await fetch(`${info.url}api/state`, { headers: { Authorization: 'Bearer wrong' } });
    expect(res.status).toBe(401);

    res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    const state = (await res.json()) as { mainFile: string; trusted: boolean };
    expect(state.mainFile).toBe('main.tex');
    expect(state.trusted).toBe(false);

    const cookie = await login();
    res = await fetch(`${info.url}api/state`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);

    res = await fetch(`${info.url}api/logout`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(res.status).toBe(200);
    res = await fetch(`${info.url}api/state`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(401);
  });

  it('rejects wrong token without setting a cookie', async () => {
    await start();
    const res = await fetch(`${info.url}api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'nope' })
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('validates Host, Origin, Sec-Fetch-Site, request header and content type', async () => {
    await start();
    const port = info.port;
    let raw = await rawRequest({
      host: '127.0.0.1',
      port,
      path: '/api/state',
      method: 'GET',
      headers: { Host: 'evil.example', Authorization: `Bearer ${TOKEN}` }
    });
    expect(raw.status).toBe(403);
    expect(raw.body).toContain('bad_host');

    raw = await rawRequest({
      host: '127.0.0.1',
      port,
      path: '/api/state',
      method: 'GET',
      headers: { Host: `127.0.0.1:${port}`, Origin: 'http://evil.example', Authorization: `Bearer ${TOKEN}` }
    });
    expect(raw.status).toBe(403);
    expect(raw.body).toContain('bad_origin');

    let res = await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:1' },
      body: JSON.stringify({ trusted: true })
    });
    expect(res.status).toBe(403);

    res = await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ trusted: true })
    });
    expect(res.status).toBe(403);

    res = await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ trusted: true })
    });
    expect(res.status).toBe(403);

    res = await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'text/plain' },
      body: JSON.stringify({ trusted: true })
    });
    expect(res.status).toBe(415);
  });

  it('restricts file access to allowed project paths and writes', async () => {
    await start();
    let res = await fetch(`${info.url}api/file?path=sections/a.tex`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    const file = (await res.json()) as { content: string; hash: string; path: string };
    expect(file.path).toBe('sections/a.tex');
    expect(file.content).toContain('Part');

    for (const bad of ['../outside.tex', 'private/secret.tex', '.git/config.tex', 'notes.txt', '/etc/passwd']) {
      res = await fetch(`${info.url}api/file?path=${encodeURIComponent(bad)}`, { headers: authHeaders() });
      expect([400, 403, 404]).toContain(res.status);
      expect(JSON.stringify(await res.json())).not.toContain('secret');
    }

    // Conflict returns 409 with current disk content.
    await writeText(root, 'sections/a.tex', '\\section{Part}\nexternal change\n');
    res = await fetch(`${info.url}api/file`, {
      method: 'PUT',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'sections/a.tex', content: 'mine', expectedHash: file.hash })
    });
    expect(res.status).toBe(409);
    const conflict = (await res.json()) as { currentContent: string; error: { code: string } };
    expect(conflict.currentContent).toContain('external change');
    expect(conflict.error.code).toBe('conflict');
  });

  it('serves only whitelisted static files and PDF assets, with security headers', async () => {
    await start();
    let res = await fetch(`${info.url}index.html`);
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    res = await fetch(`${info.url}secret.txt`);
    expect(res.status).toBe(404);
    res = await fetch(`${info.url}pdf-assets/standard_fonts/a.pfb`);
    expect(res.status).toBe(200);
    res = await fetch(`${info.url}pdf-assets/../secret.txt`);
    expect(res.status).toBe(404);
    res = await fetch(`${info.url}pdf-assets/%2e%2e/secret.txt`);
    expect(res.status).toBe(404);
    res = await fetch(`${info.url}pdf-assets/standard_fonts/..%2F..%2F..%2Fsecret.txt`);
    expect(res.status).toBe(404);
  });
});

describe('TexPaneServer workflow', () => {
  it('trusts, compiles, serves the PDF revision and SyncTeX endpoints', async () => {
    await start();
    let res = await fetch(`${info.url}api/compile`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(res.status).toBe(409); // not trusted

    res = await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ trusted: true, compileMode: 'manual', engine: 'xelatex' })
    });
    expect(res.status).toBe(200);
    const patched = (await res.json()) as {
      config: { engine: string; trusted: boolean };
      state: { config: { engine: string } };
    };
    expect(patched.config.engine).toBe('xelatex');
    expect(patched.config.trusted).toBe(true);
    expect(patched.state.config.engine).toBe('xelatex');
    expect(patched.state).not.toHaveProperty('effective');
    const response = await fetch(`${info.url}api/config`, { headers: authHeaders() });
    expect(response.status).toBe(200);
    const resolved = (await response.json()) as { command: string[] };
    expect(resolved.command).toContain('-xelatex');

    res = await fetch(`${info.url}api/compile`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(res.status).toBe(202);
    await waitFor(async () => {
      const stateRes = await fetch(`${info.url}api/state`, { headers: authHeaders() });
      const state = (await stateRes.json()) as { compile: { status: string }; pdf: { rev: string } | null };
      return state.compile.status === 'success' && state.pdf !== null;
    }, 5000);
    const stateRes = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    const state = (await stateRes.json()) as { pdf: { rev: string; url: string; hasSynctex: boolean } };
    expect(state.pdf.url).toBe(`/api/pdf/${state.pdf.rev}`);
    expect(state.pdf.hasSynctex).toBe(true);

    res = await fetch(`${info.url}${state.pdf.url.replace(/^\//, '')}`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
    res = await fetch(`${info.url}api/pdf/../../etc/passwd`, { headers: authHeaders() });
    expect(res.status).toBe(404);

    res = await fetch(`${info.url}api/sync/forward`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: 'main.tex', line: 3, column: 0 })
    });
    expect(res.status).toBe(200);
    const forward = (await res.json()) as {
      result: { page: number; x: number; y: number; width: number; height: number; file: string };
    };
    expect(forward.result).toMatchObject({ page: 1, x: 100, y: 88, width: 200, height: 12, file: 'main.tex' });

    res = await fetch(`${info.url}api/sync/reverse`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: 1, x: 100, y: 200 })
    });
    expect(res.status).toBe(200);
    const reverse = (await res.json()) as { result: { file: string; line: number; column: number | null } };
    expect(reverse.result).toEqual({ file: 'main.tex', line: 3, column: null });

    res = await fetch(`${info.url}api/sync/forward`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: '../evil.tex', line: 3 })
    });
    expect(res.status).toBe(400);
  });

  it('serves bounded PDF revision chunks and rejects stale SyncTeX revisions', async () => {
    await start();
    await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ trusted: true, compileMode: 'manual' })
    });
    await fetch(`${info.url}api/compile`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: '{}'
    });
    await waitFor(async () => {
      const response = await fetch(`${info.url}api/state`, { headers: authHeaders() });
      const state = (await response.json()) as { compile: { status: string }; pdf: { rev: string } | null };
      return state.compile.status === 'success' && state.pdf !== null;
    }, 5000);
    const stateResponse = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    const state = (await stateResponse.json()) as { pdf: { rev: string } };
    const rev = state.pdf.rev;

    let res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=0&length=6`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    const chunk = (await res.json()) as {
      rev: string;
      offset: number;
      size: number;
      length: number;
      base64: string;
    };
    expect(chunk).toMatchObject({ rev, offset: 0, size: 17, length: 6 });
    expect(Buffer.from(chunk.base64, 'base64').toString('utf8')).toBe('%PDF-1');

    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=6&length=100`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    const rest = (await res.json()) as { offset: number; length: number; base64: string };
    expect(rest).toMatchObject({ offset: 6, length: 11 });
    expect(Buffer.from(rest.base64, 'base64').toString('utf8')).toBe('.4 fixture\n');

    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=17&length=4`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rev, offset: 17, size: 17, length: 0, base64: '' });
    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=25&length=4`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rev, offset: 25, size: 17, length: 0, base64: '' });

    const session = (server as unknown as { session: ProjectSession }).session;
    const emptyBeforeEof = vi
      .spyOn(session, 'readRevisionRange')
      .mockResolvedValueOnce({ bytes: Buffer.alloc(0), size: 17, offset: 0 });
    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=0&length=4`, { headers: authHeaders() });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
    emptyBeforeEof.mockRestore();

    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=0&length=1`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=-1&length=1`, { headers: authHeaders() });
    expect(res.status).toBe(400);
    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=0&length=0`, { headers: authHeaders() });
    expect(res.status).toBe(400);
    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=0&length=${MAX_REVISION_RANGE_BYTES + 1}`, {
      headers: authHeaders()
    });
    expect(res.status).toBe(400);
    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=0&length=4`);
    expect(res.status).toBe(401);
    res = await fetch(`${info.url}api/pdf/other-rev/chunk?offset=0&length=4`, { headers: authHeaders() });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');

    res = await fetch(`${info.url}api/sync/forward`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: 'main.tex', line: 3, rev })
    });
    expect(res.status).toBe(200);
    res = await fetch(`${info.url}api/sync/forward`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: 'main.tex', line: 3, rev: 'stale-rev' })
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
    res = await fetch(`${info.url}api/sync/reverse`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: 1, x: 100, y: 200, rev: 'stale-rev' })
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
  });

  it('rechecks PDF revision after in-flight SyncTeX and chunk lookups settle', async () => {
    await start();
    const headers = { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' };
    await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trusted: true, compileMode: 'manual' })
    });
    await fetch(`${info.url}api/compile`, { method: 'POST', headers, body: '{}' });
    await waitFor(async () => {
      const response = await fetch(`${info.url}api/state`, { headers: authHeaders() });
      const state = (await response.json()) as { compile: { status: string }; pdf: { rev: string } | null };
      return state.compile.status === 'success' && state.pdf !== null;
    }, 5000);
    const session = (server as unknown as { session: ProjectSession }).session;
    const compileAgain = async (): Promise<void> => {
      const before = session.getPdfInfo()?.rev;
      session.enqueueCompile('manual');
      await session.whenIdle();
      expect(session.getPdfInfo()?.rev).not.toBe(before);
    };
    const post = (route: string, body: Record<string, unknown>) =>
      fetch(`${info.url}${route.replace(/^\//, '')}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      });

    const originalForward = session.forwardSync.bind(session);
    const forwardRaceSpy = vi.spyOn(session, 'forwardSync').mockImplementation(async (file, line, column) => {
      const hit = await originalForward(file, line, column);
      await compileAgain();
      return hit;
    });
    let rev = session.getPdfInfo()!.rev;
    let res = await post('/api/sync/forward', { file: 'main.tex', line: 3, rev });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
    forwardRaceSpy.mockRestore();

    const forwardFailureSpy = vi.spyOn(session, 'forwardSync').mockImplementation(async () => {
      await compileAgain();
      throw new ProjectError('sync_unavailable', 'Lookup failed against the previous PDF.');
    });
    rev = session.getPdfInfo()!.rev;
    res = await post('/api/sync/forward', { file: 'main.tex', line: 3, rev });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
    forwardFailureSpy.mockRestore();

    const forwardErrorSpy = vi
      .spyOn(session, 'forwardSync')
      .mockRejectedValue(new ProjectError('sync_unavailable', 'Still the current PDF.'));
    rev = session.getPdfInfo()!.rev;
    res = await post('/api/sync/forward', { file: 'main.tex', line: 3, rev });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('sync_unavailable');
    forwardErrorSpy.mockRestore();

    const originalReverse = session.reverseSync.bind(session);
    const reverseRaceSpy = vi.spyOn(session, 'reverseSync').mockImplementation(async (page, x, y) => {
      const hit = await originalReverse(page, x, y);
      await compileAgain();
      return hit;
    });
    rev = session.getPdfInfo()!.rev;
    res = await post('/api/sync/reverse', { page: 1, x: 100, y: 200, rev });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
    reverseRaceSpy.mockRestore();

    const reverseFailureSpy = vi.spyOn(session, 'reverseSync').mockImplementation(async () => {
      await compileAgain();
      throw new ProjectError('sync_unavailable', 'Lookup failed against the previous PDF.');
    });
    rev = session.getPdfInfo()!.rev;
    res = await post('/api/sync/reverse', { page: 1, x: 100, y: 200, rev });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
    reverseFailureSpy.mockRestore();

    const originalRead = session.readRevisionRange.bind(session);
    const readRaceSpy = vi
      .spyOn(session, 'readRevisionRange')
      .mockImplementation(async (targetRev, offset, length) => {
        const range = await originalRead(targetRev, offset, length);
        await compileAgain();
        return range;
      });
    rev = session.getPdfInfo()!.rev;
    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=0&length=4`, { headers: authHeaders() });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
    readRaceSpy.mockRestore();

    const readNullRaceSpy = vi.spyOn(session, 'readRevisionRange').mockImplementation(async () => {
      await compileAgain();
      return null;
    });
    rev = session.getPdfInfo()!.rev;
    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=0&length=4`, { headers: authHeaders() });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
    readNullRaceSpy.mockRestore();

    const readNullSpy = vi.spyOn(session, 'readRevisionRange').mockResolvedValue(null);
    rev = session.getPdfInfo()!.rev;
    res = await fetch(`${info.url}api/pdf/${rev}/chunk?offset=0&length=4`, { headers: authHeaders() });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
    readNullSpy.mockRestore();
  });

  it('serves authenticated bounded .tex candidate lookups and refreshes derived state', async () => {
    await writeText(root, 'sections/dup1.tex', 'duplicate content\n');
    await writeText(root, 'sections/dup2.tex', 'duplicate content\n');
    await writeText(root, 'private/secret.tex', 'duplicate content\n');
    await writeText(root, 'notes.txt', 'duplicate content\n');
    for (let index = 0; index < 65; index += 1) {
      await writeText(root, `many/f${String(index).padStart(2, '0')}.tex`, 'many duplicate\n');
    }
    await start();

    const hash = sha256Hex('duplicate content\n');
    let res = await fetch(`${info.url}api/tex-candidates?hash=${hash}`);
    expect(res.status).toBe(401);
    for (const bad of ['', 'nope', 'A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64)]) {
      res = await fetch(`${info.url}api/tex-candidates?hash=${encodeURIComponent(bad)}`, {
        headers: authHeaders()
      });
      expect(res.status, bad).toBe(400);
    }
    res = await fetch(`${info.url}api/tex-candidates?hash=${hash}`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      hash,
      candidates: ['sections/dup1.tex', 'sections/dup2.tex'],
      truncated: false
    });

    const manyHash = sha256Hex('many duplicate\n');
    res = await fetch(`${info.url}api/tex-candidates?hash=${manyHash}`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    const many = (await res.json()) as { candidates: string[]; truncated: boolean };
    expect(many.candidates).toHaveLength(64);
    expect(many.truncated).toBe(true);
    expect(many.candidates.every(file => file.startsWith('many/') && file.endsWith('.tex'))).toBe(true);

    await writeText(root, 'later.tex', '\\section{Later}\nText\n');
    res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    expect(((await res.json()) as { sourceFiles: string[] }).sourceFiles).not.toContain('later.tex');
    const mutationHeaders = {
      ...authHeaders(),
      'X-TexPane-Request': '1',
      'Content-Type': 'application/json'
    };
    res = await fetch(`${info.url}api/refresh`, { method: 'POST', headers: mutationHeaders, body: '{}' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { state: { sourceFiles: string[] } }).state.sourceFiles).toContain('later.tex');
    res = await fetch(`${info.url}api/refresh`, {
      method: 'POST',
      headers: { 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(res.status).toBe(401);
  });

  it('counts project and file words through the authenticated server counter', async () => {
    await start();
    const headers = { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' };
    let res = await fetch(`${info.url}api/word-count`, {
      method: 'POST',
      headers,
      body: JSON.stringify({})
    });
    expect(res.status).toBe(200);
    const project = (await res.json()) as {
      report: {
        stats: { words: { body: { en: number; zh: number }; headings: { en: number } } };
        sections: Array<{ file: string; title: string }>;
        notices: string[];
      };
    };
    expect(project.report.sections.map(section => [section.file, section.title])).toEqual([['main.tex', 'One']]);
    expect(project.report.stats.words.body.en).toBe(1);
    expect(project.report.stats.words.headings.en).toBe(1);

    res = await fetch(`${info.url}api/word-count`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ file: 'sections/a.tex', refresh: true })
    });
    expect(res.status).toBe(200);
    const fileReport = (await res.json()) as {
      report: {
        stats: { words: { body: { en: number }; headings: { en: number } } };
        sections: Array<{ file: string; title: string }>;
      };
    };
    expect(fileReport.report.sections.map(section => [section.file, section.title])).toEqual([
      ['sections/a.tex', 'Part']
    ]);
    expect(fileReport.report.stats.words.body.en).toBe(1);
    expect(fileReport.report.stats.words.headings.en).toBe(1);

    for (const payload of [
      { file: '../escape.tex' },
      { file: 'notes.txt' },
      { file: 'missing.tex' },
      { refresh: 'yes' }
    ]) {
      res = await fetch(`${info.url}api/word-count`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_params');
    }
    res = await fetch(`${info.url}api/word-count`, {
      method: 'POST',
      headers: { 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(res.status).toBe(401);
  });

  it('streams state events over SSE and logs compile output', async () => {
    await start();
    const controller = new AbortController();
    const res = await fetch(`${info.url}api/events`, { headers: authHeaders(), signal: controller.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 3000;
    while (!text.includes('event: state') && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    expect(text).toContain('event: state');
    expect(text).toContain('"mainFile":"main.tex"');
    controller.abort();

    await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ trusted: true, compileMode: 'manual' })
    });
    await fetch(`${info.url}api/compile`, {
      method: 'POST',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: '{}'
    });
    await waitFor(async () => {
      const r = await fetch(`${info.url}api/log`, { headers: authHeaders() });
      const body = (await r.json()) as { log: string };
      return body.log.length > 0;
    }, 5000);
  });
});

describe('TexPaneServer workspace mode', () => {
  async function makeWorkspace(projects: string[] = ['proj-a', 'proj-b']): Promise<string> {
    const workspace = path.join(tmp, 'workspace');
    for (const dir of projects) {
      const label = dir.replace(/[^a-z0-9]+/gi, '-').slice(0, 80);
      await writeText(
        workspace,
        dir === '.' ? 'main.tex' : `${dir}/main.tex`,
        `\\documentclass{article}\n\\begin{document}\n\\section{${label} Title}\n${label} body text\n\\end{document}\n`
      );
      await writeText(
        workspace,
        dir === '.' ? 'extra.tex' : `${dir}/only-${label}.tex`,
        `\\section{${label} Extra}\n${label} extra text\n`
      );
    }
    return workspace;
  }

  async function postJson(
    route: string,
    body: unknown,
    headers: Record<string, string> = mutationHeaders()
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const res = await fetch(`${info.url}${route.replace(/^\//, '')}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  }

  function startSse(res: Response): {
    events: Array<{ event: string; data: unknown }>;
    cancel: () => void;
  } {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const events: Array<{ event: string; data: unknown }> = [];
    let buffer = '';
    const pump = async (): Promise<void> => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let event = 'message';
          const dataLines: string[] = [];
          for (const line of block.split('\n')) {
            if (!line || line.startsWith(':')) continue;
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            events.push({ event, data: JSON.parse(dataLines.join('\n')) });
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    };
    void pump().catch(() => undefined);
    return { events, cancel: () => void reader.cancel().catch(() => undefined) };
  }

  it('starts a standalone server without workspace selection', async () => {
    await start();
    const res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    const state = (await res.json()) as Record<string, unknown>;
    expect(state).not.toHaveProperty('selection');
    const select = await postJson('/api/select-project', { directory: '.', generation: 1 });
    expect(select.status).toBe(409);
    expect(select.data.error).toMatchObject({ code: 'workspace_required' });
  });

  it('switches workspace projects with root, trust and selection isolation', async () => {
    const workspace = await makeWorkspace();
    await start({ projectRoot: workspace, workspace: true });

    let res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    const initial = (await res.json()) as {
      projectRoot: string;
      selection?: {
        directory: string | null;
        projects: string[];
        folders: string[];
        generation: number;
        truncated: boolean;
      };
      files: unknown[];
      sourceFiles: string[];
      trusted: boolean;
    };
    expect(initial.projectRoot).toBe(info.projectRoot);
    expect(initial.selection).toEqual({
      directory: null,
      projects: ['proj-a', 'proj-b'],
      folders: ['.'],
      generation: 1,
      truncated: false
    });
    expect(initial.files).toEqual([]);
    expect(initial.sourceFiles).toEqual([]);
    expect(initial.trusted).toBe(false);

    // No selection: project-scoped endpoints fail cleanly without touching any project.
    res = await fetch(`${info.url}api/file?path=main.tex`, { headers: authHeaders() });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('no_project');
    res = await fetch(`${info.url}api/config`, { headers: authHeaders() });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('no_project');
    res = await fetch(`${info.url}api/log`, { headers: authHeaders() });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('no_project');
    res = await fetch(`${info.url}api/tex-candidates?hash=${'a'.repeat(64)}`, {
      headers: authHeaders()
    });
    expect(res.status).toBe(409);
    res = await fetch(`${info.url}api/pdf/abcd/chunk?offset=0&length=4`, { headers: authHeaders() });
    expect(res.status).toBe(409);
    const noSelectionCompile = await postJson('/api/compile', {});
    expect(noSelectionCompile.status).toBe(409);
    expect(noSelectionCompile.data.error).toMatchObject({ code: 'no_project' });
    const noSelectionWords = await postJson('/api/word-count', {});
    expect(noSelectionWords.status).toBe(409);
    expect(noSelectionWords.data.error).toMatchObject({ code: 'no_project' });

    // Refresh rescans discovery even without a selected project.
    await writeText(
      workspace,
      'proj-c/main.tex',
      '\\documentclass{article}\n\\begin{document}\n\\section{proj-c Title}\nBody\n\\end{document}\n'
    );
    const refreshed = await postJson('/api/refresh', {});
    expect(refreshed.status).toBe(200);
    expect(
      (refreshed.data.state as { selection: { directory: string | null; projects: string[] } }).selection
    ).toMatchObject({ directory: null, projects: ['proj-a', 'proj-b', 'proj-c'] });

    // Select project A.
    let selected = await postJson('/api/select-project', { directory: 'proj-a', generation: 1 });
    expect(selected.status).toBe(200);
    let state = selected.data.state as {
      projectRoot: string;
      projectName: string;
      trusted: boolean;
      config: { trusted: boolean };
      selection: { directory: string | null; generation: number; projects: string[] };
      sourceFiles: string[];
      mainFile: string | null;
      files: Array<{ name: string; path: string; children?: Array<{ name: string }> }>;
      pdf: { rev: string; mainFile: string } | null;
      compile: { status: string };
    };
    expect(state.projectRoot).toBe(info.projectRoot);
    expect(state.selection).toMatchObject({ directory: 'proj-a', generation: 2 });
    expect(state.mainFile).toBe('main.tex');
    expect(state.sourceFiles).toContain('only-proj-a.tex');
    expect(state.sourceFiles).not.toContain('only-proj-b.tex');
    expect(state.trusted).toBe(false);
    expect(state.pdf).toBeNull();

    res = await fetch(`${info.url}api/file?path=main.tex`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { content: string }).content).toContain('proj-a Title');
    res = await fetch(`${info.url}api/file?path=only-proj-b.tex`, { headers: authHeaders() });
    expect([400, 403, 404]).toContain(res.status);

    // Trust only project A and compile it.
    res = await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: mutationHeaders({ 'X-TexPane-Generation': '2' }),
      body: JSON.stringify({ trusted: true, compileMode: 'manual' })
    });
    expect(res.status).toBe(200);
    const patched = (await res.json()) as { config: { trusted: boolean }; state: { trusted: boolean } };
    expect(patched.config.trusted).toBe(true);
    expect(patched.state.trusted).toBe(true);
    const compiled = await postJson('/api/compile', {}, mutationHeaders({ 'X-TexPane-Generation': '2' }));
    expect(compiled.status).toBe(202);
    expect((compiled.data.state as { selection: { directory: string | null } }).selection.directory).toBe(
      'proj-a'
    );
    await waitFor(async () => {
      const stateRes = await fetch(`${info.url}api/state`, { headers: authHeaders() });
      const body = (await stateRes.json()) as { compile: { status: string }; pdf: unknown };
      return body.compile.status === 'success' && body.pdf !== null;
    }, 5000);
    res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    state = (await res.json()) as typeof state;
    expect(state.projectRoot).toBe(info.projectRoot);
    expect(state.pdf).toMatchObject({ mainFile: 'main.tex' });
    expect(state.selection).toMatchObject({ directory: 'proj-a', generation: 2 });

    // Switch to project B: same transport root, separate files, config and trust.
    selected = await postJson('/api/select-project', { directory: 'proj-b', generation: 2 });
    expect(selected.status).toBe(200);
    state = selected.data.state as typeof state;
    expect(state.projectRoot).toBe(info.projectRoot);
    expect(state.selection).toMatchObject({ directory: 'proj-b', generation: 3 });
    expect(state.mainFile).toBe('main.tex');
    expect(state.sourceFiles).toContain('only-proj-b.tex');
    expect(state.sourceFiles).not.toContain('only-proj-a.tex');
    expect(state.trusted).toBe(false);
    expect(state.config.trusted).toBe(false);
    expect(state.pdf).toBeNull();
    res = await fetch(`${info.url}api/file?path=main.tex`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { content: string }).content).toContain('proj-b Title');
    res = await fetch(`${info.url}api/file?path=only-proj-a.tex`, { headers: authHeaders() });
    expect([400, 403, 404]).toContain(res.status);
    const untrustedCompile = await postJson('/api/compile', {}, mutationHeaders({ 'X-TexPane-Generation': '3' }));
    expect(untrustedCompile.status).toBe(409);
    expect(untrustedCompile.data.error).toMatchObject({ code: 'untrusted' });

    // Switching back restores project A's own trust decision.
    selected = await postJson('/api/select-project', { directory: 'proj-a', generation: 3 });
    expect(selected.status).toBe(200);
    state = selected.data.state as typeof state;
    expect(state.selection).toMatchObject({ directory: 'proj-a', generation: 4 });
    expect(state.trusted).toBe(true);
    expect(state.sourceFiles).toContain('only-proj-a.tex');
    expect(state.projectRoot).toBe(info.projectRoot);
  });

  it('auto-selects a single discovered project without a generation bump', async () => {
    const workspace = await makeWorkspace(['proj-a']);
    await start({ projectRoot: workspace, workspace: true });
    const res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    const state = (await res.json()) as {
      projectRoot: string;
      mainFile: string | null;
      selection: { directory: string | null; projects: string[]; generation: number };
    };
    expect(state.projectRoot).toBe(info.projectRoot);
    expect(state.selection).toMatchObject({ directory: 'proj-a', projects: ['proj-a'], generation: 1 });
    expect(state.mainFile).toBe('main.tex');
    const same = await postJson('/api/select-project', { directory: 'proj-a', generation: 1 });
    expect(same.status).toBe(200);
    expect((same.data.state as typeof state).selection).toMatchObject({
      directory: 'proj-a',
      generation: 1
    });
  });

  it('rejects malformed, stale and concurrent project selections', async () => {
    const workspace = await makeWorkspace();
    await start({ projectRoot: workspace, workspace: true });

    // POST guards: authentication, mutation header, content type and method.
    let guarded = await postJson(
      '/api/select-project',
      { directory: 'proj-a', generation: 1 },
      { 'X-TexPane-Request': '1', 'Content-Type': 'application/json' }
    );
    expect(guarded.status).toBe(401);
    guarded = await postJson(
      '/api/select-project',
      { directory: 'proj-a', generation: 1 },
      { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }
    );
    expect(guarded.status).toBe(403);
    expect(guarded.data.error).toMatchObject({ code: 'missing_request_header' });
    guarded = await postJson(
      '/api/select-project',
      { directory: 'proj-a', generation: 1 },
      { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'text/plain' }
    );
    expect(guarded.status).toBe(415);
    const getRes = await fetch(`${info.url}api/select-project`, { headers: authHeaders() });
    expect(getRes.status).toBe(404);

    // Malformed directories.
    const badDirectories: unknown[] = [
      '../escape',
      '/absolute',
      'a/../b',
      'a//b',
      './a',
      'a/',
      '',
      '.git',
      'node_modules',
      'docs/paper',
      'a\\b',
      'a\u0000b',
      'a\nb',
      'x'.repeat(1025),
      42,
      null,
      ['proj-a'],
      { directory: 'proj-a' }
    ];
    for (const directory of badDirectories) {
      const bad = await postJson('/api/select-project', { directory, generation: 1 });
      expect(bad.status, JSON.stringify(directory)).toBe(400);
      expect((bad.data.error as { code: string }).code, JSON.stringify(directory)).toBe('invalid_params');
    }

    // Malformed generations.
    const badGenerations: unknown[] = [0, -1, 1.5, '1', null, true, [], Number.MAX_SAFE_INTEGER + 1];
    for (const generation of badGenerations) {
      const bad = await postJson('/api/select-project', { directory: 'proj-a', generation });
      expect(bad.status, JSON.stringify(generation)).toBe(400);
      expect((bad.data.error as { code: string }).code, JSON.stringify(generation)).toBe('invalid_params');
    }
    const missingGeneration = await postJson('/api/select-project', { directory: 'proj-a' });
    expect(missingGeneration.status).toBe(400);

    // Stale generation leaves the selection untouched.
    let stale = await postJson('/api/select-project', { directory: 'proj-a', generation: 2 });
    expect(stale.status).toBe(409);
    expect(stale.data.error).toMatchObject({ code: 'stale_generation' });

    // Unsafe or missing selection targets are refused by core path validation.
    let res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    let state = (await res.json()) as { selection: { directory: string | null; generation: number } };
    expect(state.selection).toMatchObject({ directory: null, generation: 1 });
    let target = await postJson('/api/select-project', { directory: 'missing', generation: 1 });
    expect(target.status).toBe(404);
    target = await postJson('/api/select-project', { directory: 'proj-a/main.tex', generation: 1 });
    expect(target.status).toBe(403);
    res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    state = (await res.json()) as typeof state;
    expect(state.selection).toMatchObject({ directory: null, generation: 1 });

    // Concurrent selections with the same generation: exactly one wins.
    const [first, second] = await Promise.all([
      postJson('/api/select-project', { directory: 'proj-a', generation: 1 }),
      postJson('/api/select-project', { directory: 'proj-b', generation: 1 })
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = first.status === 409 ? first : second;
    expect(loser.data.error).toMatchObject({ code: 'stale_generation' });
    const winner = first.status === 200 ? 'proj-a' : 'proj-b';
    res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    state = (await res.json()) as typeof state;
    expect(state.selection).toMatchObject({ directory: winner, generation: 2 });

    stale = await postJson('/api/select-project', {
      directory: winner === 'proj-a' ? 'proj-b' : 'proj-a',
      generation: 1
    });
    expect(stale.status).toBe(409);
    expect(stale.data.error).toMatchObject({ code: 'stale_generation' });
  });

  it('enforces project generation before workspace mutations and disables file writes', async () => {
    const workspace = await makeWorkspace();
    await start({ projectRoot: workspace, workspace: true });

    let selected = await postJson('/api/select-project', { directory: 'proj-a', generation: 1 });
    expect(selected.status).toBe(200);
    let res = await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: mutationHeaders({ 'X-TexPane-Generation': '2' }),
      body: JSON.stringify({ trusted: true, compileMode: 'manual' })
    });
    expect(res.status).toBe(200);

    // Switch A -> B before A's delayed actions arrive.
    selected = await postJson('/api/select-project', { directory: 'proj-b', generation: 2 });
    expect(selected.status).toBe(200);
    expect((selected.data.state as { selection: { generation: number } }).selection.generation).toBe(3);

    const staleActions: Array<{
      label: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [
      {
        label: 'PATCH config',
        headers: mutationHeaders({ 'X-TexPane-Generation': '2' }),
        body: { trusted: true }
      },
      {
        label: 'compile',
        headers: mutationHeaders({ 'X-TexPane-Generation': '2' }),
        body: {}
      },
      {
        label: 'stop',
        headers: mutationHeaders({ 'X-TexPane-Generation': '2' }),
        body: {}
      },
      {
        label: 'word count',
        headers: mutationHeaders({ 'X-TexPane-Generation': '2' }),
        body: {}
      }
    ];
    for (const action of staleActions) {
      const route =
        action.label === 'PATCH config'
          ? '/api/config'
          : action.label === 'compile'
            ? '/api/compile'
            : action.label === 'stop'
              ? '/api/compile/stop'
              : '/api/word-count';
      const method = action.label === 'PATCH config' ? 'PATCH' : 'POST';
      res = await fetch(`${info.url}${route.slice(1)}`, {
        method,
        headers: action.headers,
        body: JSON.stringify(action.body)
      });
      expect(res.status, action.label).toBe(409);
      expect(((await res.json()) as { error: { code: string } }).error.code, action.label).toBe(
        'stale_generation'
      );

      // Missing generation is rejected too: the server never infers the latest selection.
      const missingHeaders = mutationHeaders();
      delete missingHeaders['X-TexPane-Generation'];
      res = await fetch(`${info.url}${route.slice(1)}`, {
        method,
        headers: missingHeaders,
        body: JSON.stringify(action.body)
      });
      expect(res.status, `${action.label} missing`).toBe(409);
      expect(((await res.json()) as { error: { code: string } }).error.code, `${action.label} missing`).toBe(
        'stale_generation'
      );
    }

    for (const header of ['abc', '0', '-1', '2.0', '01']) {
      res = await fetch(`${info.url}api/config`, {
        method: 'PATCH',
        headers: mutationHeaders({ 'X-TexPane-Generation': header }),
        body: JSON.stringify({ trusted: true })
      });
      expect(res.status, header).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code, header).toBe('invalid_params');
    }

    // B's trust and build state are unchanged by every rejected action.
    res = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    const state = (await res.json()) as {
      trusted: boolean;
      config: { trusted: boolean };
      selection: { directory: string | null; generation: number };
      compile: { status: string; running: boolean; runCount: number; pdfRev: string | null };
      pdf: unknown;
    };
    expect(state.selection).toMatchObject({ directory: 'proj-b', generation: 3 });
    expect(state.trusted).toBe(false);
    expect(state.config.trusted).toBe(false);
    expect(state.compile).toMatchObject({ status: 'idle', running: false, runCount: 0, pdfRev: null });
    expect(state.pdf).toBeNull();

    // File writes are disabled in workspace mode; project sources stay untouched.
    const sourceBefore = await fs.readFile(path.join(workspace, 'proj-b', 'only-proj-b.tex'), 'utf8');
    res = await fetch(`${info.url}api/file`, {
      method: 'PUT',
      headers: mutationHeaders({ 'X-TexPane-Generation': '3' }),
      body: JSON.stringify({ path: 'only-proj-b.tex', content: 'overwritten' })
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('forbidden');
    expect(await fs.readFile(path.join(workspace, 'proj-b', 'only-proj-b.tex'), 'utf8')).toBe(sourceBefore);

    // The generation header is optional on reads, but when supplied it is enforced.
    res = await fetch(`${info.url}api/file?path=main.tex`, {
      headers: authHeaders({ 'X-TexPane-Generation': '2' })
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_generation');
    res = await fetch(`${info.url}api/file?path=main.tex`, {
      headers: authHeaders({ 'X-TexPane-Generation': '3' })
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { content: string }).content).toContain('proj-b Title');

    // A matching generation still authorizes the action on the currently selected project.
    res = await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: mutationHeaders({ 'X-TexPane-Generation': '3' }),
      body: JSON.stringify({ trusted: true, compileMode: 'manual' })
    });
    expect(res.status).toBe(200);
    const trustedB = await postJson('/api/compile', {}, mutationHeaders({ 'X-TexPane-Generation': '3' }));
    expect(trustedB.status).toBe(202);
    await waitFor(async () => {
      const stateRes = await fetch(`${info.url}api/state`, { headers: authHeaders() });
      const body = (await stateRes.json()) as { compile: { status: string }; pdf: unknown };
      return body.compile.status === 'success' && body.pdf !== null;
    }, 5000);
  });

  it('streams workspace state transitions over SSE without relaying old project events', async () => {
    const workspace = await makeWorkspace();
    await start({ projectRoot: workspace, workspace: true });
    const controller = new AbortController();
    const res = await fetch(`${info.url}api/events`, {
      headers: authHeaders(),
      signal: controller.signal
    });
    expect(res.status).toBe(200);
    const stream = startSse(res);
    try {
      await waitFor(
        () =>
          stream.events.some(
            event =>
              event.event === 'state' &&
              (event.data as { selection?: { directory: string | null } }).selection?.directory === null
          ),
        4000
      );
      const initial = stream.events.find(event => event.event === 'state')!.data as {
        projectRoot: string;
        selection: { directory: string | null; generation: number };
        sourceFiles: string[];
      };
      expect(initial.projectRoot).toBe(info.projectRoot);
      expect(initial.selection).toMatchObject({ directory: null, generation: 1 });
      expect(initial.sourceFiles).toEqual([]);

      let selected = await postJson('/api/select-project', { directory: 'proj-a', generation: 1 });
      expect(selected.status).toBe(200);
      await waitFor(
        () =>
          stream.events.some(
            event =>
              event.event === 'state' &&
              (event.data as { selection?: { directory: string | null } }).selection?.directory === 'proj-a'
          ),
        4000
      );
      const stateA = stream.events
        .filter(event => event.event === 'state')
        .map(
          event =>
            event.data as {
              projectRoot: string;
              selection: { directory: string | null; generation: number };
              sourceFiles: string[];
            }
        )
        .find(entry => entry.selection.directory === 'proj-a')!;
      expect(stateA.projectRoot).toBe(info.projectRoot);
      expect(stateA.selection).toMatchObject({ directory: 'proj-a', generation: 2 });
      expect(stateA.sourceFiles).toContain('only-proj-a.tex');
      expect(stateA.sourceFiles).not.toContain('only-proj-b.tex');

      const workspaceSession = (server as unknown as { workspaceSession: WorkspaceSession }).workspaceSession;
      const oldChild = workspaceSession.current!;
      const beforeCount = stream.events.length;
      selected = await postJson('/api/select-project', { directory: 'proj-b', generation: 2 });
      expect(selected.status).toBe(200);
      await waitFor(
        () =>
          stream.events.some(
            event =>
              event.event === 'state' &&
              (event.data as { selection?: { directory: string | null } }).selection?.directory === 'proj-b'
          ),
        4000
      );
      const stateB = stream.events
        .filter(event => event.event === 'state')
        .map(
          event =>
            event.data as {
              projectRoot: string;
              selection: { directory: string | null; generation: number };
              sourceFiles: string[];
            }
        )
        .find(entry => entry.selection.directory === 'proj-b')!;
      expect(stateB.projectRoot).toBe(info.projectRoot);
      expect(stateB.selection).toMatchObject({ directory: 'proj-b', generation: 3 });
      expect(stateB.sourceFiles).toContain('only-proj-b.tex');
      expect(stateB.sourceFiles).not.toContain('only-proj-a.tex');

      // A late event emitted by the replaced child must never reach the workspace stream.
      const afterSwitchCount = stream.events.length;
      expect(afterSwitchCount).toBeGreaterThan(beforeCount);
      const staleEmitter = (
        oldChild as unknown as {
          emitter: { emit: (event: string, payload: unknown) => boolean };
        }
      ).emitter;
      staleEmitter.emit('state', oldChild.getState());
      staleEmitter.emit('file-changed', {
        path: 'only-proj-a.tex',
        hash: null,
        mtimeMs: null,
        origin: 'delete',
        at: Date.now()
      });
      staleEmitter.emit('compile-log', 'stale proj-a log');
      await new Promise(resolve => setTimeout(resolve, 150));
      const afterStale = stream.events.slice(afterSwitchCount);
      expect(afterStale.some(event => event.event === 'compile-log')).toBe(false);
      expect(
        afterStale.some(
          event => event.event === 'file-changed' && (event.data as { path?: string }).path === 'only-proj-a.tex'
        )
      ).toBe(false);
      expect(
        afterStale.some(
          event =>
            event.event === 'state' &&
            (event.data as { selection?: { directory: string | null } }).selection?.directory === 'proj-a'
        )
      ).toBe(false);

      // Current-child events still stream with project-relative paths.
      await workspaceSession.current!.saveFile('only-proj-b.tex', '\\section{Updated B}\n');
      await waitFor(
        () =>
          stream.events.some(
            event => event.event === 'file-changed' && (event.data as { path?: string }).path === 'only-proj-b.tex'
          ),
        4000
      );
    } finally {
      stream.cancel();
      controller.abort();
    }
  });
});

describe('launch URL token lifecycle', () => {
  it('keeps the token only in the #token fragment and off query/network paths', async () => {
    await start();
    const launch = server!.launchUrl();
    const parsed = new URL(launch);
    expect(parsed.origin).toBe(`http://127.0.0.1:${info.port}`);
    expect(parsed.pathname).toBe('/');
    expect(parsed.search).toBe('');
    expect(parsed.hash).toBe(`#token=${encodeURIComponent(TOKEN)}`);
    expect(launch).not.toContain('?');
    expect(info.url).toBe(`http://127.0.0.1:${info.port}/`);
    expect(info.url).not.toContain(TOKEN);
    expect(server!.url).not.toContain(TOKEN);

    // Static entry, health response and error bodies must not reflect the launch token.
    let res = await fetch(info.url);
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await res.text()).not.toContain(TOKEN);

    res = await fetch(`${info.url}api/health`);
    expect(res.status).toBe(200);
    const healthText = await res.text();
    expect(healthText).not.toContain(TOKEN);
    expect(JSON.parse(healthText)).toMatchObject({ ok: true, name: 'texpane', protocol: 2, auth: false });

    // The token is not accepted from a query parameter on normal network paths.
    res = await fetch(`${info.url}api/state?token=${encodeURIComponent(TOKEN)}`);
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(TOKEN);

    // The web app reads the fragment and exchanges it once for an HttpOnly SameSite=Strict cookie.
    const fragmentToken = decodeURIComponent(new URL(launch).hash.slice('#token='.length));
    expect(fragmentToken).toBe(TOKEN);
    res = await fetch(`${info.url}api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-TexPane-Request': '1' },
      body: JSON.stringify({ token: fragmentToken })
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`texpane_session_${info.port}=`);
    expect(setCookie.toLowerCase()).toContain('httponly');
    expect(setCookie.toLowerCase()).toContain('samesite=strict');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Max-Age=43200');
    const cookie = setCookie.split(';')[0]!;
    res = await fetch(`${info.url}api/state`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(TOKEN);

    // Logout invalidates the cookie, but the launch token stays valid for this server process.
    res = await fetch(`${info.url}api/logout`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(res.status).toBe(200);
    res = await fetch(`${info.url}api/state`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(401);
    res = await fetch(`${info.url}api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-TexPane-Request': '1' },
      body: JSON.stringify({ token: fragmentToken })
    });
    expect(res.status).toBe(200);
  });

  it('percent-encodes arbitrary launch tokens inside the fragment only', async () => {
    const weird = 'a+b/c= &?';
    await start({ token: weird });
    const launch = server!.launchUrl();
    expect(launch).not.toContain('?');
    expect(new URL(launch).search).toBe('');
    expect(new URL(launch).hash).toBe(`#token=${encodeURIComponent(weird)}`);
    expect(decodeURIComponent(new URL(launch).hash.slice('#token='.length))).toBe(weird);
  });
});

describe('bin/texpane launcher', () => {
  it('discovers a Node 24+ via nvm and does not contain pinned machine paths', async () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    const launcherSource = await fs.readFile(path.join(repoRoot, 'bin/texpane'), 'utf8');
    expect(launcherSource).not.toContain('/root/');
    expect(launcherSource).not.toContain('/data/');

    const sandbox = path.join(tmp, 'launcher');
    await fs.mkdir(path.join(sandbox, 'bin'), { recursive: true });
    await fs.mkdir(path.join(sandbox, 'dist', 'server'), { recursive: true });
    await fs.mkdir(path.join(sandbox, 'dist', 'web'), { recursive: true });
    const launcher = path.join(sandbox, 'bin', 'texpane');
    await fs.copyFile(path.join(repoRoot, 'bin/texpane'), launcher);
    await fs.chmod(launcher, 0o755);
    await writeText(sandbox, 'dist/web/index.html', '<!doctype html><title>stub</title>');
    await writeText(
      sandbox,
      'dist/server/texpane-server.mjs',
      'console.log(JSON.stringify({ node: process.version, argv: process.argv.slice(2) }));\n'
    );

    // An executable that fails the Node >= 24 check, simulating an older default node on PATH.
    const oldBin = path.join(tmp, 'old-bin');
    await fs.mkdir(oldBin, { recursive: true });
    const oldNode = path.join(oldBin, 'node');
    await fs.writeFile(oldNode, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    const makeNvm = async (root: string): Promise<void> => {
      const binDir = path.join(root, 'versions', 'node', 'v24.0.0', 'bin');
      await fs.mkdir(binDir, { recursive: true });
      await fs.symlink(process.execPath, path.join(binDir, 'node'));
    };

    // HOME-based ~/.nvm discovery with NVM_DIR/NVM_BIN/TEXPANE_NODE unset.
    const home = path.join(tmp, 'home');
    await makeNvm(path.join(home, '.nvm'));
    let res = spawnSync(launcher, ['--project', 'demo', '--json'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        NVM_DIR: '',
        NVM_BIN: '',
        TEXPANE_NODE: '',
        PATH: `${oldBin}:/usr/bin:/bin`
      }
    });
    expect(res.status, res.stderr).toBe(0);
    const viaHome = JSON.parse(res.stdout.trim()) as { node: string; argv: string[] };
    expect(Number(viaHome.node.split('.')[0]?.replace(/^v/, ''))).toBeGreaterThanOrEqual(24);
    expect(viaHome.argv).toEqual(['--project', 'demo', '--json']);

    // Explicit NVM_DIR discovery when HOME has no .nvm.
    const emptyHome = path.join(tmp, 'empty-home');
    await fs.mkdir(emptyHome, { recursive: true });
    const customNvm = path.join(tmp, 'custom-nvm');
    await makeNvm(customNvm);
    res = spawnSync(launcher, ['--help'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: emptyHome,
        NVM_DIR: customNvm,
        NVM_BIN: '',
        TEXPANE_NODE: '',
        PATH: `${oldBin}:/usr/bin:/bin`
      }
    });
    expect(res.status, res.stderr).toBe(0);
    const viaDir = JSON.parse(res.stdout.trim()) as { node: string; argv: string[] };
    expect(Number(viaDir.node.split('.')[0]?.replace(/^v/, ''))).toBeGreaterThanOrEqual(24);
    expect(viaDir.argv).toEqual(['--help']);

    // TEXPANE_NODE override wins over PATH discovery.
    res = spawnSync(launcher, [], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: emptyHome,
        NVM_DIR: '',
        NVM_BIN: '',
        TEXPANE_NODE: process.execPath,
        PATH: `${oldBin}:/usr/bin:/bin`
      }
    });
    expect(res.status, res.stderr).toBe(0);
    const viaEnv = JSON.parse(res.stdout.trim()) as { node: string };
    expect(Number(viaEnv.node.split('.')[0]?.replace(/^v/, ''))).toBeGreaterThanOrEqual(24);
  });
});

describe('verification scripts', () => {
  it('builds fresh plugin artifacts before validation in npm run verify', async () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    const pkg = JSON.parse(await fs.readFile(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const verify = pkg.scripts.verify ?? '';
    const packageIdx = verify.indexOf('npm run plugin:package');
    const validateIdx = verify.indexOf('npm run plugin:validate');
    expect(packageIdx).toBeGreaterThanOrEqual(0);
    expect(validateIdx).toBeGreaterThan(packageIdx);
    expect(verify.indexOf('npm run build')).toBeGreaterThanOrEqual(0);
    expect(verify.indexOf('npm run build')).toBeLessThan(packageIdx);
  });
});
