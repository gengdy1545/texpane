import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ProjectError } from './errors.js';
import type { Engine } from './types.js';

/** Upper bound for one bounded PDF revision range read (also keeps base64 under worker response limit). */
export const MAX_REVISION_RANGE_BYTES = 384 * 1024;

export const REVISION_RE = /^[a-z0-9][a-z0-9-]{3,63}$/;

export interface RevisionMeta {
  rev: string;
  mainFile: string;
  engine: Engine;
  builtAt: number;
  hasSynctex: boolean;
}

export type RevisionKind = 'pdf' | 'synctex' | 'meta';

export interface SyncFiles {
  pdfPath: string;
  synctexPath: string | null;
}

/**
 * Owns on-disk PDF revision storage and retention for one project: revision files
 * (`<rev>.pdf`, `<rev>.synctex.gz`, `<rev>.json`), the last-success pointer, pruning and
 * bounded range reads. The disk format is shared with earlier versions of the session.
 */
export class RevisionStore {
  readonly revisionDir: string;
  private revisionCounter = 0;

  constructor(readonly projectStateDir: string) {
    this.revisionDir = path.join(projectStateDir, 'revisions');
  }

  revisionPath(rev: string, ext: string): string {
    return path.join(this.revisionDir, `${rev}${ext}`);
  }

  lastSuccessMetaPath(): string {
    return path.join(this.projectStateDir, 'last-success.json');
  }

