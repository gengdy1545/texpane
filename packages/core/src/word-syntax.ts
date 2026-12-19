// Low-level LaTeX syntax helpers (group reading, argument skipping, environment matching)
// used by the word parser. Pure functions over the source text.

export function isAsciiLetter(ch: string | undefined): boolean {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

export function isHanCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2ebef) ||
    (cp >= 0x2ebf0 && cp <= 0x2ee5f) ||
    (cp >= 0x2f800 && cp <= 0x2fa1f) ||
    (cp >= 0x30000 && cp <= 0x323af)
  );
}

export const LETTER_RE = /^\p{L}$/u;
export const MARK_RE = /^\p{M}$/u;
export const NUMBER_RE = /^\p{N}$/u;

export function isWordCodePoint(ch: string): boolean {
  return LETTER_RE.test(ch) || MARK_RE.test(ch) || NUMBER_RE.test(ch);
}

export function isConnector(ch: string): boolean {
  return ch === "'" || ch === '\u2019' || ch === '-' || ch === '\u2010' || ch === '\u2011';
}

export function normalizeSpace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export interface Group {
  content: string;
  start: number;
  contentEnd: number;
  end: number;
  closed: boolean;
}

export interface FoundEnd {
  start: number;
  end: number;
}

export function skipSpaces(text: string, p: number, end: number): number {
  while (p < end) {
    const c = text[p];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') p++;
    else break;
  }
  return p;
}

export function skipStar(text: string, p: number, end: number): number {
  return p < end && text[p] === '*' ? p + 1 : p;
}

export function readGroup(text: string, p: number, limit: number): Group | null {
  if (p >= limit || text[p] !== '{') return null;
  let depth = 0;
  let i = p;
  while (i < limit) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '%') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 || nl >= limit ? limit : nl + 1;
      continue;
    }
    if (ch === '{') {
      depth++;
      i++;
      continue;
    }
    if (ch === '}') {
      depth--;
      if (depth === 0) {
        return {
          content: text.slice(p + 1, i),
          start: p + 1,
          contentEnd: i,
          end: i + 1,
          closed: true
        };
      }
      i++;
      continue;
    }
    i++;
  }
  return {
    content: text.slice(p + 1, limit),
    start: p + 1,
    contentEnd: limit,
    end: limit,
    closed: false
  };
}

export function readOptional(text: string, p: number, limit: number): Group | null {
  if (p >= limit || text[p] !== '[') return null;
  let braceDepth = 0;
  let i = p + 1;
  while (i < limit) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '%') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 || nl >= limit ? limit : nl + 1;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      i++;
      continue;
    }
    if (ch === '}') {
      if (braceDepth > 0) braceDepth--;
      i++;
      continue;
    }
    if (ch === ']' && braceDepth === 0) {
      return {
        content: text.slice(p + 1, i),
        start: p + 1,
        contentEnd: i,
        end: i + 1,
        closed: true
      };
    }
    i++;
  }
  return null;
}

export function skipImmediateOpt(text: string, p: number, end: number, max: number): number {
  let n = 0;
  while (n < max && p < end && text[p] === '[') {
    const g = readOptional(text, p, end);
    if (!g) break;
    p = g.end;
    n++;
  }
  return p;
}

export function skipOptGroups(text: string, p: number, end: number, max: number): number {
  let n = 0;
  while (n < max) {
    const sp = skipSpaces(text, p, end);
    if (text[sp] !== '[') break;
    const g = readOptional(text, sp, end);
    if (!g) break;
    p = g.end;
    n++;
  }
  return p;
}

export function skipMandatory(text: string, p: number, end: number, count: number): number {
  let n = 0;
  while (n < count) {
    const sp = skipSpaces(text, p, end);
    if (text[sp] !== '{') break;
    const g = readGroup(text, sp, end);
    if (!g) break;
    p = g.end;
    n++;
  }
  return p;
}

