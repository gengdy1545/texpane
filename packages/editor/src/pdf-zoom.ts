/**
 * Pure PDF zoom and page-layout math shared by the viewer and its tests. Values are expressed
 * in page-local PDF points (scale 1) and CSS pixels of the viewer container.
 */

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 5;

/** Horizontal padding kept around a fit-width page, in CSS pixels. */
const FIT_WIDTH_PADDING = 32;
const MIN_FIT_AVAILABLE = 120;
const WHEEL_LINE_HEIGHT = 16;
const WHEEL_DELTA_LIMIT = 160;
const WHEEL_ZOOM_RATE = 0.0025;

export function clampZoom(z: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
}

/** Zoom that fits a page of `pageWidth` points into the container width. */
export function fitWidthZoom(containerWidth: number, pageWidth: number): number {
  const available = Math.max(MIN_FIT_AVAILABLE, containerWidth - FIT_WIDTH_PADDING);
  return available / Math.max(1, pageWidth);
}

/** On-screen CSS size of a page at `zoom`, rounded to two decimals. */
export function pageBoxSize(width: number, height: number, zoom: number): { width: number; height: number } {
  return {
    width: Math.round(width * zoom * 100) / 100,
    height: Math.round(height * zoom * 100) / 100
  };
}

/**
 * Multiplicative zoom factor for one wheel event. Normalizes the delta to pixels, using
 * `pageHeight` for page-mode deltas, clamps single-event spikes, and returns 0 when the delta
 * is unusable.
 */
export function wheelZoomFactor(deltaY: number, deltaX: number, deltaMode: number, pageHeight: number): number {
  let delta = deltaY !== 0 ? deltaY : deltaX;
  if (!Number.isFinite(delta) || delta === 0) return 0;
  if (deltaMode === 1) delta *= WHEEL_LINE_HEIGHT;
  else if (deltaMode === 2) delta *= Math.max(1, pageHeight);
  if (!Number.isFinite(delta)) return 0;
  delta = Math.max(-WHEEL_DELTA_LIMIT, Math.min(WHEEL_DELTA_LIMIT, delta));
  return delta === 0 ? 0 : Math.exp(-delta * WHEEL_ZOOM_RATE);
}

/**
 * Scroll offset that keeps the grabbed point of a page (given as the fraction `fraction` of
 * its on-screen size) under the pointer. Use the same origin for the unscrolled page and pointer.
 */
export function anchoredScrollOffset(
  pageOffset: number,
  pageSize: number,
  fraction: number,
  pointer: number
): number {
  return pageOffset + fraction * pageSize - pointer;
}
