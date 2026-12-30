import { pageRuns, type PageText } from './pdf-page-text.js';

/** Extents along (u) and across (v) the writing direction, in page points from the top left. */
export interface Box {
  ux: number;
  uy: number;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

interface Run extends Box {
  index: number;
}

interface Line extends Box {
  runs: Run[];
  /** The line joined with its neighbor in the paragraph, so a short last line keeps its width. */
  column: Box;
}

export interface TextHit {
  column: Box;
  /** Index into `pageRuns`. */
  run: number;
  /** The nearest side when the point lies outside the run, or null to measure its characters. */
  side: 'start' | 'end' | null;
}

// Blank space up to this far beside the current column still belongs to it, in points.
// It covers the gutters of common paper formats.
const COLUMN_MARGIN = 40;

function runBox(
  item: ReturnType<typeof pageRuns>[number],
  styles: PageText['styles'],
  view: number[]
): Box | null {
  const [a, b, c, d, e, f] = item.transform as number[];
  const style = styles[item.fontName];
  let ux = view[0] * a + view[2] * b;
  let uy = view[1] * a + view[3] * b;
  const height = Math.hypot(view[0] * c + view[2] * d, view[1] * c + view[3] * d);
  const norm = Math.hypot(ux, uy);
  const length = (style?.vertical ? item.height : item.width) * Math.hypot(view[0], view[1]);
  if (!(norm > 0 && height > 0 && length > 0)) return null;
  ux /= norm;
  uy /= norm;
  // PDF.js lays out vertical writing as horizontal text turned by 90 degrees.
  if (style?.vertical) [ux, uy] = [-uy, ux];
  const x = view[0] * e + view[2] * f + view[4];
  const y = view[1] * e + view[3] * f + view[5];
  const ascent = style?.ascent;
  const extent = ascent - style?.descent;
  const u0 = x * ux + y * uy;
  const v0 = y * ux - x * uy - height * (ascent > 0 && extent > 0 ? Math.min(1, ascent / extent) : 0.8);
  return { ux, uy, u0, u1: u0 + length, v0, v1: v0 + height };
}

function parallel(a: Box, b: Box): boolean {
  return a.ux * b.ux + a.uy * b.uy > 0.999;
}

function join(a: Box, b: Box): Box {
  return {
    ux: a.ux,
    uy: a.uy,
    u0: Math.min(a.u0, b.u0),
    u1: Math.max(a.u1, b.u1),
    v0: Math.min(a.v0, b.v0),
    v1: Math.max(a.v1, b.v1)
  };
}

/** Scripts belong to the line they overlap, even where PDF.js reports a line break. */
function continuesLine(line: Line, run: Run): boolean {
  const last = line.runs[line.runs.length - 1];
  const size = Math.max(line.v1 - line.v0, run.v1 - run.v0);
  const overlap = Math.min(line.v1, run.v1) - Math.max(line.v0, run.v0);
  return (
    parallel(line, run) &&
    overlap > 0.3 * Math.min(line.v1 - line.v0, run.v1 - run.v0) &&
    run.u0 > last.u0 - 0.5 * size &&
    run.u0 - line.u1 < 1.5 * size
  );
}

function sameColumn(a: Box, b: Box): boolean {
  return parallel(a, b) && Math.min(a.u1, b.u1) > Math.max(a.u0, b.u0);
}

function continuesParagraph(last: Line, line: Line): boolean {
  const size = line.v1 - line.v0;
  return sameColumn(last.column, line) && line.v0 > last.v0 - 0.5 * size && line.v0 - last.v1 < 1.2 * size;
}

function outside(value: number, from: number, to: number): number {
  return value < from ? from - value : value > to ? value - to : 0;
}

/** Maps a point to the text a reader would expect there, without touching the DOM.
 * The browser has no usable answer between absolutely positioned runs. */
export class TextLines {
  private readonly lines: Line[] = [];

  constructor(content: PageText, viewportTransform: number[]) {
    pageRuns(content).forEach((item, index) => {
      // The ends of the neighboring runs already cover the space between them.
      const box = item.str.trim() ? runBox(item, content.styles, viewportTransform) : null;
      if (!box) return;
      const run = { ...box, index };
      const line = this.lines[this.lines.length - 1];
      if (line && continuesLine(line, run)) {
        line.runs.push(run);
        Object.assign(line, join(line, run));
      } else this.lines.push({ ...box, runs: [run], column: box });
    });
    this.lines.forEach((line, i) => {
      line.column = line;
      const last = this.lines[i - 1];
      if (last && continuesParagraph(last, line)) last.column = line.column = join(last, line);
    });
  }

  /** Text directly under the point wins. Otherwise stay in the column of the last hit. */
  locate(x: number, y: number, last: Box | null): TextHit | null {
    const beside = last ? outside(x * last.ux + y * last.uy, last.u0, last.u1) : Infinity;
    const near = beside <= COLUMN_MARGIN ? last : null;
    let found: Line | null = null;
    let lowest = Infinity;
    for (const line of this.lines) {
      const u = x * line.ux + y * line.uy;
      const v = y * line.ux - x * line.uy;
      const along = outside(u, line.u0, line.u1);
      const across = outside(v, line.v0, line.v1);
      // Lines can overlap. Prefer the one whose center is closest.
      const offset = Math.abs(v - (line.v0 + line.v1) / 2);
      let cost = offset - 1e6;
      if (along || across) {
        if (near && !sameColumn(near, line)) continue;
        const margin = outside(u, line.column.u0, line.column.u1);
        cost = (near ? across * 1e3 + margin : Math.hypot(across, margin)) + (offset + along) / 1e3;
      }
      if (cost >= lowest) continue;
      lowest = cost;
      found = line;
    }
    if (!found) return null;
    const u = x * found.ux + y * found.uy;
    const v = y * found.ux - x * found.uy;
    const cost = (run: Run) => outside(u, run.u0, run.u1) * 1e3 + outside(v, run.v0, run.v1);
    const run = found.runs.reduce((best, next) => (cost(next) < cost(best) ? next : best));
    // Passing a line that spans several columns in blank space does not leave the current one.
    const { column } = found;
    const spans = near && lowest >= 0 && column.u0 <= near.u0 && column.u1 >= near.u1;
    return {
      column: spans ? near : column,
      run: run.index,
      side: u <= run.u0 ? 'start' : u >= run.u1 ? 'end' : null
    };
  }
}
