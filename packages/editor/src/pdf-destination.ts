import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

export type Destination = string | unknown[];
export interface ResolvedDestination {
  page: PDFPageProxy;
  citation: boolean;
  x: number;
  y: number;
}

export function isDestination(value: unknown): value is Destination {
  return (typeof value === 'string' && value.length > 0) || Array.isArray(value);
}

// Only document-local GoTo destinations. PDF URLs, actions and scripts are never dispatched.
export async function resolveDestination(
  doc: PDFDocumentProxy,
  dest: Destination,
  acquire: (number: number) => Promise<PDFPageProxy | null>
): Promise<ResolvedDestination | null> {
  const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
  if (!Array.isArray(explicit)) return null;
  const [ref, kind, a, b, c, d] = explicit;
  if (!Number.isInteger(ref) && !(ref && Number.isInteger(ref.num) && Number.isInteger(ref.gen))) return null;
  const page = 1 + (typeof ref === 'number' ? ref : await doc.getPageIndex(ref));
  if (!(page >= 1 && page <= doc.numPages)) return null;
  const proxy = await acquire(page);
  if (!proxy) return null;
  const citation = typeof dest === 'string' && /^(?:cite|bibitem|bib)[.:_-]/i.test(dest);
  const view = proxy.getViewport({ scale: 1 });
  const [left, , , top] = proxy.view;
  let x = left;
  let y = top;
  // Keep the user's zoom while following PDF destinations.
  switch (kind?.name) {
    case 'XYZ':
      x = a ?? left;
      y = b ?? top;
      break;
    case 'FitH':
    case 'FitBH':
      y = a ?? top;
      break;
    case 'FitV':
    case 'FitBV':
      x = a ?? left;
      break;
    case 'FitR':
      if (![a, b, c, d].every(Number.isFinite)) return null;
      x = Math.min(a, c);
      y = Math.max(b, d);
      break;
    case 'Fit':
    case 'FitB':
      return { page: proxy, citation, x: 0, y: 0 };
    default:
      return null;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const [vx, vy] = view.convertToViewportPoint(x, y);
  return {
    page: proxy,
    citation,
    x: Math.max(0, Math.min(view.width, vx)),
    y: Math.max(0, Math.min(view.height, vy))
  };
}
