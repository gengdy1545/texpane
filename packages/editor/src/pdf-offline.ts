// Embedded PDF.js resources and the in-process worker for isolated hosts (Orca editor and VS Code
// webview). Bundlers replace TEXPANE_PDF_DATA with the CMaps and standard fonts to embed; only
// requested resources are decoded, never a URL from a PDF.
import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs';

declare const TEXPANE_PDF_DATA: Record<string, string>;

function resource(key: string): Uint8Array {
  if (!Object.hasOwn(TEXPANE_PDF_DATA, key)) throw new Error('Unknown PDF.js resource');
  return Uint8Array.from(atob(TEXPANE_PDF_DATA[key]), c => c.charCodeAt(0));
}

// Force PDF.js' in-process fake worker: the bundled WorkerMessageHandler is available
// synchronously, so PDF.js never creates a Worker, uses eval, or downloads assets.
(globalThis as unknown as { pdfjsWorker?: { WorkerMessageHandler: unknown } }).pdfjsWorker = {
  WorkerMessageHandler
};

export const pdfAssets = {
  CMapReaderFactory: class {
    async fetch({ name }: { name: string }) {
      return { cMapData: resource(name + '.bcmap'), isCompressed: true };
    }
  },
  StandardFontDataFactory: class {
    async fetch({ filename }: { filename: string }) {
      return resource(filename);
    }
  }
};
