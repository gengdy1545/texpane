// Injected by package-plugin.mjs. Decode only requested resources, never a URL from a PDF.
declare const TEXPANE_PDF_DATA: Record<string, string>;

function resource(key: string): Uint8Array {
  if (!Object.hasOwn(TEXPANE_PDF_DATA, key)) throw new Error('Unknown PDF.js resource');
  return Uint8Array.from(atob(TEXPANE_PDF_DATA[key]), c => c.charCodeAt(0));
}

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
