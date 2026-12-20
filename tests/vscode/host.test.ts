import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectSession, ProjectWordCounter, type ProjectConfig, type ProjectSessionOptions } from '@texpane/core';
import { makeTempDir, removeDir, sleep, waitFor, writeText } from '../helpers/fs.js';

const fake = vi.hoisted(() => {
  function joinPosix(base: string, segments: string[]): string {
    const parts = `${base}/${segments.join('/')}`.split('/');
    const out: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') out.pop();
      else out.push(part);
    }
    return `/${out.join('/')}`;
  }

  class FakeUri {
    query = '';
    fragment = '';
    constructor(
      public scheme: string,
      public authority: string,
      public path: string,
      public fsPath: string
    ) {}
    with(change: {
      scheme?: string;
      authority?: string;
      path?: string;
      query?: string;
      fragment?: string;
    }): FakeUri {
      return new FakeUri(
        change.scheme ?? this.scheme,
        change.authority ?? this.authority,
        change.path ?? this.path,
        change.path !== undefined ? joinPosix(this.fsPath, ['..']) : this.fsPath
      );
    }
    toJSON(): unknown {
      return {
        scheme: this.scheme,
        authority: this.authority,
        path: this.path,
        query: this.query,
        fragment: this.fragment,
        fsPath: this.fsPath
      };
    }
    static file(p: string): FakeUri {
      return new FakeUri('file', '', p, p);
    }
    static parse(value: string): FakeUri {
      const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)(\/.*)?$/.exec(value);
      if (!match) return new FakeUri('file', '', value, value);
      const uriPath = match[3] ?? '/';
      return new FakeUri(match[1]!, match[2] ?? '', uriPath, uriPath);
    }
    static joinPath(base: FakeUri, ...segments: string[]): FakeUri {
      return new FakeUri(
        base.scheme,
        base.authority,
        joinPosix(base.path, segments),
        joinPosix(base.fsPath, segments)
      );
    }
    toString(): string {
      if (this.scheme === 'file') return `file://${this.path}`;
      return `${this.scheme}://${this.authority}${this.path}`;
    }
  }

  class FakeRange {
    constructor(
      public startLine: number,
      public startCharacter: number,
      public endLine: number,
      public endCharacter: number
    ) {}
    get start() {
      return { line: this.startLine, character: this.startCharacter };
    }
    get end() {
      return { line: this.endLine, character: this.endCharacter };
    }
  }

  class FakeSelection extends FakeRange {
    active: { line: number; character: number };
    anchor: { line: number; character: number };
    constructor(sl: number, sc: number, el: number, ec: number) {
      super(sl, sc, el, ec);
      this.active = { line: el, character: ec };
      this.anchor = { line: sl, character: sc };
    }
  }

  class FakeDiagnostic {
    source: string | undefined;
    constructor(
      public range: FakeRange,
      public message: string,
      public severity: number
    ) {}
  }

  class FakeTreeItem {
    tooltip: unknown;
    resourceUri: unknown;
    command: unknown;
    contextValue: unknown;
    constructor(
      public label: string,
      public collapsibleState?: number
    ) {}
  }

  class FakeEventEmitter<T> {
    private listeners = new Set<(value: T) => void>();
    event = (listener: (value: T) => void) => {
      this.listeners.add(listener);
      return {
        dispose: () => {
          this.listeners.delete(listener);
        }
      };
    };
    fire(value: T): void {
      for (const listener of [...this.listeners]) listener(value);
    }
    dispose(): void {
      this.listeners.clear();
    }
  }

  const state: any = {
    trusted: false,
    folders: [] as any[],
    messages: [] as Array<{ kind: string; args: any[] }>,
    quickPickCalls: [] as Array<{ items: any[]; options: any }>,
    quickPickHandler: undefined as ((items: any[], options?: any) => any) | undefined,
    warningHandler: undefined as ((...args: any[]) => any) | undefined,
    infoHandler: undefined as ((...args: any[]) => any) | undefined,
    errorHandler: undefined as ((...args: any[]) => any) | undefined,
    commands: new Map<string, (...args: any[]) => any>(),
    commandRegistrations: [] as Array<{ id: string; disposed: boolean }>,
    trees: new Map<string, any>(),
    selectionListeners: [] as any[],
    changeListeners: [] as any[],
    outlineRegistration: undefined as { viewId: string; provider: any; disposed: boolean } | undefined,
    diagnostics: [] as any[],
    outputChannels: [] as any[],
    trustListeners: [] as Array<() => void>,
    folderListeners: [] as Array<(e: any) => void>,
    saveListeners: [] as Array<(doc: any) => void>,
    activeEditorListeners: [] as Array<(editor: any) => void>,
    visibleEditorListeners: [] as Array<(editors: any[]) => void>,
    openCalls: [] as any[],
    openHandler: undefined as ((uri: any) => any) | undefined,
    showEditorCalls: [] as Array<{ document: any; options: any }>,
    showEditorHandler: undefined as ((doc: any, options: any) => any) | undefined,
    shownEditors: [] as any[],
    visibleEditors: [] as any[],
    activeEditor: undefined as any,
    tabGroups: { all: [] as any[] },
    language: 'en'
  };

  function addListener(key: string, listener: any) {
    const list = state[key] as any[];
    list.push(listener);
    return {
      dispose() {
        const current = state[key] as any[];
        const index = current.indexOf(listener);
        if (index >= 0) current.splice(index, 1);
      }
    };
  }

  const windowApi = {
    get activeTextEditor() {
      return state.activeEditor;
    },
    get visibleTextEditors() {
      return state.visibleEditors;
    },
    get tabGroups() {
      return state.tabGroups;
    },
    createOutputChannel(name: string) {
      const channel = {
        name,
        chunks: [] as string[],
        lines: [] as string[],
        shown: [] as boolean[],
        disposed: false,
        append(value: string) {
          channel.chunks.push(value);
        },
        appendLine(value: string) {
          channel.lines.push(value);
        },
        show(preserveFocus?: boolean) {
          channel.shown.push(preserveFocus === true);
        },
        dispose() {
          channel.disposed = true;
        }
      };
      state.outputChannels.push(channel);
      return channel;
    },
    createTreeView(id: string, options: any) {
      const changed = new FakeEventEmitter<{ visible: boolean }>();
      const checked = new FakeEventEmitter<{ items: [any, number][] }>();
      const view = {
        provider: options.treeDataProvider,
        viewId: id,
        selection: [] as any[],
        reveal: vi.fn(async (item: any) => {
          view.selection = [item];
        }),
        visible: false,
        disposed: false,
        onDidChangeVisibility: changed.event,
        onDidChangeCheckboxState: checked.event,
        check(row: any, value: number) {
          row.checkboxState = value;
          checked.fire({ items: [[row, value]] });
        },
        setVisible(visible: boolean) {
          this.visible = visible;
          changed.fire({ visible });
        },
        dispose() {
          this.disposed = true;
          changed.dispose();
          checked.dispose();
        }
      };
      if (id === 'texpane.outline') state.outlineRegistration = view;
      state.trees.set(id, view);
      return view;
    },
    onDidChangeTextEditorSelection(listener: any) {
      return addListener('selectionListeners', listener);
    },
    async showWarningMessage(...args: any[]) {
      state.messages.push({ kind: 'warning', args });
      return state.warningHandler ? await state.warningHandler(...args) : undefined;
    },
    async showInformationMessage(...args: any[]) {
      state.messages.push({ kind: 'info', args });
      return state.infoHandler ? await state.infoHandler(...args) : undefined;
    },
    async showErrorMessage(...args: any[]) {
      state.messages.push({ kind: 'error', args });
      return state.errorHandler ? await state.errorHandler(...args) : undefined;
    },
    async showQuickPick(items: any[], options?: any) {
      const copy = [...items];
      state.quickPickCalls.push({ items: copy, options });
      return state.quickPickHandler ? await state.quickPickHandler(copy, options) : undefined;
    },
    async showTextDocument(document: any, options?: any) {
      state.showEditorCalls.push({ document, options });
      if (state.showEditorHandler) {
        const handled = await state.showEditorHandler(document, options);
        state.shownEditors.push(handled);
        return handled;
      }
      const editor: any = {
        document,
        viewColumn: options?.viewColumn,
        selection: undefined,
        reveals: [] as any[],
        revealRange(range: any, type: any) {
          editor.reveals.push({ range, type });
        }
      };
      state.shownEditors.push(editor);
      return editor;
    },
    onDidChangeActiveTextEditor(listener: (editor: any) => void) {
      return addListener('activeEditorListeners', listener);
    },
    onDidChangeVisibleTextEditors(listener: (editors: any[]) => void) {
      return addListener('visibleEditorListeners', listener);
    }
  };

  const workspaceApi = {
    get isTrusted() {
      return state.trusted;
    },
    get workspaceFolders() {
      return state.folders;
    },
    onDidGrantWorkspaceTrust(listener: () => void) {
      return addListener('trustListeners', listener);
    },
    onDidChangeWorkspaceFolders(listener: (event: any) => void) {
      return addListener('folderListeners', listener);
    },
    onDidChangeTextDocument(listener: any) {
      return addListener('changeListeners', listener);
    },
    onDidSaveTextDocument(listener: (doc: any) => void) {
      return addListener('saveListeners', listener);
    },
    async openTextDocument(uri: any) {
      state.openCalls.push(uri);
      if (state.openHandler) return await state.openHandler(uri);
      throw new Error('file not found');
    }
  };

  const commandsApi = {
    executeCommand: vi.fn(),
    registerCommand(id: string, callback: (...args: any[]) => any) {
      state.commands.set(id, callback);
      const record = { id, disposed: false };
      state.commandRegistrations.push(record);
      return {
        dispose() {
          record.disposed = true;
          state.commands.delete(id);
        }
      };
    }
  };

  const languagesApi = {
    createDiagnosticCollection(name: string) {
      const entries = new Map<string, any[]>();
      const collection = {
        name,
        entries,
        calls: [] as Array<{ op: string; uri?: string; diags?: any[] }>,
        disposed: false,
        set(uri: any, diagnostics: any[]) {
          const key = uri.toString();
          entries.set(key, [...diagnostics]);
          collection.calls.push({ op: 'set', uri: key, diags: [...diagnostics] });
        },
        delete(uri: any) {
          const key = uri.toString();
          entries.delete(key);
          collection.calls.push({ op: 'delete', uri: key });
        },
        clear() {
          entries.clear();
          collection.calls.push({ op: 'clear' });
        },
        dispose() {
          collection.disposed = true;
        }
      };
      state.diagnostics.push(collection);
      return collection;
    }
  };

  const envApi = {
    get language() {
      return state.language;
    }
  };

  const api = {
    Uri: FakeUri,
    Range: FakeRange,
    Selection: FakeSelection,
    Diagnostic: FakeDiagnostic,
    TreeItem: FakeTreeItem,
    ThemeIcon: class {
      constructor(public id: string) {}
    },
    EventEmitter: FakeEventEmitter,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    TreeItemCheckboxState: { Unchecked: 0, Checked: 1 },
    TextEditorRevealType: {
      Default: 0,
      InCenter: 1,
      InCenterIfOutsideViewport: 2,
      AtTop: 3
    },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
    window: windowApi,
    workspace: workspaceApi,
    commands: commandsApi,
    languages: languagesApi,
    env: envApi
  };

  function reset() {
    state.trusted = false;
    state.folders = [];
    state.messages = [];
    state.quickPickCalls = [];
    state.quickPickHandler = undefined;
    state.warningHandler = undefined;
    state.infoHandler = undefined;
    state.errorHandler = undefined;
    state.commands.clear();
    state.commandRegistrations = [];
    state.outlineRegistration = undefined;
    state.trees.clear();
    state.selectionListeners = [];
    state.changeListeners = [];
    state.diagnostics = [];
    state.outputChannels = [];
    state.trustListeners = [];
    state.folderListeners = [];
    state.saveListeners = [];
    state.activeEditorListeners = [];
    state.visibleEditorListeners = [];
    state.openCalls = [];
    state.openHandler = undefined;
    state.showEditorCalls = [];
    state.showEditorHandler = undefined;
    state.shownEditors = [];
    state.visibleEditors = [];
    state.activeEditor = undefined;
    state.tabGroups = { all: [] };
    state.language = 'en';
  }

  return { state, api, FakeUri, FakeRange, FakeSelection, FakeDiagnostic, reset };
});

