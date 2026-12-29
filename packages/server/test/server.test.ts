import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_REVISION_RANGE_BYTES,
  ProjectError,
  sha256Hex,
  tunnelProof,
  type WorkspaceSession
} from '@texpane/core';
import { startTexPaneServer, TexPaneServer, type TexPaneServerInfo } from '../src/server.js';
import { makeTempDir, removeDir, waitFor, writeText } from '../../../tests/helpers/fs.js';

let tmp: string;
let root: string;
let stateDir: string;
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

async function start(extra: Record<string, unknown> = {}): Promise<TexPaneServerInfo> {
  const started = await startTexPaneServer({
    projectRoot: root,
    stateDir,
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

  it('proves the launch token only for well-formed tunnel challenges', async () => {
    await start();
    const probe = (challenge: string) =>
      fetch(info.url + 'api/health', {
        method: 'HEAD',
        headers: { 'X-TeXPane-Challenge': challenge }
      });
    for (const challenge of ['short', 'g'.repeat(64), 'a'.repeat(65)]) {
      const response = await probe(challenge);
      expect(response.status).toBe(400);
      expect(response.headers.has('x-texpane-proof')).toBe(false);
    }
    for (const challenge of ['a'.repeat(64), 'b'.repeat(64)]) {
      const response = await probe(challenge);
      expect(response.status).toBe(200);
      expect(response.headers.get('x-texpane-proof')).toBe(tunnelProof(TOKEN, challenge));
      expect(await response.text()).toBe('');
    }
  });

  it('accepts only the worker bearer token and keeps credentials out of responses', async () => {
    await start();
    const health = await fetch(info.url + 'api/health');
    expect(await health.json()).toMatchObject({ ok: true, auth: false });
    const invalidHeaders: Record<string, string>[] = [
      {},
      { Authorization: 'Bearer wrong' },
      { Cookie: 'token=' + TOKEN },
      { 'X-TeXPane-Token': TOKEN }
    ];
    for (const headers of invalidHeaders) {
      const res = await fetch(info.url + 'api/state', { headers });
      expect(res.status).toBe(401);
      expect(res.headers.has('set-cookie')).toBe(false);
    }
    const state = await fetch(info.url + 'api/state', { headers: authHeaders() });
    expect(state.status).toBe(200);
    expect(state.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(state.headers.get('cache-control')).toBe('no-store');
    expect(await state.text()).not.toContain(TOKEN);
  });

  it('exposes no web UI, session exchange or static assets', async () => {
    await start();
    for (const file of ['', 'index.html', 'app.js', 'pdf-assets/standard_fonts/a.pfb', 'api/config']) {
      expect((await fetch(info.url + file, { headers: authHeaders() })).status).toBe(404);
    }
    for (const endpoint of ['api/auth', 'api/logout']) {
      const res = await fetch(info.url + endpoint, {
        method: 'POST',
        headers: mutationHeaders(),
        body: JSON.stringify({ token: TOKEN })
      });
      expect(res.status).toBe(404);
      expect(res.headers.has('set-cookie')).toBe(false);
    }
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
      headers: {
        ...authHeaders(),
        'X-TexPane-Request': '1',
        'X-TexPane-Generation': '1',
        'Content-Type': 'text/plain'
      },
      body: JSON.stringify({ trusted: true })
    });
    expect(res.status).toBe(415);
  });

  it('restricts file reads to project paths and leaves writes to Orca', async () => {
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
    await writeText(root, 'sections/a.tex', '\\section{Part}\nexternal change\n');
    res = await fetch(`${info.url}api/file`, {
      method: 'PUT',
      headers: { ...authHeaders(), 'X-TexPane-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'sections/a.tex', content: 'mine', expectedHash: file.hash })
    });

    expect(res.status).toBe(403);
    expect(await fs.readFile(path.join(root, 'sections/a.tex'), 'utf8')).toContain('external change');
  });
});

describe('TexPaneServer workflow', () => {
  it('trusts, compiles, exposes revision metadata and SyncTeX', async () => {
    await start();
    let res = await fetch(`${info.url}api/compile`, {
      method: 'POST',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: '{}'
    });
    expect(res.status).toBe(409); // not trusted

    res = await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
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

    res = await fetch(`${info.url}api/compile`, {
      method: 'POST',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: '{}'
    });
    expect(res.status).toBe(202);
    await waitFor(async () => {
      const stateRes = await fetch(`${info.url}api/state`, { headers: authHeaders() });
      const state = (await stateRes.json()) as { compile: { status: string }; pdf: { rev: string } | null };
      return state.compile.status === 'success' && state.pdf !== null;
    }, 5000);
    const stateRes = await fetch(`${info.url}api/state`, { headers: authHeaders() });
    const state = (await stateRes.json()) as { pdf: { rev: string; hasSynctex: boolean } };
    expect(state.pdf).not.toHaveProperty('url');
    expect(state.pdf.hasSynctex).toBe(true);
    res = await fetch(info.url + 'api/pdf/' + state.pdf.rev, { headers: authHeaders() });
    expect(res.status).toBe(404);
    res = await fetch(`${info.url}api/pdf/../../etc/passwd`, { headers: authHeaders() });
    expect(res.status).toBe(404);

    res = await fetch(`${info.url}api/sync/forward`, {
      method: 'POST',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: JSON.stringify({ file: 'main.tex', line: 3, column: 0 })
    });
    expect(res.status).toBe(200);
    const forward = (await res.json()) as {
      result: { page: number; x: number; y: number; width: number; height: number; file: string };
    };
    expect(forward.result).toMatchObject({ page: 1, x: 100, y: 88, width: 200, height: 12, file: 'main.tex' });

    res = await fetch(`${info.url}api/sync/reverse`, {
      method: 'POST',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: JSON.stringify({ page: 1, x: 100, y: 200 })
    });
    expect(res.status).toBe(200);
    const reverse = (await res.json()) as { result: { file: string; line: number; column: number | null } };
    expect(reverse.result).toEqual({ file: 'main.tex', line: 3, column: null });

    res = await fetch(`${info.url}api/sync/forward`, {
      method: 'POST',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: JSON.stringify({ file: '../evil.tex', line: 3 })
    });
    expect(res.status).toBe(400);
  });

  it('serves bounded PDF revision chunks and rejects stale SyncTeX revisions', async () => {
    await start();
    await fetch(`${info.url}api/config`, {
      method: 'PATCH',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: JSON.stringify({ trusted: true, compileMode: 'manual' })
    });
    await fetch(`${info.url}api/compile`, {
      method: 'POST',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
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

    const session = (server as unknown as { workspaceSession: WorkspaceSession }).workspaceSession.current!;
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
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: JSON.stringify({ file: 'main.tex', line: 3, rev })
    });
    expect(res.status).toBe(200);
    res = await fetch(`${info.url}api/sync/forward`, {
      method: 'POST',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: JSON.stringify({ file: 'main.tex', line: 3, rev: 'stale-rev' })
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
    res = await fetch(`${info.url}api/sync/reverse`, {
      method: 'POST',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: JSON.stringify({ page: 1, x: 100, y: 200, rev: 'stale-rev' })
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('stale_revision');
  });

  it('rechecks PDF revision after in-flight SyncTeX and chunk lookups settle', async () => {
    await start();
    const headers = mutationHeaders({ 'X-TexPane-Generation': '1' });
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
    const session = (server as unknown as { workspaceSession: WorkspaceSession }).workspaceSession.current!;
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
    res = await fetch(`${info.url}api/refresh`, { method: 'POST', headers: mutationHeaders(), body: '{}' });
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
    const headers = mutationHeaders({ 'X-TexPane-Generation': '1' });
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
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: JSON.stringify({ trusted: true, compileMode: 'manual' })
    });
    await fetch(`${info.url}api/compile`, {
      method: 'POST',
      headers: mutationHeaders({ 'X-TexPane-Generation': '1' }),
      body: '{}'
    });
    await waitFor(async () => {
      const r = await fetch(`${info.url}api/log`, { headers: authHeaders() });
      const body = (await r.json()) as { log: string };
      return body.log.length > 0;
    }, 5000);
  });
});

describe('TexPaneServer project selection', () => {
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

  it('switches workspace projects with root, trust and selection isolation', async () => {
    const workspace = await makeWorkspace();
    await start({ projectRoot: workspace });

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
    await start({ projectRoot: workspace });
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
    await start({ projectRoot: workspace });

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
    await start({ projectRoot: workspace });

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

    // Only Orca owns file writes. Project sources stay untouched.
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
    await start({ projectRoot: workspace, watch: true });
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
      await writeText(workspace, 'proj-b/only-proj-b.tex', '\\section{Updated B}\n');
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
