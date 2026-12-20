import assert from 'node:assert/strict';
import { glob, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { repository, root } from './plugin-layout.mjs';
import { releaseAssets, releaseChanges } from './release-layout.mjs';

const read = file => readFile(path.join(root, file), 'utf8');
const pkg = JSON.parse(await read('package.json'));
const orca = JSON.parse(await read('plugin/orca-plugin.json'));
const vscode = JSON.parse(await read('vscode/package.json'));
const labels = JSON.parse(await read('vscode/package.nls.json'));
const docs = new Map();
for await (const file of glob(
  ['*.md', 'docs/*.md', '.github/**/*.md', 'plugin/*.md', 'vscode/*.md', 'benchmarks/*.md', 'scripts/**/*.md'],
  { cwd: root }
)) {
  const text = (await read(file)).replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
  docs.set(file, text);
}

// Resolve GitHub links from the packaged READMEs against the checkout too.
let checked = 0;
for (const [file, text] of docs) {
  for (const [, image, target] of text.matchAll(/(!?)\[[^\]]*\]\(([^)\s]+)\)/g)) {
    if (image && file.startsWith('vscode/')) {
      assert(
        target.startsWith('https://') && !/\.svg\b/i.test(target),
        'Marketplace images must use HTTPS and raster formats'
      );
    }
    const [location, anchor] = decodeURIComponent(target).split('#');
    const source = [repository + '/blob/master/', repository + '/tree/master/'].find(prefix =>
      location.startsWith(prefix)
    );
    if (!source && /^https?:/.test(location)) continue;
    const rel = source ? location.slice(source.length) : location ? path.join(path.dirname(file), location) : file;
    assert(
      !rel.startsWith('..') && (await stat(path.join(root, rel)).catch(() => null)),
      `${file} links to missing ${target}`
    );
    if (anchor && docs.has(rel)) {
      const headings = [...docs.get(rel).matchAll(/^#+ (.+)$/gm)].map(([, heading]) =>
        heading
          .toLowerCase()
          .replace(/[^\p{L}\p{N} _-]/gu, '')
          .replaceAll(' ', '-')
      );
      assert(headings.includes(anchor), `${file} links to missing heading ${target}`);
    }
    checked++;
  }
}

async function dimensions(file) {
  const bytes = await readFile(path.join(root, 'plugin', file));
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', file + ' must be a PNG');
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

const [iconWidth, iconHeight] = await dimensions(orca.icon);
assert(iconWidth === iconHeight && iconWidth >= 128, 'Expected a square extension icon at least 128px wide');
const [width, height] = await dimensions(orca.cover.path);
assert(
  width >= 800 && height >= 500 && width * 10 === height * 16,
  'Expected a 16:10 Orca cover of at least 800×500'
);
assert(orca.screenshots.length <= 6, 'Orca accepts up to six screenshots');
for (const shot of orca.screenshots) {
  const [w, h] = await dimensions(shot.path);
  assert(w >= 1280 && h >= 800 && shot.alt.trim(), 'Invalid screenshot ' + shot.path);
}

releaseChanges(docs.get('CHANGELOG.md'), pkg.version);
releaseChanges(docs.get('vscode/CHANGELOG.md'), pkg.version);
for (const name of Object.values(releaseAssets(pkg.version))) {
  assert(docs.get('docs/getting-started.md').includes(name), 'Missing download instructions for ' + name);
}
for (const { command, title } of vscode.contributes.commands) {
  const label = labels[title.slice(1, -1)];
  assert(
    docs.get('docs/vscode.md').includes(`| TeXPane: ${label} | \`${command}\` |`),
    'Missing or stale VS Code command ' + command
  );
}
console.log(`Checked ${docs.size} guides, ${checked} local links, release names, commands and listing images.`);
