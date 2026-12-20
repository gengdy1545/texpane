import * as vscode from 'vscode';
import {
  ALLOWED_SOURCE_EXTENSIONS,
  ProjectWordCounter,
  resolveAllowedProjectPath,
  type ProjectConfig,
  type ProjectConfigPatch,
  type ProjectSession,
  type ProjectState
} from '@texpane/core';
import type { HostMessages } from './localization.js';
import { editorPositionInDocument } from './navigation.js';
import { ProjectDiagnostics } from './diagnostics.js';
import type { PreviewFactory, PreviewLike } from './types.js';
import { relativeFromBase, safeRelativeSourcePath, sameWorkspaceUri, uriForRelative } from './workspace.js';

const PREVIEW_VIEW_TYPE = 'texpane.preview';

export interface ProjectEntryOptions {
  /** Host + canonical root key, unique within the extension host. */
  key: string;
  hostKey: string;
  rootReal: string;
  folders: vscode.Uri[];
  name: string;
  session: ProjectSession;
  extensionUri: vscode.Uri;
  output: vscode.OutputChannel;
  diagnostics: ProjectDiagnostics;
  createPreview: PreviewFactory;
  messages: () => HostMessages;
  onState: (entry: ProjectEntry, state: ProjectState) => void;
}

/** One TeXPane project bound to the workspace extension host. Owns its session and preview. */
export class ProjectEntry {
  readonly key: string;
  readonly hostKey: string;
  readonly rootReal: string;
  readonly session: ProjectSession;
  readonly counter: ProjectWordCounter;
  readonly displayName: string;

  private folderList: vscode.Uri[];
  private preview: PreviewLike | undefined;
  private sourceSequence = 0;
  private lastSourceColumn: vscode.ViewColumn | undefined;
  private disposed = false;
  private readonly unsubscribeState: () => void;
  private readonly unsubscribeLog: () => void;

  constructor(private readonly deps: ProjectEntryOptions) {
    this.key = deps.key;
    this.hostKey = deps.hostKey;
    this.rootReal = deps.rootReal;
    this.session = deps.session;
    this.counter = new ProjectWordCounter(deps.session);
    this.displayName = deps.name;
    this.folderList = [...deps.folders];

    this.unsubscribeState = deps.session.on('state', state => {
      if (this.disposed) return;
      this.deps.onState(this, state);
    });
    this.unsubscribeLog = deps.session.on('compile-log', chunk => {
      if (this.disposed) return;
      this.deps.output.append(chunk);
    });

    // Push the initial snapshot so the outline is populated before the first change.
    this.deps.onState(this, deps.session.getState());
  }

  get folders(): readonly vscode.Uri[] {
    return this.folderList;
  }

