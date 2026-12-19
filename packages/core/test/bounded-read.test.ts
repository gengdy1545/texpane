import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileBounded } from '../src/bounded-read.js';
import { makeTempDir, removeDir, writeText } from '../../../tests/helpers/fs.js';

let tmp: string;

beforeEach(async () => {
  tmp = await makeTempDir();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeDir(tmp);
});

describe('readFileBounded', () => {
  it('reads regular files within the limit and rejects oversized, missing or non-file paths', async () => {
    const file = await writeText(tmp, 'a.tex', 'hello');
    expect((await readFileBounded(file, 5))?.toString('utf8')).toBe('hello');
    expect(await readFileBounded(file, 4)).toBeNull();
    expect(await readFileBounded(path.join(tmp, 'missing.tex'), 100)).toBeNull();
    expect(await readFileBounded(tmp, 100)).toBeNull();
  });

  it('rejects symbolic links', async () => {
    const target = await writeText(tmp, 'target.tex', 'data');
    const link = path.join(tmp, 'link.tex');
    await fs.symlink(target, link);
    expect(await readFileBounded(link, 100)).toBeNull();
  });

  it('rejects a file that grows past its verified size during the read', async () => {
    const content = Buffer.from('0123456789');
    const fakeHandle = {
      stat: async () => ({ isFile: () => true, size: 5 }),
      read: async (buffer: Buffer, offset: number, length: number, position: number) => {
        const slice = content.subarray(position, position + Math.min(length, content.length - position));
        slice.copy(buffer, offset);
        return { bytesRead: slice.length };
      },
      close: async () => undefined
    };
    const openSpy = vi.spyOn(fs, 'open').mockResolvedValue(fakeHandle as never);
    expect(await readFileBounded(path.join(tmp, 'growing.tex'), 100)).toBeNull();
    expect(openSpy).toHaveBeenCalled();
  });
});
