#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import { startTexPaneServer } from './server.js';

interface CliOptions {
  project: string | null;
  workspace: boolean;
  port: number;
  stateDir: string;
  json: boolean;
  watch: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    project: null,
    workspace: false,
    port: 0,
    stateDir: process.env.TEXPANE_STATE_DIR || path.join(os.homedir(), '.texpane', 'browser'),
    json: false,
    watch: true,
    help: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) {
        console.error(`Missing value for ${arg}`);
        process.exit(2);
      }
      return value;
    };
    if (arg === '--project' || arg === '-p') {
      options.project = next();
    } else if (arg.startsWith('--project=')) {
      options.project = arg.slice('--project='.length);
    } else if (arg === '--port') {
      const value = Number(next());
      if (!Number.isInteger(value) || value < 0 || value > 65535) {
        console.error('Invalid port');
        process.exit(2);
      }
      options.port = value;
    } else if (arg.startsWith('--port=')) {
      const value = Number(arg.slice('--port='.length));
      if (!Number.isInteger(value) || value < 0 || value > 65535) {
        console.error('Invalid port');
        process.exit(2);
      }
      options.port = value;
    } else if (arg === '--state-dir') {
      options.stateDir = next();
    } else if (arg.startsWith('--state-dir=')) {
      options.stateDir = arg.slice('--state-dir='.length);
    } else if (arg === '--workspace') {
      options.workspace = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--no-watch') {
      options.watch = false;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      console.error(`Unknown option ${arg}`);
      process.exit(2);
    }
  }
  return options;
}

function printHelp(): void {
  console.log(`TeXPane local workspace

Usage
  texpane --project <directory> [options]

Options
  -p, --project <directory>  LaTeX project or workspace root (required)
      --workspace            Treat --project as a workspace with nested LaTeX projects
      --port <port>          Loopback port (default 0, selected automatically)
      --state-dir <path>     Settings and build output (default ~/.texpane/browser)
      --json                 Print startup data including the session token
      --no-watch             Disable file watching
  -h, --help                 Show help

Keep the launch URL private. Its token grants access until the server stops.
Only enable compilation for projects you trust.`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (!options.project) {
    console.error('Missing --project <directory>. Run texpane --help for usage.');
    process.exit(2);
  }
  const projectRoot = path.resolve(options.project);
  const stateDir = path.resolve(options.stateDir);
  let started: Awaited<ReturnType<typeof startTexPaneServer>>;
  try {
    started = await startTexPaneServer({
      projectRoot,
      stateDir,
      workspace: options.workspace,
      port: options.port,
      watch: options.watch
    });
  } catch (err) {
    console.error(`Startup failed. ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const { server, info } = started;
  const launch = server.launchUrl();
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({
        url: info.url,
        launchUrl: launch,
        token: info.token,
        port: info.port,
        host: info.host,
        projectRoot: info.projectRoot,
        stateDir: info.stateDir,
        version: info.version
      })}\n`
    );
  } else {
    console.log(`TeXPane is running`);
    console.log(`Project ${info.projectRoot}`);
    console.log(`State directory ${info.stateDir}`);
    console.log(`Open ${launch}`);
    console.log('Press Ctrl+C to stop.');
  }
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

void main();
