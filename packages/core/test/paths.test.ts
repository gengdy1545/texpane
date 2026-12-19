import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ALLOWED_SOURCE_EXTENSIONS,
  PathError,
  buildFileTree,
  hasAllowedAssetExtension,
  hasAllowedExtension,
  hasGitMarker,
  isBuildArtifactName,
  isNestedRepositoryPath,
  isForbiddenRelativePath,
  isForbiddenSegment,
  isInsideRoot,
  normalizeRelativePath,
  projectIdFor,
  resolveAllowedProjectPath,
  resolveToolReportedPath,
  walkProjectFiles
} from '../src/paths.js';
import { makeTempDir, removeDir, writeText } from '../../../tests/helpers/fs.js';

let tmp: string;
let root: string;
let outside: string;

beforeEach(async () => {
  tmp = await makeTempDir();
  root = path.join(tmp, 'project');
  outside = path.join(tmp, 'outside');
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await writeText(root, 'main.tex', '\\documentclass{article}');
  await writeText(root, 'sections/intro.tex', 'intro');
  await writeText(root, 'figures/plot.png', 'png');
  await writeText(root, 'resources/nested/.git/HEAD', 'ref: refs/heads/main');
  await writeText(root, 'resources/nested/paper.tex', 'nested');
  await writeText(root, 'resources/worktree/.git', 'gitdir: /tmp/example');
  await writeText(root, 'resources/worktree/nested.tex', 'worktree');
  await writeText(root, 'resources/ordinary/notes.tex', 'ordinary');
  await writeText(root, 'notes.txt', 'not a source');
  await writeText(root, '.git/config.tex', 'secret');
  await writeText(root, 'private/secret.tex', 'secret');
  await writeText(root, 'docs/doc.tex', 'doc');
  await writeText(root, 'keys/id_rsa.tex', 'key');
  await writeText(root, 'tls.pem', 'pem');
  await writeText(outside, 'evil.tex', 'evil');
  await fs.symlink(path.join(outside, 'evil.tex'), path.join(root, 'escape.tex'));
  await fs.symlink(path.join(root, 'main.tex'), path.join(root, 'link-inside.tex'));
  await fs.symlink(path.join(outside), path.join(root, 'linked-dir'));
});

afterEach(async () => {
  await removeDir(tmp);
});

describe('normalizeRelativePath', () => {
  it('normalizes separators and dot segments', () => {
    expect(normalizeRelativePath('./sections//intro.tex')).toBe('sections/intro.tex');
    expect(() => normalizeRelativePath('a/./b/../c')).toThrow(PathError);
  });

  it('rejects traversal, absolute paths, backslashes, control chars and empty input', () => {
    for (const bad of [
      '../main.tex',
      'sections/../../main.tex',
      '/etc/passwd',
      'C:/x.tex',
      'a\\b.tex',
      'a\u0000b.tex',
      '',
      '.'
    ]) {
      expect(() => normalizeRelativePath(bad), bad).toThrow(PathError);
    }
  });
});

describe('forbidden paths and extensions', () => {
  it('rejects hidden and sensitive segments', () => {
    for (const seg of [
      '.git',
      '.env',
      '.latexmkrc',
      'private',
      'docs',
      'node_modules',
      'secrets',
      'credentials'
    ]) {
      expect(isForbiddenSegment(seg), seg).toBe(true);
    }
    expect(isForbiddenSegment('sections')).toBe(false);
    expect(isForbiddenRelativePath('main.tex')).toBe(false);
    expect(isForbiddenRelativePath('sections/1-intro.tex')).toBe(false);
    expect(isForbiddenRelativePath('.git/config')).toBe(true);
    expect(isForbiddenRelativePath('keys/id_rsa.pub')).toBe(true);
    expect(isForbiddenRelativePath('tls/key.pem')).toBe(true);
    expect(isForbiddenRelativePath('tls.pem')).toBe(true);
    expect(isForbiddenRelativePath('private/a.tex')).toBe(true);
    expect(isForbiddenRelativePath('docs/a.tex')).toBe(true);
  });

  it('checks allowed source extensions case-insensitively', () => {
    for (const ext of ALLOWED_SOURCE_EXTENSIONS) expect(hasAllowedExtension(`x${ext}`)).toBe(true);
    expect(hasAllowedExtension('X.TEX')).toBe(true);
    expect(hasAllowedExtension('main.pdf')).toBe(false);
    expect(hasAllowedExtension('script.sh')).toBe(false);
  });

  it('checks root containment', () => {
    expect(isInsideRoot(root, path.join(root, 'main.tex'))).toBe(true);
    expect(isInsideRoot(root, root)).toBe(false);
    expect(isInsideRoot(root, path.join(outside, 'evil.tex'))).toBe(false);
    expect(isInsideRoot(root, path.join(root, '..', 'outside', 'evil.tex'))).toBe(false);
  });
});