vi.mock('vscode', () => fake.api);

import {
  HostController,
  HOST_COMMAND_IDS,
  OUTLINE_VIEW_ID,
  type HostControllerContext
} from '../../vscode/src/host.js';
import { activate, deactivate } from '../../vscode/src/extension.js';
import { HostProjectConfigStore, configStorageKey, type ConfigMemento } from '../../vscode/src/config-store.js';
import { CHINESE_MESSAGES, ENGLISH_MESSAGES, hostMessages } from '../../vscode/src/localization.js';
import { resolveUiLocale } from '../../packages/editor/src/locale.js';
import { editorPositionInDocument, editorSyncPosition } from '../../vscode/src/navigation.js';
import {
  OUTLINE_OPEN_COMMAND,
  OutlineTreeProvider,
  buildOutlineTree,
  outlineTargetUri
} from '../../vscode/src/outline.js';
import { ProjectDiagnostics, diagnosticRange } from '../../vscode/src/diagnostics.js';
import type { PreviewFactory, PreviewLike } from '../../vscode/src/types.js';
import { projectKeyFor, workspaceHostKey, hostStateDir } from '../../vscode/src/workspace.js';
import { formatWordCountDetails, tallyStats } from '../../vscode/src/wordcount.js';

type FakeUri = InstanceType<typeof fake.FakeUri>;

const EN = ENGLISH_MESSAGES;
const ZH = CHINESE_MESSAGES;

const MAIN_TEX = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{Intro}',
  'Hello world foo',
  '',
  '中文测试',
  'Inline $a+b$ math.',
  '',
  '\\begin{figure}',
  '\\caption{A figure}',
  '\\end{figure}',
  '\\end{document}',
  ''
].join('\n');

const SECTION_TEX = '\\section{Part}\nBody text.\n';
const SECOND_TEX = '\\documentclass{article}\n\\begin{document}\nOther doc.\n\\end{document}\n';

class FakeMemento implements ConfigMemento {
  store = new Map<string, unknown>();
  get<T>(key: string, defaultValue?: T): T | undefined {
    if (this.store.has(key)) return this.store.get(key) as T;
    return defaultValue;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.store.set(key, value);
  }
}

interface PreviewConfig {
  forwardError?: unknown;
  showError?: unknown;
}

class FakePreview implements PreviewLike {
  showCalls = 0;
  forwardCalls: Array<{ file: string; line: number; column: number }> = [];
  disposed = false;
  constructor(
    readonly extensionUri: any,
    readonly session: ProjectSession,
    readonly onSource: (file: string, line: number, column: number | null) => Promise<void>,
    private readonly config: PreviewConfig
  ) {}
  async show(): Promise<void> {
    this.showCalls++;
    if (this.config.showError) throw this.config.showError;
  }
  async forward(file: string, line: number, column: number): Promise<void> {
    this.forwardCalls.push({ file, line, column });
    if (this.config.forwardError) throw this.config.forwardError;
  }
  dispose(): void {
    this.disposed = true;
  }
}

interface HostSetup {
  controller: HostController;
  context: HostControllerContext;
  memento: FakeMemento;
  storage: string;
  previews: FakePreview[];
  previewConfig: PreviewConfig;
  sessions: ProjectSession[];
  sessionOptions: ProjectSessionOptions[];
}

interface StartOptions {
  folders?: Array<{ uri: FakeUri; name?: string }>;
  trusted?: boolean;
  start?: boolean;
  language?: string;
  memento?: FakeMemento;
  watch?: boolean;
  externalDebounceMs?: number;
  openSession?: (options: ProjectSessionOptions) => Promise<ProjectSession>;
}

let tmp = '';
let oldPath: string | undefined;
let setupCounter = 0;
const activeSetups: HostSetup[] = [];

function localUri(p: string): FakeUri {
  return fake.FakeUri.file(p);
}

function remoteUri(authority: string, p: string): FakeUri {
  return new fake.FakeUri('vscode-remote', authority, p, p);
}

function makeDoc(uri: any, content: string, isDirty = false, languageId = 'latex'): any {
  const lines = content.split(/\r?\n/);
  return {
    uri,
    fileName: uri.fsPath,
    languageId,
    isDirty,
    lineCount: lines.length,
    lineAt(line: number) {
      return { text: lines[line] ?? '', lineNumber: line };
    },
    getText: () => content
  };
}

function makeEditor(
  document: any,
  viewColumn?: number,
  active: { line: number; character: number } = { line: 0, character: 0 }
): any {
  return {
    document,
    viewColumn,
    selection: { active, anchor: active },
    reveals: [] as any[],
    revealRange(range: any, type: any) {
      this.reveals.push({ range, type });
    }
  };
}

function installDiskDocuments(): void {
  fake.state.openHandler = async (uri: any) => {
    const content = await fs.readFile(uri.fsPath, 'utf8');
    return makeDoc(uri, content);
  };
}

async function startHost(options: StartOptions = {}): Promise<HostSetup> {
  const memento = options.memento ?? new FakeMemento();
  const storage = path.join(tmp, `storage-${++setupCounter}`);
  await fs.mkdir(storage, { recursive: true });
  const extensionUri = localUri(path.join(tmp, 'extension'));
  fake.state.language = options.language ?? 'en';
  fake.state.trusted = options.trusted ?? true;
  fake.state.folders = (options.folders ?? []).map((folder, index) => ({
    uri: folder.uri,
    name: folder.name ?? path.basename(folder.uri.fsPath) ?? 'project',
    index
  }));
  const previewConfig: PreviewConfig = {};
  const previews: FakePreview[] = [];
  const sessions: ProjectSession[] = [];
  const sessionOptions: ProjectSessionOptions[] = [];
  const createPreview: PreviewFactory = (extensionUriArg, session, onSource) => {
    const preview = new FakePreview(extensionUriArg, session, onSource, previewConfig);
    previews.push(preview);
    return preview;
  };
  const context: HostControllerContext = {
    extensionUri: extensionUri as any,
    globalStorageUri: localUri(storage) as any,
    globalState: memento
  };
  const controller = new HostController(context, {
    createPreview,
    openSession: async sessionOption => {
      sessionOptions.push(sessionOption);
      const session = options.openSession
        ? await options.openSession(sessionOption)
        : await ProjectSession.open({
            ...sessionOption,
            watch: options.watch === true,
            externalDebounceMs: options.externalDebounceMs ?? 30
          });
      sessions.push(session);
      return session;
    }
  });
  const setup: HostSetup = {
    controller,
    context,
    memento,
    storage,
    previews,
    previewConfig,
    sessions,
    sessionOptions
  };
  activeSetups.push(setup);
  if (options.start !== false) await controller.start();
  return setup;
}

async function runCommand(id: string, ...args: unknown[]): Promise<void> {
  const callback = fake.state.commands.get(id);
  if (!callback) throw new Error(`missing command ${id}`);
  await callback(...args);
}

function grantTrust(): void {
  fake.state.trusted = true;
  for (const listener of [...fake.state.trustListeners]) listener();
}

function fireFolderChange(): void {
  for (const listener of [...fake.state.folderListeners]) listener({ added: [], removed: [] });
}

function setVisibleEditors(editors: any[], active: any = undefined): void {
  fake.state.visibleEditors = editors;
  fake.state.activeEditor = active;
  for (const listener of [...fake.state.activeEditorListeners]) listener(active);
  for (const listener of [...fake.state.visibleEditorListeners]) listener(editors);
}

function preStoreConfig(
  memento: FakeMemento,
  hostKey: string,
  rootReal: string,
  config: Partial<ProjectConfig>
): void {
  memento.store.set(configStorageKey(hostKey, rootReal), {
    main: null,
    engine: 'pdflatex',
    compileMode: 'on-save',
    trusted: true,
    ...config
  });
}

async function makeProject(name: string): Promise<string> {
  const root = path.join(tmp, name);
  await fs.mkdir(root, { recursive: true });
  return root;
}

