/**
 * Bounded, ordered, revision-pinned PDF byte streaming from the core revision store.
 * Kept free of `vscode` so the host controller and unit tests share the same guards.
 */
import { MAX_PREVIEW_PDF_BYTES, PREVIEW_CHUNK_BYTES, isValidRevision } from './preview-protocol.js';

export const MAX_CORE_RANGE_BYTES = 384 * 1024;

export interface RevisionRangeResult {
  bytes: Uint8Array;
  offset: number;
  size: number;
}

export interface RevisionRangeSource {
  getPdfInfo(): { rev: string } | null;
  readRevisionRange(rev: string, offset: number, length: number): Promise<RevisionRangeResult | null>;
}

export type PreviewChunkFailure = 'aborted' | 'stale_revision' | 'unavailable' | 'too_large' | 'invalid_data';

export class PreviewChunkError extends Error {
  readonly code: PreviewChunkFailure;

  constructor(code: PreviewChunkFailure, message: string) {
    super(message);
    this.name = 'PreviewChunkError';
    this.code = code;
  }
}

export function isPreviewChunkError(error: unknown): error is PreviewChunkError {
  return error instanceof PreviewChunkError;
}

export interface StreamRevisionOptions {
  /** Bytes requested per bounded core range read. Defaults to 256 KiB. */
  chunkBytes?: number;
  /** Reject PDFs larger than this. Defaults to 256 MiB. */
  maxBytes?: number;
  signal?: AbortSignal;
  /** Extra cancellation predicate (webview epoch, visibility, active load token). */
  isActive?: () => boolean;
  /**
   * Receives each chunk in strict offset order. Return `false` (or a promise of `false`) to stop
   * the transfer, for example when the webview refused delivery.
   */
  onChunk: (offset: number, totalSize: number, data: ArrayBuffer) => boolean | void | Promise<boolean | void>;
}

/** Validates and bounds the requested chunk size against the core range limit. */
export function normalizeChunkBytes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return PREVIEW_CHUNK_BYTES;
  const truncated = Math.trunc(value);
  if (truncated <= 0) return PREVIEW_CHUNK_BYTES;
  return Math.min(truncated, MAX_CORE_RANGE_BYTES);
}

function normalizeMaxBytes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return MAX_PREVIEW_PDF_BYTES;
  return Math.min(Math.trunc(value), MAX_PREVIEW_PDF_BYTES);
}

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  // Copy out of a potentially larger pooled Buffer so only the chunk bytes cross the boundary.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function isByteArray(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array;
}

/**
 * Reads one stored PDF revision in bounded, strictly ordered chunks. Revision pinning is checked
 * before and after every asynchronous range read; a new build, missing revision or cancellation
 * stops the transfer with a typed {@link PreviewChunkError}.
 */
export async function streamRevisionChunks(
  source: RevisionRangeSource,
  rev: string,
  options: StreamRevisionOptions
): Promise<number> {
  if (!isValidRevision(rev)) {
    throw new PreviewChunkError('invalid_data', 'Invalid PDF revision identifier.');
  }
  const chunkBytes = normalizeChunkBytes(options.chunkBytes);
  const maxBytes = normalizeMaxBytes(options.maxBytes);
  const check = (): void => {
    if (options.signal?.aborted) throw new PreviewChunkError('aborted', 'Preview load cancelled.');
    if (options.isActive && !options.isActive()) {
      throw new PreviewChunkError('aborted', 'Preview load cancelled.');
    }
    const info = source.getPdfInfo();
    if (!info || info.rev !== rev) {
      throw new PreviewChunkError('stale_revision', 'The PDF revision is no longer current.');
    }
  };

  check();
  let offset = 0;
  let totalSize: number | null = null;

  for (;;) {
    check();
    if (totalSize !== null && offset >= totalSize) break;
    const limit = totalSize === null ? chunkBytes : Math.min(chunkBytes, totalSize - offset);
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      throw new PreviewChunkError('invalid_data', 'Incomplete PDF data.');
    }
    const range = await source.readRevisionRange(rev, offset, limit);
    check();
    if (!range || typeof range !== 'object') {
      throw new PreviewChunkError('unavailable', 'The PDF revision is unavailable.');
    }
    if (!Number.isSafeInteger(range.size) || range.size <= 0) {
      throw new PreviewChunkError('invalid_data', 'Invalid PDF size.');
    }
    if (range.size > maxBytes) {
      throw new PreviewChunkError('too_large', 'The PDF exceeds the preview size limit.');
    }
    if (totalSize === null) {
      totalSize = range.size;
    } else if (range.size !== totalSize) {
      throw new PreviewChunkError('invalid_data', 'The PDF size changed during transfer.');
    }
    if (range.offset !== offset) {
      throw new PreviewChunkError('invalid_data', 'PDF chunk offset mismatch.');
    }
    if (!isByteArray(range.bytes)) {
      throw new PreviewChunkError('invalid_data', 'Invalid PDF chunk data.');
    }
    const length = range.bytes.byteLength;
    if (length <= 0) {
      throw new PreviewChunkError('invalid_data', 'Empty PDF chunk.');
    }
    if (length > limit || offset + length > totalSize) {
      throw new PreviewChunkError('invalid_data', 'PDF chunk exceeds the revision bounds.');
    }

    const delivered = await options.onChunk(offset, totalSize, copyToArrayBuffer(range.bytes));
    if (delivered === false) {
      throw new PreviewChunkError('aborted', 'Preview load cancelled.');
    }
    offset += length;
  }

  if (totalSize === null || offset !== totalSize) {
    throw new PreviewChunkError('invalid_data', 'Incomplete PDF data.');
  }
  return totalSize;
}
