import { afterEach, describe, expect, it, vi } from 'vitest';
import { justify } from '../src/pdf-layers.js';
import { pageRuns, plainText, type PageText } from '../src/pdf-page-text.js';
import { edgeSpeed, ordered, PdfSelection, selectedText } from '../src/pdf-selection.js';
import { TextLines } from '../src/pdf-text-lines.js';

const PAGE_HEIGHT = 800;
const VIEW = [1, 0, 0, -1, 0, PAGE_HEIGHT];

interface RunOptions {
  size?: number;
  hasEOL?: boolean;
  matrix?: number[];
  fontName?: string;
}

/** A run whose baseline starts at (x, y), measured from the top left of the page. */
function run(str: string, x: number, y: number, width: number, options: RunOptions = {}) {
  const { size = 10, hasEOL = false, matrix = [size, 0, 0, size], fontName = 'f' } = options;
  return { str, dir: 'ltr', transform: [...matrix, x, PAGE_HEIGHT - y], width, height: size, fontName, hasEOL };
}

function page(...items: object[]): PageText {
  const style = { ascent: 0.8, descent: -0.2, vertical: false, fontFamily: 'serif' };
  return { items, styles: { f: style, v: { ...style, vertical: true } }, lang: null } as PageText;
}

describe('PDF text lines', () => {
  // Two columns in reading order, with a heading above the second paragraph on the left.
  const columns = page(
    run('Left first line', 50, 100, 200, { hasEOL: true }),
    run('short.', 50, 112, 30, { hasEOL: true }),
    run('Heading', 50, 150, 60, { size: 14, hasEOL: true }),
    run('Left last line', 50, 180, 200, { hasEOL: true }),
    run('Right first line', 270, 100, 200, { hasEOL: true }),
    run('Right last line', 270, 112, 200)
  );
  const lines = new TextLines(columns, VIEW);
  const at = (x: number, y: number) => lines.locate(x, y, null);

  it('measures characters only for a point inside a run', () => {
    expect(at(120, 98)).toMatchObject({ run: 0, side: null });
    expect(at(300, 110)).toMatchObject({ run: 5, side: null });
  });

  it('keeps the complete line when the pointer passes either end', () => {
    expect(at(255, 98)).toMatchObject({ run: 0, side: 'end' });
    expect(at(140, 110)).toMatchObject({ run: 1, side: 'end' });
    expect(at(10, 98)).toMatchObject({ run: 0, side: 'start' });
  });

  it('stays in the current column across the gutter and switches over text', () => {
    const { column } = at(120, 98)!;
    expect(lines.locate(268, 98, column)).toMatchObject({ run: 0, side: 'end' });
    expect(lines.locate(268, 178, column)).toMatchObject({ run: 3, side: 'end' });
    expect(lines.locate(275, 98, column)).toMatchObject({ run: 4, side: null });
    const right = at(300, 98)!.column;
    expect(lines.locate(252, 98, right)).toMatchObject({ run: 4, side: 'start' });
  });

  it('stays in the column beside a tall figure', () => {
    const figure = new TextLines(
      page(
        run('above the figure', 50, 100, 200, { hasEOL: true }),
        run('below the figure', 50, 400, 200, { hasEOL: true }),
        run('text beside it', 270, 250, 200)
      ),
      VIEW
    );
    const { column } = figure.locate(120, 98, null)!;
    expect(figure.locate(245, 240, column)).toMatchObject({ run: 0 });
    expect(figure.locate(245, 260, column)).toMatchObject({ run: 1 });
    expect(figure.locate(480, 248, column)).toMatchObject({ run: 2, side: 'end' });
  });

  it('maps blank space to the nearest text in any direction', () => {
    expect(at(60, 20)).toMatchObject({ run: 0 });
    expect(at(60, 700)).toMatchObject({ run: 3 });
    expect(new TextLines(page(), VIEW).locate(1, 1, null)).toBeNull();
    expect(new TextLines(page(run('  ', 50, 100, 20)), VIEW).locate(55, 98, null)).toBeNull();
  });

  it('keeps scripts on their line even when PDF.js reports a line break', () => {
    const formula = new TextLines(
      page(
        run('x', 50, 100, 6),
        run('2', 56, 96, 4, { size: 7, hasEOL: true }),
        run('i', 56, 103, 3, { size: 7 }),
        run(' + y', 62, 100, 20, { hasEOL: true }),
        run('Next line', 50, 112, 60)
      ),
      VIEW
    );
    expect(formula.locate(58, 91, null)).toMatchObject({ run: 1 });
    expect(formula.locate(57, 103, null)).toMatchObject({ run: 2 });
    expect(formula.locate(90, 98, null)).toMatchObject({ run: 3, side: 'end' });
    expect(formula.locate(60, 110, null)).toMatchObject({ run: 4, side: null });
  });

  it('keeps two columns apart below a line that spans both', () => {
    const wide = new TextLines(
      page(
        run('Full width', 50, 100, 420, { hasEOL: true }),
        run('left one', 50, 112, 200, { hasEOL: true }),
        run('left two', 50, 124, 200, { hasEOL: true }),
        run('left end', 50, 136, 40, { hasEOL: true }),
        run('right one', 270, 112, 200, { hasEOL: true }),
        run('right two', 270, 124, 200, { hasEOL: true }),
        run('right end', 270, 136, 40)
      ),
      VIEW
    );
    let near = wide.locate(300, 110, null)!.column;
    for (let y = 104; y < 160; y++) {
      const hit = wide.locate(430, y, near)!;
      expect(hit.run === 0 ? y < 105 : hit.run >= 4, `${y}: ${hit.run}`).toBe(true);
      near = hit.column;
    }
    expect(wide.locate(430, 134, near)).toMatchObject({ run: 6, side: 'end' });
    // The gutter below the wide line still belongs to the column where the drag started.
    near = wide.locate(120, 110, null)!.column;
    for (let x = 240; x < 268; x += 4) {
      const hit = wide.locate(x, 106, near)!;
      expect(hit.run).toBe(1);
      near = hit.column;
    }
  });

  it('follows rotated text, rotated pages and vertical writing', () => {
    const upwards = page(run('Rotated', 100, 300, 80, { matrix: [0, 10, -10, 0] }));
    expect(new TextLines(upwards, VIEW).locate(97, 260, null)).toMatchObject({ run: 0, side: null });
    expect(new TextLines(upwards, VIEW).locate(97, 210, null)).toMatchObject({ side: 'end' });
    const turned = new TextLines(page(run('Turned', 100, 300, 80)), [0, 1, 1, 0, 0, 0]);
    expect(turned.locate(PAGE_HEIGHT - 300 + 3, 140, null)).toMatchObject({ run: 0, side: null });
    expect(turned.locate(PAGE_HEIGHT - 300 + 3, 190, null)).toMatchObject({ side: 'end' });
    const vertical = page({ ...run('縦書き', 100, 300, 0, { fontName: 'v' }), height: 30 });
    expect(new TextLines(vertical, VIEW).locate(100, 340, null)).toMatchObject({ side: 'end' });
  });

  it('ignores runs without a usable size', () => {
    const broken = page(run('a', 50, 100, NaN), run('b', 50, 100, 5, { matrix: [0, 0, 0, 0] }));
    expect(new TextLines(broken, VIEW).locate(50, 100, null)).toBeNull();
  });
});