  get primaryFolder(): vscode.Uri {
    return this.folderList[0]!;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  getState(): ProjectState {
    return this.session.getState();
  }

  updateConfig(patch: ProjectConfigPatch): Promise<ProjectConfig> {
    return this.session.updateConfig(patch);
  }

  setFolders(folders: vscode.Uri[]): void {
    if (this.disposed || folders.length === 0) return;
    this.folderList = [...folders];
  }

  /** Pure workspace-scoped containment check used to pick the active project. */
  containsUri(uri: vscode.Uri | undefined): boolean {
    if (!uri) return false;
    for (const folder of this.folderList) {
      if (!sameWorkspaceUri(folder, uri)) continue;
      if (relativeFromBase(folder.fsPath, uri.fsPath) !== null) return true;
      if (relativeFromBase(this.rootReal, uri.fsPath) !== null) return true;
    }
    return false;
  }

  private ensurePreview(): PreviewLike | undefined {
    if (this.disposed) return undefined;
    if (!this.preview) {
      this.preview = this.deps.createPreview(this.deps.extensionUri, this.session, (file, line, column) =>
        this.handleSource(file, line, column)
      );
    }
    return this.preview;
  }

  async showPreview(): Promise<void> {
    const preview = this.ensurePreview();
    if (!preview) return;
    await preview.show();
  }

  /** Calls forward() directly; the preview creates/reveals its panel and handles readiness. */
  async forward(file: string, line: number, column: number): Promise<void> {
    if (this.disposed) return;
    const preview = this.ensurePreview();
    if (!preview) return;
    await preview.forward(file, line, column);
  }

  /**
   * Remembers this project's visible source editor column so reverse-sync and outline
   * navigation open source beside the preview instead of inside the focused PDF group.
   */
  noteVisibleEditors(editors: readonly vscode.TextEditor[] | undefined, active?: vscode.TextEditor): void {
    if (this.disposed) return;
    const sourceColumns: vscode.ViewColumn[] = [];
    for (const editor of editors ?? []) {
      if (this.isProjectSourceEditor(editor)) {
        const column = editor.viewColumn;
        if (column !== undefined) sourceColumns.push(column);
      }
    }
    if (active && this.isProjectSourceEditor(active)) {
      const activeColumn = active.viewColumn;
      if (activeColumn !== undefined) {
        this.lastSourceColumn = activeColumn;
        return;
      }
    }
    if (sourceColumns.length === 0) return;
    if (this.lastSourceColumn !== undefined && sourceColumns.includes(this.lastSourceColumn)) return;
    this.lastSourceColumn = sourceColumns[0];
  }

  private isProjectSourceEditor(editor: vscode.TextEditor | undefined): boolean {
    if (!editor || !editor.document || !editor.document.uri) return false;
    if (editor.viewColumn === undefined) return false;
    const uri = editor.document.uri;
    if (!this.containsUri(uri)) return false;
    return typeof uri.fsPath === 'string' && uri.fsPath.toLowerCase().endsWith('.tex');
  }

  private matchingVisibleColumn(targetUri: vscode.Uri): vscode.ViewColumn | undefined {
    const key = targetUri.toString();
    const active = vscode.window.activeTextEditor;
    let fromActive: vscode.ViewColumn | undefined;
    let first: vscode.ViewColumn | undefined;
    for (const editor of vscode.window.visibleTextEditors ?? []) {
      if (!editor || !editor.document || !editor.document.uri) continue;
      if (editor.viewColumn === undefined) continue;
      if (editor.document.uri.toString() !== key) continue;
      if (first === undefined) first = editor.viewColumn;
      if (editor === active) fromActive = editor.viewColumn;
    }
    return fromActive ?? first;
  }

  private findTabColumn(
    targetUri: vscode.Uri,
    excludedColumns: ReadonlySet<vscode.ViewColumn>
  ): vscode.ViewColumn | undefined {
    const tabGroups = (vscode.window as unknown as { tabGroups?: { all?: readonly unknown[] } }).tabGroups;
    if (!tabGroups || !Array.isArray(tabGroups.all)) return undefined;
    const key = targetUri.toString();
    for (const rawGroup of tabGroups.all) {
      const group = rawGroup as {
        viewColumn?: vscode.ViewColumn;
        tabs?: readonly unknown[];
      };
      if (!group || !Array.isArray(group.tabs)) continue;
      if (group.viewColumn !== undefined && excludedColumns.has(group.viewColumn)) continue;
      for (const rawTab of group.tabs) {
        const input = (rawTab as { input?: unknown } | undefined)?.input;
        if (!input || typeof input !== 'object') continue;
        const uri = (input as { uri?: { toString?: () => string } }).uri;
        if (uri && typeof uri.toString === 'function' && uri.toString() === key) {
          return group.viewColumn;
        }
      }
    }
    return undefined;
  }

  /** Every editor group that currently hosts a TeXPane preview tab, active or background. */
  private previewColumns(): Set<vscode.ViewColumn> {
    const columns = new Set<vscode.ViewColumn>();
    const tabGroups = (vscode.window as unknown as { tabGroups?: { all?: readonly unknown[] } }).tabGroups;
    if (!tabGroups || !Array.isArray(tabGroups.all)) return columns;
    for (const rawGroup of tabGroups.all) {
      const group = rawGroup as {
        viewColumn?: vscode.ViewColumn;
        activeTab?: { input?: unknown };
        tabs?: readonly unknown[];
      };
      if (!group || group.viewColumn === undefined) continue;
      const inputs: unknown[] = [];
      if (group.activeTab?.input !== undefined) inputs.push(group.activeTab.input);
      if (Array.isArray(group.tabs)) {
        for (const rawTab of group.tabs) {
          const input = (rawTab as { input?: unknown } | undefined)?.input;
          if (input !== undefined) inputs.push(input);
        }
      }
      const hostsPreview = inputs.some(
        input =>
          input !== null &&
          typeof input === 'object' &&
          (input as { viewType?: unknown }).viewType === PREVIEW_VIEW_TYPE
      );
      if (hostsPreview) columns.add(group.viewColumn);
    }
    return columns;
  }

  private visibleSourceColumns(): vscode.ViewColumn[] {
    const active = vscode.window.activeTextEditor;
    const columns: vscode.ViewColumn[] = [];
    if (active && this.isProjectSourceEditor(active) && active.viewColumn !== undefined) {
      columns.push(active.viewColumn);
    }
    for (const editor of vscode.window.visibleTextEditors ?? []) {
      if (!this.isProjectSourceEditor(editor) || editor.viewColumn === undefined) continue;
      if (!columns.includes(editor.viewColumn)) columns.push(editor.viewColumn);
    }
    return columns;
  }

  private preferredSourceColumn(targetUri: vscode.Uri): vscode.ViewColumn | undefined {
    const active = vscode.window.activeTextEditor;
    const previewColumns = this.previewColumns();
    this.noteVisibleEditors(vscode.window.visibleTextEditors, active);

    const visibleMatch = this.matchingVisibleColumn(targetUri);
    if (visibleMatch !== undefined && !previewColumns.has(visibleMatch)) {
      this.lastSourceColumn = visibleMatch;
      return visibleMatch;
    }

    // A visible project source group always wins over a background tab that happens to
    // live in the PDF preview group; otherwise reverse sync would hide the preview.
    const sourceColumns = this.visibleSourceColumns().filter(column => !previewColumns.has(column));
    const usableLast =
      this.lastSourceColumn !== undefined && !previewColumns.has(this.lastSourceColumn)
        ? this.lastSourceColumn
        : undefined;
    if (sourceColumns.length > 0) {
      const chosen =
        usableLast !== undefined && sourceColumns.includes(usableLast) ? usableLast : sourceColumns[0]!;
      this.lastSourceColumn = chosen;
      return chosen;
    }
    if (usableLast !== undefined) return usableLast;

    const tabColumn = this.findTabColumn(targetUri, previewColumns);
    if (tabColumn !== undefined && !previewColumns.has(tabColumn)) {
      this.lastSourceColumn = tabColumn;
      return tabColumn;
    }
    if (active?.viewColumn !== undefined && !previewColumns.has(active.viewColumn)) {
      this.lastSourceColumn = active.viewColumn;
      return active.viewColumn;
    }
    for (const editor of vscode.window.visibleTextEditors ?? []) {
      if (editor?.viewColumn !== undefined && !previewColumns.has(editor.viewColumn)) {
        return editor.viewColumn;
      }
    }
    if (previewColumns.size > 0) {
      if (!previewColumns.has(vscode.ViewColumn.One)) return vscode.ViewColumn.One;
      if (!previewColumns.has(vscode.ViewColumn.Two)) return vscode.ViewColumn.Two;
      return vscode.ViewColumn.Three;
    }
    if (active?.viewColumn !== undefined) return active.viewColumn;
    return undefined;
  }

  /** Public entry point shared by preview reverse-sync and outline navigation. */
  async revealSource(file: string, line: number, column: number | null): Promise<void> {
    await this.handleSource(file, line, column);
  }

  async revealDiagnostic(file: string, line: number, column: number | null): Promise<void> {
    await this.handleSource(file, line, column, ALLOWED_SOURCE_EXTENSIONS);
  }

  /**
   * Handles a reverse-sync source request from the preview. `line` is one-based and
   * `column` is zero-based or null; both are converted once, clamped to document bounds.
   */
  private async handleSource(
    file: string,
    line: number,
    column: number | null,
    extensions: readonly string[] = ['.tex']
  ): Promise<void> {
    if (this.disposed) return;
    const token = ++this.sourceSequence;

    // Grammatical rejection is silent: never open paths that could escape the project.
    const rel = safeRelativeSourcePath(file, extensions);
    if (!rel) return;

    let resolved;
    try {
      resolved = await resolveAllowedProjectPath(this.rootReal, rel, {
        mustExist: true,
        extensions
      });
    } catch (error) {
      if (this.disposed || token !== this.sourceSequence) return;
      const code =
        error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
      // Unsafe paths are ignored silently; a plain missing source still tells the user.
      if (code === 'not_found') {
        void vscode.window.showErrorMessage(this.deps.messages().couldNotOpenSource);
      }
      return;
    }
    if (this.disposed || token !== this.sourceSequence) return;

    const uri = uriForRelative(this.primaryFolder, resolved.rel, vscode.Uri);
    if (!uri) return;

    let document: vscode.TextDocument;
    try {
      document = await vscode.workspace.openTextDocument(uri);
    } catch {
      if (!this.disposed && token === this.sourceSequence) {
        void vscode.window.showErrorMessage(this.deps.messages().couldNotOpenSource);
      }
      return;
    }
    if (this.disposed || token !== this.sourceSequence) return;

    const position = editorPositionInDocument(document, line, column);
    const range = new vscode.Range(position.line, position.character, position.line, position.character);
    const viewColumn = this.preferredSourceColumn(uri);
    if (viewColumn !== undefined) this.lastSourceColumn = viewColumn;
    const options: vscode.TextDocumentShowOptions = {
      preview: true,
      preserveFocus: false,
      selection: range
    };
    if (viewColumn !== undefined) options.viewColumn = viewColumn;
    try {
      const editor = await vscode.window.showTextDocument(document, options);
      if (this.disposed || token !== this.sourceSequence) return;
      const selection = new vscode.Selection(position.line, position.character, position.line, position.character);
      editor.selection = selection;
      editor.revealRange(selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    } catch {
      if (!this.disposed && token === this.sourceSequence) {
        void vscode.window.showErrorMessage(this.deps.messages().couldNotOpenSource);
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.sourceSequence++;
    try {
      this.unsubscribeState();
    } catch {
      /* ignore */
    }
    try {
      this.unsubscribeLog();
    } catch {
      /* ignore */
    }
    if (this.preview) {
      try {
        this.preview.dispose();
      } catch {
        /* ignore */
      }
      this.preview = undefined;
    }
    try {
      this.deps.diagnostics.removeProject(this.key);
    } catch {
      /* ignore */
    }
    try {
      await this.session.close();
    } catch {
      /* ignore */
    }
  }
}
