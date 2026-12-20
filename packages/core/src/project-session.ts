import { version as TEXPANE_VERSION } from '../package.json';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import {
  patchStoredConfig,
  DEFAULT_PROJECT_CONFIG,
  FileProjectConfigStore,
  type ProjectConfigStore
} from './config-store.js';
import { buildLatexmkArgs, findExecutable, runLatexmkCompile } from './compile.js';
import { commitSource } from './save-source.js';
import { ConflictError, ProjectError } from './errors.js';
import {
  ALLOWED_SOURCE_EXTENSIONS,
  PathError,
  buildFileTree,
  canonicalizePath,
  hasAllowedAssetExtension,
  hasAllowedExtension,
  hasGitMarker,
  isBuildArtifactName,
  isForbiddenRelativePath,
  isForbiddenSegment,
  isInsideRoot,
  isNestedRepositoryPath,
  normalizeRelativePath,
  projectIdFor,
  resolveAllowedProjectPath,
  resolveToolReportedPath,
  sha256Hex,
  toPosix,
  walkProjectFiles
} from './paths.js';
import {
  ProjectIndex,
  buildFileMetadata,
  buildOutlineFromIndex,
  emptyFileMetadata,
  type FileMetadata
} from './project-index.js';
import { RevisionStore, type RevisionMeta } from './revision-store.js';
import { checkRootIdentity, checkRootIdentitySync } from './root-identity.js';
import { MAX_RELATIVE_PATH_LENGTH, isSafeRelativePath } from './safe-paths.js';
import { synctexForward, synctexReverse } from './synctex.js';
import type {
  CompileState,
  EffectiveConfig,
  Engine,
  FileChangedEvent,
  FileContent,
  FileNode,
  MainCandidate,
  OutlineItem,
  PdfInfo,
  ProjectConfig,
  ProjectConfigPatch,
  ProjectState,
  ProjectSessionEventMap,
  SyncForwardResult,
  SyncReverseResult
} from './types.js';

export { TEXPANE_VERSION };
/** Protocol version advertised by `/api/health` and required by remote clients. */
export const REMOTE_PROTOCOL_VERSION = 2;
export { MAX_REVISION_RANGE_BYTES } from './revision-store.js';
const MAX_EDITABLE_BYTES = 5 * 1024 * 1024;
const DEFAULT_DEBOUNCE_MS = 400;
const AUTOMATIC_COMPILES = new Set(['external', 'save', 'config']);

export interface ProjectSessionOptions {
  /** Project root directory (trusted only after explicit opt-in). */
  root: string;
  /** Require a previously resolved root to remain canonical when opening an editor session. */
  pinRoot?: boolean;
  /** TeXPane state directory; must be outside the project root. */
  stateDir: string;
  configStore?: ProjectConfigStore;
  /** Relative roots owned by other standalone sessions on this host. */
  nestedProjects?: readonly string[];
  /** Test hook: override external-change debounce. */
  externalDebounceMs?: number;
  serverVersion?: string;
  /** Disable chokidar (tests that drive events manually). */
  watch?: boolean;
}

/** Internal workspace scope passed by {@link WorkspaceSession} when opening a child session. */
export interface ProjectSessionScope {
  /** Immutable canonical workspace root used to classify replaced project directories. */
  workspaceAnchor: string;
  /** Child-relative directories that are separate detected nested projects. */
  nestedProjects?: readonly string[];
}

interface InternalSessionScope {
  workspaceAnchor: string | null;
  nestedProjects: readonly string[];
}

interface CurrentRun {
  abort: AbortController;
  promise: Promise<void>;
  mainFile: string;
  mainFileAbs: string;
  engine: Engine;
  buildDir: string;
}

export class ProjectSession {
  readonly rootReal: string;
  readonly projectName: string;
  readonly stateDir: string;
  readonly projectStateDir: string;
  readonly revisionDir: string;
  readonly serverVersion: string;
  private readonly configStore: ProjectConfigStore;
  private readonly emitter = new EventEmitter();
  private readonly externalDebounceMs: number;
  private readonly watchEnabledOption: boolean;
  private readonly workspaceAnchor: string | null;
  private nestedProjectExcludes: string[];

  private config: ProjectConfig = { ...DEFAULT_PROJECT_CONFIG };
  private files: FileNode[] = [];
  private sourceFiles: string[] = [];
  private knownHashes = new Map<string, string>();
  private mainCandidates: MainCandidate[] = [];
  private mainFile: string | null = null;
  private mainSource: 'pinned' | 'auto' | 'none' = 'none';
  private outline: OutlineItem[] = [];
  private compile: CompileState = {
    status: 'idle',
    running: false,
    queued: false,
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    mainFile: null,
    engine: 'pdflatex',
    diagnostics: [],
    errorSummary: null,
    logTail: '',
    pdfRev: null,
    lastSuccess: null,
    runCount: 0,
    pdfStale: false
  };
  private lastSuccess: RevisionMeta | null = null;
  private lastLog = '';
  private watcher: FSWatcher | null = null;
  private referencedAssets = new Set<string>();
  private knownAssetHashes = new Map<string, string>();
  private initialAssets = new Map<string, fsSync.Stats>();
  private closed = false;
  private initialized = false;
  private currentRun: CurrentRun | null = null;
  private queued = false;
  private queuedReason: string | null = null;
  private externalCompileTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private saveChain: Promise<void> = Promise.resolve();
  private configChain: Promise<void> = Promise.resolve();
  private refreshChain: Promise<void> = Promise.resolve();
  private idleWaiters: Array<() => void> = [];
  private readonly revisions: RevisionStore;
  private readonly index = new ProjectIndex();
  private changeCounter = 0;
  private readonly changeVersions = new Map<string, number>();
  private readonly pendingChanges = new Map<string, { version: number; buffer?: Buffer }>();
  private readonly inFlightSaves = new Map<string, number>();

  private constructor(
    options: ProjectSessionOptions,
    scope: InternalSessionScope = { workspaceAnchor: null, nestedProjects: options.nestedProjects ?? [] }
  ) {
    this.rootReal = options.root;
    this.projectName = path.basename(options.root);
    this.stateDir = path.resolve(options.stateDir);
    this.projectStateDir = path.join(options.stateDir, 'projects', projectIdFor(options.root));
    this.revisions = new RevisionStore(this.projectStateDir);
    this.revisionDir = this.revisions.revisionDir;
    this.serverVersion = options.serverVersion ?? TEXPANE_VERSION;
    this.configStore = options.configStore ?? new FileProjectConfigStore(this.stateDir);
    this.externalDebounceMs = options.externalDebounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.watchEnabledOption = options.watch !== false;
    this.workspaceAnchor = scope.workspaceAnchor;
    this.nestedProjectExcludes = normalizeNestedProjects(scope.nestedProjects);
  }

