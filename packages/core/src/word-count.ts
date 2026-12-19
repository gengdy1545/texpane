import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { findExecutable } from './compile.js';
import { normalizeRelativePath, sha256Hex } from './paths.js';
import type { ProjectSession } from './project-session.js';
import type { ProjectState } from './types.js';
import { parseWordEvents } from './word-parser.js';
import { addStats, emptyStats, type CountEvent, type WordReport, type WordStats } from './word-count-types.js';

// Bound both include expansion and the serialized reply to the panel.
const MAX_FILES = 256;
const MAX_BYTES = 12 * 1024 * 1024;
const MAX_SECTIONS = 180;

function resolveInclude(file: string, raw: string, allowed: Set<string>): string | null {
  try {
    const name = normalizeRelativePath(raw.trim());
    const tex = name.toLowerCase().endsWith('.tex') ? name : name + '.tex';
    // A project may use paths relative to the main directory or to the including file.
    if (allowed.has(tex)) return tex;
    const nested = path.posix.join(path.posix.dirname(file), tex);
    return allowed.has(nested) ? nested : null;
  } catch {
    return null;
  }
}

// This is an optional, independent TeXcount reference value. Feed only the files
// already accepted by the session, on stdin. Never give TeXcount file traversal,
// directive handling or a project working directory.
async function texcountReference(text: string): Promise<number | undefined> {
  const executable = await findExecutable(process.platform === 'win32' ? 'texcount.exe' : 'texcount');
  if (!executable || !path.isAbsolute(executable)) return;
  const source = text.replace(/%[ \t]*TC[ \t]*:[^\r\n]*/gi, '%');
  return new Promise(resolve => {
    const child = execFile(
      executable,
      ['-utf8', '-template={1}', '-'],
      {
        cwd: path.dirname(executable),
        timeout: 3500,
        maxBuffer: 4096,
        windowsHide: true,
        encoding: 'utf8'
      },
      (err, stdout) => {
        const value = stdout.trim();
        resolve(!err && /^\d+$/.test(value) ? Number(value) : undefined);
      }
    );
    child.stdin?.on('error', () => resolve(undefined));
    child.stdin?.end(source);
  });
}

async function readBibliography(state: ProjectState, session: ProjectSession): Promise<WordStats | null> {
  if (
    !state.mainFile ||
    !state.pdf ||
    state.pdf.stale ||
    state.compile.running ||
    state.pdf.mainFile !== state.mainFile ||
    state.pdf.engine !== state.config.engine
  )
    return null;
  // Only examine the generated .bbl for this exact root/engine. The .bib database
  // can contain many unrelated entries. Never follow links into another directory.
  const name = path.parse(state.mainFile).name + '.bbl';
  const target = path.join(session.buildDirFor(state.mainFile, state.config.engine), name);
  try {
    if ((await fs.realpath(target)) !== target) return null;
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null;
    const text = await fs.readFile(target, 'utf8');
    if (!/\\begin\s*\{thebibliography\}/.test(text)) return null;
    const stats = emptyStats();
    for (const event of parseWordEvents(text, { bibliography: true })) {
      if (event.kind === 'stats') addStats(stats, event.stats);
    }
    return stats;
  } catch {
    return null;
  }
}

function append(target: WordStats, part: WordStats, appendix: boolean): void {
  const before = { ...target.words.body };
  addStats(target, part);
  if (appendix) {
    target.words.appendix.en += part.words.body.en;
    target.words.appendix.zh += part.words.body.zh;
    target.words.body = before;
  }
}

/** Session-local parsed fragments, invalidated by content hashes even without a watcher. */
export class ProjectWordCounter {
  private readonly parsed = new Map<string, { hash: string; events: CountEvent[] }>();
  private reference?: { hash: string; result: Promise<number | undefined> };

  constructor(private readonly session: ProjectSession) {}

  async count(file?: string, refresh = false): Promise<WordReport> {
    const state = this.session.getState();
    const root = file ?? state.mainFile;
    const allowed = new Set(state.sourceFiles);
    if (!root || !root.toLowerCase().endsWith('.tex') || !allowed.has(root)) {
      throw new Error(file ? 'Open a source file in TeXPane.' : 'Select a main document.');
    }
    const report: WordReport = { stats: emptyStats(), sections: [], notices: [] };
    const notices = new Set<string>();
    const active = new Set<string>();
    const reference: string[] = [];
    let bytes = 0;
    let visited = 0;
    let appendix = false;
    let bibliography = false;
    let section: WordStats | undefined;
    const visit = async (rel: string): Promise<void> => {
      if (active.has(rel)) {
        notices.add('Skipped a circular include.');
        return;
      }
      if (active.size >= 48 || ++visited > MAX_FILES || bytes > MAX_BYTES) {
        notices.add('Document limit reached. Counts are partial.');
        return;
      }
      const source = await this.session.readFile(rel);
      bytes += source.size;
      if (bytes > MAX_BYTES) {
        notices.add('Document limit reached. Counts are partial.');
        return;
      }
      let offset = 0;
      let cache = this.parsed.get(rel);
      if (refresh || cache?.hash !== source.hash) {
        cache = { hash: source.hash, events: parseWordEvents(source.content) };
        if (this.parsed.size >= MAX_FILES) this.parsed.clear();
        this.parsed.set(rel, cache);
      }
      active.add(rel);
      for (const event of cache.events) {
        if (event.kind === 'include') {
          // Inline children at their source offsets. TeXcount ignores text appended
          // after the root's end-of-document command.
          if (state.trusted) reference.push(source.content.slice(offset, event.start));
          offset = event.end;
          if (file) continue;
          const child = resolveInclude(rel, event.path, allowed);
          if (!child) {
            notices.add('Skipped unreadable includes.');
            continue;
          }
          try {
            await visit(child);
          } catch {
            notices.add('Skipped unreadable includes.');
          }
        } else if (event.kind === 'heading') {
          section = undefined;
          if (report.sections.length < MAX_SECTIONS) {
            section = emptyStats();
            report.sections.push({
              file: rel,
              line: event.line,
              title: event.title.slice(0, 180),
              stats: section
            });
          } else notices.add('Showing the first 180 sections. Totals include all sections.');
        } else if (event.kind === 'stats') {
          append(report.stats, event.stats, appendix);
          if (section) append(section, event.stats, appendix);
        } else if (event.kind === 'appendix') appendix = true;
        else if (event.kind === 'bibliography') bibliography = true;
        else if (event.kind === 'notice') notices.add(event.message);
      }
      if (state.trusted) reference.push(source.content.slice(offset));
      active.delete(rel);
    };
    await visit(root);
    if (!file && bibliography && !report.stats.words.references.en && !report.stats.words.references.zh) {
      const bib = await readBibliography(state, this.session);
      if (bib) addStats(report.stats, bib);
      else notices.add('External references need an up-to-date BibTeX build.');
    }
    // The structured counter is also available for untrusted projects, with no subprocess.
    if (state.trusted && bytes <= 2 * 1024 * 1024 && this.session.getState().trusted) {
      const text = reference.join('\n');
      const hash = sha256Hex(text);
      if (refresh || this.reference?.hash !== hash) {
        this.reference = { hash, result: texcountReference(text) };
      }
      const value = await this.reference.result;
      if (value !== undefined) report.texcount = value;
    }
    report.notices = [...notices].slice(0, 5);
    return report;
  }
}