async function setupFakeTexTools(
  options: { log?: string; sleepSeconds?: number; fail?: boolean } = {}
): Promise<void> {
  const bin = path.join(tmp, 'bin');
  await fs.mkdir(bin, { recursive: true });
  const pdf = path.join(tmp, 'fixture.pdf');
  await fs.writeFile(pdf, Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1012, 0x41), Buffer.from('\n')]));
  const logFile = path.join(tmp, 'fixture.log');
  await fs.writeFile(logFile, options.log ?? 'ok\n', 'utf8');
  const failLine = options.fail
    ? `printf '! Undefined control sequence.\\nl.3 \\\\foo\\n' > "$outdir/$base.log"\nexit 1\n`
    : '';
  const sleepLine = options.sleepSeconds ? `sleep ${options.sleepSeconds}\n` : '';
  await fs.writeFile(
    path.join(bin, 'latexmk'),
    `#!/bin/sh
outdir=""
last=""
for a in "$@"; do
  case "$a" in -outdir=*) outdir="\${a#-outdir=}";; esac
  last="$a"
done
base=$(basename "$last" .tex)
mkdir -p "$outdir"
${sleepLine}${failLine}cp "${pdf}" "$outdir/$base.pdf"
echo fake | gzip > "$outdir/$base.synctex.gz"
cat "${logFile}" > "$outdir/$base.log"
`,
    { mode: 0o755 }
  );
  oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath ?? ''}`;
}

beforeEach(async () => {
  fake.reset();
  tmp = await fs.realpath(await makeTempDir('texpane-vscode-host-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const item of activeSetups.splice(0)) {
    try {
      await item.controller.dispose();
    } catch {
      /* ignore */
    }
  }
  await deactivate();
  if (oldPath !== undefined) {
    process.env.PATH = oldPath;
    oldPath = undefined;
  }
  if (tmp) {
    await removeDir(tmp);
    tmp = '';
  }
  fake.reset();
});

describe('host localization', () => {
  it('selects Simplified Chinese locales and falls back to English', () => {
    for (const tag of ['zh', 'zh-CN', 'zh_CN', 'zh-Hans', 'zh-hans-cn', 'zh-SG', 'ZH-cn']) {
      expect(resolveUiLocale(tag)).toBe('zh-CN');
    }
    for (const tag of [undefined, '', 'en', 'en-US', 'fr', 'zh-TW', 'zh-HK', 'zh-Hant', 'ja']) {
      expect(resolveUiLocale(tag)).toBe('en');
    }
    expect(hostMessages('zh-CN')).toBe(ZH);
    expect(hostMessages('fr')).toBe(EN);
    expect(EN.translateNotice('Skipped a circular include.')).toBe('Skipped a circular include.');
    expect(ZH.translateNotice('Skipped a circular include.')).toBe('已跳过循环引用。');
    expect(ZH.translateNotice('Unknown notice')).toBe('Unknown notice');
  });

  it('keeps complete English and Chinese dictionaries aligned', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(ZH).sort());
    expect(Object.keys(EN.sidebar).sort()).toEqual(Object.keys(ZH.sidebar).sort());
    expect(Object.keys(EN.categoryLabels).sort()).toEqual(Object.keys(ZH.categoryLabels).sort());
    expect(Object.keys(EN.unitLabels).sort()).toEqual(Object.keys(ZH.unitLabels).sort());
    expect(EN.enableCompilationConfirm('/tmp/project')).not.toBe(ZH.enableCompilationConfirm('/tmp/project'));
    expect(EN.wordCountSummary(10, 4)).not.toBe(ZH.wordCountSummary(10, 4));
    for (const key of Object.keys(EN) as Array<keyof typeof EN>) {
      expect(EN[key]).toBeDefined();
      expect(ZH[key]).toBeDefined();
    }
  });
});

describe('navigation position conversion', () => {
  it('converts editor positions to one-based lines and zero-based columns once', () => {
    expect(editorSyncPosition({ line: 0, character: 0 })).toEqual({ line: 1, column: 0 });
    expect(editorSyncPosition({ line: 4, character: 7 })).toEqual({ line: 5, column: 7 });
    expect(editorSyncPosition({ line: -3, character: -2 })).toEqual({ line: 1, column: 0 });
    expect(editorSyncPosition({})).toEqual({ line: 1, column: 0 });
  });

  it('converts reverse-sync positions and clamps null, zero, nonzero and out-of-range values', () => {
    const document = {
      lineCount: 3,
      lineAt(line: number) {
        return { text: ['abc', '', '12345'][line] ?? '' };
      }
    };
    expect(editorPositionInDocument(document, 1, null)).toEqual({ line: 0, character: 0 });
    expect(editorPositionInDocument(document, 2, 0)).toEqual({ line: 1, character: 0 });
    expect(editorPositionInDocument(document, 1, 2)).toEqual({ line: 0, character: 2 });
    expect(editorPositionInDocument(document, 3, 99)).toEqual({ line: 2, character: 5 });
    expect(editorPositionInDocument(document, 99, 1)).toEqual({ line: 2, character: 1 });
    expect(editorPositionInDocument(document, 0, 4)).toEqual({ line: 0, character: 3 });
    expect(editorPositionInDocument(document, 1, -5)).toEqual({ line: 0, character: 0 });
    expect(editorPositionInDocument(document, 2, undefined)).toEqual({ line: 1, character: 0 });
  });
});

describe('workspace scoping and config store', () => {
  it('supports local and Remote SSH folder URIs and keys hosts separately', () => {
    const local = localUri('/home/user/project');
    const remote = remoteUri('ssh-remote+dev', '/home/user/project');
    expect(workspaceHostKey(local)).toBe('local');
    expect(workspaceHostKey(remote)).toBe('vscode-remote://ssh-remote+dev');
    expect(hostStateDir('/storage', 'local')).not.toBe(hostStateDir('/storage', 'vscode-remote://ssh-remote+dev'));
    expect(hostStateDir('/storage', 'local').startsWith(path.join('/storage', 'state'))).toBe(true);
    expect(projectKeyFor('local', '/p')).not.toBe(projectKeyFor('vscode-remote://ssh-remote+dev', '/p'));
  });

  it('stores configuration and consent per host and canonical root', async () => {
    const memento = new FakeMemento();
    const localStore = new HostProjectConfigStore(memento, 'local');
    const remoteStore = new HostProjectConfigStore(memento, 'vscode-remote://ssh-remote+dev');
    const root = '/home/user/project';
    await localStore.save(root, {
      main: 'main.tex',
      engine: 'xelatex',
      compileMode: 'manual',
      trusted: true
    });
    expect(await localStore.load(root)).toEqual({
      main: 'main.tex',
      engine: 'xelatex',
      compileMode: 'manual',
      trusted: true
    });
    expect(await remoteStore.load(root)).toBeNull();
    expect([...memento.store.keys()]).toEqual([configStorageKey('local', root)]);
    await remoteStore.save(root, {
      main: null,
      engine: 'pdflatex',
      compileMode: 'on-save',
      trusted: true
    });
    expect((await remoteStore.load(root))?.trusted).toBe(true);
    expect(memento.store.size).toBe(2);
    // Invalid stored fields are sanitized on load.
    memento.store.set(configStorageKey('local', root), {
      main: '../escape.tex',
      engine: 'bogus',
      compileMode: 42,
      trusted: 'yes'
    });
    expect(await localStore.load(root)).toEqual({});
    expect(await localStore.load('/other/project')).toBeNull();
  });
});

describe('outline helpers', () => {
  it('follows the cursor with native selection, without opening hidden views or refreshing rows', () => {
    const provider = new OutlineTreeProvider(OUTLINE_VIEW_ID);
    const folder = localUri('/root');
    const outline = [
      { file: 'main.tex', line: 1, level: 1, title: 'One' },
      { file: 'main.tex', line: 5, level: 1, title: 'Two' }
    ];
    provider.setProject('key', 'demo', folder, outline);
    provider.setActiveProject('key');
    const [first, second] = provider.getChildren();
    const updates: unknown[] = [];
    provider.onDidChangeTreeData(item => updates.push(item));
    provider.setProject(
      'key',
      'demo',
      folder,
      outline.map(o => ({ ...o }))
    );
    expect(provider.getChildren()[0]).toBe(first);
    expect(updates).toEqual([]);
    provider.setCursor('key', 'main.tex', 2);
    provider.setCursor('key', 'main.tex', 3);
    const view = fake.state.trees.get(OUTLINE_VIEW_ID);
    expect(view.reveal).not.toHaveBeenCalled();
    view.setVisible(true);
    expect(view.reveal).toHaveBeenCalledWith(first, { select: true, focus: false, expand: false });
    provider.setCursor('key', 'main.tex', 4);
    expect(view.reveal).toHaveBeenCalledTimes(1);
    provider.setCursor('key', 'main.tex', 5);
    expect(view.reveal).toHaveBeenLastCalledWith(second, { select: true, focus: false, expand: false });
    expect(updates).toEqual([]);
    provider.setProject('key', 'demo', folder, [outline[0]!, { ...outline[1]!, level: 2 }]);
    const parent = provider.getChildren()[0]!;
    const nested = provider.getChildren(parent)[0]!;
    expect(provider.getParent(nested)).toBe(parent);
    expect(view.selection[0]).toBe(nested);
    expect(provider.getParent(parent)).toBeUndefined();
    const before = provider.getTreeItem(nested).id;
    const parentId = provider.getTreeItem(parent).id;
    provider.setCursor('key', 'preamble.tex', 1);
    expect(provider.getTreeItem(nested).id).not.toBe(before);
    expect(provider.getTreeItem(parent).id).toBe(parentId);
    expect(updates.at(-1)).toBe(parent);
    provider.dispose();
  });
  it('builds nested trees with relative levels', () => {
    const tree = buildOutlineTree([
      { level: 2, title: 'One', file: 'main.tex', line: 3 },
      { level: 3, title: 'One A', file: 'main.tex', line: 5 },
      { level: 3, title: 'One B', file: 'section.tex', line: 2 },
      { level: 2, title: 'Two', file: 'main.tex', line: 9 }
    ]);
    expect(tree.map(node => node.title)).toEqual(['One', 'Two']);
    expect(tree[0]!.indent).toBe(0);
    expect(tree[0]!.children.map(node => node.title)).toEqual(['One A', 'One B']);
    expect(tree[1]!.children).toEqual([]);
  });

  it('validates outline targets before building URIs', () => {
    const folder = localUri('/home/user/project');
    expect(outlineTargetUri(folder, 'section.tex')?.fsPath).toBe('/home/user/project/section.tex');
    expect(outlineTargetUri(folder, '../outside.tex')).toBeNull();
    expect(outlineTargetUri(folder, '/abs.tex')).toBeNull();
    expect(outlineTargetUri(folder, '.git/secret.tex')).toBeNull();
    expect(outlineTargetUri(folder, 'notes.txt')).toBeNull();
  });

  it('creates safe tree items that use the host source command', () => {
    const provider = new OutlineTreeProvider(OUTLINE_VIEW_ID);
    const folder = localUri('/home/user/project');
    provider.setProject('key', 'project', folder, [
      { level: 1, title: 'Intro', file: 'main.tex', line: 3 },
      { level: 1, title: 'Escape', file: '../escape.tex', line: 2 }
    ]);
    const children = provider.getChildren();
    expect(children).toHaveLength(2);
    const safeItem = provider.getTreeItem(children[0]!);
    expect(safeItem.label).toBe('Intro');
    expect(safeItem.resourceUri).toBeUndefined();
    expect(safeItem.iconPath).toBeUndefined();
    expect(safeItem.collapsibleState).toBe(fake.api.TreeItemCollapsibleState.None);
    expect(safeItem.tooltip).toBe('main.tex:3');
    expect(safeItem.command).toMatchObject({
      command: OUTLINE_OPEN_COMMAND,
      arguments: [{ projectKey: 'key', file: 'main.tex', line: 3 }]
    });
    const escapeItem = provider.getTreeItem(children[1]!);
    expect(escapeItem.command).toBeUndefined();
    provider.dispose();
  });
});

describe('word count helpers', () => {
  it('formats prose categories and units for both locales', () => {
    const report = {
      stats: {
        words: {
          body: { en: 3, zh: 2 },
          abstract: { en: 1, zh: 0 },
          title: { en: 2, zh: 0 },
          headings: { en: 1, zh: 0 },
          captions: { en: 1, zh: 0 },
          tables: { en: 0, zh: 0 },
          footnotes: { en: 0, zh: 0 },
          appendix: { en: 0, zh: 0 },
          citations: { en: 4, zh: 0 },
          references: { en: 0, zh: 0 },
          math: { en: 5, zh: 0 }
        },
        inlineMath: 2,
        displayMath: 1,
        figures: 1,
        tables: 0
      },
      sections: [{ file: 'main.tex', line: 3, title: 'Intro', stats: undefined as any }],
      notices: ['Skipped a circular include.']
    };
    const en = tallyStats(report.stats as any, EN);
    expect(en.en).toBe(4);
    expect(en.zh).toBe(2);
    expect(en.units.map(unit => unit.label)).toEqual([
      EN.unitLabels.inlineMath,
      EN.unitLabels.displayMath,
      EN.unitLabels.figures,
      EN.unitLabels.tables
    ]);
    const zh = tallyStats(report.stats as any, ZH);
    expect(zh.units[0]!.label).toBe(ZH.unitLabels.inlineMath);
    const normalized = {
      ...report,
      sections: [{ file: 'main.tex', line: 3, title: 'Intro', stats: report.stats }]
    };
    const details = formatWordCountDetails('proj', ZH.scopeProject, normalized as any, ZH);
    expect(details).toContain(ZH.wordCountHeader('proj', ZH.scopeProject));
    expect(details).toContain(ZH.categoryLabels.body);
    expect(details).toContain(ZH.translateNotice('Skipped a circular include.'));
    expect(details).toContain(ZH.countedSavedContent);
  });
});

describe('runtime localization', () => {
  it('uses English fallback and Simplified Chinese for runtime host messages', async () => {
    const root = await makeProject('proj');
    const fallback = await startHost({
      language: 'fr',
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    await runCommand('texpane.compile');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.compilationDisabled]
    });
    await fallback.controller.dispose();
    fake.state.messages = [];

    await startHost({
      language: 'zh-hans',
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    await runCommand('texpane.compile');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [ZH.compilationDisabled]
    });
  });
});

describe('workspace trust and project lifecycle', () => {
  it('does not scan or open sessions before workspace trust and initializes on grant', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    const remoteRoot = await makeProject('remote');
    await writeText(remoteRoot, 'main.tex', MAIN_TEX);
    const setup = await startHost({
      trusted: false,
      folders: [
        { uri: localUri(root), name: 'proj' },
        { uri: remoteUri('ssh-remote+dev', remoteRoot), name: 'remoteProj' }
      ]
    });
    await sleep(30);
    expect(setup.sessionOptions).toHaveLength(0);
    expect(setup.sessions).toHaveLength(0);
    expect(fake.state.outlineRegistration?.provider.getChildren()).toEqual([]);

    await runCommand('texpane.compile');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.trustRequired]
    });
    expect(setup.sessions).toHaveLength(0);

    grantTrust();
    await waitFor(
      () => setup.sessions.length === 2 && fake.state.outlineRegistration.provider.getChildren().length === 2
    );
    expect(setup.sessions.map(session => session.getState().projectRoot).sort()).toEqual(
      [root, remoteRoot].sort()
    );
    const hostKeys = setup.sessionOptions
      .map(option => (option.configStore as unknown as { hostKey: string }).hostKey)
      .sort();
    expect(hostKeys).toEqual(['local', 'vscode-remote://ssh-remote+dev']);
    expect(setup.sessions.every(session => session.getState().outline.length > 0)).toBe(true);
  });

  it('requires explicit per-project compilation consent and never shares it across hosts', async () => {
    const root = await makeProject('shared');
    await writeText(root, 'main.tex', MAIN_TEX);
    const memento = new FakeMemento();
    const setup = await startHost({
      memento,
      folders: [
        { uri: localUri(root), name: 'localProj' },
        { uri: remoteUri('ssh-remote+dev', root), name: 'remoteProj' }
      ]
    });
    expect(setup.sessions).toHaveLength(2);
    expect(setup.sessionOptions).toHaveLength(2);
    expect(setup.sessionOptions.map(option => option.root)).toEqual([root, root]);
    const stateDirs = setup.sessionOptions.map(option => option.stateDir);
    expect(new Set(stateDirs).size).toBe(2);
    for (const dir of stateDirs) {
      expect(dir.startsWith(path.join(setup.storage, 'state'))).toBe(true);
    }
    const hostKeys = setup.sessionOptions
      .map(option => (option.configStore as unknown as { hostKey: string }).hostKey)
      .sort();
    expect(hostKeys).toEqual(['local', 'vscode-remote://ssh-remote+dev']);
    expect(setup.sessions.every(session => !session.getState().trusted)).toBe(true);
    expect(await fs.readdir(root)).toEqual(['main.tex']);

    const pickProject = (name: string) => (items: any[]) => items.find(item => item.label === name);
    let warningCalls = 0;
    fake.state.warningHandler = () => {
      warningCalls++;
      return undefined;
    };
    fake.state.quickPickHandler = pickProject('localProj');
    await runCommand('texpane.toggleCompilation');
    expect(fake.state.quickPickCalls.at(-1).options.placeHolder).toBe(EN.selectProjectPlaceholder);
    expect(fake.state.messages.at(-1)?.args[0]).toBe(EN.enableCompilationConfirm(root));
    expect(fake.state.messages.at(-1)?.args[1]).toEqual({ modal: true });
    expect(fake.state.messages.at(-1)?.args[2]).toBe(EN.enableCompilationButton);
    expect(warningCalls).toBe(1);
    expect(setup.sessions.filter(session => session.getState().trusted)).toHaveLength(0);
    expect(memento.store.size).toBe(0);

    fake.state.warningHandler = () => EN.enableCompilationButton;
    await runCommand('texpane.toggleCompilation');
    await waitFor(() => setup.sessions.filter(session => session.getState().trusted).length === 1);
    const stored = { ...(memento.store.get(configStorageKey('local', root)) as object) };
    expect(stored).toMatchObject({ trusted: true, compileMode: 'on-save', engine: 'pdflatex' });
    expect([...memento.store.keys()]).toEqual([configStorageKey('local', root)]);
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'info',
      args: [EN.compilationEnabled('localProj')]
    });
    expect(await fs.readdir(root)).toEqual(['main.tex']);

    // Restart with the same extension storage: only the local host project stays enabled.
    await setup.controller.dispose();
    const restarted = await startHost({
      memento,
      folders: [
        { uri: localUri(root), name: 'localProj' },
        { uri: remoteUri('ssh-remote+dev', root), name: 'remoteProj' }
      ]
    });
    expect(restarted.sessions).toHaveLength(2);
    const trustedAfterRestart = restarted.sessions.filter(session => session.getState().trusted);
    expect(trustedAfterRestart).toHaveLength(1);
    expect(trustedAfterRestart[0]!.getState().projectName).toBe('shared');

    // Enable the remote project separately and disable the local one without a confirmation.
    fake.state.warningHandler = () => EN.enableCompilationButton;
    fake.state.quickPickHandler = pickProject('remoteProj');
    await runCommand('texpane.toggleCompilation');
    await waitFor(() => restarted.sessions.filter(session => session.getState().trusted).length === 2);
    expect(memento.store.size).toBe(2);
    expect((memento.store.get(configStorageKey('vscode-remote://ssh-remote+dev', root)) as any).trusted).toBe(
      true
    );

    const warningsBeforeDisable = fake.state.messages.filter((message: any) => message.kind === 'warning').length;
    fake.state.quickPickHandler = pickProject('localProj');
    await runCommand('texpane.toggleCompilation');
    await waitFor(() => restarted.sessions.filter(session => session.getState().trusted).length === 1);
    expect(fake.state.messages.filter((message: any) => message.kind === 'warning').length).toBe(
      warningsBeforeDisable
    );
    expect((memento.store.get(configStorageKey('local', root)) as any).trusted).toBe(false);
    expect((memento.store.get(configStorageKey('vscode-remote://ssh-remote+dev', root)) as any).trusted).toBe(
      true
    );
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'info',
      args: [EN.compilationDisabledNotice('localProj')]
    });
  });

  it('isolates nested roots during folder changes and automatic builds', async () => {
    const root = await makeProject('parent');
    const child = path.join(root, 'sub');
    await writeText(child, 'main.tex', MAIN_TEX);
    await setupFakeTexTools({ log: 'ok\n' });
    const memento = new FakeMemento();
    preStoreConfig(memento, 'local', root, { trusted: true, compileMode: 'on-save' });
    const setup = await startHost({
      memento,
      watch: true,
      externalDebounceMs: 180,
      folders: [{ uri: localUri(root) }, { uri: localUri(child) }]
    });
    const parent = setup.sessions.find(s => s.rootReal === root)!;
    const nested = setup.sessions.find(s => s.rootReal === child)!;
    expect(parent.getState().mainFile).toBeNull();
    await expect(parent.updateConfig({ main: 'sub/main.tex' })).rejects.toMatchObject({ code: 'not_allowed' });
    await writeText(child, 'main.tex', MAIN_TEX + '% disabled');
    await sleep(300);
    expect(nested.getState().compile.runCount).toBe(0);
    expect(parent.getState().compile.runCount).toBe(0);
    await writeText(root, 'parent.tex', MAIN_TEX);
    await waitFor(() => parent.getState().compile.runCount === 1 && !parent.getState().compile.running, 8000);
    await nested.updateConfig({ trusted: true, compileMode: 'manual' });
    await writeText(child, 'main.tex', MAIN_TEX + '% manual');
    await sleep(300);
    expect(nested.getState().compile.runCount).toBe(0);
    await nested.updateConfig({ compileMode: 'on-save' });
    await writeText(child, 'main.tex', MAIN_TEX + '% automatic');
    await waitFor(() => nested.getState().compile.runCount === 1 && !nested.getState().compile.running, 8000);
    expect(parent.getState().compile.runCount).toBe(1);
    const folders = fake.state.folders;
    fake.state.folders = folders.slice(0, 1);
    fireFolderChange();
    // The standalone folder disappears, but the nested document remains an independent
    // TeXPane project until a rescan shows that it no longer has a main document.
    await runCommand('texpane.refreshProjects');
    expect(parent.getState().sourceFiles).not.toContain('sub/main.tex');
    await writeText(child, 'main.tex', SECTION_TEX);
    await runCommand('texpane.refreshProjects');
    await waitFor(() => parent.getState().sourceFiles.includes('sub/main.tex'));
    fake.state.folders = folders;
    fireFolderChange();
    await waitFor(() => !parent.getState().sourceFiles.includes('sub/main.tex'));
  }, 20000);

  it('opens concurrent projects, picks the active project and isolates folder changes', async () => {
    const rootA = await makeProject('alpha');
    const rootB = await makeProject('beta');
    await writeText(rootA, 'main.tex', MAIN_TEX);
    await writeText(rootB, 'main.tex', MAIN_TEX);
    const rootC = await makeProject('gamma');
    await writeText(rootC, 'main.tex', MAIN_TEX);
    const memento = new FakeMemento();
    preStoreConfig(memento, 'local', rootA, { trusted: false });
    preStoreConfig(memento, 'local', rootB, { trusted: false });

    const setup = await startHost({
      memento,
      folders: [
        { uri: localUri(rootA), name: 'alpha' },
        { uri: localUri(rootB), name: 'beta' }
      ]
    });
    expect(setup.sessions.map(session => session.getState().projectRoot).sort()).toEqual([rootA, rootB].sort());
    const sessionA = () => setup.sessions.find(session => session.getState().projectRoot === rootA)!;
    const sessionB = () => setup.sessions.find(session => session.getState().projectRoot === rootB)!;
    const provider = fake.state.outlineRegistration.provider;
    expect(provider.getChildren().map((node: any) => node.kind)).toEqual(['project', 'project']);
    expect(
      provider
        .getChildren()
        .map((node: any) => node.name)
        .sort()
    ).toEqual(['alpha', 'beta']);

    // No active editor: the project picker selects which project a command changes.
    // Selecting a project happens before the engine pick: use a queue of quick-pick responses.
    const responses: Array<(items: any[]) => any> = [
      (items: any[]) => items.find(item => item.label === 'beta'),
      (items: any[]) => items.find(item => item.label === 'LuaLaTeX')
    ];
    fake.state.quickPickHandler = (items: any[]) => {
      const next = responses.shift();
      return next ? next(items) : undefined;
    };
    await runCommand('texpane.selectEngine');
    await waitFor(() => sessionB().getState().config.engine === 'lualatex');
    expect(sessionA().getState().config.engine).toBe('pdflatex');
    expect(fake.state.quickPickCalls.at(-1).options.placeHolder).toBe(EN.selectEnginePlaceholder);

    // Active editor wins over the picker.
    installDiskDocuments();
    const editorA = makeEditor(makeDoc(localUri(path.join(rootA, 'main.tex')), MAIN_TEX), 1);
    setVisibleEditors([editorA], editorA);
    fake.state.quickPickHandler = (items: any[]) => items.find(item => item.label === 'XeLaTeX');
    await runCommand('texpane.selectEngine');
    await waitFor(() => sessionA().getState().config.engine === 'xelatex');
    expect(sessionB().getState().config.engine).toBe('lualatex');

    // Preview is lazy and per project.
    await runCommand('texpane.openPreview');
    expect(setup.previews).toHaveLength(1);
    expect(setup.previews[0]!.session.getState().projectRoot).toBe(rootA);
    expect(setup.previews[0]!.showCalls).toBe(1);

    // Add a workspace folder.
    fake.state.folders = [...fake.state.folders, { uri: localUri(rootC), name: 'gamma', index: 2 }];
    fireFolderChange();
    await waitFor(() => setup.sessions.length === 3);
    const available = async () => {
      fake.state.quickPickHandler = () => undefined;
      await runCommand('texpane.selectProject');
      return fake.state.quickPickCalls
        .at(-1)
        .items.map((item: any) => item.label)
        .sort();
    };
    expect(await available()).toEqual(['alpha', 'beta', 'gamma']);
    expect(provider.getChildren().map((node: any) => node.node.title)).toEqual(['Intro']);

    // Removing a folder closes its session and disposes only that project's resources.
    const closeSpyB = vi.spyOn(sessionB(), 'close');
    fake.state.folders = fake.state.folders.filter((folder: any) => folder.name !== 'beta');
    fireFolderChange();
    await waitFor(() => closeSpyB.mock.calls.length === 1);
    expect(setup.previews[0]!.disposed).toBe(false);
    expect(await available()).toEqual(['alpha', 'gamma']);
    expect(provider.getChildren().map((node: any) => node.node.title)).toEqual(['Intro']);
  });

  it('reports a project open failure without breaking other folders', async () => {
    const root = await makeProject('broken');
    await writeText(root, 'main.tex', MAIN_TEX);
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'broken' }],
      openSession: async () => {
        throw new Error('boom');
      }
    });
    expect(setup.sessions).toHaveLength(0);
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.projectOpenFailed('broken')]
    });
    expect(fake.state.outlineRegistration.provider.getChildren()).toEqual([]);
  });
});

describe('selection commands', () => {
  it('selects main, engine and compile mode via localized quick picks', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await writeText(root, 'other.tex', SECOND_TEX);
    await writeText(root, 'sections/a.tex', SECTION_TEX);
    const memento = new FakeMemento();
    preStoreConfig(memento, 'local', root, { trusted: false });
    const setup = await startHost({
      memento,
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const session = setup.sessions[0]!;
    installDiskDocuments();
    const activeDoc = makeDoc(localUri(path.join(root, 'sections/a.tex')), SECTION_TEX);
    setVisibleEditors([makeEditor(activeDoc, 1, { line: 1, character: 2 })], undefined);
    fake.state.activeEditor = fake.state.visibleEditors[0];

    fake.state.quickPickHandler = (items: any[]) =>
      items.find(item => item.description === EN.currentFileDescription);
    await runCommand('texpane.selectMain');
    expect(fake.state.quickPickCalls.at(-1).options.placeHolder).toBe(EN.selectMainPlaceholder);
    expect(fake.state.quickPickCalls.at(-1).items.some((item: any) => item.label === 'main.tex')).toBe(true);
    await waitFor(() => session.getState().config.main === 'sections/a.tex');
    expect(session.getState().mainSource).toBe('pinned');

    fake.state.quickPickHandler = (items: any[]) => items.find(item => item.label === EN.autoDetectMain);
    await runCommand('texpane.selectMain');
    await waitFor(() => session.getState().config.main === null);
    expect(session.getState().mainSource).toBe('auto');

    fake.state.quickPickHandler = (items: any[]) => items.find(item => item.label === 'XeLaTeX');
    await runCommand('texpane.selectEngine');
    await waitFor(() => session.getState().config.engine === 'xelatex');
    expect(fake.state.quickPickCalls.at(-1).options.placeHolder).toBe(EN.selectEnginePlaceholder);

    fake.state.quickPickHandler = (items: any[]) => items.find(item => item.label === EN.compileModeManual);
    await runCommand('texpane.selectCompileMode');
    await waitFor(() => session.getState().config.compileMode === 'manual');
    expect(fake.state.quickPickCalls.at(-1).options.placeHolder).toBe(EN.selectCompileModePlaceholder);

    // Cancellation leaves the configuration untouched.
    fake.state.quickPickHandler = () => undefined;
    await runCommand('texpane.selectEngine');
    await runCommand('texpane.selectCompileMode');
    expect(session.getState().config.engine).toBe('xelatex');
    expect(session.getState().config.compileMode).toBe('manual');
    expect(fake.state.messages.filter((message: any) => message.kind === 'warning')).toHaveLength(0);
    expect(fake.state.messages.filter((message: any) => message.kind === 'error')).toHaveLength(0);
  });
});

describe('diagnostics', () => {
  it('maps diagnostics safely, resolves symlinks both ways and drops stale updates', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await writeText(root, 'sections/a.tex', SECTION_TEX);
    const outside = path.join(tmp, 'outside');
    await writeText(outside, 'secret.tex', 'secret\n');
    await fs.symlink(path.join(outside, 'secret.tex'), path.join(root, 'link.tex'));
    await fs.symlink(path.join(root, 'sections/a.tex'), path.join(root, 'inside-link.tex'));

    const collection = fake.api.languages.createDiagnosticCollection('texpane') as any;
    const diagnostics = new ProjectDiagnostics(collection);
    const folder = localUri(root);
    await diagnostics.update(
      'p1',
      root,
      folder,
      [
        {
          severity: 'error',
          message: 'Bad thing',
          file: 'sections/a.tex',
          line: 2,
          column: 3,
          source: 'latex'
        },
        { severity: 'warning', message: 'Warn', file: 'main.tex', line: null, column: null, source: 'latex' },
        {
          severity: 'error',
          message: 'Escape',
          file: '../outside/secret.tex',
          line: 1,
          column: 0,
          source: 'latex'
        },
        {
          severity: 'error',
          message: 'Symlink escape',
          file: 'link.tex',
          line: 1,
          column: 0,
          source: 'latex'
        },
        {
          severity: 'error',
          message: 'Missing',
          file: 'missing.tex',
          line: 1,
          column: 0,
          source: 'latex'
        },
        { severity: 'error', message: 'No file', file: null, line: 1, column: 0, source: 'texpane' }
      ],
      'main.tex'
    );

    const sectionKey = localUri(path.join(root, 'sections/a.tex')).toString();
    const mainKey = localUri(path.join(root, 'main.tex')).toString();
    expect([...collection.entries.keys()].sort()).toEqual([mainKey, sectionKey].sort());
    const sectionDiags = collection.entries.get(sectionKey)!;
    expect(sectionDiags).toHaveLength(1);
    expect(sectionDiags[0]).toMatchObject({
      message: 'Bad thing',
      severity: fake.api.DiagnosticSeverity.Error,
      source: 'TeXPane'
    });
    expect(sectionDiags[0]!.range).toMatchObject({
      startLine: 1,
      startCharacter: 3,
      endLine: 1,
      endCharacter: 4
    });
    const mainDiags = collection.entries.get(mainKey)!;
    expect(mainDiags.map((diag: any) => diag.message)).toEqual(['Warn', 'No file']);
    expect(mainDiags[0]).toMatchObject({
      severity: fake.api.DiagnosticSeverity.Warning,
      source: 'TeXPane'
    });
    expect(mainDiags[0]!.range).toMatchObject({
      startLine: 0,
      startCharacter: 0,
      endLine: 0,
      endCharacter: 1
    });
    // A symlink to an allowed file inside the project resolves to its canonical relative path.
    await diagnostics.update(
      'p1',
      root,
      folder,
      [{ severity: 'error', message: 'Alias', file: 'inside-link.tex', line: 1, column: 0, source: 'latex' }],
      'main.tex'
    );
    expect([...collection.entries.keys()]).toEqual([sectionKey]);
    expect(collection.entries.get(sectionKey)![0]!.message).toBe('Alias');

    // Remote SSH folder URIs preserve scheme and authority.
    const remoteFolder = remoteUri('ssh-remote+dev', root);
    const remoteCollection = fake.api.languages.createDiagnosticCollection('texpane-remote') as any;
    const remoteDiagnostics = new ProjectDiagnostics(remoteCollection);
    await remoteDiagnostics.update(
      'remote',
      root,
      remoteFolder,
      [{ severity: 'warning', message: 'Remote warn', file: 'main.tex', line: 1, column: 0, source: 'latex' }],
      null
    );
    expect([...remoteCollection.entries.keys()]).toEqual([`vscode-remote://ssh-remote+dev${root}/main.tex`]);
    remoteDiagnostics.dispose();

    // A clear that lands while an update is resolving wins over the stale result.
    diagnostics.clear('p1');
    expect(collection.entries.size).toBe(0);
    const pending = diagnostics.update(
      'p2',
      root,
      folder,
      [{ severity: 'error', message: 'Stale', file: 'main.tex', line: 1, column: 0, source: 'latex' }],
      'main.tex'
    );
    diagnostics.clear('p2');
    await pending;
    expect(collection.entries.size).toBe(0);

    diagnostics.dispose();
    expect(collection.disposed).toBe(true);
    expect(diagnosticRange(2, 3)).toEqual({
      startLine: 1,
      startColumn: 3,
      endLine: 1,
      endColumn: 4
    });
    expect(diagnosticRange(null, null)).toEqual({
      startLine: 0,
      startColumn: 0,
      endLine: 0,
      endColumn: 1
    });
  });

  it('shows clickable compile diagnostics and clears them when compilation is disabled', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await writeText(root, 'sections/a.tex', SECTION_TEX);
    await setupFakeTexTools({
      log: [
        "./main.tex:5: LaTeX Warning: Reference `x' undefined.",
        './sections/a.tex:2: Undefined control sequence.',
        ''
      ].join('\n')
    });
    const memento = new FakeMemento();
    preStoreConfig(memento, 'local', root, { trusted: true, compileMode: 'manual' });
    const setup = await startHost({
      memento,
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const session = setup.sessions[0]!;
    const collection = fake.state.diagnostics[0];

    await runCommand('texpane.compile');
    await waitFor(() => session.getState().compile.runCount === 1 && !session.getState().compile.running);
    expect(session.getState().compile.status).toBe('success');
    await waitFor(() => collection.entries.size === 2);
    installDiskDocuments();
    const panel = fake.state.trees.get('texpane.diagnostics');
    expect(panel.badge.value).toBe(2);
    const item = panel.provider.getChildren().find((row: any) => row.description === 'sections/a.tex:2');
    await runCommand(item.command.command, ...item.command.arguments);
    expect(fake.state.shownEditors.at(-1).selection.active.line).toBe(1);
    const sectionKey = localUri(path.join(root, 'sections/a.tex')).toString();
    const mainKey = localUri(path.join(root, 'main.tex')).toString();
    expect([...collection.entries.keys()].sort()).toEqual([mainKey, sectionKey].sort());
    expect(collection.entries.get(sectionKey)![0]).toMatchObject({
      severity: fake.api.DiagnosticSeverity.Error,
      source: 'TeXPane'
    });
    expect(collection.entries.get(sectionKey)![0]!.range.startLine).toBe(1);
    expect(collection.entries.get(mainKey)![0]).toMatchObject({
      severity: fake.api.DiagnosticSeverity.Warning,
      source: 'TeXPane'
    });
    expect(collection.entries.get(mainKey)![0]!.range.startLine).toBe(4);

    await runCommand('texpane.toggleCompilation');
    await waitFor(() => !session.getState().trusted);
    await waitFor(() => collection.entries.size === 0);
    expect(collection.calls.some((call: any) => call.op === 'delete')).toBe(true);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const NAV_TEX = '\\documentclass{article}\nHello world\n\nEnd';

describe('safe source navigation', () => {
  it('converts reverse-sync positions once, clamps bounds and rejects unsafe paths', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', NAV_TEX);
    installDiskDocuments();
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    await runCommand('texpane.openPreview');
    expect(setup.previews).toHaveLength(1);
    const preview = setup.previews[0]!;
    expect(preview.showCalls).toBe(1);

    await preview.onSource('main.tex', 2, null);
    expect(fake.state.openCalls).toHaveLength(1);
    expect(fake.state.openCalls[0].fsPath).toBe(path.join(root, 'main.tex'));
    expect(fake.state.showEditorCalls).toHaveLength(1);
    const firstOptions = fake.state.showEditorCalls[0].options;
    expect(firstOptions).toMatchObject({ preview: true, preserveFocus: false });
    expect(firstOptions.selection).toMatchObject({
      startLine: 1,
      startCharacter: 0,
      endLine: 1,
      endCharacter: 0
    });
    const firstEditor = fake.state.shownEditors[0];
    expect(firstEditor.selection.active).toEqual({ line: 1, character: 0 });
    expect(firstEditor.reveals).toHaveLength(1);
    expect(firstEditor.reveals[0].range).toMatchObject({
      startLine: 1,
      startCharacter: 0,
      endLine: 1,
      endCharacter: 0
    });
    expect(firstEditor.reveals[0].type).toBe(fake.api.TextEditorRevealType.InCenterIfOutsideViewport);

    const cases: Array<[number, number | null, number, number]> = [
      [2, 0, 1, 0],
      [1, 4, 0, 4],
      [2, 99, 1, 11],
      [99, 1, 3, 1],
      [0, 0, 0, 0],
      [2, -3, 1, 0]
    ];
    for (const [line, column, expectedLine, expectedCharacter] of cases) {
      const beforeOpen = fake.state.openCalls.length;
      const beforeShow = fake.state.showEditorCalls.length;
      await preview.onSource('main.tex', line, column);
      expect(fake.state.openCalls.length).toBe(beforeOpen + 1);
      expect(fake.state.showEditorCalls.length).toBe(beforeShow + 1);
      const editor = fake.state.shownEditors.at(-1);
      expect(editor.selection.active).toEqual({ line: expectedLine, character: expectedCharacter });
      expect(editor.reveals).toHaveLength(1);
      expect(fake.state.showEditorCalls.at(-1).options.selection).toMatchObject({
        startLine: expectedLine,
        startCharacter: expectedCharacter
      });
    }

    const outside = path.join(tmp, 'outside');
    await writeText(outside, 'secret.tex', 'secret\n');
    await fs.symlink(path.join(outside, 'secret.tex'), path.join(root, 'link.tex'));
    const openBeforeBad = fake.state.openCalls.length;
    const showBeforeBad = fake.state.showEditorCalls.length;
    const errorsBefore = fake.state.messages.filter((message: any) => message.kind === 'error').length;
    for (const bad of [
      '../outside/secret.tex',
      'sub/../../outside.tex',
      '/etc/passwd.tex',
      'notes.txt',
      '.git/config.tex',
      'main\\tex',
      'link.tex',
      '',
      '.tex'
    ]) {
      await preview.onSource(bad, 1, 0);
    }
    expect(fake.state.openCalls.length).toBe(openBeforeBad);
    expect(fake.state.showEditorCalls.length).toBe(showBeforeBad);
    expect(fake.state.messages.filter((message: any) => message.kind === 'error').length).toBe(errorsBefore);

    await preview.onSource('missing.tex', 1, 0);
    expect(fake.state.openCalls.length).toBe(openBeforeBad);
    expect(fake.state.showEditorCalls.length).toBe(showBeforeBad);
    await waitFor(() =>
      fake.state.messages.some(
        (message: any) => message.kind === 'error' && message.args[0] === EN.couldNotOpenSource
      )
    );

    // A newer reverse-sync supersedes an in-flight older one.
    const gate = deferred<any>();
    let openCount = 0;
    fake.state.openHandler = async (uri: any) => {
      openCount++;
      if (openCount === 1) return await gate.promise;
      return makeDoc(uri, NAV_TEX);
    };
    const stale = preview.onSource('main.tex', 2, 4);
    await waitFor(() => openCount === 1);
    await preview.onSource('main.tex', 1, 2);
    const showsAfterFresh = fake.state.showEditorCalls.length;
    gate.resolve(makeDoc(localUri(path.join(root, 'main.tex')), NAV_TEX));
    await stale;
    expect(fake.state.showEditorCalls.length).toBe(showsAfterFresh);
    expect(fake.state.shownEditors.at(-1).selection.active).toEqual({ line: 0, character: 2 });
  });

  it('does not open source after the project is disposed mid-request', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', NAV_TEX);
    installDiskDocuments();
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    await runCommand('texpane.openPreview');
    const preview = setup.previews[0]!;
    const gate = deferred<any>();
    let opened = 0;
    fake.state.openHandler = async () => {
      opened++;
      return await gate.promise;
    };
    const pending = preview.onSource('main.tex', 2, 4);
    await waitFor(() => opened === 1);
    await setup.controller.dispose();
    expect(preview.disposed).toBe(true);
    gate.resolve(makeDoc(localUri(path.join(root, 'main.tex')), NAV_TEX));
    await pending;
    expect(fake.state.showEditorCalls).toHaveLength(0);
    expect(fake.state.commands.size).toBe(0);
  });

  it('preserves Remote SSH scheme and authority when revealing source', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'section.tex', SECTION_TEX);
    installDiskDocuments();
    const setup = await startHost({
      folders: [{ uri: remoteUri('ssh-remote+dev', root), name: 'remoteProj' }]
    });
    await runCommand('texpane.openPreview');
    const preview = setup.previews[0]!;
    await preview.onSource('section.tex', 2, 3);
    expect(fake.state.openCalls).toHaveLength(1);
    const uri = fake.state.openCalls[0];
    expect(uri.scheme).toBe('vscode-remote');
    expect(uri.authority).toBe('ssh-remote+dev');
    expect(uri.path).toBe(`${root}/section.tex`);
    expect(uri.toString()).toBe(`vscode-remote://ssh-remote+dev${root}/section.tex`);
    expect(fake.state.showEditorCalls[0].options.selection).toMatchObject({
      startLine: 1,
      startCharacter: 3
    });
    expect(fake.state.shownEditors[0].selection.active).toEqual({ line: 1, character: 3 });
  });

  it('reveals in the visible source group instead of a background tab in the PDF group', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await writeText(root, 'sections/a.tex', SECTION_TEX);
    installDiskDocuments();
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    await runCommand('texpane.openPreview');
    const preview = setup.previews[0]!;
    const mainUri = localUri(path.join(root, 'main.tex'));
    const sectionUri = localUri(path.join(root, 'sections/a.tex'));
    const mainEditor = makeEditor(makeDoc(mainUri, MAIN_TEX), 1);
    setVisibleEditors([mainEditor], undefined);
    fake.state.tabGroups = {
      all: [
        {
          viewColumn: 1,
          isActive: false,
          activeTab: { input: { uri: mainUri } },
          tabs: [{ input: { uri: mainUri } }]
        },
        {
          viewColumn: 2,
          isActive: true,
          activeTab: { input: { viewType: 'texpane.preview' } },
          tabs: [{ input: { viewType: 'texpane.preview' } }, { input: { uri: sectionUri } }]
        }
      ]
    };
    await preview.onSource('sections/a.tex', 2, 3);
    expect(fake.state.showEditorCalls.at(-1).options.viewColumn).toBe(1);
    expect(fake.state.shownEditors.at(-1).selection.active).toEqual({ line: 1, character: 3 });

    // Even when no source is visible right now, the remembered source group wins over the
    // background tab in the preview group.
    setVisibleEditors([], undefined);
    await preview.onSource('sections/a.tex', 1, 0);
    expect(fake.state.showEditorCalls.at(-1).options.viewColumn).toBe(1);
  });

  it('keeps the preview beside the source for outline navigation from PDF focus', async () => {
    const root = await makeProject('proj');
    await writeText(
      root,
      'main.tex',
      '\\documentclass{article}\n\\begin{document}\n\\input{sections/a.tex}\n\\end{document}\n'
    );
    await writeText(root, 'sections/a.tex', '\\section{Part}\nBody\n');
    installDiskDocuments();
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const provider = fake.state.outlineRegistration.provider;
    const sections = provider.getChildren();
    expect(sections.length).toBeGreaterThan(0);
    const sectionItem = provider.getTreeItem(sections[0]);
    expect(sectionItem.command).toMatchObject({ command: OUTLINE_OPEN_COMMAND });
    const target = sectionItem.command.arguments[0];
    expect(target).toMatchObject({ file: 'sections/a.tex', line: 1 });

    await runCommand('texpane.openPreview');
    const preview = setup.previews[0]!;
    const mainUri = localUri(path.join(root, 'main.tex'));
    const mainEditor = makeEditor(makeDoc(mainUri, MAIN_TEX), 1);
    setVisibleEditors([mainEditor], mainEditor);
    // Source tab closes and the PDF preview becomes the active group.
    setVisibleEditors([], undefined);
    fake.state.tabGroups = {
      all: [
        {
          viewColumn: 2,
          isActive: true,
          activeTab: { input: { viewType: 'texpane.preview' } },
          tabs: [{ input: { viewType: 'texpane.preview' } }]
        }
      ]
    };
    await runCommand(OUTLINE_OPEN_COMMAND, target);
    expect(fake.state.openCalls.at(-1).fsPath).toBe(path.join(root, 'sections/a.tex'));
    expect(fake.state.showEditorCalls.at(-1).options.viewColumn).toBe(1);
    expect(fake.state.showEditorCalls.at(-1).options.selection).toMatchObject({
      startLine: 0,
      startCharacter: 0
    });
    expect(preview.showCalls).toBe(1);
    expect(preview.disposed).toBe(false);
  });

  it('opens beside the preview when it is the only group', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', NAV_TEX);
    installDiskDocuments();
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    await runCommand('texpane.openPreview');
    const preview = setup.previews[0]!;
    fake.state.tabGroups = {
      all: [
        {
          viewColumn: 1,
          isActive: true,
          activeTab: { input: { viewType: 'texpane.preview' } },
          tabs: [{ input: { viewType: 'texpane.preview' } }]
        }
      ]
    };
    setVisibleEditors([], undefined);
    await preview.onSource('main.tex', 2, 0);
    expect(fake.state.showEditorCalls.at(-1).options.viewColumn).toBe(2);
  });

  it('isolates source columns between concurrent multi-root projects', async () => {
    const rootA = await makeProject('alpha');
    const rootB = await makeProject('beta');
    await writeText(rootA, 'main.tex', MAIN_TEX);
    await writeText(rootB, 'main.tex', MAIN_TEX);
    await writeText(rootA, 'sections/a.tex', SECTION_TEX);
    await writeText(rootB, 'sections/b.tex', SECTION_TEX);
    installDiskDocuments();
    const setup = await startHost({
      folders: [
        { uri: localUri(rootA), name: 'alpha' },
        { uri: localUri(rootB), name: 'beta' }
      ]
    });
    const docA = makeDoc(localUri(path.join(rootA, 'main.tex')), MAIN_TEX);
    const docB = makeDoc(localUri(path.join(rootB, 'main.tex')), MAIN_TEX);
    const editorA = makeEditor(docA, 1);
    const editorB = makeEditor(docB, 3);
    setVisibleEditors([editorA], editorA);
    await runCommand('texpane.openPreview');
    setVisibleEditors([editorB], editorB);
    await runCommand('texpane.openPreview');
    expect(setup.previews).toHaveLength(2);
    const previewA = setup.previews.find(preview => preview.session.getState().projectRoot === rootA)!;
    const previewB = setup.previews.find(preview => preview.session.getState().projectRoot === rootB)!;
    expect(previewA).toBeDefined();
    expect(previewB).toBeDefined();

    setVisibleEditors([editorA, editorB], undefined);
    fake.state.tabGroups = {
      all: [
        {
          viewColumn: 4,
          isActive: true,
          activeTab: { input: { viewType: 'texpane.preview' } },
          tabs: [{ input: { viewType: 'texpane.preview' } }]
        }
      ]
    };
    await previewB.onSource('main.tex', 2, 0);
    expect(fake.state.showEditorCalls.at(-1).options.viewColumn).toBe(3);
    await previewA.onSource('main.tex', 2, 0);
    expect(fake.state.showEditorCalls.at(-1).options.viewColumn).toBe(1);

    // A new file in a project uses that project's visible source group.
    await previewB.onSource('sections/b.tex', 2, 1);
    expect(fake.state.showEditorCalls.at(-1).options.viewColumn).toBe(3);
    await previewA.onSource('sections/a.tex', 2, 1);
    expect(fake.state.showEditorCalls.at(-1).options.viewColumn).toBe(1);
  });
});

