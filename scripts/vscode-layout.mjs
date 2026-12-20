import { verifyWorkspaceVersions } from './workspace-versions.mjs';
import { pdfAssetsScript } from './pdfjs-build.mjs';
import { execFileSync } from 'node:child_process';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const publisher = 'gengdy1545';
export const extensionName = 'texpane';
export const extensionId = `${publisher}.${extensionName}`;
export const repository = 'https://github.com/gengdy1545/texpane';
export const viewIds = ['texpane.project', 'texpane.outline', 'texpane.wordCountView', 'texpane.diagnostics'];
export const commandIds = [
  'texpane.openPreview',
  'texpane.compile',
  'texpane.stop',
  'texpane.selectMain',
  'texpane.selectEngine',
  'texpane.selectCompileMode',
  'texpane.toggleCompilation',
  'texpane.forwardSync',
  'texpane.wordCount',
  'texpane.selectProject',
  'texpane.refreshProjects',
  'texpane.selectWordScope',
  'texpane.selectWordCategories',
  'texpane.refreshWordCount',
  'texpane.showLog'
];

const editorIcons = ['preview', 'locate-pdf'].map(name => ({
  light: `icons/${name}-light.svg`,
  dark: `icons/${name}-dark.svg`
}));
const svgFiles = ['activity.svg', ...editorIcons.flatMap(icon => Object.values(icon))];
const runtimeFiles = ['dist/extension.cjs', 'dist/pdf-assets.js', 'dist/preview.js', 'dist/preview.css'];

// Explicit allowlist of files staged into the VSIX extension tree. Never ship sources,
// raw dependencies, native binaries, secrets or generated/source mixtures.
export const files = [
  'package.json',
  'package.nls.json',
  'package.nls.zh-cn.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'THIRD_PARTY_NOTICES.txt',
  'icon.png',
  ...svgFiles,
  ...runtimeFiles
];

// vsce renames Markdown and extensionless LICENSE files inside the VSIX.
const vsceRenames = { 'README.md': 'readme.md', 'CHANGELOG.md': 'changelog.md', LICENSE: 'LICENSE.txt' };
export const vsixExtensionFiles = () => files.map(file => `extension/${vsceRenames[file] ?? file}`).sort();
export const vsixRootEntries = ['[Content_Types].xml', 'extension.vsixmanifest'];

export const vsixName = version => `${extensionName}-${version}.vsix`;

const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

export function referencedNlsKeys(value, keys = new Set()) {
  if (typeof value === 'string') {
    const match = /^%([\w\d.]+)%$/.exec(value);
    if (match) keys.add(match[1]);
  } else if (Array.isArray(value)) {
    for (const item of value) referencedNlsKeys(item, keys);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) referencedNlsKeys(item, keys);
  }
  return keys;
}

function placeholders(text) {
  return (text.match(/\{\d+\}/g) ?? []).sort();
}

export function verifyVscodeNlsFiles(manifest, english, chinese) {
  const refs = referencedNlsKeys(manifest);
  const enKeys = Object.keys(english).sort();
  const zhKeys = Object.keys(chinese).sort();
  assert(
    JSON.stringify(enKeys) === JSON.stringify(zhKeys),
    'English and Simplified Chinese NLS catalogs have different keys'
  );
  for (const key of refs) {
    assert(enKeys.includes(key), 'Missing manifest translation: ' + key);
  }
  for (const key of enKeys) {
    const en = english[key];
    const zh = chinese[key];
    assert(typeof en === 'string' && en.trim(), 'Empty English translation: ' + key);
    assert(typeof zh === 'string' && zh.trim(), 'Empty Simplified Chinese translation: ' + key);
    assert(
      JSON.stringify(placeholders(en)) === JSON.stringify(placeholders(zh)),
      'Translation placeholders differ for ' + key
    );
    assert(!/\bofficial\b|官方/i.test(en) && !/\bofficial\b|官方/i.test(zh), 'Misleading claim in ' + key);
  }
  assert(
    JSON.stringify([...refs].sort()) === JSON.stringify(enKeys),
    'NLS catalogs contain keys that the manifest does not reference'
  );
  return { english, chinese, refs };
}

