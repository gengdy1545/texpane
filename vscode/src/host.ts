import path from 'node:path';
import * as vscode from 'vscode';
import {
  COMPILE_MODES,
  ENGINES,
  ProjectSession,
  type CompileMode,
  type Engine,
  type ProjectSessionOptions,
  type ProjectState
} from '@texpane/core';
import { HostProjectConfigStore, type ConfigMemento } from './config-store.js';
import { ProjectDiagnostics } from './diagnostics.js';
import { hostMessages, type HostMessages } from './localization.js';
import { editorSyncPosition } from './navigation.js';
import { OUTLINE_OPEN_COMMAND, OutlineTreeProvider } from './outline.js';
import { ProjectEntry } from './project.js';
import type { PreviewFactory } from './types.js';
import {
  canonicalRootForFolder,
  folderUriKey,
  hostStateDir,
  isSupportedWorkspaceUri,
  projectKeyFor,
  projectRelativePathForDocument,
  workspaceHostKey
} from './workspace.js';
import { formatWordCountDetails, tallyStats } from './wordcount.js';

export const HOST_COMMAND_IDS = [
  'texpane.openPreview',
  'texpane.compile',
  'texpane.stop',
  'texpane.selectMain',
  'texpane.selectEngine',
  'texpane.selectCompileMode',
  'texpane.toggleCompilation',
  'texpane.forwardSync',
  'texpane.wordCount'
] as const;

export const OUTLINE_VIEW_ID = 'texpane.outline';
export const DIAGNOSTIC_COLLECTION_NAME = 'texpane';

/** Minimal subset of vscode.ExtensionContext used by the host controller. */
export interface HostControllerContext {
  extensionUri: vscode.Uri;
  globalStorageUri: vscode.Uri;
  globalState: ConfigMemento;
}

export interface HostControllerOptions {
  createPreview: PreviewFactory;
  /** Test hook; defaults to ProjectSession.open. */
  openSession?: (options: ProjectSessionOptions) => Promise<ProjectSession>;
}

interface DesiredProject {
  key: string;
  hostKey: string;
  rootReal: string;
  folders: vscode.Uri[];
  nestedProjects: string[];
  name: string;
}

interface QuickPickValue<T> extends vscode.QuickPickItem {
  value: T;
}

export class HostController implements vscode.Disposable {
  private readonly messages: HostMessages;
  private readonly output: vscode.OutputChannel;
  private readonly projectDiagnostics: ProjectDiagnostics;
  private readonly outlineProvider: OutlineTreeProvider;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly entries = new Map<string, ProjectEntry>();
  private readonly openSession: (options: ProjectSessionOptions) => Promise<ProjectSession>;

  private desiredKeys = new Set<string>();
  private startedTrusted = false;
  private disposed = false;
  private reconcileChain: Promise<void> = Promise.resolve();
  private disposePromise: Promise<void> | undefined;

  constructor(
    private readonly context: HostControllerContext,
    private readonly options: HostControllerOptions
  ) {
    this.messages = hostMessages(vscode.env.language);
    this.openSession = options.openSession ?? (sessionOptions => ProjectSession.open(sessionOptions));
    this.output = vscode.window.createOutputChannel(this.messages.outputChannelName);
    this.projectDiagnostics = new ProjectDiagnostics(
      vscode.languages.createDiagnosticCollection(DIAGNOSTIC_COLLECTION_NAME)
    );
    this.outlineProvider = new OutlineTreeProvider();
    this.disposables.push(vscode.window.registerTreeDataProvider(OUTLINE_VIEW_ID, this.outlineProvider));

    this.registerCommands();
    this.registerWorkspaceListeners();
  }

  // ----------------------------------------------------------- lifecycle

  async start(): Promise<void> {
    if (this.disposed) return;
    if (vscode.workspace.isTrusted !== true) return;
    await this.ensureStarted();
  }