describe('forward SyncTeX', () => {
  it('calls forward directly with one-based lines and unchanged zero-based columns', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await writeText(root, 'sections/a.tex', SECTION_TEX);
    installDiskDocuments();
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    expect(setup.previews).toHaveLength(0); // no automatic jump on editor changes
    const mainDoc = makeDoc(localUri(path.join(root, 'main.tex')), MAIN_TEX);
    const mainEditor = makeEditor(mainDoc, 1, { line: 2, character: 5 });
    setVisibleEditors([mainEditor], mainEditor);
    expect(setup.previews).toHaveLength(0);

    await runCommand('texpane.forwardSync');
    expect(setup.previews).toHaveLength(1);
    const preview = setup.previews[0]!;
    expect(preview.showCalls).toBe(0);
    expect(preview.forwardCalls).toEqual([{ file: 'main.tex', line: 3, column: 5 }]);

    mainEditor.selection = { active: { line: 0, character: 0 } };
    await runCommand('texpane.forwardSync');
    expect(preview.forwardCalls.at(-1)).toEqual({ file: 'main.tex', line: 1, column: 0 });
    expect(preview.showCalls).toBe(0);

    const sectionDoc = makeDoc(localUri(path.join(root, 'sections/a.tex')), SECTION_TEX);
    const sectionEditor = makeEditor(sectionDoc, 1, { line: 1, character: 2 });
    setVisibleEditors([sectionEditor], sectionEditor);
    await runCommand('texpane.forwardSync');
    expect(preview.forwardCalls.at(-1)).toEqual({
      file: 'sections/a.tex',
      line: 2,
      column: 2
    });
    expect(preview.forwardCalls).toHaveLength(3);
  });

  it('rejects dirty documents, wrong files and unsafe paths', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await writeText(root, 'refs.bib', '@article{x}\n');
    await writeText(root, 'notes.txt', 'notes\n');
    const outside = path.join(tmp, 'outside');
    await writeText(outside, 'secret.tex', 'secret\n');
    await fs.symlink(path.join(outside, 'secret.tex'), path.join(root, 'link.tex'));
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const dirtyDoc = makeDoc(localUri(path.join(root, 'main.tex')), MAIN_TEX, true);
    const dirtyEditor = makeEditor(dirtyDoc, 1, { line: 1, character: 0 });
    setVisibleEditors([dirtyEditor], dirtyEditor);
    await runCommand('texpane.forwardSync');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.saveBeforeForward]
    });
    expect(setup.previews).toHaveLength(0);

    const bibDoc = makeDoc(localUri(path.join(root, 'refs.bib')), '@article{x}\n', false, 'bibtex');
    const bibEditor = makeEditor(bibDoc, 1);
    setVisibleEditors([bibEditor], bibEditor);
    await runCommand('texpane.forwardSync');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.fileNotInProject]
    });

    const linkDoc = makeDoc(localUri(path.join(root, 'link.tex')), 'secret\n');
    const linkEditor = makeEditor(linkDoc, 1);
    setVisibleEditors([linkEditor], linkEditor);
    await runCommand('texpane.forwardSync');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.fileNotInProject]
    });

    const outsideDoc = makeDoc(localUri(path.join(outside, 'secret.tex')), 'secret\n');
    const outsideEditor = makeEditor(outsideDoc, 1);
    setVisibleEditors([outsideEditor], outsideEditor);
    await runCommand('texpane.forwardSync');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.fileNotInProject]
    });

    setVisibleEditors([], undefined);
    await runCommand('texpane.forwardSync');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.openTexFileFirst]
    });
    expect(setup.previews).toHaveLength(0);
  });

  it('forwards Remote SSH documents and maps preview errors without leaking details', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    const setup = await startHost({
      folders: [{ uri: remoteUri('ssh-remote+dev', root), name: 'remoteProj' }]
    });
    const doc = makeDoc(remoteUri('ssh-remote+dev', path.join(root, 'main.tex')), MAIN_TEX);
    const editor = makeEditor(doc, 1, { line: 3, character: 4 });
    setVisibleEditors([editor], editor);
    await runCommand('texpane.forwardSync');
    expect(setup.previews).toHaveLength(1);
    const preview = setup.previews[0]!;
    expect(preview.forwardCalls).toEqual([{ file: 'main.tex', line: 4, column: 4 }]);

    setup.previewConfig.forwardError = Object.assign(new Error('secret path /tmp/x'), {
      code: 'sync_unavailable'
    });
    await runCommand('texpane.forwardSync');
    await waitFor(() =>
      fake.state.messages.some(
        (message: any) => message.kind === 'error' && message.args[0] === EN.syncUnavailable
      )
    );
    expect(fake.state.messages.some((message: any) => String(message.args[0]).includes('secret'))).toBe(false);

    setup.previewConfig.forwardError = new Error('raw failure detail');
    await runCommand('texpane.forwardSync');
    await waitFor(() =>
      fake.state.messages.some((message: any) => message.kind === 'error' && message.args[0] === EN.actionFailed)
    );
    expect(fake.state.messages.some((message: any) => String(message.args[0]).includes('raw failure'))).toBe(
      false
    );
  });

  it('refuses forward SyncTeX in an untrusted workspace before touching previews', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    const setup = await startHost({
      trusted: false,
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const doc = makeDoc(localUri(path.join(root, 'main.tex')), MAIN_TEX);
    const editor = makeEditor(doc, 1, { line: 1, character: 0 });
    fake.state.activeEditor = editor;
    await runCommand('texpane.forwardSync');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.trustRequired]
    });
    expect(setup.previews).toHaveLength(0);
  });
});