  async restoreLastSuccess(): Promise<RevisionMeta | null> {
    try {
      const raw = await fs.readFile(this.lastSuccessMetaPath(), 'utf8');
      const meta = JSON.parse(raw) as Partial<RevisionMeta>;
      if (
        typeof meta.rev === 'string' &&
        REVISION_RE.test(meta.rev) &&
        typeof meta.mainFile === 'string' &&
        (meta.engine === 'pdflatex' || meta.engine === 'xelatex' || meta.engine === 'lualatex') &&
        typeof meta.builtAt === 'number'
      ) {
        const pdf = this.revisionPath(meta.rev, '.pdf');
        const stat = await fs.stat(pdf);
        if (!stat.isFile() || stat.size === 0) return null;
        let hasSynctex = false;
        try {
          await fs.access(this.revisionPath(meta.rev, '.synctex.gz'));
          hasSynctex = true;
        } catch {
          hasSynctex = false;
        }
        return {
          rev: meta.rev,
          mainFile: meta.mainFile,
          engine: meta.engine,
          builtAt: meta.builtAt,
          hasSynctex
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  async persistLastSuccess(meta: RevisionMeta): Promise<void> {
    const file = this.lastSuccessMetaPath();
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(tmp, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, file);
  }

  async pruneRevisions(protectedRev: string | null, keep = 6): Promise<void> {
    try {
      const entries = await fs.readdir(this.revisionDir);
      const groups = new Map<string, string[]>();
      for (const name of entries) {
        const base = name.split('.')[0] ?? '';
        if (!REVISION_RE.test(base)) continue;
        const list = groups.get(base) ?? [];
        list.push(name);
        groups.set(base, list);
      }
      // Revisions created in the same millisecond share a timestamp. The
      // middle field is random, so only the base-36 counter orders those writes.
      const revs = [...groups.keys()].sort((a, b) => {
        const [timeA, , sequenceA] = a.split('-');
        const [timeB, , sequenceB] = b.split('-');
        return (
          parseInt(timeB, 36) - parseInt(timeA, 36) ||
          parseInt(sequenceB || '0', 36) - parseInt(sequenceA || '0', 36)
        );
      });
      const remove = revs.slice(keep);
      for (const rev of remove) {
        if (protectedRev === rev) continue;
        for (const name of groups.get(rev) ?? []) {
          await fs.rm(path.join(this.revisionDir, name), { force: true });
        }
      }
    } catch {
      /* best effort */
    }
  }

  async storeRevision(
    pdfSrc: string,
    synctexSrc: string,
    mainFile: string,
    engine: Engine
  ): Promise<RevisionMeta> {
    await fs.mkdir(this.revisionDir, { recursive: true });
    this.revisionCounter++;
    const rev = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}-${this.revisionCounter.toString(36)}`;
    const pdfDest = this.revisionPath(rev, '.pdf');
    const synctexDest = this.revisionPath(rev, '.synctex.gz');
    await fs.copyFile(pdfSrc, pdfDest);
    let hasSynctex = false;
    try {
      await fs.copyFile(synctexSrc, synctexDest);
      hasSynctex = true;
    } catch {
      await fs.rm(synctexDest, { force: true }).catch(() => undefined);
    }
    if (hasSynctex && !(await fileExists(synctexDest))) hasSynctex = false;
    const meta: RevisionMeta = { rev, mainFile, engine, builtAt: Date.now(), hasSynctex };
    await fs.writeFile(this.revisionPath(rev, '.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    return meta;
  }

  async getRevisionFile(rev: string, kind: RevisionKind): Promise<string | null> {
    if (!REVISION_RE.test(rev)) return null;
    const file =
      kind === 'pdf'
        ? this.revisionPath(rev, '.pdf')
        : kind === 'synctex'
          ? this.revisionPath(rev, '.synctex.gz')
          : this.revisionPath(rev, '.json');
    if (!(await fileExists(file))) return null;
    return file;
  }

  async getRevisionMeta(rev: string): Promise<RevisionMeta | null> {
    const file = await this.getRevisionFile(rev, 'meta');
    if (!file) return null;
    try {
      const meta = JSON.parse(await fs.readFile(file, 'utf8')) as RevisionMeta;
      if (typeof meta.rev !== 'string' || meta.rev !== rev) return null;
      if (typeof meta.mainFile !== 'string') return null;
      if (meta.engine !== 'pdflatex' && meta.engine !== 'xelatex' && meta.engine !== 'lualatex') return null;
      return {
        rev,
        mainFile: meta.mainFile,
        engine: meta.engine,
        builtAt: typeof meta.builtAt === 'number' ? meta.builtAt : 0,
        hasSynctex: Boolean(meta.hasSynctex)
      };
    } catch {
      return null;
    }
  }

  /**
   * Reads a bounded byte range of a stored PDF revision. Used by the Orca adapter to transfer
   * real revision bytes in chunks small enough for host request/response limits.
   */
  async readRevisionRange(
    rev: string,
    offset: number,
    length: number
  ): Promise<{ bytes: Buffer; size: number; offset: number } | null> {
    if (!REVISION_RE.test(rev)) return null;
    if (!Number.isSafeInteger(offset) || offset < 0) return null;
    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_REVISION_RANGE_BYTES) return null;
    const file = await this.getRevisionFile(rev, 'pdf');
    if (!file) return null;
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const stat = await handle.stat();
      if (!stat.isFile()) return null;
      if (offset >= stat.size) return { bytes: Buffer.alloc(0), size: stat.size, offset };
      const toRead = Math.min(length, stat.size - offset);
      const buf = Buffer.alloc(toRead);
      const { bytesRead } = await handle.read(buf, 0, toRead, offset);
      return { bytes: buf.subarray(0, bytesRead), size: stat.size, offset };
    } catch {
      return null;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  /** Resolves the stored PDF and its paired SyncTeX file (gzip or plain) for a revision. */
  async getSyncFiles(rev: string): Promise<SyncFiles | null> {
    if (!REVISION_RE.test(rev)) return null;
    const pdfPath = this.revisionPath(rev, '.pdf');
    if (!(await fileExists(pdfPath))) return null;
    let synctexPath = this.revisionPath(rev, '.synctex.gz');
    let has = await fileExists(synctexPath);
    if (!has) {
      const alt = this.revisionPath(rev, '.synctex');
      if (await fileExists(alt)) {
        synctexPath = alt;
        has = true;
      }
    }
    return { pdfPath, synctexPath: has ? synctexPath : null };
  }

  /** Requires a usable PDF + SyncTeX pair, raising the session's sync errors otherwise. */
  async requireSyncFiles(rev: string): Promise<{ pdfPath: string; synctexPath: string }> {
    const files = await this.getSyncFiles(rev);
    if (!files) throw new ProjectError('sync_unavailable', 'Compile again to generate a PDF.');
    if (!files.synctexPath) {
      throw new ProjectError('sync_unavailable', 'Compile again to generate SyncTeX data.');
    }
    return { pdfPath: files.pdfPath, synctexPath: files.synctexPath };
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const stat = await fs.stat(p);
    return stat.isFile();
  } catch {
    return false;
  }
}
