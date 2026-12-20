import { describe, expect, it } from 'vitest';
import {
  MAX_NOTICE_LENGTH,
  MAX_PREVIEW_PDF_BYTES,
  MAX_SYNC_PAGE,
  MAX_SYNC_POINTS,
  PREVIEW_CHUNK_BYTES,
  isValidRevision,
  normalizeProjectRelativeFile,
  normalizeSyncColumn,
  parseHostMessage,
  parsePreviewHighlight,
  parsePreviewViewState,
  parseWebviewMessage
} from '../../vscode/src/preview-protocol.js';

const REV = 'rev-abc123';
const STATE = {
  pdfRev: REV,
  hasSynctex: true,
  stale: false,
  hasMain: true,
  trusted: true,
  compileStatus: 'success',
  compileRunning: false,
  compileQueued: false
};

describe('preview protocol revisions and paths', () => {
  it('accepts only core-shaped revision identifiers', () => {
    expect(isValidRevision('rev-abc123')).toBe(true);
    expect(isValidRevision('abcd')).toBe(true);
    for (const bad of ['', 'abc', 'Rev-abc', 'rev_abc', '-revabc', '../revabc', 'rev abc', null, 1]) {
      expect(isValidRevision(bad)).toBe(false);
    }
  });

  it('normalizes project-relative paths and rejects escapes and absolutes', () => {
    expect(normalizeProjectRelativeFile('main.tex')).toBe('main.tex');
    expect(normalizeProjectRelativeFile('chapters/./intro.tex')).toBe('chapters/intro.tex');
    expect(normalizeProjectRelativeFile('chapters//a/b.tex')).toBe('chapters/a/b.tex');
    for (const bad of [
      '',
      '/etc/passwd',
      'C:/Windows/win.ini',
      'c:\\project\\main.tex',
      'chapters\\a.tex',
      '../outside.tex',
      'a/../../b.tex',
      './',
      '.',
      'a\u0000b.tex',
      'a\nb.tex',
      'a\u007fb.tex',
      'x'.repeat(1025),
      null,
      42
    ]) {
      expect(normalizeProjectRelativeFile(bad)).toBeNull();
    }
  });

  it('normalizes forward columns to bounded integers, defaulting null and non-numbers to zero', () => {
    expect(normalizeSyncColumn(undefined)).toBe(0);
    expect(normalizeSyncColumn(null)).toBe(0);
    expect(normalizeSyncColumn(Number.NaN)).toBe(0);
    expect(normalizeSyncColumn(-4)).toBe(0);
    expect(normalizeSyncColumn(0)).toBe(0);
    expect(normalizeSyncColumn(7)).toBe(7);
    expect(normalizeSyncColumn(7.9)).toBe(7);
    expect(normalizeSyncColumn(1e9)).toBe(100_000);
  });
});

