import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_PROJECT_CONFIG } from './config-store.js';
import { ProjectError } from './errors.js';
import {
  PathError,
  canonicalizePath,
  hasGitMarker,
  isForbiddenRelativePath,
  isInsideRoot,
  normalizeRelativePath
} from './paths.js';
import { ProjectSession, TEXPANE_VERSION, type ProjectSessionOptions } from './project-session.js';
import { isSafeRelativePath, MAX_RELATIVE_PATH_LENGTH } from './safe-paths.js';
import type { CompileState, ProjectSelection, ProjectState, ProjectSessionEventMap } from './types.js';
import { discoverWorkspace, MAX_FOLDERS, compareDirectory, type DiscoveryResult } from './workspace-discovery.js';

interface SelectionScope {
  directory: string | null;
  projects: readonly string[];
  folders: readonly string[];
}

function nextGeneration(current: number): number {
  if (!Number.isSafeInteger(current) || current < 1 || current >= Number.MAX_SAFE_INTEGER) return 2;
  return current + 1;
}

function idleCompileState(): CompileState {
  return {
    status: 'idle',
    running: false,
    queued: false,
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    mainFile: null,
    engine: DEFAULT_PROJECT_CONFIG.engine,
    diagnostics: [],
    errorSummary: null,
    logTail: '',
    pdfRev: null,
    lastSuccess: null,
    runCount: 0,
    pdfStale: false
  };
}

/** Child-relative directories of detected projects nested inside the selected project. */
function nestedProjectExcludes(selectedDir: string, projects: readonly string[]): string[] {
  const excludes: string[] = [];
  for (const project of projects) {
    if (project === selectedDir) continue;
    if (selectedDir === '.') {
      if (project !== '.') excludes.push(project);
    } else if (project.startsWith(`${selectedDir}/`)) {
      excludes.push(project.slice(selectedDir.length + 1));
    }
  }
  return [...new Set(excludes)].sort((a, b) => a.localeCompare(b));
}

/**
 * Workspace-scoped session for Orca-managed workspaces. It discovers bounded nested LaTeX
 * projects inside a single canonical workspace root and wraps at most one real, scoped
 * {@link ProjectSession} for the selected project directory.
 */
export class WorkspaceSession {
  readonly rootReal: string;
  private readonly stateDir: string;
  private readonly projectName: string;
  private readonly serverVersion: string;
  private readonly options: ProjectSessionOptions;
  private readonly emitter = new EventEmitter();
  private childSession: ProjectSession | null = null;
  private childToken = 0;
  private detachChild: (() => void) | null = null;
  private selection: ProjectSelection;
  private fallbackFiles: string[] = [];
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private chain: Promise<void> = Promise.resolve();

  private constructor(options: ProjectSessionOptions, rootReal: string, stateDir: string) {
    this.rootReal = rootReal;
    this.stateDir = stateDir;
    this.projectName = path.basename(rootReal) || rootReal;
    this.serverVersion = options.serverVersion ?? TEXPANE_VERSION;
    this.options = { ...options, root: rootReal, stateDir };
    this.selection = {
      directory: null,
      projects: [],
      folders: ['.'],
      generation: 1,
      truncated: false
    };
  }

  static async open(options: ProjectSessionOptions): Promise<WorkspaceSession> {
    let root: string;
    try {
      root = await fs.realpath(options.root);
      if (!(await fs.stat(root)).isDirectory()) throw new Error('not a directory');
    } catch {
      throw new ProjectError('not_found', 'Workspace directory does not exist or cannot be accessed.');
    }
    const stateDir = await canonicalizePath(options.stateDir);
    for (const candidate of [stateDir, path.resolve(options.stateDir)]) {
      if (candidate === root || isInsideRoot(root, candidate)) {
        throw new ProjectError(
          'not_allowed',
          'The state directory must not be inside the project source directory.'
        );
      }
    }
    const session = new WorkspaceSession(options, root, stateDir);
    await session.init();
    return session;
  }

  private async init(): Promise<void> {
    const scan = await discoverWorkspace(this.rootReal);
    await this.applyScan(scan, true);
  }

  /** The real scoped child session for the currently selected project, or null when idle. */
  get current(): ProjectSession | null {
    return this.childSession;
  }

  on<K extends keyof ProjectSessionEventMap>(
    event: K,
    listener: (payload: ProjectSessionEventMap[K]) => void
  ): () => void {
    this.emitter.on(event, listener);
    return () => this.emitter.off(event, listener);
  }

  private emitState(): void {
    if (this.closed) return;
    try {
      this.emitter.emit('state', this.getState());
    } catch {
      /* listeners must not break the workspace session */
    }
  }

