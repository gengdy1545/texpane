import type { PdfLayers } from './pdf-layers.js';
import { plainText, type PageText } from './pdf-page-text.js';
import type { Box } from './pdf-text-lines.js';

/** An offset into the plain text of a page. It outlives the DOM of that page. */
export interface TextPoint {
  page: number;
  offset: number;
}

interface NativeSelection {
  anchorNode: Node | null;
  anchorOffset: number;
  focusNode: Node | null;
  focusOffset: number;
}

interface SelectionHost {
  container: HTMLElement;
  /** Mounted pages. Others keep their selected text here without a canvas or DOM. */
  layers: ReadonlyMap<number, PdfLayers>;
  /** Null for a page that cannot be read, undefined while the viewer is suspended. */
  text(page: number): Promise<PageText | null | undefined>;
  /** The browser refused a copy that had to wait for text. The text is ready now. */
  copyAgain(): void;
}

const EMPTY: NativeSelection = { anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 };
const TIME_SLICE_MS = 8;
// A press on a link or a double-click becomes a drag only after the pointer has clearly moved.
const CLICK_SLACK_PX = 4;
const SCROLLBAR_PX = 16;

/** Autoscroll velocity in pixels per millisecond, rising with the distance past the edge. */
export function edgeSpeed(value: number, from: number, to: number): number {
  const margin = 4;
  const past = value < from + margin ? value - from - margin : value > to - margin ? value - to + margin : 0;
  return Math.sign(past) * Math.min(2.5, 0.4 + Math.abs(past) / 40);
}

export function ordered(a: TextPoint, b: TextPoint): [TextPoint, TextPoint] {
  return a.page < b.page || (a.page === b.page && a.offset <= b.offset) ? [a, b] : [b, a];
}

/** Text between two ordered points. Pages are separated by one line break. */
export function selectedText(texts: ReadonlyMap<number, string>, start: TextPoint, end: TextPoint): string {
  const pages: string[] = [];
  for (let page = start.page; page <= end.page; page++) {
    const from = page === start.page ? start.offset : 0;
    const text = texts.get(page) ?? '';
    pages.push(page === end.page ? text.slice(from, end.offset) : text.slice(from).replace(/\n$/, ''));
  }
  return pages.join('\n').replaceAll('\0', '');
}

/** The viewer maps the pointer to text and owns the selected range. The browser selection only
 * mirrors the mounted part, which provides painting, keyboard extension and the Copy command. */
export class PdfSelection {
  private anchor: TextPoint | null = null;
  private focus: TextPoint | null = null;
  private shown = EMPTY;
  private readonly texts = new Map<number, string>();
  private loading: Promise<void> | null = null;
  private readonly listeners = new AbortController();
  private drag: AbortController | null = null;
  private pointer = { x: 0, y: 0 };
  private slack = 0;
  private near: { page: number; column: Box } | null = null;
  private raf = 0;
  private lastFrame = 0;
  /** The click that ends a drag must not follow a link, open the source or move the reading position. */
  private dragged = false;

  constructor(private readonly host: SelectionHost) {
    const { container } = host;
    const { signal } = this.listeners;
    container.addEventListener('mousedown', event => this.press(event), { signal });
    for (const type of ['click', 'dblclick'] as const) {
      container.addEventListener(type, event => this.dragged && event.detail && event.stopPropagation(), {
        signal,
        capture: true
      });
    }
    container.addEventListener('scroll', () => this.schedule(), { signal, passive: true });
    document.addEventListener('selectionchange', () => this.adopt(), { signal });
    // Without a mounted part the event targets the body instead of the viewer.
    document.addEventListener('copy', event => this.copy(event), { signal });
    // Chromium disables the Copy command without a native selection unless this is cancelled.
    document.addEventListener('beforecopy', event => this.range && this.owned() && event.preventDefault(), {
      signal
    });
  }

  private get range(): [TextPoint, TextPoint] | null {
    const { anchor, focus } = this;
    if (!anchor || !focus || (anchor.page === focus.page && anchor.offset === focus.offset)) return null;
    return ordered(anchor, focus);
  }

