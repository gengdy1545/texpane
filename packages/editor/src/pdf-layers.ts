import { TextLayer, type PDFPageProxy } from 'pdfjs-dist';
import { isDestination, type Destination } from './pdf-destination.js';
import { findOnPage } from './pdf-find.js';
import { pageRuns, type PageText } from './pdf-page-text.js';

// A one-letter query on an unusually dense page can produce thousands of matches.
// Limit markup while keeping every result reachable by the next/previous controls.
const HIGHLIGHTS_PER_BATCH = 2000;

interface LayerActions {
  label: string;
  follow(dest: Destination): void;
  preview(dest: Destination, link: HTMLElement): void;
  dismiss(): void;
  ready(): void;
}

/** One page-local coordinate system for both layers, independent of raster resolution.
 * Zooming scales the whole subtree without re-extracting text or replacing a selection. */
export class PdfLayers {
  private readonly root = document.createElement('div');
  private readonly text = document.createElement('div');
  private rendering: TextLayer | null = null;
  private spans: HTMLElement[] = [];
  private content: PageText | null = null;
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
    this.root.append(this.text);
    wrapper.append(this.root);
    void source
      .then(async content => {
        if (this.disposed) return;
        const task = new TextLayer({ viewport, container: this.text, textContentSource: content });
        this.rendering = task;
        await task.render();
        if (this.disposed) return;
        this.rendering = null;
        this.content = content;
        this.spans = task.textDivs;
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
