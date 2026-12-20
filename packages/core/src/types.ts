/** Shared, framework-independent types for TeXPane. */

export type Engine = 'pdflatex' | 'xelatex' | 'lualatex';
export type CompileMode = 'on-save' | 'auto' | 'manual';

export const ENGINES: readonly Engine[] = ['pdflatex', 'xelatex', 'lualatex'];
export const COMPILE_MODES: readonly CompileMode[] = ['on-save', 'auto', 'manual'];

export interface ProjectConfig {
  /** Pinned main file (relative POSIX path), or null for automatic detection. */
  main: string | null;
  engine: Engine;
  compileMode: CompileMode;
  /** Compilation is refused until the project is explicitly trusted/enabled. */
  trusted: boolean;
}

export interface ProjectConfigPatch {
  main?: string | null;
  engine?: Engine;
  compileMode?: CompileMode;
  trusted?: boolean;
}

export type DiagnosticSeverity = 'error' | 'warning';

export interface Diagnostic {
  severity: DiagnosticSeverity;
  message: string;
  file: string | null;
  line: number | null;
  column: number | null;
  source: 'latex' | 'latexmk' | 'texpane';
}

export type CompileStatus = 'idle' | 'queued' | 'running' | 'success' | 'error' | 'stopped';

export interface CompileState {
  status: CompileStatus;
  running: boolean;
  queued: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number | null;
  /** Main file used by the current or most recent attempt. */
  mainFile: string | null;
  engine: Engine;
  diagnostics: Diagnostic[];
  errorSummary: string | null;
  logTail: string;
  /** Revision id of the last successful PDF for the current main file, if any. */
  pdfRev: string | null;
  lastSuccess: {
    rev: string;
    mainFile: string;
    engine: Engine;
    at: number;
  } | null;
  /** Number of latexmk processes started since the session started. */
  runCount: number;
  /** True while the displayed PDF is older than the latest configuration/attempt. */
  pdfStale: boolean;
}

export interface PdfInfo {
  rev: string;
  mainFile: string;
  engine: Engine;
  builtAt: number;
  hasSynctex: boolean;
  stale: boolean;
  url: string;
}

export interface OutlineItem {
  level: number;
  title: string;
  file: string;
  line: number;
}

export interface MainCandidate {
  file: string;
  score: number;
  title: string | null;
}

export interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'dir';
  children?: FileNode[];
}

export interface FileContent {
  path: string;
  content: string;
  hash: string;
  mtimeMs: number;
  size: number;
}

export interface SyncForwardResult {
  page: number;
  /** Big points (72 dpi), counted from the top-left corner of the page. */
  x: number;
  y: number;
  width: number;
  height: number;
  file: string;
  line: number;
}

export interface SyncReverseResult {
  file: string;
  line: number;
  column: number | null;
}

export interface EffectiveConfig {
  projectRoot: string;
  trusted: boolean;
  mainFile: string | null;
  mainSource: 'pinned' | 'auto' | 'none';
  engine: Engine;
  compileMode: CompileMode;
  latexmkPath: string | null;
  engineBinary: string | null;
  synctexPath: string | null;
  /** Exact argv passed to latexmk (program is argv[0]). */
  command: string[];
  buildDir: string;
  stateDir: string;
  shellEscape: false;
  latexmkrc: false;
  synctex: true;
  buildDirOutsideProject: boolean;
  watched: boolean;
}

/**
 * Workspace-relative project choice and bounded folder alternatives. Only workspace sessions
 * expose this; standalone project sessions omit it entirely.
 */
export interface ProjectSelection {
  /** Selected project directory (workspace-relative POSIX); null when no project is selected. */
  directory: string | null;
  /** Deduplicated detected directories with usable mains; '.' denotes the workspace root. */
  projects: string[];
  /** Bounded additional folder choices (always including the workspace root or a project root). */
  folders: string[];
  /** Positive safe integer that changes on project change or invalidation. */
  generation: number;
  /** True when bounded discovery or listing did not cover the entire workspace. */
  truncated: boolean;
}

export interface ProjectState {
  projectRoot: string;
  projectName: string;
  trusted: boolean;
  config: ProjectConfig;
  mainFiles: MainCandidate[];
  mainFile: string | null;
  mainSource: 'pinned' | 'auto' | 'none';
  files: FileNode[];
  sourceFiles: string[];
  /** Session-local change number for the saved TeX sources. */
  wordSourceRevision?: number;
  outline: OutlineItem[];
  compile: CompileState;
  pdf: PdfInfo | null;
  updatedAt: number;
  watchEnabled: boolean;
  serverVersion: string;
  /** Present only on workspace sessions. */
  selection?: ProjectSelection;
  /** Workspace-relative .tex files for manual selection when no project was detected. */
  fallbackFiles?: string[];
}

export interface FileChangedEvent {
  path: string;
  hash: string | null;
  mtimeMs: number | null;
  origin: 'save' | 'external' | 'delete';
  at: number;
}

export interface ProjectSessionEventMap {
  state: ProjectState;
  'file-changed': FileChangedEvent;
  'compile-log': string;
}

export interface SessionEvent {
  type: keyof ProjectSessionEventMap;
  payload: unknown;
}
