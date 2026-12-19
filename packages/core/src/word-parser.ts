import { emptyStats, wordCategories } from './word-count-types.js';
import type { CountEvent, WordCategory, WordStats } from './word-count-types.js';
import {
  ACCENT_LETTER_COMMANDS,
  DEFINITION_COMMANDS,
  DISPLAY_MATH_ENVS,
  DRAWING_ENVS,
  ENV_MANDATORY,
  ENV_OPT1,
  FIGURE_ENVS,
  HEADING_COMMANDS,
  SKIP_ARGS,
  SPACING_COMMANDS,
  TABLE_LIKE_ENVS,
  TIKZ_STATEMENT_COMMANDS,
  TOKEN_ONLY_DEFINITIONS,
  TRANSPARENT_COMMANDS,
  VERBATIM_ENVS,
  WORD_COMMANDS,
  isCitationCommand,
  CITATION_RANGE_NAMES
} from './word-rules.js';
import {
  isHanCodePoint,
  isWordCodePoint,
  LETTER_RE,
  isConnector,
  isAsciiLetter,
  findBackslashDelim,
  findBeginDocument,
  findDollarClose,
  findLiteralEnd,
  findMatchingEnd,
  matchesEnvToken,
  normalizeSpace,
  parseEnvName,
  readGroup,
  readOptional,
  skipDef,
  skipDefinition,
  skipGroups,
  skipIfFalse,
  skipImmediateOpt,
  skipLstInline,
  skipLet,
  skipMandatory,
  skipOptGroups,
  skipRuleArg,
  skipSimple,
  skipSpaces,
  skipStar,
  skipToSemicolon,
  skipToken,
  skipVerb,
  type FoundEnd,
  type Group
} from './word-syntax.js';

export interface WordParserOptions {
  /** Treat the input as a file fragment without a preamble. */
  fragment?: boolean;
  /** Treat the whole input as bibliography/reference text (e.g. a .bbl file). */
  bibliography?: boolean;
}

const MAX_DEPTH = 128;
const MAX_NOTICES = 20;

interface Acc {
  category: WordCategory;
  collect: boolean;
  out: string[];
  inToken: boolean;
  hasLetter: boolean;
  pending: boolean;
}

interface ScanCtx {
  skipProse?: boolean;
  preamble?: boolean;
}

function hasCounts(stats: WordStats): boolean {
  for (const key of wordCategories) {
    const tally = stats.words[key];
    if (tally.en !== 0 || tally.zh !== 0) return true;
  }
  return stats.inlineMath !== 0 || stats.displayMath !== 0 || stats.figures !== 0 || stats.tables !== 0;
}
class WordParser {
  private readonly text: string;
  private readonly options: WordParserOptions;
  private readonly events: CountEvent[] = [];
  private readonly lineStarts: number[] = [0];
  private readonly seenNotices = new Set<string>();
  private readonly accStack: Acc[] = [];
  private cur: WordStats = emptyStats();
  private depth = 0;
  private suppressed = 0;
  private noticeCount = 0;
  private tcIgnore = false;