  static async open(options: ProjectSessionOptions): Promise<ProjectSession> {
    let root: string;
    try {
      root = await fs.realpath(options.root);
      if (!(await fs.stat(root)).isDirectory()) throw new Error('not a directory');
    } catch {
      throw new ProjectError('not_found', 'Project directory does not exist or cannot be accessed.');
    }
    if (options.pinRoot && root !== path.resolve(options.root)) {
      throw new ProjectError('symlink', 'Project directory changed while opening.');
    }
    const stateDir = await resolveStateDir(options.stateDir, root);
    const session = new ProjectSession({ ...options, root, stateDir });
    await session.init();
    return session;
  }

  /**
   * Opens a workspace-scoped child session. The requested root path must already be the canonical
   * directory inside the immutable workspace anchor; a replaced directory is never silently rebound.
   */
  static async openScoped(options: ProjectSessionOptions, scope: ProjectSessionScope): Promise<ProjectSession> {
    const anchor = scope.workspaceAnchor;
    const expected = path.resolve(options.root);
    if (expected !== anchor && !isInsideRoot(anchor, expected)) {
      throw new ProjectError('outside_project', 'Project directory escapes the workspace root.');
    }
    const failure = await checkRootIdentity(expected, anchor);
    if (failure) throw new ProjectError(failure.code, failure.message);
    const stateDir = await resolveStateDir(options.stateDir, expected);
    const session = new ProjectSession(
      { ...options, root: expected, stateDir },
      { workspaceAnchor: anchor, nestedProjects: scope.nestedProjects ?? [] }
    );
    await session.init();
    return session;
  }

  private async init(): Promise<void> {
    const stored = await this.configStore.load(this.rootReal);
    if (stored) {
      this.config = {
        main: stored.main ?? null,
        engine: stored.engine ?? DEFAULT_PROJECT_CONFIG.engine,
        compileMode: stored.compileMode ?? DEFAULT_PROJECT_CONFIG.compileMode,
        trusted: stored.trusted ?? false
      };
    }
    await fs.mkdir(this.revisionDir, { recursive: true });
    await this.restoreLastSuccess();
    await this.refreshDerived();
    this.compile.mainFile = this.mainFile;
    this.compile.engine = this.config.engine;
    this.syncPdfState();
    if (this.watchEnabledOption) await this.startWatcher();
    this.initialized = true;
  }

  private get projectBuildRoot(): string {
    return path.join(this.projectStateDir, 'build');
  }

  private async verifyRootIdentity(): Promise<void> {
    const failure = await checkRootIdentity(this.rootReal, this.workspaceAnchor);
    if (failure) throw new ProjectError(failure.code, failure.message);
  }

  private verifyRootIdentitySync(): void {
    const failure = checkRootIdentitySync(this.rootReal, this.workspaceAnchor);
    if (failure) throw new ProjectError(failure.code, failure.message);
  }

  private rootIdentityValidSync(): boolean {
    return checkRootIdentitySync(this.rootReal, this.workspaceAnchor) === null;
  }

  private isInNestedProject(rel: string): boolean {
    for (const prefix of this.nestedProjectExcludes) {
      if (rel === prefix || rel.startsWith(`${prefix}/`)) return true;
    }
    return false;
  }

  /**
   * Updates the child-relative directories of separate detected nested projects. Used by the
   * workspace session after rediscovery so parent selections never offer nested project mains.
   */
  setNestedProjects(projects: readonly string[]): Promise<void> {
    const normalized = normalizeNestedProjects(projects);
    const run = this.refreshChain.then(async () => {
      if (this.closed) return;
      if (sameProjects(this.nestedProjectExcludes, normalized)) return;
      this.nestedProjectExcludes = normalized;
      if (this.workspaceAnchor === null) {
        this.clearExternalCompileTimer();
        if (this.currentRun && this.isInNestedProject(this.currentRun.mainFile)) this.stopCompile();
        // Re-index newly included files even if they changed while excluded.
        await this.scanAndParse();
        this.emitState();
        return;
      }
      await this.clearStalePinnedMain();
      if (this.closed) return;
      this.applyDerivedFromIndex();
      this.emitState();
    });
    this.refreshChain = run.catch(() => undefined);
    return run;
  }

  buildDirFor(mainFile: string, engine: Engine): string {
    const key = sha256Hex(`${engine}|${mainFile}`).slice(0, 10);
    return path.join(this.projectBuildRoot, key);
  }

  private async restoreLastSuccess(): Promise<void> {
    const restored = await this.revisions.restoreLastSuccess();
    if (!restored) {
      this.lastSuccess = null;
      return;
    }
    this.lastSuccess = restored;
    this.compile.lastSuccess = {
      rev: restored.rev,
      mainFile: restored.mainFile,
      engine: restored.engine,
      at: restored.builtAt
    };
    this.compile.pdfRev = restored.rev;
  }

