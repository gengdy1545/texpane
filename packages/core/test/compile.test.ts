import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildLatexmkArgs, engineLatexmkOption, findExecutable, runLatexmkCompile } from '../src/compile.js';
import { makeTempDir, removeDir, writeText } from '../../../tests/helpers/fs.js';

let tmp: string;

beforeEach(async () => {
  tmp = await makeTempDir();
});

afterEach(async () => {
  await removeDir(tmp);
});

describe('latexmk arguments', () => {
  it('uses fixed safe flags and the selected engine', () => {
    const args = buildLatexmkArgs({ engine: 'pdflatex', mainFile: '/proj/main.tex', buildDir: '/state/build' });
    expect(args).toEqual([
      '-norc',
      '-interaction=nonstopmode',
      '-halt-on-error',
      '-file-line-error',
      '-synctex=1',
      '-no-shell-escape',
      '-outdir=/state/build',
      '-pdf',
      '/proj/main.tex'
    ]);
    expect(engineLatexmkOption('xelatex')).toBe('-xelatex');
    expect(engineLatexmkOption('lualatex')).toBe('-lualatex');
  });

  it('rejects dangerous or malformed main file values', () => {
    expect(() => buildLatexmkArgs({ engine: 'pdflatex', mainFile: '-evil.tex', buildDir: '/b' })).toThrow();
    expect(() => buildLatexmkArgs({ engine: 'pdflatex', mainFile: 'a\nb.tex', buildDir: '/b' })).toThrow();
    expect(() => buildLatexmkArgs({ engine: 'pdflatex', mainFile: '/main.tex', buildDir: '/b\u0000' })).toThrow();
  });
});

describe('findExecutable', () => {
  it('resolves Windows TeX executables on a semicolon-separated PATH', async () => {
    for (const name of ['latexmk', 'pdflatex', 'synctex', 'texcount']) {
      const exe = path.join(tmp, name + '.exe');
      await fs.writeFile(exe, 'fixture', { mode: 0o755 });
      expect(await findExecutable(name, 'missing;' + tmp, 'win32')).toBe(exe);
      expect(await findExecutable(name + '.exe', tmp, 'win32')).toBe(exe);
    }
  });

  it('finds an executable without using a shell', async () => {
    const bin = path.join(tmp, 'bin');
    await fs.mkdir(bin, { recursive: true });
    await writeText(bin, 'mytool', '#!/bin/sh\nexit 0\n');
    await fs.chmod(path.join(bin, 'mytool'), 0o755);
    expect(await findExecutable('mytool', bin)).toBe(path.join(bin, 'mytool'));
    expect(await findExecutable('missing-tool', bin)).toBeNull();
    expect(await findExecutable('../mytool', bin)).toBeNull();
  });
});