export function skipGroups(text: string, p: number, end: number, mandatory: number, optional: number): number {
  let m = 0;
  let o = 0;
  while (true) {
    const sp = skipSpaces(text, p, end);
    if (o < optional && text[sp] === '[') {
      const g = readOptional(text, sp, end);
      if (!g) break;
      p = g.end;
      o++;
      continue;
    }
    if (m < mandatory && text[sp] === '{') {
      const g = readGroup(text, sp, end);
      if (!g) break;
      p = g.end;
      m++;
      continue;
    }
    break;
  }
  return p;
}

export function skipSimple(text: string, p: number, end: number, mandatory: number, optional: number): number {
  const afterStar = skipStar(text, p, end);
  return skipGroups(text, afterStar, end, mandatory, optional);
}

export function skipToken(text: string, p: number, end: number): number {
  if (p >= end) return p;
  if (text[p] === '\\') {
    let q = p + 1;
    if (q < end && isAsciiLetter(text[q])) {
      q++;
      while (q < end && isAsciiLetter(text[q])) q++;
      return q;
    }
    return Math.min(q + 1, end);
  }
  if (text[p] === '{') {
    const g = readGroup(text, p, end);
    return g ? g.end : p + 1;
  }
  return p + 1;
}

export function parseEnvName(text: string, p: number, end: number): { name: string; after: number } | null {
  const q = skipSpaces(text, p, end);
  if (q >= end || text[q] !== '{') return null;
  const g = readGroup(text, q, end);
  if (!g) return null;
  return { name: g.content.trim(), after: g.end };
}

export function matchesEnvToken(text: string, i: number, limit: number, kind: 'begin' | 'end'): boolean {
  const word = '\\' + kind;
  if (i + word.length > limit || !text.startsWith(word, i)) return false;
  const after = i + word.length;
  if (after >= limit) return true;
  return !isAsciiLetter(text[after]);
}

export function findDollarClose(text: string, from: number, end: number, double: boolean): number {
  let i = from;
  while (i < end) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '%') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    if (ch === '$') {
      if (double) {
        if (text[i + 1] === '$') return i;
        i++;
        continue;
      }
      return i;
    }
    i++;
  }
  return -1;
}

export function findBackslashDelim(text: string, from: number, end: number, close: string): number {
  let i = from;
  while (i < end) {
    const ch = text[i];
    if (ch === '\\') {
      if (i + 1 < end && text[i + 1] === close) return i;
      i += 2;
      continue;
    }
    if (ch === '%') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    i++;
  }
  return -1;
}

export function skipToSemicolon(text: string, p: number, end: number): number {
  let depth = 0;
  let i = p;
  while (i < end) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth++;
      i++;
      continue;
    }
    if (ch === '}') {
      if (depth > 0) depth--;
      i++;
      continue;
    }
    if (ch === ';' && depth === 0) return i + 1;
    i++;
  }
  return end;
}

export function skipRuleArg(text: string, p: number, end: number): number {
  let q = p;
  if (text[q] === '(') {
    const close = text.indexOf(')', q + 1);
    if (close !== -1 && close < end) q = close + 1;
  }
  q = skipImmediateOpt(text, q, end, 1);
  return skipMandatory(text, q, end, 1);
}

export function skipVerb(text: string, nameEnd: number, end: number): number {
  const p = skipStar(text, nameEnd, end);
  if (p >= end) return end;
  const delim = text[p];
  if (/\s/.test(delim)) return p;
  const close = text.indexOf(delim, p + 1);
  if (close === -1 || close >= end) return end;
  return close + 1;
}

export function skipLstInline(text: string, nameEnd: number, end: number): number {
  let p = skipStar(text, nameEnd, end);
  p = skipImmediateOpt(text, p, end, 1);
  if (p >= end) return end;
  const delim = text[p];
  if (/\s/.test(delim)) return p;
  const close = text.indexOf(delim, p + 1);
  if (close === -1 || close >= end) return end;
  return close + 1;
}

export function skipIfFalse(text: string, p: number, end: number): number {
  let depth = 1;
  let i = p;
  while (i < end) {
    const ch = text[i];
    if (ch === '%') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < end && text[i + 1] === '%') {
        i += 2;
        continue;
      }
      if (i + 1 < end && isAsciiLetter(text[i + 1])) {
        let q = i + 2;
        while (q < end && isAsciiLetter(text[q])) q++;
        const n = text.slice(i + 1, q);
        if (n === 'fi') {
          depth--;
          if (depth === 0) return q;
        } else if (n.startsWith('if')) {
          depth++;
        }
        i = q;
        continue;
      }
      i += 2;
      continue;
    }
    i++;
  }
  return end;
}

