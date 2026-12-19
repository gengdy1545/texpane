import type {
  CompileState,
  MainCandidate,
  OutlineItem,
  PdfInfo,
  ProjectConfig,
  ProjectConfigPatch,
  SyncForwardResult
} from '@texpane/core';
import type { DocumentFingerprint } from './fingerprint';
import type { WordReport, WordScope, WordStats } from '../../packages/core/src/word-count-types.js';

export interface WordCountInput {
  workspaceId: string;
  scope: WordScope;
  refresh?: boolean;
}

export interface GotoTarget {
  file: string | null;
  line: number;
  column?: number | null;
}

export interface WorkspaceRequest {
  /** Workspace the caller belongs to; omitted means the focused workspace. */
  workspaceId?: string | null;
}

export interface ConfigPatchInput extends ProjectConfigPatch, WorkspaceRequest {}

/** Which surface initiated a compile/stop request. */
export type CompileOrigin = 'panel' | 'editor';

export interface CompileControlInput extends WorkspaceRequest {
  origin?: CompileOrigin;
}

export type EditorMatch = 'unique' | 'ambiguous' | 'none' | 'unavailable';

export interface EditorInitInput extends WorkspaceRequest {
  fingerprint: DocumentFingerprint;
}

export interface EditorInitResult {
  path: string | null;
  match: EditorMatch;
  ambiguous: string[];
  mainFile: string | null;
  workspace: string | null;
  workspaceId: string | null;
  local: boolean;
  pendingGoto: GotoTarget | null;
  error?: string;
  code?: string;
}

export interface RevealInput extends GotoTarget, WorkspaceRequest {}

export interface RevealResult {
  ok: boolean;
  opened: boolean;
  workspaceId?: string;
  error?: string;
}

export interface EditorLocationResult {
  ok: boolean;
}

export interface EditorLocation {
  file: string;
  line: number;
}

export interface EditorLocationEvent extends EditorLocation {
  workspaceId: string;
  selection?: WordStats | null;
  selectionTooLarge?: boolean;
}

/** Compile state sent to the plugin UI, without the raw compiler log tail. */
export type PluginCompileState = Omit<CompileState, 'logTail'>;

/**
 * Bounded project state shared with the panel and editor frames. It deliberately omits the
 * file tree, per-file source list, tool-probed effective configuration and raw log tail so
 * state updates stay small.
 */
export interface PluginState {
  projectRoot: string;
  projectName: string;
  trusted: boolean;
  config: ProjectConfig;
  mainFiles: MainCandidate[];
  mainFile: string | null;
  mainSource: 'pinned' | 'auto' | 'none';
  outline: OutlineItem[];
  compile: PluginCompileState;
  pdf: PdfInfo | null;
  updatedAt: number;
  watchEnabled: boolean;
  serverVersion: string;
}

export interface StateWithEditorLocation extends PluginState {
  workspaceId: string;
  editorLocation?: EditorLocation;
}

export interface GotoEvent {
  workspaceId: string;
  target: GotoTarget;
}

export interface StateChangedEvent {
  workspaceId: string;
  state: PluginState;
}

export interface ConsumeGotoInput extends WorkspaceRequest {
  path?: string | null;
}

export interface PdfChunkInput extends WorkspaceRequest {
  rev: string;
  offset: number;
  length: number;
}

export interface PdfChunkResult {
  rev: string;
  offset: number;
  size: number;
  length: number;
  /** Base64 of the raw revision bytes for this bounded range. */
  base64: string;
}

export interface ForwardSyncInput extends WorkspaceRequest {
  rev?: string;
  file: string;
  line: number;
  column?: number | null;
}

export type ForwardSyncOutput = SyncForwardResult | null;

export interface ReverseSyncInput extends WorkspaceRequest {
  rev?: string;
  sourceFile?: string;
  page: number;
  x: number;
  y: number;
}

export interface ReverseSyncResult {
  target: GotoTarget | null;
  opened: boolean;
  workspaceId?: string;
  error?: string;
}

declare module 'orca' {
  interface PluginRequests {
    'texpane.getState': { input: WorkspaceRequest; output: StateWithEditorLocation };
    'texpane.wordCount': { input: WordCountInput; output: WordReport };
    'texpane.refresh': { input: WorkspaceRequest; output: PluginState };
    'texpane.updateConfig': { input: ConfigPatchInput; output: PluginState };
    'texpane.compile': { input: CompileControlInput; output: PluginState };
    'texpane.stop': { input: CompileControlInput; output: PluginState };
    'texpane.reveal': { input: RevealInput; output: RevealResult };
    'texpane.editorInit': { input: EditorInitInput; output: EditorInitResult };
    'texpane.consumeGoto': { input: ConsumeGotoInput; output: GotoTarget | null };
    'texpane.editorLocation': { input: EditorLocationEvent; output: EditorLocationResult };
    'texpane.pdfChunk': { input: PdfChunkInput; output: PdfChunkResult };
    'texpane.forwardSync': { input: ForwardSyncInput; output: ForwardSyncOutput };
    'texpane.reverseSync': { input: ReverseSyncInput; output: ReverseSyncResult };
  }
  interface PluginPanelEvents {
    'texpane.stateChanged': StateChangedEvent;
    'texpane.goto': GotoEvent;
    'texpane.editorLocation': EditorLocationEvent;
  }
}