describe('preview host to webview messages', () => {
  it('parses state messages without any path fields', () => {
    expect(parseHostMessage({ type: 'state', state: STATE })).toEqual({ type: 'state', state: STATE });
    expect(parseHostMessage({ type: 'state', state: { ...STATE, pdfRev: null } })).toEqual({
      type: 'state',
      state: { ...STATE, pdfRev: null }
    });
    expect(parseHostMessage({ type: 'state', state: { ...STATE, extra: '/secret/path' } })).toEqual({
      type: 'state',
      state: STATE
    });
    for (const bad of [
      null,
      'state',
      {},
      { type: 'state' },
      { type: 'state', state: { ...STATE, pdfRev: 'bad rev' } },
      { type: 'state', state: { ...STATE, hasSynctex: 'yes' } },
      { type: 'state', state: { ...STATE, compileStatus: 'unknown' } },
      { type: 'state', state: { ...STATE, compileRunning: 1 } }
    ]) {
      expect(parseHostMessage(bad)).toBeNull();
    }
  });

  it('parses view state strictly', () => {
    expect(parsePreviewViewState(STATE)).toEqual(STATE);
    expect(
      parsePreviewViewState({ ...STATE, hasMain: false, compileQueued: true, compileStatus: 'queued' })
    ).toEqual({ ...STATE, hasMain: false, compileQueued: true, compileStatus: 'queued' });
    expect(parsePreviewViewState({ ...STATE, pdfRev: undefined })).toBeNull();
    expect(parsePreviewViewState([])).toBeNull();
  });

  it('parses notice messages and rejects unbounded or mistyped text', () => {
    expect(parseHostMessage({ type: 'notice', tone: 'info', message: null })).toEqual({
      type: 'notice',
      tone: 'info',
      message: null
    });
    expect(parseHostMessage({ type: 'notice', tone: 'error', message: 'Problem' })).toEqual({
      type: 'notice',
      tone: 'error',
      message: 'Problem'
    });
    expect(parseHostMessage({ type: 'notice', tone: 'warning', message: 'x' })).toBeNull();
    expect(parseHostMessage({ type: 'notice', tone: 'info', message: '' })).toBeNull();
    expect(
      parseHostMessage({ type: 'notice', tone: 'info', message: 'x'.repeat(MAX_NOTICE_LENGTH + 1) })
    ).toBeNull();
    expect(parseHostMessage({ type: 'notice', tone: 'info', message: 5 })).toBeNull();
  });

  it('validates load-start, load-complete and load-error boundaries', () => {
    expect(parseHostMessage({ type: 'load-start', rev: REV, size: 1 })).toEqual({
      type: 'load-start',
      rev: REV,
      size: 1
    });
    expect(parseHostMessage({ type: 'load-start', rev: REV, size: MAX_PREVIEW_PDF_BYTES })).not.toBeNull();
    expect(parseHostMessage({ type: 'load-complete', rev: REV, size: 10 })).toEqual({
      type: 'load-complete',
      rev: REV,
      size: 10
    });
    expect(parseHostMessage({ type: 'load-error', rev: REV, message: 'failed' })).toEqual({
      type: 'load-error',
      rev: REV,
      message: 'failed'
    });
    for (const bad of [
      { type: 'load-start', rev: REV, size: 0 },
      { type: 'load-start', rev: REV, size: -1 },
      { type: 'load-start', rev: REV, size: MAX_PREVIEW_PDF_BYTES + 1 },
      { type: 'load-start', rev: REV, size: 1.5 },
      { type: 'load-start', rev: 'bad', size: 1 },
      { type: 'load-complete', rev: REV, size: 0 },
      { type: 'load-complete', rev: 'bad', size: 1 },
      { type: 'load-error', rev: REV, message: '' },
      { type: 'load-error', rev: 'bad', message: 'x' },
      { type: 'load-error', rev: REV, message: 'x'.repeat(MAX_NOTICE_LENGTH + 1) }
    ]) {
      expect(parseHostMessage(bad)).toBeNull();
    }
  });

  it('accepts only bounded ArrayBuffer chunks within the revision size', () => {
    const data = new Uint8Array([1, 2, 3]).buffer;
    expect(parseHostMessage({ type: 'chunk', rev: REV, offset: 0, size: 3, data })).toEqual({
      type: 'chunk',
      rev: REV,
      offset: 0,
      size: 3,
      data
    });
    const big = new Uint8Array(PREVIEW_CHUNK_BYTES).buffer;
    expect(
      parseHostMessage({ type: 'chunk', rev: REV, offset: 0, size: PREVIEW_CHUNK_BYTES, data: big })
    ).not.toBeNull();
    expect(
      parseHostMessage({ type: 'chunk', rev: REV, offset: 1, size: PREVIEW_CHUNK_BYTES, data: big })
    ).toBeNull();
    for (const bad of [
      { type: 'chunk', rev: REV, offset: 0, size: 3, data: new Uint8Array([1, 2, 3]) },
      { type: 'chunk', rev: REV, offset: 0, size: 3, data: 'abc' },
      { type: 'chunk', rev: REV, offset: 0, size: 3, data: null },
      { type: 'chunk', rev: REV, offset: 0, size: 3, data: new ArrayBuffer(0) },
      { type: 'chunk', rev: REV, offset: 0, size: 3, data: new Uint8Array(4).buffer },
      { type: 'chunk', rev: REV, offset: 2, size: 3, data: new Uint8Array(2).buffer },
      { type: 'chunk', rev: REV, offset: -1, size: 3, data },
      { type: 'chunk', rev: REV, offset: 0, size: 3, data: new Uint8Array(MAX_NOTICE_LENGTH).buffer },
      {
        type: 'chunk',
        rev: REV,
        offset: 0,
        size: MAX_PREVIEW_PDF_BYTES + 1,
        data
      }
    ]) {
      expect(parseHostMessage(bad)).toBeNull();
    }
    const tooLarge = new Uint8Array(PREVIEW_CHUNK_BYTES + 1).buffer;
    expect(
      parseHostMessage({ type: 'chunk', rev: REV, offset: 0, size: PREVIEW_CHUNK_BYTES + 1, data: tooLarge })
    ).toBeNull();
  });

  it('parses highlight geometry strictly', () => {
    const highlight = { rev: REV, page: 1, x: 10, y: 20, width: 100, height: 12 };
    expect(parseHostMessage({ type: 'highlight', ...highlight })).toEqual({ type: 'highlight', ...highlight });
    expect(parseHostMessage({ type: 'highlight', rev: REV, page: 2, x: -5, y: 0, width: 0, height: 0 })).toEqual({
      type: 'highlight',
      rev: REV,
      page: 2,
      x: -5,
      y: 0,
      width: 0,
      height: 0
    });
    expect(
      parseHostMessage({ type: 'highlight', rev: REV, page: MAX_SYNC_PAGE, x: 0, y: 0, width: 1, height: 1 })
    ).not.toBeNull();
    expect(parsePreviewHighlight(null)).toBeNull();
    for (const bad of [
      { ...highlight, page: 0 },
      { ...highlight, page: MAX_SYNC_PAGE + 1 },
      { ...highlight, page: 1.5 },
      { ...highlight, x: -1001 },
      { ...highlight, y: MAX_SYNC_POINTS + 1 },
      { ...highlight, width: -1 },
      { ...highlight, height: Number.NaN },
      { ...highlight, rev: 'bad' }
    ]) {
      expect(parsePreviewHighlight(bad)).toBeNull();
    }
  });
});