  private press(event: MouseEvent): void {
    this.dragged = false;
    // Leave middle-click scrolling to the browser.
    if (event.button === 1 || !(event.target instanceof Element)) return;
    const { container, layers } = this.host;
    // Native dragging would guess between absolutely positioned runs. A native right press
    // would also clear the selection when a later drag ends at the same point.
    event.preventDefault();
    container.focus({ preventScroll: true });
    // The context menu can copy the selection. Control-click opens it on macOS.
    if (event.button !== 0 || (event.ctrlKey && navigator.platform.startsWith('Mac'))) return;
    this.stop();
    const { target, clientX: x, clientY: y } = event;
    if (target === container && this.onScrollbar(x, y)) return;
    const anchor = event.shiftKey ? this.anchor : null;
    // Extending over a link must not follow it.
    this.dragged = !!anchor;
    const page = target.closest<HTMLElement>('.pdf-page');
    const ready = !page || typeof layers.get(Number(page.dataset.page))?.plain === 'string';
    this.near = null;
    const point = ready ? this.hit(x, y) : null;
    if (!point) {
      if (!anchor) this.clear();
      return;
    }
    this.select(anchor ?? point, point);
    this.pointer = { x, y };
    this.slack = event.detail > 1 || target.closest('.pdf-link') ? CLICK_SLACK_PX : 0;
    this.drag = new AbortController();
    const { signal } = this.drag;
    // The window keeps receiving a captured pointer outside the frame.
    window.addEventListener('mousemove', move => this.move(move), { signal });
    window.addEventListener('mouseup', up => this.finish(up), { signal });
    window.addEventListener('blur', () => this.stop(), { signal });
  }

  private onScrollbar(x: number, y: number): boolean {
    const { container } = this.host;
    const { right, bottom } = container.getBoundingClientRect();
    return (
      (x > right - SCROLLBAR_PX && container.scrollHeight > container.clientHeight) ||
      (y > bottom - SCROLLBAR_PX && container.scrollWidth > container.clientWidth)
    );
  }

  private move(event: MouseEvent): void {
    // The button was released where this frame could not observe it.
    if (!(event.buttons & 1)) return this.stop();
    const { clientX: x, clientY: y } = event;
    if (!this.dragged && Math.hypot(x - this.pointer.x, y - this.pointer.y) < this.slack) return;
    this.pointer = { x, y };
    this.dragged = true;
    this.schedule();
  }

  private finish(event: MouseEvent): void {
    if (event.button !== 0) return;
    if (this.dragged) {
      this.pointer = { x: event.clientX, y: event.clientY };
      this.extend();
      this.dragged = !!this.range;
    }
    this.stop();
  }

  private stop(): void {
    this.drag?.abort();
    this.drag = null;
    cancelAnimationFrame(this.raf);
    this.raf = this.lastFrame = 0;
  }

  /** At most one update per frame, however often the pointer reports. */
  private schedule(): void {
    if (this.drag && this.dragged && !this.raf) this.raf = requestAnimationFrame(now => this.frame(now));
  }

  private frame(now: number): void {
    this.raf = 0;
    const { container } = this.host;
    const view = container.getBoundingClientRect();
    const elapsed = this.lastFrame ? Math.min(50, now - this.lastFrame) : 16;
    const { scrollLeft, scrollTop } = container;
    const down = edgeSpeed(this.pointer.y, view.top, view.bottom);
    const right = edgeSpeed(this.pointer.x, view.left, view.right);
    if (down) container.scrollTop += down * elapsed;
    if (right) container.scrollLeft += right * elapsed;
    this.extend();
    const scrolled = container.scrollTop !== scrollTop || container.scrollLeft !== scrollLeft;
    this.lastFrame = scrolled ? now : 0;
    if (scrolled) this.schedule();
  }

  private extend(): void {
    const view = this.host.container.getBoundingClientRect();
    const point = this.hit(
      Math.max(view.left, Math.min(view.right, this.pointer.x)),
      Math.max(view.top, Math.min(view.bottom, this.pointer.y))
    );
    if (point && this.anchor) this.select(this.anchor, point);
  }

  private hit(x: number, y: number): TextPoint | null {
    let page = 0;
    let nearest = Infinity;
    for (const [number, layer] of this.host.layers) {
      if (!layer.plain) continue;
      const { top, bottom } = layer.bounds();
      const distance = Math.max(top - y, y - bottom, 0);
      if (distance >= nearest) continue;
      nearest = distance;
      page = number;
    }
    const near = this.near?.page === page ? this.near.column : null;
    const caret = this.host.layers.get(page)?.caret(x, y, near);
    if (!caret) return null;
    this.near = { page, column: caret.column };
    return { page, offset: caret.offset };
  }

  private select(anchor: TextPoint, focus: TextPoint): void {
    const same = this.focus && this.focus.page === focus.page && this.focus.offset === focus.offset;
    if (same && this.anchor === anchor) return;
    this.anchor = anchor;
    this.focus = focus;
    this.show();
    this.retain();
  }

  clear(): void {
    this.anchor = this.focus = null;
    this.show();
    this.retain();
  }

  /** Mirror the part of the range that is in the DOM. */
  private show(): void {
    const native = window.getSelection();
    if (!native) return;
    this.shown = this.visible() ?? EMPTY;
    const { anchorNode, anchorOffset, focusNode, focusOffset } = this.shown;
    if (anchorNode && focusNode) native.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
    else native.removeAllRanges();
  }

