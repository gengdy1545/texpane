import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_CONFIG,
  FileProjectConfigStore,
  MemoryProjectConfigStore,
  applyConfigPatch,
  configFilePath,
  sanitizeStoredConfig
} from '../src/config-store.js';
import { makeTempDir, removeDir, writeText } from '../../../tests/helpers/fs.js';

let tmp: string;
let root: string;
let stateDir: string;

beforeEach(async () => {
  tmp = await makeTempDir();
  root = path.join(tmp, 'project');
  stateDir = path.join(tmp, 'state');
  await fs.mkdir(root, { recursive: true });
  await writeText(root, 'main.tex', '\\documentclass{article}');
  await writeText(root, 'sections/a.tex', 'a');
  await writeText(root, 'private/x.tex', 'x');
});

afterEach(async () => {
  await removeDir(tmp);
});

describe('config sanitize and patch', () => {
  it('uses safe defaults', () => {
    expect(DEFAULT_PROJECT_CONFIG).toEqual({
      main: null,
      engine: 'pdflatex',
      compileMode: 'on-save',
      trusted: false
    });
  });

  it('sanitizes stored JSON and drops invalid fields', () => {
    expect(sanitizeStoredConfig(null)).toEqual({});
    expect(
      sanitizeStoredConfig({ main: '../x.tex', engine: 'evil', compileMode: 'always', trusted: 'yes' })
    ).toEqual({});
    expect(
      sanitizeStoredConfig({ main: 'main.tex', engine: 'xelatex', compileMode: 'manual', trusted: true })
    ).toEqual({
      main: 'main.tex',
      engine: 'xelatex',
      compileMode: 'manual',
      trusted: true
    });
    expect(sanitizeStoredConfig({ main: 'private/x.tex' })).toEqual({});
    expect(sanitizeStoredConfig({ main: null })).toEqual({ main: null });
  });

  it('validates patches', () => {
    const base = { ...DEFAULT_PROJECT_CONFIG };
    expect(
      applyConfigPatch(base, { main: 'main.tex', engine: 'lualatex', trusted: true, compileMode: 'auto' })
    ).toEqual({
      main: 'main.tex',
      engine: 'lualatex',
      trusted: true,
      compileMode: 'auto'
    });
    expect(applyConfigPatch(base, { main: null }).main).toBeNull();
    expect(() => applyConfigPatch(base, { main: '../main.tex' })).toThrow();
    expect(() => applyConfigPatch(base, { main: 'private/x.tex' })).toThrow();
    expect(() => applyConfigPatch(base, { main: 'main.pdf' })).toThrow();
    expect(() => applyConfigPatch(base, { engine: 'tectonic' as never })).toThrow();
    expect(() => applyConfigPatch(base, { compileMode: 'always' as never })).toThrow();
    expect(() => applyConfigPatch(base, { trusted: 'yes' as never })).toThrow();
  });
});

describe('config stores', () => {
  it('stores config outside the project with restrictive permissions and atomic replace', async () => {
    const store = new FileProjectConfigStore(stateDir);
    expect(await store.load(root)).toBeNull();
    const config = { main: 'main.tex', engine: 'xelatex' as const, compileMode: 'auto' as const, trusted: true };
    await store.save(root, config);
    const file = configFilePath(stateDir, root);
    expect(file.startsWith(root)).toBe(false);
    expect(await store.load(root)).toEqual(config);
    const stat = await fs.stat(file);
    expect(stat.mode & 0o777).toBe(0o600);
    const entries = await fs.readdir(path.dirname(file));
    expect(entries.filter(e => e.endsWith('.tmp'))).toEqual([]);
    // Corrupt file falls back gracefully.
    await fs.writeFile(file, '{not json', 'utf8');
    expect(await store.load(root)).toBeNull();
  });

  it('memory store keeps per-root copies', async () => {
    const store = new MemoryProjectConfigStore();
    await store.save('/a', { ...DEFAULT_PROJECT_CONFIG, trusted: true });
    await store.save('/b', { ...DEFAULT_PROJECT_CONFIG, engine: 'lualatex' });
    expect((await store.load('/a'))?.trusted).toBe(true);
    expect((await store.load('/b'))?.engine).toBe('lualatex');
    expect(await store.load('/c')).toBeNull();
  });
});
