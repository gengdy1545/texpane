import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Diagnostic, Engine } from './types.js';
import { resolveToolReportedPath } from './paths.js';
import { parseLatexLog, summarizeFailure } from './texlog.js';

export type LatexmkOption = '-pdf' | '-xelatex' | '-lualatex';

export function engineLatexmkOption(engine: Engine): LatexmkOption {
  switch (engine) {
    case 'pdflatex':
      return '-pdf';
    case 'xelatex':
      return '-xelatex';
    case 'lualatex':
      return '-lualatex';
    default:
      throw new Error(`unsupported engine: ${String(engine)}`);
  }
}

/**
 * Builds the fixed argv passed to latexmk. Shell escape and latexmkrc are always disabled and
 * SyncTeX is always on; the user only chooses engine, main file and output directory.
 */
export function buildLatexmkArgs(options: { engine: Engine; mainFile: string; buildDir: string }): string[] {
  const { engine, mainFile, buildDir } = options;
  if (!mainFile || mainFile.startsWith('-') || /[\r\n\0]/.test(mainFile)) {
    throw new Error('invalid main file for compilation');
  }
  if (!buildDir || buildDir.includes('\0')) {
    throw new Error('invalid build directory');
  }
  return [
    '-norc',
    '-interaction=nonstopmode',
    '-halt-on-error',
    '-file-line-error',
    '-synctex=1',
    '-no-shell-escape',
    `-outdir=${buildDir}`,
    engineLatexmkOption(engine),
    mainFile
  ];
}

