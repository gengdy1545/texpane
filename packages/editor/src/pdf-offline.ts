// Orca embeds TEXPANE_PDF_DATA at build time. VS Code loads it from pdf-assets.js first.
// Decode only requested CMaps and standard fonts. Never load a URL from a PDF.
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