export function skipLet(text: string, p: number, end: number): number {
  let q = skipSpaces(text, p, end);
  q = skipToken(text, q, end);
  q = skipSpaces(text, q, end);
  if (q < end && text[q] === '=') q++;
  q = skipSpaces(text, q, end);
  if (q < end) q = skipToken(text, q, end);
  return q;
}

export function skipDef(text: string, p: number, end: number): number {
  let q = skipSpaces(text, p, end);
  q = skipToken(text, q, end);
  while (q < end && text[q] !== '{') {
    if (text[q] === '\\') {
      q += 2;
      continue;
    }
    if (text[q] === '%') {
      const nl = text.indexOf('\n', q + 1);
      q = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    q++;
  }
  if (q < end) {
    const g = readGroup(text, q, end);
    return g ? g.end : q + 1;
  }
  return q;
}

export function skipDefinition(text: string, p: number, end: number, maxMandatory: number): number {
  let q = skipStar(text, p, end);
  q = skipSpaces(text, q, end);
  q = skipToken(text, q, end);
  let m = 0;
  let o = 0;
  while (true) {
    const sp = skipSpaces(text, q, end);
    if (o < 3 && text[sp] === '[') {
      const g = readOptional(text, sp, end);
      if (!g) break;
      q = g.end;
      o++;
      continue;
    }
    if (m < maxMandatory && text[sp] === '{') {
      const g = readGroup(text, sp, end);
      if (!g) break;
      q = g.end;
      m++;
      continue;
    }
    break;
  }
  return q;
}

export function findMatchingEnd(text: string, from: number, limit: number, env: string): FoundEnd | null {
  let depth = 1;
  let i = from;
  while (i < limit) {
    const ch = text[i];
    if (ch === '%') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 || nl >= limit ? limit : nl + 1;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < limit && text[i + 1] === '%') {
        i += 2;
        continue;
      }
      if (matchesEnvToken(text, i, limit, 'begin')) {
        const info = parseEnvName(text, i + 6, limit);
        if (info) {
          if (info.name === env) depth++;
          i = info.after;
          continue;
        }
      }
      if (matchesEnvToken(text, i, limit, 'end')) {
        const info = parseEnvName(text, i + 4, limit);
        if (info) {
          if (info.name === env) {
            depth--;
            if (depth === 0) return { start: i, end: info.after };
          }
          i = info.after;
          continue;
        }
      }
      if (text.startsWith('\\verb', i) && !isAsciiLetter(text[i + 5])) {
        let q = i + 5;
        if (text[q] === '*') q++;
        const delim = text[q];
        if (delim && !/\s/.test(delim)) {
          const close = text.indexOf(delim, q + 1);
          if (close !== -1 && close < limit) {
            i = close + 1;
            continue;
          }
        }
      }
      i += 2;
      continue;
    }
    i++;
  }
  return null;
}

export function findLiteralEnd(text: string, from: number, limit: number, env: string): FoundEnd | null {
  const tag = `\\end{${env}}`;
  const idx = text.indexOf(tag, from);
  if (idx === -1 || idx >= limit) return null;
  return { start: idx, end: idx + tag.length };
}

export function findBeginDocument(text: string): { cmdStart: number; after: number } | null {
  const limit = text.length;
  let i = 0;
  while (i < limit) {
    const ch = text[i];
    if (ch === '%') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 ? limit : nl + 1;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < limit && text[i + 1] === '%') {
        i += 2;
        continue;
      }
      if (matchesEnvToken(text, i, limit, 'begin')) {
        const info = parseEnvName(text, i + 6, limit);
        if (info && info.name === 'document') {
          return { cmdStart: i, after: info.after };
        }
      }
      i += 2;
      continue;
    }
    i++;
  }
  return null;
}
