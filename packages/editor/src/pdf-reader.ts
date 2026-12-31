import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PdfViewport } from './pdf-viewer.js';
import { resolveUiLocale } from './locale.js';
import { isDestination, resolveDestination, type Destination } from './pdf-destination.js';
import type { SearchHit } from './pdf-find.js';
import { PdfLayers } from './pdf-layers.js';
import { PdfHover } from './pdf-hover.js';
import { PdfSearch } from './pdf-search.js';
import { PdfSelection } from './pdf-selection.js';
import type { ReadingPosition } from './pdf-position.js';
import { PdfPageText } from './pdf-page-text.js';

interface ReaderHost {
  container: HTMLElement;
  tools: HTMLElement;
  locale?: string;
  page(number: number, background?: boolean): Promise<PDFPageProxy | null>;
  capture(): PdfViewport | null;
  restore(view: PdfViewport): void;
  visit(target: ReadingPosition): void;
}

const paths = {
  back: 'M20 12H4m7-7-7 7 7 7',
  outline: 'M5 6h.01M5 12h.01M5 18h.01M10 6h10M10 12h10M10 18h10',
  find: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
  previous: 'M6 15l6-6 6 6',
  next: 'M6 9l6 6 6-6',
  close: 'M6 6l12 12M18 6 6 18',
  more: 'M4 12h1m6 0h1m6 0h1'
};

function button(label: string, icon: keyof typeof paths, action: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.className = 'icon-btn';
  el.type = 'button';
  el.title = label;
  el.setAttribute('aria-label', label);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[icon]);
  svg.append(path);
  el.append(svg);
  el.onclick = action;
  return el;
}

function box(name: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = name;
  return el;
}

type Outline = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>;

/** Scoped to one revision, shared by both hosts. No PDF-provided HTML or URLs reach the UI. */
export class PdfReader {
  private readonly listeners = new AbortController();
  private readonly layers = new Map<number, PdfLayers>();
  readonly text = new PdfPageText(number => this.layers.get(number)?.source);
  private readonly history: PdfViewport[] = [];
  private readonly bookmarks = new Set<number>();
  private readonly tools = box('pdf-tools');
  private readonly actions = box('pdf-actions');
  private readonly menu = box('pdf-menu');
  private readonly bar = box('pdf-find');
  private readonly input = document.createElement('input');
  private readonly panel = box('pdf-panel');
  private readonly outline = box('pdf-outline');
  private readonly saved = box('pdf-saved');
  private readonly notice = box('pdf-notice');
  private noticeTimer?: ReturnType<typeof setTimeout>;
  private readonly pin = document.createElement('button');
  private readonly back: HTMLButtonElement;
  private readonly find: HTMLButtonElement;
  private readonly browse: HTMLButtonElement;
  private readonly more: HTMLButtonElement;
  private readonly hover: PdfHover;
  private readonly search: PdfSearch;
  private readonly selection: PdfSelection;
  private readonly t: (en: string, zh: string) => string;
  private pageNumber = 1;
  private navToken = 0;
  private pattern: RegExp | null = null;
  private hit: SearchHit | null = null;
  private pendingHit = false;
  private suspended = false;
  private outlineToken = 0;
  private searchStarted = false;