export async function verifyVscodeNls(baseRoot = root, manifestFile = null) {
  const manifest =
    manifestFile === null
      ? await readJson(path.join(baseRoot, 'vscode', 'package.json'))
      : await readJson(manifestFile);
  const english = await readJson(path.join(baseRoot, 'vscode', 'package.nls.json'));
  const chinese = await readJson(path.join(baseRoot, 'vscode', 'package.nls.zh-cn.json'));
  return verifyVscodeNlsFiles(manifest, english, chinese);
}

export async function verifyVscodeManifest(manifest, { baseRoot = root } = {}) {
  assert(manifest && typeof manifest === 'object', 'Missing VS Code extension manifest');
  const pkg = await readJson(path.join(baseRoot, 'package.json'));
  const pluginManifest = await readJson(path.join(baseRoot, 'plugin', 'orca-plugin.json'));
  await verifyWorkspaceVersions(baseRoot, pkg.version);
  assert(manifest.name === extensionName, 'Extension name must be ' + extensionName);
  assert(manifest.publisher === publisher, 'Extension publisher must be ' + publisher);
  assert(`${manifest.publisher}.${manifest.name}` === extensionId, 'Extension ID must be ' + extensionId);
  assert(/^\d+\.\d+\.\d+$/.test(manifest.version ?? ''), 'Invalid extension version');
  assert(manifest.version === pkg.version, 'Extension version differs from root package version');
  assert(pluginManifest.version === pkg.version, 'Extension version differs from Orca plugin version');
  assert(
    manifest.license && manifest.license === pkg.license,
    'Extension license differs from repository license'
  );
  const repoUrl = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
  assert(repoUrl?.replace(/\.git$/i, '') === repository, 'Extension repository must be ' + repository);
  assert(
    Array.isArray(manifest.extensionKind) &&
      manifest.extensionKind.length === 1 &&
      manifest.extensionKind[0] === 'workspace',
    'Extension must run as a workspace host extension'
  );
  assert(manifest.main === './dist/extension.cjs', 'Extension main must be ./dist/extension.cjs');
  assert(!manifest.browser, 'The VS Code extension must not declare a browser entry');
  assert(manifest.homepage?.startsWith(repository + '/'), 'Missing project homepage');
  assert(manifest.bugs?.url === repository + '/issues', 'Missing issue tracker');
  assert(Array.isArray(manifest.keywords) && manifest.keywords.length <= 30, 'Invalid Marketplace keywords');
  assert(manifest.icon === 'icon.png', 'Extension icon must be icon.png');
  assert(
    !manifest.dependencies || Object.keys(manifest.dependencies).length === 0,
    'Raw dependencies must not be declared'
  );
  assert(
    !manifest.peerDependencies || Object.keys(manifest.peerDependencies).length === 0,
    'Peer dependencies must not be declared'
  );
  assert(
    !manifest.optionalDependencies || Object.keys(manifest.optionalDependencies).length === 0,
    'Optional dependencies must not be declared'
  );
  assert(
    !manifest.devDependencies || Object.keys(manifest.devDependencies).length === 0,
    'Extension manifest devDependencies belong to root package.json'
  );

  const engine = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(manifest.engines?.vscode ?? '');
  assert(engine, 'engines.vscode must be a caret version');
  const typesVersion = pkg.devDependencies?.['@types/vscode'];
  assert(/^\d+\.\d+\.\d+$/.test(typesVersion ?? ''), '@types/vscode must be pinned in root package.json');
  const [typeMajor, typeMinor] = typesVersion.split('.').map(Number);
  const [engineMajor, engineMinor] = [Number(engine[1]), Number(engine[2])];
  assert(
    typeMajor < engineMajor || (typeMajor === engineMajor && typeMinor <= engineMinor),
    '@types/vscode must not require a newer VS Code minor than engines.vscode'
  );

  const capabilities = manifest.capabilities ?? {};
  assert(
    capabilities.untrustedWorkspaces?.supported === false,
    'The extension must stay disabled in Restricted Mode until the workspace is trusted'
  );
  assert(
    typeof capabilities.untrustedWorkspaces.description === 'string' &&
      capabilities.untrustedWorkspaces.description.trim(),
    'The untrusted workspace restriction needs a description'
  );
  assert(
    capabilities.virtualWorkspaces?.supported === false,
    'The extension must not claim virtual workspace support'
  );

  const contributes = manifest.contributes ?? {};
  const allowedContributions = new Set(['commands', 'views', 'viewsContainers', 'menus']);
  for (const key of Object.keys(contributes)) {
    assert(allowedContributions.has(key), 'Unexpected contribution: ' + key);
  }
  const commands = contributes.commands ?? [];
  assert(Array.isArray(commands), 'contributes.commands must be an array');
  const actualCommands = commands.map(item => item?.command);
  assert(new Set(actualCommands).size === actualCommands.length, 'Duplicate command IDs in the manifest');
  assert(
    JSON.stringify([...actualCommands].sort()) === JSON.stringify([...commandIds].sort()),
    'Manifest commands must match the TeXPane contract'
  );
  for (const item of commands) {
    assert(typeof item.title === 'string' && item.title.trim(), 'Missing command title for ' + item.command);
  }
  const containers = contributes.viewsContainers;
  assert(
    JSON.stringify(containers) ===
      JSON.stringify({ activitybar: [{ id: 'texpane', title: 'TeXPane', icon: 'activity.svg' }] }),
    'Expected the TeXPane activity bar container'
  );
  const views = contributes.views?.texpane;
  assert(
    Object.keys(contributes.views ?? {}).length === 1 &&
      Array.isArray(views) &&
      views.length === viewIds.length &&
      views.every((view, i) => view.id === viewIds[i] && view.name && !view.type && !view.when),
    'Expected native TeXPane sidebar views'
  );
  const menus = contributes.menus;
  assert(
    Object.keys(menus ?? {}).length === 3 &&
      Array.isArray(menus?.['view/title']) &&
      menus['view/title'].every(item =>
        item.command === 'texpane.selectProject'
          ? item.when === 'view == texpane.project && texpane.multipleProjects'
          : commandIds.includes(item.command) && viewIds.some(id => item.when === 'view == ' + id)
      ),
    'Unexpected sidebar menu'
  );
  const editActions = {
    'texpane.selectMain': 'main',
    'texpane.selectEngine': 'engine',
    'texpane.selectCompileMode': 'mode'
  };
  const edits = menus['view/item/context'];
  assert(
    Array.isArray(edits) &&
      edits.length === Object.keys(editActions).length &&
      Object.entries(editActions).every(([command, row]) =>
        edits.some(
          item =>
            item.command === command &&
            item.group === 'inline' &&
            item.when === 'view == texpane.project && viewItem == texpane.' + row
        )
      ),
    'Unexpected project row actions'
  );
  const editorActions = ['texpane.openPreview', 'texpane.forwardSync'];
  const editorMenus = menus['editor/title'];
  assert(
    Array.isArray(editorMenus) &&
      editorMenus.length === editorActions.length &&
      editorMenus.every(
        (item, i) =>
          item.command === editorActions[i] &&
          item.group === 'navigation@' + (i + 1) &&
          item.when ===
            'isWorkspaceTrusted && (resourceScheme == file || resourceScheme == vscode-remote) && resourceExtname =~ /^\\.tex$/i' +
              (i === 1 ? ' && resourcePath in texpane.synctexSources' : '') &&
          commands.some(
            c =>
              c.command === item.command &&
              c.icon?.light === editorIcons[i].light &&
              c.icon?.dark === editorIcons[i].dark
          )
      ),
    'Unexpected TeX source editor actions'
  );
  for (const key of ['keybindings', 'languages', 'grammars', 'customEditors', 'configurationDefaults']) {
    assert(!(key in contributes), 'Forbidden contribution: ' + key);
  }
  assert(!('configurationDefaults' in manifest), 'Forbidden manifest configurationDefaults');
  for (const text of [manifest.displayName, manifest.description]) {
    if (typeof text === 'string' && !text.startsWith('%')) {
      assert(!/\bofficial\b|官方/i.test(text), 'Misleading official claim in manifest');
    }
  }
  return manifest;
}

