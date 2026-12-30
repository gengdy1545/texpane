import { findOnPage, findPattern, PdfMatches, type SearchHit } from './pdf-find.js';
import { pageRuns, type PageText } from './pdf-page-text.js';

interface SearchOptions {
  pageCount: number;
  text(number: number): Promise<PageText | null | undefined>;
  highlight(pattern: RegExp | null, hit: SearchHit | null): void;
  status(value: string, enabled: boolean): void;
  empty: string;
  incomplete: string;
}

/** A cancellable, sequential scan. Interleave extraction with rendering even when
 * the PDF.js worker is in-process. Never keep the full document text. */
export class PdfSearch {
  private matches = new PdfMatches();
  private pattern: RegExp | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private nextPage = 1;
  private generation = 0;
  private suspended = false;
  private failed = false;

  constructor(private readonly options: SearchOptions) {}

  setQuery(query: string): void {
    clearTimeout(this.timer);
    this.generation++;
    this.matches = new PdfMatches();
    this.pattern = findPattern(query);
    this.nextPage = 1;
    this.failed = false;
    this.options.highlight(null, null);
    this.updateStatus();
    if (this.pattern && !this.suspended) {
      this.timer = setTimeout(() => void this.scan(), 180);
    }
  }

  suspend(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    clearTimeout(this.timer);
    this.generation++;
    // Keep the active hit and page counts. Never visit the first match again on resume.
    if (!suspended && this.pattern && this.nextPage <= this.options.pageCount) void this.scan();
  }

  private updateStatus(): void {
    const { current, total } = this.matches;
    const value = total ? current + 1 + ' / ' + total : '';
    const scanning = this.pattern && this.nextPage <= this.options.pageCount;
    const suffix = scanning ? '…' : this.failed ? this.options.incomplete : '';
    this.options.status((value + ' ' + suffix).trim() || (this.pattern ? this.options.empty : ''), total > 0);
  }

  private async scan(): Promise<void> {
    const { generation, pattern } = this;
    if (!pattern) return;
    const count = this.options.pageCount;
    let start = performance.now();
    while (this.nextPage <= count) {
      if (generation !== this.generation) return;
      let found = 0;
      try {
        const content = await this.options.text(this.nextPage);
        if (generation !== this.generation) return;
        if (content) found = findOnPage(pageRuns(content), pattern);
        else this.failed = true;
      } catch {
        if (generation !== this.generation) return;
        this.failed = true;
      }
      this.nextPage++;
      const first = found > 0 && this.matches.total === 0;
      this.matches.add(found);
      if (first) this.move(0);
      if (performance.now() - start >= 8) {
        this.updateStatus();
        await new Promise(resolve => setTimeout(resolve, 0));
        start = performance.now();
      }
    }
    if (generation === this.generation) this.updateStatus();
  }

  move(delta: number): void {
    const hit = this.matches.move(delta);
    if (hit) this.options.highlight(this.pattern, hit);
    this.updateStatus();
  }
}
