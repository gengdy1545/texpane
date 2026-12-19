import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const flows = [
  ['tests/browser/browser_flow.py'],
  ['tests/browser/orca_flow.py'],
  ['tests/browser/remote_flow.py'],
  ['tests/browser/long_pdf.py'],
  ['tests/browser/reading_position.py'],
  ['benchmarks/pdf.py', '--check']
];
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
const python = env.TEXPANE_PYTHON || 'python3';
let failed = false;
for (const flow of flows) {
  console.log('Running', ...flow);
  const result = spawnSync(python, ['-u', ...flow], { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) failed = true;
}
if (failed) process.exitCode = 1;