  // ---------------------------------------------------------------- events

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
      /* listeners must not break the session */
    }
  }

  // --------------------------------------------------------------- scanning

  private scheduleRefresh(): void {
    if (this.closed) return;
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshPending()
        .then(() => this.emitState())
        .catch(() => undefined);
    }, 100);
  }

  /** Full project discovery. Manual refresh and initial open always read the complete tree. */
  async refreshDerived(): Promise<void> {
    const run = this.refreshChain.then(() => this.scanAndParse());
    this.refreshChain = run.catch(() => undefined);
    await run;
  }

  /** Applies only the source paths whose saved or watched changes are pending. */
  private refreshPending(): Promise<void> {
    const run = this.refreshChain.then(() => this.processPendingChanges());
    this.refreshChain = run.catch(() => undefined);
    return run;
  }

  /** Recomputes derived session state from the index without reading project files. */
  private refreshStateFromIndex(): Promise<void> {
    const run = this.refreshChain.then(() => {
      if (this.closed) return;
      const previousMain = this.mainFile;
      this.resolveMain();
      if (this.mainFile !== previousMain) this.outline = buildOutlineFromIndex(this.index, this.mainFile);
      this.compile.mainFile = this.mainFile;
      this.compile.engine = this.config.engine;
      this.syncPdfState();
    });
    this.refreshChain = run.catch(() => undefined);
    return run;
  }

  private async scanAndParse(): Promise<void> {
    if (this.closed) return;
    await this.verifyRootIdentity();
    this.index.beginReset();
    try {
      const { files } = await walkProjectFiles(this.rootReal, { pinRoot: true });
      const entries = new Map<string, FileMetadata>();
      const readVersions = new Map<string, number>();
      const scanFile = async (rel: string) => {
        if (this.workspaceAnchor === null && this.isInNestedProject(rel)) return;
        const versionBefore = this.changeVersions.get(rel) ?? 0;
        const metadata = await this.readPathMetadata(rel);
        const versionAfter = this.changeVersions.get(rel) ?? 0;
        if (metadata === null) {
          // A pending change owns this path; leave it for the incremental pass.
          if (this.pendingChanges.has(rel)) return;
          entries.set(rel, emptyFileMetadata());
        } else {
          entries.set(rel, metadata);
        }
        if (versionBefore === versionAfter) readVersions.set(rel, versionAfter);
      };
      // Limit outstanding reads, including when opening projects with large sources.
      const concurrency = 4;
      for (let offset = 0; offset < files.length; offset += concurrency) {
        if (this.closed) return;
        await Promise.all(files.slice(offset, offset + concurrency).map(scanFile));
      }
      for (const [rel, pending] of [...this.pendingChanges]) {
        const readVersion = readVersions.get(rel);
        if (readVersion !== undefined && pending.version <= readVersion) {
          this.pendingChanges.delete(rel);
          this.updateDirty(rel);
        }
      }
      const keepDirty = new Set<string>();
      for (const rel of this.pendingChanges.keys()) keepDirty.add(rel);
      for (const rel of this.inFlightSaves.keys()) keepDirty.add(rel);
      this.index.reset(entries, keepDirty);
      for (const rel of [...this.changeVersions.keys()]) {
        if (!entries.has(rel) && !this.pendingChanges.has(rel)) this.changeVersions.delete(rel);
      }
      await this.clearStalePinnedMain();
    } finally {
      this.index.endReset();
    }
    if (this.pendingChanges.size > 0) {
      await this.processPendingChanges();
    } else {
      this.applyDerivedFromIndex();
    }
  }

  /** Removes a pinned main that no longer exists as an allowed own main inside the project. */
  private async clearStalePinnedMain(): Promise<void> {
    const pinned = this.config.main;
    if (!pinned || this.pendingChanges.has(pinned)) return;
    let exists = false;
    if (!this.isInNestedProject(pinned)) {
      try {
        const resolved = await resolveAllowedProjectPath(this.rootReal, pinned, {
          mustExist: true,
          extensions: ['.tex'],
          pinRoot: true
        });
        exists = resolved.rel === pinned;
      } catch {
        /* Missing or replaced main files are cleared below. */
      }
    }
    if (!exists) this.forgetPinnedMain(pinned);
  }

  private forgetPinnedMain(rel: string): void {
    if (this.config.main !== rel) return;
    this.config = { ...this.config, main: null };
    // Persist the cleared pin in order with other config writes without blocking discovery.
    const persist = this.configChain.then(async () => {
      try {
        await this.verifyRootIdentity();
        await patchStoredConfig(this.configStore, this.rootReal, { main: null }, rel);
      } catch {
        /* best effort */
      }
    });
    this.configChain = persist.then(
      () => undefined,
      () => undefined
    );
  }

  /**
   * Reads one allowed source path into bounded metadata. Returns null when the path no longer
   * exists or is not an allowed regular file inside the project root.
   */
  private async readPathMetadata(rel: string): Promise<FileMetadata | null> {
    if (!rel || isForbiddenRelativePath(rel) || isNestedRepositoryPath(this.rootReal, rel)) return null;
    const abs = path.join(this.rootReal, ...rel.split('/'));
    let lstat;
    try {
      lstat = await fs.lstat(abs);
    } catch {
      return null;
    }
    if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
    let real: string;
    try {
      real = await fs.realpath(abs);
    } catch {
      return null;
    }
    if (!isInsideRoot(this.rootReal, real)) return null;
    const realRel = toPosix(path.relative(this.rootReal, real));
    if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(this.rootReal, realRel)) return null;
    if (lstat.size > MAX_EDITABLE_BYTES) return emptyFileMetadata();
    let buf: Buffer;
    try {
      buf = await fs.readFile(real);
    } catch {
      return emptyFileMetadata();
    }
    if (buf.length > MAX_EDITABLE_BYTES) return emptyFileMetadata();
    return buildFileMetadata(rel, buf, this.rootReal);
  }

  private updateDirty(rel: string): void {
    if (this.pendingChanges.has(rel) || (this.inFlightSaves.get(rel) ?? 0) > 0) {
      this.index.markDirty(rel);
    } else {
      this.index.clearDirty(rel);
    }
  }

  private noteSourceChange(rel: string, buffer?: Buffer): void {
    const version = ++this.changeCounter;
    this.changeVersions.set(rel, version);
    this.pendingChanges.set(rel, buffer ? { version, buffer } : { version });
    this.updateDirty(rel);
  }

  private beginInFlightSave(rel: string): void {
    this.inFlightSaves.set(rel, (this.inFlightSaves.get(rel) ?? 0) + 1);
    this.updateDirty(rel);
  }

  private endInFlightSave(rel: string): void {
    const remaining = (this.inFlightSaves.get(rel) ?? 0) - 1;
    if (remaining > 0) this.inFlightSaves.set(rel, remaining);
    else this.inFlightSaves.delete(rel);
    this.updateDirty(rel);
  }

  private async processPendingChanges(): Promise<void> {
    if (this.closed) return;
    let mutated = false;
    let guard = 0;
    while (this.pendingChanges.size > 0 && guard++ < 1000) {
      if (this.closed) break;
      const batch = [...this.pendingChanges.entries()];
      for (const [rel, pending] of batch) {
        if (this.closed) break;
        if (this.pendingChanges.get(rel)?.version !== pending.version) continue;
        let metadata: FileMetadata | null;
        if (pending.buffer) {
          metadata = buildFileMetadata(rel, pending.buffer, this.rootReal);
        } else {
          metadata = await this.readPathMetadata(rel);
        }
        // A newer change arrived while reading; leave it dirty for the next pass.
        if (this.pendingChanges.get(rel)?.version !== pending.version) continue;
        if (metadata === null) {
          this.index.deleteEntry(rel);
          this.forgetPinnedMain(rel);
        } else {
          this.index.setEntry(rel, metadata);
        }
        this.pendingChanges.delete(rel);
        this.updateDirty(rel);
        mutated = true;
      }
    }
    if (mutated) this.applyDerivedFromIndex();
  }

  /** Rebuilds candidates, tree, hashes, assets, main selection, outline and PDF staleness. */
  private applyDerivedFromIndex(): void {
    const paths = this.index.paths();
    const hashes = new Map<string, string>();
    const candidates: MainCandidate[] = [];
    const assets = new Set<string>();
    for (const rel of paths) {
      const pending = this.pendingChanges.get(rel);
      // A pending deletion must not resurrect hashes or candidates before it is applied.
      if (pending && !pending.buffer) continue;
      const meta = this.index.get(rel);
      if (!meta) continue;
      if (meta.hash !== null) hashes.set(rel, meta.hash);
      if (meta.mainScore !== null && meta.mainScore >= 0 && !this.isInNestedProject(rel)) {
        candidates.push({ file: rel, score: meta.mainScore, title: meta.title });
      }
      for (const asset of meta.assets) assets.add(asset);
    }
    candidates.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
    this.sourceFiles = paths;
    this.files = buildFileTree(paths, collectUsefulDirs(paths));
    this.knownHashes = hashes;
    for (const previous of this.referencedAssets) {
      if (!assets.has(previous)) {
        this.initialAssets.delete(previous);
        this.knownAssetHashes.delete(previous);
      }
    }
    this.referencedAssets = assets;
    this.mainCandidates = candidates;
    this.resolveMain();
    this.outline = buildOutlineFromIndex(this.index, this.mainFile);
    this.compile.mainFile = this.mainFile;
    this.compile.engine = this.config.engine;
    this.syncPdfState();
  }

  private resolveMain(): void {
    if (
      this.config.main &&
      this.sourceFiles.includes(this.config.main) &&
      !this.isInNestedProject(this.config.main)
    ) {
      this.mainFile = this.config.main;
      this.mainSource = 'pinned';
      return;
    }
    const top = this.mainCandidates[0];
    if (top) {
      this.mainFile = top.file;
      this.mainSource = 'auto';
    } else {
      this.mainFile = null;
      this.mainSource = 'none';
    }
  }

  /** Returns allowed .tex paths whose CRLF-normalized UTF-8 source hash matches. */
  findTexCandidates(normalizedSha256: string): readonly string[] {
    return this.index.findTexCandidates(normalizedSha256);
  }

  // --------------------------------------------------------------- reading

  async readFile(relInput: string): Promise<FileContent> {
    await this.verifyRootIdentity();
    const resolved = await this.resolveProjectPath(relInput, { extensions: ALLOWED_SOURCE_EXTENSIONS });
    let buf: Buffer;
    let stat;
    try {
      buf = await fs.readFile(resolved.abs);
      stat = await fs.stat(resolved.abs);
    } catch {
      throw new ProjectError('not_found', 'File not found.');
    }
    if (buf.length > MAX_EDITABLE_BYTES) {
      throw new ProjectError('too_large', 'File is too large to open in the editor.');
    }
    const content = buf.toString('utf8');
    const hash = sha256Hex(buf);
    return { path: resolved.rel, content, hash, mtimeMs: stat.mtimeMs, size: stat.size };
  }

  private async resolveProjectPath(
    relInput: string,
    options: { mustExist?: boolean; forWrite?: boolean; extensions?: readonly string[] } = {}
  ): Promise<{ abs: string; rel: string }> {
    try {
      return await resolveAllowedProjectPath(this.rootReal, relInput, { ...options, pinRoot: true });
    } catch (err) {
      if (err instanceof PathError) throw new ProjectError(err.code, err.message);
      throw err;
    }
  }

  // --------------------------------------------------------------- writing

  /**
   * Saves an edited source file. When `expectedHash` is supplied and the on-disk file has changed
   * (e.g. an agent edited it concurrently), a ConflictError carrying the disk content is raised
   * instead of silently overwriting newer work.
   */
  saveFile(relInput: string, content: string, expectedHash?: string | null): Promise<FileContent> {
    // Serialize the check and rename as one operation for all clients of this session.
    const save = this.saveChain.then(() => this.persistFile(relInput, content, expectedHash));
    this.saveChain = save.then(
      () => undefined,
      () => undefined
    );
    return save;
  }

  private async persistFile(
    relInput: string,
    content: string,
    expectedHash?: string | null
  ): Promise<FileContent> {
    if (this.closed) throw new ProjectError('bad_request', 'Project session is closed.');
    await this.verifyRootIdentity();
    if (typeof content !== 'string') throw new ProjectError('bad_request', 'content must be a string');
    const buffer = Buffer.from(content, 'utf8');
    if (buffer.length > MAX_EDITABLE_BYTES) throw new ProjectError('too_large', 'File is too large to save.');
    const resolved = await this.resolveProjectPath(relInput, {
      mustExist: true,
      forWrite: true,
      extensions: ALLOWED_SOURCE_EXTENSIONS
    });
    this.beginInFlightSave(resolved.rel);
    try {
      let diskBuf: Buffer;
      let stat;
      try {
        diskBuf = await fs.readFile(resolved.abs);
        stat = await fs.stat(resolved.abs);
      } catch {
        throw new ProjectError('not_found', 'File not found.');
      }
      const diskHash = sha256Hex(diskBuf);
      if (typeof expectedHash === 'string' && expectedHash.length > 0 && expectedHash !== diskHash) {
        throw new ConflictError(diskBuf.toString('utf8'), diskHash);
      }
      const hash = sha256Hex(buffer);
      if (hash === diskHash) {
        // Nothing to write, but still refresh metadata for callers.
        const current = await this.readFile(resolved.rel);
        if (current.hash !== diskHash) throw new ConflictError(current.content, current.hash);
        return current;
      }
      const dir = path.dirname(resolved.abs);
      const tmp = path.join(
        dir,
        `.${path.basename(resolved.abs)}.texpane-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`
      );
      try {
        await fs.writeFile(tmp, buffer, { mode: stat.mode & 0o777, flag: 'wx' });
        await fs.chmod(tmp, stat.mode & 0o777);
        await this.resolveProjectPath(resolved.rel, {
          mustExist: true,
          forWrite: true,
          extensions: ALLOWED_SOURCE_EXTENSIONS
        });
        await commitSource(resolved.abs, tmp, diskHash);
      } catch (err) {
        if (err instanceof ProjectError) throw err;
        throw new ProjectError('bad_request', `Save failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
      }
      const now = Date.now();
      this.knownHashes.set(resolved.rel, hash);
      this.noteSourceChange(resolved.rel, buffer);
      const event: FileChangedEvent = { path: resolved.rel, hash, mtimeMs: now, origin: 'save', at: now };
      this.emitter.emit('file-changed', event);
      await this.refreshPending();
      this.emitState();
      if (this.config.trusted && (this.config.compileMode === 'on-save' || this.config.compileMode === 'auto')) {
        try {
          this.enqueueCompile('save');
        } catch {
          /* A replaced root or vanished main must not surface from an automatic save compile. */
        }
      }
      const after = await fs.stat(resolved.abs);
      return { path: resolved.rel, content, hash, mtimeMs: after.mtimeMs, size: buffer.length };
    } finally {
      this.endInFlightSave(resolved.rel);
    }
  }

  // --------------------------------------------------------------- config

  updateConfig(patch: ProjectConfigPatch): Promise<ProjectConfig> {
    // Apply each patch to the latest persisted state, even across concurrent requests.
    const update = this.configChain.then(() => this.persistConfig(patch));
    this.configChain = update.then(
      () => undefined,
      () => undefined
    );
    return update;
  }

  private async persistConfig(patch: ProjectConfigPatch): Promise<ProjectConfig> {
    if (this.closed) throw new ProjectError('bad_request', 'Project session is closed.');
    if (!patch || typeof patch !== 'object') throw new ProjectError('bad_request', 'Invalid config');
    await this.verifyRootIdentity();
    const normalized: ProjectConfigPatch = { ...patch };
    if (typeof patch.main === 'string') {
      const resolved = await this.resolveProjectPath(patch.main, {
        mustExist: true,
        extensions: ['.tex']
      });
      if (this.isInNestedProject(resolved.rel)) {
        throw new ProjectError('not_allowed', 'The main file belongs to a separate nested project.');
      }
      normalized.main = resolved.rel;
    }
    let next: ProjectConfig;
    try {
      next = await patchStoredConfig(this.configStore, this.rootReal, normalized);
    } catch (err) {
      if (err instanceof PathError) throw new ProjectError(err.code, err.message);
      if (err instanceof ProjectError) throw err;
      throw new ProjectError('bad_request', err instanceof Error ? err.message : String(err));
    }
    const previous = this.config;
    this.config = next;
    if (!next.trusted) {
      this.clearExternalCompileTimer();
      this.queued = false;
      this.queuedReason = null;
      this.compile.queued = false;
    } else if (next.compileMode === 'manual') {
      this.clearExternalCompileTimer();
      if (AUTOMATIC_COMPILES.has(this.queuedReason ?? '')) {
        this.queued = false;
        this.queuedReason = null;
        this.compile.queued = false;
      }
    }
    await this.refreshStateFromIndex();
    this.emitState();
    const mainChanged = previous.main !== next.main || previous.engine !== next.engine;
    if (mainChanged && this.mainFile && this.config.trusted && this.config.compileMode !== 'manual') {
      this.enqueueCompile('config');
    }
    return this.config;
  }

  // ------------------------------------------------------------- watching

  private async startWatcher(): Promise<void> {
    await this.verifyRootIdentity();
    const ignored = (candidate: string): boolean => {
      const rel = toPosix(path.relative(this.rootReal, candidate));
      if (!rel || rel === '' || rel.startsWith('..')) return false;
      const segments = rel.split('/');
      if (segments.some(s => s.startsWith('.') || s === 'node_modules')) return true;
      if (segments.some(s => isForbiddenSegment(s))) return true;
      if (isNestedRepositoryPath(this.rootReal, rel)) return true;
      const base = segments[segments.length - 1] ?? '';
      if (isBuildArtifactName(base)) return true;
      let isDir: boolean;
      try {
        const stat = fsSync.lstatSync(candidate);
        if (stat.isSymbolicLink()) return true;
        isDir = stat.isDirectory();
        // Remember the initial scan without reading large images. The OS can
        // report their creation after chokidar has emitted its ready event.
        if (!this.initialized && stat.isFile() && this.referencedAssets.has(rel) && !this.initialAssets.has(rel)) {
          this.initialAssets.set(rel, stat);
        }
      } catch {
        isDir = !base.includes('.');
      }
      // Prune nested Git repositories/worktrees before chokidar descends into them.
      if (isDir) return hasGitMarker(candidate);
      // Only source files and referenced figure/image dependencies are relevant to the watcher.
      return !(hasAllowedExtension(rel) || hasAllowedAssetExtension(rel));
    };
    try {
      this.watcher = chokidar.watch(this.rootReal, {
        ignored,
        ignoreInitial: true,
        persistent: true,
        followSymlinks: false,
        awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
        depth: 20
      });
      this.watcher.on('add', p => void this.handleFsEvent(p, 'change'));
      this.watcher.on('change', p => void this.handleFsEvent(p, 'change'));
      this.watcher.on('unlink', p => void this.handleFsEvent(p, 'unlink'));
      this.watcher.on('error', () => undefined);
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 1500);
        this.watcher?.once('ready', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    } catch {
      this.watcher = null;
    }
  }

  private async handleFsEvent(absPath: string, kind: 'change' | 'unlink'): Promise<void> {
    if (this.closed) return;
    if (!this.rootIdentityValidSync()) return;
    if (!absPath.startsWith(this.rootReal + path.sep)) return;
    const rel = toPosix(path.relative(this.rootReal, absPath));
    if (!rel || isForbiddenRelativePath(rel) || isNestedRepositoryPath(this.rootReal, rel)) return;
    if (this.workspaceAnchor === null && this.isInNestedProject(rel)) return;
    if (isBuildArtifactName(path.posix.basename(rel))) return;
    const isSource = hasAllowedExtension(rel);
    const isAsset = !isSource && hasAllowedAssetExtension(rel);
    if (!isSource && !isAsset) return;
    if (isAsset) {
      await this.handleAssetFsEvent(absPath, rel, kind);
      return;
    }
    if (kind === 'unlink') {
      const previouslyKnown = this.knownHashes.has(rel);
      this.knownHashes.delete(rel);
      if (!previouslyKnown) return;
      this.noteSourceChange(rel);
      const now = Date.now();
      this.emitter.emit('file-changed', {
        path: rel,
        hash: null,
        mtimeMs: null,
        origin: 'delete',
        at: now
      } satisfies FileChangedEvent);
      this.scheduleRefresh();
      this.scheduleExternalCompile();
      return;
    }
    let buf: Buffer;
    let stat;
    try {
      // A filesystem event is not evidence that the target is an allowed source.
      stat = await fs.lstat(absPath);
      if (!stat.isFile() || stat.size > MAX_EDITABLE_BYTES) return;
      const real = await fs.realpath(absPath);
      const canonicalRel = toPosix(path.relative(this.rootReal, real));
      if (
        !isInsideRoot(this.rootReal, real) ||
        isForbiddenRelativePath(canonicalRel) ||
        isNestedRepositoryPath(this.rootReal, canonicalRel)
      )
        return;
      buf = await fs.readFile(real);
    } catch {
      return;
    }
    if (
      this.closed ||
      buf.length > MAX_EDITABLE_BYTES ||
      (this.workspaceAnchor === null && this.isInNestedProject(rel))
    )
      return;
    const hash = sha256Hex(buf);
    const prev = this.knownHashes.get(rel);
    if (prev === hash) return; // our own save or duplicate event
    const now = Date.now();
    this.knownHashes.set(rel, hash);
    this.noteSourceChange(rel, buf);
    this.emitter.emit('file-changed', {
      path: rel,
      hash,
      mtimeMs: stat.mtimeMs,
      origin: 'external',
      at: now
    } satisfies FileChangedEvent);
    this.scheduleRefresh();
    this.scheduleExternalCompile();
  }

  private async handleAssetFsEvent(absPath: string, rel: string, kind: 'change' | 'unlink'): Promise<void> {
    if (this.closed) return;
    if (!this.rootIdentityValidSync()) return;
    if (kind === 'unlink') {
      this.initialAssets.delete(rel);
      this.knownAssetHashes.delete(rel);
      if (this.referencedAssets.has(rel)) this.scheduleExternalCompile();
      return;
    }
    if (!this.referencedAssets.has(rel)) return;
    let buf: Buffer;
    try {
      const lstat = await fs.lstat(absPath);
      if (lstat.isSymbolicLink() || !lstat.isFile()) return;
      const real = await fs.realpath(absPath);
      if (!isInsideRoot(this.rootReal, real)) return;
      const realRel = toPosix(path.relative(this.rootReal, real));
      if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(this.rootReal, realRel)) return;
      if (lstat.size > 128 * 1024 * 1024) return;
      const before = this.initialAssets.get(rel);
      if (
        before &&
        before.ino === lstat.ino &&
        before.size === lstat.size &&
        before.mtimeMs === lstat.mtimeMs &&
        before.ctimeMs === lstat.ctimeMs
      )
        return;
      this.initialAssets.delete(rel);
      buf = await fs.readFile(real);
    } catch {
      return;
    }
    if (this.closed || (this.workspaceAnchor === null && this.isInNestedProject(rel))) return;
    const hash = sha256Hex(buf);
    const prev = this.knownAssetHashes.get(rel);
    if (prev === hash) return;
    this.knownAssetHashes.set(rel, hash);
    // Figure/image changes only matter when the document references them; compilation output
    // lives outside the project tree, so this cannot feed back into a watch loop.
    if (this.referencedAssets.has(rel)) {
      this.scheduleExternalCompile();
    }
  }

  private clearExternalCompileTimer(): void {
    if (this.externalCompileTimer) {
      clearTimeout(this.externalCompileTimer);
      this.externalCompileTimer = null;
    }
  }

  private scheduleExternalCompile(): void {
    if (this.closed) return;
    if (!this.config.trusted) return;
    if (this.config.compileMode === 'manual') return;
    if (!this.rootIdentityValidSync()) return;
    this.clearExternalCompileTimer();
    this.externalCompileTimer = setTimeout(() => {
      this.externalCompileTimer = null;
      if (this.closed) return;
      if (!this.config.trusted || this.config.compileMode === 'manual') return;
      if (!this.mainFile) return;
      try {
        this.enqueueCompile('external');
      } catch {
        /* The root or main file changed before the automatic compile could start. */
      }
    }, this.externalDebounceMs);
  }

  // ------------------------------------------------------------- compiling

  private syncPdfState(): void {
    const success = this.lastSuccess;
    if (success) {
      this.compile.pdfRev = success.rev;
      this.compile.lastSuccess = {
        rev: success.rev,
        mainFile: success.mainFile,
        engine: success.engine,
        at: success.builtAt
      };
      const mismatch = success.mainFile !== this.mainFile || success.engine !== this.config.engine;
      if (!this.compile.running) {
        this.compile.pdfStale = mismatch || this.compile.status === 'error' || this.compile.status === 'stopped';
      } else {
        this.compile.pdfStale = true;
      }
    } else {
      this.compile.pdfRev = null;
      this.compile.lastSuccess = null;
      this.compile.pdfStale = false;
    }
  }

  private setErrorDiagnostic(message: string): void {
    this.compile.diagnostics = [
      { severity: 'error', message, file: null, line: null, column: null, source: 'texpane' }
    ];
    this.compile.errorSummary = message;
  }

  enqueueCompile(reason: string): { started: boolean; queued: boolean } {
    if (this.closed) return { started: false, queued: false };
    this.verifyRootIdentitySync();
    if (!this.config.trusted) {
      throw new ProjectError(
        'untrusted',
        'Project is not trusted; enable compilation in the configuration first.'
      );
    }
    if (!this.mainFile) {
      if (this.currentRun) {
        this.queued = this.compile.queued = false;
        this.queuedReason = null;
        this.emitState();
        throw new ProjectError('no_main', 'No compilable main file found.');
      }
      this.compile.status = 'error';
      this.compile.running = false;
      this.compile.queued = false;
      this.compile.finishedAt = Date.now();
      this.compile.mainFile = null;
      this.compile.engine = this.config.engine;
      this.setErrorDiagnostic(
        'No compilable main file found (a .tex file containing \\documentclass is required).'
      );
      this.emitState();
      throw new ProjectError('no_main', 'No compilable main file found.');
    }
    if (this.currentRun) {
      this.queued = true;
      // A later file notification must not turn an explicit request into an automatic one.
      if (!this.queuedReason || !AUTOMATIC_COMPILES.has(reason)) this.queuedReason = reason;
      this.compile.queued = true;
      this.emitState();
      return { started: false, queued: true };
    }
    this.startCompile();
    return { started: true, queued: false };
  }

  private startCompile(): void {
    const mainFile = this.mainFile;
    const engine = this.config.engine;
    if (!mainFile) return;
    const mainFileAbs = path.join(this.rootReal, ...mainFile.split('/'));
    const buildDir = this.buildDirFor(mainFile, engine);
    const abort = new AbortController();
    const startedAt = Date.now();
    this.compile = {
      ...this.compile,
      status: 'running',
      running: true,
      queued: this.queued,
      startedAt,
      finishedAt: null,
      exitCode: null,
      mainFile,
      engine,
      diagnostics: [],
      errorSummary: null,
      logTail: '',
      runCount: this.compile.runCount + 1
    };
    this.lastLog = '';
    this.emitState();

    const promise = (async () => {
      let result: Awaited<ReturnType<typeof runLatexmkCompile>> | null = null;
      let failure: string | null = null;
      try {
        const rootFailure = await checkRootIdentity(this.rootReal, this.workspaceAnchor);
        if (rootFailure) throw new ProjectError(rootFailure.code, rootFailure.message);
        const latexmkPath = await findExecutable('latexmk');
        if (!latexmkPath) {
          throw new Error('latexmk was not found; check the TeX Live installation and PATH.');
        }
        const rootFailureAfter = await checkRootIdentity(this.rootReal, this.workspaceAnchor);
        if (rootFailureAfter) throw new ProjectError(rootFailureAfter.code, rootFailureAfter.message);
        result = await runLatexmkCompile({
          projectRoot: this.rootReal,
          mainFileAbs,
          engine,
          buildDir,
          latexmkPath,
          signal: abort.signal,
          beforeSpawn: async () => {
            const stored = await this.configStore.load(this.rootReal);
            if (!this.config.trusted || !stored?.trusted) {
              this.config = { ...this.config, trusted: false };
              this.clearExternalCompileTimer();
              throw new ProjectError('untrusted', 'Compilation is disabled for this project.');
            }
            if (this.isInNestedProject(mainFile))
              throw new ProjectError('not_allowed', 'Main file belongs to another project.');
            this.verifyRootIdentitySync();
          },
          onOutput: chunk => {
            if (this.closed) return;
            this.lastLog = (this.lastLog + chunk).slice(-180_000);
            this.emitter.emit('compile-log', chunk);
          }
        });
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
      await this.finishCompile({
        mainFile,
        engine,
        result,
        failure
      });
    })();

    this.currentRun = { abort, promise, mainFile, mainFileAbs, engine, buildDir };
  }

  private async finishCompile(args: {
    mainFile: string;
    engine: Engine;
    result: Awaited<ReturnType<typeof runLatexmkCompile>> | null;
    failure: string | null;
  }): Promise<void> {
    const { result, failure, mainFile, engine } = args;
    const finishedAt = Date.now();
    try {
      if (failure || !result) {
        this.compile.status = 'error';
        this.compile.exitCode = null;
        this.setErrorDiagnostic(failure ?? 'Compilation failed.');
        this.compile.logTail = this.lastLog.slice(-8000);
        this.compile.pdfStale = this.lastSuccess ? true : false;
      } else if (result.stopped) {
        this.compile.status = 'stopped';
        this.compile.exitCode = result.exitCode;
        this.compile.diagnostics = result.diagnostics.filter(d => d.severity === 'warning').slice(0, 50);
        this.compile.errorSummary = 'Compilation stopped.';
        this.compile.logTail = result.logText.slice(-8000);
        this.compile.pdfStale = this.lastSuccess ? true : false;
      } else if (result.ok) {
        const stored = await this.revisions.storeRevision(result.pdfPath, result.synctexPath, mainFile, engine);
        const meta: RevisionMeta = { ...stored, builtAt: finishedAt };
        this.lastSuccess = meta;
        this.compile.pdfRev = meta.rev;
        this.compile.lastSuccess = { rev: meta.rev, mainFile, engine, at: finishedAt };
        this.compile.status = 'success';
        this.compile.exitCode = result.exitCode;
        this.compile.diagnostics = result.diagnostics;
        this.compile.errorSummary = null;
        this.compile.logTail = result.logText.slice(-8000);
        await this.revisions.persistLastSuccess(meta);
        await this.revisions.pruneRevisions(this.lastSuccess?.rev ?? null);
        this.compile.pdfStale = this.mainFile !== mainFile || this.config.engine !== engine;
      } else {
        this.compile.status = 'error';
        this.compile.exitCode = result.exitCode;
        this.compile.diagnostics = result.diagnostics;
        this.compile.errorSummary = result.errorSummary ?? 'Compilation failed.';
        this.compile.logTail = result.logText.slice(-8000);
        // Keep the last successful PDF + SyncTeX pair untouched.
        this.compile.pdfStale = this.lastSuccess ? true : false;
      }
      this.compile.finishedAt = finishedAt;
      this.compile.mainFile = this.mainFile;
      this.compile.engine = this.config.engine;
    } catch (err) {
      this.compile.status = 'error';
      this.setErrorDiagnostic(
        `Failed to save compilation results: ${err instanceof Error ? err.message : String(err)}`
      );
      this.compile.finishedAt = finishedAt;
    } finally {
      this.currentRun = null;
      this.compile.running = false;
      const shouldQueue = this.queued && !this.closed && this.config.trusted && this.mainFile !== null;
      this.queued = false;
      this.queuedReason = null;
      this.compile.queued = false;
      this.emitState();
      if (shouldQueue) {
        try {
          this.enqueueCompile('queued');
        } catch {
          this.notifyIdle();
        }
      } else {
        this.notifyIdle();
      }
    }
  }

  stopCompile(): void {
    this.clearExternalCompileTimer();
    this.queued = false;
    this.queuedReason = null;
    this.compile.queued = false;
    if (this.currentRun) {
      this.currentRun.abort.abort();
      this.emitState();
    } else {
      this.notifyIdle();
    }
  }

  isIdle(): boolean {
    return this.currentRun === null && !this.queued;
  }

  whenIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise(resolve => {
      this.idleWaiters.push(resolve);
    });
  }

  private notifyIdle(): void {
    if (!this.isIdle()) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  // --------------------------------------------------------------- synctex

  private async requirePdfForSync(): Promise<{ pdfPath: string; synctexPath: string; meta: RevisionMeta }> {
    const success = this.lastSuccess;
    if (!success || this.isInNestedProject(success.mainFile))
      throw new ProjectError('sync_unavailable', 'No successfully compiled PDF is available for navigation.');
    const { pdfPath, synctexPath } = await this.revisions.requireSyncFiles(success.rev);
    return { pdfPath, synctexPath, meta: success };
  }

  async forwardSync(relInput: string, line: number, column = 0): Promise<SyncForwardResult | null> {
    if (!Number.isInteger(line) || line < 1 || line > 1_000_000) {
      throw new ProjectError('bad_request', 'Invalid line number');
    }
    const col = Number.isFinite(column) ? Math.max(0, Math.min(100000, Math.trunc(column))) : 0;
    const resolved = await this.resolveProjectPath(relInput, {
      mustExist: true,
      extensions: ['.tex']
    });
    const { pdfPath } = await this.requirePdfForSync();
    const synctexBin = await findExecutable('synctex');
    if (!synctexBin) throw new ProjectError('tool_missing', 'synctex command not found.');
    const hit = await synctexForward(synctexBin, pdfPath, resolved.abs, line, col, { cwd: this.rootReal });
    if (!hit) return null;
    return {
      page: hit.page,
      x: hit.x,
      y: hit.y,
      width: hit.width,
      height: hit.height,
      file: resolved.rel,
      line
    };
  }

  async reverseSync(page: number, x: number, y: number): Promise<SyncReverseResult | null> {
    if (!Number.isInteger(page) || page < 1 || page > 10000) {
      throw new ProjectError('bad_request', 'Invalid page number');
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 20000 || y > 20000) {
      throw new ProjectError('bad_request', 'Invalid PDF coordinates');
    }
    const { pdfPath } = await this.requirePdfForSync();
    const synctexBin = await findExecutable('synctex');
    if (!synctexBin) throw new ProjectError('tool_missing', 'synctex command not found.');
    const hits = await synctexReverse(synctexBin, pdfPath, Math.trunc(page), x, y, { cwd: this.rootReal });
    for (const hit of hits) {
      const resolved = await resolveToolReportedPath(this.rootReal, hit.input, {
        extensions: ['.tex'],
        pinRoot: true
      });
      if (!resolved) continue;
      if (!hasAllowedExtension(resolved.rel)) continue;
      return { file: resolved.rel, line: hit.line, column: hit.column };
    }
    return null;
  }

  // ---------------------------------------------------------------- state

  async getEffectiveConfig(): Promise<EffectiveConfig> {
    const [latexmkPath, engineBinary, synctexPath] = await Promise.all([
      findExecutable('latexmk'),
      findExecutable(this.config.engine),
      findExecutable('synctex')
    ]);
    const buildDir = this.mainFile
      ? this.buildDirFor(this.mainFile, this.config.engine)
      : path.join(this.projectBuildRoot, 'unresolved');
    let command: string[];
    if (this.mainFile) {
      const mainAbs = path.join(this.rootReal, ...this.mainFile.split('/'));
      try {
        command = [
          latexmkPath ?? 'latexmk',
          ...buildLatexmkArgs({ engine: this.config.engine, mainFile: mainAbs, buildDir })
        ];
      } catch {
        command = [latexmkPath ?? 'latexmk'];
      }
    } else {
      command = [latexmkPath ?? 'latexmk'];
    }
    const buildDirOutsideProject = !isInsideRoot(this.rootReal, buildDir) && buildDir !== this.rootReal;
    return {
      projectRoot: this.rootReal,
      trusted: this.config.trusted,
      mainFile: this.mainFile,
      mainSource: this.mainSource,
      engine: this.config.engine,
      compileMode: this.config.compileMode,
      latexmkPath,
      engineBinary,
      synctexPath,
      command,
      buildDir,
      stateDir: this.stateDir,
      shellEscape: false,
      latexmkrc: false,
      synctex: true,
      buildDirOutsideProject,
      watched: this.watcher !== null
    };
  }

  getPdfInfo(): PdfInfo | null {
    const success = this.lastSuccess;
    if (!success || this.isInNestedProject(success.mainFile)) return null;
    return {
      rev: success.rev,
      mainFile: success.mainFile,
      engine: success.engine,
      builtAt: success.builtAt,
      hasSynctex: success.hasSynctex,
      stale: this.compile.pdfStale || success.mainFile !== this.mainFile || success.engine !== this.config.engine,
      url: `/api/pdf/${encodeURIComponent(success.rev)}`
    };
  }

  getState(): ProjectState {
    return {
      projectRoot: this.rootReal,
      projectName: this.projectName,
      trusted: this.config.trusted,
      config: { ...this.config },
      mainFiles: this.mainCandidates.map(c => ({ ...c })),
      mainFile: this.mainFile,
      mainSource: this.mainSource,
      files: cloneFileNodes(this.files),
      sourceFiles: [...this.sourceFiles],
      wordSourceRevision: this.index.texRevision,
      outline: this.outline.map(o => ({ ...o })),
      compile: {
        ...this.compile,
        diagnostics: this.compile.diagnostics.map(d => ({ ...d })),
        lastSuccess: this.compile.lastSuccess ? { ...this.compile.lastSuccess } : null
      },
      pdf: this.getPdfInfo(),
      updatedAt: Date.now(),
      watchEnabled: this.watcher !== null,
      serverVersion: this.serverVersion
    };
  }

  getFullLog(): string {
    return this.lastLog;
  }

  getLogTail(): string {
    return this.compile.logTail;
  }

  /** See {@link RevisionStore.readRevisionRange}. */
  readRevisionRange(
    rev: string,
    offset: number,
    length: number
  ): Promise<{ bytes: Buffer; size: number; offset: number } | null> {
    return this.revisions.readRevisionRange(rev, offset, length);
  }

  /** See {@link RevisionStore.getRevisionFile}. */
  getRevisionFile(rev: string, kind: 'pdf' | 'synctex' | 'meta'): Promise<string | null> {
    return this.revisions.getRevisionFile(rev, kind);
  }

  /** See {@link RevisionStore.getRevisionMeta}. */
  getRevisionMeta(rev: string): Promise<RevisionMeta | null> {
    return this.revisions.getRevisionMeta(rev);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearExternalCompileTimer();
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    if (this.watcher) {
      const watcher = this.watcher;
      this.watcher = null;
      try {
        await watcher.close();
      } catch {
        /* ignore */
      }
    }
    const run = this.currentRun;
    this.queued = false;
    if (run) {
      run.abort.abort();
      try {
        await run.promise;
      } catch {
        /* ignore */
      }
    }
    await Promise.all([this.saveChain, this.configChain, this.refreshChain]);
    this.notifyIdle();
    this.emitter.removeAllListeners();
  }
}

/** Derives the directory list exposed in the file tree from the indexed file paths. */
function collectUsefulDirs(files: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const rel of files) {
    let idx = rel.indexOf('/');
    while (idx !== -1) {
      dirs.add(rel.slice(0, idx));
      idx = rel.indexOf('/', idx + 1);
    }
  }
  return [...dirs].sort((a, b) => a.localeCompare(b));
}

function cloneFileNodes(nodes: readonly FileNode[]): FileNode[] {
  return nodes.map(node =>
    node.type === 'dir' ? { ...node, children: cloneFileNodes(node.children ?? []) } : { ...node }
  );
}

function normalizeNestedProjects(projects: readonly string[] | undefined): string[] {
  if (!projects) return [];
  const out = new Set<string>();
  for (const raw of projects) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RELATIVE_PATH_LENGTH) continue;
    let rel: string;
    try {
      rel = normalizeRelativePath(raw);
    } catch {
      continue;
    }
    if (rel === '.' || rel !== raw) continue;
    if (!isSafeRelativePath(rel) || isForbiddenRelativePath(rel)) continue;
    out.add(rel);
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

function sameProjects(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

async function resolveStateDir(stateDirInput: string, root: string): Promise<string> {
  const stateDir = await canonicalizePath(stateDirInput);
  for (const candidate of [stateDir, path.resolve(stateDirInput)]) {
    if (candidate === root || isInsideRoot(root, candidate)) {
      throw new ProjectError(
        'not_allowed',
        'The state directory must not be inside the project source directory.'
      );
    }
  }
  return stateDir;
}