/** Finds an executable on PATH, without invoking a shell. */
export async function findExecutable(
  name: string,
  envPath = process.env.PATH ?? '',
  platform = process.platform
): Promise<string | null> {
  if (!/^[A-Za-z0-9._+-]+$/.test(name)) return null;
  const dirs = envPath.split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const executable = platform === 'win32' && !name.toLowerCase().endsWith('.exe') ? name + '.exe' : name;
  for (const dir of dirs) {
    const candidate = path.join(dir, executable);
    try {
      const stat = await fs.stat(candidate);
      if (!stat.isFile()) continue;
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

export interface CompileRunOptions {
  projectRoot: string;
  mainFileAbs: string;
  engine: Engine;
  buildDir: string;
  latexmkPath: string;
  signal?: AbortSignal;
  /** Recheck project ownership and consent after asynchronous build setup. */
  beforeSpawn?: () => Promise<void>;
  onOutput?: (chunk: string) => void;
}

export interface CompileRunResult {
  ok: boolean;
  stopped: boolean;
  exitCode: number | null;
  diagnostics: Diagnostic[];
  errorSummary: string | null;
  stdout: string;
  stderr: string;
  logText: string;
  pdfPath: string;
  synctexPath: string;
  buildBase: string;
}

const MAX_CAPTURE = 512 * 1024;

function appendCapped(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > MAX_CAPTURE ? next.slice(next.length - MAX_CAPTURE) : next;
}

/**
 * Runs latexmk as a child process without a shell, killing the whole process group when stopped.
 * Output directories live outside the project so the source tree stays clean.
 */
export async function runLatexmkCompile(options: CompileRunOptions): Promise<CompileRunResult> {
  const { projectRoot, mainFileAbs, engine, buildDir, latexmkPath, signal, onOutput } = options;
  const base = path.basename(mainFileAbs).replace(/\.tex$/i, '');
  const pdfPath = path.join(buildDir, `${base}.pdf`);
  const synctexPath = path.join(buildDir, `${base}.synctex.gz`);
  const args = buildLatexmkArgs({ engine, mainFile: mainFileAbs, buildDir });

  let stdout = '';
  let stderr = '';
  let stopped = false;
  let exitCode: number | null = null;
  let spawnError: string | null = null;

  await fs.mkdir(buildDir, { recursive: true });
  await options.beforeSpawn?.();

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    max_print_line: '10000',
    error_line: '254',
    half_error_line: '238',
    TEXPANE: '1',
    TEXINPUTS: process.env.TEXINPUTS ?? '',
    BIBINPUTS: process.env.BIBINPUTS ?? '',
    BSTINPUTS: process.env.BSTINPUTS ?? ''
  };
  // Do not leak a configured shell-escape preference into TeX.
  delete env.SHELL_ESCAPE;

  try {
    await new Promise<void>(resolve => {
      const child = spawn(latexmkPath, args, {
        cwd: projectRoot,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32'
      });

      let killTimer: NodeJS.Timeout | null = null;
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (killTimer) clearTimeout(killTimer);
        resolve();
      };

      const killGroup = (sig: NodeJS.Signals): void => {
        try {
          if (child.pid && process.platform !== 'win32') process.kill(-child.pid, sig);
          else child.kill(sig);
        } catch {
          try {
            child.kill(sig);
          } catch {
            /* already gone */
          }
        }
      };

      const requestStop = (): void => {
        if (stopped) return;
        stopped = true;
        killGroup('SIGTERM');
        killTimer = setTimeout(() => killGroup('SIGKILL'), 1500);
      };

      if (signal?.aborted) requestStop();
      else signal?.addEventListener('abort', requestStop, { once: true });

      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (data: string) => {
        stdout = appendCapped(stdout, data);
        onOutput?.(data);
      });
      child.stderr?.on('data', (data: string) => {
        stderr = appendCapped(stderr, data);
        onOutput?.(data);
      });
      child.on('error', err => {
        spawnError = err.message;
        exitCode = null;
        finish();
      });
      child.on('close', code => {
        exitCode = code;
        signal?.removeEventListener('abort', requestStop);
        finish();
      });
    });
  } catch (err) {
    spawnError = err instanceof Error ? err.message : String(err);
  }

  let pdfExists: boolean;
  try {
    const stat = await fs.stat(pdfPath);
    pdfExists = stat.isFile() && stat.size > 0;
  } catch {
    pdfExists = false;
  }

  const combined = `${stdout}\n${stderr}`;
  // The .log file is authoritative (includes warnings); fall back to the captured output.
  let logText: string;
  try {
    const logFile = path.join(buildDir, `${base}.log`);
    const fileLog = await fs.readFile(logFile, 'utf8');
    logText = `${fileLog}\n${stderr}`;
  } catch {
    logText = combined;
  }

  const diagnostics = parseLatexLog(logText);
  // TeX usually reports the main file as an absolute path and inputs as relative
  // paths. Only expose a navigation target after resolving it inside this project.
  const targets = new Map<string, string | null>();
  for (const diag of diagnostics) {
    const raw = diag.file;
    if (!raw) continue;
    if (!targets.has(raw)) {
      const resolved = await resolveToolReportedPath(projectRoot, raw);
      targets.set(raw, resolved?.rel ?? null);
    }
    diag.file = targets.get(raw) ?? null;
  }
  const ok = !stopped && exitCode === 0 && pdfExists;
  let errorSummary: string | null = null;
  if (!ok) {
    if (stopped) {
      errorSummary = 'Compilation stopped.';
    } else if (spawnError) {
      errorSummary = `Could not start latexmk. ${spawnError}`;
    } else if (exitCode === 0 && !pdfExists) {
      errorSummary = 'latexmk exited without creating a PDF.';
      diagnostics.unshift({
        severity: 'error',
        message: errorSummary,
        file: null,
        line: null,
        column: null,
        source: 'texpane'
      });
    } else {
      errorSummary = summarizeFailure(logText, stdout, stderr, diagnostics);
    }
  }

  return {
    ok,
    stopped,
    exitCode,
    diagnostics,
    errorSummary,
    stdout,
    stderr,
    logText,
    pdfPath,
    synctexPath,
    buildBase: base
  };
}
