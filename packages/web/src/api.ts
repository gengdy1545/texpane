import type {
  CompileMode,
  EffectiveConfig,
  Engine,
  FileContent,
  ProjectConfig,
  ProjectConfigPatch,
  ProjectState,
  SyncForwardResult,
  SyncReverseResult
} from '@texpane/core';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly payload: unknown;

  constructor(status: number, code: string, message: string, payload: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export interface SyncConflictPayload {
  currentContent: string;
  currentHash: string;
}

export class ApiClient {
  private token: string | null;
  private authenticated = false;

  constructor(token: string | null) {
    this.token = token;
  }

  get hasToken(): boolean {
    return Boolean(this.token);
  }

  async authenticate(): Promise<boolean> {
    if (!this.token) {
      try {
        const res = await fetch('/api/health', { credentials: 'same-origin' });
        if (res.ok) {
          const data = (await res.json()) as { auth?: boolean };
          if (data.auth) {
            this.authenticated = true;
            return true;
          }
        }
      } catch {
        /* ignore */
      }
      return false;
    }
    const res = await fetch('/api/auth', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: this.token })
    });
    if (!res.ok) return false;
    this.authenticated = true;
    this.token = null;
    return true;
  }

  private async request<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (method !== 'GET') headers['X-TexPane-Request'] = '1';
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (res.status === 401 && !retried && this.token) {
      if (await this.authenticate()) return this.request<T>(method, path, body, true);
    }
    let payload: unknown;
    const text = await res.text();
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!res.ok) {
      const errObj = (payload as { error?: { code?: string; message?: string } } | null)?.error;
      throw new ApiError(
        res.status,
        errObj?.code ?? 'http_error',
        errObj?.message ?? `Request failed (${res.status})`,
        payload
      );
    }
    return payload as T;
  }

  getState(): Promise<ProjectState> {
    return this.request<ProjectState>('GET', '/api/state');
  }

  getConfig(): Promise<EffectiveConfig> {
    return this.request<EffectiveConfig>('GET', '/api/config');
  }

  updateConfig(patch: ProjectConfigPatch): Promise<{ config: ProjectConfig; state: ProjectState }> {
    return this.request('PATCH', '/api/config', patch);
  }

  getFile(path: string): Promise<FileContent> {
    return this.request<FileContent>('GET', `/api/file?path=${encodeURIComponent(path)}`);
  }

  saveFile(path: string, content: string, expectedHash: string | null): Promise<{ file: FileContent }> {
    return this.request('PUT', '/api/file', { path, content, expectedHash });
  }

  compile(): Promise<{ started: boolean; queued: boolean; state: ProjectState }> {
    return this.request('POST', '/api/compile', {});
  }

  stopCompile(): Promise<{ ok: boolean; state: ProjectState }> {
    return this.request('POST', '/api/compile/stop', {});
  }

  getLog(): Promise<{ log: string; fullLog: string }> {
    return this.request('GET', '/api/log');
  }

  forwardSync(
    file: string,
    line: number,
    column: number,
    rev: string
  ): Promise<{ result: SyncForwardResult | null }> {
    return this.request('POST', '/api/sync/forward', { file, line, column, rev });
  }

  reverseSync(page: number, x: number, y: number, rev: string): Promise<{ result: SyncReverseResult | null }> {
    return this.request('POST', '/api/sync/reverse', { page, x, y, rev });
  }

  setEngine(engine: Engine): Promise<unknown> {
    return this.updateConfig({ engine });
  }

  setCompileMode(mode: CompileMode): Promise<unknown> {
    return this.updateConfig({ compileMode: mode });
  }
}
