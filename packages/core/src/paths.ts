import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { checkRootIdentity } from './root-identity.js';
import { isSafePathSegment } from './safe-paths.js';

/** Source extensions TeXPane may read, edit and compile. */
export const ALLOWED_SOURCE_EXTENSIONS: readonly string[] = ['.tex', '.bib', '.sty', '.cls', '.bst'];

/** Figure/image dependency extensions that may trigger recompilation but are never editable. */
export const ALLOWED_ASSET_EXTENSIONS: readonly string[] = [
  '.png',
  '.jpg',
  '.jpeg',
  '.pdf',
  '.eps',
  '.svg',
  '.gif',
  '.bmp',
  '.webp'
];

const BUILD_ARTIFACT_RE =
  /^(.*\.)?(aux|log|fls|fdb_latexmk|synctex(\.gz)?|out|toc|bbl|blg|run\.xml|bcf|nav|snm|vrb|xdv|dvi|latexmk)$/i;

const FORBIDDEN_SEGMENTS = new Set(['private', 'docs', 'node_modules', 'secrets', 'credentials']);
const SECRET_BASENAME_RE =
  /^(id_(rsa|dsa|ecdsa|ed25519)(\.pub)?(\.[A-Za-z0-9_-]+)?|.*\.(pem|key|p12|pfx|kdbx|secret|credentials?))$/i;

export type PathErrorCode =
  'invalid_path' | 'forbidden_path' | 'outside_project' | 'not_found' | 'not_allowed' | 'symlink';

export class PathError extends Error {
  readonly code: PathErrorCode;

  constructor(code: PathErrorCode, message: string) {
    super(message);
    this.name = 'PathError';
    this.code = code;
  }
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/** Any dot-prefixed segment (including .git, .env, .latexmkrc) is hidden from TeXPane. */
export function isForbiddenSegment(segment: string): boolean {
  if (!segment) return true;
  if (segment.startsWith('.')) return true;
  if (FORBIDDEN_SEGMENTS.has(segment.toLowerCase())) return true;
  return false;
}

/** True when `absDir` itself is a Git repository/worktree root (`.git` directory or file). */
export function hasGitMarker(absDir: string): boolean {
  try {
    fsSync.lstatSync(path.join(absDir, '.git'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Shared project-scope exclusion used by discovery, reads, outline, SyncTeX and watchers.
 * `rel` is a project-relative POSIX path. Any ancestor directory inside the project that is
 * itself a nested Git repository or worktree (`.git` directory or file) is pruned, including
 * research checkouts under otherwise ordinary directories such as `resources/`.
 */
export function isNestedRepositoryPath(rootReal: string, rel: string): boolean {
  const segments = rel.split('/').filter(s => s.length > 0);
  // The last segment is a file (or the target itself); ancestors are segments[0..-1].
  let current = rootReal;
  for (let i = 0; i < segments.length - 1; i++) {
    current = path.join(current, segments[i] ?? '');
    if (hasGitMarker(current)) return true;
  }
  return false;
}

export function isBuildArtifactName(name: string): boolean {
  return BUILD_ARTIFACT_RE.test(name);
}

export function hasAllowedAssetExtension(
  rel: string,
  extensions: readonly string[] = ALLOWED_ASSET_EXTENSIONS
): boolean {
  const lower = rel.toLowerCase();
  return extensions.some(ext => lower.endsWith(ext));
}

export function isForbiddenRelativePath(rel: string): boolean {
  const segments = rel.split('/').filter(s => s.length > 0);
  if (segments.length === 0) return true;
  if (segments.some(isForbiddenSegment)) return true;
  const base = segments[segments.length - 1] ?? '';
  return SECRET_BASENAME_RE.test(base);
}

/**
 * Normalizes a user supplied project-relative POSIX path without touching the file system.
 * Rejects absolute paths, traversal, control characters, NUL bytes and backslashes.
 */
export function normalizeRelativePath(input: string): string {
  if (typeof input !== 'string') {
    throw new PathError('invalid_path', 'path must be a string');
  }
  if (input.length === 0 || input.length > 1024) {
    throw new PathError('invalid_path', 'path is empty or too long');
  }
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      throw new PathError('invalid_path', 'path contains control characters');
    }
  }
  if (input.includes('\\')) {
    throw new PathError('invalid_path', 'backslashes are not allowed in project paths');
  }
  if (input.startsWith('/') || /^[A-Za-z]:/.test(input)) {
    throw new PathError('invalid_path', 'absolute paths are not allowed');
  }
  const rawSegments = input.split('/');
  const segments: string[] = [];
  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      throw new PathError('invalid_path', 'parent directory segments are not allowed');
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    throw new PathError('invalid_path', 'path has no file name');
  }
  return segments.join('/');
}

export function hasAllowedExtension(
  rel: string,
  extensions: readonly string[] = ALLOWED_SOURCE_EXTENSIONS
): boolean {
  const lower = rel.toLowerCase();
  return extensions.some(ext => lower.endsWith(ext));
}

export function isInsideRoot(rootReal: string, candidateAbs: string): boolean {
  const rel = path.relative(rootReal, candidateAbs);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function projectIdFor(rootReal: string): string {
  return sha256Hex(rootReal).slice(0, 16);
}

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the canonical project root for filesystem checks. On macOS the configured root may
 * pass through symlinked system directories (`/tmp`, `/var`) or a symlinked checkout; callers
 * must not have to pre-resolve it.
 */
async function canonicalRoot(root: string, pinRoot = false): Promise<string> {
  if (pinRoot) {
    const failure = await checkRootIdentity(root, null);
    if (failure) throw new PathError(failure.code, failure.message);
    return root;
  }
  try {
    return await fs.realpath(root);
  } catch {
    return path.resolve(root);
  }
}

/**
 * Resolves symlinks in the longest existing prefix of `absPath` and reattaches the nonexistent
 * tail. Used for tool-reported paths that may no longer exist, while still following symlinked
 * ancestors so escaping links cannot be mistaken for in-project paths.
 */
export async function canonicalizePath(input: string): Promise<string> {
  let current = path.resolve(input);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...tail);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(current) === current) throw error;
      // A dangling link is not a missing suffix. It can later resolve to a different root.
      const entry = await fs.lstat(current).catch(err => {
        if (err.code !== 'ENOENT') throw err;
        return null;
      });
      if (entry) throw error;
      tail.unshift(path.basename(current));
      current = path.dirname(current);
    }
  }
}

