import fs from 'node:fs/promises';
import path from 'node:path';

/** Returns sorted package directories that contributed bundled code to esbuild metafiles. */
export function bundledDependencies(metafiles, root) {
  const dependencies = new Set();
  for (const metafile of metafiles) {
    if (!metafile?.inputs) continue;
    for (const input of Object.keys(metafile.inputs)) {
      const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
      if (match) dependencies.add(path.resolve(root, match[1]));
    }
  }
  return [...dependencies].sort();
}

/** Renders third-party notices from bundled packages and optional PDF.js asset licenses. */
export async function thirdPartyNotices({ root, dependencies, pdfAssets = false, extraNotices = [] }) {
  const notices = ['TeXPane third-party notices', ...extraNotices];
  for (const dir of dependencies) {
    const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    const files = (await fs.readdir(dir)).filter(file => /^(licen[cs]e|notice)(\..*)?$/i.test(file));
    if (!files.length) throw new Error('Missing third-party license for ' + pkg.name);
    notices.push(pkg.name + ' ' + pkg.version);
    for (const name of files.sort()) notices.push(await fs.readFile(path.join(dir, name), 'utf8'));
  }
  if (pdfAssets) {
    for (const name of ['cmaps/LICENSE', 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION']) {
      notices.push(name, await fs.readFile(path.join(root, 'node_modules/pdfjs-dist', name), 'utf8'));
    }
  }
  return notices.join('\n\n');
}
