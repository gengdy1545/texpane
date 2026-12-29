import type { RenderTask } from 'pdfjs-dist';
import type { ResolvedDestination } from './pdf-destination.js';
import type { TextBox } from './pdf-position.js';
import { hoverRaster, hoverRegion } from './pdf-hover-layout.js';
import type { PdfPageText } from './pdf-page-text.js';

/** A single transient crop. Never resize, scroll to or rasterize the whole destination page. */
export class PdfHover {
  private token = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private task?: RenderTask;
  private popup?: HTMLElement;
  private canvas?: HTMLCanvasElement;

  constructor(
    private readonly container: HTMLElement,
    private readonly pageLabel: (page: number) => string,
    private readonly text: PdfPageText
  ) {}

  dismiss(): void {
    this.token++;
    clearTimeout(this.timer);
    this.task?.cancel();
    this.task = undefined;
    this.popup?.remove();
    this.popup = undefined;
    if (this.canvas) this.canvas.width = this.canvas.height = 0;
    this.canvas = undefined;
  }

  show(link: HTMLElement, resolve: () => Promise<ResolvedDestination | null>): void {
    this.dismiss();
    const token = this.token;
    const current = () => token === this.token && link.isConnected;
    this.timer = setTimeout(() => {
      if (!current()) return;
      void resolve()
        .then(async result => {
          if (!result || !current()) return;
          const { page, x, y } = result;
          const boxes = x && y ? await this.text.boxes(page).catch(() => null) : null;
          if (!current()) return;
          await this.render(link, result, boxes ?? [], current);
        })
        .catch(() => {
          if (token === this.token) this.dismiss();
        });
    }, 320);
  }

  private async render(
    link: HTMLElement,
    target: ResolvedDestination,
    boxes: TextBox[],
    current: () => boolean
  ): Promise<void> {
    const { page, citation } = target;
    const area = this.container.getBoundingClientRect();
    const anchor = link.getBoundingClientRect();
    const above = anchor.top - area.top;
    const below = area.bottom - anchor.bottom;
    const limit = {
      width: Math.min(590, area.width - 32),
      height: Math.min(190, Math.max(above, below) - 64)
    };
    if (limit.width < 100 || limit.height < 50) return;
    const base = page.getViewport({ scale: 1 });
    const crop = hoverRegion(base, target, boxes, citation, limit);
    const dpr = (window.devicePixelRatio || 1) * (window.visualViewport?.scale || 1);
    const raster = hoverRaster(crop, limit, dpr);
    const canvas = document.createElement('canvas');
    this.canvas = canvas;
    canvas.width = raster.width;
    canvas.height = raster.height;
    canvas.style.width = raster.cssWidth + 'px';
    canvas.style.height = raster.cssHeight + 'px';
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return this.dismiss();
    // Translate PDF.js output directly into the final pixels, without resizing a page bitmap.
    const task = page.render({
      canvasContext: ctx,
      viewport: page.getViewport({ scale: raster.scale }),
      transform: [1, 0, 0, 1, -crop.x * raster.scale, -crop.y * raster.scale]
    });
    this.task = task;
    try {
      await task.promise;
    } finally {
      if (this.task === task) this.task = undefined;
      page.cleanup();
    }
    if (!current()) return;
    const popup = document.createElement('div');
    this.popup = popup;
    popup.className = 'pdf-hover';
    popup.setAttribute('role', 'tooltip');
    popup.textContent = this.pageLabel(page.pageNumber);
    const frame = document.createElement('div');
    frame.className = 'pdf-hover-crop';
    frame.append(canvas);
    const marker = document.createElement('span');
    if (crop.focus) {
      marker.className = 'pdf-hover-focus';
      const focus = crop.focus;
      if (crop.isolated) {
        frame.classList.add('pdf-hover-reference');
      } else {
        marker.style.left = ((focus.x - crop.x) / crop.width) * 100 + '%';
        marker.style.top = ((focus.y - crop.y) / crop.height) * 100 + '%';
        marker.style.width = (focus.width / crop.width) * 100 + '%';
        marker.style.height = (focus.height / crop.height) * 100 + '%';
      }
    } else {
      marker.className = 'pdf-hover-tick';
      marker.style.top =
        Math.max(0, Math.min(raster.cssHeight - 10, ((target.y - crop.y) * raster.cssHeight) / crop.height)) +
        'px';
    }
    frame.append(marker);
    popup.append(frame);
    this.container.before(popup);
    const parent = popup.offsetParent?.getBoundingClientRect();
    if (!parent) return this.dismiss();
    const rect = popup.getBoundingClientRect();
    const center = (anchor.left + anchor.right - rect.width) / 2;
    const x = Math.max(area.left + 5, Math.min(area.right - rect.width - 5, center));
    const y = below >= above ? anchor.bottom + 6 : anchor.top - rect.height - 6;
    // Fractional system zoom can put even a correctly sized bitmap between physical pixels.
    const bitmap = canvas.getBoundingClientRect();
    const snap = (value: number) => Math.round(value * dpr) / dpr - value;
    popup.style.left = x - parent.left + snap(x + bitmap.left - rect.left) + 'px';
    popup.style.top = y - parent.top + snap(y + bitmap.top - rect.top) + 'px';
  }
}
