import { execFile } from 'node:child_process';

export interface SynctexViewResult {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SynctexEditResult {
  input: string;
  line: number;
  column: number | null;
}

export interface SynctexRunOptions {
  cwd: string;
  timeoutMs?: number;
}

function execSynctex(synctexPath: string, args: string[], options: SynctexRunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      synctexPath,
      args,
      { cwd: options.cwd, timeout: options.timeoutMs ?? 10000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        // synctex exits non-zero with "SyncTeX result begin/end" still present in some cases.
        const out = typeof stdout === 'string' ? stdout : String(stdout ?? '');
        const err = typeof stderr === 'string' ? stderr : String(stderr ?? '');
        if (out.includes('SyncTeX result begin')) {
          resolve(out);
          return;
        }
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new Error('SyncTeX is unavailable. Install the synctex executable and check PATH.'));
          return;
        }
        if (error) {
          reject(new Error(`SyncTeX failed. ${err.trim() || error.message}`));
          return;
        }
        resolve(out);
      }
    );
  });
}

function parseBlocks(output: string): Array<Record<string, string>> {
  const blocks: Array<Record<string, string>> = [];
  let current: Record<string, string> | null = null;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === 'SyncTeX result begin') {
      current = {};
      continue;
    }
    if (line === 'SyncTeX result end') {
      if (current) blocks.push(current);
      current = null;
      continue;
    }
    if (!current) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    // Keep the original case: SyncTeX distinguishes `h`/`H` and `v`/`W`/`H`.
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!(key in current)) current[key] = value;
    const lower = key.toLowerCase();
    // Single-letter keys (`h`/`H`, `v`/`V`, `W`, ...) are case-sensitive in SyncTeX; do not
    // synthesize lowercase aliases for them. Multi-letter fields (`Page`/`page`, ...) keep
    // the case-insensitive fallback used by older builds.
    if (key.length > 1 && !(lower in current) && lower !== key) current[lower] = value;
  }
  return blocks;
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Forward SyncTeX: source position -> PDF page rectangle. Coordinates are in big points
 * (72 dpi), measured from the top-left corner of the page, matching PDF.js viewport scale 1.
 */
export async function synctexForward(
  synctexPath: string,
  pdfPath: string,
  fileAbs: string,
  line: number,
  column: number,
  options: SynctexRunOptions
): Promise<SynctexViewResult | null> {
  const output = await execSynctex(
    synctexPath,
    ['view', '-i', `${Math.trunc(line)}:${Math.trunc(column)}:${fileAbs}`, '-o', pdfPath],
    options
  );
  for (const block of parseBlocks(output)) {
    const page = toNumber(block.Page ?? block.page);
    // `W`/`H` are the box width/height in big points; older builds may print width/height.
    const width = toNumber(block.W ?? block.width) ?? 0;
    const height = toNumber(block.H ?? block.height) ?? 0;
    // A complete box (`h`, `v`, `W`, `H`) gives its top-left corner at (h, v - H);
    // `x`/`y` are the baseline anchor and can sit inside or below the box. Keep the old
    // anchor fallback when a build does not report a valid box.
    const boxX = toNumber(block.h);
    const boxBottom = toNumber(block.v);
    const hasBox = boxX !== null && boxBottom !== null && width > 0 && height > 0;
    const x = hasBox ? boxX : toNumber(block.x);
    const y = hasBox ? (boxBottom as number) - height : toNumber(block.y);
    if (page === null || x === null || y === null) continue;
    if (page < 1 || x < -1000 || y < -1000) continue;
    return { page, x, y, width, height };
  }
  return null;
}

/**
 * Reverse SyncTeX: PDF page position (big points, top-left origin) -> source location.
 * Returns all candidate locations in order; callers validate paths against the project root.
 */
export async function synctexReverse(
  synctexPath: string,
  pdfPath: string,
  page: number,
  x: number,
  y: number,
  options: SynctexRunOptions
): Promise<SynctexEditResult[]> {
  const output = await execSynctex(
    synctexPath,
    ['edit', '-o', `${Math.trunc(page)}:${x}:${y}:${pdfPath}`],
    options
  );
  const results: SynctexEditResult[] = [];
  for (const block of parseBlocks(output)) {
    const input = block.Input ?? block.input;
    const line = toNumber(block.Line ?? block.line);
    if (!input || line === null || line < 1) continue;
    const column = toNumber(block.Column ?? block.column);
    results.push({
      input,
      line: Math.trunc(line),
      column: column === null || column < 0 ? null : Math.trunc(column)
    });
  }
  return results;
}
