/**
 * Pure helpers for long-document PDF page layout and bounded page acquisition. Kept free of
 * DOM and PDF.js dependencies so the viewer and unit tests share the same behavior.
 */

export interface PageSpan {
  /** 1-based page number. */
  page: number;
  /** Offset of the page top from the scrollable content origin, in CSS pixels. */
  top: number;
  /** On-screen page height, in CSS pixels. */
  height: number;
}

export interface PageSpanSource {
  readonly length: number;
  span(index: number): PageSpan;
}

export interface ViewportAnchor {
  page: number;
  fraction: number;
}

export function arraySpanSource(spans: readonly PageSpan[]): PageSpanSource {
  return { length: spans.length, span: index => spans[index] as PageSpan };
}

/** Finds the last span whose top is at or above `offset`; returns -1 before the first span. */
export function findSpanIndexAtOffset(source: PageSpanSource, offset: number): number {
  let lo = 0;
  let hi = source.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const span = source.span(mid);
    if (span.top <= offset) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Captures the reading position under the viewport top as a page number and a fraction of
 * that page's height. Negative fractions and fractions above 1 represent the top padding and
 * the gap after a page; restoring an unchanged layout reproduces the exact scroll offset.
 */
export function captureViewportAnchor(source: PageSpanSource, scrollTop: number): ViewportAnchor | null {
  if (source.length === 0) return null;
  let index = findSpanIndexAtOffset(source, scrollTop);
  if (index < 0) index = 0;
  const span = source.span(index);
  return { page: span.page, fraction: (scrollTop - span.top) / Math.max(1, span.height) };
}

/** Scroll offset that places the captured anchor back under the viewport top. */
export function anchorScrollTop(source: PageSpanSource, anchor: ViewportAnchor): number {
  if (source.length === 0) return 0;
  let lo = 0;
  let hi = source.length - 1;
  let index = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const page = source.span(mid).page;
    if (page === anchor.page) {
      index = mid;
      break;
    }
    if (page < anchor.page) lo = mid + 1;
    else hi = mid - 1;
  }
  if (index < 0) index = anchor.page < source.span(0).page ? 0 : source.length - 1;
  const span = source.span(index);
  return span.top + anchor.fraction * Math.max(1, span.height);
}

export interface SpanRange {
  /** First visible span index, inclusive. */
  start: number;
  /** Last visible span index, exclusive. */
  end: number;
}

/** Half-open index range of spans intersecting [top, bottom]. Spans must be sorted. */
export function visibleSpanRange(source: PageSpanSource, top: number, bottom: number): SpanRange {
  let lo = 0;
  let hi = source.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const span = source.span(mid);
    if (span.top + span.height < top) lo = mid + 1;
    else hi = mid;
  }
  const start = lo;
  lo = start;
  hi = source.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (source.span(mid).top <= bottom) lo = mid + 1;
    else hi = mid;
  }
  return { start, end: lo };
}

export type PageAcquisitionPriority = 'urgent' | 'background';

export interface PageAcquisitionSchedulerOptions {
  /** Maximum number of concurrent page loads. Defaults to 2. */
  concurrency?: number;
  /** Yields between acquisition waves so rendering and input are not starved. */
  yieldBetween?: () => Promise<void>;
}

interface PendingPage<T> {
  promise: Promise<T | null>;
  resolve: (value: T | null) => void;
}

/**
 * Deduplicates page loads, bounds concurrency, lets urgent (visible/current) requests jump
 * ahead of deferred pages and resolves pending requests with null after cancellation so a
 * superseded revision never applies late results.
 */
export class PageAcquisitionScheduler<T> {
  private readonly load: (pageNumber: number) => Promise<T>;
  private readonly concurrency: number;
  private readonly yieldBetween: () => Promise<void>;
  private readonly urgent: number[] = [];
  private readonly background: number[] = [];
  private readonly pending = new Map<number, PendingPage<T>>();
  private active = 0;
  private cancelled = false;

  constructor(load: (pageNumber: number) => Promise<T>, options: PageAcquisitionSchedulerOptions = {}) {
    this.load = load;
    const concurrency = Math.floor(Number(options.concurrency));
    this.concurrency = Number.isFinite(concurrency) && concurrency >= 1 ? concurrency : 2;
    this.yieldBetween = options.yieldBetween ?? (() => new Promise<void>(resolve => setTimeout(resolve, 0)));
  }

  get inFlight(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }

  request(pageNumber: number, priority: PageAcquisitionPriority = 'background'): Promise<T | null> {
    if (this.cancelled) return Promise.resolve(null);
    const existing = this.pending.get(pageNumber);
    if (existing) {
      if (priority === 'urgent') this.promote(pageNumber);
      return existing.promise;
    }
    let resolve!: (value: T | null) => void;
    const promise = new Promise<T | null>(r => {
      resolve = r;
    });
    this.pending.set(pageNumber, { promise, resolve });
    if (priority === 'urgent') this.urgent.push(pageNumber);
    else this.background.push(pageNumber);
    this.pump();
    return promise;
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.urgent.length = 0;
    this.background.length = 0;
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of entries) entry.resolve(null);
  }

  private promote(pageNumber: number): void {
    const backgroundIndex = this.background.indexOf(pageNumber);
    if (backgroundIndex >= 0) {
      this.background.splice(backgroundIndex, 1);
      this.urgent.unshift(pageNumber);
      return;
    }
    const urgentIndex = this.urgent.indexOf(pageNumber);
    if (urgentIndex > 0) {
      this.urgent.splice(urgentIndex, 1);
      this.urgent.unshift(pageNumber);
    }
  }

  private nextPage(): number | undefined {
    while (this.urgent.length > 0) {
      const page = this.urgent.shift() as number;
      if (this.pending.has(page)) return page;
    }
    while (this.background.length > 0) {
      const page = this.background.shift() as number;
      if (this.pending.has(page)) return page;
    }
    return undefined;
  }

  /**
   * Starts queued loads up to the concurrency bound. Called synchronously on every request and
   * after a settle yield, so a new urgent request starts immediately when a slot is free.
   */
  private pump(): void {
    if (this.cancelled) return;
    while (!this.cancelled && this.active < this.concurrency) {
      const page = this.nextPage();
      if (page === undefined) break;
      this.active++;
      try {
        this.load(page).then(
          value => this.settle(page, value),
          () => this.settle(page, null)
        );
      } catch {
        this.settle(page, null);
      }
    }
  }

  private settle(pageNumber: number, value: T | null): void {
    this.active = Math.max(0, this.active - 1);
    const entry = this.pending.get(pageNumber);
    if (entry) {
      this.pending.delete(pageNumber);
      entry.resolve(this.cancelled ? null : value);
    }
    if (this.cancelled) return;
    // Yield before the next wave so rendering and input are not starved by a long document.
    void this.yieldBetween().then(
      () => this.pump(),
      () => this.pump()
    );
  }
}
