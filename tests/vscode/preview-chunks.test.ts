import { describe, expect, it } from 'vitest';
import {
  MAX_CORE_RANGE_BYTES,
  PreviewChunkError,
  isPreviewChunkError,
  normalizeChunkBytes,
  streamRevisionChunks,
  type RevisionRangeResult
} from '../../vscode/src/preview-chunks.js';

const REV = 'rev-abc123';

function sourceFor(bytes: Uint8Array, initialRev = REV) {
  const state = { rev: initialRev as string | null };
  const calls: Array<{ rev: string; offset: number; length: number }> = [];
  let hook: (() => void) | null = null;
  return {
    state,
    calls,
    setHook(fn: (() => void) | null) {
      hook = fn;
    },
    getPdfInfo: () => (state.rev === null ? null : { rev: state.rev }),
    async readRevisionRange(rev: string, offset: number, length: number): Promise<RevisionRangeResult | null> {
      calls.push({ rev, offset, length });
      hook?.();
      if (rev !== state.rev) return null;
      const end = Math.min(bytes.byteLength, offset + length);
      return { bytes: bytes.slice(offset, end), offset, size: bytes.byteLength };
    }
  };
}

async function expectChunkError(promise: Promise<unknown>, code: string): Promise<void> {
  let error: unknown;
  try {
    await promise;
  } catch (err) {
    error = err;
  }
  expect(isPreviewChunkError(error)).toBe(true);
  expect((error as PreviewChunkError).code).toBe(code);
}

describe('preview chunk normalization', () => {
  it('bounds chunk sizes to the core revision range limit', () => {
    expect(normalizeChunkBytes(undefined)).toBe(256 * 1024);
    expect(normalizeChunkBytes(0)).toBe(256 * 1024);
    expect(normalizeChunkBytes(-5)).toBe(256 * 1024);
    expect(normalizeChunkBytes(Number.NaN)).toBe(256 * 1024);
    expect(normalizeChunkBytes(1024.9)).toBe(1024);
    expect(normalizeChunkBytes(MAX_CORE_RANGE_BYTES * 10)).toBe(MAX_CORE_RANGE_BYTES);
  });
});

