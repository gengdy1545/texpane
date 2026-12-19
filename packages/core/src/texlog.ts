import type { Diagnostic } from './types.js';

export interface RawDiagnostic {
  severity: 'error' | 'warning';
  message: string;
  file: string | null;
  line: number | null;
  column: number | null;
  source: Diagnostic['source'];
}

const FILE_LINE_RE = /^(.+?\.(?:tex|sty|cls|bib|bst|ltx|aux)):(\d+):\s*(.*)$/i;
const LATEX_WARNING_RE = /^(?:LaTeX|Package\s+\S+|Class\s+\S+|LaTeX\s+Font)\s+Warning:\s+(.*)$/;
const BANG_ERROR_RE = /^!\s*(.*)$/;

function normalizeMessage(message: string): string {
  return message.replace(/\s+/g, ' ').trim();
}

function extractLineFromWarning(message: string): number | null {
  const match = /(?:on input line|at line|input line)\s+(\d+)/i.exec(message);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function shouldIgnoreMessage(message: string): boolean {
  const lower = message.toLowerCase();
  if (lower.includes('shell escape feature is not enabled')) return true;
  if (lower.startsWith('==> fatal error occurred')) return true;
  if (lower.startsWith('emergency stop')) return true;
  if (lower.startsWith('latexmk:')) return true;
  return false;
}

/**
 * Parses LaTeX/latexmk output into readable diagnostics. Line wrapping is minimized by the
 * compile environment (`max_print_line=10000`), and common continuation cases are joined.
 */
export function parseLatexLog(logText: string): RawDiagnostic[] {
  const rawLines = logText.replace(/\r\n?/g, '\n').split('\n');
  // Join continuation lines for warnings split by TeX's default line width.
  const lines: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    let current = rawLines[i] ?? '';
    if (LATEX_WARNING_RE.test(current) && !/[.!?)]\s*$/.test(current)) {
      let guard = 0;
      while (
        i + 1 < rawLines.length &&
        guard < 5 &&
        !/^\s*(?:LaTeX|Package|Class|LaTeX Font|Overfull|Underfull|!)\b/.test(rawLines[i + 1] ?? '') &&
        !/^[^\s]/.test(rawLines[i + 1] ?? '') &&
        (rawLines[i + 1] ?? '').trim().length > 0
      ) {
        i++;
        current = `${current}${rawLines[i] ?? ''}`;
        guard++;
      }
    } else if (LATEX_WARNING_RE.test(current) && !/line\s+\d+/i.test(current)) {
      // Wrapped continuation line often starts without indentation (e.g. "put line 9.").
      if (i + 1 < rawLines.length && /^(?:put line|line|input line)\b/i.test(rawLines[i + 1] ?? '')) {
        i++;
        current = `${current}${rawLines[i] ?? ''}`;
      }
    }
    lines.push(current);
  }

  const diagnostics: RawDiagnostic[] = [];
  let currentTexFile: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    // Track a recently opened .tex file so warnings without file prefixes get a location.
    const openMatch = /^\(([^\s()]+\.(?:tex|ltx))\b/.exec(trimmed);
    if (openMatch?.[1]) {
      currentTexFile = openMatch[1];
    }

    const fileLineMatch = FILE_LINE_RE.exec(trimmed);
    if (fileLineMatch && !trimmed.startsWith('Latexmk:')) {
      const rawFile = (fileLineMatch[1] ?? '').replace(/^\.\//, '');
      const lineNo = Number(fileLineMatch[2]);
      const message = normalizeMessage(fileLineMatch[3] ?? '');
      if (!message || shouldIgnoreMessage(message)) {
        // keep scanning, but skip synthetic fatal errors
      } else {
        const isWarning = /warning:/i.test(message);
        let finalMessage = message;
        // Attach the offending source line from the following "l.<n> <context>" lines.
        if (!isWarning) {
          for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
            const ctx = /^l\.(\d+)\s*(.*)$/.exec(lines[j] ?? '');
            if (ctx?.[2] && ctx[2].trim()) {
              finalMessage = `${message}（l.${ctx[1]}: ${ctx[2].trim().slice(0, 120)}）`;
              break;
            }
          }
        }
        diagnostics.push({
          severity: isWarning ? 'warning' : 'error',
          message: finalMessage,
          file: rawFile || currentTexFile,
          line: Number.isFinite(lineNo) && lineNo > 0 ? lineNo : null,
          column: null,
          source: 'latex'
        });
      }
      continue;
    }

    const warningMatch = LATEX_WARNING_RE.exec(trimmed);
    if (warningMatch?.[1]) {
      const message = normalizeMessage(warningMatch[1]);
      if (shouldIgnoreMessage(message)) continue;
      diagnostics.push({
        severity: 'warning',
        message,
        file: currentTexFile,
        line: extractLineFromWarning(message),
        column: null,
        source: 'latex'
      });
      continue;
    }

    const bangMatch = BANG_ERROR_RE.exec(trimmed);
    if (bangMatch?.[1]) {
      const message = normalizeMessage(bangMatch[1]);
      if (shouldIgnoreMessage(message)) continue;
      let lineNo: number | null = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        const ctx = /^l\.(\d+)\s*(.*)$/.exec(lines[j] ?? '');
        if (ctx?.[1]) {
          lineNo = Number(ctx[1]);
          break;
        }
      }
      diagnostics.push({
        severity: 'error',
        message,
        file: currentTexFile,
        line: Number.isFinite(lineNo) && (lineNo ?? 0) > 0 ? lineNo : null,
        column: null,
        source: 'latex'
      });
      continue;
    }
  }

  // Deduplicate while preserving order.
  const seen = new Set<string>();
  const unique: Diagnostic[] = [];
  for (const d of diagnostics) {
    const key = `${d.severity}|${d.file ?? ''}|${d.line ?? ''}|${d.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({
      severity: d.severity,
      message: d.message,
      file: d.file,
      line: d.line,
      column: d.column,
      source: d.source
    });
    if (unique.length >= 300) break;
  }
  unique.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1;
    const fa = a.file ?? '';
    const fb = b.file ?? '';
    if (fa !== fb) return fa.localeCompare(fb);
    return (a.line ?? 0) - (b.line ?? 0);
  });
  return unique;
}

/** Extracts a concise summary of the most relevant failure from combined output. */
export function summarizeFailure(
  logText: string,
  stdout: string,
  stderr: string,
  diagnostics: Diagnostic[]
): string {
  const firstError =
    diagnostics.find(d => d.severity === 'error' && d.file?.toLowerCase().endsWith('.tex')) ??
    diagnostics.find(d => d.severity === 'error');
  if (firstError) {
    const where = firstError.file ? `（${firstError.file}${firstError.line ? `:${firstError.line}` : ''}）` : '';
    return `${firstError.message}${where}`;
  }
  const combined = `${stderr}\n${stdout}\n${logText}`
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  for (let i = combined.length - 1; i >= 0; i--) {
    const line = combined[i] ?? '';
    if (/error|fatal|failed|no such file/i.test(line) && !/did not complete making targets/i.test(line)) {
      return line.slice(0, 300);
    }
  }
  return combined.length > 0
    ? (combined[combined.length - 1] ?? '').slice(0, 300)
    : 'Compilation failed. Check the log.';
}