describe('webview to host messages', () => {
  it('accepts build requests without paths, options or commands', () => {
    for (const type of ['compile', 'stop']) {
      expect(parseWebviewMessage({ type })).toEqual({ type });
      expect(parseWebviewMessage({ type, file: 'other.tex' })).toBeNull();
      expect(parseWebviewMessage({ type, trusted: true })).toBeNull();
    }
  });

  it('accepts ready, refresh, loaded and load-failed', () => {
    expect(parseWebviewMessage({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseWebviewMessage({ type: 'refresh' })).toEqual({ type: 'refresh' });
    expect(parseWebviewMessage({ type: 'loaded', rev: REV })).toEqual({ type: 'loaded', rev: REV });
    expect(parseWebviewMessage({ type: 'load-failed', rev: REV })).toEqual({ type: 'load-failed', rev: REV });
    for (const bad of [
      null,
      undefined,
      [],
      'ready',
      { type: 'loaded' },
      { type: 'loaded', rev: '../x' },
      { type: 'load-failed', rev: '' },
      { type: 'unknown' }
    ]) {
      expect(parseWebviewMessage(bad)).toBeNull();
    }
  });

  it('accepts bounded reverse-sync requests only', () => {
    expect(parseWebviewMessage({ type: 'reverse-sync', rev: REV, page: 3, x: 12.5, y: 44 })).toEqual({
      type: 'reverse-sync',
      rev: REV,
      page: 3,
      x: 12.5,
      y: 44
    });
    for (const bad of [
      { type: 'reverse-sync', rev: REV, page: 0, x: 0, y: 0 },
      { type: 'reverse-sync', rev: REV, page: 2.5, x: 0, y: 0 },
      { type: 'reverse-sync', rev: REV, page: MAX_SYNC_PAGE + 1, x: 0, y: 0 },
      { type: 'reverse-sync', rev: REV, page: 1, x: -1, y: 0 },
      { type: 'reverse-sync', rev: REV, page: 1, x: 0, y: MAX_SYNC_POINTS + 1 },
      { type: 'reverse-sync', rev: REV, page: 1, x: Number.POSITIVE_INFINITY, y: 0 },
      { type: 'reverse-sync', rev: REV, page: 1, x: 0, y: 0, file: '/etc/passwd' },
      { type: 'reverse-sync', rev: 'bad', page: 1, x: 0, y: 0 }
    ]) {
      if (bad.file) {
        // Extra properties are ignored; the parsed request still contains only geometry.
        expect(parseWebviewMessage(bad)).toEqual({ type: 'reverse-sync', rev: REV, page: 1, x: 0, y: 0 });
      } else {
        expect(parseWebviewMessage(bad)).toBeNull();
      }
    }
  });
});
