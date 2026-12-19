import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

async function login(): Promise<string> {
  const res = await fetch(`${info.url}api/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-TexPane-Request': '1' },
    body: JSON.stringify({ token: TOKEN })
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie') ?? '';
  expect(cookie).toContain('texpane_session=');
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
    expect(JSON.parse(healthText)).toMatchObject({ ok: true, name: 'texpane', auth: false });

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
    expect(setCookie).toContain('texpane_session=');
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
