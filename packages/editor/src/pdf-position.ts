/**
 * Pure geometry helpers for PDF reading-position inference. Coordinates are page-local PDF
 * points with a top-left origin in the page's default viewport (the same coordinate system the
 * viewer uses for double-click SyncTeX and click positions).
 */

export interface ReadingPosition {
  page: number;
  x: number;
  y: number;
}

export interface TextItemLike {
  str: string;
  transform: ArrayLike<number>;
  width: number;
  height: number;
}

export interface TextBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  text: string;
}

export interface VisibleRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** PDF.js affine matrix [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f. */
export type Matrix = readonly [number, number, number, number, number, number];

const DEFAULT_MAX_ITEMS = 20_000;
const DEFAULT_MARGIN_FRACTION = 0.05;

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function readMatrix(m: ArrayLike<number> | null | undefined): Matrix | null {
  if (!m || m.length < 6) return null;
  const a = m[0],
    b = m[1],
    c = m[2],
    d = m[3],
    e = m[4],
    f = m[5];
  if (!finite(a) || !finite(b) || !finite(c) || !finite(d) || !finite(e) || !finite(f)) return null;
  return [a, b, c, d, e, f];
}

function applyMatrix(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/**
 * Converts one PDF.js text item into an axis-aligned box in page-local (top-left origin)
 * coordinates using the page viewport transform at scale 1. Handles page rotation and rotated
 * text matrices.
 */
export function textItemBox(item: TextItemLike, viewportTransform: ArrayLike<number>): TextBox | null {
  if (!item || typeof item.str !== 'string') return null;
  const text = item.str.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const itemMatrix = readMatrix(item.transform);
  const viewportMatrix = readMatrix(viewportTransform);
  if (!itemMatrix || !viewportMatrix) return null;
  const [a, b, c, d, e, f] = itemMatrix;
  const xScale = Math.hypot(a, b);
  const yScale = Math.hypot(c, d);
  if (!(xScale > 1e-6) || !(yScale > 1e-6)) return null;
  const width = finite(item.width) && item.width > 0 ? item.width : 0;
  let height = finite(item.height) && item.height > 0 ? item.height : xScale;
  if (!finite(height) || height <= 0) height = xScale;
  // PDF.js text item widths/heights are user-space distances along the text matrix axes.
  const ux = a / xScale;
  const uy = b / xScale;
  const vx = c / yScale;
  const vy = d / yScale;
  const ox = e;
  const oy = f;
  const corners = [
    applyMatrix(viewportMatrix, ox, oy),
    applyMatrix(viewportMatrix, ox + ux * width, oy + uy * width),
    applyMatrix(viewportMatrix, ox + vx * height, oy + vy * height),
    applyMatrix(viewportMatrix, ox + ux * width + vx * height, oy + uy * width + vy * height)
  ];
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const corner of corners) {
    if (!finite(corner.x) || !finite(corner.y)) return null;
    if (corner.x < x0) x0 = corner.x;
    if (corner.y < y0) y0 = corner.y;
    if (corner.x > x1) x1 = corner.x;
    if (corner.y > y1) y1 = corner.y;
  }
  if (!(x1 - x0 > 0) || !(y1 - y0 > 0)) return null;
  return { x0, y0, x1, y1, text };
}

/**
 * Extracts non-empty text boxes from PDF.js text content items. Work is bounded by `maxItems`
 * and malformed items are skipped.
 */
export function extractTextBoxes(
  items: readonly (TextItemLike | { type: string })[],
  viewportTransform: ArrayLike<number>,
  options: { maxItems?: number } = {}
): TextBox[] {
  const limit = Math.max(0, Math.trunc(options.maxItems ?? DEFAULT_MAX_ITEMS));
  const boxes: TextBox[] = [];
  if (!readMatrix(viewportTransform)) return boxes;
  for (let i = 0; i < items.length && i < limit; i++) {
    const item = items[i];
    if (!item || !('str' in item)) continue;
    const box = textItemBox(item, viewportTransform);
    if (box) boxes.push(box);
  }
  return boxes;
}

export interface InferTextPositionOptions {
  boxes: readonly TextBox[];
  pageWidth: number;
  pageHeight: number;
  /** Target vertical coordinate (page-local points) around which to pick a text line. */
  targetY: number;
  /** Visible portion of the page in page-local points, if any. */
  visible?: VisibleRect | null;
  /** Fraction of page width/height to stay away from each margin. Defaults to 0.05. */
  marginFraction?: number;
}

/**
 * Picks an actual text position near `targetY` on a visible page. The returned point always
 * lies inside a text box (never in a margin, inter-column gap or line gap), prefers the left
 * column on a vertical tie, and returns null when no usable text is available.
 */
export function inferTextPosition(options: InferTextPositionOptions): { x: number; y: number } | null {
  const { boxes, pageWidth, pageHeight, targetY } = options;
  if (!boxes.length) return null;
  if (!finite(pageWidth) || !finite(pageHeight) || pageWidth <= 0 || pageHeight <= 0) return null;
  if (!finite(targetY)) return null;
  const fraction = finite(options.marginFraction)
    ? Math.max(0, Math.min(0.45, options.marginFraction!))
    : DEFAULT_MARGIN_FRACTION;
  const minX = pageWidth * fraction;
  const maxX = pageWidth * (1 - fraction);
  const minY = pageHeight * fraction;
  const maxY = pageHeight * (1 - fraction);
  const visible = options.visible;
  if (
    visible &&
    (!(visible.width > 0 && visible.height > 0) ||
      ![visible.x, visible.y, visible.width, visible.height].every(finite))
  )
    return null;
  if (visible) {
    if (
      visible.x >= maxX ||
      visible.x + visible.width <= minX ||
      visible.y >= maxY ||
      visible.y + visible.height <= minY
    ) {
      return null;
    }
  }
  const maxBoxHeight = pageHeight * 0.2;
  let best: { clip: VisibleRect; distance: number } | null = null;
  for (const box of boxes) {
    if (!box) continue;
    const { x0, y0, x1, y1 } = box;
    if (!finite(x0) || !finite(y0) || !finite(x1) || !finite(y1)) continue;
    const width = x1 - x0;
    const height = y1 - y0;
    if (!(width > 0) || !(height > 0) || height > maxBoxHeight) continue;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    if (cx < minX || cx > maxX || cy < minY || cy > maxY) continue;
    if (cx < 0 || cx > pageWidth || cy < 0 || cy > pageHeight) continue;
    let clip: VisibleRect = { x: x0, y: y0, width, height };
    if (visible) {
      const vx0 = Math.max(x0, visible.x);
      const vy0 = Math.max(y0, visible.y);
      const vx1 = Math.min(x1, visible.x + visible.width);
      const vy1 = Math.min(y1, visible.y + visible.height);
      if (!(vx1 - vx0 > 0) || !(vy1 - vy0 > 0)) continue;
      clip = { x: vx0, y: vy0, width: vx1 - vx0, height: vy1 - vy0 };
    }
    const distance =
      targetY < clip.y ? clip.y - targetY : targetY > clip.y + clip.height ? targetY - (clip.y + clip.height) : 0;
    if (
      !best ||
      distance < best.distance - 1e-6 ||
      (Math.abs(distance - best.distance) <= 1e-6 && clip.x < best.clip.x - 1e-6) ||
      (Math.abs(distance - best.distance) <= 1e-6 &&
        Math.abs(clip.x - best.clip.x) <= 1e-6 &&
        clip.width > best.clip.width)
    ) {
      best = { clip, distance };
    }
  }
  if (!best) return null;
  const { clip } = best;
  const inset = Math.min(Math.max(clip.width * 0.05, 0.25), 3, clip.width / 2);
  return { x: clip.x + inset, y: clip.y + clip.height / 2 };
}
