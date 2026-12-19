import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { root } from './plugin-layout.mjs';

const fixedWebFiles = ['app.css', 'app.js', 'index.html', 'pdf.worker.min.mjs'];
const pdfAssetDirs = [
  ['cmaps', 'pdf-assets/cmaps'],
  ['standard_fonts', 'pdf-assets/standard_fonts']
];

async function listFiles(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await listFiles(path.join(dir, entry.name), rel)));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

/** Exact files copied by buildWeb, sorted for stable archive order. */
export async function webFiles(sourceRoot = root) {
  const files = [...fixedWebFiles];
  for (const [dir, prefix] of pdfAssetDirs) {
    for (const file of await listFiles(path.join(sourceRoot, 'node_modules/pdfjs-dist', dir))) {
      files.push(`${prefix}/${file}`);
    }
  }
  return files.sort();
}

/** Explicit standalone server archive contents. Never stage a whole dist or checkout tree. */
export async function serverFiles(sourceRoot = root) {
  return [
    'LICENSE',
    'THIRD_PARTY_NOTICES.txt',
    'server/texpane-server.mjs',
    ...(await webFiles(sourceRoot)).map(file => `web/${file}`)
  ];
}

export async function verifyServerLayout(dir, expectedFiles = null) {
  const target = path.resolve(dir);
  const expected = expectedFiles ?? (await serverFiles());
  const expectedSet = new Set(expected);
  const expectedDirs = new Set();
  for (const file of expected) {
    const stat = await lstat(path.join(target, file));
    if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) {
      throw new Error('Invalid server package file: ' + file);
    }
    let parent = path.posix.dirname(file);
    while (parent !== '.') {
      expectedDirs.add(parent);
      parent = path.posix.dirname(parent);
    }
  }
  const walk = async prefix => {
    for (const item of await readdir(path.join(target, prefix), { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (!expectedDirs.has(rel)) throw new Error('Unexpected server package folder: ' + rel);
        await walk(rel);
      } else if (!item.isFile() || !expectedSet.has(rel)) {
        throw new Error('Unexpected server package entry: ' + rel);
      }
    }
  };
  await walk('');
  const license = await readFile(path.join(target, 'LICENSE'));
  const repositoryLicense = await readFile(path.join(root, 'LICENSE'));
  if (!license.equals(repositoryLicense)) {
    throw new Error('Server package license differs from the repository license');
  }
  const notices = await readFile(path.join(target, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  if (!notices.trim()) throw new Error('Server package third-party notices are empty');
  return expected;
}