describe('runLatexmkCompile with a stand-in latexmk', () => {
  async function makeFake(root: string): Promise<{ bin: string; pdf: string; argsFile: string }> {
    const bin = path.join(tmp, 'fakebin');
    const pdf = path.join(tmp, 'fixture.pdf');
    const argsFile = path.join(tmp, 'args.txt');
    await fs.mkdir(bin, { recursive: true });
    await fs.writeFile(pdf, '%PDF-1.4 fake\n');
    await writeText(root, 'main.tex', '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n');
    const script = `#!/bin/sh
printf '%s\\n' "$@" >> "$TEXPANE_FAKE_ARGS_FILE"
echo "CWD=$PWD" >> "$TEXPANE_FAKE_ARGS_FILE"
outdir=""
last=""
for a in "$@"; do
  case "$a" in -outdir=*) outdir="\${a#-outdir=}";; esac
  last="$a"
done
base=$(basename "$last" .tex)
mkdir -p "$outdir"
if [ -n "$TEXPANE_FAKE_SLEEP" ]; then
  echo "START $$" >> "$TEXPANE_FAKE_ARGS_FILE"
  sleep "$TEXPANE_FAKE_SLEEP"
fi
if [ -n "$TEXPANE_FAKE_FAIL" ]; then
  printf '%s:3: Undefined control sequence.\\nl.3 \\\\bad\\n%s/../main.tex:9: External file.\\n' "$last" "$PWD" > "$outdir/$base.log"
  echo "END $$" >> "$TEXPANE_FAKE_ARGS_FILE"
  exit 1
fi
if [ -z "$TEXPANE_FAKE_NO_PDF" ]; then
  cp "$TEXPANE_FAKE_PDF" "$outdir/$base.pdf"
  echo fake | gzip > "$outdir/$base.synctex.gz"
fi
printf 'This is fake latex\\n' > "$outdir/$base.log"
echo "END $$" >> "$TEXPANE_FAKE_ARGS_FILE"
exit 0
`;
    const latexmk = path.join(bin, 'latexmk');
    await fs.writeFile(latexmk, script, { mode: 0o755 });
    return { bin, pdf, argsFile };
  }

  it('runs without a shell, passes the fixed flags and reports success', async () => {
    const root = path.join(tmp, 'proj');
    await fs.mkdir(root, { recursive: true });
    const fake = await makeFake(root);
    process.env.TEXPANE_FAKE_ARGS_FILE = fake.argsFile;
    process.env.TEXPANE_FAKE_PDF = fake.pdf;
    delete process.env.TEXPANE_FAKE_FAIL;
    delete process.env.TEXPANE_FAKE_SLEEP;
    delete process.env.TEXPANE_FAKE_NO_PDF;
    const buildDir = path.join(tmp, 'build');
    const result = await runLatexmkCompile({
      projectRoot: root,
      mainFileAbs: path.join(root, 'main.tex'),
      engine: 'xelatex',
      buildDir,
      latexmkPath: path.join(fake.bin, 'latexmk')
    });
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const recorded = await fs.readFile(fake.argsFile, 'utf8');
    expect(recorded).toContain('-no-shell-escape');
    expect(recorded).toContain('-norc');
    expect(recorded).toContain('-synctex=1');
    expect(recorded).toContain('-xelatex');
    expect(recorded).toContain(`-outdir=${buildDir}`);
    expect(recorded).toContain(`CWD=${await fs.realpath(root)}`);
    expect(await fs.stat(result.pdfPath).then(s => s.size)).toBeGreaterThan(0);
    expect(await fs.stat(result.synctexPath).then(s => s.size)).toBeGreaterThan(0);
  });

  it('reports LaTeX diagnostics and summary on failure', async () => {
    const root = path.join(tmp, 'proj');
    await fs.mkdir(root, { recursive: true });
    const fake = await makeFake(root);
    process.env.TEXPANE_FAKE_ARGS_FILE = fake.argsFile;
    process.env.TEXPANE_FAKE_PDF = fake.pdf;
    process.env.TEXPANE_FAKE_FAIL = '1';
    const result = await runLatexmkCompile({
      projectRoot: root,
      mainFileAbs: path.join(root, 'main.tex'),
      engine: 'pdflatex',
      buildDir: path.join(tmp, 'build'),
      latexmkPath: path.join(fake.bin, 'latexmk')
    });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.diagnostics.some(d => d.severity === 'error' && d.line === 3)).toBe(true);
    expect(result.errorSummary).toContain('Undefined control sequence');
    expect(result.errorSummary).toContain('main.tex:3');
    expect(result.errorSummary).not.toContain(root);
    expect(result.diagnostics.find(d => d.line === 3)?.file).toBe('main.tex');
    expect(result.diagnostics.find(d => d.line === 9)?.file).toBeNull();
    delete process.env.TEXPANE_FAKE_FAIL;
  });

  it('fails when latexmk exits 0 without producing a PDF', async () => {
    const root = path.join(tmp, 'proj');
    await fs.mkdir(root, { recursive: true });
    const fake = await makeFake(root);
    process.env.TEXPANE_FAKE_ARGS_FILE = fake.argsFile;
    process.env.TEXPANE_FAKE_PDF = fake.pdf;
    process.env.TEXPANE_FAKE_NO_PDF = '1';
    const result = await runLatexmkCompile({
      projectRoot: root,
      mainFileAbs: path.join(root, 'main.tex'),
      engine: 'pdflatex',
      buildDir: path.join(tmp, 'build2'),
      latexmkPath: path.join(fake.bin, 'latexmk')
    });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.source === 'texpane')).toBe(true);
    delete process.env.TEXPANE_FAKE_NO_PDF;
  });

  it('kills the process group when stopped', async () => {
    const root = path.join(tmp, 'proj');
    await fs.mkdir(root, { recursive: true });
    const fake = await makeFake(root);
    process.env.TEXPANE_FAKE_ARGS_FILE = fake.argsFile;
    process.env.TEXPANE_FAKE_PDF = fake.pdf;
    process.env.TEXPANE_FAKE_SLEEP = '10';
    delete process.env.TEXPANE_FAKE_FAIL;
    delete process.env.TEXPANE_FAKE_NO_PDF;
    const abort = new AbortController();
    const start = Date.now();
    setTimeout(() => abort.abort(), 180);
    const result = await runLatexmkCompile({
      projectRoot: root,
      mainFileAbs: path.join(root, 'main.tex'),
      engine: 'pdflatex',
      buildDir: path.join(tmp, 'build3'),
      latexmkPath: path.join(fake.bin, 'latexmk'),
      signal: abort.signal
    });
    expect(Date.now() - start).toBeLessThan(3000);
    expect(result.stopped).toBe(true);
    expect(result.ok).toBe(false);
    delete process.env.TEXPANE_FAKE_SLEEP;
  });
});