  constructor(
    private readonly doc: PDFDocumentProxy,
    private readonly host: ReaderHost
  ) {
    const { container, tools, locale } = host;
    const chinese = resolveUiLocale(locale) === 'zh-CN';
    this.t = (en, zh) => (chinese ? zh : en);
    const t = this.t;
    this.hover = new PdfHover(container, n => this.pageLabel(n), this.text);
    const close = t('Close', '关闭');
    const find = t('Find in PDF', '在 PDF 中查找');
    const outline = t('Bookmarks and outline', '书签和目录');
    this.back = button(t('Back to previous view', '返回上次阅读位置'), 'back', () => this.goBack());
    this.back.disabled = true;
    this.find = button(find, 'find', () => this.toggleFind(this.bar.hidden));
    this.browse = button(outline, 'outline', () => this.toggleOutline(this.panel.hidden));
    this.more = button(t('PDF tools', 'PDF 工具'), 'more', () => this.toggleMenu(this.menu.hidden));
    this.more.classList.add('pdf-more');
    this.actions.append(this.back, this.browse, this.find);
    this.tools.append(this.actions, this.more);
    tools.prepend(this.tools);
    this.menu.hidden = this.bar.hidden = this.panel.hidden = true;
    this.input.type = 'search';
    this.input.placeholder = find;
    this.input.setAttribute('aria-label', find);
    this.input.spellcheck = false;
    this.input.maxLength = 512;
    const status = box('pdf-find-status');
    status.setAttribute('role', 'status');
    const prev = button(t('Previous match', '上一个匹配项'), 'previous', () => this.search.move(-1));
    const next = button(t('Next match', '下一个匹配项'), 'next', () => this.search.move(1));
    prev.disabled = next.disabled = true;
    this.bar.append(
      this.input,
      status,
      prev,
      next,
      button(close, 'close', () => this.toggleFind(false))
    );
    const text = async (n: number) => {
      const page = await host.page(n, true);
      if (!this.suspended && !this.listeners.signal.aborted) return page && this.text.read(page);
    };
    this.notice.setAttribute('role', 'status');
    this.selection = new PdfSelection({
      container,
      layers: this.layers,
      text,
      copyAgain: () => this.notify(t('The text is ready. Copy again.', '文字已准备好，请再复制一次。'))
    });
    this.search = new PdfSearch({
      pageCount: doc.numPages,
      text,
      highlight: (pattern, hit) => this.selectHit(pattern, hit),
      status: (value, enabled) => {
        status.textContent = value;
        prev.disabled = next.disabled = !enabled;
      },
      empty: t('No matches', '无匹配'),
      incomplete: t('Partial results', '部分结果')
    });
    this.input.oninput = () => this.search.setQuery(this.input.value);
    this.input.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        this.search.move(e.shiftKey ? -1 : 1);
      }
    };
    this.pin.type = 'button';
    this.pin.onclick = () => {
      if (!this.bookmarks.delete(this.pageNumber)) this.bookmarks.add(this.pageNumber);
      this.renderBookmarks();
    };
    const header = box('pdf-outline-header');
    header.append(
      this.pin,
      button(close, 'close', () => this.toggleOutline(false))
    );
    const title = box('pdf-outline-title');
    title.textContent = t('Document outline', '文档目录');
    this.outline.append(header, this.saved, title);
    this.panel.append(this.outline);
    container.before(this.menu, this.bar, this.panel, this.notice);
    const signal = this.listeners.signal;
    const pane = container.parentElement!;
    pane.addEventListener(
      'keydown',
      event => {
        if (event.defaultPrevented || event.isComposing) return;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f')
          this.toggleFind(true);
        else if (event.altKey && event.key === 'ArrowLeft' && this.history.length) this.goBack();
        else if (event.key === 'Escape') {
          this.dismiss();
          if (!this.panel.hidden) this.toggleOutline(false);
          else if (!this.menu.hidden) this.toggleMenu(false);
          else if (!this.bar.hidden) this.toggleFind(false);
        } else return;
        event.preventDefault();
        event.stopPropagation();
      },
      { signal }
    );
    document.addEventListener(
      'pointerdown',
      event => {
        if (!(event.target instanceof Node)) return;
        if (!this.panel.hidden && !this.panel.contains(event.target) && !this.browse.contains(event.target))
          this.toggleOutline(false, false);
        if (!this.menu.hidden && !this.menu.contains(event.target) && !this.more.contains(event.target))
          this.toggleMenu(false);
      },
      { signal }
    );
  }

  private notify(message: string): void {
    clearTimeout(this.noticeTimer);
    this.notice.textContent = message;
    this.noticeTimer = setTimeout(() => (this.notice.textContent = ''), 5000);
  }

  private pageLabel(n: number): string {
    return this.t('Page ' + n, '第 ' + n + ' 页');
  }

  private toggleMenu(open: boolean): void {
    if (this.menu.hidden === !open) return;
    this.menu.hidden = !open;
    this.more.setAttribute('aria-expanded', String(open));
    if (open) this.menu.append(this.actions);
    else this.tools.prepend(this.actions);
  }

  private toggleFind(open: boolean): void {
    this.toggleMenu(false);
    this.bar.hidden = !open;
    this.find.setAttribute('aria-expanded', String(open));
    if (open) {
      this.toggleOutline(false, false);
      this.input.focus();
      this.input.select();
    } else {
      this.search.setQuery('');
      this.input.value = '';
      this.searchStarted = false;
      this.host.container.focus({ preventScroll: true });
    }
  }

  private selectHit(pattern: RegExp | null, hit: SearchHit | null): void {
    this.pattern = pattern;
    this.hit = hit;
    this.pendingHit = !!hit;
    if (hit) {
      this.navToken++;
      this.dismiss();
      if (!this.searchStarted) this.remember();
      this.searchStarted = true;
    }
    this.selection.preserve(() => {
      for (const [number, layer] of this.layers) this.mark(number, layer);
    });
    if (hit && this.pendingHit) this.host.visit({ page: hit.page, x: 0, y: 0 });
  }

  private mark(number: number, layer: PdfLayers): void {
    const current = this.hit?.page === number ? this.hit.index : -1;
    const mark = layer.highlight(this.pattern, current);
    if (mark && this.pendingHit) {
      this.pendingHit = false;
      const rect = mark.getBoundingClientRect();
      const container = this.host.container;
      const view = container.getBoundingClientRect();
      container.scrollTop += rect.top - view.top - view.height * 0.35;
      if (rect.left < view.left || rect.right > view.right)
        container.scrollLeft += rect.left - view.left - view.width * 0.2;
    }
  }

  private remember(): void {
    const view = this.host.capture();
    if (!view) return;
    this.history.push(view);
    if (this.history.length > 50) this.history.shift();
    this.back.disabled = false;
  }

  private goBack(): void {
    const view = this.history.pop();
    if (!view) return;
    this.cancelNavigation();
    this.searchStarted = false;
    this.toggleMenu(false);
    this.toggleOutline(false, false);
    this.host.restore(view);
    this.back.disabled = !this.history.length;
    this.host.container.focus({ preventScroll: true });
  }

  private resolve(dest: Destination) {
    return resolveDestination(this.doc, dest, n => this.host.page(n)).catch(() => null);
  }

  private async follow(dest: Destination): Promise<void> {
    this.cancelNavigation();
    const token = this.navToken;
    const target = await this.resolve(dest);
    if (!target || token !== this.navToken) return;
    this.remember();
    this.host.visit({ page: target.page.pageNumber, x: target.x, y: target.y });
    this.host.container.focus({ preventScroll: true });
  }

  cancelNavigation(): void {
    this.navToken++;
    this.pendingHit = false;
    this.dismiss();
  }

  dismiss(): void {
    this.hover.dismiss();
  }

  setPage(number: number): void {
    if (this.pageNumber === number) return;
    this.pageNumber = number;
    if (!this.panel.hidden) this.renderBookmarks();
  }

  private renderBookmarks(): void {
    const selected = this.bookmarks.has(this.pageNumber);
    this.pin.textContent = selected
      ? this.t('Remove bookmark', '移除书签')
      : this.t('Bookmark this page', '收藏当前页');
    this.pin.setAttribute('aria-pressed', String(selected));
    this.saved.replaceChildren();
    for (const page of [...this.bookmarks].sort((a, b) => a - b)) {
      const entry = document.createElement('button');
      entry.type = 'button';
      entry.textContent = this.pageLabel(page);
      entry.onclick = () => {
        this.toggleOutline(false);
        this.cancelNavigation();
        this.remember();
        this.host.visit({ page, x: 0, y: 0 });
      };
      this.saved.append(entry);
    }
  }

  private toggleOutline(open: boolean, focus = true): void {
    this.toggleMenu(false);
    if (this.panel.hidden === !open) return;
    this.panel.hidden = !open;
    this.browse.setAttribute('aria-expanded', String(open));
    const token = ++this.outlineToken;
    this.outline.querySelector('.pdf-tree')?.remove();
    if (!open) {
      this.saved.replaceChildren();
      if (focus) this.host.container.focus({ preventScroll: true });
      return;
    }
    this.renderBookmarks();
    const tree = box('pdf-tree');
    this.outline.style.maxHeight = Math.max(80, Math.min(480, this.host.container.clientHeight - 14)) + 'px';
    this.outline.append(tree);
    this.pin.focus();
    tree.textContent = this.t('Loading…', '正在加载…');
    void this.doc
      .getOutline()
      .catch(() => null)
      .then(items => {
        if (token !== this.outlineToken) return;
        tree.textContent = '';
        if (items?.length) this.appendOutline(tree, items);
        else tree.textContent = this.t('No embedded outline', '此 PDF 没有内置目录');
      });
  }

  private appendOutline(parent: HTMLElement, items: Outline): void {
    let offset = 0;
    const add = () => {
      const end = Math.min(offset + 100, items.length);
      for (; offset < end; offset++) {
        const { title, dest, items: children } = items[offset];
        const row = box('pdf-outline-row');
        const link = document.createElement('button');
        link.type = 'button';
        link.textContent = title;
        link.disabled = !isDestination(dest);
        link.onclick = () => {
          if (!isDestination(dest)) return;
          this.toggleOutline(false);
          void this.follow(dest);
        };
        if (children?.length) {
          const group = box('pdf-outline-group');
          group.hidden = true;
          const expand = button(this.t('Toggle section', '展开或折叠章节'), 'next', () => {
            group.hidden = !group.hidden;
            expand.setAttribute('aria-expanded', String(!group.hidden));
            if (!group.hidden && !group.childElementCount) this.appendOutline(group, children);
          });
          expand.setAttribute('aria-expanded', 'false');
          row.append(expand, link);
          parent.append(row, group);
        } else {
          row.append(link);
          parent.append(row);
        }
      }
      if (offset < items.length) {
        const more = document.createElement('button');
        more.type = 'button';
        more.textContent = this.t('Show more', '显示更多');
        more.onclick = () => {
          more.remove();
          add();
        };
        parent.append(more);
      }
    };
    add();
  }

  mount(page: PDFPageProxy, wrapper: HTMLElement, zoom: number): void {
    const number = page.pageNumber;
    if (this.layers.has(number)) return;
    const layer = new PdfLayers(page, this.text.read(page), wrapper, zoom, {
      label: this.t('Follow PDF link', '跳转到 PDF 链接目标'),
      follow: dest => void this.follow(dest),
      preview: (dest, link) => this.hover.show(link, () => this.resolve(dest)),
      dismiss: () => this.dismiss(),
      ready: () => this.selection.preserve(() => this.mark(number, layer))
    });
    this.layers.set(number, layer);
  }

  layer(number: number): PdfLayers | undefined {
    return this.layers.get(number);
  }

  release(number: number): void {
    this.selection.preserve(() => {
      this.layers.get(number)?.destroy();
      this.layers.delete(number);
    });
  }

  suspend(suspended: boolean): void {
    this.suspended = suspended;
    if (suspended) this.text.clear();
    else this.selection.retain();
    this.cancelNavigation();
    this.toggleOutline(false, false);
    this.search.suspend(suspended);
  }

  destroy(): void {
    this.listeners.abort();
    this.selection.destroy();
    this.suspend(true);
    for (const layer of this.layers.values()) layer.destroy();
    this.layers.clear();
    clearTimeout(this.noticeTimer);
    for (const el of [this.tools, this.menu, this.bar, this.panel, this.notice]) el.remove();
  }
}
