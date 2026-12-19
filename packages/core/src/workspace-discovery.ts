import fs from 'node:fs/promises';
import path from 'node:path';
import { readFileBounded } from './bounded-read.js';
import { ProjectError } from './errors.js';
import { scoreMainCandidate } from './outline.js';
import { hasGitMarker, isForbiddenRelativePath, isForbiddenSegment, isInsideRoot } from './paths.js';
import { checkRootIdentity } from './root-identity.js';
import { isSafePathSegment, isSafeRelativePath } from './safe-paths.js';

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_ENTRIES = 5000;
const MAX_SCAN_TEX_FILES = 1000;
const MAX_SCAN_TOTAL_TEX_BYTES = 64 * 1024 * 1024;
const MAX_TEX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_PROJECTS = 100;
export const MAX_FOLDERS = 200;

interface DiscoveryState {
  projects: Set<string>;
  folderDirs: Set<string>;
  readableTex: string[];
  truncated: boolean;
  stopped: boolean;
  entries: number;
  texFiles: number;
  texBytes: number;
}

export interface DiscoveryResult {
  projects: string[];
  folders: string[];
  fallbackFiles: string[];
  truncated: boolean;
}

export function compareDirectory(a: string, b: string): number {
  if (a === b) return 0;
  if (a === '.') return -1;
  if (b === '.') return 1;
  return a.localeCompare(b);
}

function directoryLabel(relDir: string): string {
  return relDir === '' ? '.' : relDir;
}

function looksBinary(buf: Buffer): boolean {
  if (buf.includes(0)) return true;
  const n = Math.min(buf.length, 8192);
  if (n === 0) return false;
  let control = 0;
  for (let i = 0; i < n; i++) {
    const byte = buf[i]!;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20) || byte === 0x7f) control++;
  }
  return control / n > 0.1;
}

/** Reads a bounded regular .tex file without following a symlink at any component. */
async function readBoundedTex(absPath: string): Promise<Buffer | null> {
  let before;
  try {
    before = await fs.lstat(absPath);
  } catch {
    return null;
  }
  if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_TEX_FILE_BYTES) return null;
  let real: string;
  try {
    real = await fs.realpath(absPath);
  } catch {
    return null;
  }
  if (real !== absPath) return null;
  return readFileBounded(absPath, MAX_TEX_FILE_BYTES);
}

function noteTexFolder(relDir: string, state: DiscoveryState): void {
  let current = directoryLabel(relDir);
  for (;;) {
    state.folderDirs.add(current);
    if (current === '.') break;
    const index = current.lastIndexOf('/');
    current = index === -1 ? '.' : current.slice(0, index);
  }
}

async function verifyDirectory(rootReal: string, absDir: string): Promise<boolean> {
  let real: string;
  try {
    const stat = await fs.lstat(absDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    real = await fs.realpath(absDir);
  } catch {
    return false;
  }
  return real === absDir && isInsideRoot(rootReal, real);
}

async function visitDiscoveryDirectory(
  rootReal: string,
  absDir: string,
  relDir: string,
  depth: number,
  state: DiscoveryState
): Promise<void> {
  if (state.stopped) return;
  if (relDir !== '' && !(await verifyDirectory(rootReal, absDir))) return;
  let entries;
  try {
    entries = await fs.readdir(absDir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') state.truncated = true;
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (state.stopped) return;
    state.entries++;
    if (state.entries > MAX_SCAN_ENTRIES) {
      state.truncated = true;
      state.stopped = true;
      return;
    }
    if (!isSafePathSegment(entry.name) || isForbiddenSegment(entry.name)) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (!isSafeRelativePath(rel) || isForbiddenRelativePath(rel)) continue;
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      if (hasGitMarker(abs)) continue;
      if (depth + 1 > MAX_SCAN_DEPTH) {
        state.truncated = true;
        continue;
      }
      await visitDiscoveryDirectory(rootReal, abs, rel, depth + 1, state);
    } else if (entry.isFile()) {
      if (!rel.toLowerCase().endsWith('.tex')) continue;
      noteTexFolder(relDir, state);
      state.texFiles++;
      if (state.texFiles > MAX_SCAN_TEX_FILES || state.texBytes >= MAX_SCAN_TOTAL_TEX_BYTES) {
        state.truncated = true;
        state.stopped = true;
        return;
      }
      const buf = await readBoundedTex(abs);
      if (!buf) continue;
      state.texBytes += buf.length;
      if (state.texBytes > MAX_SCAN_TOTAL_TEX_BYTES) {
        state.truncated = true;
        state.stopped = true;
        return;
      }
      if (looksBinary(buf)) continue;
      state.readableTex.push(rel);
      let usable: boolean;
      try {
        usable = scoreMainCandidate(rel, buf.toString('utf8')) >= 0;
      } catch {
        usable = false;
      }
      if (usable) state.projects.add(directoryLabel(relDir));
    }
  }
}

export async function discoverWorkspace(rootReal: string): Promise<DiscoveryResult> {
  const failure = await checkRootIdentity(rootReal, null);
  if (failure) throw new ProjectError(failure.code, failure.message);
  const state: DiscoveryState = {
    projects: new Set(),
    folderDirs: new Set(),
    readableTex: [],
    truncated: false,
    stopped: false,
    entries: 0,
    texFiles: 0,
    texBytes: 0
  };
  await visitDiscoveryDirectory(rootReal, rootReal, '', 0, state);
  const detected = [...state.projects]
    .filter(dir => dir === '.' || (isSafeRelativePath(dir) && !isForbiddenRelativePath(dir)))
    .sort(compareDirectory);
  let truncated = state.truncated;
  if (detected.length > MAX_PROJECTS) truncated = true;
  const projects = detected.slice(0, MAX_PROJECTS);
  const detectedAll = new Set(detected);
  const folderSet = new Set<string>(
    [...state.folderDirs].filter(dir => dir === '.' || (isSafeRelativePath(dir) && !isForbiddenRelativePath(dir)))
  );
  folderSet.add('.');
  for (const project of detectedAll) {
    folderSet.delete(project);
    if (project === '.') continue;
    const prefix = `${project}/`;
    for (const folder of [...folderSet]) {
      if (folder.startsWith(prefix)) folderSet.delete(folder);
    }
  }
  const folderList = [...folderSet].sort(compareDirectory);
  if (folderList.length > MAX_FOLDERS) truncated = true;
  const folders = folderList.slice(0, MAX_FOLDERS);
  // A non-standard document may have no class declaration. Only offer a file if
  // its parent survived the same bounded, safe directory scan as project selection.
  const fallbackFiles = projects.length
    ? []
    : state.readableTex.filter(file => folders.includes(path.posix.dirname(file)));
  return { projects, folders, fallbackFiles, truncated };
}
