import type { TextBox, VisibleRect } from './pdf-position.js';

type Point = { x: number; y: number };
type Size = { width: number; height: number };

interface Line {
  left: number;
  right: number;
  top: number;
  bottom: number;
  label: string;
}

interface HoverRegion extends VisibleRect {
  /** Absolute page coordinates in the same scale-one viewport as the crop. */
  focus?: VisibleRect;
  isolated?: boolean;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Project text onto the horizontal axis. Only accept a central gutter with
 * multiple lines of substantial text on both sides. No image analysis or extra canvas. */
function gutter(boxes: TextBox[], width: number): number | null {
  const bins = 160;
  const coverage = new Int32Array(bins + 1);
  for (const box of boxes) {
    const start = clamp(Math.floor((box.x0 / width) * bins), 0, bins);
    const end = clamp(Math.ceil((box.x1 / width) * bins), 0, bins);
    coverage[start]++;
    coverage[end]--;
  }
  let count = 0;
  let gap = 0;
  let longest = 0;
  let middle = 0;
  for (let i = 0; i < bins; i++) {
    count += coverage[i];
    gap = count === 0 && i >= bins * 0.36 && i < bins * 0.64 ? gap + 1 : 0;
    if (gap > longest) {
      longest = gap;
      middle = ((i + 1 - gap / 2) * width) / bins;
    }
  }
  if (longest < 2) return null;
  for (const left of [true, false]) {
    let ink = 0;
    let top = Infinity;
    let bottom = -Infinity;
    for (const box of boxes) {
      const onLeft = box.x0 < middle;
      if (onLeft !== left) continue;
      ink += box.x1 - box.x0;
      top = Math.min(top, box.y1);
      bottom = Math.max(bottom, box.y1);
    }
    if (ink < width * 0.55 || bottom - top < 14) return null;
  }
  return middle;
}

/** Merge PDF.js runs sharing a baseline, including split numbers and changes of font. */
function linesOf(boxes: TextBox[]): Line[] {
  const lines: Line[] = [];
  for (const b of boxes.sort((a, b) => a.y1 - b.y1 || a.x0 - b.x0)) {
    const last = lines.at(-1);
    // A TeX exponent is often about 0.4 em above the main baseline.
    if (!last || b.y1 - last.bottom > Math.max(2, (b.y1 - b.y0) * 0.55)) {
      lines.push({ left: b.x0, right: b.x1, top: b.y0, bottom: b.y1, label: b.text });
    } else {
      if (b.x0 < last.left) last.label = b.text;
      last.left = Math.min(last.left, b.x0);
      last.right = Math.max(last.right, b.x1);
      last.top = Math.min(last.top, b.y0);
      last.bottom = Math.max(last.bottom, b.y1);
    }
  }
  return lines;
}

function numbered(line: Line): boolean {
  return /^(?:\[|【|\d{1,4}[.)](?:\s|$))/.test(line.label);
}

/** Infer the end of a bibliography item, stopping before the next number,
 * a paragraph gap or a return to the hanging indent's outer edge. */
function referenceEnd(lines: Line[], start: number): number {
  const first = lines[start];
  const size = first.bottom - first.top;
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    const row = lines[i];
    if (
      row.top - lines[end].bottom > size * 0.85 ||
      row.bottom - row.top > size * 1.5 ||
      // A continuation can start with a year such as "2026." at the inner indent.
      (numbered(row) && row.left < first.left + size) ||
      row.left <= first.left + size * 0.35
    )
      break;
    end = i;
  }
  return end;
}

/** Local text geometry is advisory. Keep the full page width for missing
 * coordinates, graphics, or a target that cannot be associated with a text row. */