describe('native TeXPane sidebar', () => {
  const view = (name: string) => fake.state.trees.get('texpane.' + name);
  const rows = (name = 'project') => view(name).provider.getChildren();
  const find = (name: string, id: string) => rows(name).find((item: any) => item.id === id);
  const click = (item: any) => runCommand(item.command.command, ...(item.command.arguments ?? []));

  it('shows consent first, restores a cancelled checkbox and keeps editor actions out of settings', async () => {
    const root = await makeProject('repo');
    const project = path.join(root, 'examples', 'texpane');
    await writeText(project, 'main.tex', MAIN_TEX);
    await setupFakeTexTools();
    const setup = await startHost({ folders: [{ uri: localUri(root) }] });
    const session = setup.sessions[0]!;
    expect(session.rootReal).toBe(project);
    expect(view('project').description).toBe('examples/texpane');
    const ids = () => rows().map((item: any) => item.id);
    expect(ids()).toEqual(['toggle', 'main', 'engine', 'mode']);
    expect(find('project', 'main')).toMatchObject({
      label: 'main.tex',
      description: EN.sidebar.mainFile,
      contextValue: 'texpane.main'
    });
    expect(find('project', 'mode')).toMatchObject({
      label: EN.compileModeOnSave,
      description: EN.sidebar.compileMode
    });
    const toggle = () => find('project', 'toggle');
    const original = toggle();
    expect(original).toMatchObject({ label: EN.enableCompilationButton, checkboxState: 0 });
    view('project').check(original, 1);
    await waitFor(() => toggle() !== original);
    expect(fake.state.messages.at(-1).args[0]).toBe(EN.enableCompilationConfirm(project));
    expect(session.getState().trusted).toBe(false);
    expect(toggle().checkboxState).toBe(0);
    fake.state.warningHandler = () => EN.enableCompilationButton;
    view('project').check(toggle(), 1);
    await waitFor(() => session.getState().trusted);
    expect(toggle()).toMatchObject({ label: EN.enableCompilationButton, checkboxState: 1 });
    expect(ids()).toEqual(['toggle', 'main', 'engine', 'mode']);
    expect(setup.previews).toEqual([]);
    view('project').check(toggle(), 0);
    await waitFor(() => !session.getState().trusted);
    expect(toggle().checkboxState).toBe(0);
    expect(view('diagnostics').badge).toBeUndefined();
    await setup.controller.dispose();
    expect([...fake.state.trees.values()].every((v: any) => v.disposed)).toBe(true);
    expect(fake.state.selectionListeners).toHaveLength(0);
    expect(fake.state.changeListeners).toHaveLength(0);
  });

  it('shows the PDF locator only for visible sources of authorized projects with SyncTeX data', async () => {
    const a = await makeProject('sync-ready');
    const b = await makeProject('other-project');
    await writeText(a, 'main.tex', MAIN_TEX);
    await writeText(b, 'main.tex', SECOND_TEX);
    await setupFakeTexTools();
    const left = makeEditor(makeDoc(localUri(path.join(a, 'main.tex')), MAIN_TEX), 1);
    const right = makeEditor(makeDoc(localUri(path.join(b, 'main.tex')), SECOND_TEX), 2);
    const memento = new FakeMemento();
    preStoreConfig(memento, 'local', a, { trusted: true, compileMode: 'manual' });
    setVisibleEditors([left, right], left);
    const context = fake.api.commands.executeCommand;
    context.mockClear();
    const setup = await startHost({ memento, folders: [{ uri: localUri(a) }, { uri: localUri(b) }] });
    const readyPaths = () => context.mock.calls.filter(call => call[1] === 'texpane.synctexSources').at(-1)?.[2];
    expect(readyPaths()).toEqual([]);
    const session = setup.sessions.find(s => s.rootReal === a)!;
    session.enqueueCompile('manual');
    await session.whenIdle();
    expect(readyPaths()).toEqual([left.document.uri.fsPath]);
    setVisibleEditors([right], right);
    expect(readyPaths()).toEqual([]);
    setVisibleEditors([left, right], right);
    expect(readyPaths()).toEqual([left.document.uri.fsPath]);
    await session.updateConfig({ trusted: false });
    expect(readyPaths()).toEqual([]);
  });

  it('targets the clicked editor group even when another project is active', async () => {
    const a = await makeProject('editor-a');
    const b = await makeProject('editor-b');
    await writeText(a, 'main.tex', MAIN_TEX);
    await writeText(b, 'other.tex', SECOND_TEX);
    const left = makeEditor(makeDoc(localUri(path.join(a, 'main.tex')), MAIN_TEX), 1);
    const right = makeEditor(makeDoc(localUri(path.join(b, 'other.tex')), SECOND_TEX), 2, {
      line: 2,
      character: 3
    });
    setVisibleEditors([left, right], left);
    const setup = await startHost({ folders: [{ uri: localUri(a) }, { uri: localUri(b) }] });
    await runCommand('texpane.openPreview', right.document.uri);
    expect(setup.previews[0]?.session.rootReal).toBe(b);
    await runCommand('texpane.forwardSync', right.document.uri);
    expect(setup.previews[0]?.forwardCalls).toEqual([{ file: 'other.tex', line: 3, column: 3 }]);
    await runCommand('texpane.openPreview', localUri(path.join(tmp, 'outside.tex')));
    expect(setup.previews).toHaveLength(1);
    expect(fake.state.messages.at(-1).args[0]).toBe(EN.fileNotInProject);
  });

  it('selects sibling documents without sharing consent or executing stale tree actions', async () => {
    const root = await makeProject('papers');
    await writeText(root, 'one/main.tex', MAIN_TEX);
    await writeText(root, 'two/main.tex', SECOND_TEX);
    const editor = makeEditor(makeDoc(localUri(path.join(root, 'two/main.tex')), SECOND_TEX));
    setVisibleEditors([editor], editor);
    const setup = await startHost({ folders: [{ uri: localUri(root) }] });
    expect(setup.sessions).toHaveLength(1);
    const old = setup.sessions[0]!;
    expect(old.rootReal).toBe(path.join(root, 'two'));
    const closed = vi.spyOn(old, 'close');
    const stale = find('project', 'toggle');
    expect(fake.api.commands.executeCommand).toHaveBeenCalledWith('setContext', 'texpane.multipleProjects', true);
    fake.state.quickPickHandler = (items: any[]) => items.find(item => item.label === 'one');
    await runCommand('texpane.selectProject');
    expect(closed).toHaveBeenCalledTimes(1);
    expect(setup.sessions[1]?.rootReal).toBe(path.join(root, 'one'));
    expect(view('project').description).toBe('one');
    view('project').check(stale, 1);
    expect(fake.state.messages).toEqual([]);
    expect(setup.sessions[1]?.getState().trusted).toBe(false);
    expect(fake.state.outlineRegistration.provider.getChildren()[0].node.title).toBe('Intro');
    fake.state.quickPickHandler = (items: any[]) => items.find(item => item.value === 'xelatex');
    const before = find('project', 'engine');
    await runCommand('texpane.selectEngine', before);
    expect(find('project', 'engine').label).toBe('XeLaTeX');
    setVisibleEditors([editor], editor);
    await waitFor(() => view('project').description === 'two');
    await runCommand('texpane.selectEngine', before);
    expect(find('project', 'engine').label).toBe('pdfLaTeX');
    await click(find('project', 'engine'));
    expect(find('project', 'engine').label).toBe('XeLaTeX');
  });

  it('counts lazily, reuses the report, and only reads selected text with selection scope visible', async () => {
    const root = await makeProject('words');
    await writeText(root, 'main.tex', MAIN_TEX);
    const counter = vi.spyOn(ProjectWordCounter.prototype, 'count');
    const setup = await startHost({ folders: [{ uri: localUri(root) }] });
    const editor = makeEditor(makeDoc(localUri(path.join(root, 'main.tex')), MAIN_TEX));
    editor.selection = new fake.api.Selection(3, 0, 3, 8);
    editor.document.offsetAt = (p: any) => p.character;
    editor.document.getText = vi.fn(() => 'One two 中文');
    setVisibleEditors([editor], editor);
    const words = view('wordCountView');
    expect(counter).not.toHaveBeenCalled();
    words.setVisible(true);
    await waitFor(() => !!find('wordCountView', 'en'));
    const categories = find('wordCountView', 'categories');
    expect(categories.collapsibleState).toBe(fake.api.TreeItemCollapsibleState.Collapsed);
    expect(words.provider.getChildren(categories).some((r: any) => r.label === EN.categoryLabels.body)).toBe(true);
    const section = words.provider.getChildren(find('wordCountView', 'sections'))[0];
    expect(section.command.arguments[0]).toMatchObject({ file: 'main.tex', line: 3 });
    fake.state.quickPickHandler = (items: any[]) => items.filter(i => i.value === 'headings');
    await runCommand('texpane.selectWordCategories');
    expect(find('wordCountView', 'en').description).toBe('1');
    fake.state.quickPickHandler = (items: any[]) => items.filter(i => i.value === 'body');
    await runCommand('texpane.selectWordCategories');
    words.setVisible(false);
    expect(words.description).toContain('words');
    words.setVisible(true);
    expect(words.description).toBeUndefined();
    await setup.sessions[0]!.updateConfig({ engine: 'lualatex' });
    await sleep(390);
    expect(counter).toHaveBeenCalledTimes(1);
    fake.state.quickPickHandler = (items: any[]) => items.find(i => i.value === 'file');
    await click(find('wordCountView', 'scope'));
    await waitFor(() => !!find('wordCountView', 'en'));
    expect(counter).toHaveBeenLastCalledWith('main.tex', false);
    expect(editor.document.getText).not.toHaveBeenCalled();
    words.setVisible(false);
    fake.state.quickPickHandler = (items: any[]) => items.find(i => i.value === 'selection');
    await runCommand('texpane.selectWordScope');
    expect(editor.document.getText).not.toHaveBeenCalled();
    words.setVisible(true);
    await waitFor(() => find('wordCountView', 'en')?.description === '2');
    expect(find('wordCountView', 'zh').description).toBe('2');
    editor.selection = new fake.api.Selection(3, 0, 3, 0);
    for (const listener of fake.state.selectionListeners) listener({ textEditor: editor });
    await waitFor(() => find('wordCountView', 'message')?.label === EN.sidebar.noSelection);
    expect(editor.document.getText).toHaveBeenCalledTimes(1);
    expect(counter).toHaveBeenCalledTimes(2);
  });
});

