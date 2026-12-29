type Run = { str: string; hasEOL: boolean };

// PDF.js already normalizes ligatures and most compatibility characters. Keep UTF-16
// offsets into the original runs so highlights never change the selectable text.
export function findPattern(query: string): RegExp | null {
  const words = query.trim().split(/\s+/u);
  if (!words[0]) return null;
  return new RegExp(words.map(word => word.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')).join('\\s+'), 'giu');
}

export function findOnPage(
  runs: Run[],
  pattern: RegExp,
  visit?: (run: number, from: number, to: number, index: number) => void
): number {
  const offsets: number[] = [];
  let text = '';
  let previous = '';
  for (const run of runs) {
    if (visit) offsets.push(text.length);
    text += run.str;
    // PDF.js can emit an empty run solely for the line break. Check the last
    // nonempty run, avoiding a rescan of the accumulated text on every line.
    if (run.str) previous = run.str;
    if (run.hasEOL && !/[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(previous)) {
      text += ' ';
      previous = ' ';
    }
  }
  let count = 0;
  let first = 0;
  for (const match of text.matchAll(pattern)) {
    if (visit) {
      const start = match.index;
      const end = start + match[0].length;
      while (first < runs.length && offsets[first] + runs[first].str.length <= start) first++;
      for (let i = first; i < runs.length && offsets[i] < end; i++) {
        const from = Math.max(0, start - offsets[i]);
        const to = Math.min(runs[i].str.length, end - offsets[i]);
        if (from < to) visit(i, from, to, count);
      }
    }
    count++;
  }
  return count;
}

export interface SearchHit {
  page: number;
  index: number;
}

/** Only counts survive a scan. Offsets are reconstructed for rendered pages. */
export class PdfMatches {
  private readonly cumulative: number[] = [];
  total = 0;
  current = 0;

  add(count: number): void {
    this.total += count;
    this.cumulative.push(this.total);
  }

  move(delta: number): SearchHit | null {
    if (!this.total) return null;
    this.current = (this.current + delta + this.total) % this.total;
    let lo = 0;
    let hi = this.cumulative.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.cumulative[mid] <= this.current) lo = mid + 1;
      else hi = mid;
    }
    return { page: lo + 1, index: this.current - (this.cumulative[lo - 1] ?? 0) };
  }
}
