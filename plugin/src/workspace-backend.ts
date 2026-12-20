import {
  PathError,
  isForbiddenRelativePath,
  normalizeRelativePath,
  type ProjectConfigPatch,
  type ProjectState,
  type SyncForwardResult,
  type SyncReverseResult
} from '@texpane/core';
import type { DocumentFingerprint } from './fingerprint.js';
import type { CompileOrigin, PdfChunkResult, RemoteConnectionErrorCode } from './protocol.js';
import { RemoteProjectError } from './remote-project-client.js';
import type { WordReport } from '../../packages/core/src/word-count-types.js';

/** Uniform backend surface shared by local ProjectSession and verified remote clients. */
export interface WorkspaceBackend {
  readonly kind: 'local' | 'remote';
  readonly workspaceId: string;
  readonly name: string;
  /** Worker-local binding generation used to reject stale operations and events. */
  readonly binding: number;
  getState(): Promise<ProjectState>;
  refresh(): Promise<ProjectState>;
  selectProject(directory: string, generation: number): Promise<ProjectState>;
  /** Rejects a project action whose selection generation no longer matches the active project. */
  verifyGeneration(generation: number): Promise<void>;
  updateConfig(patch: ProjectConfigPatch, generation: number): Promise<ProjectState>;
  compile(origin: CompileOrigin, generation: number): Promise<ProjectState>;
  stop(generation: number): Promise<ProjectState>;
  wordCount(file: string | undefined, refresh: boolean, generation: number): Promise<WordReport>;
  locateByFingerprint(fingerprint: DocumentFingerprint): Promise<string[]>;
  forwardSync(input: {
    rev?: string;
    file: string;
    line: number;
    column: number;
  }): Promise<SyncForwardResult | null>;
  reverseSync(input: { rev?: string; page: number; x: number; y: number }): Promise<SyncReverseResult | null>;
  readPdfChunk(rev: string, offset: number, length: number): Promise<PdfChunkResult>;
  resolveTargetFile(raw: unknown): Promise<string | null>;
  /** Workspace-relative path for Orca editor.open; session coordinates stay project-relative. */
  workspacePath(file: string, generation?: number, rev?: string): Promise<string>;
  ensureCurrent(): void;
}

export function selectionRequiredError(): Error {
  return codedError('no_project', 'Select a project in the TeXPane sidebar first.');
}

export function staleSelectionError(): Error {
  return codedError('stale_selection', 'The selected project changed. Refresh and try again.');
}

function codedError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * Validates a project-relative .tex target for remote operations using path grammar only.
 * It never touches the local filesystem and never turns the path into a shell command.
 */
export function validateRemoteTargetFile(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024) {
    throw codedError('invalid_params', 'Invalid file path.');
  }
  let rel: string;
  try {
    rel = normalizeRelativePath(raw);
  } catch (err) {
    const code = err instanceof PathError ? err.code : 'invalid_path';
    throw codedError(code, 'The project file path is invalid.');
  }
  if (isForbiddenRelativePath(rel)) {
    throw codedError('forbidden_path', 'The project file is not accessible.');
  }
  if (!rel.toLowerCase().endsWith('.tex')) {
    throw codedError('not_allowed', 'The custom editor can only open editable .tex source files.');
  }
  return rel;
}

