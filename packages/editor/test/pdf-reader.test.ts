import { describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { findPattern, findOnPage, PdfMatches } from '../src/pdf-find.js';
import { PdfPageText, type PageText } from '../src/pdf-page-text.js';
import { PdfSearch } from '../src/pdf-search.js';
import { resolveDestination } from '../src/pdf-destination.js';

const run = (str: string, hasEOL = false) => ({ str, hasEOL });

function deferredText() {
  let resolve!: (content: PageText) => void;
  const promise = new Promise<PageText>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('PDF matches', () => {
  it('treats user input as literal text and keeps UTF-16 offsets across runs and line breaks', () => {
    const pattern = findPattern(' (x+y)  [3] ')!;
    const mark = vi.fn();
    expect(findOnPage([run('🌍 (x+'), run('Y)', true), run('[3] text')], pattern, mark)).toBe(1);
    expect(mark.mock.calls).toEqual([
      [0, 3, 6, 0],
      [1, 0, 2, 0],
      [2, 0, 3, 0]
    ]);
    expect(findOnPage([run('(x+y) [3]  (x+y) [3]')], pattern)).toBe(2);
    expect(findOnPage([run('xxxy 3')], pattern)).toBe(0);
    expect(findPattern('  ')).toBeNull();
  });

  it('does not insert spaces into Chinese across lines', () => {
    expect(findOnPage([run('论文', true), run('引用')], findPattern('论文引用')!)).toBe(1);
  });

  it('wraps results and skips consecutive empty pages without retaining per-hit records', () => {
    const matches = new PdfMatches();
    expect(matches.move(1)).toBeNull();
    for (const count of [0, 2, 0, 0, 1, 0]) matches.add(count);
    expect(matches.move(0)).toEqual({ page: 2, index: 0 });
    expect(matches.move(-1)).toEqual({ page: 5, index: 0 });
    expect(matches.move(-1)).toEqual({ page: 2, index: 1 });
    expect(matches.move(1)).toEqual({ page: 5, index: 0 });
    expect(matches.move(1)).toEqual({ page: 2, index: 0 });
  });

  it('discards stale extraction and resumes a suspended scan without jumping back', async () => {
    vi.useFakeTimers();
    try {
      const content = { items: [run('target target')] } as PageText;
      const stale = deferredText();
      const paused = deferredText();
      const text = vi
        .fn(async (_page: number) => content)
        .mockReturnValueOnce(stale.promise)
        .mockResolvedValueOnce(content)
        .mockReturnValueOnce(paused.promise);
      const highlight = vi.fn();
      const status = vi.fn();
      const search = new PdfSearch({
        text,
        pageCount: 2,
        highlight,
        status,
        empty: 'None',
        incomplete: 'Partial'
      });
      search.setQuery('old');
      await vi.advanceTimersByTimeAsync(200);
      search.setQuery('target');
      await vi.advanceTimersByTimeAsync(200);
      stale.resolve(content);
      await vi.advanceTimersByTimeAsync(1);
      search.move(1);
      expect(highlight.mock.lastCall?.[1]).toEqual({ page: 1, index: 1 });
      search.suspend(true);
      paused.resolve(content);
      await vi.advanceTimersByTimeAsync(5);
      expect(status).toHaveBeenLastCalledWith('2 / 2 …', true);
      search.suspend(false);
      await vi.advanceTimersByTimeAsync(5);
      expect(status).toHaveBeenLastCalledWith('2 / 4', true);
      expect(highlight.mock.lastCall?.[1]).toEqual({ page: 1, index: 1 });
      expect(text.mock.calls.flat()).toEqual([1, 1, 2, 2]);
      search.move(1);
      expect(highlight.mock.lastCall?.[1]).toEqual({ page: 2, index: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('document-local navigation', () => {
  const doc = {
    numPages: 3,
    getDestination: async (name: string) =>
      name === 'cite.a' ? [{ num: 9, gen: 0 }, { name: 'XYZ' }, 40, 720, null] : null,
    getPageIndex: async () => 2
  } as unknown as PDFDocumentProxy;
  const page = async (pageNumber: number) =>
    ({
      pageNumber,
      view: [10, 20, 610, 820],
      getViewport: () => ({
        width: 600,
        height: 800,
        convertToViewportPoint: (x: number, y: number) => [x - 10, 820 - y]
      })
    }) as unknown as PDFPageProxy;

  it('resolves named references, zero-based page numbers, rectangles and fit modes', async () => {
    const proxy = await page(3);
    const acquire = vi.fn(async () => proxy);
    const resolved = await resolveDestination(doc, 'cite.a', acquire);
    expect(acquire).toHaveBeenCalledExactlyOnceWith(3);
    expect(resolved?.page).toBe(proxy);
    expect(resolved).toMatchObject({ citation: true, x: 30, y: 100 });
    expect(await resolveDestination(doc, [0, { name: 'FitH' }, 620], page)).toMatchObject({
      page: { pageNumber: 1 },
      citation: false,
      x: 0,
      y: 200
    });
    expect(await resolveDestination(doc, [1, { name: 'FitR' }, 25, 580, 95, 770], page)).toMatchObject({
      page: { pageNumber: 2 },
      x: 15,
      y: 50
    });
    expect(await resolveDestination(doc, [2, { name: 'Fit' }], page)).toMatchObject({
      page: { pageNumber: 3 },
      x: 0,
      y: 0
    });
  });
  it('ignores unresolved or out-of-document destinations and cancelled page acquisition', async () => {
    for (const dest of [
      'unknown',
      [],
      [3, { name: 'Fit' }],
      [-1, { name: 'Fit' }],
      [1, { name: 'XYZ' }, 0, NaN],
      [1, { name: 'URI' }]
    ]) {
      expect(await resolveDestination(doc, dest, page)).toBeNull();
    }
    expect(await resolveDestination(doc, 'cite.a', async () => null)).toBeNull();
  });
});

describe('PDF page text lifecycle', () => {
  const content = {
    items: [
      { type: 'beginMarkedContent', tag: 'P' },
      { str: 'Paper', transform: [0, 0, 0, 0, 0, 0], width: 0, height: 0 },
      { str: '[7]', transform: [10, 0, 0, 10, 42, 270], width: 16, height: 10 }
    ]
  } as PageText;
  const page = (pageNumber: number, getTextContent = vi.fn(async () => content)) =>
    ({
      pageNumber,
      getTextContent,
      getViewport: () => ({ transform: [1, 0, 0, -1, 0, 300] })
    }) as unknown as PDFPageProxy;

  it('shares concurrent reads and lets the visible layer own the completed text', async () => {
    const pending = deferredText();
    const load = vi.fn(() => pending.promise);
    const proxy = page(1, load);
    let layer: Promise<PageText> | undefined;
    const source = new PdfPageText(() => layer);
    const text = source.read(proxy);
    const boxes = source.boxes(proxy);
    expect(source.read(proxy)).toBe(text);
    expect(load).toHaveBeenCalledOnce();
    pending.resolve(content);
    expect(await boxes).toEqual([{ text: '[7]', x0: 42, x1: 58, y0: 20, y1: 30 }]);
    layer = text;
    expect(source.read(proxy)).toBe(text);
    layer = undefined;
    expect(source.boxes(proxy)).toBe(boxes);
    await source.read(proxy);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('evicts least recently used coordinates and clears them on suspension', async () => {
    const source = new PdfPageText(() => undefined);
    const pages = Array.from({ length: 5 }, (_, i) => page(i + 1));
    for (const p of pages.slice(0, 4)) await source.boxes(p);
    await source.boxes(pages[0]);
    await source.boxes(pages[4]);
    await source.boxes(pages[1]);
    expect(pages[0].getTextContent).toHaveBeenCalledOnce();
    expect(pages[1].getTextContent).toHaveBeenCalledTimes(2);
    source.clear();
    await source.boxes(pages[0]);
    expect(pages[0].getTextContent).toHaveBeenCalledTimes(2);
  });

  it('retries failed extraction without poisoning later navigation', async () => {
    const load = vi.fn(async () => content).mockRejectedValueOnce(new Error('cancelled'));
    const source = new PdfPageText(() => undefined);
    const proxy = page(1, load);
    await expect(source.boxes(proxy)).rejects.toThrow('cancelled');
    expect(await source.boxes(proxy)).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