export interface ResolvedProjectPath {
  /** Canonical absolute path (symlinks resolved). */
  abs: string;
  /** Canonical path relative to the project root, POSIX separators. */
  rel: string;
  /** Normalized path as requested. */
  requestedRel: string;
}

export interface ResolveOptions {
  mustExist?: boolean;
  forWrite?: boolean;
  extensions?: readonly string[];
  /** When true, only checks forbidden/traversal rules; used for directories. */
  allowAnyExtension?: boolean;
  /**
   * Requires `root` to already be the canonical, non-symlink root directory. Used by scoped
   * sessions so a replaced project directory can never silently rebind resolved paths.
   */
  pinRoot?: boolean;
}

/**
 * Resolves `relInput` inside a real (symlink-resolved) project root and guarantees the target
 * and its real path stay inside that root, avoid forbidden segments and have an allowed
 * extension. Symlinked targets are refused for writes.
 */
export async function resolveAllowedProjectPath(
  root: string,
  relInput: string,
  options: ResolveOptions = {}
): Promise<ResolvedProjectPath> {
  const {
    mustExist = true,
    forWrite = false,
    extensions = ALLOWED_SOURCE_EXTENSIONS,
    allowAnyExtension = false,
    pinRoot = false
  } = options;
  const rootReal = await canonicalRoot(root, pinRoot);

  let rel: string;
  try {
    rel = normalizeRelativePath(relInput);
  } catch (err) {
    throw err instanceof PathError ? err : new PathError('invalid_path', String(err));
  }
  if (isForbiddenRelativePath(rel)) {
    throw new PathError('forbidden_path', 'path is not accessible');
  }
  if (isNestedRepositoryPath(rootReal, rel)) {
    throw new PathError('forbidden_path', 'path is inside a nested repository and is not accessible');
  }
  if (!allowAnyExtension && !hasAllowedExtension(rel, extensions)) {
    throw new PathError('not_allowed', 'file type is not allowed');
  }

  const candidate = path.resolve(rootReal, ...rel.split('/'));
  if (!isInsideRoot(rootReal, candidate)) {
    throw new PathError('outside_project', 'path escapes the project root');
  }

  if (mustExist) {
    let stat;
    try {
      stat = await fs.lstat(candidate);
    } catch {
      throw new PathError('not_found', 'file not found');
    }
    if (stat.isSymbolicLink() && forWrite) {
      throw new PathError('symlink', 'writing through symbolic links is not allowed');
    }
    if (stat.isDirectory()) {
      throw new PathError('not_allowed', 'path is a directory');
    }
    let real: string;
    try {
      real = await fs.realpath(candidate);
    } catch {
      throw new PathError('not_found', 'file not found');
    }
    if (!isInsideRoot(rootReal, real)) {
      throw new PathError('outside_project', 'symbolic link escapes the project root');
    }
    const realRel = toPosix(path.relative(rootReal, real));
    if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(rootReal, realRel)) {
      throw new PathError('forbidden_path', 'path is not accessible');
    }
    if (!allowAnyExtension && !hasAllowedExtension(realRel, extensions)) {
      throw new PathError('not_allowed', 'file type is not allowed');
    }
    return { abs: real, rel: realRel, requestedRel: rel };
  }

  // Target may not exist (write/create). Resolve the closest existing ancestor and keep it
  // inside the project; reject symlinked existing targets.
  let ancestor = path.dirname(candidate);
  while (!(await pathExists(ancestor))) {
    const next = path.dirname(ancestor);
    if (next === ancestor) break;
    ancestor = next;
  }
  let ancestorReal: string;
  try {
    ancestorReal = await fs.realpath(ancestor);
  } catch {
    throw new PathError('outside_project', 'parent directory cannot be resolved');
  }
  if (ancestorReal !== rootReal && !isInsideRoot(rootReal, ancestorReal)) {
    throw new PathError('outside_project', 'parent directory escapes the project root');
  }
  const ancestorRel = toPosix(path.relative(rootReal, ancestorReal));
  if (ancestorRel && (isForbiddenRelativePath(ancestorRel) || isNestedRepositoryPath(rootReal, ancestorRel))) {
    throw new PathError('forbidden_path', 'path is not accessible');
  }
  const existing = await pathExists(candidate);
  if (existing) {
    const stat = await fs.lstat(candidate);
    if (stat.isSymbolicLink() && forWrite) {
      throw new PathError('symlink', 'writing through symbolic links is not allowed');
    }
    const real = await fs.realpath(candidate);
    if (!isInsideRoot(rootReal, real)) {
      throw new PathError('outside_project', 'symbolic link escapes the project root');
    }
    const realRel = toPosix(path.relative(rootReal, real));
    if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(rootReal, realRel)) {
      throw new PathError('forbidden_path', 'path is not accessible');
    }
    if (!allowAnyExtension && !hasAllowedExtension(realRel, extensions)) {
      throw new PathError('not_allowed', 'file type is not allowed');
    }
    return { abs: real, rel: realRel, requestedRel: rel };
  }
  const abs = path.join(ancestorReal, path.relative(ancestor, candidate));
  if (!isInsideRoot(rootReal, abs)) {
    throw new PathError('outside_project', 'path escapes the project root');
  }
  const realRel = toPosix(path.relative(rootReal, abs));
  if (isForbiddenRelativePath(realRel)) {
    throw new PathError('forbidden_path', 'path is not accessible');
  }
  return { abs, rel: realRel, requestedRel: rel };
}