  private emitEvent<K extends keyof ProjectSessionEventMap>(event: K, payload: ProjectSessionEventMap[K]): void {
    if (this.closed) return;
    try {
      this.emitter.emit(event, payload);
    } catch {
      /* listeners must not break the workspace session */
    }
  }

  private attachChild(child: ProjectSession, token: number): () => void {
    const active = (): boolean => !this.closed && this.childSession === child && this.childToken === token;
    const offState = child.on('state', () => {
      if (active()) this.emitState();
    });
    const offFile = child.on('file-changed', event => {
      if (active()) this.emitEvent('file-changed', { ...event });
    });
    const offLog = child.on('compile-log', chunk => {
      if (active()) this.emitEvent('compile-log', chunk);
    });
    return () => {
      offState();
      offFile();
      offLog();
    };
  }

  /** Selection checks do not need a deep copy of the project tree and build state. */
  getSelection(): ProjectSelection {
    return {
      directory: this.selection.directory,
      projects: [...this.selection.projects],
      folders: [...this.selection.folders],
      generation: this.selection.generation,
      truncated: this.selection.truncated
    };
  }

  private ensureFolderChoice(selection: ProjectSelection, dir: string): ProjectSelection {
    if (selection.projects.includes(dir) || selection.folders.includes(dir)) return selection;
    const others = selection.folders.filter(folder => folder !== dir);
    let truncated = selection.truncated;
    let folders: string[];
    if (others.length >= MAX_FOLDERS) {
      folders = [dir, ...others.slice(0, MAX_FOLDERS - 1)].sort(compareDirectory);
      truncated = true;
    } else {
      folders = [dir, ...others].sort(compareDirectory);
    }
    return { ...selection, folders, truncated };
  }

  private outwardFromChild(child: ProjectSession): ProjectState {
    // ProjectSession.getState returns freshly cloned state, so the anchored outward state can
    // reuse those objects without cloning the file tree or metadata a second time.
    const state = child.getState();
    return {
      ...state,
      projectRoot: this.rootReal,
      projectName: this.projectName,
      selection: this.getSelection(),
      ...(this.fallbackFiles.length ? { fallbackFiles: [...this.fallbackFiles] } : {})
    };
  }

  private idleState(): ProjectState {
    return {
      projectRoot: this.rootReal,
      projectName: this.projectName,
      trusted: false,
      config: { ...DEFAULT_PROJECT_CONFIG },
      mainFiles: [],
      mainFile: null,
      mainSource: 'none',
      files: [],
      sourceFiles: [],
      outline: [],
      compile: idleCompileState(),
      pdf: null,
      updatedAt: Date.now(),
      watchEnabled: false,
      serverVersion: this.serverVersion,
      selection: this.getSelection(),
      ...(this.fallbackFiles.length ? { fallbackFiles: [...this.fallbackFiles] } : {})
    };
  }

  getState(): ProjectState {
    if (this.childSession && this.selection.directory !== null) {
      return this.outwardFromChild(this.childSession);
    }
    return this.idleState();
  }

  private currentScope(): SelectionScope {
    return {
      directory: this.selection.directory,
      projects: this.selection.projects,
      folders: this.selection.folders
    };
  }

  private isOfferedSelection(dir: string, scope: SelectionScope): boolean {
    return dir === scope.directory || scope.projects.includes(dir) || scope.folders.includes(dir);
  }

  private async validateDirectory(input: unknown, scope: SelectionScope): Promise<string> {
    if (typeof input !== 'string') {
      throw new ProjectError('invalid_path', 'directory must be a string');
    }
    if (input.length === 0 || input.length > MAX_RELATIVE_PATH_LENGTH) {
      throw new ProjectError('invalid_path', 'directory is empty or too long');
    }
    let rel: string;
    if (input === '.') {
      rel = '.';
    } else {
      try {
        rel = normalizeRelativePath(input);
      } catch (err) {
        if (err instanceof PathError) throw new ProjectError(err.code, err.message);
        throw new ProjectError('invalid_path', 'Invalid project directory.');
      }
      if (rel !== input) {
        throw new ProjectError('invalid_path', 'directory must be a normalized workspace-relative path');
      }
      if (isForbiddenRelativePath(rel)) {
        throw new ProjectError('forbidden_path', 'path is not accessible');
      }
      if (!isSafeRelativePath(rel)) {
        throw new ProjectError('invalid_path', 'directory is not a valid workspace-relative path');
      }
      let current = this.rootReal;
      for (const segment of rel.split('/')) {
        current = path.join(current, segment);
        if (hasGitMarker(current)) {
          throw new ProjectError('forbidden_path', 'path is inside a nested repository and is not accessible');
        }
      }
    }
    const expected = rel === '.' ? this.rootReal : path.join(this.rootReal, ...rel.split('/'));
    if (rel !== '.' && !isInsideRoot(this.rootReal, expected)) {
      throw new ProjectError('outside_project', 'path escapes the workspace root');
    }
    let stat;
    try {
      stat = await fs.lstat(expected);
    } catch {
      throw new ProjectError('not_found', 'Selected folder does not exist.');
    }
    if (stat.isSymbolicLink()) {
      throw await this.symlinkSelectionError(expected);
    }
    if (!stat.isDirectory()) {
      throw new ProjectError('not_allowed', 'Selected path is not a directory.');
    }
    let real: string;
    try {
      real = await fs.realpath(expected);
    } catch {
      throw new ProjectError('not_found', 'Selected folder does not exist.');
    }
    if (!isInsideRoot(this.rootReal, real) && (rel !== '.' || real !== expected)) {
      throw new ProjectError('outside_project', 'symbolic link escapes the workspace root');
    }
    if (real !== expected) {
      throw new ProjectError('symlink', 'symbolic links are not allowed in the workspace selection');
    }
    if (!this.isOfferedSelection(rel, scope)) {
      throw new ProjectError('not_allowed', 'Selected folder is not an offered project or folder.');
    }
    return rel;
  }

