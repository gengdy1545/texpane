import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { synctexForward, synctexReverse } from '../src/synctex.js';
import { makeTempDir, removeDir } from '../../../tests/helpers/fs.js';

let tmp: string;
let fakeTool: string;

beforeEach(async () => {
  tmp = await makeTempDir();
  fakeTool = path.join(tmp, 'synctex');
  const script = `#!/bin/sh
if [ "$1" = "view" ]; then
  echo "This is SyncTeX command line utility, version 1.5"
  echo "SyncTeX result begin"
  echo "Output:/x/main.pdf"
  echo "Page:2"
  echo "h:133.768356"
  echo "v:158.522720"
  echo "W:343.711060"
  echo "H:8.855677"
  echo "x:262.314301"
  echo "y:156.585541"
  echo "SyncTeX result end"
else
  echo "SyncTeX result begin"
  echo "Output:/x/main.pdf"
  echo "Input:/x/./sections/a.tex"
  echo "Line:6"
  echo "Column:-1"
  echo "SyncTeX result end"
  echo "SyncTeX result begin"
  echo "Input:/x/./main.tex"
  echo "Line:12"
  echo "Column:4"
  echo "SyncTeX result end"
fi
`;
  await fs.writeFile(fakeTool, script, { mode: 0o755 });
});

afterEach(async () => {
  await removeDir(tmp);
});

describe('synctex wrapper', () => {
  it('uses the box top-left (h, v - H) when a valid box exists', async () => {
    const hit = await synctexForward(fakeTool, '/x/main.pdf', '/x/main.tex', 3, 1, { cwd: tmp });
    expect(hit).toEqual({
      page: 2,
      x: 133.768356,
      y: 158.52272 - 8.855677,
      width: 343.71106,
      height: 8.855677
    });
  });

  it('falls back to anchor x/y when box keys are absent', async () => {
    const fallbackTool = path.join(tmp, 'synctex-fallback');
    await fs.writeFile(
      fallbackTool,
      `#!/bin/sh
echo "SyncTeX result begin"
echo "Page:1"
echo "x:10.5"
echo "y:20.25"
echo "width:30"
echo "height:4"
echo "SyncTeX result end"
`,
      { mode: 0o755 }
    );
    const hit = await synctexForward(fallbackTool, '/x/main.pdf', '/x/main.tex', 1, 0, { cwd: tmp });
    expect(hit).toEqual({ page: 1, x: 10.5, y: 20.25, width: 30, height: 4 });
  });

  it('keeps distinct uppercase W/H and lowercase h/v keys separate', async () => {
    const caseTool = path.join(tmp, 'synctex-case');
    await fs.writeFile(
      caseTool,
      `#!/bin/sh
echo "SyncTeX result begin"
echo "Page:3"
echo "H:4"
echo "h:11"
echo "V:33"
echo "v:22"
echo "W:55"
echo "x:9"
echo "y:8"
echo "SyncTeX result end"
`,
      { mode: 0o755 }
    );
    const hit = await synctexForward(caseTool, '/x/main.pdf', '/x/main.tex', 1, 0, { cwd: tmp });
    expect(hit).toEqual({ page: 3, x: 11, y: 18, width: 55, height: 4 });
  });

  it('parses reverse results and normalizes negative columns to null', async () => {
    const hits = await synctexReverse(fakeTool, '/x/main.pdf', 1, 150, 100, { cwd: tmp });
    expect(hits).toEqual([
      { input: '/x/./sections/a.tex', line: 6, column: null },
      { input: '/x/./main.tex', line: 12, column: 4 }
    ]);
  });

  it('rejects with a readable error for missing tools', async () => {
    await expect(
      synctexForward(path.join(tmp, 'missing'), '/x/main.pdf', '/x/main.tex', 1, 0, { cwd: tmp })
    ).rejects.toThrow(/Install the synctex executable and check PATH/);
  });
});
