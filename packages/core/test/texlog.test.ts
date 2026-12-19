import { describe, expect, it } from 'vitest';
import { parseLatexLog, summarizeFailure } from '../src/texlog.js';

describe('parseLatexLog', () => {
  it('parses file-line errors with source context and sorts errors before warnings', () => {
    const log = [
      'This is pdfTeX',
      './main.tex:12: Undefined control sequence.',
      'l.12 \\badcommand',
      '                   here',
      "LaTeX Warning: Reference `fig:x' on page 1 undefined on input line 7.",
      'Package hyperref Warning: Token not allowed in a PDF string on input line 9.',
      "main.tex:20: LaTeX Warning: Label `x' multiply defined.",
      './sections/a.tex:3: Missing $ inserted.',
      'l.3 x_1',
      'LaTeX Warning: There were undefined references.'
    ].join('\n');
    const diags = parseLatexLog(log);
    expect(diags[0]).toMatchObject({
      severity: 'error',
      file: 'main.tex',
      line: 12,
      message: expect.stringContaining('Undefined control sequence.')
    });
    expect(diags[0]?.message).toContain('l.12');
    expect(diags.some(d => d.severity === 'error' && d.file === 'sections/a.tex' && d.line === 3)).toBe(true);
    const refWarning = diags.find(d => d.message.includes("Reference `fig:x'"));
    expect(refWarning).toMatchObject({ severity: 'warning', line: 7 });
    expect(diags.some(d => d.message.includes('Token not allowed') && d.line === 9)).toBe(true);
    expect(diags.some(d => d.file === 'main.tex' && d.line === 20 && d.severity === 'warning')).toBe(true);
    const firstWarning = diags.findIndex(d => d.severity === 'warning');
    const lastError = diags.map(d => d.severity).lastIndexOf('error');
    expect(lastError).toBeLessThan(firstWarning);
  });

  it('turns bang errors into errors with the l.<n> location', () => {
    const diags = parseLatexLog("! LaTeX Error: File `missing.sty' not found.\n\nl.5 \\usepackage{missing}\n");
    expect(diags[0]).toMatchObject({
      severity: 'error',
      line: 5,
      message: "LaTeX Error: File `missing.sty' not found."
    });
  });

  it('ignores shell-escape warnings and latexmk noise', () => {
    const log = [
      'Package epstopdf Warning: Shell escape feature is not enabled.',
      'Latexmk: using bibtex',
      '==> Fatal error occurred, no output PDF file produced!',
      'Emergency stop.',
      "LaTeX Warning: Label `a' multiply defined."
    ].join('\n');
    const diags = parseLatexLog(log);
    expect(diags).toHaveLength(1);
    expect(diags[0]?.message).toContain('multiply defined');
  });

  it('deduplicates repeated warnings and caps output', () => {
    const repeated = Array.from({ length: 5 }, () => 'LaTeX Warning: Overfull \\hbox').join('\n');
    expect(parseLatexLog(repeated)).toHaveLength(1);
    const many = Array.from({ length: 500 }, (_, i) => `main.tex:${i + 1}: Undefined control sequence.`).join(
      '\n'
    );
    expect(parseLatexLog(many).length).toBeLessThanOrEqual(300);
  });

  it('summarizes failures', () => {
    const diags = parseLatexLog('main.tex:4: Undefined control sequence.');
    expect(summarizeFailure('', '', '', diags)).toContain('Undefined control sequence.');
    expect(summarizeFailure('', 'output', 'fatal error: no such file', [])).toContain('no such file');
  });
});
