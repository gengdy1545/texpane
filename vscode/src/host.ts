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
import { ProjectCatalog, type DesiredProject } from './project-catalog.js';
import {
  ENGINE_LABELS,
  SidebarTree,
  projectRows,
  diagnosticRows,
  SIDEBAR_ACTION,
  modeLabel,
  row
} from './sidebar-tree.js';
import { WordView } from './word-view.js';
import { ProjectEntry } from './project.js';
import type { PreviewFactory } from './types.js';
import {
  canonicalRootForFolder,
  folderUriKey,
  hostStateDir,
  isSupportedWorkspaceUri,
  projectKeyFor,
  projectRelativePathForDocument,
  relativeFromBase,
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
  'texpane.wordCount',
  'texpane.selectProject',
  'texpane.refreshProjects',
  'texpane.selectWordScope',
  'texpane.selectWordCategories',
  'texpane.refreshWordCount',
  'texpane.showLog'
] as const;

export const OUTLINE_VIEW_ID = 'texpane.outline';
const DIAGNOSTIC_COLLECTION_NAME = 'texpane';

/** Minimal subset of vscode.ExtensionContext used by the host controller. */
export interface HostControllerContext {
  extensionUri: vscode.Uri;
  globalStorageUri: vscode.Uri;
  globalState: ConfigMemento;
  workspaceState?: ConfigMemento;
}

export interface HostControllerOptions {
  createPreview: PreviewFactory;
  /** Test hook; defaults to ProjectSession.open. */
  openSession?: (options: ProjectSessionOptions) => Promise<ProjectSession>;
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

