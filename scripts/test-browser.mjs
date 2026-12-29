import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const flows =
  process.argv[2] === '--benchmark'
    ? [['benchmarks/pdf.py', ...process.argv.slice(3)]]
    : [
        ['tests/browser/orca_flow.py'],
        ['tests/browser/search.py'],
        ['tests/browser/remote_flow.py'],
        ['tests/browser/long_pdf.py'],
        ['tests/browser/reading_position.py'],
        ['tests/browser/pdf_reader.py'],
        ['benchmarks/pdf.py', '--check']
      ];
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
const localPython = path.join(root, '.venv', 'bin', 'python');
const localChromium = path.join(root, '.venv', 'bin', 'chromium');
const browsers = path.join(root, '.venv', 'ms-playwright');
const python = env.TEXPANE_PYTHON || (existsSync(localPython) ? localPython : 'python3');
if (!env.TEXPANE_CHROMIUM && !env.PLAYWRIGHT_BROWSERS_PATH) {
  if (existsSync(localChromium)) env.TEXPANE_CHROMIUM = realpathSync(localChromium);
  else if (existsSync(browsers)) env.PLAYWRIGHT_BROWSERS_PATH = browsers;
}
const runtime = spawnSync(python, ['tests/browser/check_runtime.py'], {
  cwd: root,
  env,
  stdio: 'inherit',
  timeout: 30000
});
if (runtime.error) throw runtime.error;
if (runtime.status !== 0) process.exit(1);
let failed = false;
for (const flow of flows) {
  console.log('Running', ...flow);
  const result = spawnSync(python, ['-u', ...flow], { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) failed = true;
}
if (failed) process.exitCode = 1;
