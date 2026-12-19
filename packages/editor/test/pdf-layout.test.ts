import { describe, expect, it } from 'vitest';
import {
  PageAcquisitionScheduler,
  anchorScrollTop,
  arraySpanSource,
  captureViewportAnchor,
  findSpanIndexAtOffset,
  visibleSpanRange
} from '../src/pdf-layout.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('PDF scroll anchors and visible ranges', () => {
  const spans = [
    { page: 1, top: 14, height: 792 },
    { page: 2, top: 818, height: 400 },
    { page: 3, top: 1230, height: 300 }
  ];

  it('captures and restores the reading position across heterogeneous page sizes', () => {
    const source = arraySpanSource(spans);
    const anchor = captureViewportAnchor(source, 900);
    expect(anchor).toEqual({ page: 2, fraction: (900 - 818) / 400 });
    // Page 1 becomes taller: page 2 moves down by 120px, but the same page point stays at top.
    const resized = arraySpanSource([
      { page: 1, top: 14, height: 912 },
      { page: 2, top: 938, height: 400 },
      { page: 3, top: 1350, height: 300 }
    ]);
    expect(anchorScrollTop(resized, anchor!)).toBeCloseTo(938 + (82 / 400) * 400);
  });

  it('keeps the exact scroll offset for unchanged layouts, including gaps and top padding', () => {
    const source = arraySpanSource(spans);
    for (const offset of [0, 10, 14, 500, 818, 1210, 1300]) {
      const anchor = captureViewportAnchor(source, offset);
      expect(anchorScrollTop(source, anchor!)).toBeCloseTo(offset);
    }
  });

  it('finds visible spans and the page under an offset with binary search', () => {
    const source = arraySpanSource(spans);
    expect(findSpanIndexAtOffset(source, 0)).toBe(-1);
    expect(findSpanIndexAtOffset(source, 14)).toBe(0);
    expect(findSpanIndexAtOffset(source, 900)).toBe(1);
    expect(visibleSpanRange(source, 800, 1250)).toEqual({ start: 0, end: 3 });
    expect(visibleSpanRange(source, 850, 1200)).toEqual({ start: 1, end: 2 });
    expect(visibleSpanRange(source, 5000, 6000)).toEqual({ start: 3, end: 3 });
  });
});

describe('bounded page acquisition', () => {
  it('starts a second immediate request while the first load is still held', () => {
    const calls: number[] = [];
    const pending = new Map<number, ReturnType<typeof deferred<number>>>();
    const scheduler = new PageAcquisitionScheduler<number>(
      page => {
        calls.push(page);
        const d = deferred<number>();
        pending.set(page, d);
        return d.promise;
      },
      { concurrency: 2, yieldBetween: () => Promise.resolve() }
    );

    const first = scheduler.request(1, 'urgent');
    const second = scheduler.request(2, 'urgent');
    expect(calls).toEqual([1, 2]);
    expect(scheduler.inFlight).toBe(2);

    // Bounded: a third page waits for a slot.
    const third = scheduler.request(3, 'background');
    expect(calls).toEqual([1, 2]);

    pending.get(1)!.resolve(10);
    return flush().then(async () => {
      expect(await first).toBe(10);
      expect(calls).toEqual([1, 2, 3]);
      pending.get(2)!.resolve(20);
      pending.get(3)!.resolve(30);
      await flush();
      expect(await second).toBe(20);
      expect(await third).toBe(30);
      expect(scheduler.inFlight).toBe(0);
    });
  });

  it('renders urgent visible pages before deferred pages and keeps concurrency bounded', async () => {
    const calls: number[] = [];
    const pending = new Map<number, ReturnType<typeof deferred<number>>>();
    const scheduler = new PageAcquisitionScheduler<number>(
      page => {
        calls.push(page);
        const d = deferred<number>();
        pending.set(page, d);
        return d.promise;
      },
      { concurrency: 2, yieldBetween: () => Promise.resolve() }
    );

    const page1 = scheduler.request(1, 'urgent');
    expect(calls).toEqual([1]);
    // Simulate a restored position near page 20: its request jumps ahead of background work.
    const background = Array.from({ length: 18 }, (_, i) => scheduler.request(i + 2, 'background'));
    expect(calls).toEqual([1, 2]);
    const page20 = scheduler.request(20, 'urgent');
    expect(calls).toEqual([1, 2]);

    pending.get(1)!.resolve(1);
    await flush();
    expect(calls).toEqual([1, 2, 20]);
    pending.get(20)!.resolve(20);
    await flush();
    expect(calls).toEqual([1, 2, 20, 3]);
    expect(scheduler.inFlight).toBeLessThanOrEqual(2);

    scheduler.cancel();
    expect(await page1).toBe(1);
    expect(await page20).toBe(20);
    for (const promise of background) expect(await promise).toBeNull();
  });

  it('resolves pending requests with null on cancellation and ignores late results', async () => {
    const calls: number[] = [];
    const pending = new Map<number, ReturnType<typeof deferred<number>>>();
    const scheduler = new PageAcquisitionScheduler<number>(
      page => {
        calls.push(page);
        const d = deferred<number>();
        pending.set(page, d);
        return d.promise;
      },
      { concurrency: 1, yieldBetween: () => Promise.resolve() }
    );

    const first = scheduler.request(1, 'urgent');
    const second = scheduler.request(2, 'urgent');
    expect(calls).toEqual([1]);
    scheduler.cancel();
    expect(await first).toBeNull();
    expect(await second).toBeNull();
    expect(scheduler.isCancelled).toBe(true);
    pending.get(1)!.resolve(99);
    await flush();
    expect(calls).toEqual([1]);
    expect(scheduler.inFlight).toBe(0);
    expect(await scheduler.request(3, 'urgent')).toBeNull();
  });
});