  /** Serializes workspace reconciliation so folder changes cannot interleave session opens. */
  private scheduleReconcile(): Promise<void> {
    const next = this.reconcileChain.then(() => this.reconcileNow()).catch(() => undefined);
    this.reconcileChain = next;
    return next;
  }

  private ensureStarted(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (vscode.workspace.isTrusted !== true) return Promise.resolve();
    if (!this.startedTrusted) {
      this.startedTrusted = true;
      void this.scheduleReconcile();
    }
    return this.reconcileChain;
  }

  private registerWorkspaceListeners(): void {
    const trustListener = vscode.workspace.onDidGrantWorkspaceTrust(() => {
      if (this.disposed) return;
      if (vscode.workspace.isTrusted !== true) return;
      if (!this.startedTrusted) {
        this.startedTrusted = true;
      }
      void this.scheduleReconcile();
    });
    this.disposables.push(trustListener);

    const folderListener = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (this.disposed) return;
      if (vscode.workspace.isTrusted !== true) return;
      if (!this.startedTrusted) return;
      void this.scheduleReconcile();
    });
    this.disposables.push(folderListener);

    // Track each project's visible source editor column so source navigation never opens
    // inside the focused PDF preview group.
    const activeEditorListener = vscode.window.onDidChangeActiveTextEditor(editor => {
      this.noteVisibleEditors(vscode.window.visibleTextEditors, editor);
    });
    this.disposables.push(activeEditorListener);
    const visibleEditorsListener = vscode.window.onDidChangeVisibleTextEditors(editors => {
      this.noteVisibleEditors(editors, vscode.window.activeTextEditor);
    });
    this.disposables.push(visibleEditorsListener);
  }

  private noteVisibleEditors(editors: readonly vscode.TextEditor[] | undefined, active?: vscode.TextEditor): void {
    if (this.disposed) return;
    for (const entry of this.entries.values()) {
      if (!entry.isDisposed) entry.noteVisibleEditors(editors, active);
    }
  }

  private async reconcileNow(): Promise<void> {
    if (this.disposed || vscode.workspace.isTrusted !== true) return;
    const folders = vscode.workspace.workspaceFolders ?? [];
    const desired = new Map<string, DesiredProject>();

    for (const folder of folders) {
      if (!folder || !folder.uri) continue;
      const uri = folder.uri;
      if (!isSupportedWorkspaceUri(uri)) continue;
      let hostKey: string;
      let rootReal: string;
      try {
        hostKey = workspaceHostKey(uri);
        rootReal = await canonicalRootForFolder(uri);
      } catch {
        continue;
      }
      if (this.disposed) return;
      if (!this.isFolderPresent(uri)) continue;
      const key = projectKeyFor(hostKey, rootReal);
      const existing = desired.get(key);
      if (existing) {
        existing.folders.push(uri);
      } else {
        desired.set(key, {
          key,
          hostKey,
          rootReal,
          folders: [uri],
          nestedProjects: [],
          name: folder.name || path.basename(rootReal)
        });
      }
    }
    if (this.disposed) return;
    this.desiredKeys = new Set(desired.keys());
    for (const parent of desired.values()) {
      for (const child of desired.values()) {
        if (parent.hostKey !== child.hostKey || parent === child) continue;
        const rel = path.relative(parent.rootReal, child.rootReal);
        if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
        parent.nestedProjects.push(rel.split(path.sep).join('/'));
      }
    }

    const pending: Promise<unknown>[] = [];
    for (const [key, entry] of [...this.entries]) {
      const want = desired.get(key);
      if (!want) {
        this.entries.delete(key);
        this.outlineProvider.removeProject(key);
        pending.push(entry.dispose());
        continue;
      }
      pending.push(entry.session.setNestedProjects(want.nestedProjects));
      const folderChanged =
        want.folders.length !== entry.folders.length ||
        want.folders.some((uri, index) => folderUriKey(uri) !== folderUriKey(entry.folders[index]!));
      if (folderChanged) {
        entry.setFolders(want.folders);
        this.publishState(entry, entry.getState());
      }
    }
    for (const want of desired.values()) {
      if (this.entries.has(want.key)) continue;
      pending.push(this.openProject(want));
    }
    await Promise.allSettled(pending);
  }

  private isFolderPresent(uri: vscode.Uri): boolean {
    const key = folderUriKey(uri);
    const folders = vscode.workspace.workspaceFolders ?? [];
    return folders.some(folder => folder && folder.uri && folderUriKey(folder.uri) === key);
  }

  private isProjectStillDesired(key: string): boolean {
    return !this.disposed && this.desiredKeys.has(key);
  }

  private async openProject(want: DesiredProject): Promise<void> {
    const m = this.messages;
    let stateDir: string;
    let configStore: HostProjectConfigStore;
    try {
      stateDir = hostStateDir(this.context.globalStorageUri.fsPath, want.hostKey);
      configStore = new HostProjectConfigStore(this.context.globalState, want.hostKey);
    } catch {
      if (!this.disposed && this.isProjectStillDesired(want.key)) {
        void vscode.window.showWarningMessage(m.projectOpenFailed(want.name));
      }
      return;
    }
    let session: ProjectSession;
    try {
      session = await this.openSession({
        root: want.rootReal,
        nestedProjects: want.nestedProjects,
        stateDir,
        configStore
      });
    } catch {
      if (!this.disposed && this.isProjectStillDesired(want.key)) {
        void vscode.window.showWarningMessage(m.projectOpenFailed(want.name));
      }
      return;
    }
    if (!this.isProjectStillDesired(want.key) || this.entries.has(want.key)) {
      try {
        await session.close();
      } catch {
        /* ignore */
      }
      return;
    }
    const entry = new ProjectEntry({
      key: want.key,
      hostKey: want.hostKey,
      rootReal: want.rootReal,
      folders: want.folders,
      name: want.name,
      session,
      extensionUri: this.context.extensionUri,
      output: this.output,
      diagnostics: this.projectDiagnostics,
      createPreview: this.options.createPreview,
      messages: () => this.messages,
      onState: (updated, state) => this.publishState(updated, state)
    });
    this.entries.set(want.key, entry);
    entry.noteVisibleEditors(vscode.window.visibleTextEditors, vscode.window.activeTextEditor);
  }

  private publishState(entry: ProjectEntry, state: ProjectState): void {
    if (this.disposed || entry.isDisposed) return;
    this.outlineProvider.setProject(
      entry.key,
      state.projectName || entry.displayName,
      entry.primaryFolder,
      state.outline
    );
    if (!state.trusted) {
      this.projectDiagnostics.clear(entry.key);
      return;
    }
    void this.projectDiagnostics
      .update(entry.key, entry.rootReal, entry.primaryFolder, state.compile.diagnostics, state.mainFile)
      .catch(() => undefined);
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposePromise = this.disposeNow();
    return this.disposePromise;
  }

  private async disposeNow(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const disposable of this.disposables.splice(0)) {
      try {
        disposable.dispose();
      } catch {
        /* ignore */
      }
    }
    try {
      this.outlineProvider.dispose();
    } catch {
      /* ignore */
    }
    // Let any in-flight folder reconciliation observe disposal and close its sessions.
    try {
      await this.reconcileChain;
    } catch {
      /* ignore */
    }
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.allSettled(entries.map(entry => entry.dispose()));
    try {
      this.projectDiagnostics.dispose();
    } catch {
      /* ignore */
    }
    try {
      this.output.dispose();
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------ commands

  private registerCommands(): void {
    const register = (id: string, handler: (...args: unknown[]) => Promise<void> | void): void => {
      const disposable = vscode.commands.registerCommand(id, async (...args: unknown[]) => {
        if (this.disposed) return;
        try {
          await handler(...args);
        } catch (error) {
          this.showError(this.errorMessage(error));
        }
      });
      this.disposables.push(disposable);
    };
    register('texpane.openPreview', () => this.commandOpenPreview());
    register('texpane.compile', () => this.commandCompile());
    register('texpane.stop', () => this.commandStop());
    register('texpane.selectMain', () => this.commandSelectMain());
    register('texpane.selectEngine', () => this.commandSelectEngine());
    register('texpane.selectCompileMode', () => this.commandSelectCompileMode());
    register('texpane.toggleCompilation', () => this.commandToggleCompilation());
    register('texpane.forwardSync', () => this.commandForwardSync());
    register('texpane.wordCount', () => this.commandWordCount());
    register(OUTLINE_OPEN_COMMAND, target => this.commandOpenOutlineTarget(target));
  }

  private async commandOpenOutlineTarget(target: unknown): Promise<void> {
    if (!(await this.ensureReady())) return;
    if (!target || typeof target !== 'object') return;
    const candidate = target as { projectKey?: unknown; file?: unknown; line?: unknown };
    if (typeof candidate.projectKey !== 'string' || typeof candidate.file !== 'string') return;
    const entry = this.entries.get(candidate.projectKey);
    if (!entry || entry.isDisposed) return;
    const line =
      typeof candidate.line === 'number' && Number.isFinite(candidate.line)
        ? Math.max(1, Math.trunc(candidate.line))
        : 1;
    await entry.revealSource(candidate.file, line, 0);
  }

  private async ensureReady(): Promise<boolean> {
    if (vscode.workspace.isTrusted !== true) {
      void vscode.window.showWarningMessage(this.messages.trustRequired);
      return false;
    }
    await this.ensureStarted();
    return !this.disposed;
  }

  private findEntryForDocument(uri: vscode.Uri | undefined): ProjectEntry | undefined {
    if (!uri) return undefined;
    let match: ProjectEntry | undefined;
    for (const entry of this.entries.values()) {
      if (!entry.containsUri(uri)) continue;
      if (!match || entry.rootReal.length > match.rootReal.length) match = entry;
    }
    return match;
  }

  private async pickEntry(): Promise<ProjectEntry | undefined> {
    const active = vscode.window.activeTextEditor;
    const activeEntry = this.findEntryForDocument(active?.document?.uri);
    if (activeEntry && !activeEntry.isDisposed) return activeEntry;
    const list = [...this.entries.values()]
      .filter(entry => !entry.isDisposed)
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.rootReal.localeCompare(b.rootReal));
    if (list.length === 0) {
      void vscode.window.showWarningMessage(this.messages.noProject);
      return undefined;
    }
    if (list.length === 1) return list[0];
    const picked = await vscode.window.showQuickPick(
      list.map(entry => ({
        label: entry.displayName,
        description: entry.rootReal,
        value: entry
      })),
      { placeHolder: this.messages.selectProjectPlaceholder }
    );
    if (this.disposed) return undefined;
    return picked?.value;
  }

  private async activeRelativeTex(entry: ProjectEntry): Promise<string | null> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !entry.containsUri(editor.document.uri)) return null;
    try {
      const resolved = await projectRelativePathForDocument(
        entry.rootReal,
        entry.primaryFolder,
        editor.document.uri,
        ['.tex']
      );
      return resolved?.rel ?? null;
    } catch {
      return null;
    }
  }

  private async commandOpenPreview(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = await this.pickEntry();
    if (!entry || this.disposed) return;
    try {
      await entry.showPreview();
    } catch (error) {
      this.showError(this.errorMessage(error));
    }
  }

  private async commandCompile(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = await this.pickEntry();
    if (!entry || this.disposed) return;
    const m = this.messages;
    if (!entry.getState().trusted) {
      void vscode.window.showWarningMessage(m.compilationDisabled);
      return;
    }
    try {
      entry.session.enqueueCompile('manual');
    } catch (error) {
      this.showError(this.errorMessage(error));
    }
  }

  private async commandStop(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = await this.pickEntry();
    if (!entry || this.disposed) return;
    entry.session.stopCompile();
  }

  private async commandSelectMain(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = await this.pickEntry();
    if (!entry || this.disposed) return;
    const m = this.messages;
    const state = entry.getState();
    const items: QuickPickValue<string | null>[] = [
      {
        label: m.autoDetectMain,
        description: state.mainSource === 'auto' && state.mainFile ? state.mainFile : undefined,
        value: null,
        picked: state.config.main === null
      }
    ];
    const seen = new Set<string>();
    for (const candidate of state.mainFiles) {
      if (seen.has(candidate.file)) continue;
      seen.add(candidate.file);
      items.push({
        label: candidate.file,
        description: candidate.title ?? undefined,
        value: candidate.file,
        picked: state.config.main === candidate.file
      });
    }
    const activeRel = await this.activeRelativeTex(entry);
    if (this.disposed || entry.isDisposed) return;
    if (activeRel && !seen.has(activeRel)) {
      seen.add(activeRel);
      items.push({
        label: activeRel,
        description: m.currentFileDescription,
        value: activeRel,
        picked: state.config.main === activeRel
      });
    }
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: m.selectMainPlaceholder
    });
    if (this.disposed || entry.isDisposed || !picked) return;
    try {
      await entry.updateConfig({ main: picked.value });
    } catch (error) {
      this.showError(this.errorMessage(error));
    }
  }

  private async commandSelectEngine(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = await this.pickEntry();
    if (!entry || this.disposed) return;
    const m = this.messages;
    const state = entry.getState();
    const items: QuickPickValue<Engine>[] = ENGINES.map(engine => ({
      label: engine,
      value: engine,
      picked: state.config.engine === engine
    }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: m.selectEnginePlaceholder
    });
    if (this.disposed || entry.isDisposed || !picked) return;
    try {
      await entry.updateConfig({ engine: picked.value });
    } catch (error) {
      this.showError(this.errorMessage(error));
    }
  }

  private compileModeLabel(mode: CompileMode): string {
    switch (mode) {
      case 'on-save':
        return this.messages.compileModeOnSave;
      case 'auto':
        return this.messages.compileModeAuto;
      case 'manual':
        return this.messages.compileModeManual;
    }
  }

  private async commandSelectCompileMode(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = await this.pickEntry();
    if (!entry || this.disposed) return;
    const m = this.messages;
    const state = entry.getState();
    const items: QuickPickValue<CompileMode>[] = COMPILE_MODES.map(mode => ({
      label: this.compileModeLabel(mode),
      value: mode,
      picked: state.config.compileMode === mode
    }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: m.selectCompileModePlaceholder
    });
    if (this.disposed || entry.isDisposed || !picked) return;
    try {
      await entry.updateConfig({ compileMode: picked.value });
    } catch (error) {
      this.showError(this.errorMessage(error));
    }
  }

  private async commandToggleCompilation(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = await this.pickEntry();
    if (!entry || this.disposed) return;
    const m = this.messages;
    const state = entry.getState();

    if (state.trusted) {
      try {
        await entry.updateConfig({ trusted: false });
      } catch (error) {
        this.showError(this.errorMessage(error));
        return;
      }
      if (this.disposed) return;
      // Revoking consent must stop any in-flight TeX tooling, not only queued builds.
      entry.session.stopCompile();
      this.projectDiagnostics.clear(entry.key);
      void vscode.window.showInformationMessage(m.compilationDisabledNotice(entry.displayName));
      return;
    }

    const answer = await vscode.window.showWarningMessage(
      m.enableCompilationConfirm(entry.rootReal),
      { modal: true },
      m.enableCompilationButton
    );
    if (this.disposed || !this.entries.has(entry.key) || entry.isDisposed) return;
    if (answer !== m.enableCompilationButton) return;
    try {
      await entry.updateConfig({ trusted: true });
    } catch (error) {
      this.showError(this.errorMessage(error));
      return;
    }
    if (this.disposed || !this.entries.has(entry.key)) return;
    void vscode.window.showInformationMessage(m.compilationEnabled(entry.displayName));
  }

  private async commandForwardSync(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const m = this.messages;
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      void vscode.window.showWarningMessage(m.openTexFileFirst);
      return;
    }
    const document = editor.document;
    const entry = this.findEntryForDocument(document.uri);
    if (!entry || entry.isDisposed) {
      void vscode.window.showWarningMessage(m.fileNotInProject);
      return;
    }
    const resolved = await projectRelativePathForDocument(entry.rootReal, entry.primaryFolder, document.uri, [
      '.tex'
    ]);
    if (this.disposed || entry.isDisposed) return;
    if (!resolved) {
      void vscode.window.showWarningMessage(m.fileNotInProject);
      return;
    }
    if (document.isDirty === true) {
      void vscode.window.showWarningMessage(m.saveBeforeForward);
      return;
    }
    const active = editor.selection?.active ?? { line: 0, character: 0 };
    // VS Code positions are zero-based; TeXPane forward SyncTeX expects one-based lines
    // and zero-based columns. The offset is applied once, here.
    const position = editorSyncPosition({ line: active.line, character: active.character });
    try {
      await entry.forward(resolved.rel, position.line, position.column);
    } catch (error) {
      this.showError(this.errorMessage(error));
    }
  }

  private async commandWordCount(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = await this.pickEntry();
    if (!entry || this.disposed) return;
    const m = this.messages;

    const activeRel = await this.activeRelativeTex(entry);
    if (this.disposed || entry.isDisposed) return;

    let file: string | undefined;
    if (activeRel) {
      const picked = await vscode.window.showQuickPick<QuickPickValue<'project' | 'file'>>(
        [
          { label: m.scopeProject, value: 'project' },
          { label: m.scopeFile, description: activeRel, value: 'file' }
        ],
        { placeHolder: m.wordCountScopePlaceholder }
      );
      if (this.disposed || entry.isDisposed || !picked) return;
      if (picked.value === 'file') file = activeRel;
    }

    if (!file && !entry.getState().mainFile) {
      void vscode.window.showWarningMessage(m.noMain);
      return;
    }

    let report;
    try {
      report = await entry.counter.count(file, false);
    } catch {
      if (this.disposed || entry.isDisposed) return;
      this.showError(this.errorMessage(undefined));
      return;
    }
    if (this.disposed || entry.isDisposed) return;

    const tally = tallyStats(report.stats, m);
    const summary = m.wordCountSummary(tally.en, tally.zh);
    const scopeLabel = file ? `${m.scopeFile}: ${file}` : m.scopeProject;
    const details = formatWordCountDetails(entry.displayName, scopeLabel, report, m);
    this.output.appendLine(details);
    try {
      const choice = await vscode.window.showInformationMessage(m.wordCountSummaryInfo(summary), m.showDetails);
      if (choice === m.showDetails && !this.disposed && !entry.isDisposed) {
        this.output.show(true);
      }
    } catch {
      /* notification failure must not fail the command */
    }
  }

  // ------------------------------------------------------------- helpers

  private errorMessage(error: unknown): string {
    const m = this.messages;
    const code =
      error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
    switch (code) {
      case 'untrusted':
        return m.untrusted;
      case 'no_main':
        return m.noMain;
      case 'not_found':
        return m.notFound;
      case 'forbidden_path':
        return m.forbiddenPath;
      case 'not_allowed':
        return m.notAllowed;
      case 'outside_project':
        return m.outsideProject;
      case 'invalid_path':
        return m.invalidPath;
      case 'symlink':
        return m.symlink;
      case 'too_large':
        return m.tooLarge;
      case 'bad_request':
        return m.badRequest;
      case 'sync_unavailable':
        return m.syncUnavailable;
      case 'tool_missing':
        return m.toolMissing;
      case 'compile_failed':
        return m.compileFailed;
      default:
        return m.actionFailed;
    }
  }

  private showError(message: string): void {
    if (this.disposed) return;
    void vscode.window.showErrorMessage(message);
  }
}
