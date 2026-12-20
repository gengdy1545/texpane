import path from 'node:path';
import { startTexPaneServer } from './server.js';

// Internal SSH launcher contract. Only the worker reads this private stdout pipe.
async function main(): Promise<void> {
  const [projectRoot, stateDir, ...extra] = process.argv.slice(2);
  if (!projectRoot || !stateDir || extra.length || !path.isAbsolute(projectRoot) || !path.isAbsolute(stateDir)) {
    throw new Error('Expected absolute workspace and state directories.');
  }
  const { server, info } = await startTexPaneServer({ projectRoot, stateDir });
  process.stdout.write(JSON.stringify(info) + '\n');

  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    try {
      await server.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch(() => {
  console.error('Could not start the TeXPane workspace service.');
  process.exit(1);
});