/** Resolves a possibly absolute path reported by an external tool (e.g. SyncTeX). */
async function resolveToolReportedPathInternal(
  root: string,
  reported: string,
  options: { extensions?: readonly string[]; pinRoot?: boolean } = {}
): Promise<ResolvedProjectPath | null> {
  if (typeof reported !== 'string' || reported.length === 0 || reported.includes('\0')) return null;
  const extensions = options.extensions ?? ALLOWED_SOURCE_EXTENSIONS;
  try {
    let rootReal: string;
    try {
      rootReal = await canonicalRoot(root, options.pinRoot ?? false);
    } catch {
      return null;
    }
    const absInput = path.isAbsolute(reported) ? path.normalize(reported) : path.resolve(rootReal, reported);
    // Canonicalize existing files and, for missing ones, the closest existing ancestor. This
    // handles tools that report paths through a symlinked root alias without weakening escapes.
    const real = await canonicalizePath(absInput);
    if (!isInsideRoot(rootReal, real)) return null;
    const rel = toPosix(path.relative(rootReal, real));
    if (isForbiddenRelativePath(rel) || isNestedRepositoryPath(rootReal, rel)) return null;
    if (!hasAllowedExtension(rel, extensions)) return null;
    return { abs: real, rel, requestedRel: rel };
  } catch {
    return null;
  }
}