describe('resolveAllowedProjectPath', () => {
  it('resolves allowed files inside the project', async () => {
    const res = await resolveAllowedProjectPath(root, './sections/intro.tex');
    expect(res.rel).toBe('sections/intro.tex');
    expect(res.abs).toBe(await fs.realpath(path.join(root, 'sections/intro.tex')));
  });

  it('supports reading symlinks that stay inside, but refuses writing through any symlink', async () => {
    const read = await resolveAllowedProjectPath(root, 'link-inside.tex');
    expect(read.rel).toBe('main.tex');
    await expect(resolveAllowedProjectPath(root, 'link-inside.tex', { forWrite: true })).rejects.toMatchObject({
      code: 'symlink'
    });
  });

  it('rejects symlinks that escape the project', async () => {
    await expect(resolveAllowedProjectPath(root, 'escape.tex')).rejects.toMatchObject({ code: 'outside_project' });
    await expect(resolveAllowedProjectPath(root, 'linked-dir/evil.tex')).rejects.toMatchObject({
      code: 'outside_project'
    });
  });

  it('rejects forbidden paths, disallowed extensions, traversal and missing files', async () => {
    await expect(resolveAllowedProjectPath(root, 'private/secret.tex')).rejects.toMatchObject({
      code: 'forbidden_path'
    });
    await expect(resolveAllowedProjectPath(root, 'docs/doc.tex')).rejects.toMatchObject({
      code: 'forbidden_path'
    });
    await expect(resolveAllowedProjectPath(root, '.git/config.tex')).rejects.toMatchObject({
      code: 'forbidden_path'
    });
    await expect(resolveAllowedProjectPath(root, 'notes.txt')).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(resolveAllowedProjectPath(root, '../outside/evil.tex')).rejects.toMatchObject({
      code: 'invalid_path'
    });
    await expect(resolveAllowedProjectPath(root, 'missing.tex')).rejects.toMatchObject({ code: 'not_found' });
    await expect(resolveAllowedProjectPath(root, 'sections')).rejects.toMatchObject({ code: 'not_allowed' });
  });

  it('resolves non-existing files for creation inside existing allowed dirs only', async () => {
    const res = await resolveAllowedProjectPath(root, 'sections/new.tex', { mustExist: false, forWrite: true });
    expect(res.rel).toBe('sections/new.tex');
    await expect(
      resolveAllowedProjectPath(root, 'private/new.tex', { mustExist: false, forWrite: true })
    ).rejects.toMatchObject({ code: 'forbidden_path' });
    await expect(
      resolveAllowedProjectPath(root, 'linked-dir/new.tex', { mustExist: false, forWrite: true })
    ).rejects.toMatchObject({ code: 'outside_project' });
  });
});

