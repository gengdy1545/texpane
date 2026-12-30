import { TextLayer, type PDFPageProxy } from 'pdfjs-dist';
import { isDestination, type Destination } from './pdf-destination.js';
import { findOnPage } from './pdf-find.js';
import { pageRuns, plainText, type PageText } from './pdf-page-text.js';
import { TextLines, type Box } from './pdf-text-lines.js';

// A one-letter query on an unusually dense page can produce thousands of matches.
// Limit markup while keeping every result reachable by the next/previous controls.
const HIGHLIGHTS_PER_BATCH = 2000;
// Chromium on Linux can round glyph advances to whole pixels. Lay the text out this much larger
// and scale it back, so the rounding cannot move a character away from its glyph.
const TEXT_SCALE = 16;
// PDF.js starts a new run at wider gaps. A larger correction means that glyphs are missing.
const MAX_WORD_SPACING_EM = 0.6;

interface LayerActions {
  label: string;
  follow(dest: Destination): void;
  preview(dest: Destination, link: HTMLElement): void;
  dismiss(): void;
  ready(): void;
}

/** Draw the transparent text with the fonts that PDF.js registered for the raster.
 * Fonts without usable embedded data keep their generic family. */
function withFonts(content: PageText, embedded: Set<string>): PageText {
  const styles = { ...content.styles };
  for (const name of Object.keys(styles)) {
    const style = styles[name];
    if (embedded.has(name)) styles[name] = { ...style, fontFamily: `"${name}", ${style.fontFamily}` };
  }
  return { ...content, styles };
}

/** PDF.js stretches a run to its width in the PDF. Justified text only stretches its spaces,
 * so give them the difference and keep the glyphs at their natural advance. */
export function justify(style: CSSStyleDeclaration, item: ReturnType<typeof pageRuns>[number]): void {
  const stretch = /scaleX\(([\d.e-]+)\)/.exec(style.transform);
  const spaces = item.str.split(' ').length - 1;
  if (!stretch || !spaces || !item.str.trim()) return;
  const [a, b, c, d] = item.transform as number[];
  const size = Math.hypot(c, d);
  // Condensed or expanded glyphs are part of the text matrix, unlike justification.
  const scale = Math.hypot(a, b) / size;
  const spacing = (item.width / scale - item.width / Number(stretch[1])) / spaces / size;
  if (!(Math.abs(spacing) <= MAX_WORD_SPACING_EM)) return;
  style.transform = style.transform.replace(stretch[0], `scaleX(${scale})`);
  style.wordSpacing = spacing + 'em';
}

/** Search marks split a run into several text nodes. */
function textPosition(span: HTMLElement, offset: number): [Node, number] {
  for (const child of span.childNodes) {
    const text = child.firstChild ?? child;
    const length = text.textContent?.length ?? 0;
    if (offset <= length) return [text, offset];
    offset -= length;
  }
  return [span, span.childNodes.length];
}

/** One page-local coordinate system for both layers, independent of raster resolution.
 * Zooming scales the whole subtree without re-extracting text or replacing a selection. */
export class PdfLayers {
  private readonly root = document.createElement('div');
  private readonly text = document.createElement('div');
  private rendering: TextLayer | null = null;
  private spans: HTMLElement[] = [];
  private content: PageText | null = null;
  private lines: TextLines | null = null;
  private starts: number[] = [];
  /** Null until the text layer is ready. */
  plain: string | null = null;
  private pattern: RegExp | null = null;
  private active = -1;
  private disposed = false;