describe('word counts', () => {
  it('shows project word counts with details in the output channel', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await writeText(root, 'sections/a.tex', SECTION_TEX);
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const session = setup.sessions[0]!;
    const report = await new ProjectWordCounter(session).count();
    const tally = tallyStats(report.stats, EN);
    const expectedSummary = EN.wordCountSummary(tally.en, tally.zh);
    fake.state.infoHandler = () => EN.showDetails;

    await runCommand('texpane.wordCount');
    expect(fake.state.quickPickCalls).toHaveLength(0);
    const info = fake.state.messages.find((message: any) => message.kind === 'info')!;
    expect(info.args).toEqual([EN.wordCountSummaryInfo(expectedSummary), EN.showDetails]);
    const output = fake.state.outputChannels[0];
    const text = output.lines.join('\n');
    expect(text).toContain(EN.wordCountHeader('proj', EN.scopeProject));
    expect(text).toContain(EN.categoryLabels.body);
    expect(text).toContain(EN.countedSavedContent);
    expect(output.shown).toEqual([true]);
  });

  it('counts only the current file when chosen and supports cancellation', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await writeText(root, 'sections/a.tex', SECTION_TEX);
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const session = setup.sessions[0]!;
    installDiskDocuments();
    const sectionDoc = makeDoc(localUri(path.join(root, 'sections/a.tex')), SECTION_TEX);
    const sectionEditor = makeEditor(sectionDoc, 1);
    setVisibleEditors([sectionEditor], sectionEditor);

    fake.state.quickPickHandler = (items: any[]) => items.find(item => item.value === 'file');
    await runCommand('texpane.wordCount');
    expect(fake.state.quickPickCalls.at(-1).options.placeHolder).toBe(EN.wordCountScopePlaceholder);
    expect(fake.state.quickPickCalls.at(-1).items.map((item: any) => item.label)).toEqual([
      EN.scopeProject,
      EN.scopeFile
    ]);
    const fileReport = await new ProjectWordCounter(session).count('sections/a.tex');
    const fileTally = tallyStats(fileReport.stats, EN);
    const info = fake.state.messages.filter((message: any) => message.kind === 'info').at(-1)!;
    expect(info.args[0]).toBe(EN.wordCountSummaryInfo(EN.wordCountSummary(fileTally.en, fileTally.zh)));
    expect(fake.state.outputChannels[0].lines.join('\n')).not.toContain(
      EN.wordCountHeader('proj', `${EN.scopeFile}: sections/a.tex`)
    );

    const infoCount = fake.state.messages.filter((message: any) => message.kind === 'info').length;
    fake.state.quickPickHandler = () => undefined;
    await runCommand('texpane.wordCount');
    expect(fake.state.messages.filter((message: any) => message.kind === 'info')).toHaveLength(infoCount);
  });

  it('uses Chinese UI when the editor language is Simplified Chinese', async () => {
    const root = await makeProject('projZh');
    await writeText(root, 'main.tex', MAIN_TEX);
    const setup = await startHost({
      language: 'zh-CN',
      folders: [{ uri: localUri(root), name: 'projZh' }]
    });
    const report = await new ProjectWordCounter(setup.sessions[0]!).count();
    const tally = tallyStats(report.stats, ZH);
    fake.state.infoHandler = () => ZH.showDetails;
    await runCommand('texpane.wordCount');
    const info = fake.state.messages.filter((message: any) => message.kind === 'info').at(-1)!;
    expect(info.args[0]).toBe(ZH.wordCountSummaryInfo(ZH.wordCountSummary(tally.en, tally.zh)));
    expect(info.args[1]).toBe(ZH.showDetails);
    const text = fake.state.outputChannels[0].lines.join('\n');
    expect(text).toContain(ZH.wordCountHeader('projZh', ZH.scopeProject));
    expect(text).toContain(ZH.categoryLabels.body);
    expect(text).toContain(ZH.countedSavedContent);
  });

  it('explains when there is no main document to count', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'notes.txt', 'just notes\n');
    await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    await runCommand('texpane.wordCount');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.noMain]
    });
    expect(fake.state.outputChannels[0].lines).toHaveLength(0);
  });
});