export function hoverRegion(
  page: Size,
  target: Point,
  boxes: TextBox[],
  citation: boolean,
  limit: Size
): HoverRegion {
  const { width, height } = page;
  const context = (x: number, w: number, y: number): HoverRegion => {
    const h = Math.min(height, limit.height / Math.min(2.6, limit.width / w));
    return { x, y: clamp(y - h * 0.3, 0, height - h), width: w, height: h };
  };
  const fallback = () => context(0, width, target.y);
  if (target.x <= 0 || target.y <= 0 || !boxes.length) return fallback();
  const local = boxes.filter(
    b =>
      Math.abs(b.y1 - target.y) < Math.min(165, height * 0.24) &&
      b.y1 - b.y0 < 45 &&
      b.x1 > 0 &&
      b.x0 < width &&
      (Math.abs(b.y1 - target.y) < 24 || (b.y1 > height * 0.06 && b.y1 < height * 0.94))
  );
  // A full-width heading further down the page can obscure the gutter.
  const split =
    gutter(local, width) ??
    (citation
      ? gutter(
          local.filter(b => Math.abs(b.y1 - target.y) < 56),
          width
        )
      : null);
  const left = split !== null && target.x >= split ? split : 0;
  const right = split !== null && target.x < split ? split : width;
  const column = local.filter(b => b.x0 >= left - 1 && b.x1 <= right + 1);
  if (!column.length) return fallback();
  const lines = linesOf(column);
  let index = 0;
  let best = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Hyperref normally links just above the row. Inline anchors can sit on
    // its baseline, closer to the next row's top than to their own.
    let dy = Math.abs(line.top - target.y);
    if (citation && numbered(line)) {
      dy = Math.min(dy, Math.abs(line.bottom - target.y) + (line.bottom - line.top) * 0.32);
    }
    const score = dy + Math.min(15, Math.max(0, line.left - target.x, target.x - line.right) * 0.25);
    if (score < best) {
      best = score;
      index = i;
    }
  }
  const first = lines[index];
  const font = first.bottom - first.top;
  if (best > Math.max(12, font * 1.6)) return fallback();

  let x0 = target.x,
    x1 = target.x;
  for (const row of lines) {
    x0 = Math.min(x0, row.left);
    x1 = Math.max(x1, row.right);
  }
  const x = Math.max(left, x0 - 7);
  const w = Math.min(right, x1 + 7) - x;
  if (w <= 0) return fallback();
  const region = context(x, w, first.top);
  const isReference = (citation || /^[[【]/.test(first.label)) && Math.abs(first.left - target.x) < font * 4;
  const end = isReference ? referenceEnd(lines, index) : index;
  const last = lines[end];
  const h = last.bottom - first.top + font * 0.22;
  // With an identifiable number, isolate the reference. A small white inset
  // around the crop comes from CSS, not the preceding/following rows.
  const next = lines[end + 1];
  const boundary = !next || numbered(next) || next.top - last.bottom > font * 0.85;
  if (isReference && numbered(first) && boundary && h <= region.height) {
    region.y = Math.max(0, first.top + font * 0.12);
    region.height = Math.min(height - region.y, h - font * 0.04);
    region.isolated = true;
  } else if (h > region.height * 0.65) {
    region.y = clamp(first.top - 3, 0, height - region.height);
  }
  let focusLeft = first.left,
    focusRight = first.right;
  for (let i = index + 1; i <= end; i++) {
    focusLeft = Math.min(focusLeft, lines[i].left);
    focusRight = Math.max(focusRight, lines[i].right);
  }
  region.focus = { x: focusLeft - 3, y: first.top, width: focusRight - focusLeft + 6, height: h + font * 0.1 };
  return region;
}

// RGBA backing store <= 3 MiB even at high display densities.
const MAX_PIXELS = (3 * 1024 * 1024) / 4;

export function hoverRaster(region: VisibleRect, limit: Size, deviceScale: number) {
  const scale = Math.min(2.6, limit.width / region.width, limit.height / region.height);
  const dpr = clamp(deviceScale || 1, 1, 3);
  const density = Math.min(dpr, Math.sqrt(MAX_PIXELS / (region.width * region.height)) / scale);
  const width = Math.max(1, Math.floor(region.width * scale * density));
  const height = Math.max(1, Math.floor(region.height * scale * density));
  return { width, height, scale: scale * density, cssWidth: width / density, cssHeight: height / density };
}
