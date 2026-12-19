/** Text document sync helpers for the Orca custom editor (no Orca dependency, unit-testable). */

export interface TextContent {
  kind: 'text' | 'bytes';
  text?: string;
}

export function decodeDocument(content: TextContent): string {
  return content && content.kind === 'text' && typeof content.text === 'string' ? content.text : '';
}

export function encodeDocument(text: string): TextContent {
  return { kind: 'text', text };
}

export interface LineChange {
  start: number;
  end: number;
  lines: string[];
}

interface DiffOp {
  type: 'equal' | 'insert' | 'delete';
  line: string;
}

function myersOps(a: string[], b: string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map(line => ({ type: 'insert' as const, line }));
  if (m === 0) return a.map(line => ({ type: 'delete' as const, line }));
  const max = n + m;
  const v = new Map<number, number>();
  v.set(1, 0);
  const trace: Array<Map<number, number>> = [];
  let foundD = -1;
  outer: for (let d = 0; d <= max; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      const down = v.get(k + 1) ?? 0;
      const right = (v.get(k - 1) ?? 0) + 1;
      let x: number;
      if (k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1))) x = down;
      else x = right;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v.set(k, x);
      if (x >= n && y >= m) {
        foundD = d;
        break outer;
      }
    }
  }
  if (foundD < 0) return [];
  let x = n;
  let y = m;
  const rev: DiffOp[] = [];
  for (let d = foundD; d >= 0; d--) {
    const snap = trace[d] ?? new Map<number, number>();
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && (snap.get(k - 1) ?? -1) < (snap.get(k + 1) ?? -1))) prevK = k + 1;
    else prevK = k - 1;
    const prevX = d === 0 ? 0 : (snap.get(prevK) ?? 0);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      rev.push({ type: 'equal', line: a[x - 1] });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) {
        rev.push({ type: 'insert', line: b[y - 1] });
      } else {
        rev.push({ type: 'delete', line: a[x - 1] });
      }
    }
    x = prevX;
    y = prevY;
  }
  return rev.reverse();
}

export function diffLines(base: string[], other: string[]): LineChange[] {
  const ops = myersOps(base, other);
  const changes: LineChange[] = [];
  let basePos = 0;
  let current: LineChange | null = null;
  for (const op of ops) {
    if (op.type === 'equal') {
      if (current) {
        current.end = basePos;
        changes.push(current);
        current = null;
      }
      basePos++;
    } else if (op.type === 'delete') {
      if (!current) current = { start: basePos, end: basePos, lines: [] };
      basePos++;
    } else {
      if (!current) current = { start: basePos, end: basePos, lines: [] };
      current.lines.push(op.line);
    }
  }
  if (current) {
    current.end = basePos;
    changes.push(current);
  }
  return changes;
}