  private async symlinkSelectionError(expected: string): Promise<ProjectError> {
    let real: string | null;
    try {
      real = await fs.realpath(expected);
    } catch {
      real = null;
    }
    if (real !== null && !isInsideRoot(this.rootReal, real)) {
      return new ProjectError('outside_project', 'symbolic link escapes the workspace root');
    }
    return new ProjectError('symlink', 'symbolic links are not allowed in the workspace selection');
  }

  private async validateDirectorySafe(input: string, scope: SelectionScope): Promise<boolean> {
    try {
      await this.validateDirectory(input, scope);
      return true;
    } catch {
      return false;
    }
  }

  private expectedChildRoot(dir: string): string {
    return dir === '.' ? this.rootReal : path.join(this.rootReal, ...dir.split('/'));
  }

  private async openChild(dir: string, scope: SelectionScope): Promise<ProjectSession> {
    await this.validateDirectory(dir, scope);
    const expected = this.expectedChildRoot(dir);
    const child = await ProjectSession.openScoped(
      {
        root: expected,
        stateDir: this.stateDir,
        configStore: this.options.configStore,
        externalDebounceMs: this.options.externalDebounceMs,
        serverVersion: this.options.serverVersion,
        watch: this.options.watch
      },
      {
        workspaceAnchor: this.rootReal,
        nestedProjects: nestedProjectExcludes(dir, scope.projects)
      }
    );
    const stillValid = await this.validateDirectorySafe(dir, scope);
    if (child.rootReal !== expected || !stillValid) {
      await child.close().catch(() => undefined);
      throw new ProjectError('outside_project', 'The selected folder changed while opening.');
    }
    return child;
  }

  private async attachNewChild(dir: string, scope: SelectionScope): Promise<boolean> {
    let child: ProjectSession;
    try {
      child = await this.openChild(dir, scope);
    } catch {
      return false;
    }
    if (this.closed) {
      await child.close().catch(() => undefined);
      return false;
    }
    this.childSession = child;
    this.childToken++;
    this.detachChild = this.attachChild(child, this.childToken);
    return true;
  }

  private async disposeChild(): Promise<void> {
    const oldChild = this.childSession;
    const detach = this.detachChild;
    this.childSession = null;
    this.detachChild = null;
    if (detach) detach();
    if (oldChild) await oldChild.close().catch(() => undefined);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task);
    this.chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /**
   * Explicit project selection. `generation` must match the current selection generation so
   * stale panel choices cannot switch projects after a refresh or invalidation.
   */
  selectProject(directory: string, generation: number): Promise<ProjectState> {
    if (this.closed) {
      return Promise.reject(new ProjectError('bad_request', 'Workspace session is closed.'));
    }
    return this.enqueue(() => this.doSelectProject(directory, generation));
  }