  constructor(
    page: PDFPageProxy,
    readonly source: Promise<PageText>,
    wrapper: HTMLElement,
    zoom: number,
    actions: LayerActions
  ) {
    const viewport = page.getViewport({ scale: 1 });
    this.root.className = 'pdf-layers';
    this.root.style.width = viewport.width + 'px';
    this.root.style.height = viewport.height + 'px';
    this.scale(zoom);
    this.text.className = 'pdf-text';
    this.text.style.setProperty('--scale-factor', String(TEXT_SCALE));
    this.root.append(this.text);
    wrapper.append(this.root);
    void source
      .then(async content => {
        if (this.disposed) return;
        const fonts = new Set(Array.from(document.fonts, font => font.family));
        const task = new TextLayer({
          viewport: page.getViewport({ scale: TEXT_SCALE }),
          container: this.text,
          textContentSource: withFonts(content, fonts)
        });
        this.rendering = task;
        await task.render();
        if (this.disposed) return;
        this.rendering = null;
        this.content = content;
        this.spans = task.textDivs;
        pageRuns(content).forEach((item, i) => {
          const { fontName } = item;
          if (this.spans[i] && fonts.has(fontName) && !content.styles[fontName].vertical)
            justify(this.spans[i].style, item);
        });
        this.lines = new TextLines(content, viewport.transform);
        const { text, starts } = plainText(content);
        this.starts = starts;
        this.plain = text;
        actions.ready();
      })
      .catch(() => {
        /* A missing text layer must not block links or the raster. */
      });
    void page
      .getAnnotations({ intent: 'display' })
      .then(items => {
        if (this.disposed) return;
        for (const { subtype, dest, rect, noView, hidden } of items) {
          if (
            subtype !== 'Link' ||
            !isDestination(dest) ||
            noView ||
            hidden ||
            !Array.isArray(rect) ||
            rect.length !== 4 ||
            !rect.every(Number.isFinite)
          )
            continue;
          const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect);
          const link = document.createElement('button');
          link.className = 'pdf-link';
          link.type = 'button';
          link.setAttribute('aria-label', actions.label);
          link.style.left = Math.min(x1, x2) + 'px';
          link.style.top = Math.min(y1, y2) + 'px';
          link.style.width = Math.abs(x2 - x1) + 'px';
          link.style.height = Math.abs(y2 - y1) + 'px';
          link.onclick = event => {
            event.stopPropagation();
            if (event.detail <= 1) actions.follow(dest);
          };
          link.ondblclick = event => event.stopPropagation();
          link.onmouseenter = event => {
            if (!event.buttons) actions.preview(dest, link);
          };
          link.onmouseleave = actions.dismiss;
          link.onfocus = () => actions.preview(dest, link);
          link.onblur = actions.dismiss;
          this.root.append(link);
        }
      })
      .catch(() => {
        /* Malformed annotations are optional. */
      });
  }

  scale(zoom: number): void {
    this.root.style.transform = 'scale(' + zoom + ')';
  }

  bounds(): DOMRect {
    return this.root.getBoundingClientRect();
  }

  /** The character boundary closest to a point in client coordinates. */
  caret(clientX: number, clientY: number, near: Box | null): { offset: number; column: Box } | null {
    const { left, top, width } = this.bounds();
    const zoom = width / this.root.offsetWidth;
    const hit = this.lines?.locate((clientX - left) / zoom, (clientY - top) / zoom, near);
    const span = hit && this.spans[hit.run];
    if (!span || !this.content) return null;
    const { str, dir } = pageRuns(this.content)[hit.run];
    const { column, side } = hit;
    const reversed = dir === 'rtl';
    let from = 0;
    let to = str.length;
    if (side) from = (side === 'end') === reversed ? 0 : to;
    else {
      const along = (x: number, y: number) => x * column.ux + y * column.uy;
      const target = along(clientX, clientY);
      const range = document.createRange();
      while (from < to) {
        const middle = (from + to) >> 1;
        range.setStart(...textPosition(span, middle));
        range.setEnd(...textPosition(span, middle + 1));
        const box = range.getBoundingClientRect();
        const center = along((box.left + box.right) / 2, (box.top + box.bottom) / 2);
        if (center < target === !reversed) from = middle + 1;
        else to = middle;
      }
      // Never cut a surrogate pair in half.
      if (/[\uDC00-\uDFFF]/.test(str[from] ?? '')) from++;
    }
    return { offset: this.starts[hit.run] + from, column };
  }

  /** DOM position of an offset into the plain text of the page. */
  position(offset: number): [Node, number] | null {
    let low = 0;
    let high = this.spans.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.starts[middle] <= offset) low = middle + 1;
      else high = middle;
    }
    // PDF.js never attaches the spans of empty runs.
    let index = low - 1;
    while (index >= 0 && !this.spans[index].firstChild) index--;
    if (index < 0) index = this.spans.findIndex(span => span.firstChild);
    if (index < 0) return null;
    const span = this.spans[index];
    const length = span.textContent!.length;
    return textPosition(span, Math.max(0, Math.min(length, offset - this.starts[index])));
  }

  /** Inverse of `position` for selections made with the keyboard or by the host. */
  offsetOf(node: Node, offset: number): number | null {
    if (!this.text.contains(node)) return null;
    const range = document.createRange();
    const index = this.spans.findIndex(span => span.contains(node));
    if (index >= 0) {
      range.selectNodeContents(this.spans[index]);
      range.setEnd(node, offset);
      return this.starts[index] + range.toString().length;
    }
    range.setStart(node, offset);
    const next = this.spans.findIndex(span => span.isConnected && range.comparePoint(span, 0) >= 0);
    return next < 0 ? (this.plain?.length ?? 0) : this.starts[next];
  }

  highlight(pattern: RegExp | null, active: number): HTMLElement | null {
    if (!this.content) return null;
    const batch = Math.floor(Math.max(active, 0) / HIGHLIGHTS_PER_BATCH);
    if (this.pattern !== pattern || batch !== Math.floor(Math.max(this.active, 0) / HIGHLIGHTS_PER_BATCH)) {
      for (const span of this.text.querySelectorAll('.pdf-matched')) {
        span.replaceChildren(span.textContent ?? '');
        span.classList.remove('pdf-matched');
      }
      this.pattern = pattern;
      this.active = -1;
      if (pattern) {
        const runs = pageRuns(this.content);
        let lastRun = -1;
        let offset = 0;
        const finishRun = () => {
          if (lastRun >= 0) this.spans[lastRun].append(runs[lastRun].str.slice(offset));
        };
        findOnPage(runs, pattern, (i, from, to, index) => {
          if (Math.floor(index / HIGHLIGHTS_PER_BATCH) !== batch) return;
          const span = this.spans[i];
          if (!span) return;
          if (lastRun !== i) {
            finishRun();
            lastRun = i;
            offset = 0;
            span.replaceChildren();
            span.classList.add('pdf-matched');
          }
          const mark = document.createElement('mark');
          mark.dataset.hit = String(index);
          mark.textContent = runs[i].str.slice(from, to);
          span.append(runs[i].str.slice(offset, from), mark);
          offset = to;
        });
        finishRun();
      }
    }
    if (this.active !== active) {
      for (const mark of this.text.querySelectorAll('mark.current')) mark.classList.remove('current');
      this.active = active;
      if (active >= 0) {
        for (const mark of this.text.querySelectorAll('mark[data-hit="' + active + '"]'))
          mark.classList.add('current');
      }
    }
    return active < 0 ? null : this.text.querySelector('mark.current');
  }

  destroy(): void {
    this.disposed = true;
    this.rendering?.cancel();
    this.root.remove();
  }
}