  private readonly catalog = new ProjectCatalog();
  private readonly syncReady = new WeakSet<ProjectEntry>();
  private syncSources = '';
  private readonly projectView = new SidebarTree('texpane.project');
  private readonly diagnosticView = new SidebarTree('texpane.diagnostics');
  private readonly words: WordView;
  private sidebarKey?: string;
  private sidebarState?: ProjectState;
  private sidebarStamp?: string;
  private diagnosticStamp?: string;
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
    this.words = new WordView(this.messages, context.workspaceState);
    this.disposables.push(
      this.words,
      this.projectView,
      this.diagnosticView,
      this.projectView.view.onDidChangeCheckboxState(({ items }) => {
        const [item, value] = items[0] ?? [];
        if (item?.id !== 'toggle' || item !== this.projectView.getChildren()[0]) return;
        const entry = this.sidebarEntry();
        if (!entry || entry !== this.currentEntry) return;
        void this.changeConsent(entry, value === vscode.TreeItemCheckboxState.Checked).catch(error =>
          this.showError(this.errorMessage(error))
        );
      })
    );
    this.outlineProvider = new OutlineTreeProvider(OUTLINE_VIEW_ID);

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
  private scheduleReconcile(rescan = true): Promise<void> {
    const next = this.reconcileChain.then(() => this.reconcileNow(rescan)).catch(() => undefined);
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
      this.followEditor(editor);
    });
    this.disposables.push(
      activeEditorListener,
      vscode.window.onDidChangeTextEditorSelection(e => {
        if (e.textEditor === vscode.window.activeTextEditor) this.updateCursor(e.textEditor);
      })
    );
    const visibleEditorsListener = vscode.window.onDidChangeVisibleTextEditors(editors => {
      this.noteVisibleEditors(editors, vscode.window.activeTextEditor);
      this.updateSyncSources();
    });
    this.disposables.push(visibleEditorsListener);
  }

  private noteVisibleEditors(editors: readonly vscode.TextEditor[] | undefined, active?: vscode.TextEditor): void {
    if (this.disposed) return;
    for (const entry of this.entries.values()) {
      if (!entry.isDisposed) entry.noteVisibleEditors(editors, active);
    }
  }

  /** Scope the editor action to visible files, including inactive editor groups. */
  private updateSyncSources(): void {
    if (this.disposed) return;
    const paths = vscode.window.visibleTextEditors.flatMap(({ document }) => {
      const uri = document.uri;
      if (!uri.fsPath.toLowerCase().endsWith('.tex')) return [];
      const entry = this.findEntryForDocument(uri);
      return entry && this.syncReady.has(entry) ? [uri.fsPath] : [];
    });
    const stamp = JSON.stringify(paths);
    if (this.syncSources === stamp) return;
    this.syncSources = stamp;
    void vscode.commands.executeCommand('setContext', 'texpane.synctexSources', paths);
  }

  private async reconcileNow(rescan: boolean): Promise<void> {
    if (this.disposed || vscode.workspace.isTrusted !== true) return;
    const folders = vscode.workspace.workspaceFolders ?? [];
    const roots = new Map<string, DesiredProject>();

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
      const existing = roots.get(key);
      if (existing) {
        existing.folders.push(uri);
      } else {
        roots.set(key, {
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
    const multipleBefore = this.catalog.choices.length > 1;
    const desired = await this.catalog.resolve(roots, vscode.window.activeTextEditor?.document.uri, rescan);
    if (this.disposed) return;
    const multiple = this.catalog.choices.length > 1;
    if (multipleBefore !== multiple)
      void vscode.commands.executeCommand('setContext', 'texpane.multipleProjects', multiple);
    this.desiredKeys = new Set(desired.keys());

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
    if (this.disposed) return;
    if (this.sidebarKey && !this.entries.has(this.sidebarKey)) this.sidebarKey = undefined;
    this.followEditor(vscode.window.activeTextEditor, true);
    this.updateSyncSources();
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
        pinRoot: true,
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
    const ready = state.trusted && !!state.pdf?.hasSynctex;
    if (this.syncReady.has(entry) !== ready) {
      if (ready) this.syncReady.add(entry);
      else this.syncReady.delete(entry);
      this.updateSyncSources();
    }
    this.outlineProvider.setProject(
      entry.key,
      state.projectName || entry.displayName,
      entry.primaryFolder,
      state.outline
    );
    if (this.sidebarEntry() === entry) this.updateSidebar(entry, state);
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

  // Native sidebar. Keep focus on the selected project when the PDF takes focus.
  private sidebarEntry(): ProjectEntry | undefined {
    if (this.sidebarKey) return this.entries.get(this.sidebarKey);
    return this.entries.size === 1 ? this.entries.values().next().value : undefined;
  }

  private followEditor(editor: vscode.TextEditor | undefined, initial = false): void {
    if (this.disposed || !this.startedTrusted) return;
    if (editor?.document.uri.fsPath.toLowerCase().endsWith('.tex') && (!initial || !this.sidebarKey)) {
      const choice = this.catalog.forDocument(editor.document.uri);
      if (choice && !this.entries.has(choice.key) && this.sidebarKey !== choice.key && !initial) {
        this.sidebarKey = choice.key;
        this.catalog.select(choice);
        void this.scheduleReconcile(false);
        return;
      }
      if (choice && this.entries.has(choice.key)) this.sidebarKey = choice.key;
    }
    const entry = this.sidebarEntry();
    const state =
      entry &&
      (!initial && this.sidebarState?.projectRoot === entry.rootReal && this.currentEntry === entry
        ? this.sidebarState
        : entry.getState());
    this.updateSidebar(entry, state);
    if (editor) this.updateCursor(editor);
  }

  private updateCursor(editor: vscode.TextEditor): void {
    const entry = this.sidebarEntry();
    if (!entry || !editor.selection || !entry.containsUri(editor.document.uri)) return;
    const file =
      relativeFromBase(entry.primaryFolder.fsPath, editor.document.uri.fsPath) ??
      relativeFromBase(entry.rootReal, editor.document.uri.fsPath);
    if (file) this.outlineProvider.setCursor(entry.key, file, editor.selection.active.line + 1);
  }

  private currentEntry?: ProjectEntry;
  private updateSidebar(entry?: ProjectEntry, state?: ProjectState): void {
    if (this.disposed) return;
    const m = this.messages;
    const t = m.sidebar;
    this.currentEntry = entry;
    this.sidebarState = state;
    this.outlineProvider.setActiveProject(entry?.key);
    this.words.update(entry, state);
    if (!entry || !state) {
      this.projectView.view.description = undefined;
      this.sidebarStamp = this.diagnosticStamp = undefined;
      this.projectView.replace(
        this.entries.size
          ? [row('choose', t.chooseProject, undefined, 'folder-opened', 'texpane.selectProject')]
          : []
      );
      this.projectView.view.message = this.entries.size ? undefined : t.noSource;
      this.diagnosticView.view.badge = undefined;
      this.diagnosticView.view.message = undefined;
      this.diagnosticView.replace([]);
      return;
    }
    const c = state.compile;
    const hasTex = !!state.mainFile || state.sourceFiles.some(file => file.toLowerCase().endsWith('.tex'));
    const stamp = JSON.stringify([
      entry.key,
      entry.displayName,
      state.mainFile,
      state.config.engine,
      state.config.compileMode,
      hasTex,
      state.trusted
    ]);
    if (this.sidebarStamp !== stamp) {
      this.sidebarStamp = stamp;
      this.projectView.view.description = entry.displayName;
      this.projectView.view.message = hasTex ? undefined : t.noSource;
      this.projectView.replace(hasTex ? projectRows(entry, state, m) : []);
    }
    const diagStamp = JSON.stringify([
      entry.key,
      state.trusted,
      state.mainFile,
      c.runCount,
      c.status,
      c.errorSummary,
      c.diagnostics.slice(0, 300)
    ]);
    if (this.diagnosticStamp !== diagStamp) {
      this.diagnosticStamp = diagStamp;
      const issues = diagnosticRows(entry, state, m);
      this.diagnosticView.replace(issues);
      this.diagnosticView.view.message = issues.length ? undefined : t.noProblems;
      this.diagnosticView.view.badge = issues.length
        ? { value: issues.length, tooltip: t.diagnostics }
        : undefined;
    }
  }

  private async selectProject(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const choices = this.catalog.choices;
    const current = this.sidebarEntry();
    const item = await vscode.window.showQuickPick(
      choices.map(value => ({
        label: value.name,
        description: value.rootReal,
        picked: value.key === current?.key,
        value
      })),
      { placeHolder: this.messages.selectProjectPlaceholder }
    );
    if (this.disposed || !item || choices !== this.catalog.choices) return;
    const target = item.value;
    this.sidebarKey = target.key;
    if (!this.entries.has(target.key)) {
      this.catalog.select(target);
      await this.scheduleReconcile(false);
    } else {
      const entry = this.entries.get(target.key)!;
      this.updateSidebar(entry, entry.getState());
    }
  }

  private async refreshProjects(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const before = this.sidebarEntry();
    await this.scheduleReconcile();
    if (!before || before.isDisposed || this.disposed || before !== this.sidebarEntry()) return;
    await before.session.refreshDerived();
    if (!before.isDisposed) this.publishState(before, before.getState());
  }

  private async sidebarAction(key: unknown, action: unknown, index: unknown, run: unknown): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = this.sidebarEntry();
    if (!entry || entry.key !== key || entry.isDisposed) return;
    switch (action) {
      case 'main':
        return this.commandSelectMain(entry);
      case 'engine':
        return this.commandSelectEngine(entry);
      case 'mode':
        return this.commandSelectCompileMode(entry);
      case 'diagnostic': {
        const state = entry.getState();
        if (
          !state.trusted ||
          run !== state.compile.runCount ||
          typeof index !== 'number' ||
          !Number.isSafeInteger(index)
        )
          return;
        const diagnostic = state.compile.diagnostics[index];
        if (!diagnostic) return;
        const file = diagnostic.file || state.compile.mainFile || state.mainFile;
        if (file) await entry.revealDiagnostic(file, diagnostic.line ?? 1, diagnostic.column);
      }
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
    register('texpane.openPreview', resource => this.commandOpenPreview(resource));
    register('texpane.compile', () => this.commandCompile());
    register('texpane.stop', () => this.commandStop());
    // Inline pencil actions receive the actual tree row. The command palette
    // supplies no row and keeps its normal active-editor resolution.
    const setting = (id: string, rowId: string, select: (entry?: ProjectEntry) => Promise<void>) =>
      register(id, item => {
        if (item === undefined) return select();
        const row = this.projectView.getChildren().find(r => r.id === rowId);
        if (row && item === row && this.currentEntry === this.sidebarEntry() && this.currentEntry)
          return select(this.currentEntry);
      });
    setting('texpane.selectMain', 'main', entry => this.commandSelectMain(entry));
    setting('texpane.selectEngine', 'engine', entry => this.commandSelectEngine(entry));
    setting('texpane.selectCompileMode', 'mode', entry => this.commandSelectCompileMode(entry));
    register('texpane.toggleCompilation', () => this.commandToggleCompilation());
    register('texpane.forwardSync', resource => this.commandForwardSync(resource));
    register('texpane.wordCount', () => this.commandWordCount());
    register(OUTLINE_OPEN_COMMAND, target => this.commandOpenOutlineTarget(target));
    register('texpane.selectProject', () => this.selectProject());
    register('texpane.refreshProjects', () => this.refreshProjects());
    register('texpane.showLog', () => this.output.show(true));
    register('texpane.selectWordScope', () => this.words.selectScope());
    register('texpane.selectWordCategories', () => this.words.selectCategories());
    register('texpane.refreshWordCount', () => this.words.load());
    register(SIDEBAR_ACTION, (key, action, index, run) => this.sidebarAction(key, action, index, run));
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
    const choice = this.catalog.forDocument(uri);
    return choice ? this.entries.get(choice.key) : undefined;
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

  // An editor title can belong to a different group from the active editor.
  private async entryForResource(uri: vscode.Uri): Promise<ProjectEntry | undefined> {
    const choice = this.catalog.forDocument(uri);
    if (!choice) return;
    if (!this.entries.has(choice.key)) {
      this.sidebarKey = choice.key;
      this.catalog.select(choice);
      await this.scheduleReconcile(false);
    }
    return this.entries.get(choice.key);
  }

  private async commandOpenPreview(resource?: unknown): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = resource instanceof vscode.Uri ? await this.entryForResource(resource) : await this.pickEntry();
    if (!entry && resource instanceof vscode.Uri)
      void vscode.window.showWarningMessage(this.messages.fileNotInProject);
    if (!entry || this.disposed || entry.isDisposed) return;
    try {
      await entry.showPreview();
    } catch (error) {
      this.showError(this.errorMessage(error));
    }
  }

  private async commandCompile(): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = await this.pickEntry();
    if (!entry || this.disposed || entry.isDisposed) return;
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
    if (!entry || this.disposed || entry.isDisposed) return;
    entry.session.stopCompile();
  }

  private async commandSelectMain(target?: ProjectEntry): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = target ?? (await this.pickEntry());
    if (!entry || this.disposed || entry.isDisposed) return;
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
    for (const file of state.sourceFiles) {
      if (file.toLowerCase().endsWith('.tex') && !seen.has(file))
        items.push({ label: file, value: file, picked: state.config.main === file });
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

  private async commandSelectEngine(target?: ProjectEntry): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = target ?? (await this.pickEntry());
    if (!entry || this.disposed || entry.isDisposed) return;
    const m = this.messages;
    const state = entry.getState();
    const items: QuickPickValue<Engine>[] = ENGINES.map(engine => ({
      label: ENGINE_LABELS[engine],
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

  private async commandSelectCompileMode(target?: ProjectEntry): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = target ?? (await this.pickEntry());
    if (!entry || this.disposed || entry.isDisposed) return;
    const m = this.messages;
    const state = entry.getState();
    const items: QuickPickValue<CompileMode>[] = COMPILE_MODES.map(mode => ({
      label: modeLabel(mode, m),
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

  private readonly pendingConsent = new WeakSet<ProjectEntry>();

  private async changeConsent(entry: ProjectEntry, checked: boolean): Promise<void> {
    if (this.pendingConsent.has(entry)) return;
    this.pendingConsent.add(entry);
    const toggle = this.projectView.getChildren()[0];
    try {
      await this.commandToggleCompilation(entry, checked);
    } finally {
      this.pendingConsent.delete(entry);
      // VS Code flips a checkbox before we receive the event. Restore the actual
      // project setting even if the user cancelled the dialog or the write failed.
      if (
        !this.disposed &&
        !entry.isDisposed &&
        this.sidebarEntry() === entry &&
        this.projectView.getChildren()[0] === toggle
      ) {
        this.sidebarStamp = undefined;
        this.updateSidebar(entry, entry.getState());
      }
    }
  }

  private async commandToggleCompilation(target?: ProjectEntry, checked?: boolean): Promise<void> {
    if (!(await this.ensureReady())) return;
    const entry = target ?? (await this.pickEntry());
    if (!entry || this.disposed || entry.isDisposed) return;
    const m = this.messages;
    const state = entry.getState();
    if (target && (this.sidebarEntry() !== target || checked === state.trusted)) return;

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
      if (!target) void vscode.window.showInformationMessage(m.compilationDisabledNotice(entry.displayName));
      return;
    }

    const answer = await vscode.window.showWarningMessage(
      m.enableCompilationConfirm(entry.rootReal),
      { modal: true },
      m.enableCompilationButton
    );
    if (this.disposed || !this.entries.has(entry.key) || entry.isDisposed) return;
    if (answer !== m.enableCompilationButton || (target && this.sidebarEntry() !== target)) return;
    try {
      await entry.updateConfig({ trusted: true });
    } catch (error) {
      this.showError(this.errorMessage(error));
      return;
    }
    if (this.disposed || !this.entries.has(entry.key)) return;
    if (!target) void vscode.window.showInformationMessage(m.compilationEnabled(entry.displayName));
  }

  private async commandForwardSync(resource?: unknown): Promise<void> {
    if (!(await this.ensureReady())) return;
    const m = this.messages;
    const activeEditor = vscode.window.activeTextEditor;
    const editor =
      resource instanceof vscode.Uri &&
      (!activeEditor || folderUriKey(activeEditor.document.uri) !== folderUriKey(resource))
        ? vscode.window.visibleTextEditors.find(e => folderUriKey(e.document.uri) === folderUriKey(resource))
        : activeEditor;
    if (!editor) {
      void vscode.window.showWarningMessage(m.openTexFileFirst);
      return;
    }
    const document = editor.document;
    const entry = await this.entryForResource(document.uri);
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
    try {
      const choice = await vscode.window.showInformationMessage(m.wordCountSummaryInfo(summary), m.showDetails);
      if (choice === m.showDetails && !this.disposed && !entry.isDisposed) {
        this.output.appendLine(formatWordCountDetails(entry.displayName, scopeLabel, report, m));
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