  constructor(text: string, options: WordParserOptions) {
    this.text = text;
    this.options = options;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\n') this.lineStarts.push(i + 1);
    }
  }

  parse(): CountEvent[] {
    const acc = this.makeAcc(this.options.bibliography ? 'references' : 'body', false);
    this.accStack.push(acc);
    try {
      if (this.options.bibliography) {
        this.scanRange(0, this.text.length, acc, {});
      } else if (!this.options.fragment) {
        const begin = this.findBeginDocument();
        if (begin) {
          const preAcc = this.makeAcc('body', false);
          this.accStack.push(preAcc);
          try {
            this.scanRange(0, begin.cmdStart, preAcc, { preamble: true });
          } finally {
            this.accStack.pop();
          }
          this.scanRange(begin.after, this.text.length, acc, {});
        } else {
          this.scanRange(0, this.text.length, acc, {});
        }
      } else {
        this.scanRange(0, this.text.length, acc, {});
      }
      this.endToken(acc);
    } finally {
      this.accStack.pop();
    }
    this.flushChunk();
    return this.events;
  }

  // ---------------------------------------------------------------------------
  // Accumulators and chunks
  // ---------------------------------------------------------------------------

  private makeAcc(category: WordCategory, collect: boolean): Acc {
    return { category, collect, out: [], inToken: false, hasLetter: false, pending: false };
  }

  private endToken(acc: Acc): void {
    if (acc.inToken) {
      if (acc.hasLetter) this.cur.words[acc.category].en += 1;
      acc.inToken = false;
      acc.hasLetter = false;
    }
    acc.pending = false;
  }

  private feedText(acc: Acc, s: string): void {
    for (const ch of s) {
      const cp = ch.codePointAt(0)!;
      if (isHanCodePoint(cp)) {
        if (acc.inToken) this.endToken(acc);
        this.cur.words[acc.category].zh += 1;
        if (acc.collect) acc.out.push(ch);
        continue;
      }
      if (isWordCodePoint(ch)) {
        if (acc.pending) {
          acc.pending = false;
        } else if (!acc.inToken) {
          acc.inToken = true;
          acc.hasLetter = false;
        }
        if (LETTER_RE.test(ch)) acc.hasLetter = true;
        if (acc.collect) acc.out.push(ch);
        continue;
      }
      if (isConnector(ch)) {
        if (acc.inToken && !acc.pending) {
          acc.pending = true;
          if (acc.collect) acc.out.push(ch);
          continue;
        }
      }
      this.endToken(acc);
      if (acc.collect) acc.out.push(' ');
    }
  }

  private flushChunk(): void {
    if (this.suppressed > 0) return;
    for (const acc of this.accStack) this.endToken(acc);
    if (hasCounts(this.cur)) {
      this.events.push({ kind: 'stats', stats: this.cur });
    }
    this.cur = emptyStats();
  }

  private pushEvent(ev: CountEvent): void {
    if (this.suppressed > 0) return;
    this.events.push(ev);
  }

  private addNotice(message: string): void {
    if (this.suppressed > 0) return;
    if (this.noticeCount >= MAX_NOTICES || this.seenNotices.has(message)) return;
    this.seenNotices.add(message);
    this.noticeCount++;
    this.events.push({ kind: 'notice', message });
  }

  private lineAt(index: number): number {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  private scanWithAcc(start: number, end: number, category: WordCategory, ctx: ScanCtx, collect: boolean): Acc {
    const acc = this.makeAcc(category, collect);
    this.accStack.push(acc);
    try {
      this.scanRange(start, end, acc, ctx);
    } finally {
      this.endToken(acc);
      this.accStack.pop();
    }
    return acc;
  }

  // ---------------------------------------------------------------------------
  // Low-level argument parsing (thin wrappers over word-syntax helpers)
  // ---------------------------------------------------------------------------

  private skipSpaces(p: number, end: number): number {
    return skipSpaces(this.text, p, end);
  }

  private skipStar(p: number, end: number): number {
    return skipStar(this.text, p, end);
  }

  private readGroup(p: number, limit: number): Group | null {
    return readGroup(this.text, p, limit);
  }

  private readOptional(p: number, limit: number): Group | null {
    return readOptional(this.text, p, limit);
  }

  private skipImmediateOpt(p: number, end: number, max: number): number {
    return skipImmediateOpt(this.text, p, end, max);
  }

  private skipOptGroups(p: number, end: number, max: number): number {
    return skipOptGroups(this.text, p, end, max);
  }

  private skipMandatory(p: number, end: number, count: number): number {
    return skipMandatory(this.text, p, end, count);
  }

  private skipGroups(p: number, end: number, mandatory: number, optional: number): number {
    return skipGroups(this.text, p, end, mandatory, optional);
  }

  private skipSimple(p: number, end: number, mandatory: number, optional: number): number {
    return skipSimple(this.text, p, end, mandatory, optional);
  }

  private skipToken(p: number, end: number): number {
    return skipToken(this.text, p, end);
  }

  private parseEnvName(p: number, end: number): { name: string; after: number } | null {
    return parseEnvName(this.text, p, end);
  }

  private matchesEnvToken(i: number, limit: number, kind: 'begin' | 'end'): boolean {
    return matchesEnvToken(this.text, i, limit, kind);
  }

  // ---------------------------------------------------------------------------
  // Main scanner
  // ---------------------------------------------------------------------------

  private scanRange(start: number, end: number, acc: Acc, ctx: ScanCtx): void {
    if (this.depth >= MAX_DEPTH) {
      this.addNotice('Nesting limit reached. Counts are partial.');
      return;
    }
    this.depth++;
    try {
      this.scanInner(start, end, acc, ctx);
    } finally {
      this.depth--;
    }
  }

  private scanInner(start: number, end: number, acc: Acc, ctx: ScanCtx): void {
    const text = this.text;
    let p = start;
    while (p < end) {
      if (this.tcIgnore) {
        if (text[p] === '%') {
          const nl = text.indexOf('\n', p + 1);
          const lineEnd = nl === -1 || nl >= end ? end : nl;
          this.checkTcDirective(text.slice(p + 1, lineEnd));
          p = lineEnd;
          continue;
        }
        if (text[p] === '\\' && p + 1 < end) {
          p += 2;
          continue;
        }
        p++;
        continue;
      }
      const ch = text[p];
      if (ch === '\\') {
        if (p + 1 >= end) break;
        const nxt = text[p + 1];
        if (isAsciiLetter(nxt)) {
          let q = p + 2;
          while (q < end && isAsciiLetter(text[q])) q++;
          const name = text.slice(p + 1, q);
          p = this.handleCommand(name, p, q, end, acc, ctx);
        } else {
          p = this.handleSymbol(nxt, p, end, acc, ctx);
        }
        continue;
      }
      if (ch === '%') {
        const nl = text.indexOf('\n', p + 1);
        const lineEnd = nl === -1 || nl >= end ? end : nl;
        this.checkTcDirective(text.slice(p + 1, lineEnd));
        this.endToken(acc);
        if (acc.collect) acc.out.push(' ');
        p = lineEnd;
        continue;
      }
      if (ch === '$') {
        p = this.handleDollar(p, end, acc, ctx);
        continue;
      }
      if (ch === '{' || ch === '}') {
        p++;
        continue;
      }
      if (ch === '~') {
        this.endToken(acc);
        if (acc.collect) acc.out.push(' ');
        p++;
        continue;
      }
      let q = p;
      while (q < end) {
        const c = text[q];
        if (c === '\\' || c === '%' || c === '$' || c === '{' || c === '}' || c === '~') break;
        q++;
      }
      if (q === p) {
        p++;
        continue;
      }
      if (!ctx.skipProse && !ctx.preamble) {
        this.feedText(acc, text.slice(p, q));
      }
      p = q;
    }
  }

  private checkTcDirective(comment: string): void {
    const trimmed = comment.trim();
    if (/^TC:ignore\b/.test(trimmed)) this.tcIgnore = true;
    else if (/^TC:endignore\b/.test(trimmed)) this.tcIgnore = false;
  }

  private handleSymbol(nxt: string, p: number, end: number, acc: Acc, ctx: ScanCtx): number {
    const text = this.text;
    const q = p + 2;
    if (nxt === '\\') {
      let r = this.skipStar(q, end);
      r = this.skipImmediateOpt(r, end, 1);
      this.endToken(acc);
      if (acc.collect) acc.out.push(' ');
      return r;
    }
    if (nxt === '%' || nxt === '&' || nxt === '_' || nxt === '#' || nxt === '$' || nxt === '{' || nxt === '}') {
      this.endToken(acc);
      if (acc.collect) acc.out.push(nxt);
      return q;
    }
    if (nxt === ',' || nxt === ';' || nxt === ':' || nxt === '!' || nxt === ' ' || nxt === '\t' || nxt === '\n') {
      this.endToken(acc);
      if (acc.collect) acc.out.push(' ');
      return q;
    }
    if (nxt === '-') {
      return q;
    }
    if (nxt === '/') {
      return q;
    }
    if (nxt === "'" || nxt === '`' || nxt === '^' || nxt === '"' || nxt === '~' || nxt === '=' || nxt === '.') {
      return q;
    }
    if (nxt === '(') {
      const close = this.findBackslashDelim(q, end, ')');
      if (close < 0) {
        this.addNotice('Unclosed inline math.');
        return end;
      }
      this.recordMath(false, acc, ctx, text.slice(q, close));
      return close + 2;
    }
    if (nxt === '[') {
      const close = this.findBackslashDelim(q, end, ']');
      if (close < 0) {
        this.addNotice('Unclosed display math.');
        return end;
      }
      this.recordMath(true, acc, ctx, text.slice(q, close));
      return close + 2;
    }
    if (nxt === ')' || nxt === ']') {
      this.endToken(acc);
      return q;
    }
    this.endToken(acc);
    return q;
  }

  private handleDollar(p: number, end: number, acc: Acc, ctx: ScanCtx): number {
    const text = this.text;
    if (text[p + 1] === '$') {
      const close = this.findDollarClose(p + 2, end, true);
      if (close < 0) {
        this.addNotice('Unclosed display math.');
        return end;
      }
      this.recordMath(true, acc, ctx, text.slice(p + 2, close));
      return close + 2;
    }
    const close = this.findDollarClose(p + 1, end, false);
    if (close < 0) {
      this.addNotice('Unclosed inline math.');
      return end;
    }
    this.recordMath(false, acc, ctx, text.slice(p + 1, close));
    return close + 1;
  }

  private findDollarClose(from: number, end: number, double: boolean): number {
    return findDollarClose(this.text, from, end, double);
  }

  private findBackslashDelim(from: number, end: number, close: string): number {
    return findBackslashDelim(this.text, from, end, close);
  }

  private recordMath(display: boolean, acc: Acc, ctx: ScanCtx, inner: string): void {
    if (!ctx.skipProse) {
      this.endToken(acc);
      this.cur.words.math.en += 1;
      if (display) this.cur.displayMath += 1;
      else this.cur.inlineMath += 1;
    }
    if (acc.collect) acc.out.push(' ', inner, ' ');
  }

  // ---------------------------------------------------------------------------
  // Command dispatch
  // ---------------------------------------------------------------------------

  private handleCommand(
    name: string,
    cmdStart: number,
    nameEnd: number,
    end: number,
    acc: Acc,
    ctx: ScanCtx
  ): number {
    if (ctx.preamble) {
      if (name === 'title') return this.handleTitle(nameEnd, end, acc);
      return nameEnd;
    }
    if (HEADING_COMMANDS.has(name)) return this.handleHeading(cmdStart, nameEnd, end);

    switch (name) {
      case 'title':
        return this.handleTitle(nameEnd, end, acc);
      case 'appendix':
        this.flushChunk();
        this.pushEvent({ kind: 'appendix' });
        return nameEnd;
      case 'input':
      case 'include':
        return this.handleInclude(cmdStart, nameEnd, end);
      case 'begin':
        return this.handleBegin(nameEnd, end, acc, ctx);
      case 'end':
        return this.handleEnd(nameEnd, end, acc);
      case 'caption':
        return this.handleCaption(nameEnd, end, acc);
      case 'footnote':
      case 'footnotetext':
        return this.handleNote(nameEnd, end, acc, true);
      case 'thanks':
        return this.handleNote(nameEnd, end, acc, false);
      case 'bibliography':
      case 'printbibliography':
        this.pushEvent({ kind: 'bibliography' });
        return this.skipSimple(nameEnd, end, ...SKIP_ARGS[name]);
      case 'bibitem':
        this.endToken(acc);
        return this.skipSimple(nameEnd, end, 1, 1);
      case 'item': {
        const p = this.skipImmediateOpt(this.skipStar(nameEnd, end), end, 1);
        this.endToken(acc);
        return p;
      }
      case 'url':
      case 'nolinkurl':
        return this.handleUrl(nameEnd, end, acc, ctx);
      case 'href':
      case 'hyperlink':
      case 'hypertarget':
        return this.skipMandatory(this.skipStar(nameEnd, end), end, 1);
      case 'textcolor':
      case 'colorbox': {
        let p = this.skipStar(nameEnd, end);
        p = this.skipImmediateOpt(p, end, 1);
        return this.skipMandatory(p, end, 1);
      }
      case 'fcolorbox': {
        let p = this.skipStar(nameEnd, end);
        p = this.skipImmediateOpt(p, end, 1);
        return this.skipMandatory(p, end, 2);
      }
      case 'color': {
        let p = this.skipStar(nameEnd, end);
        p = this.skipImmediateOpt(p, end, 1);
        return this.skipMandatory(p, end, 1);
      }
      case 'texorpdfstring':
        return this.handleTexOrPdf(nameEnd, end, acc, ctx);
      case 'raisebox': {
        let p = this.skipStar(nameEnd, end);
        p = this.skipMandatory(p, end, 1);
        return this.skipImmediateOpt(p, end, 2);
      }
      case 'scalebox': {
        let p = this.skipStar(nameEnd, end);
        p = this.skipMandatory(p, end, 1);
        return this.skipImmediateOpt(p, end, 1);
      }
      case 'resizebox':
        return this.skipMandatory(this.skipStar(nameEnd, end), end, 2);
      case 'rotatebox': {
        let p = this.skipStar(nameEnd, end);
        p = this.skipImmediateOpt(p, end, 1);
        return this.skipMandatory(p, end, 1);
      }
      case 'parbox': {
        let p = this.skipStar(nameEnd, end);
        p = this.skipImmediateOpt(p, end, 1);
        p = this.skipMandatory(p, end, 1);
        return this.skipImmediateOpt(p, end, 2);
      }
      case 'makebox':
      case 'framebox': {
        const p = this.skipStar(nameEnd, end);
        return this.skipImmediateOpt(p, end, 2);
      }
      case 'multicolumn':
        return this.skipMandatory(nameEnd, end, 2);
      case 'multirow': {
        const p = this.skipImmediateOpt(nameEnd, end, 1);
        return this.skipMandatory(p, end, 2);
      }
      case 'cline':
      case 'cmidrule':
        return this.skipRuleArg(nameEnd, end);
      case 'tikz':
        return this.skipTikz(nameEnd, end);
      case 'tikzset':
      case 'pgfplotsset':
      case 'usetikzlibrary':
        return this.skipSimple(nameEnd, end, 1, 1);
      case 'verb':
        return this.handleVerb(nameEnd, end);
      case 'lstinline':
        return this.handleLstInline(nameEnd, end);
      case 'iffalse':
        return this.skipIfFalse(nameEnd, end);
      case 'let':
        return this.skipLet(nameEnd, end);
      case 'def':
      case 'gdef':
      case 'edef':
      case 'xdef':
        return this.skipDef(nameEnd, end);
      default:
        break;
    }

    const defMax = DEFINITION_COMMANDS[name];
    if (defMax !== undefined) return this.skipDefinition(nameEnd, end, defMax);
    if (TOKEN_ONLY_DEFINITIONS.has(name)) return this.skipDefinition(nameEnd, end, 0);

    // The url package also defines \path{...}. Its argument ends at the closing
    // brace, so a search for a TikZ semicolon would swallow subsequent prose.
    if (name === 'path' && this.text[this.skipSpaces(nameEnd, end)] === '{') {
      return this.handleUrl(nameEnd, end, acc, ctx);
    }
    if (TIKZ_STATEMENT_COMMANDS.has(name)) {
      this.endToken(acc);
      return this.skipToSemicolon(nameEnd, end);
    }

    if (isCitationCommand(name)) return this.handleCitation(name, nameEnd, end, acc, ctx);

    if (TRANSPARENT_COMMANDS.has(name)) return nameEnd;
    if (SPACING_COMMANDS.has(name)) {
      this.endToken(acc);
      if (acc.collect) acc.out.push(' ');
      return nameEnd;
    }
    if (WORD_COMMANDS.has(name)) {
      this.countUnitWord(acc, ctx, name);
      return nameEnd;
    }
    const skip = SKIP_ARGS[name];
    if (skip) return this.skipSimple(nameEnd, end, skip[0], skip[1]);

    if (ACCENT_LETTER_COMMANDS.has(name)) return nameEnd;

    let p = this.skipStar(nameEnd, end);
    p = this.skipImmediateOpt(p, end, 2);
    this.endToken(acc);
    return p;
  }

  private countUnitWord(acc: Acc, ctx: ScanCtx, word: string): void {
    if (!ctx.skipProse) {
      this.endToken(acc);
      this.cur.words[acc.category].en += 1;
    }
    if (acc.collect) acc.out.push(word, ' ');
  }

  private handleHeading(cmdStart: number, nameEnd: number, end: number): number {
    if (this.suppressed > 0) {
      let p = this.skipStar(nameEnd, end);
      p = this.skipImmediateOpt(p, end, 1);
      return this.skipMandatory(p, end, 1);
    }
    let p = this.skipStar(nameEnd, end);
    p = this.skipImmediateOpt(p, end, 1);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;

    this.flushChunk();
    this.suppressed++;
    let titleText: string;
    try {
      const acc = this.scanWithAcc(g.start, g.contentEnd, 'headings', {}, true);
      titleText = normalizeSpace(acc.out.join(''));
    } finally {
      this.suppressed--;
    }
    if (!titleText) titleText = '(untitled)';
    this.pushEvent({ kind: 'heading', title: titleText, line: this.lineAt(cmdStart) });
    return g.end;
  }

  private handleTitle(nameEnd: number, end: number, outer: Acc): number {
    let p = this.skipStar(nameEnd, end);
    p = this.skipImmediateOpt(p, end, 1);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;
    this.endToken(outer);
    this.scanWithAcc(g.start, g.contentEnd, 'title', {}, false);
    return g.end;
  }

  private handleCaption(nameEnd: number, end: number, outer: Acc): number {
    let p = this.skipStar(nameEnd, end);
    p = this.skipImmediateOpt(p, end, 1);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;
    this.endToken(outer);
    this.scanWithAcc(g.start, g.contentEnd, 'captions', {}, false);
    return g.end;
  }

  private handleNote(nameEnd: number, end: number, outer: Acc, optional: boolean): number {
    let p = this.skipStar(nameEnd, end);
    if (optional) p = this.skipImmediateOpt(p, end, 1);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;
    this.endToken(outer);
    this.scanWithAcc(g.start, g.contentEnd, 'footnotes', {}, false);
    return g.end;
  }

  private handleUrl(nameEnd: number, end: number, acc: Acc, ctx: ScanCtx): number {
    const p = this.skipStar(nameEnd, end);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;
    if (!ctx.skipProse && g.content.trim() !== '') {
      this.endToken(acc);
      this.cur.words[acc.category].en += 1;
    }
    if (acc.collect) acc.out.push(g.content, ' ');
    return g.end;
  }

  private handleTexOrPdf(nameEnd: number, end: number, acc: Acc, ctx: ScanCtx): number {
    const p = this.skipSpaces(nameEnd, end);
    const g1 = this.readGroup(p, end);
    if (!g1) return p;
    const q = this.skipSpaces(g1.end, end);
    const g2 = this.readGroup(q, end);
    this.scanRange(g1.start, g1.contentEnd, acc, ctx);
    return g2 ? g2.end : g1.end;
  }

  private handleInclude(start: number, nameEnd: number, end: number): number {
    const p = this.skipSpaces(nameEnd, end);
    let raw: string;
    let after: number;
    if (this.text[p] === '{') {
      const g = this.readGroup(p, end);
      if (!g) return p;
      raw = g.content;
      after = g.end;
    } else {
      let q = p;
      while (q < end && !/[\s{}\\%#]/.test(this.text[q])) q++;
      if (q === p) {
        this.addNotice('Skipped an ambiguous include.');
        return p;
      }
      raw = this.text.slice(p, q);
      after = q;
    }
    raw = raw.trim();
    if (raw === '' || /[\\{}%#\n\r]/.test(raw)) {
      this.addNotice(`Skipped a dynamic include.`);
      return after;
    }
    this.flushChunk();
    this.pushEvent({ kind: 'include', path: raw, start, end: after });
    return after;
  }

  private handleCitation(name: string, nameEnd: number, end: number, acc: Acc, ctx: ScanCtx): number {
    if (!ctx.skipProse) {
      this.endToken(acc);
      this.cur.words.citations.en += 1;
    }
    let p = this.skipStar(nameEnd, end);
    p = this.skipOptGroups(p, end, 3);
    const maxMandatory = CITATION_RANGE_NAMES.has(name) ? 2 : 1;
    let m = 0;
    while (m < maxMandatory) {
      const sp = this.skipSpaces(p, end);
      if (this.text[sp] !== '{') break;
      const g = this.readGroup(sp, end);
      if (!g) break;
      p = g.end;
      m++;
    }
    return p;
  }

  private skipToSemicolon(p: number, end: number): number {
    return skipToSemicolon(this.text, p, end);
  }

  private skipTikz(p: number, end: number): number {
    let q = this.skipStar(p, end);
    q = this.skipImmediateOpt(q, end, 1);
    if (this.text[q] === '{') {
      const g = this.readGroup(q, end);
      if (g) return g.end;
    }
    return this.skipToSemicolon(q, end);
  }

  private skipRuleArg(p: number, end: number): number {
    return skipRuleArg(this.text, p, end);
  }

  private handleVerb(nameEnd: number, end: number): number {
    return skipVerb(this.text, nameEnd, end);
  }

  private handleLstInline(nameEnd: number, end: number): number {
    return skipLstInline(this.text, nameEnd, end);
  }

  private skipIfFalse(p: number, end: number): number {
    return skipIfFalse(this.text, p, end);
  }

  private skipLet(p: number, end: number): number {
    return skipLet(this.text, p, end);
  }

  private skipDef(p: number, end: number): number {
    return skipDef(this.text, p, end);
  }

  private skipDefinition(p: number, end: number, maxMandatory: number): number {
    return skipDefinition(this.text, p, end, maxMandatory);
  }

  // ---------------------------------------------------------------------------
  // Environments
  // ---------------------------------------------------------------------------

  private handleBegin(pos: number, end: number, acc: Acc, ctx: ScanCtx): number {
    const info = this.parseEnvName(pos, end);
    if (!info) return pos;
    const env = info.name;
    const after = info.after;

    if (env === 'document') {
      const found = this.findMatchingEnd(after, end, env);
      if (!found) {
        this.addNotice('document environment is not closed.');
        return end;
      }
      this.scanRange(after, found.start, acc, ctx);
      return found.end;
    }

    if (env === 'abstract') {
      this.endToken(acc);
      return this.runEnv(after, end, env, 'abstract', ctx);
    }
    if (env === 'thebibliography') {
      this.endToken(acc);
      const inner = this.skipEnvArgs(env, after, end);
      return this.runEnv(inner, end, env, 'references', ctx);
    }
    if (FIGURE_ENVS.has(env)) {
      if (!ctx.skipProse) this.cur.figures += 1;
      this.endToken(acc);
      const inner = this.skipEnvArgs(env, after, end);
      return this.runEnv(inner, end, env, 'body', { ...ctx, skipProse: true });
    }
    if (TABLE_LIKE_ENVS.has(env)) {
      if (!ctx.skipProse && acc.category !== 'tables') this.cur.tables += 1;
      this.endToken(acc);
      const inner = this.skipEnvArgs(env, after, end);
      return this.runEnv(inner, end, env, 'tables', ctx);
    }
    if (env === 'math') {
      if (!ctx.skipProse) {
        this.endToken(acc);
        this.cur.words.math.en += 1;
        this.cur.inlineMath += 1;
      }
      const found = this.findMatchingEnd(after, end, env);
      return found ? found.end : end;
    }
    if (DISPLAY_MATH_ENVS.has(env)) {
      if (!ctx.skipProse) {
        this.endToken(acc);
        this.cur.words.math.en += 1;
        this.cur.displayMath += 1;
      }
      const found = this.findMatchingEnd(after, end, env);
      return found ? found.end : end;
    }
    if (DRAWING_ENVS.has(env)) {
      this.endToken(acc);
      const found = this.findMatchingEnd(after, end, env);
      if (!found) {
        this.addNotice(`${env} environment is not closed.`);
        return end;
      }
      return found.end;
    }
    if (VERBATIM_ENVS.has(env)) {
      this.endToken(acc);
      const found = this.findLiteralEnd(after, end, env);
      if (!found) {
        this.addNotice(`${env} environment is not closed.`);
        return end;
      }
      return found.end;
    }

    const inner = this.skipEnvArgs(env, after, end);
    const found = this.findMatchingEnd(inner, end, env);
    if (!found) {
      this.addNotice(`${env} environment is not closed.`);
      this.scanRange(inner, end, acc, ctx);
      return end;
    }
    this.scanRange(inner, found.start, acc, ctx);
    return found.end;
  }

  private runEnv(after: number, end: number, env: string, category: WordCategory, ctx: ScanCtx): number {
    const found = this.findMatchingEnd(after, end, env);
    if (!found) {
      this.addNotice(`${env} environment is not closed.`);
      this.scanWithAcc(after, end, category, ctx, false);
      return end;
    }
    this.scanWithAcc(after, found.start, category, ctx, false);
    return found.end;
  }

  private handleEnd(pos: number, end: number, acc: Acc): number {
    const info = this.parseEnvName(pos, end);
    if (!info) return pos;
    if (info.name === 'document') return end;
    this.endToken(acc);
    return info.after;
  }

  private skipEnvArgs(env: string, p: number, end: number): number {
    let q = p;
    if (ENV_OPT1.has(env)) q = this.skipImmediateOpt(q, end, 1);
    const mandatory = ENV_MANDATORY[env];
    if (mandatory) q = this.skipMandatory(q, end, mandatory);
    return q;
  }

  private findMatchingEnd(from: number, limit: number, env: string): FoundEnd | null {
    return findMatchingEnd(this.text, from, limit, env);
  }

  private findLiteralEnd(from: number, limit: number, env: string): FoundEnd | null {
    return findLiteralEnd(this.text, from, limit, env);
  }

  private findBeginDocument(): { cmdStart: number; after: number } | null {
    return findBeginDocument(this.text);
  }
}

/**
 * Parses a LaTeX source fragment into document-order count events. Pure and
 * browser-safe: no I/O, no external dependencies. Stats are emitted per chunk
 * between include, heading and appendix boundaries.
 */
export function parseWordEvents(text: string, options: WordParserOptions = {}): CountEvent[] {
  return new WordParser(text, options).parse();
}