describe('justified text', () => {
  const fit = (transform: string, ...args: Parameters<typeof run>) => {
    const style = { transform, wordSpacing: '' };
    justify(style as CSSStyleDeclaration, pageRuns(page(run(...args)))[0]);
    return style;
  };

  it('moves the stretch of a run into its spaces', () => {
    // The glyphs need 100 of 120 points, which leaves 10 points for each of two spaces.
    const style = fit('scaleX(1.2)', 'one two three', 0, 0, 120, { size: 20 });
    expect(style.transform).toBe('scaleX(1)');
    expect(parseFloat(style.wordSpacing)).toBeCloseTo(0.5);
    expect(style.wordSpacing).toMatch(/em$/);
  });

  it('keeps rotation and the horizontal scale of the text matrix', () => {
    // The glyphs need 80 of 84 points at 80% width. The spaces share 5 unscaled points.
    const style = fit('rotate(90deg) scaleX(0.84)', 'one two three', 0, 0, 84, { matrix: [0, 8, -10, 0] });
    expect(style.transform).toBe('rotate(90deg) scaleX(0.8)');
    expect(parseFloat(style.wordSpacing)).toBeCloseTo(0.25);
  });

  it('leaves single words and implausible corrections to PDF.js', () => {
    for (const [transform, text] of [
      ['scaleX(1.2)', 'word'],
      ['scaleX(1.2)', '   '],
      ['scaleX(4)', 'one two'],
      ['', 'one two']
    ])
      expect(fit(transform, text, 0, 0, 100)).toEqual({ transform, wordSpacing: '' });
  });
});

