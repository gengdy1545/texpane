import { describe, expect, it } from 'vitest';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  anchoredScrollOffset,
  clampZoom,
  fitWidthZoom,
  pageBoxSize,
  wheelZoomFactor
} from '../src/pdf-zoom.js';

describe('PDF zoom math', () => {
  it('clamps zoom to the supported range', () => {
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
  });

  it('fits page width with padding and a minimum available width', () => {
    expect(fitWidthZoom(832, 600)).toBeCloseTo(800 / 600);
    expect(fitWidthZoom(100, 600)).toBeCloseTo(120 / 600);
    expect(fitWidthZoom(832, 0)).toBe(800);
  });

  it('rounds page boxes to two decimals at the given zoom', () => {
    expect(pageBoxSize(612, 792, 1.5)).toEqual({ width: 918, height: 1188 });
    expect(pageBoxSize(612.345, 792.678, 1)).toEqual({ width: 612.35, height: 792.68 });
  });

  it('normalizes wheel deltas across modes and clamps spikes', () => {
    expect(wheelZoomFactor(0, 0, 0, 800)).toBe(0);
    expect(wheelZoomFactor(Number.NaN, 10, 0, 800)).toBe(0);
    expect(wheelZoomFactor(0, -100, 0, 800)).toBeCloseTo(Math.exp(0.25));
    expect(wheelZoomFactor(-100, 0, 0, 800)).toBeCloseTo(Math.exp(0.25));
    expect(wheelZoomFactor(-2, 0, 1, 800)).toBeCloseTo(Math.exp(32 * 0.0025));
    expect(wheelZoomFactor(-1, 0, 2, 800)).toBeCloseTo(Math.exp(160 * 0.0025));
    expect(wheelZoomFactor(-1000, 0, 0, 800)).toBeCloseTo(Math.exp(160 * 0.0025));
    expect(wheelZoomFactor(1000, 0, 0, 800)).toBeCloseTo(Math.exp(-160 * 0.0025));
    expect(wheelZoomFactor(0, 0, 2, Number.NaN)).toBe(0);
  });

  it('anchors scroll offsets on the grabbed page point', () => {
    expect(anchoredScrollOffset(100, 50, 0.25, 30)).toBe(82.5);
    expect(anchoredScrollOffset(0, 200, 0.5, 100)).toBe(0);
  });
});
