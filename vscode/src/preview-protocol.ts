/**
 * Message contract and strict validation shared by the VS Code host preview and its webview.
 * Kept free of `vscode` and DOM dependencies so both sides and the unit tests can use it.
 */

/** Bounded PDF revision range size: comfortably below the core 384 KiB limit. */
export const PREVIEW_CHUNK_BYTES = 256 * 1024;
/** Largest PDF the preview will transfer into the webview. */
export const MAX_PREVIEW_PDF_BYTES = 256 * 1024 * 1024;
/** Largest user-facing notice text accepted in either direction. */
export const MAX_NOTICE_LENGTH = 2000;
const MAX_PROJECT_FILE_LENGTH = 1024;
export const MAX_SYNC_PAGE = 10_000;
export const MAX_SYNC_POINTS = 20_000;

/** Mirrors the core revision identifier format. */
const PREVIEW_REVISION_PATTERN = /^[a-z0-9][a-z0-9-]{3,63}$/;

export type PreviewCompileStatus = 'idle' | 'queued' | 'running' | 'success' | 'error' | 'stopped';
export type PreviewNoticeTone = 'info' | 'error';

const COMPILE_STATUSES: readonly PreviewCompileStatus[] = [
  'idle',
  'queued',
  'running',
  'success',
  'error',
  'stopped'
];

/** Path-free summary of the project state sent to the webview. */
export interface PreviewViewState {
  pdfRev: string | null;
  hasSynctex: boolean;
  stale: boolean;
  hasMain: boolean;
  trusted: boolean;
  compileStatus: PreviewCompileStatus;
  compileRunning: boolean;
  compileQueued: boolean;
}

/** Use the same rule for the toolbar and the host's live session check. */
export function buildAction(state: PreviewViewState | null): 'compile' | 'stop' | null {
  if (!state?.trusted) return null;
  if (
    state.compileRunning ||
    state.compileQueued ||
    state.compileStatus === 'running' ||
    state.compileStatus === 'queued'
  )
    return 'stop';
  return state.hasMain ? 'compile' : null;
}

export interface PreviewHighlight {
  rev: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type HostToWebviewMessage =
  | { type: 'state'; state: PreviewViewState }
  | { type: 'notice'; tone: PreviewNoticeTone; message: string | null }
  | { type: 'load-start'; rev: string; size: number }
  | { type: 'chunk'; rev: string; offset: number; size: number; data: ArrayBuffer }
  | { type: 'load-complete'; rev: string; size: number }
  | { type: 'load-error'; rev: string; message: string }
  | ({ type: 'highlight' } & PreviewHighlight);

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'compile' }
  | { type: 'stop' }
  | { type: 'reverse-sync'; rev: string; page: number; x: number; y: number }
  | { type: 'loaded'; rev: string }
  | { type: 'load-failed'; rev: string };

