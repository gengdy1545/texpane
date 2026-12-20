import type {
  CompileState,
  MainCandidate,
  OutlineItem,
  PdfInfo,
  ProjectConfig,
  ProjectConfigPatch,
  ProjectSelection,
  SyncForwardResult
} from '@texpane/core';
import type { PdfViewport } from '@texpane/editor';
import type { DocumentFingerprint } from './fingerprint';
import type { WordReport, WordScope, WordStats } from '../../packages/core/src/word-count-types.js';

/**
 * Project selection generation from `PluginState.selection.generation`. Project actions carry
 * the generation the caller acted on so the worker can reject stale requests.
 */
export interface WordCountInput {
  workspaceId: string;
  scope: WordScope;
  refresh?: boolean;
  generation: number;
}

export interface PreviewPosition {
  rev: string;
  viewport: PdfViewport;
  split: number;
}

export interface GotoTarget {
  /** Included only on cross-file navigation inside the same selection. */
  preview?: PreviewPosition;
  jumpId?: number;
  file: string | null;
  line: number;
  column?: number | null;
}

export interface WorkspaceRequest {
  /** Workspace the caller belongs to; omitted means the focused workspace. */
  workspaceId?: string | null;
}

export interface ConfigPatchInput extends ProjectConfigPatch, WorkspaceRequest {
  generation: number;
}

/** Which surface initiated a compile/stop request. */
export type CompileOrigin = 'panel' | 'editor';

export interface CompileControlInput extends WorkspaceRequest {
  origin?: CompileOrigin;
  generation: number;
}

/** On-demand listing, scoped to the workspace only when no project was detected. */
export interface ListMainFilesInput {
  workspaceId: string;
  generation: number;
  /** Start at zero, then use the previous page's nextOffset. */
  offset: number;
}

export interface ListMainFilesResult {
  workspaceRelative?: boolean;
  /** Workspace-relative when no project was detected, otherwise project-relative. */
  files: string[];
  nextOffset: number | null;
}

/** Panel-only request to select one discovered project inside the exact workspace. */
export interface SelectProjectInput extends WorkspaceRequest {
  /** Exact opaque workspace id the panel is displaying; focused fallback is not accepted. */
  workspaceId: string;
  /** Safe workspace-relative POSIX directory; `.` selects the workspace root. */
  directory: string;
  /** Explicit basename chosen from the fallback file list, never a trust override. */
  main?: string;
  /** Selection generation the panel acted on. */
  generation: number;
}

type EditorMatch = 'unique' | 'ambiguous' | 'none' | 'unavailable';

export interface EditorConnection {
  connected: boolean;
  /** Worker-local generation only. Never disclose the SSH target or panel capability token. */
  generation: number | null;
}

export interface EditorInitInput extends WorkspaceRequest {
  /** First confirmed workspace-relative path for the lifetime of this document frame. */
  expectedPath?: string;
  fingerprint: DocumentFingerprint;
}

export interface EditorInitResult {
  path: string | null;
  match: EditorMatch;
  /** A failed document lookup does not imply loss of the SSH session. */
  remoteConnected?: boolean;
  failedStep?: 'project' | 'document';
  ambiguous: string[];
  mainFile: string | null;
  workspace: string | null;
  /**
   * Opaque Orca workspace identifier for matching later events, including when the
   * result is unavailable. It is never a project root or other filesystem path.
   */
  workspaceId: string | null;
  local: boolean;
  pendingGoto: GotoTarget | null;
  /** Selection generation the editor is bound to; null when unavailable. */
  selection: ProjectSelection | null;
  error?: string;
  code?: string;
}

export interface RevealInput extends GotoTarget, WorkspaceRequest {
  generation: number;
}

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
  /** Selection generation the reporting editor frame is bound to. */
  generation: number;
  /** Opaque frame-local selection token. No text or offsets leave the editor. */
  selectionId?: string;
  selection?: WordStats | null;
  selectionChanged?: boolean;
  selectionTooLarge?: boolean;
}

/** Compile state sent to the plugin UI, without the raw compiler log tail. */
type PluginCompileState = Omit<CompileState, 'logTail'>;

/**
 * Bounded project state shared with the panel and editor frames. It deliberately omits the
 * file tree, per-file source list, tool-probed effective configuration and raw log tail so
 * state updates stay small.
 */
export interface PluginState {
  hasFallbackFiles?: boolean;
  wordSourceRevision?: number;
  trusted: boolean;
  config: ProjectConfig;
  mainFiles: MainCandidate[];
  mainFile: string | null;
  outline: OutlineItem[];
  compile: PluginCompileState;
  pdf: PdfInfo | null;
  /** Bounded nested-project selection for the exact workspace. */
  selection: ProjectSelection;
}

export interface StateWithEditorLocation extends PluginState {
  workspaceId: string;
  editorLocation?: EditorLocation;
}

export interface GotoEvent {
  workspaceId: string;
  /** Selection generation that produced the jump; stale frames ignore it. */
  generation: number;
  target: GotoTarget;
}

export interface StateChangedEvent {
  workspaceId: string;
  state: PluginState;
}

/** Emitted when a verified remote connection is established or invalidated. */
export interface RemoteChangedEvent {
  workspaceId: string;
  connected: boolean;
}