describe('compilation and save events', () => {
  it('compiles once per real save and ignores duplicate save events', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await setupFakeTexTools({ log: 'ok\n' });
    const memento = new FakeMemento();
    preStoreConfig(memento, 'local', root, { trusted: true, compileMode: 'on-save' });
    const setup = await startHost({
      memento,
      watch: true,
      externalDebounceMs: 60,
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const session = setup.sessions[0]!;
    expect(session.getState().compile.runCount).toBe(0);

    const savedContent = `${MAIN_TEX}\n% saved change\n`;
    await writeText(root, 'main.tex', savedContent);
    const doc = makeDoc(localUri(path.join(root, 'main.tex')), savedContent);
    for (const listener of [...fake.state.saveListeners]) listener(doc);
    await waitFor(() => session.getState().compile.runCount === 1 && !session.getState().compile.running, 8000);
    expect(session.getState().compile.status).toBe('success');
    await sleep(300);
    expect(session.getState().compile.runCount).toBe(1);

    // A duplicate save of identical content must not trigger another build.
    await writeText(root, 'main.tex', savedContent);
    for (const listener of [...fake.state.saveListeners]) listener(doc);
    await sleep(450);
    expect(session.getState().compile.runCount).toBe(1);
  }, 20000);

  it('manual mode ignores saves and compiles only on an explicit command', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await setupFakeTexTools({ log: 'ok\n' });
    const memento = new FakeMemento();
    preStoreConfig(memento, 'local', root, { trusted: true, compileMode: 'manual' });
    const setup = await startHost({
      memento,
      watch: true,
      externalDebounceMs: 60,
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const session = setup.sessions[0]!;
    const savedContent = `${MAIN_TEX}\n% manual edit\n`;
    await writeText(root, 'main.tex', savedContent);
    const doc = makeDoc(localUri(path.join(root, 'main.tex')), savedContent);
    for (const listener of [...fake.state.saveListeners]) listener(doc);
    await sleep(400);
    expect(session.getState().compile.runCount).toBe(0);

    await runCommand('texpane.compile');
    await waitFor(() => session.getState().compile.runCount === 1 && !session.getState().compile.running);
    expect(session.getState().compile.status).toBe('success');
  }, 20000);

  it('refuses compilation until consent is enabled', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    await runCommand('texpane.compile');
    expect(fake.state.messages.at(-1)).toMatchObject({
      kind: 'warning',
      args: [EN.compilationDisabled]
    });
    expect(setup.sessions[0]!.getState().compile.runCount).toBe(0);
  });

  it('reports a missing main document when compiling', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'notes.txt', 'no tex here\n');
    const memento = new FakeMemento();
    preStoreConfig(memento, 'local', root, { trusted: true, compileMode: 'manual' });
    await startHost({
      memento,
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    await runCommand('texpane.compile');
    await waitFor(() =>
      fake.state.messages.some((message: any) => message.kind === 'error' && message.args[0] === EN.noMain)
    );
    expect(fake.state.diagnostics[0].entries.size).toBe(0);
  });

  it('stops a running compilation', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    await setupFakeTexTools({ sleepSeconds: 5, log: 'ok\n' });
    const memento = new FakeMemento();
    preStoreConfig(memento, 'local', root, { trusted: true, compileMode: 'manual' });
    const setup = await startHost({
      memento,
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const session = setup.sessions[0]!;
    await runCommand('texpane.compile');
    await waitFor(() => session.getState().compile.running === true);
    await runCommand('texpane.stop');
    await waitFor(() => session.getState().compile.running === false, 8000);
    expect(session.getState().compile.status).toBe('stopped');
  }, 15000);
});

describe('extension lifecycle', () => {
  it('activates all public commands and cleans up on deactivate', async () => {
    const storage = path.join(tmp, 'extstorage');
    await fs.mkdir(storage, { recursive: true });
    const memento = new FakeMemento();
    const context = {
      extensionUri: localUri(path.join(tmp, 'extension')),
      globalStorageUri: localUri(storage),
      globalState: memento,
      subscriptions: [] as Array<{ dispose(): unknown }>
    };
    fake.state.trusted = true;
    fake.state.folders = [];
    await activate(context as any);
    for (const id of HOST_COMMAND_IDS) {
      expect(fake.state.commands.has(id)).toBe(true);
    }
    expect(fake.state.commands.has(OUTLINE_OPEN_COMMAND)).toBe(true);
    expect(fake.state.outlineRegistration.viewId).toBe(OUTLINE_VIEW_ID);
    expect(fake.state.outputChannels[0].name).toBe('TeXPane');
    expect(context.subscriptions).toHaveLength(1);

    await deactivate();
    expect(fake.state.commands.size).toBe(0);
    expect(fake.state.commandRegistrations.every((record: any) => record.disposed)).toBe(true);
    expect(fake.state.outlineRegistration.disposed).toBe(true);
    expect(fake.state.diagnostics.every((collection: any) => collection.disposed)).toBe(true);
    expect(fake.state.outputChannels.every((channel: any) => channel.disposed)).toBe(true);
    expect(fake.state.trustListeners).toHaveLength(0);
    expect(fake.state.folderListeners).toHaveLength(0);
    expect(fake.state.activeEditorListeners).toHaveLength(0);
    expect(fake.state.visibleEditorListeners).toHaveLength(0);
    await deactivate();
  });

  it('disposes sessions, previews, diagnostics and listeners with the controller', async () => {
    const root = await makeProject('proj');
    await writeText(root, 'main.tex', MAIN_TEX);
    installDiskDocuments();
    const setup = await startHost({
      folders: [{ uri: localUri(root), name: 'proj' }]
    });
    const session = setup.sessions[0]!;
    await runCommand('texpane.openPreview');
    expect(setup.previews).toHaveLength(1);
    const closeSpy = vi.spyOn(session, 'close');
    await setup.controller.dispose();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(setup.previews.every(preview => preview.disposed)).toBe(true);
    expect(fake.state.diagnostics[0].disposed).toBe(true);
    expect(fake.state.outputChannels[0].disposed).toBe(true);
    expect(fake.state.outlineRegistration.provider.getChildren()).toEqual([]);
    expect(fake.state.commands.size).toBe(0);
    expect(fake.state.trustListeners).toHaveLength(0);
    expect(fake.state.folderListeners).toHaveLength(0);
    expect(fake.state.activeEditorListeners).toHaveLength(0);
    expect(fake.state.visibleEditorListeners).toHaveLength(0);
    // Disposal is idempotent.
    await setup.controller.dispose();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
