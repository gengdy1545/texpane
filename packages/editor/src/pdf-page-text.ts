import type { PDFPageProxy } from 'pdfjs-dist';
import { extractTextBoxes, type TextBox } from './pdf-position.js';

export type PageText = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;
const MAX_CACHED_TEXT_PAGES = 4;
const MAX_TEXT_ITEMS_PER_PAGE = 12_000;

/** PDF.js may interleave marked-content boundaries with text runs. */
export function pageRuns(content: PageText) {
  return content.items.filter(item => 'str' in item);
}

/** The copied form of a page: runs in reading order, with a newline where PDF.js ends a line. */
export function plainText(content: PageText): { text: string; starts: number[] } {
  const starts: number[] = [];
  let text = '';
  for (const { str, hasEOL } of pageRuns(content)) {
    starts.push(text.length);
    text += hasEOL ? str + '\n' : str;
  }
  return { text, starts };
}

/** One source per revision. Only mounted layers retain full page text after extraction. */
export class PdfPageText {
  private readonly pending = new WeakMap<PDFPageProxy, Promise<PageText>>();
  private readonly coordinates = new Map<PDFPageProxy, Promise<TextBox[]>>();

  constructor(private readonly mounted: (number: number) => Promise<PageText> | undefined) {}

  read(page: PDFPageProxy): Promise<PageText> {
    const known = this.mounted(page.pageNumber) ?? this.pending.get(page);
    if (known) return known;
    const source = page.getTextContent().finally(() => this.pending.delete(page));
    this.pending.set(page, source);
    return source;
  }

  /** Hover and SyncTeX share a bounded cache of geometry, independent of zoom. */
  boxes(page: PDFPageProxy): Promise<TextBox[]> {
    const cached = this.coordinates.get(page);
    if (cached) {
      this.coordinates.delete(page);
      this.coordinates.set(page, cached);
      return cached;
    }
    const boxes = this.read(page).then(content => {
      const viewport = page.getViewport({ scale: 1 });
      return extractTextBoxes(content.items, viewport.transform, { maxItems: MAX_TEXT_ITEMS_PER_PAGE });
    });
    this.coordinates.set(page, boxes);
    if (this.coordinates.size > MAX_CACHED_TEXT_PAGES) {
      this.coordinates.delete(this.coordinates.keys().next().value!);
    }
    void boxes.catch(() => {
      if (this.coordinates.get(page) === boxes) this.coordinates.delete(page);
    });
    return boxes;
  }

  clear(): void {
    this.coordinates.clear();
  }
}