  private visible(): NativeSelection | null {
    if (!this.anchor || !this.focus) return null;
    const [start, end] = ordered(this.anchor, this.focus);
    let first = Infinity;
    let last = 0;
    for (const [page, layer] of this.host.layers) {
      if (!layer.plain || page < start.page || page > end.page) continue;
      first = Math.min(first, page);
      last = Math.max(last, page);
    }
    const from = this.host.layers.get(first)?.position(first === start.page ? start.offset : 0);
    const to = this.host.layers.get(last)?.position(last === end.page ? end.offset : Infinity);
    if (!from || !to) return null;
    const [anchor, focus] = start === this.anchor ? [from, to] : [to, from];
    return { anchorNode: anchor[0], anchorOffset: anchor[1], focusNode: focus[0], focusOffset: focus[1] };
  }

  private owned(): boolean {
    const native = window.getSelection();
    const { shown } = this;
    return (
      native?.anchorNode === shown.anchorNode &&
      native.focusNode === shown.focusNode &&
      native.anchorOffset === shown.anchorOffset &&
      native.focusOffset === shown.focusOffset
    );
  }

  /** Mounting, releasing and search marks replace DOM nodes. Restore the mirror afterwards,
   * unless the reader has moved on to another control. */
  preserve(change: () => void): void {
    const owned = this.anchor && this.owned();
    change();
    if (owned) this.show();
    this.schedule();
  }

  /** Follow keyboard changes inside the PDF and give way to a selection anywhere else. */
  private adopt(): void {
    if (this.owned()) return;
    const native = window.getSelection();
    const { shown } = this;
    const resolve = (node: Node | null | undefined, offset = 0): TextPoint | null => {
      const element = node instanceof Element ? node : node?.parentElement;
      const page = Number(element?.closest<HTMLElement>('.pdf-page')?.dataset.page);
      const position = node && this.host.layers.get(page)?.offsetOf(node, offset);
      return typeof position === 'number' ? { page, offset: position } : null;
    };
    // An unchanged end may stand for text on a page that is no longer mounted.
    const anchor =
      native?.anchorNode === shown.anchorNode && native?.anchorOffset === shown.anchorOffset
        ? this.anchor
        : resolve(native?.anchorNode, native?.anchorOffset);
    const focus =
      native?.focusNode === shown.focusNode && native?.focusOffset === shown.focusOffset
        ? this.focus
        : resolve(native?.focusNode, native?.focusOffset);
    this.stop();
    this.anchor = anchor && focus ? anchor : null;
    this.focus = anchor && focus ? focus : null;
    this.shown = EMPTY;
    if (native && this.anchor) {
      const { anchorNode, anchorOffset, focusNode, focusOffset } = native;
      this.shown = { anchorNode, anchorOffset, focusNode, focusOffset };
    }
    this.retain();
  }

  /** Keep the plain text of selected pages, so copying never depends on mounted pages. */
  retain(): void {
    const { range } = this;
    for (const page of this.texts.keys()) {
      if (!range || page < range[0].page || page > range[1].page) this.texts.delete(page);
    }
    if (!range) return;
    for (const [page, { plain }] of this.host.layers) {
      if (plain !== null && page >= range[0].page && page <= range[1].page) this.texts.set(page, plain);
    }
    if (this.missing()) this.loading ??= this.load().finally(() => (this.loading = null));
  }

  /** The first selected page without text, or 0. */
  private missing(): number {
    const { range } = this;
    if (range) {
      for (let page = range[0].page; page <= range[1].page; page++) if (!this.texts.has(page)) return page;
    }
    return 0;
  }

  /** Shift-click can span pages that were never shown. */
  private async load(): Promise<void> {
    let since = performance.now();
    for (let page = this.missing(); page; page = this.missing()) {
      // Skip a page that cannot be read. A suspended viewer calls `retain` when it resumes.
      const content = await this.host.text(page).catch(() => null);
      if (content === undefined || this.listeners.signal.aborted) return;
      this.texts.set(page, content ? plainText(content).text : '');
      if (performance.now() - since < TIME_SLICE_MS) continue;
      // PDF.js extracts text on this thread.
      await new Promise(resolve => setTimeout(resolve, 0));
      since = performance.now();
    }
    // The range may have shrunk while a page was loading.
    this.retain();
  }

  private copy(event: ClipboardEvent): void {
    const { range } = this;
    if (!range || !event.clipboardData || !this.owned()) return;
    event.preventDefault();
    if (!this.missing()) {
      event.clipboardData.setData('text/plain', selectedText(this.texts, ...range));
      return;
    }
    const { anchor, focus } = this;
    void this.loading?.then(() => {
      // Never copy a later selection, here or in another control.
      if (this.anchor !== anchor || this.focus !== focus || !this.owned() || this.missing()) return;
      // The browser allows this for a few seconds after the key press.
      if (!document.execCommand('copy')) this.host.copyAgain();
    });
  }

  destroy(): void {
    this.listeners.abort();
    this.stop();
    this.anchor = this.focus = null;
    this.texts.clear();
  }
}
