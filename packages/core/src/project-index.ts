import path from 'node:path';
import { resolveTexInclude } from './tex-include.js';
import {
  extractDocumentTitle,
  extractOutlineEvents,
  scoreMainCandidate,
  type TexOutlineEvent
} from './outline.js';
import {
  hasAllowedAssetExtension,
  isForbiddenRelativePath,
  isNestedRepositoryPath,
  normalizeRelativePath,
  sha256Hex
} from './paths.js';
import type { OutlineItem } from './types.js';

const ASSET_REFERENCE_RE = /\\includegraphics\*?(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g;

const MAX_ASSET_REFERENCES_PER_FILE = 1024;

/**
 * Bounded metadata derived from one project source file. Source text itself is never retained;
 * only fixed-size fields and bounded outline/asset summaries are kept for incremental refresh.
 */
export interface FileMetadata {
  /** SHA-256 of the raw bytes, or null when the path exists but its content is unavailable. */
  hash: string | null;
  /** SHA-256 of UTF-8 source after CRLF -> LF for .tex files; null for other files. */
  normalizedHash: string | null;
  /** Main-document score for .tex files (-1 when it is not a main candidate); null otherwise. */
  mainScore: number | null;
  title: string | null;
  assets: readonly string[];
  /** Ordered section/include events for .tex files; null for non-tex or unavailable content. */
  outline: readonly TexOutlineEvent[] | null;
}

export function emptyFileMetadata(): FileMetadata {
  return {
    hash: null,
    normalizedHash: null,
    mainScore: null,
    title: null,
    assets: [],
    outline: null
  };
}

/** Collects project-relative figure dependencies referenced by a .tex source. */
function extractAssetReferences(sourceRel: string, content: string): string[] {
  const out: string[] = [];
  const dir = path.posix.dirname(sourceRel);
  const baseDir = dir === '.' ? '' : dir;
  let match: RegExpExecArray | null;
  ASSET_REFERENCE_RE.lastIndex = 0;
  while ((match = ASSET_REFERENCE_RE.exec(content)) !== null) {
    if (out.length >= MAX_ASSET_REFERENCES_PER_FILE) break;
    const raw = (match[1] ?? '').trim();
    if (!raw || raw.length > 512 || raw.includes('\\') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) continue;
    const joined = baseDir ? `${baseDir}/${raw}` : raw;
    let rel: string;
    try {
      rel = normalizeRelativePath(joined);
    } catch {
      continue;
    }
    const candidates = hasAllowedAssetExtension(rel)
      ? [rel]
      : ['.pdf', '.png', '.jpg', '.jpeg', '.eps'].map(ext => `${rel}${ext}`);
    for (const candidate of candidates) {
      if (out.length >= MAX_ASSET_REFERENCES_PER_FILE) break;
      if (!hasAllowedAssetExtension(candidate)) continue;
      if (isForbiddenRelativePath(candidate)) continue;
      out.push(candidate);
    }
  }
  return out;
}

/** Builds bounded metadata for one file from its raw bytes. */
export function buildFileMetadata(rel: string, buf: Buffer, rootReal: string): FileMetadata {
  const hash = sha256Hex(buf);
  if (!rel.toLowerCase().endsWith('.tex')) {
    return {
      hash,
      normalizedHash: null,
      mainScore: null,
      title: null,
      assets: [],
      outline: null
    };
  }
  const content = buf.toString('utf8');
  // Most projects use UTF-8 and LF. Reuse the byte digest in that common case.
  const normalizedHash =
    content.includes('\r\n') || content.includes('\uFFFD') ? sha256Hex(content.replace(/\r\n/g, '\n')) : hash;
  const mainScore = scoreMainCandidate(rel, content);
  const title = mainScore >= 0 ? extractDocumentTitle(content) : null;
  const assets = [
    ...new Set(extractAssetReferences(rel, content).filter(asset => !isNestedRepositoryPath(rootReal, asset)))
  ];
  return {
    hash,
    normalizedHash,
    mainScore,
    title,
    assets,
    outline: extractOutlineEvents(content)
  };
}

/**
 * In-memory index of per-file derived metadata. Supports O(1) lookup by normalized .tex content
 * hash and conservatively excludes dirty/in-flight paths from synchronous candidate queries.
 */
export class ProjectIndex {
  private entries = new Map<string, FileMetadata>();
  private texByHash = new Map<string, Set<string>>();
  private dirty = new Set<string>();
  private resetting = false;
  private revision = 0;

  /** Track changes against the existing index, without a second hash table for word counts. */
  get texRevision(): number {
    return this.revision;
  }

  beginReset(): void {
    this.resetting = true;
  }

  endReset(): void {
    this.resetting = false;
  }

  reset(entries: Map<string, FileMetadata>, keepDirty: Iterable<string> = []): void {
    const previous = this.entries;
    this.entries = new Map(entries);
    this.texByHash.clear();
    let changed = false;
    for (const [rel, meta] of this.entries) {
      this.addReverse(rel, meta);
      if (!changed && previous.get(rel)?.hash !== meta.hash && rel.toLowerCase().endsWith('.tex')) changed = true;
    }
    if (!changed) {
      for (const rel of previous.keys()) {
        if (!this.entries.has(rel) && rel.toLowerCase().endsWith('.tex')) {
          changed = true;
          break;
        }
      }
    }
    if (changed) this.revision++;
    this.dirty = new Set(keepDirty);
  }

  private addReverse(rel: string, meta: FileMetadata): void {
    if (!meta.normalizedHash || !rel.toLowerCase().endsWith('.tex')) return;
    let set = this.texByHash.get(meta.normalizedHash);
    if (!set) {
      set = new Set();
      this.texByHash.set(meta.normalizedHash, set);
    }
    set.add(rel);
  }

  private removeReverse(rel: string): void {
    const previous = this.entries.get(rel);
    if (!previous?.normalizedHash) return;
    const set = this.texByHash.get(previous.normalizedHash);
    if (!set) return;
    set.delete(rel);
    if (set.size === 0) this.texByHash.delete(previous.normalizedHash);
  }

  setEntry(rel: string, meta: FileMetadata): void {
    if (this.entries.get(rel)?.hash !== meta.hash && rel.toLowerCase().endsWith('.tex')) this.revision++;
    this.removeReverse(rel);
    this.entries.set(rel, meta);
    this.addReverse(rel, meta);
  }

  deleteEntry(rel: string): void {
    this.removeReverse(rel);
    if (this.entries.delete(rel) && rel.toLowerCase().endsWith('.tex')) this.revision++;
  }

  get(rel: string): FileMetadata | undefined {
    return this.entries.get(rel);
  }

  paths(): string[] {
    return [...this.entries.keys()].sort((a, b) => a.localeCompare(b));
  }

  outlineEvents(rel: string): readonly TexOutlineEvent[] | null {
    const meta = this.entries.get(rel);
    if (!meta || meta.outline === null) return null;
    return meta.outline;
  }

  markDirty(rel: string): void {
    this.dirty.add(rel);
  }

  clearDirty(rel: string): void {
    this.dirty.delete(rel);
  }

  isDirty(rel: string): boolean {
    return this.dirty.has(rel);
  }

  /**
   * Returns all allowed .tex paths whose CRLF-normalized UTF-8 source hash matches. Dirty or
   * in-flight entries are omitted conservatively; a full scan reset returns no stale matches.
   */
  findTexCandidates(normalizedSha256: string): readonly string[] {
    if (this.resetting || typeof normalizedSha256 !== 'string' || normalizedSha256.length === 0) {
      return [];
    }
    const matches = this.texByHash.get(normalizedSha256);
    if (!matches) return [];
    return [...matches].filter(rel => !this.dirty.has(rel)).sort((a, b) => a.localeCompare(b));
  }
}

/** Assembles the document outline from cached per-file metadata without touching the disk. */
export function buildOutlineFromIndex(index: ProjectIndex, mainFile: string | null): OutlineItem[] {
  if (!mainFile) return [];
  // Cycles are only one hazard. A small acyclic include graph can expand exponentially.
  const maxDepth = 64;
  const maxSections = 4096;
  let remainingEvents = 32768;
  if (!index.get(mainFile)) return [];
  const items: OutlineItem[] = [];
  const visiting = new Set<string>();
  const resolvedCache = new Map<string, string | null>();

  const resolveInclude = (currentFile: string, rawTarget: string): string | null => {
    const key = `${currentFile}\u0000${rawTarget}`;
    if (resolvedCache.has(key)) return resolvedCache.get(key) ?? null;
    const result = resolveTexInclude(currentFile, rawTarget, candidate => Boolean(index.get(candidate)));
    resolvedCache.set(key, result);
    return result;
  };

  const visit = (fileRel: string): void => {
    if (visiting.has(fileRel) || visiting.size >= maxDepth) return;
    visiting.add(fileRel);
    const events = index.outlineEvents(fileRel);
    if (events === null) {
      visiting.delete(fileRel);
      return;
    }
    for (const event of events) {
      if (--remainingEvents < 0 || items.length >= maxSections) break;
      if (event.kind === 'section') {
        items.push({ level: event.level, title: event.title, file: fileRel, line: event.line });
      } else {
        const included = resolveInclude(fileRel, event.target);
        if (included) visit(included);
      }
    }
    visiting.delete(fileRel);
  };

  visit(mainFile);
  return items;
}