describe('selected text', () => {
  const texts = new Map([
    [1, 'first page\n'],
    [2, 'second\npage'],
    [3, 'third page']
  ]);

  it('joins runs and keeps the offset of each one', () => {
    const content = page(run('One', 0, 0, 9), run('', 0, 0, 0, { hasEOL: true }), run('two', 0, 0, 9));
    expect(plainText(content)).toEqual({ text: 'One\ntwo', starts: [0, 3, 4] });
  });

  it('includes complete pages between the ends', () => {
    expect(selectedText(texts, { page: 1, offset: 6 }, { page: 3, offset: 5 })).toBe('page\nsecond\npage\nthird');
    expect(selectedText(texts, { page: 2, offset: 0 }, { page: 2, offset: 7 })).toBe('second\n');
    expect(selectedText(new Map([[1, 'a\0b']]), { page: 1, offset: 0 }, { page: 1, offset: 3 })).toBe('ab');
  });

  it('orders the ends of a backward selection', () => {
    const early = { page: 1, offset: 9 };
    const late = { page: 2, offset: 0 };
    expect(ordered(late, early)).toEqual([early, late]);
    expect(ordered({ page: 2, offset: 4 }, late)).toEqual([late, { page: 2, offset: 4 }]);
  });

  it('scrolls faster further past an edge, up to a limit', () => {
    expect(edgeSpeed(300, 0, 600)).toBe(0);
    expect(edgeSpeed(-10, 0, 600)).toBeLessThan(0);
    expect(edgeSpeed(640, 0, 600)).toBeGreaterThan(edgeSpeed(605, 0, 600));
    expect(edgeSpeed(5000, 0, 600)).toBe(2.5);
  });
});

describe('copying selected pages', () => {
  const nodes = { anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 };
  const start = { page: 1, offset: 1 };
  const end = { page: 3, offset: 2 };

  /** Without a DOM position, the browser selection stays empty. */
  function setup(text: (page: number) => Promise<PageText | null | undefined>, layers = new Map()) {
    const document = new EventTarget();
    const native = { ...nodes, removeAllRanges: vi.fn() };
    const setData = vi.fn();
    const copy = () => {
      document.dispatchEvent(
        Object.assign(new Event('copy', { cancelable: true }), { clipboardData: { setData } })
      );
      return true;
    };
    const execCommand = vi.fn(copy);
    vi.stubGlobal('document', Object.assign(document, { execCommand }));
    vi.stubGlobal('window', { getSelection: () => native });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const copyAgain = vi.fn();
    const container = new EventTarget() as HTMLElement;
    const selection = new PdfSelection({ container, layers, text, copyAgain });
    selection['select'](start, end);
    return { selection, native, setData, copy, execCommand, copyAgain };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('waits for the text and skips pages that cannot be read', async () => {
    const { copy, setData, copyAgain } = setup(async n => {
      if (n === 2) return null;
      return page(run('page ' + n, 0, 0, 9));
    });
    copy();
    expect(setData).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(setData).toHaveBeenCalledExactlyOnceWith('text/plain', 'age 1\n\npa'));
    expect(copyAgain).not.toHaveBeenCalled();
  });

  it('copies mounted pages at once without reading them again', () => {
    const text = vi.fn(async () => null);
    const layer = (plain: string) => ({ plain, position: () => null });
    const mounted = new Map([1, 2, 3].map(n => [n, layer('page ' + n + '\n')]));
    const { copy, setData } = setup(text, mounted);
    copy();
    expect(setData).toHaveBeenCalledExactlyOnceWith('text/plain', 'age 1\npage 2\npa');
    expect(text).not.toHaveBeenCalled();
  });

  it('never copies a later selection', async () => {
    for (const change of ['clear', 'leave'] as const) {
      const { selection, native, copy, setData, execCommand } = setup(async () => page(run('text', 0, 0, 9)));
      copy();
      if (change === 'clear') selection.clear();
      else native.anchorOffset = 7;
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(execCommand).not.toHaveBeenCalled();
      expect(setData).not.toHaveBeenCalled();
    }
  });

  it('asks for another copy when the browser no longer allows it', async () => {
    const { copy, execCommand, copyAgain } = setup(async () => page(run('text', 0, 0, 9)));
    execCommand.mockReturnValue(false);
    copy();
    await vi.waitFor(() => expect(copyAgain).toHaveBeenCalledOnce());
  });
});
