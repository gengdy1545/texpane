import { describe, expect, it } from 'vitest';
import {
  extractTextBoxes,
  inferTextPosition,
  textItemBox,
  type TextItemLike
} from '../../packages/editor/src/pdf-position.js';

const LETTER_VIEWPORT = [1, 0, 0, -1, 0, 792] as const;

function item(str: string, x: number, y: number, width: number, height = 10, fontSize = 10): TextItemLike {
  return { str, transform: [fontSize, 0, 0, fontSize, x, y], width, height };
}

describe('PDF text geometry', () => {
  it('converts an unrotated text item to top-origin page points', () => {
    const box = textItemBox(item('Hello', 72, 700, 100), LETTER_VIEWPORT);
    expect(box).toMatchObject({ x0: 72, y0: 82, x1: 172, y1: 92, text: 'Hello' });
  });

  it('handles rotated page viewports', () => {
    // 90-degree rotated page viewport: (x, y) -> (y, x), page dimensions swap to 792x612.
    const rotatedViewport = [0, 1, 1, 0, 0, 0] as const;
    const box = textItemBox(item('Rot', 72, 700, 50, 10), rotatedViewport);
    expect(box).toEqual({ x0: 700, y0: 72, x1: 710, y1: 122, text: 'Rot' });
  });

  it('handles rotated text matrices', () => {
    // Rotated 90 degrees in user space: x-axis points up, y-axis points left.
    const rotated: TextItemLike = {
      str: 'Up',
      transform: [0, 10, -10, 0, 100, 200],
      width: 40,
      height: 10
    };
    const box = textItemBox(rotated, LETTER_VIEWPORT);
    // User box: x in [90,100], y in [200,240] -> viewport y in [552,592], x in [90,100].
    expect(box).toEqual({ x0: 90, y0: 552, x1: 100, y1: 592, text: 'Up' });
  });

  it('skips whitespace and malformed items, and bounds work', () => {
    const items: TextItemLike[] = [
      item('   ', 72, 700, 30),
      { str: 'bad', transform: [0, 0, 0, 0, 1, 1], width: 10, height: 10 },
      item('A', 72, 700, 10),
      item('B', 72, 680, 10),
      item('C', 72, 660, 10)
    ];
    expect(extractTextBoxes(items, LETTER_VIEWPORT).map(b => b.text)).toEqual(['A', 'B', 'C']);
    expect(extractTextBoxes(items, LETTER_VIEWPORT, { maxItems: 4 }).map(b => b.text)).toEqual(['A', 'B']);
    expect(extractTextBoxes(items, [1, 0])).toEqual([]);
  });
});

describe('reading-position inference', () => {
  const pageWidth = 612;
  const pageHeight = 792;

  it('picks a point inside the text line nearest the target', () => {
    const boxes = extractTextBoxes(
      [item('line one', 72, 700, 200), item('line two', 72, 685, 220), item('line three', 72, 670, 190)],
      LETTER_VIEWPORT
    );
    const pos = inferTextPosition({ boxes, pageWidth, pageHeight, targetY: 105 });
    // Second line occupies y in [97, 107].
    expect(pos).not.toBeNull();
    expect(pos!.y).toBeCloseTo(102, 6);
    expect(pos!.x).toBeGreaterThanOrEqual(72);
    expect(pos!.x).toBeLessThan(92);
  });

  it('prefers the left column when lines tie vertically', () => {
    const boxes = extractTextBoxes(
      [item('right column', 320, 700, 150), item('left column', 72, 700, 150)],
      LETTER_VIEWPORT
    );
    const pos = inferTextPosition({ boxes, pageWidth, pageHeight, targetY: 95 });
    expect(pos).not.toBeNull();
    expect(pos!.x).toBeGreaterThanOrEqual(72);
    expect(pos!.x).toBeLessThan(100);
  });

  it('stays off page margins such as headers and footers', () => {
    const boxes = extractTextBoxes(
      [item('Header', 250, 780, 80), item('Body text', 72, 600, 200), item('7', 300, 20, 8)],
      LETTER_VIEWPORT
    );
    const top = inferTextPosition({ boxes, pageWidth, pageHeight, targetY: 5 });
    expect(top).not.toBeNull();
    expect(top!.y).toBeCloseTo(792 - 605, 6);
    const bottom = inferTextPosition({ boxes, pageWidth, pageHeight, targetY: 785 });
    expect(bottom).not.toBeNull();
    expect(bottom!.y).toBeCloseTo(792 - 605, 6);
  });

  it('chooses the nearest visible line when the target falls in a page gap', () => {
    const boxes = extractTextBoxes([item('top', 72, 700, 100), item('bottom', 72, 400, 100)], LETTER_VIEWPORT);
    expect(inferTextPosition({ boxes, pageWidth, pageHeight, targetY: 600 })!.y).toBeCloseTo(387, 6);
    expect(inferTextPosition({ boxes, pageWidth, pageHeight, targetY: 0 })!.y).toBeCloseTo(87, 6);
  });

  it('restricts the result to the visible slice of the page', () => {
    const boxes = extractTextBoxes([item('above', 72, 700, 200), item('below', 72, 400, 200)], LETTER_VIEWPORT);
    const visible = { x: 0, y: 350, width: pageWidth, height: 80 };
    const pos = inferTextPosition({ boxes, pageWidth, pageHeight, targetY: 90, visible });
    expect(pos).not.toBeNull();
    expect(pos!.y).toBeCloseTo(387, 6);
    // No text inside the visible slice.
    expect(
      inferTextPosition({
        boxes,
        pageWidth,
        pageHeight,
        targetY: 90,
        visible: { x: 0, y: 250, width: 100, height: 50 }
      })
    ).toBeNull();
  });

  it('clips the returned point inside the visible rectangle for horizontally scrolled pages', () => {
    const boxes = extractTextBoxes([item('wide line', 0.1, 700, 400)], LETTER_VIEWPORT);
    const visible = { x: 200, y: 0, width: 150, height: pageHeight };
    const pos = inferTextPosition({ boxes, pageWidth, pageHeight, targetY: 95, visible });
    expect(pos).not.toBeNull();
    expect(pos!.x).toBeGreaterThanOrEqual(200);
    expect(pos!.x).toBeLessThanOrEqual(visible.x + visible.width);
  });

  it('does not infer an offscreen line for a collapsed viewport', () => {
    const boxes = extractTextBoxes([item('Body', 72, 700, 200)], LETTER_VIEWPORT);
    const visible = { x: 0, y: 0, width: 0, height: pageHeight };
    expect(inferTextPosition({ boxes, pageWidth, pageHeight, targetY: 95, visible })).toBeNull();
  });

  it('returns null when there is no usable text or geometry is invalid', () => {
    expect(inferTextPosition({ boxes: [], pageWidth, pageHeight, targetY: 100 })).toBeNull();
    expect(
      inferTextPosition({
        boxes: [{ x0: 72, y0: 90, x1: 120, y1: 100, text: 'x' }],
        pageWidth: 0,
        pageHeight,
        targetY: 100
      })
    ).toBeNull();
    const huge = [{ x0: 72, y0: 0, x1: 500, y1: 700, text: 'bad' }];
    expect(inferTextPosition({ boxes: huge, pageWidth, pageHeight, targetY: 100 })).toBeNull();
    expect(
      inferTextPosition({
        boxes: [{ x0: 72, y0: 90, x1: 120, y1: 100, text: 'x' }],
        pageWidth,
        pageHeight,
        targetY: NaN
      })
    ).toBeNull();
  });
});