/** Resolves a possibly absolute path reported by an external tool (e.g. SyncTeX). */
export function resolveToolReportedPath(
  root: string,
  reported: string,
  options: { extensions?: readonly string[]; pinRoot?: boolean } = {}
): Promise<ResolvedProjectPath | null> {
  return resolveToolReportedPathInternal(root, reported, options);
}

export interface WalkResult {
  files: string[];
  dirs: string[];
}

/** Lists allowed source files and directories, skipping forbidden/hidden/symlinked entries. */
export async function walkProjectFiles(
  rootRealInput: string,
  options: { pinRoot?: boolean } = {}
): Promise<WalkResult> {
  const rootReal = await canonicalRoot(rootRealInput, options.pinRoot ?? false);
  const files: string[] = [];
  const dirs: string[] = [];
  const maxFiles = 5000;
  const maxDepth = 24;

  async function visit(relDir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    const absDir = relDir ? path.join(rootReal, ...relDir.split('/')) : rootReal;
    let entries;
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (!isSafePathSegment(entry.name)) continue;
      if (isForbiddenSegment(entry.name)) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (isForbiddenRelativePath(rel)) continue;
      const abs = path.join(absDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        // Prune nested Git repositories / worktrees (`.git` directory or file) before
        // descending; unrelated research checkouts under resources/ can be huge.
        if (hasGitMarker(abs)) continue;
        dirs.push(rel);
        await visit(rel, depth + 1);
      } else if (entry.isFile()) {
        if (!hasAllowedExtension(rel)) continue;
        if (SECRET_BASENAME_RE.test(entry.name)) continue;
        // Defense in depth against unusual mount tricks: verify the real path stays inside.
        try {
          const real = await fs.realpath(abs);
          if (!isInsideRoot(rootReal, real)) continue;
        } catch {
          continue;
        }
        files.push(rel);
      }
    }
  }

  await visit('', 0);
  files.sort((a, b) => a.localeCompare(b));
  dirs.sort((a, b) => a.localeCompare(b));
  // Only expose directories that contain at least one allowed source file.
  const usefulDirs = dirs.filter(dir => files.some(f => f.startsWith(`${dir}/`)));
  return { files, dirs: usefulDirs };
}

export function buildFileTree(files: string[], dirs: string[]): import('./types.js').FileNode[] {
  type MutableNode = {
    name: string;
    path: string;
    type: 'file' | 'dir';
    children?: MutableNode[];
  };
  const rootChildren: MutableNode[] = [];
  const dirMap = new Map<string, MutableNode>();

  function ensureDir(dirRel: string): MutableNode {
    const existing = dirMap.get(dirRel);
    if (existing) return existing;
    const parts = dirRel.split('/');
    const name = parts[parts.length - 1] ?? dirRel;
    const node: MutableNode = { name, path: dirRel, type: 'dir', children: [] };
    dirMap.set(dirRel, node);
    if (parts.length === 1) {
      rootChildren.push(node);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join('/'));
      parent.children?.push(node);
    }
    return node;
  }

  for (const d of dirs) {
    if (d.split('/').some(isForbiddenSegment)) continue;
    ensureDir(d);
  }
  for (const f of files) {
    const parts = f.split('/');
    const name = parts[parts.length - 1] ?? f;
    const node: MutableNode = { name, path: f, type: 'file' };
    if (parts.length === 1) {
      rootChildren.push(node);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join('/'));
      parent.children?.push(node);
    }
  }

  function sortNodes(nodes: MutableNode[]): void {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.children) {
        // Drop empty directories from the tree.
        n.children = n.children.filter(c => c.type === 'file' || (c.children && c.children.length > 0));
        sortNodes(n.children);
      }
    }
  }
  rootChildren.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const n of rootChildren) {
    if (n.children) {
      n.children = n.children.filter(c => c.type === 'file' || (c.children && c.children.length > 0));
      sortNodes(n.children);
    }
  }
  const finalize = (nodes: MutableNode[]): import('./types.js').FileNode[] =>
    nodes.map(n => {
      if (n.type === 'dir') {
        return { name: n.name, path: n.path, type: 'dir', children: finalize(n.children ?? []) };
      }
      return { name: n.name, path: n.path, type: 'file' };
    });
  return finalize(rootChildren);
}
