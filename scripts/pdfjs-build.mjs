import fs from 'node:fs/promises';
import path from 'node:path';

// Ship the shared layers and controls inside each host's existing offline stylesheet.
export async function pdfStylesheet(root, hostCss, output) {
  const styles = await Promise.all(
    [hostCss, path.join(root, 'packages/editor/src/pdf-reader.css')].map(file => fs.readFile(file, 'utf8'))
  );
  await fs.writeFile(output, styles.join('\n'));
}

// The pinned PDF.js build has two dynamic-code probes and an optional PostScript JIT.
// Keep the interpreter and fail the build if an upgrade changes these call sites.
// Shared by the Orca editor and VS Code webview so one dependency bump cannot leave a host behind.
export const pdfjsCspPlugin = {
  name: 'pdfjs-interpreter-only',
  setup(builder) {
    builder.onLoad({ filter: /pdfjs-dist[\\/]build[\\/]pdf(\.worker)?\.mjs$/ }, async ({ path: file }) => {
      const source = await fs.readFile(file, 'utf8');
      const contents = source
        .replace('new Function("");', 'return false;')
        .replace(
          'return new Function("src", "srcOffset", "dest", "destOffset", compiled);',
          '/* use interpreter */'
        );
      if (source === contents || /new Function\s*\(/.test(contents)) {
        throw new Error('Review PDF.js CSP support');
      }
      return { contents, loader: 'js' };
    });
  }
};

export async function pdfResources(
  baseRoot,
  { missingMessage = 'Missing PDF.js CMaps or standard fonts for the offline webview' } = {}
) {
  const base = path.join(baseRoot, 'node_modules', 'pdfjs-dist');
  const resources = {};
  for (const dir of ['cmaps', 'standard_fonts']) {
    const folder = path.join(base, dir);
    for (const name of (await fs.readdir(folder)).sort()) {
      if (/\.(bcmap|ttf|pfb)$/.test(name)) {
        resources[name] = (await fs.readFile(path.join(folder, name))).toString('base64');
      }
    }
  }
  const names = Object.keys(resources);
  if (!names.some(name => name.endsWith('.bcmap')) || !names.some(name => /\.(ttf|pfb)$/.test(name))) {
    throw new Error(missingMessage);
  }
  return resources;
}

// A classic script shares this binding with the following nonce-protected preview script.
// Orca still embeds the same data directly in its isolated editor bundle.
export async function pdfAssetsScript(baseRoot) {
  return `const TEXPANE_PDF_DATA = Object.freeze(${JSON.stringify(await pdfResources(baseRoot))});\n`;
}
