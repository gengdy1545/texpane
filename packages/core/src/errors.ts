export type ProjectErrorCode =
  | 'invalid_path'
  | 'forbidden_path'
  | 'outside_project'
  | 'not_found'
  | 'not_allowed'
  | 'symlink'
  | 'untrusted'
  | 'no_main'
  | 'conflict'
  | 'too_large'
  | 'bad_request'
  | 'tool_missing'
  | 'compile_failed'
  | 'sync_unavailable';

export class ProjectError extends Error {
  readonly code: ProjectErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: ProjectErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ProjectError';
    this.code = code;
    this.details = details;
  }
}