export interface ConsumeGotoInput extends WorkspaceRequest {
  /** Selection generation the consuming editor frame is bound to. */
  generation: number;
  path?: string | null;
  jumpId?: number;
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
  sourceFile?: string | null;
  generation?: number;
  preview?: PreviewPosition;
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

type RemoteConnectionTarget = 'none' | 'local' | 'remote';
export type RemoteConnectionPhase = 'idle' | 'connecting' | 'connected' | 'retry' | 'disconnected';

/** Sanitized failure codes for the managed SSH connection flow. */
export type ManagedConnectionCode =
  | 'managed_unavailable'
  | 'managed_no_match'
  | 'managed_target_changed'
  | 'managed_invalid_alias'
  | 'managed_node_required'
  | 'managed_node_incompatible'
  | 'managed_node_runtime_invalid'
  | 'managed_start_failed'
  | 'managed_tunnel_failed'
  | 'managed_timeout'
  | 'cancelled';

export type RemoteConnectionErrorCode =
  | 'not_remote'
  | 'no_workspace'
  | 'workspace_unlisted'
  | 'workspace_unavailable'
  | 'unsupported_host'
  | 'invalid_params'
  | 'too_many_connections'
  | 'project_mismatch'
  | 'version_mismatch'
  | 'not_texpane'
  | 'protocol_unsupported'
  | 'unauthorized'
  | 'forbidden'
  | 'bad_token'
  | 'invalid_endpoint'
  | 'invalid_token'
  | 'invalid_expected_root'
  | 'unreachable'
  | 'timeout'
  | 'aborted'
  | 'invalid_response'
  | 'response_too_large'
  | 'unexpected_redirect'
  | 'target_changed'
  | 'cancelled'
  | 'connect_failed'
  | 'remote_not_connected'
  | ManagedConnectionCode;

export interface PanelStatusRequest extends WorkspaceRequest {
  includeLocalState?: boolean;
}

export interface PanelStatus extends RemoteConnectionStatus {
  /** Panel-only focus metadata, independent of connection and project availability. */
  focusedWorkspaceId?: string;
  localState?: StateWithEditorLocation;
  /** Only after live binding and current focus have both been revalidated. */
  remoteState?: StateWithEditorLocation;
}

/** Sanitized connection state; never includes workspace ids, paths, origins or credentials. */
export interface RemoteConnectionStatus {
  target: RemoteConnectionTarget;
  phase: RemoteConnectionPhase;
  canConnect: boolean;
  canDisconnect: boolean;
  code?: RemoteConnectionErrorCode;
  /**
   * Opaque worker-scoped nonce for the exact target this status describes. The panel
   * returns it with connect/disconnect so a focus switch cannot retarget the form.
   */
  targetToken?: string;
  /**
   * Safe display label of the confirmed managed environment while connected or reconnecting.
   * It is never an environment id, SSH alias or project path.
   */
  environment?: string;
}

export interface RemoteDisconnectInput extends WorkspaceRequest {
  /** Opaque target token returned by remoteStatus or a connection response. */
  targetToken: string;
}

/** Panel-only request to find a managed SSH connection for the token's exact target. */
export interface ManagedDiscoverInput {
  /** Opaque target token returned by remoteStatus for the form's intended target. */
  targetToken: string;
  /** Opaque choice token returned by a previous choose result for the same target. */
  choiceToken?: string;
}

export interface ManagedChoice {
  /** Opaque worker-scoped token for one selectable environment; never the environment id. */
  choiceToken: string;
  /** Safe display label for the environment. */
  label: string;
}

export type ManagedDiscoveryResult =
  | { kind: 'choose'; choices: ManagedChoice[]; selectedChoiceToken?: string }
  | { kind: 'confirm'; candidateToken: string; environment: string }
  | { kind: 'error'; code: ManagedConnectionCode };

/** Panel-only request to connect through managed SSH after explicit user confirmation. */
export interface ManagedConnectInput {
  /** Opaque target token returned by remoteStatus for the form's intended target. */
  targetToken: string;
  /** Opaque candidate token returned by a managedDiscover confirmation. */
  candidateToken: string;
  approved: true;
}

declare module 'orca' {
  interface PluginRequests {
    'texpane.getState': { input: WorkspaceRequest; output: StateWithEditorLocation };
    'texpane.listMainFiles': { input: ListMainFilesInput; output: ListMainFilesResult };
    'texpane.selectProject': { input: SelectProjectInput; output: PluginState };
    'texpane.wordCount': { input: WordCountInput; output: WordReport };
    'texpane.refresh': { input: WorkspaceRequest; output: PluginState };
    'texpane.updateConfig': { input: ConfigPatchInput; output: PluginState };
    'texpane.compile': { input: CompileControlInput; output: PluginState };
    'texpane.stop': { input: CompileControlInput; output: PluginState };
    'texpane.reveal': { input: RevealInput; output: RevealResult };
    'texpane.editorConnection': { input: { workspaceId: string }; output: EditorConnection };
    'texpane.editorInit': { input: EditorInitInput; output: EditorInitResult };
    'texpane.consumeGoto': { input: ConsumeGotoInput; output: GotoTarget | null };
    'texpane.editorLocation': { input: EditorLocationEvent; output: EditorLocationResult };
    'texpane.pdfChunk': { input: PdfChunkInput; output: PdfChunkResult };
    'texpane.forwardSync': { input: ForwardSyncInput; output: ForwardSyncOutput };
    'texpane.reverseSync': { input: ReverseSyncInput; output: ReverseSyncResult };
    'texpane.remoteStatus': { input: PanelStatusRequest; output: PanelStatus };
    'texpane.remoteDisconnect': { input: RemoteDisconnectInput; output: RemoteConnectionStatus };
    'texpane.managedDiscover': { input: ManagedDiscoverInput; output: ManagedDiscoveryResult };
    'texpane.managedConnect': { input: ManagedConnectInput; output: RemoteConnectionStatus };
  }
  interface PluginPanelEvents {
    'texpane.stateChanged': StateChangedEvent;
    'texpane.goto': GotoEvent;
    'texpane.editorLocation': EditorLocationEvent;
    'texpane.selectionRequested': EditorLocationEvent & { selectionId: string };
    'texpane.remoteChanged': RemoteChangedEvent;
  }
}
