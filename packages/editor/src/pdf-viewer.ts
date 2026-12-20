import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import {
  extractTextBoxes,
  inferTextPosition,
  type ReadingPosition,
  type TextBox,
  type VisibleRect,
  type TextItemLike
} from './pdf-position.js';
import { anchoredScrollOffset, clampZoom, fitWidthZoom, pageBoxSize, wheelZoomFactor } from './pdf-zoom.js';
import { resolveUiLocale } from './locale.js';
import {
  PageAcquisitionScheduler,
  anchorScrollTop,
  captureViewportAnchor,
  findSpanIndexAtOffset,
  visibleSpanRange,
  type PageAcquisitionPriority,
  type PageSpanSource,
  type ViewportAnchor
} from './pdf-layout.js';

export type { ReadingPosition } from './pdf-position.js';

export interface PdfViewerText {
  loading: string;
  empty: string;
  loadFailed(detail: string): string;
}

const ENGLISH_TEXT: PdfViewerText = {
  loading: 'Loading PDF…',
  empty: 'No compiled PDF yet. Enable compilation and click “Compile” to show a live preview here.',
  loadFailed: detail => `Failed to load PDF: ${detail}`
};

const CHINESE_TEXT: PdfViewerText = {
  loading: '正在加载 PDF…',
  empty: '尚无编译结果。启用编译并点击“编译”后，这里会显示实时预览。',
  loadFailed: detail => `PDF 加载失败：${detail}`
};

export function pdfViewerText(locale?: string): PdfViewerText {
  return resolveUiLocale(locale) === 'zh-CN' ? CHINESE_TEXT : ENGLISH_TEXT;
}

export interface PdfStatus {
  loaded: boolean;
  loading: boolean;
  error: string | null;
  page: number;
  pageCount: number;
  zoom: number;
  zoomMode: 'fit' | 'custom';
}

/** Portable reading position for two views of the same PDF revision. */
export interface PdfViewport {
  anchor: ViewportAnchor;
  scrollLeft: number;
  zoom: number;
  zoomMode: PdfStatus['zoomMode'];
}

export interface PdfViewerCallbacks {
  onStatus: (status: PdfStatus) => void;
  onSyncToSource: (page: number, x: number, y: number) => void;
}

export interface PdfViewerOptions {
  /** URL of a local PDF.js worker module. Defaults to the web app's /pdf.worker.min.mjs. */
  workerSrc?: string;
  /**
   * URL prefix for PDF.js CMaps. Pass null to disable external CMaps (for example in an
   * isolated plugin frame that cannot fetch extra assets). Defaults to /pdf-assets/cmaps/.
   */
  cMapUrl?: string | null;
  /** URL prefix for PDF.js standard fonts. Pass null to disable. Defaults to /pdf-assets/standard_fonts/. */
  standardFontDataUrl?: string | null;
  /** Local data providers for hosts without URL-based fetch. */
  assets?: { CMapReaderFactory: object; StandardFontDataFactory: object };
  /**
   * How long the SyncTeX target marker stays visible after scrollToLocation, in milliseconds.
   * Defaults to 3200 ms.
   */
  highlightDurationMs?: number;
  /**
   * BCP 47 UI locale. Simplified Chinese is used for zh, zh-CN, zh-Hans and zh-SG; every other
   * value, including the default, uses English.
   */
  locale?: string;
}

interface PageEntry {
  number: number;
  proxy: PDFPageProxy | null;
  width: number;
  height: number;
  wrapper: HTMLDivElement;
  canvas: HTMLCanvasElement;
  /** Key (zoom + device pixel ratio) of the raster currently in the canvas, if any. */
  renderKey: string | null;
  task: RenderTask | null;
}

interface OpenContext {
  scrollLeft?: number;
  ratio: number;
  previousZoom: number;
  previousMode: 'fit' | 'custom';
  previousPage: number;
  anchor: ViewportAnchor | null;
}

const DEFAULT_CMAP_URL = '/pdf-assets/cmaps/';
const DEFAULT_STANDARD_FONT_DATA_URL = '/pdf-assets/standard_fonts/';
const DEFAULT_HIGHLIGHT_DURATION_MS = 3200;
const MAX_CACHED_TEXT_PAGES = 4;
const MAX_TEXT_ITEMS_PER_PAGE = 12_000;
const PAGE_ACQUISITION_CONCURRENCY = 2;
const BACKGROUND_ACQUISITION_CHUNK = 4;