function sameLines(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function isInsertion(c: LineChange): boolean {
  return c.start === c.end;
}

function hunksConflict(a: LineChange, b: LineChange): boolean {
  if (isInsertion(a) && isInsertion(b)) {
    return a.start === b.start && !sameLines(a.lines, b.lines);
  }
  if (isInsertion(a)) return a.start > b.start && a.start < b.end;
  if (isInsertion(b)) return b.start > a.start && b.start < a.end;
  return Math.max(a.start, b.start) < Math.min(a.end, b.end);
}

function sliceFor(base: string[], hunks: LineChange[], start: number, end: number): string[] {
  const out: string[] = [];
  const inside = hunks
    .filter(h => (isInsertion(h) ? h.start >= start && h.start <= end : h.start >= start && h.end <= end))
    .sort((a, b) => a.start - b.start || (isInsertion(a) ? -1 : 1));
  let pos = start;
  for (const h of inside) {
    while (pos < h.start) out.push(base[pos++]);
    out.push(...h.lines);
    pos = Math.max(pos, h.end);
  }
  while (pos < end) out.push(base[pos++]);
  return out;
}

/**
 * Three-way line merge for LaTeX text. Non-overlapping edits from the disk ("outside") and the
 * unsaved editor ("mine") are combined. Overlapping edits are kept as explicit conflict markers
 * instead of silently dropping either side.
 */
export function mergeLatexText(base: string, outside: string, mine: string): string {
  if (mine === base) return outside;
  if (outside === base) return mine;
  if (outside === mine) return mine;
  const baseLines = base.split('\n');
  const outsideLines = outside.split('\n');
  const mineLines = mine.split('\n');
  const outsideChanges = diffLines(baseLines, outsideLines);
  const mineChanges = diffLines(baseLines, mineLines);

  // Cluster conflicting changes (transitively) so markers cover the full disputed region.
  type Entry = { side: 'mine' | 'outside'; change: LineChange };
  const entries: Entry[] = [
    ...mineChanges.map(change => ({ side: 'mine' as const, change })),
    ...outsideChanges.map(change => ({ side: 'outside' as const, change }))
  ];
  const clusters: Entry[][] = [];
  const consumed = new Set<number>();
  for (let i = 0; i < entries.length; i++) {
    if (consumed.has(i)) continue;
    const mineEntry = entries[i];
    const partners: number[] = [];
    for (let j = 0; j < entries.length; j++) {
      if (i === j || entries[j].side === mineEntry.side) continue;
      if (hunksConflict(mineEntry.change, entries[j].change)) partners.push(j);
    }
    if (partners.length === 0) continue;
    const cluster: Entry[] = [mineEntry];
    const seen = new Set<number>([i]);
    const queue = [...partners];
    let minStart = mineEntry.change.start;
    let maxEnd = mineEntry.change.end;
    while (queue.length > 0) {
      const idx = queue.pop()!;
      if (seen.has(idx)) continue;
      seen.add(idx);
      const entry = entries[idx];
      cluster.push(entry);
      consumed.add(idx);
      minStart = Math.min(minStart, entry.change.start);
      maxEnd = Math.max(maxEnd, entry.change.end);
      for (let j = 0; j < entries.length; j++) {
        if (seen.has(j)) continue;
        const other = entries[j];
        if (other.side === entry.side) continue;
        const overlaps =
          hunksConflict(other.change, entry.change) ||
          (isInsertion(other.change)
            ? other.change.start > minStart && other.change.start < maxEnd
            : Math.max(other.change.start, minStart) < Math.min(other.change.end, maxEnd));
        if (overlaps) queue.push(j);
      }
    }
    consumed.add(i);
    clusters.push(cluster);
  }

  const clustered = new Set<Entry>();
  for (const cluster of clusters) for (const e of cluster) clustered.add(e);
  const plain = entries.filter(e => !clustered.has(e));

  type Item = { kind: 'plain'; entry: Entry } | { kind: 'conflict'; start: number; end: number; cluster: Entry[] };
  const items: Item[] = [];
  for (const change of plain) {
    items.push({ kind: 'plain', entry: change });
  }
  for (const cluster of clusters) {
    let start = Infinity;
    let end = -Infinity;
    for (const e of cluster) {
      start = Math.min(start, e.change.start);
      end = Math.max(end, e.change.end);
    }
    items.push({ kind: 'conflict', start, end, cluster });
  }
  items.sort((a, b) => {
    if (a.kind === 'plain' && b.kind === 'plain') {
      return (
        a.entry.change.start - b.entry.change.start ||
        (isInsertion(a.entry.change) ? -1 : 1) - (isInsertion(b.entry.change) ? -1 : 1)
      );
    }
    const aStart = a.kind === 'plain' ? a.entry.change.start : a.start;
    const bStart = b.kind === 'plain' ? b.entry.change.start : b.start;
    return aStart - bStart;
  });

  const out: string[] = [];
  let pos = 0;
  for (const item of items) {
    if (item.kind === 'plain') {
      const change = item.entry.change;
      while (pos < change.start) out.push(baseLines[pos++]);
      out.push(...change.lines);
      pos = Math.max(pos, change.end);
    } else {
      while (pos < item.start) out.push(baseLines[pos++]);
      const mineHunks = item.cluster.filter(e => e.side === 'mine').map(e => e.change);
      const outsideHunks = item.cluster.filter(e => e.side === 'outside').map(e => e.change);
      const mineLines = sliceFor(baseLines, mineHunks, item.start, item.end);
      const outsideLines = sliceFor(baseLines, outsideHunks, item.start, item.end);
      out.push('<<<<<<< LOCAL');
      out.push(...mineLines);
      out.push('=======');
      out.push(...outsideLines);
      out.push('>>>>>>> DISK');
      pos = Math.max(pos, item.end);
    }
  }
  while (pos < baseLines.length) out.push(baseLines[pos++]);
  return out.join('\n');
}