export function isValidRevision(value: unknown): value is string {
  return typeof value === 'string' && PREVIEW_REVISION_PATTERN.test(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isSafeIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isBoundedNotice(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_NOTICE_LENGTH;
}

function isCompileStatus(value: unknown): value is PreviewCompileStatus {
  return typeof value === 'string' && (COMPILE_STATUSES as readonly string[]).includes(value);
}

export function parsePreviewViewState(raw: unknown): PreviewViewState | null {
  if (!isPlainObject(raw)) return null;
  if (raw.pdfRev !== null && !isValidRevision(raw.pdfRev)) return null;
  if (
    typeof raw.hasSynctex !== 'boolean' ||
    typeof raw.stale !== 'boolean' ||
    typeof raw.hasMain !== 'boolean' ||
    typeof raw.trusted !== 'boolean' ||
    !isCompileStatus(raw.compileStatus) ||
    typeof raw.compileRunning !== 'boolean' ||
    typeof raw.compileQueued !== 'boolean'
  ) {
    return null;
  }
  return {
    pdfRev: raw.pdfRev,
    hasSynctex: raw.hasSynctex,
    stale: raw.stale,
    hasMain: raw.hasMain,
    trusted: raw.trusted,
    compileStatus: raw.compileStatus,
    compileRunning: raw.compileRunning,
    compileQueued: raw.compileQueued
  };
}

export function parsePreviewHighlight(raw: unknown): PreviewHighlight | null {
  if (!isPlainObject(raw)) return null;
  if (!isValidRevision(raw.rev)) return null;
  if (!isSafeIntInRange(raw.page, 1, MAX_SYNC_PAGE)) return null;
  // SyncTeX boxes can start slightly outside the page; PDF.js geometry is bounded like the core.
  if (
    !isFiniteInRange(raw.x, -1000, MAX_SYNC_POINTS) ||
    !isFiniteInRange(raw.y, -1000, MAX_SYNC_POINTS) ||
    !isFiniteInRange(raw.width, 0, MAX_SYNC_POINTS) ||
    !isFiniteInRange(raw.height, 0, MAX_SYNC_POINTS)
  ) {
    return null;
  }
  return {
    rev: raw.rev,
    page: raw.page,
    x: raw.x,
    y: raw.y,
    width: raw.width,
    height: raw.height
  };
}

/** Validates a message posted by the webview. Unknown shapes are dropped. */
export function parseWebviewMessage(raw: unknown): WebviewToHostMessage | null {
  if (!isPlainObject(raw)) return null;
  switch (raw.type) {
    case 'ready':
      return { type: 'ready' };
    case 'refresh':
      return { type: 'refresh' };
    case 'compile':
    case 'stop':
      return Object.keys(raw).length === 1 ? { type: raw.type } : null;
    case 'loaded':
      return isValidRevision(raw.rev) ? { type: 'loaded', rev: raw.rev } : null;
    case 'load-failed':
      return isValidRevision(raw.rev) ? { type: 'load-failed', rev: raw.rev } : null;
    case 'reverse-sync': {
      if (!isValidRevision(raw.rev)) return null;
      if (!isSafeIntInRange(raw.page, 1, MAX_SYNC_PAGE)) return null;
      if (!isFiniteInRange(raw.x, 0, MAX_SYNC_POINTS) || !isFiniteInRange(raw.y, 0, MAX_SYNC_POINTS)) return null;
      return { type: 'reverse-sync', rev: raw.rev, page: raw.page, x: raw.x, y: raw.y };
    }
    default:
      return null;
  }
}

/** Validates a message posted to the webview. Unknown shapes are dropped. */
export function parseHostMessage(raw: unknown): HostToWebviewMessage | null {
  if (!isPlainObject(raw)) return null;
  switch (raw.type) {
    case 'state': {
      const state = parsePreviewViewState(raw.state);
      return state ? { type: 'state', state } : null;
    }
    case 'notice': {
      if (raw.tone !== 'info' && raw.tone !== 'error') return null;
      if (raw.message !== null && !isBoundedNotice(raw.message)) return null;
      return { type: 'notice', tone: raw.tone, message: raw.message };
    }
    case 'load-start': {
      if (!isValidRevision(raw.rev)) return null;
      if (!isSafeIntInRange(raw.size, 1, MAX_PREVIEW_PDF_BYTES)) return null;
      return { type: 'load-start', rev: raw.rev, size: raw.size };
    }
    case 'chunk': {
      if (!isValidRevision(raw.rev)) return null;
      if (!isSafeIntInRange(raw.size, 1, MAX_PREVIEW_PDF_BYTES)) return null;
      if (!isSafeIntInRange(raw.offset, 0, raw.size - 1)) return null;
      if (!(raw.data instanceof ArrayBuffer)) return null;
      if (raw.data.byteLength <= 0 || raw.data.byteLength > PREVIEW_CHUNK_BYTES) return null;
      if (raw.offset + raw.data.byteLength > raw.size) return null;
      return { type: 'chunk', rev: raw.rev, offset: raw.offset, size: raw.size, data: raw.data };
    }
    case 'load-complete': {
      if (!isValidRevision(raw.rev)) return null;
      if (!isSafeIntInRange(raw.size, 1, MAX_PREVIEW_PDF_BYTES)) return null;
      return { type: 'load-complete', rev: raw.rev, size: raw.size };
    }
    case 'load-error': {
      if (!isValidRevision(raw.rev)) return null;
      if (!isBoundedNotice(raw.message)) return null;
      return { type: 'load-error', rev: raw.rev, message: raw.message };
    }
    case 'highlight': {
      const highlight = parsePreviewHighlight(raw);
      return highlight ? { type: 'highlight', ...highlight } : null;
    }
    default:
      return null;
  }
}

/**
 * Validates a project-relative POSIX source path supplied by the host. Mirrors the core path
 * rules (no absolute paths, traversal, backslashes or control characters) without touching disk.
 */
export function normalizeProjectRelativeFile(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_PROJECT_FILE_LENGTH) return null;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  if (raw.includes('\\')) return null;
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return null;
  const segments: string[] = [];
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return null;
    segments.push(segment);
  }
  if (segments.length === 0) return null;
  return segments.join('/');
}

/** Coerces a 0-based SyncTeX column to a bounded non-negative integer (null defaults to 0). */
export function normalizeSyncColumn(column: unknown): number {
  if (typeof column !== 'number' || !Number.isFinite(column)) return 0;
  return Math.max(0, Math.min(100_000, Math.trunc(column)));
}