const REMOTE_REQUEST_MESSAGES: Record<string, string> = {
  invalid_params: 'The remote request is invalid.',
  invalid_path: 'The remote project path is invalid.',
  forbidden_path: 'The remote project does not allow that file.',
  outside_project: 'The remote project does not allow that file.',
  not_allowed: 'The remote project does not allow that file.',
  symlink: 'The remote project does not allow that file.',
  not_found: 'The remote project file was not found.',
  too_large: 'The remote file is too large.',
  untrusted: 'Enable compilation for the remote project first.',
  no_main: 'The remote project has no main document.',
  conflict: 'The remote file changed.',
  conflict_busy: 'The remote project is busy; try again.',
  sync_unavailable: 'The remote project has no compiled PDF with SyncTeX data.',
  tool_missing: 'A required TeX tool is missing on the remote host.',
  compile_failed: 'The remote compilation failed.',
  stale_revision: 'The PDF has been updated; locate again.',
  no_pdf: 'This project has no successfully compiled PDF yet.',
  candidate_limit: 'Too many remote files share this content hash; resolve the document manually.',
  unauthorized: 'The remote TeXPane session is no longer authorized. Reconnect from the TeXPane panel.',
  bad_token: 'The remote TeXPane session is no longer authorized. Reconnect from the TeXPane panel.',
  forbidden: 'The remote TeXPane service denied the request.',
  timeout: 'The remote TeXPane service did not respond in time.',
  aborted: 'The remote request was cancelled.',
  unreachable: 'Could not reach the remote TeXPane service.',
  invalid_response: 'The remote TeXPane service returned an invalid response.',
  response_too_large: 'The remote response was too large.',
  unexpected_redirect: 'The remote service redirected the request.',
  project_mismatch: 'The remote service is serving a different project root.',
  version_mismatch: 'The remote TeXPane version does not match this plugin.',
  protocol_unsupported: 'The remote TeXPane service does not support the required remote protocol.',
  not_texpane: 'The loopback service is not TeXPane.',
  bad_host: 'The remote TeXPane service rejected the request host.',
  bad_origin: 'The remote TeXPane service rejected the request origin.',
  bad_fetch_site: 'The remote TeXPane service rejected the request origin.',
  method_not_allowed: 'The remote TeXPane service does not support this request.',
  no_project: 'Select a project in the TeXPane sidebar first.',
  stale_selection: 'The selected project changed. Refresh and try again.',
  invalid_selection: 'The selected project is not available in this workspace.',
  workspace_required: 'Project selection is only available in workspace mode.'
};

/** Returns a fixed, path-free error for a remote request failure. */
export function sanitizeRemoteRequestError(err: unknown): Error {
  const rawCode = err instanceof RemoteProjectError ? err.code : '';
  const code = rawCode === 'stale_generation' ? 'stale_selection' : rawCode;
  const safeCode = Object.prototype.hasOwnProperty.call(REMOTE_REQUEST_MESSAGES, code) ? code : 'unavailable';
  return codedError(safeCode, REMOTE_REQUEST_MESSAGES[safeCode] ?? 'The remote project request failed.');
}

const FATAL_CONNECTION_CODES = new Set([
  'unauthorized',
  'forbidden',
  'bad_token',
  'bad_host',
  'bad_origin',
  'bad_fetch_site',
  'not_texpane',
  'protocol_unsupported',
  'project_mismatch',
  'version_mismatch',
  'unexpected_redirect',
  'invalid_response',
  'response_too_large',
  'method_not_allowed'
]);

/** Errors that invalidate the verified remote connection instead of failing one request. */
export function isFatalRemoteConnectionCode(code: string): boolean {
  return FATAL_CONNECTION_CODES.has(code);
}

/** Maps client/stream error codes to sanitized connection status codes. */
export function connectionCodeForRemoteError(code: string): RemoteConnectionErrorCode {
  switch (code) {
    case 'unauthorized':
    case 'bad_token':
      return 'unauthorized';
    case 'forbidden':
      return 'forbidden';
    case 'not_texpane':
      return 'not_texpane';
    case 'protocol_unsupported':
      return 'protocol_unsupported';
    case 'project_mismatch':
      return 'project_mismatch';
    case 'version_mismatch':
      return 'version_mismatch';
    case 'unexpected_redirect':
      return 'unexpected_redirect';
    case 'invalid_response':
      return 'invalid_response';
    case 'response_too_large':
      return 'response_too_large';
    case 'timeout':
      return 'timeout';
    case 'aborted':
      return 'aborted';
    case 'unreachable':
      return 'unreachable';
    default:
      return 'connect_failed';
  }
}