function yieldToMain(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

export class PdfViewer {
  private readonly container: HTMLElement;
  private readonly callbacks: PdfViewerCallbacks;
  private readonly assets: PdfViewerOptions['assets'];
  private readonly cMapUrl: string | null;
  private readonly standardFontDataUrl: string | null;
  private readonly highlightDurationMs: number;
  private readonly text: PdfViewerText;
  private doc: PDFDocumentProxy | null = null;
  private loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
  private acquisition: PageAcquisitionScheduler<PDFPageProxy> | null = null;
  private generation = 0;
  private entries: PageEntry[] = [];
  private readonly renderedEntries = new Set<PageEntry>();
  private renderTasks = new Set<RenderTask>();
  private currentUrl: string | null = null;
  private currentBytes: Uint8Array | null = null;
  private zoom = 1;
  private zoomMode: 'fit' | 'custom' = 'fit';
  private loading = false;
  private error: string | null = null;
  private currentPage = 1;
  private highlightTimer: ReturnType<typeof setTimeout> | null = null;
  private highlightEl: HTMLElement | null = null;
  private scrollRaf = 0;
  private resizeRaf = 0;
  private readonly listeners = new AbortController();
  private resizeObserver: ResizeObserver | null = null;
  private pumpRunning = false;
  private pumpAgain = false;
  /** True while a pointer-anchored wheel/pinch zoom gesture is applying temporary layout. */
  private zooming = false;
  private renderingSuspended = false;
  private wheelRaf = 0;
  private wheelFactor = 1;
  private wheelAnchorX = 0;
  private wheelAnchorY = 0;
  private wheelPoint: { entry: PageEntry; fx: number; fy: number } | null = null;
  private wheelSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleResolvers: Array<() => void> = [];
  private readonly placeholder: HTMLElement;
  /** Last ordinary click on the current document, in page-local PDF points. */
  private readingClick: ReadingPosition | null = null;
  private readingPositionToken = 0;
  private readonly textBoxCache = new Map<PageEntry, Promise<TextBox[] | null>>();

  constructor(container: HTMLElement, callbacks: PdfViewerCallbacks, options: PdfViewerOptions = {}) {
    if (options.workerSrc !== undefined) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = options.workerSrc;
    } else if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
    }
    this.assets = options.assets;
    this.cMapUrl = options.cMapUrl === undefined ? DEFAULT_CMAP_URL : options.cMapUrl;
    this.standardFontDataUrl =
      options.standardFontDataUrl === undefined ? DEFAULT_STANDARD_FONT_DATA_URL : options.standardFontDataUrl;
    const highlightDurationMs = Number(options.highlightDurationMs);
    this.highlightDurationMs =
      options.highlightDurationMs !== undefined && Number.isFinite(highlightDurationMs) && highlightDurationMs >= 0
        ? highlightDurationMs
        : DEFAULT_HIGHLIGHT_DURATION_MS;
    this.text = pdfViewerText(options.locale);
    this.container = container;
    this.callbacks = callbacks;
    this.placeholder = document.createElement('div');
    this.placeholder.className = 'pdf-placeholder';
    this.container.appendChild(this.placeholder);
    this.renderPlaceholder();
    this.container.addEventListener(
      'scroll',
      () => {
        if (this.scrollRaf) return;
        this.scrollRaf = requestAnimationFrame(() => {
          this.scrollRaf = 0;
          this.updateVisiblePage();
          this.scheduleRender();
        });
      },
      { signal: this.listeners.signal }
    );
    // Chromium delivers trackpad pinch as a wheel event with ctrlKey set. Keep this listener
    // non-passive so the browser's whole-UI zoom can be cancelled only inside the PDF viewport.
    this.container.addEventListener('wheel', event => this.handleWheel(event), {
      passive: false,
      signal: this.listeners.signal
    });
    this.container.addEventListener('click', event => this.handleClick(event), { signal: this.listeners.signal });
    this.container.addEventListener('dblclick', event => this.handleDoubleClick(event), {
      signal: this.listeners.signal
    });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        // Fitting pages can itself change scrollbar visibility. Defer those
        // writes beyond the observer delivery cycle, and skip hidden tabs.
        if (this.resizeRaf || !this.doc) return;
        this.resizeRaf = requestAnimationFrame(() => {
          this.resizeRaf = 0;
          if (!this.doc || !this.entries.length || !this.container.clientWidth) return;
          if (this.zoomMode === 'fit') {
            const next = this.computeFitZoom();
            if (Math.abs(next - this.zoom) > 0.01) {
              this.zoom = next;
              this.layoutPages(true);
              this.emit();
            }
          }
          this.scheduleRender();
        });
      });
      observer.observe(this.container);
      this.resizeObserver = observer;
    }
  }

  private emit(): void {
    this.callbacks.onStatus({
      loaded: this.doc !== null,
      loading: this.loading,
      error: this.error,
      page: this.currentPage,
      pageCount: this.entries.length,
      zoom: this.zoom,
      zoomMode: this.zoomMode
    });
  }

  private renderPlaceholder(): void {
    this.placeholder.innerHTML = '';
    const icon = document.createElement('div');
    icon.className = 'pdf-placeholder-icon';
    icon.textContent = 'PDF';
    const text = document.createElement('div');
    text.className = 'pdf-placeholder-text';
    if (this.loading) {
      text.textContent = this.text.loading;
    } else if (this.error) {
      text.textContent = this.error;
      text.classList.add('error');
    } else {
      text.textContent = this.text.empty;
    }
    this.placeholder.append(icon, text);
    this.placeholder.style.display = this.entries.length > 0 ? 'none' : 'flex';
  }

  get pageCount(): number {
    return this.entries.length;
  }

  getState(): PdfStatus {
    return {
      loaded: this.doc !== null,
      loading: this.loading,
      error: this.error,
      page: this.currentPage,
      pageCount: this.entries.length,
      zoom: this.zoom,
      zoomMode: this.zoomMode
    };
  }

  /** Reclaim page bitmaps in a long-hidden editor without losing its PDF, zoom or anchor. */
  setRenderingSuspended(suspended: boolean): void {
    if (suspended === this.renderingSuspended) return;
    this.renderingSuspended = suspended;
    if (suspended) {
      this.pumpAgain = false;
      this.textBoxCache.clear();
      for (const entry of this.entries) this.releaseEntry(entry);
    } else {
      this.scheduleRender();
    }
  }

  private cancelRenders(): void {
    for (const task of this.renderTasks) {
      try {
        task.cancel();
      } catch {
        /* ignore */
      }
    }
    this.renderTasks.clear();
    this.renderedEntries.clear();
    for (const entry of this.entries) {
      entry.task = null;
      entry.renderKey = null;
    }
  }

  private releaseEntry(entry: PageEntry): void {
    if (entry.task) {
      try {
        entry.task.cancel();
      } catch {
        /* ignore */
      }
      this.renderTasks.delete(entry.task);
      entry.task = null;
    }
    entry.renderKey = null;
    this.renderedEntries.delete(entry);
    // Drop the backing store of off-screen pages so memory stays bounded.
    if (entry.canvas.width !== 0) entry.canvas.width = 0;
    if (entry.canvas.height !== 0) entry.canvas.height = 0;
  }

  private clearEntries(): void {
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    this.highlightTimer = null;
    this.highlightEl = null;
    this.textBoxCache.clear();
    for (const entry of this.entries) this.releaseEntry(entry);
    this.entries = [];
    for (const child of Array.from(this.container.children)) {
      if (child !== this.placeholder) child.remove();
    }
    this.placeholder.style.display = 'flex';
  }

  private handleWheel(event: WheelEvent): void {
    if (!event.ctrlKey && !event.metaKey) return;
    // Cancel browser page zoom / whole-UI zoom over the PDF viewport for both wheel chords
    // and trackpad pinch, even when no document is loaded yet.
    event.preventDefault();
    if (!this.doc || this.entries.length === 0) return;
    // Normalize and clamp extreme single-event spikes (and line/page modes) so zoom stays smooth.
    const factor = wheelZoomFactor(event.deltaY, event.deltaX, event.deltaMode, this.container.clientHeight);
    if (factor === 0) return;
    this.wheelFactor *= factor;
    const target = clampZoom(this.zoom * this.wheelFactor);
    if (target === this.zoom && !this.zooming) {
      // Already at a zoom bound in this direction.
      this.wheelFactor = 1;
      return;
    }
    this.wheelFactor = target / this.zoom;
    if (this.wheelAnchorX !== event.clientX || this.wheelAnchorY !== event.clientY) this.wheelPoint = null;
    this.wheelAnchorX = event.clientX;
    this.wheelAnchorY = event.clientY;
    if (!this.zooming) {
      this.zooming = true;
      // Stop stale rasterization at the old zoom; painted canvases stay visible and are
      // temporarily stretched by CSS until the gesture settles.
      this.cancelRenders();
    }
    if (!this.wheelRaf) {
      this.wheelRaf = requestAnimationFrame(() => {
        this.wheelRaf = 0;
        this.applyWheelZoom();
      });
    }
    if (this.wheelSettleTimer) clearTimeout(this.wheelSettleTimer);
    this.wheelSettleTimer = setTimeout(() => {
      this.wheelSettleTimer = null;
      this.finishZoomGesture();
    }, 140);
  }

  /** Finds the page under the pointer (or the nearest page when in a gap or margin). */
  private findAnchorEntry(clientX: number, clientY: number): PageEntry | null {
    if (this.entries.length === 0) return null;
    const containerRect = this.container.getBoundingClientRect();
    const contentY = clientY - containerRect.top + this.container.scrollTop;
    let lo = 0;
    let hi = this.entries.length - 1;
    let idx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const entry = this.entries[mid];
      if (!entry) break;
      if (entry.wrapper.offsetTop <= contentY) {
        idx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    let best: PageEntry | null = null;
    let bestDist = Infinity;
    for (const i of [idx - 1, idx, idx + 1]) {
      const entry = this.entries[i];
      if (!entry) continue;
      const r = entry.wrapper.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return entry;
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) {
        bestDist = dist;
        best = entry;
      }
    }
    return best ?? this.entries[Math.min(idx, this.entries.length - 1)] ?? null;
  }

  private applyWheelZoom(): void {
    const factor = this.wheelFactor;
    this.wheelFactor = 1;
    if (!this.zooming || !this.doc || this.entries.length === 0) return;
    if (!Number.isFinite(factor) || factor === 1) return;
    const nextZoom = clampZoom(this.zoom * factor);
    if (nextZoom === this.zoom) return;
    const container = this.container;
    const x = this.wheelAnchorX;
    const y = this.wheelAnchorY;
    const entry = this.findAnchorEntry(x, y);
    if (!entry) return;
    const before = entry.wrapper.getBoundingClientRect();
    if (!before.width || !before.height) return;
    // Reuse the original page point across frames. Reading it back from rounded scroll
    // offsets on every frame would magnify the rounding error as the page grows.
    let point = this.wheelPoint;
    if (
      !point ||
      point.entry !== entry ||
      Math.abs(before.left + point.fx * before.width - x) > 1 ||
      Math.abs(before.top + point.fy * before.height - y) > 1
    ) {
      // An intervening scroll or an edge clamp can move the original point away.
      point = { entry, fx: (x - before.left) / before.width, fy: (y - before.top) / before.height };
    }
    this.wheelPoint = point;
    const { fx, fy } = point;
    this.zoom = nextZoom;
    this.zoomMode = 'custom';
    // Cheap layout + CSS scaling: wrappers and visible canvases resize immediately while the
    // existing raster is stretched. No canvas is cleared or redrawn until the gesture ends.
    this.layoutPages(false);
    // The DOMRect retains fractional page offsets and dimensions, unlike offsetTop/Height.
    const after = entry.wrapper.getBoundingClientRect();
    const left = anchoredScrollOffset(container.scrollLeft + after.left, after.width, fx, x);
    const top = anchoredScrollOffset(container.scrollTop + after.top, after.height, fy, y);
    container.scrollLeft = left;
    container.scrollTop = top;
    this.updateVisiblePage();
    this.emit();
  }

  private finishZoomGesture(): void {
    if (!this.zooming) return;
    this.wheelPoint = null;
    this.zooming = false;
    this.wheelFactor = 1;
    this.scheduleRender();
    this.emit();
  }

  /** Drops any pending wheel zoom gesture (for explicit zoom controls, loads and destroy). */
  private cancelZoomGesture(): void {
    if (this.wheelRaf) {
      cancelAnimationFrame(this.wheelRaf);
      this.wheelRaf = 0;
    }
    if (this.wheelSettleTimer) {
      clearTimeout(this.wheelSettleTimer);
      this.wheelSettleTimer = null;
    }
    this.wheelFactor = 1;
    this.wheelPoint = null;
    this.zooming = false;
  }

  captureViewport(): PdfViewport | null {
    if (!this.doc || this.loading) return null;
    const { scrollTop, scrollLeft } = this.container;
    const anchor = captureViewportAnchor(this.spanSource(), scrollTop);
    return anchor && { anchor, scrollLeft, zoom: this.zoom, zoomMode: this.zoomMode };
  }

  /** Move an already open view without discarding its document or page rasters. */
  restoreViewport(view: PdfViewport): void {
    if (!this.doc || this.loading) return;
    this.cancelZoomGesture();
    this.invalidateReadingPosition();
    this.zoomMode = view.zoomMode;
    const zoom = view.zoomMode === 'fit' ? this.computeFitZoom() : clampZoom(view.zoom);
    if (zoom !== this.zoom) {
      this.zoom = zoom;
      this.layoutPages(false);
    }
    this.container.scrollLeft = view.scrollLeft;
    this.restoreAnchor(view.anchor);
    this.scheduleRender();
    this.emit();
  }

  private captureContext(preserve: boolean): OpenContext {
    const el = this.container;
    const scrollable = preserve && el.scrollHeight > el.clientHeight;
    return {
      ratio: scrollable ? el.scrollTop / (el.scrollHeight - el.clientHeight) : 0,
      previousZoom: this.zoom,
      previousMode: this.zoomMode,
      previousPage: this.currentPage,
      anchor:
        preserve && this.entries.length > 0 && scrollable
          ? captureViewportAnchor(this.spanSource(), el.scrollTop)
          : null
    };
  }

  private spanSource(): PageSpanSource {
    return {
      length: this.entries.length,
      span: index => {
        const entry = this.entries[index] as PageEntry;
        return { page: entry.number, top: entry.wrapper.offsetTop, height: entry.wrapper.offsetHeight };
      }
    };
  }

  private restoreAnchor(anchor: ViewportAnchor | null): void {
    if (!anchor) return;
    this.container.scrollTop = Math.max(0, anchorScrollTop(this.spanSource(), anchor));
    this.updateVisiblePage();
  }

  private cancelAcquisition(): void {
    const scheduler = this.acquisition;
    this.acquisition = null;
    scheduler?.cancel();
  }

  /** Loads a PDF URL. Preserves zoom and relative scroll position unless preserved=false. */
  async load(url: string, preserve = true): Promise<void> {
    const gen = ++this.generation;
    this.invalidateReadingPosition();
    const context = this.captureContext(preserve);
    this.cancelZoomGesture();
    this.currentUrl = url;
    this.currentBytes = null;
    this.loading = true;
    this.error = null;
    this.cancelAcquisition();
    this.cancelRenders();
    this.emit();
    try {
      const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
      if (gen !== this.generation) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = new Uint8Array(await res.arrayBuffer());
      if (gen !== this.generation) return;
      // These bytes are not kept for reload, so PDF.js may take ownership without another copy.
      await this.openDocument(data, gen, context, false);
    } catch (err) {
      if (gen !== this.generation) return;
      if (err instanceof Error && /cancelled|canceled/i.test(err.name + err.message)) return;
      this.error = this.text.loadFailed(err instanceof Error ? err.message : String(err));
      this.doc = null;
      this.clearEntries();
    } finally {
      if (gen === this.generation) {
        this.loading = false;
        this.renderPlaceholder();
        this.emit();
      }
    }
  }

  /**
   * Loads PDF bytes already obtained by the caller (for example via bounded chunk requests in
   * the Orca plugin frame). The bytes are kept for refresh/reload. Preserves zoom and relative
   * scroll position unless preserved=false.
   */
  async loadBytes(data: Uint8Array, preserve: boolean | PdfViewport = true): Promise<void> {
    const gen = ++this.generation;
    this.invalidateReadingPosition();
    const context =
      typeof preserve === 'boolean'
        ? this.captureContext(preserve)
        : {
            ratio: 0,
            previousZoom: clampZoom(preserve.zoom),
            previousMode: preserve.zoomMode,
            previousPage: preserve.anchor.page,
            anchor: preserve.anchor,
            scrollLeft: preserve.scrollLeft
          };
    this.cancelZoomGesture();
    this.currentUrl = null;
    this.currentBytes = data;
    this.loading = true;
    this.error = null;
    this.cancelAcquisition();
    this.cancelRenders();
    this.emit();
    try {
      // The bytes are kept for refresh/reload, so PDF.js gets its own copy before transfer.
      await this.openDocument(data, gen, context, true);
    } catch (err) {
      if (gen !== this.generation) return;
      if (err instanceof Error && /cancelled|canceled/i.test(err.name + err.message)) return;
      this.error = this.text.loadFailed(err instanceof Error ? err.message : String(err));
      this.doc = null;
      this.clearEntries();
    } finally {
      if (gen === this.generation) {
        this.loading = false;
        this.renderPlaceholder();
        this.emit();
      }
    }
  }

  private async openDocument(
    data: Uint8Array,
    gen: number,
    context: OpenContext,
    copyData: boolean
  ): Promise<void> {
    const oldDoc = this.doc;
    this.doc = null;
    this.cancelAcquisition();
    if (oldDoc) {
      oldDoc.destroy().catch(() => undefined);
    }
    // PDF.js transfers the buffer to its worker. Copy only when the caller retains the bytes.
    const params: Parameters<typeof pdfjsLib.getDocument>[0] = {
      data: copyData ? data.slice() : data,
      isEvalSupported: false,
      ...this.assets,
      useSystemFonts: true
    };
    if (this.cMapUrl) {
      params.cMapUrl = this.cMapUrl;
      params.cMapPacked = true;
    }
    if (this.standardFontDataUrl) {
      params.standardFontDataUrl = this.standardFontDataUrl;
    }
    const task = pdfjsLib.getDocument(params);
    this.loadingTask = task;
    const doc = await task.promise;
    if (gen !== this.generation) {
      doc.destroy().catch(() => undefined);
      return;
    }
    this.doc = doc;
    this.acquisition = new PageAcquisitionScheduler<PDFPageProxy>(pageNumber => doc.getPage(pageNumber), {
      concurrency: PAGE_ACQUISITION_CONCURRENCY
    });
    this.zoomMode = context.previousMode;
    this.zoom = context.previousZoom;
    await this.preparePages(doc, gen, context);
    if (gen !== this.generation) return;
    if (this.zoomMode === 'fit') this.zoom = this.computeFitZoom();
    this.layoutPages(false);
    // Restore the reading position once page boxes are laid out, then render only the
    // pages that are visible around that position.
    this.restoreScroll(context);
    this.scheduleRender();
    await this.whenRenderIdle();
    if (gen !== this.generation || this.doc !== doc) return;
    // Page sizes and proxies for the rest of the document are filled in after the first
    // visible paint, in bounded background chunks that yield to rendering and input.
    void this.fillRemainingPages(doc, gen).catch(() => undefined);
  }

  private requestPage(
    pageNumber: number,
    priority: PageAcquisitionPriority,
    gen: number
  ): Promise<PDFPageProxy | null> {
    if (gen !== this.generation) return Promise.resolve(null);
    const scheduler = this.acquisition;
    if (!scheduler) return Promise.resolve(null);
    return scheduler.request(pageNumber, priority);
  }

  private async preparePages(doc: PDFDocumentProxy, gen: number, context: OpenContext): Promise<void> {
    const target = context.anchor ? context.anchor.page : context.previousPage;
    const restoreNumber = target > 1 && target <= doc.numPages ? target : 0;
    // Start the restored target page immediately; it is part of the first visible window.
    const targetPromise = restoreNumber > 0 ? this.requestPage(restoreNumber, 'urgent', gen) : null;
    const first = await this.requestPage(1, 'urgent', gen);
    if (gen !== this.generation) return;
    if (!first) throw new Error('Failed to load page 1');
    const restoreProxy = targetPromise ? await targetPromise : null;
    if (gen !== this.generation) return;
    const firstViewport = first.getViewport({ scale: 1 });
    const estimate = { width: firstViewport.width, height: firstViewport.height };
    if (this.zoomMode === 'fit') {
      // Ensure zoom is computed before first layout.
      this.zoom = clampZoom(this.fitWidthFor(estimate.width));
    }
    this.clearEntries();
    for (let i = 1; i <= doc.numPages; i++) {
      const proxy = i === 1 ? first : i === restoreNumber ? restoreProxy : null;
      const viewport = proxy ? proxy.getViewport({ scale: 1 }) : estimate;
      const wrapper = document.createElement('div');
      wrapper.className = 'pdf-page';
      wrapper.dataset.page = String(i);
      const canvas = document.createElement('canvas');
      canvas.className = 'pdf-canvas';
      canvas.width = canvas.height = 0;
      wrapper.appendChild(canvas);
      this.container.appendChild(wrapper);
      this.entries.push({
        number: i,
        proxy,
        width: viewport.width,
        height: viewport.height,
        wrapper,
        canvas,
        renderKey: null,
        task: null
      });
    }
    this.currentPage = Math.min(this.currentPage, Math.max(1, this.entries.length));
    this.renderPlaceholder();
  }

  private applyEntryBoxStyle(entry: PageEntry): void {
    const { width, height } = pageBoxSize(entry.width, entry.height, this.zoom);
    entry.wrapper.style.width = `${width}px`;
    entry.wrapper.style.height = `${height}px`;
    entry.canvas.style.width = `${width}px`;
    entry.canvas.style.height = `${height}px`;
  }

  private applyPageProxy(entry: PageEntry, proxy: PDFPageProxy): boolean {
    if (entry.proxy) return false;
    entry.proxy = proxy;
    const viewport = proxy.getViewport({ scale: 1 });
    const changed = viewport.width !== entry.width || viewport.height !== entry.height;
    entry.width = viewport.width;
    entry.height = viewport.height;
    return changed;
  }

  private acquireEntry(
    entry: PageEntry,
    priority: PageAcquisitionPriority,
    gen: number
  ): Promise<PDFPageProxy | null> {
    if (entry.proxy) return Promise.resolve(entry.proxy);
    if (gen !== this.generation || this.entries[entry.number - 1] !== entry) return Promise.resolve(null);
    return this.requestPage(entry.number, priority, gen).then(proxy => {
      if (!proxy || gen !== this.generation || this.entries[entry.number - 1] !== entry) return null;
      if (!entry.proxy) {
        const anchor = captureViewportAnchor(this.spanSource(), this.container.scrollTop);
        const changed = this.applyPageProxy(entry, proxy);
        if (changed) {
          this.applyEntryBoxStyle(entry);
          this.restoreAnchor(anchor);
          this.scheduleRender();
        }
      }
      return entry.proxy;
    });
  }

  private async fillRemainingPages(doc: PDFDocumentProxy, gen: number): Promise<void> {
    const total = this.entries.length;
    for (let start = 1; start <= total; start += BACKGROUND_ACQUISITION_CHUNK) {
      if (gen !== this.generation || this.doc !== doc) return;
      const chunk: PageEntry[] = [];
      for (let n = start; n < start + BACKGROUND_ACQUISITION_CHUNK && n <= total; n++) {
        const entry = this.entries[n - 1];
        if (entry && !entry.proxy) chunk.push(entry);
      }
      if (chunk.length === 0) {
        await yieldToMain();
        continue;
      }
      const proxies = await Promise.all(chunk.map(entry => this.requestPage(entry.number, 'background', gen)));
      if (gen !== this.generation || this.doc !== doc) return;
      const anchor = captureViewportAnchor(this.spanSource(), this.container.scrollTop);
      const changed: PageEntry[] = [];
      for (let i = 0; i < chunk.length; i++) {
        const entry = chunk[i];
        const proxy = proxies[i];
        if (!entry || !proxy || this.entries[entry.number - 1] !== entry) continue;
        if (this.applyPageProxy(entry, proxy)) changed.push(entry);
      }
      if (changed.length > 0) {
        for (const entry of changed) this.applyEntryBoxStyle(entry);
        this.restoreAnchor(anchor);
        this.scheduleRender();
      }
      await yieldToMain();
    }
  }

  private fitWidthFor(pageWidth: number): number {
    return fitWidthZoom(this.container.clientWidth, pageWidth);
  }

  private computeFitZoom(): number {
    const first = this.entries[0];
    if (!first) return 1;
    return clampZoom(this.fitWidthFor(first.width));
  }

  private layoutPages(preservePosition: boolean): void {
    const anchor = preservePosition ? captureViewportAnchor(this.spanSource(), this.container.scrollTop) : null;
    for (const entry of this.entries) this.applyEntryBoxStyle(entry);
    if (!preservePosition) return;
    void this.container.offsetHeight;
    this.restoreAnchor(anchor);
  }

  private renderKey(): string {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    return `${this.zoom}:${dpr}`;
  }

  private visibleRange(): { top: number; bottom: number } {
    const el = this.container;
    const viewTop = el.scrollTop;
    const viewHeight = Math.max(1, el.clientHeight);
    // Keep one viewport of pages above and below as a render margin.
    const margin = viewHeight;
    return { top: viewTop - margin, bottom: viewTop + viewHeight + margin };
  }

  private isVisible(entry: PageEntry, range = this.visibleRange()): boolean {
    const top = entry.wrapper.offsetTop;
    const bottom = top + entry.wrapper.offsetHeight;
    return bottom >= range.top && top <= range.bottom;
  }

  private visibleEntries(): PageEntry[] {
    const range = this.visibleRange();
    const { start, end } = visibleSpanRange(this.spanSource(), range.top, range.bottom);
    return this.entries.slice(start, end);
  }

  /**
   * Releases canvases of pages outside the visible range and renders visible pages that do not
   * hold a raster for the current zoom. Only a bounded set of pages is ever rasterized.
   */
  private scheduleRender(): void {
    if (this.renderingSuspended || !this.doc || this.entries.length === 0) return;
    // Deferred while a pinch/wheel zoom gesture is active; one redraw happens on settle.
    if (this.zooming) return;
    const visible = new Set(this.visibleEntries());
    for (const entry of Array.from(this.renderedEntries)) {
      if (!visible.has(entry)) this.releaseEntry(entry);
    }
    this.pumpRender();
  }

  private pumpRender(): void {
    if (this.pumpRunning) {
      this.pumpAgain = true;
      return;
    }
    this.pumpRunning = true;
    this.runRenderPump()
      .catch(() => undefined)
      .then(() => {
        this.pumpRunning = false;
        if (this.pumpAgain) {
          this.pumpAgain = false;
          // While a zoom gesture is active, wait for its settle to restart the pump.
          if (!this.zooming) {
            this.pumpRender();
            return;
          }
        }
        const resolvers = this.idleResolvers.splice(0);
        for (const resolve of resolvers) resolve();
      });
  }

  private async runRenderPump(): Promise<void> {
    const gen = this.generation;
    const key = this.renderKey();
    const queue = this.visibleEntries().filter(entry => entry.renderKey !== key && entry.task === null);
    for (const entry of queue) {
      if (this.renderingSuspended) return;
      if (this.zooming || gen !== this.generation || key !== this.renderKey()) {
        if (!this.zooming) this.pumpAgain = true;
        return;
      }
      if (this.entries[entry.number - 1] !== entry || !this.isVisible(entry)) continue;
      await this.renderEntry(entry, key, gen);
    }
  }

  private whenRenderIdle(): Promise<void> {
    if (!this.pumpRunning) return Promise.resolve();
    return new Promise(resolve => this.idleResolvers.push(resolve));
  }

  private async renderEntry(entry: PageEntry, key: string, gen: number): Promise<void> {
    const proxy = await this.acquireEntry(entry, 'urgent', gen);
    if (
      !proxy ||
      gen !== this.generation ||
      entry.proxy !== proxy ||
      this.renderingSuspended ||
      this.zooming ||
      key !== this.renderKey() ||
      this.entries[entry.number - 1] !== entry ||
      !this.isVisible(entry)
    ) {
      return;
    }
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    // Bound each backing store even at high DPI or with unusually large page boxes.
    const scale = Math.min(
      this.zoom * dpr,
      Math.sqrt(12_000_000 / (entry.width * entry.height)),
      8192 / Math.max(entry.width, entry.height)
    );
    const viewport = proxy.getViewport({ scale });
    entry.canvas.width = Math.max(1, Math.floor(viewport.width));
    entry.canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = entry.canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    const task = proxy.render({ canvasContext: ctx, viewport });
    entry.task = task;
    this.renderTasks.add(task);
    this.renderedEntries.add(entry);
    try {
      await task.promise;
      if (gen === this.generation && entry.task === task && this.entries[entry.number - 1] === entry) {
        entry.renderKey = key;
      }
    } catch {
      /* Cancelled or failed single-page renders are retried when the page is visible again. */
    } finally {
      if (entry.task === task) entry.task = null;
      this.renderTasks.delete(task);
    }
  }

  private restoreScroll(context: OpenContext): void {
    const el = this.container;
    if (context.scrollLeft !== undefined) el.scrollLeft = context.scrollLeft;
    if (context.anchor && this.entries.length > 0) {
      this.restoreAnchor(context.anchor);
      return;
    }
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (context.ratio > 0 && maxScroll > 0) {
      el.scrollTop = context.ratio * maxScroll;
      this.updateVisiblePage();
      return;
    }
    if (context.previousPage > 1 && this.entries.length > 0) {
      const entry = this.entries[Math.min(this.entries.length, context.previousPage) - 1];
      if (entry) el.scrollTop = entry.wrapper.offsetTop;
    }
    this.updateVisiblePage();
  }

  private updateVisiblePage(): void {
    if (this.entries.length === 0) {
      this.currentPage = 1;
      return;
    }
    const probe = this.container.scrollTop + this.container.clientHeight * 0.35;
    const index = findSpanIndexAtOffset(this.spanSource(), probe);
    const page = index >= 0 ? (this.entries[index]?.number ?? 1) : 1;
    if (page !== this.currentPage) {
      this.currentPage = page;
      this.emit();
    }
  }

  private clickedPage(event: MouseEvent): PageEntry | null {
    if (!this.doc || event.button !== 0 || !(this.zoom > 0)) return null;
    const target = event.target instanceof Element ? event.target.closest('.pdf-page') : null;
    if (!target) return null;
    const entry = this.entries[Number(target.getAttribute('data-page')) - 1];
    return entry && entry.wrapper === target ? entry : null;
  }

  private handleDoubleClick(event: MouseEvent): void {
    const entry = this.clickedPage(event);
    if (!entry) return;
    const rect = entry.wrapper.getBoundingClientRect();
    const bx = (event.clientX - rect.left) / this.zoom;
    const by = (event.clientY - rect.top) / this.zoom;
    if (bx < 0 || by < 0) return;
    this.callbacks.onSyncToSource(entry.number, bx, by);
  }

  setZoom(zoom: number): void {
    this.cancelZoomGesture();
    this.zoomMode = 'custom';
    this.zoom = clampZoom(zoom);
    if (this.doc) {
      this.layoutPages(true);
      this.scheduleRender();
    }
    this.emit();
  }

  zoomBy(factor: number): void {
    this.setZoom(this.zoom * factor);
  }

  zoomActual(): void {
    this.setZoom(1);
  }

  zoomFit(): void {
    this.cancelZoomGesture();
    this.zoomMode = 'fit';
    if (this.doc && this.entries.length > 0) {
      this.zoom = this.computeFitZoom();
      this.layoutPages(true);
      this.scheduleRender();
    }
    this.emit();
  }

  refresh(): void {
    if (this.currentUrl) void this.load(this.currentUrl, true);
    else if (this.currentBytes) void this.loadBytes(this.currentBytes, true);
  }

  async reload(): Promise<void> {
    if (this.currentUrl) await this.load(this.currentUrl, true);
    else if (this.currentBytes) await this.loadBytes(this.currentBytes, true);
  }

  scrollToLocation(page: number, x: number, y: number, width: number, height: number): void {
    this.invalidateReadingPosition();
    if (this.entries.length === 0) return;
    const index = Math.max(0, Math.min(this.entries.length - 1, Math.trunc(page) - 1));
    const entry = this.entries[index];
    if (!entry) return;
    const targetTop = () =>
      Math.max(0, entry.wrapper.offsetTop + y * this.zoom - this.container.clientHeight * 0.35);
    this.container.scrollTo({ top: targetTop(), behavior: 'smooth' });
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    if (this.highlightEl) this.highlightEl.remove();
    const marker = document.createElement('div');
    marker.className = 'pdf-sync-target';
    // Keep the highlight in PDF page coordinates through zoom and split-pane changes.
    const percent = (v: number, total: number) => Math.max(0, Math.min(100, (100 * v) / total)) + '%';
    const positionMarker = () => {
      marker.style.left = percent(x, entry.width);
      marker.style.top = percent(y, entry.height);
      marker.style.width = percent(width, entry.width);
      marker.style.height = percent(height, entry.height);
    };
    positionMarker();
    marker.style.minWidth = '14px';
    marker.style.minHeight = '10px';
    entry.wrapper.appendChild(marker);
    this.highlightEl = marker;
    this.currentPage = index + 1;
    this.emit();
    this.scheduleRender();
    if (!entry.proxy) {
      const gen = this.generation;
      void this.acquireEntry(entry, 'urgent', gen).then(proxy => {
        if (!proxy || gen !== this.generation || this.highlightEl !== marker) return;
        // Both the marker and the scroll offset depend on the measured page.
        positionMarker();
        this.container.scrollTo({ top: targetTop(), behavior: 'smooth' });
      });
    }
    this.highlightTimer = setTimeout(() => {
      marker.remove();
      if (this.highlightEl === marker) this.highlightEl = null;
      this.highlightTimer = null;
    }, this.highlightDurationMs);
  }

  private invalidateReadingPosition(): void {
    this.readingClick = null;
    this.readingPositionToken++;
  }

  /** Records the last ordinary primary click on a page in page-local PDF points. */
  private handleClick(event: MouseEvent): void {
    if (event.detail > 1) return;
    const entry = this.clickedPage(event);
    if (!entry) return;
    const rect = entry.wrapper.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const x = (event.clientX - rect.left) / this.zoom;
    const y = (event.clientY - rect.top) / this.zoom;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > entry.width || y > entry.height)
      return;
    this.readingPositionToken++;
    this.readingClick = { page: entry.number, x, y };
  }

  private isPagePointVisible(entry: PageEntry, x: number, y: number): boolean {
    if (this.entries[entry.number - 1] !== entry) return false;
    if (!(x >= 0 && y >= 0 && x <= entry.width && y <= entry.height)) return false;
    const el = this.container;
    if (!(el.clientWidth > 0) || !(el.clientHeight > 0)) return false;
    const containerRect = el.getBoundingClientRect();
    const rect = entry.wrapper.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return false;
    const sx = rect.left - containerRect.left + x * this.zoom;
    const sy = rect.top - containerRect.top + y * this.zoom;
    return sx >= 0 && sx <= el.clientWidth && sy >= 0 && sy <= el.clientHeight;
  }

  /**
   * Locates the visible page around the top third of the viewport and expresses that probe
   * line in page-local PDF points. When the probe falls in a gap between pages, the nearest
   * visible page is used and the target is clamped to its bounds.
   */
  private resolveTextAnchor(): { entry: PageEntry; targetY: number; visible: VisibleRect } | null {
    const el = this.container;
    if (!this.doc || !el.clientWidth || !el.clientHeight) return null;
    const view = el.getBoundingClientRect();
    const probe = view.top + el.clientHeight / 3;
    // Use the same binary search as pointer zoom, including inter-page gaps.
    const entry = this.findAnchorEntry(view.left + el.clientWidth / 2, probe);
    if (!entry) return null;
    const page = entry.wrapper.getBoundingClientRect();
    const left = Math.max(view.left, page.left);
    const top = Math.max(view.top, page.top);
    const right = Math.min(view.left + el.clientWidth, page.right);
    const bottom = Math.min(view.top + el.clientHeight, page.bottom);
    if (right <= left || bottom <= top) return null;
    return {
      entry,
      targetY: (probe - page.top) / this.zoom,
      visible: {
        x: (left - page.left) / this.zoom,
        y: (top - page.top) / this.zoom,
        width: (right - left) / this.zoom,
        height: (bottom - top) / this.zoom
      }
    };
  }

  private loadPageTextBoxes(entry: PageEntry, gen: number): Promise<TextBox[] | null> {
    if (gen !== this.generation || this.entries[entry.number - 1] !== entry) return Promise.resolve(null);
    const cached = this.textBoxCache.get(entry);
    if (cached) {
      this.textBoxCache.delete(entry);
      this.textBoxCache.set(entry, cached);
      return cached;
    }
    const promise = (async (): Promise<TextBox[] | null> => {
      try {
        const proxy = await this.acquireEntry(entry, 'urgent', gen);
        if (!proxy || gen !== this.generation || this.entries[entry.number - 1] !== entry) return null;
        const content = await proxy.getTextContent();
        if (gen !== this.generation || this.entries[entry.number - 1] !== entry) return null;
        const viewport = proxy.getViewport({ scale: 1 });
        return extractTextBoxes(content.items as unknown as TextItemLike[], viewport.transform, {
          maxItems: MAX_TEXT_ITEMS_PER_PAGE
        });
      } catch {
        return null;
      }
    })();
    this.textBoxCache.set(entry, promise);
    while (this.textBoxCache.size > MAX_CACHED_TEXT_PAGES) {
      const oldest = this.textBoxCache.keys().next().value as PageEntry | undefined;
      if (oldest === undefined) break;
      this.textBoxCache.delete(oldest);
    }
    void promise.then(boxes => {
      if (boxes === null && this.textBoxCache.get(entry) === promise) this.textBoxCache.delete(entry);
    });
    return promise;
  }

  /**
   * Returns a reading position in page-local PDF points (top-left origin, same coordinates as
   * double-click SyncTeX). Prefers the last ordinary click on the current document while its
   * point is still visible on its page, including after zoom and scroll changes. Otherwise
   * infers an actual visible text position near the top third of the viewport on the visible
   * page, or null when no text position can be established.
   */
  async getReadingPosition(): Promise<ReadingPosition | null> {
    if (!this.doc || this.loading || this.entries.length === 0) return null;
    const click = this.readingClick;
    if (click) {
      const entry = this.entries[click.page - 1];
      if (entry && this.isPagePointVisible(entry, click.x, click.y))
        return { page: click.page, x: click.x, y: click.y };
      this.readingClick = null;
    }
    const gen = this.generation;
    const token = ++this.readingPositionToken;
    for (let attempt = 0; attempt < 2; attempt++) {
      const anchor = this.resolveTextAnchor();
      if (!anchor) return null;
      const boxes = await this.loadPageTextBoxes(anchor.entry, gen);
      if (gen !== this.generation || token !== this.readingPositionToken || !this.doc || this.loading) return null;
      if (this.entries[anchor.entry.number - 1] !== anchor.entry) return null;
      const fresh = this.resolveTextAnchor();
      if (!fresh) return null;
      if (fresh.entry !== anchor.entry) {
        if (attempt === 0) continue;
        return null;
      }
      if (!boxes || boxes.length === 0) return null;
      const position = inferTextPosition({
        boxes,
        pageWidth: fresh.entry.width,
        pageHeight: fresh.entry.height,
        targetY: fresh.targetY,
        visible: fresh.visible
      });
      return position ? { page: fresh.entry.number, x: position.x, y: position.y } : null;
    }
    return null;
  }

  destroy(): void {
    this.generation++;
    this.invalidateReadingPosition();
    this.cancelZoomGesture();
    this.cancelAcquisition();
    this.listeners.abort();
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.resizeRaf) {
      cancelAnimationFrame(this.resizeRaf);
      this.resizeRaf = 0;
    }
    if (this.scrollRaf) {
      cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = 0;
    }
    this.cancelRenders();
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    if (this.loadingTask) this.loadingTask.destroy().catch(() => undefined);
    this.doc = null;
    this.loadingTask = null;
    this.currentBytes = null;
    this.currentUrl = null;
    this.clearEntries();
    this.placeholder.remove();
  }
}
