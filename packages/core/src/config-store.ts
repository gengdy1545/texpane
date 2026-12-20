import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ENGINES, COMPILE_MODES, type Engine, type ProjectConfig, type ProjectConfigPatch } from './types.js';
import {
  PathError,
  normalizeRelativePath,
  ALLOWED_SOURCE_EXTENSIONS,
  hasAllowedExtension,
  isForbiddenRelativePath,
  projectIdFor
} from './paths.js';

export const DEFAULT_PROJECT_CONFIG: ProjectConfig = {
  main: null,
  engine: 'pdflatex',
  compileMode: 'on-save',
  trusted: false
};

export interface ProjectConfigStore {
  load(rootReal: string): Promise<Partial<ProjectConfig> | null>;
  save(rootReal: string, config: ProjectConfig): Promise<void>;
}

export function isEngine(value: unknown): value is Engine {
  return typeof value === 'string' && (ENGINES as readonly string[]).includes(value);
}

export function isCompileMode(value: unknown): value is import('./types.js').CompileMode {
  return typeof value === 'string' && (COMPILE_MODES as readonly string[]).includes(value);
}

/** Validates and normalizes a persisted config; invalid fields fall back to defaults. */
export function sanitizeStoredConfig(raw: unknown): Partial<ProjectConfig> {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<ProjectConfig> = {};
  if (obj.main === null) out.main = null;
  else if (typeof obj.main === 'string') {
    try {
      const rel = normalizeRelativePath(obj.main);
      if (hasAllowedExtension(rel, ['.tex']) && !isForbiddenRelativePath(rel)) out.main = rel;
    } catch {
      /* ignore invalid value */
    }
  }
  if (isEngine(obj.engine)) out.engine = obj.engine;
  if (isCompileMode(obj.compileMode)) out.compileMode = obj.compileMode;
  if (typeof obj.trusted === 'boolean') out.trusted = obj.trusted;
  return out;
}

export function applyConfigPatch(current: ProjectConfig, patch: ProjectConfigPatch): ProjectConfig {
  const next: ProjectConfig = { ...current };
  if ('main' in patch) {
    if (patch.main === null || patch.main === undefined) {
      next.main = null;
    } else {
      if (typeof patch.main !== 'string') throw new PathError('invalid_path', 'main must be a string or null');
      const rel = normalizeRelativePath(patch.main);
      if (!hasAllowedExtension(rel, ['.tex']) || isForbiddenRelativePath(rel)) {
        throw new PathError('not_allowed', 'main file must be an allowed .tex file inside the project');
      }
      next.main = rel;
    }
  }
  if ('engine' in patch) {
    if (!isEngine(patch.engine)) throw new PathError('not_allowed', 'unsupported engine');
    next.engine = patch.engine;
  }
  if ('compileMode' in patch) {
    if (!isCompileMode(patch.compileMode)) throw new PathError('not_allowed', 'unsupported compile mode');
    next.compileMode = patch.compileMode;
  }
  if ('trusted' in patch) {
    if (typeof patch.trusted !== 'boolean') throw new PathError('not_allowed', 'trusted must be a boolean');
    next.trusted = patch.trusted;
  }
  return next;
}

export function configFilePath(stateDir: string, rootReal: string): string {
  return path.join(stateDir, 'projects', projectIdFor(rootReal), 'config.json');
}

/** Stores per-project settings under the user's state dir, never inside the project source. */
export class FileProjectConfigStore implements ProjectConfigStore {
  private readonly stateDir: string;

  constructor(stateDir: string) {
    this.stateDir = stateDir;
  }

  async load(rootReal: string): Promise<Partial<ProjectConfig> | null> {
    try {
      const raw = await fs.readFile(configFilePath(this.stateDir, rootReal), 'utf8');
      return sanitizeStoredConfig(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async withLock<T>(rootReal: string, update: () => Promise<T>): Promise<T> {
    const lock = configFilePath(this.stateDir, rootReal) + '.lock';
    await fs.mkdir(path.dirname(lock), { recursive: true });
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        await fs.mkdir(lock);
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() >= deadline) throw err;
        // Recover an abandoned lock after a crashed process. Only the tiny
        // config read/replace runs in this critical section.
        const stat = await fs.stat(lock).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > 60_000) await fs.rmdir(lock).catch(() => undefined);
        await delay(15);
      }
    }
    try {
      return await update();
    } finally {
      await fs.rmdir(lock);
    }
  }

  async save(rootReal: string, config: ProjectConfig): Promise<void> {
    const file = configFilePath(this.stateDir, rootReal);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx'
      });
      await fs.rename(tmp, file);
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
    }
  }
}

// Apply only the caller's fields. A stale session must never write its cached
// consent back while changing an unrelated setting or removing a missing main.
export async function patchStoredConfig(
  store: ProjectConfigStore,
  root: string,
  patch: ProjectConfigPatch,
  expectedMain?: string
): Promise<ProjectConfig> {
  const update = async (): Promise<ProjectConfig> => {
    const current = { ...DEFAULT_PROJECT_CONFIG, ...(await store.load(root)) };
    if (expectedMain !== undefined && current.main !== expectedMain) return current;
    const next = applyConfigPatch(current, patch);
    await store.save(root, next);
    return next;
  };
  return store instanceof FileProjectConfigStore ? store.withLock(root, update) : update();
}

export class MemoryProjectConfigStore implements ProjectConfigStore {
  private readonly map = new Map<string, ProjectConfig>();

  async load(rootReal: string): Promise<Partial<ProjectConfig> | null> {
    return this.map.get(rootReal) ?? null;
  }

  async save(rootReal: string, config: ProjectConfig): Promise<void> {
    this.map.set(rootReal, { ...config });
  }
}

export { ALLOWED_SOURCE_EXTENSIONS };
