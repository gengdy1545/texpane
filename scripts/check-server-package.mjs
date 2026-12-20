import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Keep this explicit expectation in sync with the plugin client and standalone server.
const EXPECTED_REMOTE_PROTOCOL = 2;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function waitForStartup(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let settled = false;
    const timer = setTimeout(() => finish(new Error('Server package did not start in time.')), timeoutMs);
    const finish = (err, info) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.off('data', onData);
      child.off('exit', onExit);
      child.off('error', onError);
      if (err) reject(err);
      else {
        child.stdout?.resume();
        child.stderr?.resume();
        resolve(info);
      }
    };
    const onData = chunk => {
      buffer += chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        finish(null, JSON.parse(buffer.slice(0, newline).trim()));
      } catch {
        finish(new Error('Server package returned invalid startup data.'));
      }
    };
    const onExit = () => finish(new Error('Server package exited during startup.'));
    const onError = () => finish(new Error('Server package could not start.'));
    child.stdout?.on('data', onData);
    child.stderr?.resume();
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 1000))]);
  }
}

async function main() {
  const manifest = JSON.parse(await readFile(path.join(root, 'plugin/orca-plugin.json'), 'utf8'));
  const archive = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(root, 'dist/release', `texpane-${manifest.version}-server.zip`);

  const temp = await mkdtemp(path.join(tmpdir(), 'texpane-server-check-'));
  let child;
  try {
    const extracted = path.join(temp, 'extracted');
    const project = path.join(temp, 'project');
    const stateDir = path.join(temp, 'state');
    const work = path.join(temp, 'work');
    for (const dir of [extracted, project, stateDir, work]) await mkdir(dir, { recursive: true });
    execFileSync('unzip', ['-q', archive, '-d', extracted], { stdio: 'ignore' });
    await writeFile(
      path.join(project, 'main.tex'),
      '\\documentclass{article}\n\\begin{document}\nSynthetic release check.\n\\end{document}\n'
    );

    const server = path.join(extracted, 'server/texpane-server.mjs');
    child = spawn(
      process.env.TEXPANE_TEST_SERVER_NODE || process.execPath,
      [server, '--project', project, '--state-dir', stateDir, '--port', '0', '--no-watch', '--json'],
      { cwd: work, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const started = await waitForStartup(child, 15000);
    assert(
      started && typeof started.url === 'string' && typeof started.token === 'string',
      'Server package returned invalid startup data.'
    );
    const origin = new URL(started.url).origin;

    const healthResponse = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(5000) });
    assert(healthResponse.ok, 'Server package health endpoint failed.');
    const health = await healthResponse.json();
    assert(health.ok === true && health.name === 'texpane', 'Server package is not TeXPane.');
    assert(health.version === manifest.version, 'Server package version does not match the release manifest.');
    assert(
      health.protocol === EXPECTED_REMOTE_PROTOCOL,
      'Server package protocol does not match the expected remote protocol.'
    );
    assert(health.auth === false, 'Server package health endpoint unexpectedly authenticated.');

    const unauthenticated = await fetch(`${origin}/api/state`, {
      signal: AbortSignal.timeout(5000)
    });
    assert(!unauthenticated.ok, 'Server package state endpoint allowed an unauthenticated request.');
    await unauthenticated.body?.cancel();

    const stateResponse = await fetch(`${origin}/api/state`, {
      headers: { Authorization: `Bearer ${started.token}` },
      signal: AbortSignal.timeout(5000)
    });
    assert(stateResponse.ok, 'Server package rejected the launch token.');
    const stateData = await stateResponse.json();
    assert(
      stateData.serverVersion === manifest.version,
      'Server package state version does not match the release manifest.'
    );
    assert(
      stateData.projectRoot === (await realpath(project)),
      'Server package did not serve the synthetic project root.'
    );

    const pageResponse = await fetch(`${origin}/`, { signal: AbortSignal.timeout(5000) });
    assert(pageResponse.ok, 'Server package did not serve the bundled web workspace.');
    await pageResponse.body?.cancel();
    const appResponse = await fetch(`${origin}/app.js`, { signal: AbortSignal.timeout(5000) });
    assert(appResponse.ok, 'Server package did not serve the bundled web app.');
    await appResponse.body?.cancel();

    console.log(`Server package check passed: ${manifest.version}, protocol ${EXPECTED_REMOTE_PROTOCOL}.`);
  } finally {
    await stopChild(child);
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : 'Server package check failed.');
  process.exit(1);
});