describe('resolveToolReportedPath', () => {
  it('accepts reported paths inside root with allowed extension', async () => {
    const abs = path.join(root, 'sections/intro.tex');
    const res = await resolveToolReportedPath(root, abs);
    expect(res?.rel).toBe('sections/intro.tex');
    const rel = await resolveToolReportedPath(root, './sections/intro.tex');
    expect(rel?.rel).toBe('sections/intro.tex');
  });

  it('rejects outside, forbidden, wrong extension and NUL paths', async () => {
    expect(await resolveToolReportedPath(root, path.join(outside, 'evil.tex'))).toBeNull();
    expect(await resolveToolReportedPath(root, path.join(root, 'private/secret.tex'))).toBeNull();
    expect(await resolveToolReportedPath(root, path.join(root, 'notes.txt'))).toBeNull();
    expect(await resolveToolReportedPath(root, path.join(root, 'main.tex\u0000'))).toBeNull();
    expect(await resolveToolReportedPath(root, '')).toBeNull();
  });
});

describe('walkProjectFiles and tree', () => {
  it('lists allowed files, skipping hidden, forbidden, non-source and symlinks', async () => {
    const { files, dirs } = await walkProjectFiles(await fs.realpath(root));
    expect(files).toEqual(['main.tex', 'resources/ordinary/notes.tex', 'sections/intro.tex']);
    expect(dirs).toEqual(['resources', 'resources/ordinary', 'sections']);
    const tree = buildFileTree(files, dirs);
    expect(tree.some(n => n.type === 'dir' && n.name === 'sections')).toBe(true);
    expect(tree.some(n => n.type === 'dir' && n.name === 'resources')).toBe(true);
    expect(tree.some(n => n.name === 'main.tex')).toBe(true);
  });

  it('projectIdFor is stable and differs by path', () => {
    expect(projectIdFor('/a/b')).toBe(projectIdFor('/a/b'));
    expect(projectIdFor('/a/b')).not.toBe(projectIdFor('/a/c'));
    expect(projectIdFor('/a/b')).toMatch(/^[a-f0-9]{16}$/);
  });
});

describe('nested repositories and build artifacts', () => {
  it('detects nested git directories and worktree .git files, preserving ordinary subdirectories', async () => {
    expect(hasGitMarker(path.join(root, 'resources/nested'))).toBe(true);
    expect(hasGitMarker(path.join(root, 'resources/worktree'))).toBe(true);
    expect(hasGitMarker(path.join(root, 'resources/ordinary'))).toBe(false);
    expect(isNestedRepositoryPath(root, 'resources/nested/paper.tex')).toBe(true);
    expect(isNestedRepositoryPath(root, 'resources/worktree/nested.tex')).toBe(true);
    expect(isNestedRepositoryPath(root, 'resources/ordinary/notes.tex')).toBe(false);
    expect(isNestedRepositoryPath(root, 'main.tex')).toBe(false);
  });

  it('refuses reads, writes and tool-reported paths inside nested repositories', async () => {
    for (const rel of ['resources/nested/paper.tex', 'resources/worktree/nested.tex']) {
      await expect(resolveAllowedProjectPath(root, rel), rel).rejects.toMatchObject({ code: 'forbidden_path' });
      expect(await resolveToolReportedPath(root, path.join(root, rel)), rel).toBeNull();
    }
    await expect(resolveAllowedProjectPath(root, 'resources/ordinary/notes.tex')).resolves.toMatchObject({
      rel: 'resources/ordinary/notes.tex'
    });
  });

  it('classifies figure assets and build artifacts', () => {
    expect(hasAllowedAssetExtension('figures/plot.png')).toBe(true);
    expect(hasAllowedAssetExtension('figures/plot.PDF')).toBe(true);
    expect(hasAllowedAssetExtension('main.tex')).toBe(false);
    for (const name of [
      'main.aux',
      'main.log',
      'main.fls',
      'main.fdb_latexmk',
      'main.synctex.gz',
      'main.bbl',
      'main.out',
      'main.run.xml'
    ]) {
      expect(isBuildArtifactName(name), name).toBe(true);
    }
    expect(isBuildArtifactName('main.tex')).toBe(false);
    expect(isBuildArtifactName('figure.png')).toBe(false);
  });
});