  private async doSelectProject(directoryInput: unknown, generation: unknown): Promise<ProjectState> {
    if (this.closed) throw new ProjectError('bad_request', 'Workspace session is closed.');
    if (
      typeof generation !== 'number' ||
      !Number.isSafeInteger(generation) ||
      generation <= 0 ||
      generation !== this.selection.generation
    ) {
      throw new ProjectError('conflict', 'Project selection changed. Refresh and try again.');
    }
    const scope = this.currentScope();
    let dir: string;
    try {
      dir = await this.validateDirectory(directoryInput, scope);
    } catch (err) {
      if (
        typeof directoryInput === 'string' &&
        directoryInput === this.selection.directory &&
        this.childSession !== null
      ) {
        // The currently selected directory failed revalidation; drop it instead of leaving a
        // stale child alive on a replaced path.
        await this.disposeChild();
        this.selection = {
          ...this.selection,
          directory: null,
          generation: nextGeneration(this.selection.generation)
        };
        if (!this.closed) this.emitState();
      }
      throw err;
    }
    if (this.closed) throw new ProjectError('bad_request', 'Workspace session is closed.');
    if (dir === this.selection.directory) {
      if (!this.childSession) {
        const child = await this.openChild(dir, scope);
        if (this.closed) {
          await child.close().catch(() => undefined);
          throw new ProjectError('bad_request', 'Workspace session is closed.');
        }
        this.childSession = child;
        this.childToken++;
        this.detachChild = this.attachChild(child, this.childToken);
        this.emitState();
      }
      return this.getState();
    }
    const newChild = await this.openChild(dir, scope);
    if (this.closed) {
      await newChild.close().catch(() => undefined);
      throw new ProjectError('bad_request', 'Workspace session is closed.');
    }
    const oldChild = this.childSession;
    const oldDetach = this.detachChild;
    this.detachChild = null;
    if (oldDetach) oldDetach();
    this.childSession = newChild;
    this.childToken++;
    this.detachChild = this.attachChild(newChild, this.childToken);
    this.selection = this.ensureFolderChoice(
      {
        ...this.selection,
        directory: dir,
        generation: nextGeneration(this.selection.generation)
      },
      dir
    );
    this.emitState();
    if (oldChild) await oldChild.close().catch(() => undefined);
    return this.getState();
  }

  /** Rescans the workspace for nested projects and refreshes the selected child session. */
  refreshDerived(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return this.enqueue(() => this.doRefreshDerived());
  }

  private async doRefreshDerived(): Promise<void> {
    if (this.closed) return;
    let scan: DiscoveryResult;
    try {
      scan = await discoverWorkspace(this.rootReal);
    } catch {
      if (this.closed) return;
      await this.disposeChild();
      this.fallbackFiles = [];
      this.selection = {
        directory: null,
        projects: [],
        folders: ['.'],
        generation: nextGeneration(this.selection.generation),
        truncated: false
      };
      if (!this.closed) this.emitState();
      return;
    }
    if (this.closed) return;
    await this.applyScan(scan, false);
  }

  private async applyScan(scan: DiscoveryResult, initial: boolean): Promise<void> {
    let selection: ProjectSelection = {
      directory: this.selection.directory,
      projects: scan.projects,
      folders: scan.folders,
      generation: this.selection.generation,
      truncated: scan.truncated
    };
    let selectionChanged = false;
    const scopeFor = (directory: string | null): SelectionScope => ({
      directory,
      projects: selection.projects,
      folders: selection.folders
    });
    const selected = selection.directory;
    if (selected !== null) {
      const scope = scopeFor(selected);
      let valid = await this.validateDirectorySafe(selected, scope);
      let reopened = false;
      if (valid && !this.childSession) {
        valid = await this.attachNewChild(selected, scope);
        reopened = valid;
      }
      if (valid && this.childSession) {
        if (!reopened) {
          try {
            await this.childSession.setNestedProjects(nestedProjectExcludes(selected, selection.projects));
            await this.childSession.refreshDerived();
          } catch {
            /* Keep the last valid child state unless the directory was replaced or removed. */
          }
        }
        if (!(await this.validateDirectorySafe(selected, scope))) valid = false;
      }
      if (!valid) {
        await this.disposeChild();
        selection = { ...selection, directory: null };
        selectionChanged = true;
      } else {
        selection = this.ensureFolderChoice({ ...selection, directory: selected }, selected);
      }
    }
    if (this.closed) return;
    if (
      selection.directory === null &&
      !this.childSession &&
      !selection.truncated &&
      selection.projects.length === 1
    ) {
      const dir = selection.projects[0]!;
      const scope = scopeFor(dir);
      if (await this.validateDirectorySafe(dir, scope)) {
        if (await this.attachNewChild(dir, scope)) {
          selection = this.ensureFolderChoice({ ...selection, directory: dir }, dir);
          selectionChanged = true;
        }
      }
    }
    if (selectionChanged && !initial) {
      selection = { ...selection, generation: nextGeneration(this.selection.generation) };
    }
    this.selection = selection;
    this.fallbackFiles = scan.fallbackFiles;
    if (!this.closed) this.emitState();
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    const run = async (): Promise<void> => {
      await this.chain.catch(() => undefined);
      await this.disposeChild();
      if (this.selection.directory !== null) {
        this.selection = { ...this.selection, directory: null };
      }
      this.emitter.removeAllListeners();
    };
    this.closePromise = run().catch(() => undefined);
    return this.closePromise;
  }
}