async function walk(dir, prefix = '', dirs = new Set()) {
  const entries = await readdir(path.join(dir, prefix), { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  const found = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const stat = await lstat(path.join(dir, rel));
    assert(!stat.isSymbolicLink(), 'Unsafe symlink in package: ' + rel);
    if (stat.isDirectory()) {
      dirs.add(rel);
      found.push(...(await walk(dir, rel, dirs)).files);
    } else if (stat.isFile()) found.push(rel);
    else throw new Error('Unsupported package entry: ' + rel);
  }
  return { files: found, dirs: [...dirs].sort() };
}

function expectedDirectories(entries) {
  const dirs = new Set();
  for (const entry of entries) {
    let parent = path.posix.dirname(entry);
    while (parent !== '.') {
      dirs.add(parent);
      parent = path.posix.dirname(parent);
    }
  }
  return [...dirs].sort();
}

async function sameBytes(left, right, label) {
  const a = await readFile(left);
  const b = await readFile(right);
  assert(a.equals(b), label + ' differs from its source');
}

export async function verifyVscodeLayout(dir, { baseRoot = root } = {}) {
  const target = path.resolve(dir);
  const { files: found, dirs } = await walk(target);
  const expected = [...files].sort();
  assert(
    JSON.stringify(found.sort()) === JSON.stringify(expected),
    'VSIX staging layout does not match the allowlist: ' + found.join(', ')
  );
  assert(
    JSON.stringify(dirs) === JSON.stringify(expectedDirectories(expected)),
    'VSIX staging folders do not match the allowlist: ' + dirs.join(', ')
  );
  for (const file of files) {
    const stat = await lstat(path.join(target, file));
    assert(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'Invalid or empty VSIX file: ' + file);
  }
  const manifest = await readJson(path.join(target, 'package.json'));
  await verifyVscodeManifest(manifest, { baseRoot });
  await verifyVscodeNls(baseRoot);
  for (const file of [
    'package.json',
    'package.nls.json',
    'package.nls.zh-cn.json',
    'README.md',
    'CHANGELOG.md',
    ...svgFiles
  ]) {
    await sameBytes(path.join(target, file), path.join(baseRoot, 'vscode', file), file);
  }
  await sameBytes(path.join(target, 'LICENSE'), path.join(baseRoot, 'LICENSE'), 'LICENSE');
  await sameBytes(path.join(target, 'icon.png'), path.join(baseRoot, 'plugin', 'icon.png'), 'icon.png');
  const notices = await readFile(path.join(target, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  assert(notices.includes('TeXPane third-party notices'), 'Missing third-party notices header');
  assert(notices.includes('pdfjs-dist'), 'Third-party notices must cover PDF.js');
  for (const built of runtimeFiles) {
    await sameBytes(path.join(target, built), path.join(baseRoot, 'vscode', built), built);
  }
  return manifest;
}

function xmlAttribute(xml, name) {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(xml);
  return match?.[1];
}

export async function verifyVsixLayout(dir, { baseRoot = root, expectedVersion, stageDir } = {}) {
  const target = path.resolve(dir);
  const { files: found, dirs } = await walk(target);
  const expected = [...vsixRootEntries, ...vsixExtensionFiles()].sort();
  assert(
    JSON.stringify(found.sort()) === JSON.stringify(expected),
    'VSIX archive entries do not match the allowlist: ' + found.join(', ')
  );
  assert(
    JSON.stringify(dirs) === JSON.stringify(expectedDirectories(expected)),
    'VSIX archive folders do not match the allowlist: ' + dirs.join(', ')
  );
  for (const entry of found) {
    assert(
      !entry.includes('\\') && !entry.startsWith('/') && !entry.split('/').includes('..'),
      'Unsafe VSIX path: ' + entry
    );
    const stat = await lstat(path.join(target, entry));
    assert(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'Invalid or empty VSIX entry: ' + entry);
  }
  const manifest = await verifyVscodeManifest(await readJson(path.join(target, 'extension', 'package.json')), {
    baseRoot
  });
  // Verify the packaged catalogs themselves, not only the working tree copies.
  verifyVscodeNlsFiles(
    manifest,
    await readJson(path.join(target, 'extension', 'package.nls.json')),
    await readJson(path.join(target, 'extension', 'package.nls.zh-cn.json'))
  );
  await verifyVscodeNls(baseRoot);
  if (expectedVersion !== undefined) {
    assert(manifest.version === expectedVersion, 'VSIX manifest version differs from the release version');
  }
  const vsixManifest = await readFile(path.join(target, 'extension.vsixmanifest'), 'utf8');
  const identity = /<Identity\b[^>]*\/>/.exec(vsixManifest)?.[0] ?? '';
  assert(xmlAttribute(identity, 'Id') === extensionName, 'Invalid VSIX identity ID');
  assert(xmlAttribute(identity, 'Publisher') === publisher, 'Invalid VSIX identity publisher');
  assert(xmlAttribute(identity, 'Version') === manifest.version, 'Invalid VSIX identity version');
  assert(xmlAttribute(identity, 'Language') === 'en-US', 'Invalid VSIX identity language');
  assert(
    new RegExp(
      `<Property Id="Microsoft\\.VisualStudio\\.Code\\.Engine" Value="\\^${manifest.engines.vscode.slice(1).replaceAll('.', '\\.')}" />`
    ).test(vsixManifest),
    'VSIX manifest engine differs from package.json'
  );
  assert(
    /<Property Id="Microsoft\.VisualStudio\.Code\.ExtensionKind" Value="workspace" \/>/.test(vsixManifest),
    'VSIX manifest must declare workspace extension kind'
  );
  assert(
    /<Property Id="Microsoft\.VisualStudio\.Code\.ExecutesCode" Value="true" \/>/.test(vsixManifest),
    'VSIX manifest must mark the extension as executing code'
  );
  const description = /<Description[^>]*>([\s\S]*?)<\/Description>/.exec(vsixManifest)?.[1] ?? '';
  assert(description.trim() && !description.includes('%'), 'VSIX manifest description is missing or unresolved');
  const contentTypes = await readFile(path.join(target, '[Content_Types].xml'), 'utf8');
  assert(
    contentTypes.includes('<Types ') && contentTypes.includes('Extension=".json"'),
    'Invalid VSIX content types'
  );

  const extracted = path.join(target, 'extension');
  const notices = await readFile(path.join(extracted, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  assert(notices.includes('TeXPane third-party notices'), 'Missing VSIX third-party notices header');
  assert(notices.includes('pdfjs-dist'), 'VSIX third-party notices must cover PDF.js');
  for (const [asset, name] of [
    ['Details', 'readme.md'],
    ['Changelog', 'changelog.md']
  ]) {
    assert(
      vsixManifest.includes(
        'Type="Microsoft.VisualStudio.Services.Content.' + asset + '" Path="extension/' + name + '"'
      ),
      'Missing VSIX ' + asset + ' asset'
    );
    assert((await readFile(path.join(extracted, name), 'utf8')).trim(), 'Empty VSIX ' + name);
  }
  await sameBytes(path.join(extracted, 'LICENSE.txt'), path.join(baseRoot, 'LICENSE'), 'VSIX LICENSE');
  for (const file of svgFiles)
    await sameBytes(path.join(extracted, file), path.join(baseRoot, 'vscode', file), 'VSIX ' + file);
  await sameBytes(path.join(extracted, 'icon.png'), path.join(baseRoot, 'plugin', 'icon.png'), 'VSIX icon');

  // Check the installed data against PDF.js even when verifying a downloaded VSIX without a stage.
  assert(
    (await readFile(path.join(extracted, 'dist/pdf-assets.js'), 'utf8')) === (await pdfAssetsScript(baseRoot)),
    'VSIX offline assets differ from the PDF.js CMaps and standard fonts'
  );
  if (stageDir) {
    for (const file of files) {
      if (file.endsWith('.md')) continue; // vsce rewrites Markdown links.
      const entry = `extension/${vsceRenames[file] ?? file}`;
      await sameBytes(path.join(target, entry), path.join(stageDir, file), 'VSIX ' + entry);
    }
  }
  return manifest;
}

export async function verifyVsixArchive(archive, { baseRoot = root, stageDir, expectedVersion } = {}) {
  const listing = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' });
  const entries = listing.trimEnd().split(/\r?\n/).sort();
  const expected = [...vsixRootEntries, ...vsixExtensionFiles()].sort();
  assert(
    JSON.stringify(entries) === JSON.stringify(expected),
    'VSIX entries must match the allowlist without duplicates'
  );
  const unpacked = await mkdtemp(path.join(tmpdir(), 'texpane-vsix-check-'));
  try {
    execFileSync('unzip', ['-q', archive, '-d', unpacked], { stdio: 'ignore' });
    return await verifyVsixLayout(unpacked, { baseRoot, stageDir, expectedVersion });
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
}

async function requireRegular(file) {
  const stat = await lstat(file).catch(() => null);
  assert(stat?.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'Missing or invalid VSIX input: ' + file);
}

export async function stageVscode({ baseRoot = root, stageDir } = {}) {
  const stage = path.resolve(stageDir ?? path.join(baseRoot, 'dist', 'vscode-stage'));
  const source = {
    'package.json': path.join(baseRoot, 'vscode', 'package.json'),
    'package.nls.json': path.join(baseRoot, 'vscode', 'package.nls.json'),
    'package.nls.zh-cn.json': path.join(baseRoot, 'vscode', 'package.nls.zh-cn.json'),
    'README.md': path.join(baseRoot, 'vscode', 'README.md'),
    'CHANGELOG.md': path.join(baseRoot, 'vscode', 'CHANGELOG.md'),
    LICENSE: path.join(baseRoot, 'LICENSE'),
    'THIRD_PARTY_NOTICES.txt': path.join(baseRoot, 'vscode', 'dist', 'THIRD_PARTY_NOTICES.txt'),
    'icon.png': path.join(baseRoot, 'plugin', 'icon.png'),
    ...Object.fromEntries([...svgFiles, ...runtimeFiles].map(file => [file, path.join(baseRoot, 'vscode', file)]))
  };
  const manifest = await readJson(source['package.json']);
  await verifyVscodeManifest(manifest, { baseRoot });
  await verifyVscodeNls(baseRoot);
  for (const file of files) await requireRegular(source[file]);
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  for (const file of files) {
    const target = path.join(stage, file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(source[file], target);
    // copyFile keeps the source mode, which follows the builder's umask. Pin modes so
    // the archive's external attributes never depend on the machine or umask.
    await chmod(target, 0o644);
  }
  const subdirs = [...new Set(files.map(file => path.dirname(file)).filter(dir => dir !== '.'))];
  for (const dir of [stage, ...subdirs.map(dir => path.join(stage, dir))]) {
    await chmod(dir, 0o755);
  }
  await verifyVscodeLayout(stage, { baseRoot });
  return manifest;
}
