import { spawnSync } from 'node:child_process';
import { root, plugin, stage, verifyLayout } from './plugin-layout.mjs';

const staged = process.argv.includes('--staged');
const target = staged ? stage : plugin;
const cli =
  process.env.ORCA_BIN || process.env.ORCA_CLI_COMMAND || (process.platform === 'linux' ? 'orca-ide' : 'orca');

function run(command) {
  console.log('Orca plugin', command, target);
  const result = spawnSync(cli, ['plugin', command, target, '--json'], {
    cwd: root,
    stdio: 'inherit',
    timeout: 120000
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

await verifyLayout(target);
run('validate');
run('inspect');
if (staged || process.argv.includes('--full') || process.env.TEXPANE_PLUGIN_CHECK === '1') {
  if (!staged) run('test');
  run('check');
}