describe('symlinked project roots', () => {
  let canonicalRoot: string;
  let aliasRoot: string;

  beforeEach(async () => {
    canonicalRoot = await fs.realpath(root);
    aliasRoot = path.join(await fs.realpath(tmp), 'project-link');
    await fs.symlink(canonicalRoot, aliasRoot, 'dir');
  });

  it('resolves allowed paths when given either the symlinked or canonical root', async () => {
    for (const projectRoot of [aliasRoot, canonicalRoot]) {
      const res = await resolveAllowedProjectPath(projectRoot, 'sections/intro.tex');
      expect(res.rel).toBe('sections/intro.tex');
      expect(res.abs).toBe(path.join(canonicalRoot, 'sections/intro.tex'));

      const created = await resolveAllowedProjectPath(projectRoot, 'sections/new.tex', {
        mustExist: false,
        forWrite: true
      });
      expect(created.rel).toBe('sections/new.tex');
      expect(created.abs).toBe(path.join(canonicalRoot, 'sections/new.tex'));
    }
  });

  it('preserves traversal and symlink protections for a symlinked root', async () => {
    await expect(resolveAllowedProjectPath(aliasRoot, '../outside/evil.tex')).rejects.toMatchObject({
      code: 'invalid_path'
    });
    await expect(resolveAllowedProjectPath(aliasRoot, 'escape.tex')).rejects.toMatchObject({
      code: 'outside_project'
    });
    await expect(
      resolveAllowedProjectPath(aliasRoot, 'link-inside.tex', { forWrite: true })
    ).rejects.toMatchObject({
      code: 'symlink'
    });
    expect((await resolveAllowedProjectPath(aliasRoot, 'link-inside.tex')).rel).toBe('main.tex');
    await expect(
      resolveAllowedProjectPath(aliasRoot, 'linked-dir/new.tex', { mustExist: false, forWrite: true })
    ).rejects.toMatchObject({ code: 'outside_project' });
    await expect(resolveAllowedProjectPath(aliasRoot, 'private/secret.tex')).rejects.toMatchObject({
      code: 'forbidden_path'
    });
  });

  it('accepts tool-reported paths under either the canonical root or its symlink alias', async () => {
    const canonicalFile = path.join(canonicalRoot, 'sections/intro.tex');
    const aliasFile = path.join(aliasRoot, 'sections/intro.tex');
    for (const [projectRoot, reported] of [
      [canonicalRoot, canonicalFile],
      [canonicalRoot, aliasFile],
      [aliasRoot, canonicalFile],
      [aliasRoot, aliasFile]
    ] as const) {
      const res = await resolveToolReportedPath(projectRoot, reported);
      expect(res?.rel, `${projectRoot} -> ${reported}`).toBe('sections/intro.tex');
    }

    // Missing files reported through the alias still resolve inside the project.
    const missingAlias = path.join(aliasRoot, 'sections/missing.tex');
    const missing = await resolveToolReportedPath(canonicalRoot, missingAlias);
    expect(missing?.rel).toBe('sections/missing.tex');

    // Escaping and forbidden reported paths stay rejected through the alias.
    expect(await resolveToolReportedPath(aliasRoot, path.join(outside, 'evil.tex'))).toBeNull();
    expect(await resolveToolReportedPath(canonicalRoot, path.join(aliasRoot, 'escape.tex'))).toBeNull();
    expect(await resolveToolReportedPath(aliasRoot, path.join(aliasRoot, 'linked-dir/evil.tex'))).toBeNull();
    expect(await resolveToolReportedPath(canonicalRoot, path.join(aliasRoot, 'private/secret.tex'))).toBeNull();
  });

  it('walks the project through a symlinked root', async () => {
    const direct = await walkProjectFiles(canonicalRoot);
    const viaAlias = await walkProjectFiles(aliasRoot);
    expect(viaAlias).toEqual(direct);
    expect(viaAlias.files).toContain('main.tex');
  });
});
