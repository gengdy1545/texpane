import type { OutlineItem } from './types.js';

const SECTION_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5
};

const OUTLINE_COMMAND =
  /\\(part|chapter|section|subsection|subsubsection|paragraph|input|include)\b\*?\s*(?:\[[^\]]*\]\s*)?\{/g;
const MAX_EVENTS = 4096;
const MAX_TITLE_LENGTH = 512;

export type TexOutlineEvent =
  { kind: 'section'; level: number; title: string; line: number } | { kind: 'include'; target: string };

export function stripTexComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '%') {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) backslashes++;
      if (backslashes % 2 === 0) return line.slice(0, i);
    }
  }
  return line;
}

/** Extracts a balanced `{...}` group starting at `openIndex` (which must point at `{`). */
function extractBraceGroup(text: string, openIndex: number): { content: string; endIndex: number } | null {
  if (text[openIndex] !== '{') return null;
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { content: text.slice(openIndex + 1, i), endIndex: i };
    }
  }
  return null;
}

export function cleanOutlineTitle(raw: string): string {
  let title = raw
    .replace(/\\label\s*\{[^{}]*\}/g, '')
    .replace(/\\(?:protect|bfseries|itshape|sffamily|rmfamily|normalfont)\b/g, '')
    .replace(/\\texorpdfstring\s*\{([^{}]*)\}\s*\{[^{}]*\}/g, '$1')
    .replace(/[~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Strip one layer of redundant braces around the whole title.
  if (title.startsWith('{') && title.endsWith('}')) title = title.slice(1, -1).trim();
  return title || '(Untitled section)';
}

/**
 * Parse one file in source order. Keep locations and display text, not whole buffers.
 * Look ahead at most four lines so an incomplete command cannot swallow the document.
 */
export function extractOutlineEvents(content: string): TexOutlineEvent[] {
  const lines = content.split(/\r?\n/).map(stripTexComment);
  const events: TexOutlineEvent[] = [];
  for (let i = 0; i < lines.length && events.length < MAX_EVENTS; i++) {
    let line = lines[i] ?? '';
    OUTLINE_COMMAND.lastIndex = 0;
    let match: RegExpExecArray | null;
    while (events.length < MAX_EVENTS && (match = OUTLINE_COMMAND.exec(line))) {
      const name = match[1]!;
      const start = OUTLINE_COMMAND.lastIndex - 1;
      let end = i;
      let group = extractBraceGroup(line, start);
      while (!group && end < i + 4 && end + 1 < lines.length) {
        line += ' ' + lines[++end];
        group = extractBraceGroup(line, start);
      }
      if (!group) break;
      if (name === 'input' || name === 'include') {
        const target = group.content.trim();
        if (target && target.length <= 512 && !/[\\#]/.test(target)) {
          events.push({ kind: 'include', target });
        }
      } else {
        events.push({
          kind: 'section',
          level: SECTION_LEVELS[name]!,
          title: cleanOutlineTitle(group.content).slice(0, MAX_TITLE_LENGTH),
          line: i + 1
        });
      }
      if (end === i) {
        OUTLINE_COMMAND.lastIndex = group.endIndex + 1;
      } else {
        // Resume in the final line to retain a following command and its line number.
        i = end;
        const last = lines[i] ?? '';
        OUTLINE_COMMAND.lastIndex = group.endIndex + 1 - (line.length - last.length);
        line = last;
      }
    }
  }
  return events;
}

/** Builds indentation levels relative to the smallest section level present. */
export function relativeOutlineLevels(items: OutlineItem[]): Array<OutlineItem & { indent: number }> {
  if (items.length === 0) return [];
  const min = Math.min(...items.map(item => item.level));
  return items.map(item => ({ ...item, indent: Math.max(0, Math.min(6, item.level - min)) }));
}

/** Detects whether a .tex file looks like a main document, ignoring TeX comments. */
export function scoreMainCandidate(rel: string, content: string): number {
  const visible = content.split(/\r?\n/).map(stripTexComment).join('\n');
  const hasDocumentClass = /\\documentclass\b/.test(visible);
  if (!hasDocumentClass) return -1;
  let score = 50;
  if (/\\begin\s*\{document\}/.test(visible)) score += 30;
  const base = (rel.split('/').pop() ?? '').toLowerCase();
  if (base === 'main.tex') score += 40;
  else if (base === 'paper.tex' || base === 'article.tex' || base === 'thesis.tex') score += 25;
  if (!rel.includes('/')) score += 10;
  // More included content suggests a top-level document, but keep it bounded.
  const includes = (visible.match(/\\(?:input|include)\s*\{/g) ?? []).length;
  score += Math.min(10, includes * 2);
  if (rel.includes('sections/') || rel.includes('chapters/')) score -= 15;
  return score;
}

export function extractDocumentTitle(content: string): string | null {
  const match = /\\title\s*(?:\[[^\]]*\])?\s*\{/.exec(content);
  if (!match) return null;
  const group = extractBraceGroup(content, match.index + match[0].length - 1);
  if (!group) return null;
  return cleanOutlineTitle(group.content).slice(0, MAX_TITLE_LENGTH);
}