describe('streamRevisionChunks', () => {
  it('streams a revision in strictly ordered, bounded, independent ArrayBuffers', async () => {
    const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
    const source = sourceFor(bytes);
    const chunks: Array<{ offset: number; size: number; data: ArrayBuffer }> = [];
    const total = await streamRevisionChunks(source, REV, {
      chunkBytes: 300,
      onChunk: (offset, size, data) => {
        chunks.push({ offset, size, data });
      }
    });
    expect(total).toBe(1000);
    expect(source.calls).toEqual([
      { rev: REV, offset: 0, length: 300 },
      { rev: REV, offset: 300, length: 300 },
      { rev: REV, offset: 600, length: 300 },
      { rev: REV, offset: 900, length: 100 }
    ]);
    expect(chunks.map(chunk => chunk.offset)).toEqual([0, 300, 600, 900]);
    expect(chunks.map(chunk => chunk.size)).toEqual([1000, 1000, 1000, 1000]);
    expect(chunks.map(chunk => chunk.data.byteLength)).toEqual([300, 300, 300, 100]);
    for (const chunk of chunks) expect(chunk.data).toBeInstanceOf(ArrayBuffer);
    const joined = new Uint8Array(1000);
    for (const chunk of chunks) joined.set(new Uint8Array(chunk.data), chunk.offset);
    expect(Array.from(joined)).toEqual(Array.from(bytes));
  });

  it('handles exact multiples, a single-byte PDF and a single-chunk PDF', async () => {
    for (const [size, chunkBytes] of [
      [600, 300],
      [1, 300],
      [300, 300],
      [299, 300]
    ] as const) {
      const bytes = new Uint8Array(size).fill(7);
      const source = sourceFor(bytes);
      const offsets: number[] = [];
      const total = await streamRevisionChunks(source, REV, {
        chunkBytes,
        onChunk: offset => {
          offsets.push(offset);
        }
      });
      expect(total).toBe(size);
      expect(offsets[0]).toBe(0);
      expect(offsets.length).toBe(Math.ceil(size / chunkBytes));
      expect(source.calls.at(-1)?.offset).toBe((offsets.length - 1) * chunkBytes);
    }
  });

  it('awaits asynchronous chunk delivery before requesting the next chunk', async () => {
    const source = sourceFor(new Uint8Array(10).fill(1));
    const events: string[] = [];
    await streamRevisionChunks(source, REV, {
      chunkBytes: 4,
      onChunk: async offset => {
        events.push(`start:${offset}`);
        await Promise.resolve();
        events.push(`end:${offset}`);
      }
    });
    expect(events).toEqual(['start:0', 'end:0', 'start:4', 'end:4', 'start:8', 'end:8']);
    expect(source.calls.map(call => call.offset)).toEqual([0, 4, 8]);
  });

  it('stops when onChunk returns false and reports aborted', async () => {
    const source = sourceFor(new Uint8Array(10).fill(1));
    await expectChunkError(
      streamRevisionChunks(source, REV, {
        chunkBytes: 4,
        onChunk: () => false
      }),
      'aborted'
    );
    expect(source.calls.length).toBe(1);
  });

  it('rejects invalid revisions before reading', async () => {
    const source = sourceFor(new Uint8Array(4));
    await expectChunkError(
      streamRevisionChunks(source, '../bad', {
        onChunk: () => undefined
      }),
      'invalid_data'
    );
    expect(source.calls.length).toBe(0);
  });

  it('pins the revision before and after every asynchronous read', async () => {
    const bytes = new Uint8Array(10).fill(1);

    // A revision switch during the first read discards the range and stops.
    const during = sourceFor(bytes);
    during.setHook(() => {
      during.state.rev = 'rev-other1';
    });
    const receivedDuring: number[] = [];
    await expectChunkError(
      streamRevisionChunks(during, REV, {
        chunkBytes: 4,
        onChunk: offset => {
          receivedDuring.push(offset);
        }
      }),
      'stale_revision'
    );
    expect(receivedDuring).toEqual([]);

    // A revision switch after the first chunk stops before requesting the next one.
    const between = sourceFor(bytes);
    const receivedBetween: number[] = [];
    await expectChunkError(
      streamRevisionChunks(between, REV, {
        chunkBytes: 4,
        onChunk: offset => {
          receivedBetween.push(offset);
          if (offset === 0) between.state.rev = 'rev-other2';
        }
      }),
      'stale_revision'
    );
    expect(receivedBetween).toEqual([0]);
    expect(between.calls.length).toBe(1);

    // The revision already changing before the first read reports stale, not unavailable.
    const before = sourceFor(bytes);
    before.state.rev = 'rev-other3';
    await expectChunkError(
      streamRevisionChunks(before, REV, {
        onChunk: () => undefined
      }),
      'stale_revision'
    );
    expect(before.calls.length).toBe(0);

    // Missing PDF info is also a stale revision.
    const missing = sourceFor(bytes);
    missing.state.rev = null;
    await expectChunkError(
      streamRevisionChunks(missing, REV, {
        onChunk: () => undefined
      }),
      'stale_revision'
    );
  });

  it('rejects PDFs over the maximum size without delivering a chunk', async () => {
    const source = sourceFor(new Uint8Array(20));
    const received: number[] = [];
    await expectChunkError(
      streamRevisionChunks(source, REV, {
        chunkBytes: 8,
        maxBytes: 19,
        onChunk: offset => {
          received.push(offset);
        }
      }),
      'too_large'
    );
    expect(received).toEqual([]);
    expect(source.calls.length).toBe(1);
  });

  it('accepts a PDF exactly at the maximum size', async () => {
    const source = sourceFor(new Uint8Array(19));
    const total = await streamRevisionChunks(source, REV, {
      chunkBytes: 8,
      maxBytes: 19,
      onChunk: () => undefined
    });
    expect(total).toBe(19);
  });

  it('reports unavailable when the revision store returns null', async () => {
    const source = {
      getPdfInfo: () => ({ rev: REV }),
      readRevisionRange: async (): Promise<RevisionRangeResult | null> => null
    };
    await expectChunkError(streamRevisionChunks(source, REV, { onChunk: () => undefined }), 'unavailable');
  });

  it('rejects malformed range results', async () => {
    const cases: Array<(offset: number, length: number) => RevisionRangeResult> = [
      (offset, length) => ({ bytes: new Uint8Array(length), offset: offset + 1, size: 10 }),
      () => ({ bytes: new Uint8Array(0), offset: 0, size: 10 }),
      (offset, length) => ({ bytes: new Uint8Array(length + 1), offset, size: 10 }),
      (offset, length) => ({ bytes: new Uint8Array(length), offset, size: 0 }),
      (offset, length) => ({ bytes: new Uint8Array(length), offset, size: -1 }),
      (offset, length) => ({ bytes: new Uint8Array(length), offset, size: 5.5 }),
      offset => ({ bytes: 'not-bytes' as unknown as Uint8Array, offset, size: 10 }),
      (offset, length) => ({ bytes: new Uint8Array(length), offset, size: 3 })
    ];
    for (const build of cases) {
      const received: number[] = [];
      const source = {
        getPdfInfo: () => ({ rev: REV }),
        readRevisionRange: async (_rev: string, offset: number, length: number) => build(offset, length)
      };
      await expectChunkError(
        streamRevisionChunks(source, REV, {
          chunkBytes: 4,
          onChunk: offset => {
            received.push(offset);
          }
        }),
        'invalid_data'
      );
      expect(received.length).toBeLessThanOrEqual(1);
    }
  });

  it('detects a size change between chunks', async () => {
    const source = {
      getPdfInfo: () => ({ rev: REV }),
      readRevisionRange: async (_rev: string, offset: number, length: number): Promise<RevisionRangeResult> => ({
        bytes: new Uint8Array(length),
        offset,
        size: offset === 0 ? 10 : 12
      })
    };
    const received: number[] = [];
    await expectChunkError(
      streamRevisionChunks(source, REV, {
        chunkBytes: 4,
        onChunk: offset => {
          received.push(offset);
        }
      }),
      'invalid_data'
    );
    expect(received).toEqual([0]);
  });

  it('stops on an aborted signal or an inactive predicate', async () => {
    const bytes = new Uint8Array(10).fill(1);

    const aborted = new AbortController();
    aborted.abort();
    const source1 = sourceFor(bytes);
    const received1: number[] = [];
    await expectChunkError(
      streamRevisionChunks(source1, REV, {
        chunkBytes: 4,
        signal: aborted.signal,
        onChunk: offset => {
          received1.push(offset);
        }
      }),
      'aborted'
    );
    expect(source1.calls.length).toBe(0);
    expect(received1).toEqual([]);

    const source2 = sourceFor(bytes);
    const abortDuring = new AbortController();
    const received2: number[] = [];
    await expectChunkError(
      streamRevisionChunks(source2, REV, {
        chunkBytes: 4,
        signal: abortDuring.signal,
        onChunk: async offset => {
          received2.push(offset);
          if (offset === 0) abortDuring.abort();
        }
      }),
      'aborted'
    );
    expect(received2).toEqual([0]);
    expect(source2.calls.length).toBe(1);

    const source3 = sourceFor(bytes);
    let active = true;
    const received3: number[] = [];
    await expectChunkError(
      streamRevisionChunks(source3, REV, {
        chunkBytes: 4,
        isActive: () => active,
        onChunk: offset => {
          received3.push(offset);
          if (offset === 0) active = false;
        }
      }),
      'aborted'
    );
    expect(received3).toEqual([0]);
    expect(source3.calls.length).toBe(1);
  });

  it('copies pooled views into standalone ArrayBuffers', async () => {
    const backing = new ArrayBuffer(32);
    const full = new Uint8Array(backing);
    for (let i = 0; i < full.length; i++) full[i] = i + 1;
    const source = {
      getPdfInfo: () => ({ rev: REV }),
      readRevisionRange: async (_rev: string, offset: number, length: number): Promise<RevisionRangeResult> => ({
        bytes: new Uint8Array(backing, 4 + offset, length),
        offset,
        size: 8
      })
    };
    const chunks: ArrayBuffer[] = [];
    await streamRevisionChunks(source, REV, {
      chunkBytes: 4,
      onChunk: (_offset, _size, data) => {
        chunks.push(data);
      }
    });
    expect(chunks.map(buffer => buffer.byteLength)).toEqual([4, 4]);
    expect(Array.from(new Uint8Array(chunks[0] as ArrayBuffer))).toEqual([5, 6, 7, 8]);
    expect(Array.from(new Uint8Array(chunks[1] as ArrayBuffer))).toEqual([9, 10, 11, 12]);
    full.fill(0);
    expect(Array.from(new Uint8Array(chunks[0] as ArrayBuffer))).toEqual([5, 6, 7, 8]);
  });
});
