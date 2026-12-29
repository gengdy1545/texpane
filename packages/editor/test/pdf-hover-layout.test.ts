import { describe, expect, it } from 'vitest';
import { hoverRaster, hoverRegion } from '../src/pdf-hover-layout.js';
import type { TextBox } from '../src/pdf-position.js';

const page = { width: 612, height: 792 };
const limit = { width: 590, height: 190 };
const target = { x: 321, y: 240 };
const box = (x0: number, x1: number, y0: number, text: string, size = 7): TextBox => ({
  x0,
  x1,
  y0,
  y1: y0 + size,
  text
});
const dual = [
  ...Array.from({ length: 8 }, (_, i) => box(50, 296, 224 + 9 * i, 'Left column')),
  box(321, 562, 232, '[6] Previous'),
  box(321, 330, 240, '[7]'),
  box(337, 562, 240, 'Author'),
  box(337, 562, 248, '2026. Conference name'),
  box(337, 387, 256, 'Pages 1–27.'),
  box(321, 562, 264, '[8] Next')
];

describe('PDF hover crop', () => {
  it('selects the destination column, including wrapped years but excluding adjacent entries', () => {
    const crop = hoverRegion(page, target, dual, true, limit);
    expect(crop.isolated).toBe(true);
    expect(crop.x).toBeGreaterThan(296);
    expect(crop.x).toBeLessThan(321);
    expect(crop.x + crop.width).toBeGreaterThanOrEqual(562);
    expect(crop.y).toBeGreaterThan(239);
    expect(crop.y).toBeLessThan(241);
    expect(crop.y + crop.height).toBeGreaterThan(263);
    expect(crop.y + crop.height).toBeLessThan(266);
  });

  it('ignores a distant cross-column heading and keeps the left column for a left destination', () => {
    const mixed = [...dual, box(50, 562, 330, 'Full width heading', 14)];
    expect(hoverRegion(page, target, mixed, true, limit).isolated).toBe(true);
    const left = hoverRegion(page, { x: 50, y: 233 }, dual, false, limit);
    expect(left.x + left.width).toBeLessThan(321);
    expect(left.isolated).toBeFalsy();
  });

  it('trims single-column margins without discarding ambiguous continuation lines', () => {
    const rows = [box(90, 520, 240, '[7] Paper'), box(90, 520, 249, 'Continuation')];
    const crop = hoverRegion(page, { x: 90, y: 240 }, rows, true, limit);
    expect(crop.isolated).toBeFalsy();
    expect(crop.x).toBe(83);
    expect(crop.width).toBe(444);
    expect(crop.y + crop.height).toBeGreaterThan(256);
  });

  it('keeps a TeX superscript, the formula and its number in one highlight', () => {
    const runs = [box(160, 164, 371, '2', 6.6), box(152, 199, 372.3, 'x + y', 9), box(277, 288, 372.3, '(1)', 9)];
    const crop = hoverRegion(page, { x: 152, y: 370 }, runs, false, limit);
    expect(crop.focus!.x).toBeLessThan(152);
    expect(crop.focus!.x + crop.focus!.width).toBeGreaterThan(288);
    expect(crop.focus!.y + crop.focus!.height).toBeGreaterThan(381);
    expect(crop.focus!.y).toBeLessThanOrEqual(371);
  });

  it('keeps full context for missing positions, images and distant text', () => {
    for (const [point, boxes] of [
      [{ x: 0, y: 240 }, dual],
      [target, []],
      [{ x: 321, y: 394 }, dual]
    ] as const) {
      const crop = hoverRegion(page, point, [...boxes], false, limit);
      expect(crop.width).toBe(page.width);
      expect(crop.focus).toBeUndefined();
      expect(crop.y).toBeGreaterThanOrEqual(0);
      expect(crop.y + crop.height).toBeLessThanOrEqual(page.height);
    }
  });

  it('preserves fractional display density for a short reference and caps large buffers at 3 MiB', () => {
    const crop = hoverRegion(page, target, dual, true, limit);
    const raster = hoverRaster(crop, limit, 2.2);
    expect(raster.width / raster.cssWidth).toBeCloseTo(2.2);
    expect(raster.scale).toBeGreaterThan(4);
    expect(raster.height).toBeLessThan(150);
    for (const density of [1, 1.25, 2.2, 3, 5]) {
      const large = hoverRaster(hoverRegion(page, target, [], false, limit), limit, density);
      expect(large.width * large.height * 4).toBeLessThanOrEqual(3 * 1024 * 1024);
      expect(large.cssWidth).toBeLessThanOrEqual(limit.width);
      expect(large.cssHeight).toBeLessThanOrEqual(limit.height);
    }
  });
});
