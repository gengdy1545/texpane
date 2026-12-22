// plugin/src/worker.ts
import fs11 from "node:fs";
import os from "node:os";
import path13 from "node:path";

// packages/core/src/types.ts
var ENGINES = ["pdflatex", "xelatex", "lualatex"];
var COMPILE_MODES = ["on-save", "auto", "manual"];

// packages/core/src/paths.ts
import crypto from "node:crypto";
import fsSync2 from "node:fs";
import fs2 from "node:fs/promises";
import path2 from "node:path";

// packages/core/src/root-identity.ts
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
function isStrictlyInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}
function classifyReplacement(rootReal, anchorRoot, real) {
  if (real === null) {
    return { code: "symlink", message: "The project root was replaced by a symbolic link." };
  }
  const anchor = anchorRoot ?? rootReal;
  if (!isStrictlyInside(anchor, real)) {
    return {
      code: "outside_project",
      message: anchorRoot ? "The project root was replaced by a symbolic link outside the workspace." : "The project root was replaced by a symbolic link outside the project."
    };
  }
  return { code: "symlink", message: "The project root was replaced by a symbolic link." };
}
async function checkRootIdentity(rootReal, anchorRoot) {
  let stat4;
  try {
    stat4 = await fs.lstat(rootReal);
  } catch {
    return { code: "not_found", message: "Project directory does not exist or cannot be accessed." };
  }
  if (stat4.isSymbolicLink()) {
    let real2;
    try {
      real2 = await fs.realpath(rootReal);
    } catch {
      real2 = null;
    }
    return classifyReplacement(rootReal, anchorRoot, real2);
  }
  if (!stat4.isDirectory()) {
    return { code: "not_allowed", message: "Project root is not a directory." };
  }
  let real;
  try {
    real = await fs.realpath(rootReal);
  } catch {
    return { code: "not_found", message: "Project directory does not exist or cannot be accessed." };
  }
  if (real !== rootReal) return classifyReplacement(rootReal, anchorRoot, real);
  return null;
}
function checkRootIdentitySync(rootReal, anchorRoot) {
  let stat4;
  try {
    stat4 = fsSync.lstatSync(rootReal);
  } catch {
    return { code: "not_found", message: "Project directory does not exist or cannot be accessed." };
  }
  if (stat4.isSymbolicLink()) {
    let real2;
    try {
      real2 = fsSync.realpathSync(rootReal);
    } catch {
      real2 = null;
    }
    return classifyReplacement(rootReal, anchorRoot, real2);
  }
  if (!stat4.isDirectory()) {
    return { code: "not_allowed", message: "Project root is not a directory." };
  }
  let real;
  try {
    real = fsSync.realpathSync(rootReal);
  } catch {
    return { code: "not_found", message: "Project directory does not exist or cannot be accessed." };
  }
  if (real !== rootReal) return classifyReplacement(rootReal, anchorRoot, real);
  return null;
}

// packages/core/src/safe-paths.ts
var MAX_SEGMENT_BYTES = 255;
var MAX_RELATIVE_PATH_LENGTH = 1024;
var MAX_RELATIVE_PATH_DEPTH = 64;
function isSafePathSegment(segment) {
  if (!segment || segment === "." || segment === "..") return false;
  if (segment.includes("/") || segment.includes("\\")) return false;
  for (let i = 0; i < segment.length; i++) {
    const code = segment.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return Buffer.byteLength(segment, "utf8") <= MAX_SEGMENT_BYTES;
}
function isSafeRelativePath(rel) {
  if (!rel || rel.length > MAX_RELATIVE_PATH_LENGTH) return false;
  const segments = rel.split("/");
  if (segments.length > MAX_RELATIVE_PATH_DEPTH) return false;
  return segments.every(isSafePathSegment);
}

// packages/core/src/paths.ts
var ALLOWED_SOURCE_EXTENSIONS = [".tex", ".bib", ".sty", ".cls", ".bst"];
var ALLOWED_ASSET_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".pdf",
  ".eps",
  ".svg",
  ".gif",
  ".bmp",
  ".webp"
];
var BUILD_ARTIFACT_RE = /^(.*\.)?(aux|log|fls|fdb_latexmk|synctex(\.gz)?|out|toc|bbl|blg|run\.xml|bcf|nav|snm|vrb|xdv|dvi|latexmk)$/i;
var FORBIDDEN_SEGMENTS = /* @__PURE__ */ new Set(["private", "docs", "node_modules", "secrets", "credentials"]);
var SECRET_BASENAME_RE = /^(id_(rsa|dsa|ecdsa|ed25519)(\.pub)?(\.[A-Za-z0-9_-]+)?|.*\.(pem|key|p12|pfx|kdbx|secret|credentials?))$/i;
var PathError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "PathError";
    this.code = code;
  }
};
function toPosix(p) {
  return p.split(path2.sep).join("/");
}
function isForbiddenSegment(segment) {
  if (!segment) return true;
  if (segment.startsWith(".")) return true;
  if (FORBIDDEN_SEGMENTS.has(segment.toLowerCase())) return true;
  return false;
}
function hasGitMarker(absDir) {
  try {
    fsSync2.lstatSync(path2.join(absDir, ".git"));
    return true;
  } catch {
    return false;
  }
}
function isNestedRepositoryPath(rootReal, rel) {
  const segments = rel.split("/").filter((s) => s.length > 0);
  let current = rootReal;
  for (let i = 0; i < segments.length - 1; i++) {
    current = path2.join(current, segments[i] ?? "");
    if (hasGitMarker(current)) return true;
  }
  return false;
}
function isBuildArtifactName(name) {
  return BUILD_ARTIFACT_RE.test(name);
}
function hasAllowedAssetExtension(rel, extensions = ALLOWED_ASSET_EXTENSIONS) {
  const lower = rel.toLowerCase();
  return extensions.some((ext) => lower.endsWith(ext));
}
function isForbiddenRelativePath(rel) {
  const segments = rel.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) return true;
  if (segments.some(isForbiddenSegment)) return true;
  const base = segments[segments.length - 1] ?? "";
  return SECRET_BASENAME_RE.test(base);
}
function normalizeRelativePath(input) {
  if (typeof input !== "string") {
    throw new PathError("invalid_path", "path must be a string");
  }
  if (input.length === 0 || input.length > 1024) {
    throw new PathError("invalid_path", "path is empty or too long");
  }
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) {
      throw new PathError("invalid_path", "path contains control characters");
    }
  }
  if (input.includes("\\")) {
    throw new PathError("invalid_path", "backslashes are not allowed in project paths");
  }
  if (input.startsWith("/") || /^[A-Za-z]:/.test(input)) {
    throw new PathError("invalid_path", "absolute paths are not allowed");
  }
  const rawSegments = input.split("/");
  const segments = [];
  for (const segment of rawSegments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      throw new PathError("invalid_path", "parent directory segments are not allowed");
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    throw new PathError("invalid_path", "path has no file name");
  }
  return segments.join("/");
}
function hasAllowedExtension(rel, extensions = ALLOWED_SOURCE_EXTENSIONS) {
  const lower = rel.toLowerCase();
  return extensions.some((ext) => lower.endsWith(ext));
}
function isInsideRoot(rootReal, candidateAbs) {
  const rel = path2.relative(rootReal, candidateAbs);
  return rel !== "" && !rel.startsWith("..") && !path2.isAbsolute(rel);
}
function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}
function projectIdFor(rootReal) {
  return sha256Hex(rootReal).slice(0, 16);
}
async function canonicalRoot(root, pinRoot = false) {
  if (pinRoot) {
    const failure = await checkRootIdentity(root, null);
    if (failure) throw new PathError(failure.code, failure.message);
    return root;
  }
  try {
    return await fs2.realpath(root);
  } catch {
    return path2.resolve(root);
  }
}
async function canonicalizePath(input) {
  let current = path2.resolve(input);
  const tail = [];
  for (; ; ) {
    try {
      return path2.join(await fs2.realpath(current), ...tail);
    } catch (error) {
      if (error.code !== "ENOENT" || path2.dirname(current) === current) throw error;
      const entry = await fs2.lstat(current).catch((err) => {
        if (err.code !== "ENOENT") throw err;
        return null;
      });
      if (entry) throw error;
      tail.unshift(path2.basename(current));
      current = path2.dirname(current);
    }
  }
}
async function resolveAllowedProjectPath(root, relInput, options = {}) {
  const { extensions = ALLOWED_SOURCE_EXTENSIONS, allowAnyExtension = false, pinRoot = false } = options;
  const rootReal = await canonicalRoot(root, pinRoot);
  let rel;
  try {
    rel = normalizeRelativePath(relInput);
  } catch (err) {
    throw err instanceof PathError ? err : new PathError("invalid_path", String(err));
  }
  if (isForbiddenRelativePath(rel)) {
    throw new PathError("forbidden_path", "path is not accessible");
  }
  if (isNestedRepositoryPath(rootReal, rel)) {
    throw new PathError("forbidden_path", "path is inside a nested repository and is not accessible");
  }
  if (!allowAnyExtension && !hasAllowedExtension(rel, extensions)) {
    throw new PathError("not_allowed", "file type is not allowed");
  }
  const candidate = path2.resolve(rootReal, ...rel.split("/"));
  if (!isInsideRoot(rootReal, candidate)) {
    throw new PathError("outside_project", "path escapes the project root");
  }
  let stat4;
  try {
    stat4 = await fs2.lstat(candidate);
  } catch {
    throw new PathError("not_found", "file not found");
  }
  if (stat4.isDirectory()) {
    throw new PathError("not_allowed", "path is a directory");
  }
  let real;
  try {
    real = await fs2.realpath(candidate);
  } catch {
    throw new PathError("not_found", "file not found");
  }
  if (!isInsideRoot(rootReal, real)) {
    throw new PathError("outside_project", "symbolic link escapes the project root");
  }
  const realRel = toPosix(path2.relative(rootReal, real));
  if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(rootReal, realRel)) {
    throw new PathError("forbidden_path", "path is not accessible");
  }
  if (!allowAnyExtension && !hasAllowedExtension(realRel, extensions)) {
    throw new PathError("not_allowed", "file type is not allowed");
  }
  return { abs: real, rel: realRel, requestedRel: rel };
}
async function resolveToolReportedPathInternal(root, reported, options = {}) {
  if (typeof reported !== "string" || reported.length === 0 || reported.includes("\0")) return null;
  const extensions = options.extensions ?? ALLOWED_SOURCE_EXTENSIONS;
  try {
    let rootReal;
    try {
      rootReal = await canonicalRoot(root, options.pinRoot ?? false);
    } catch {
      return null;
    }
    const absInput = path2.isAbsolute(reported) ? path2.normalize(reported) : path2.resolve(rootReal, reported);
    const real = await canonicalizePath(absInput);
    if (!isInsideRoot(rootReal, real)) return null;
    const rel = toPosix(path2.relative(rootReal, real));
    if (isForbiddenRelativePath(rel) || isNestedRepositoryPath(rootReal, rel)) return null;
    if (!hasAllowedExtension(rel, extensions)) return null;
    return { abs: real, rel, requestedRel: rel };
  } catch {
    return null;
  }
}
function resolveToolReportedPath(root, reported, options = {}) {
  return resolveToolReportedPathInternal(root, reported, options);
}
async function walkProjectFiles(rootRealInput, options = {}) {
  const rootReal = await canonicalRoot(rootRealInput, options.pinRoot ?? false);
  const files = [];
  const dirs = [];
  const maxFiles = 5e3;
  const maxDepth = 24;
  async function visit(relDir, depth) {
    if (depth > maxDepth) return;
    const absDir = relDir ? path2.join(rootReal, ...relDir.split("/")) : rootReal;
    let entries;
    try {
      entries = await fs2.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (!isSafePathSegment(entry.name)) continue;
      if (isForbiddenSegment(entry.name)) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (isForbiddenRelativePath(rel)) continue;
      const abs = path2.join(absDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (hasGitMarker(abs)) continue;
        dirs.push(rel);
        await visit(rel, depth + 1);
      } else if (entry.isFile()) {
        if (!hasAllowedExtension(rel)) continue;
        if (SECRET_BASENAME_RE.test(entry.name)) continue;
        try {
          const real = await fs2.realpath(abs);
          if (!isInsideRoot(rootReal, real)) continue;
        } catch {
          continue;
        }
        files.push(rel);
      }
    }
  }
  await visit("", 0);
  files.sort((a, b) => a.localeCompare(b));
  dirs.sort((a, b) => a.localeCompare(b));
  const usefulDirs = dirs.filter((dir) => files.some((f) => f.startsWith(`${dir}/`)));
  return { files, dirs: usefulDirs };
}
function buildFileTree(files, dirs) {
  const rootChildren = [];
  const dirMap = /* @__PURE__ */ new Map();
  function ensureDir(dirRel) {
    const existing = dirMap.get(dirRel);
    if (existing) return existing;
    const parts = dirRel.split("/");
    const name = parts[parts.length - 1] ?? dirRel;
    const node = { name, path: dirRel, type: "dir", children: [] };
    dirMap.set(dirRel, node);
    if (parts.length === 1) {
      rootChildren.push(node);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join("/"));
      parent.children?.push(node);
    }
    return node;
  }
  for (const d of dirs) {
    if (d.split("/").some(isForbiddenSegment)) continue;
    ensureDir(d);
  }
  for (const f of files) {
    const parts = f.split("/");
    const name = parts[parts.length - 1] ?? f;
    const node = { name, path: f, type: "file" };
    if (parts.length === 1) {
      rootChildren.push(node);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join("/"));
      parent.children?.push(node);
    }
  }
  function sortNodes(nodes) {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.children) {
        n.children = n.children.filter((c) => c.type === "file" || c.children && c.children.length > 0);
        sortNodes(n.children);
      }
    }
  }
  rootChildren.sort((a, b) => {
    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const n of rootChildren) {
    if (n.children) {
      n.children = n.children.filter((c) => c.type === "file" || c.children && c.children.length > 0);
      sortNodes(n.children);
    }
  }
  const finalize = (nodes) => nodes.map((n) => {
    if (n.type === "dir") {
      return { name: n.name, path: n.path, type: "dir", children: finalize(n.children ?? []) };
    }
    return { name: n.name, path: n.path, type: "file" };
  });
  return finalize(rootChildren);
}

// packages/core/src/errors.ts
var ProjectError = class extends Error {
  code;
  details;
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ProjectError";
    this.code = code;
    this.details = details;
  }
};

// packages/core/src/config-store.ts
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import fs3 from "node:fs/promises";
import path3 from "node:path";
var DEFAULT_PROJECT_CONFIG = {
  main: null,
  engine: "pdflatex",
  compileMode: "on-save",
  trusted: false
};
function isEngine(value) {
  return typeof value === "string" && ENGINES.includes(value);
}
function isCompileMode(value) {
  return typeof value === "string" && COMPILE_MODES.includes(value);
}
function sanitizeStoredConfig(raw) {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw;
  const out = {};
  if (obj.main === null) out.main = null;
  else if (typeof obj.main === "string") {
    try {
      const rel = normalizeRelativePath(obj.main);
      if (hasAllowedExtension(rel, [".tex"]) && !isForbiddenRelativePath(rel)) out.main = rel;
    } catch {
    }
  }
  if (isEngine(obj.engine)) out.engine = obj.engine;
  if (isCompileMode(obj.compileMode)) out.compileMode = obj.compileMode;
  if (typeof obj.trusted === "boolean") out.trusted = obj.trusted;
  return out;
}
function applyConfigPatch(current, patch) {
  const next = { ...current };
  if ("main" in patch) {
    if (patch.main === null || patch.main === void 0) {
      next.main = null;
    } else {
      if (typeof patch.main !== "string") throw new PathError("invalid_path", "main must be a string or null");
      const rel = normalizeRelativePath(patch.main);
      if (!hasAllowedExtension(rel, [".tex"]) || isForbiddenRelativePath(rel)) {
        throw new PathError("not_allowed", "main file must be an allowed .tex file inside the project");
      }
      next.main = rel;
    }
  }
  if ("engine" in patch) {
    if (!isEngine(patch.engine)) throw new PathError("not_allowed", "unsupported engine");
    next.engine = patch.engine;
  }
  if ("compileMode" in patch) {
    if (!isCompileMode(patch.compileMode)) throw new PathError("not_allowed", "unsupported compile mode");
    next.compileMode = patch.compileMode;
  }
  if ("trusted" in patch) {
    if (typeof patch.trusted !== "boolean") throw new PathError("not_allowed", "trusted must be a boolean");
    next.trusted = patch.trusted;
  }
  return next;
}
function configFilePath(stateDir2, rootReal) {
  return path3.join(stateDir2, "projects", projectIdFor(rootReal), "config.json");
}
var FileProjectConfigStore = class {
  stateDir;
  constructor(stateDir2) {
    this.stateDir = stateDir2;
  }
  async load(rootReal) {
    try {
      const raw = await fs3.readFile(configFilePath(this.stateDir, rootReal), "utf8");
      return sanitizeStoredConfig(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  async withLock(rootReal, update) {
    const lock = configFilePath(this.stateDir, rootReal) + ".lock";
    await fs3.mkdir(path3.dirname(lock), { recursive: true });
    const deadline = Date.now() + 5e3;
    for (; ; ) {
      try {
        await fs3.mkdir(lock);
        break;
      } catch (err) {
        if (err.code !== "EEXIST" || Date.now() >= deadline) throw err;
        const stat4 = await fs3.stat(lock).catch(() => null);
        if (stat4 && Date.now() - stat4.mtimeMs > 6e4) await fs3.rmdir(lock).catch(() => void 0);
        await delay(15);
      }
    }
    try {
      return await update();
    } finally {
      await fs3.rmdir(lock);
    }
  }
  async save(rootReal, config) {
    const file = configFilePath(this.stateDir, rootReal);
    await fs3.mkdir(path3.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs3.writeFile(tmp, `${JSON.stringify(config, null, 2)}
`, {
        encoding: "utf8",
        mode: 384,
        flag: "wx"
      });
      await fs3.rename(tmp, file);
    } finally {
      await fs3.rm(tmp, { force: true }).catch(() => void 0);
    }
  }
};
async function patchStoredConfig(store, root, patch, expectedMain) {
  const update = async () => {
    const current = { ...DEFAULT_PROJECT_CONFIG, ...await store.load(root) };
    if (expectedMain !== void 0 && current.main !== expectedMain) return current;
    const next = applyConfigPatch(current, patch);
    await store.save(root, next);
    return next;
  };
  return store instanceof FileProjectConfigStore ? store.withLock(root, update) : update();
}

// packages/core/src/outline.ts
var SECTION_LEVELS = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5
};
var OUTLINE_COMMAND = /\\(part|chapter|section|subsection|subsubsection|paragraph|input|include)\b\*?\s*(?:\[[^\]]*\]\s*)?\{/g;
var MAX_EVENTS = 4096;
var MAX_TITLE_LENGTH = 512;
function stripTexComment(line) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "%") {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && line[j] === "\\"; j--) backslashes++;
      if (backslashes % 2 === 0) return line.slice(0, i);
    }
  }
  return line;
}
function extractBraceGroup(text, openIndex) {
  if (text[openIndex] !== "{") return null;
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return { content: text.slice(openIndex + 1, i), endIndex: i };
    }
  }
  return null;
}
function cleanOutlineTitle(raw) {
  let title = raw.replace(/\\label\s*\{[^{}]*\}/g, "").replace(/\\(?:protect|bfseries|itshape|sffamily|rmfamily|normalfont)\b/g, "").replace(/\\texorpdfstring\s*\{([^{}]*)\}\s*\{[^{}]*\}/g, "$1").replace(/[~]/g, " ").replace(/\s+/g, " ").trim();
  if (title.startsWith("{") && title.endsWith("}")) title = title.slice(1, -1).trim();
  return title || "(Untitled section)";
}
function extractOutlineEvents(content) {
  const lines = content.split(/\r?\n/).map(stripTexComment);
  const events = [];
  for (let i = 0; i < lines.length && events.length < MAX_EVENTS; i++) {
    let line = lines[i] ?? "";
    OUTLINE_COMMAND.lastIndex = 0;
    let match;
    while (events.length < MAX_EVENTS && (match = OUTLINE_COMMAND.exec(line))) {
      const name = match[1];
      const start = OUTLINE_COMMAND.lastIndex - 1;
      let end = i;
      let group = extractBraceGroup(line, start);
      while (!group && end < i + 4 && end + 1 < lines.length) {
        line += " " + lines[++end];
        group = extractBraceGroup(line, start);
      }
      if (!group) break;
      if (name === "input" || name === "include") {
        const target = group.content.trim();
        if (target && target.length <= 512 && !/[\\#]/.test(target)) {
          events.push({ kind: "include", target });
        }
      } else {
        events.push({
          kind: "section",
          level: SECTION_LEVELS[name],
          title: cleanOutlineTitle(group.content).slice(0, MAX_TITLE_LENGTH),
          line: i + 1
        });
      }
      if (end === i) {
        OUTLINE_COMMAND.lastIndex = group.endIndex + 1;
      } else {
        i = end;
        const last = lines[i] ?? "";
        OUTLINE_COMMAND.lastIndex = group.endIndex + 1 - (line.length - last.length);
        line = last;
      }
    }
  }
  return events;
}
function scoreMainCandidate(rel, content) {
  const visible = content.split(/\r?\n/).map(stripTexComment).join("\n");
  const hasDocumentClass = /\\documentclass\b/.test(visible);
  if (!hasDocumentClass) return -1;
  let score = 50;
  if (/\\begin\s*\{document\}/.test(visible)) score += 30;
  const base = (rel.split("/").pop() ?? "").toLowerCase();
  if (base === "main.tex") score += 40;
  else if (base === "paper.tex" || base === "article.tex" || base === "thesis.tex") score += 25;
  if (!rel.includes("/")) score += 10;
  const includes = (visible.match(/\\(?:input|include)\s*\{/g) ?? []).length;
  score += Math.min(10, includes * 2);
  if (rel.includes("sections/") || rel.includes("chapters/")) score -= 15;
  return score;
}
function extractDocumentTitle(content) {
  const match = /\\title\s*(?:\[[^\]]*\])?\s*\{/.exec(content);
  if (!match) return null;
  const group = extractBraceGroup(content, match.index + match[0].length - 1);
  if (!group) return null;
  return cleanOutlineTitle(group.content).slice(0, MAX_TITLE_LENGTH);
}

// packages/core/src/texlog.ts
var FILE_LINE_RE = /^(.+?\.(?:tex|sty|cls|bib|bst|ltx|aux)):(\d+):\s*(.*)$/i;
var LATEX_WARNING_RE = /^(?:LaTeX|Package\s+\S+|Class\s+\S+|LaTeX\s+Font)\s+Warning:\s+(.*)$/;
var BANG_ERROR_RE = /^!\s*(.*)$/;
function normalizeMessage(message) {
  return message.replace(/\s+/g, " ").trim();
}
function extractLineFromWarning(message) {
  const match = /(?:on input line|at line|input line)\s+(\d+)/i.exec(message);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function shouldIgnoreMessage(message) {
  const lower = message.toLowerCase();
  if (lower.includes("shell escape feature is not enabled")) return true;
  if (lower.startsWith("==> fatal error occurred")) return true;
  if (lower.startsWith("emergency stop")) return true;
  if (lower.startsWith("latexmk:")) return true;
  return false;
}
function parseLatexLog(logText) {
  const rawLines = logText.replace(/\r\n?/g, "\n").split("\n");
  const lines = [];
  for (let i = 0; i < rawLines.length; i++) {
    let current = rawLines[i] ?? "";
    if (LATEX_WARNING_RE.test(current) && !/[.!?)]\s*$/.test(current)) {
      let guard = 0;
      while (i + 1 < rawLines.length && guard < 5 && !/^\s*(?:LaTeX|Package|Class|LaTeX Font|Overfull|Underfull|!)\b/.test(rawLines[i + 1] ?? "") && !/^[^\s]/.test(rawLines[i + 1] ?? "") && (rawLines[i + 1] ?? "").trim().length > 0) {
        i++;
        current = `${current}${rawLines[i] ?? ""}`;
        guard++;
      }
    } else if (LATEX_WARNING_RE.test(current) && !/line\s+\d+/i.test(current)) {
      if (i + 1 < rawLines.length && /^(?:put line|line|input line)\b/i.test(rawLines[i + 1] ?? "")) {
        i++;
        current = `${current}${rawLines[i] ?? ""}`;
      }
    }
    lines.push(current);
  }
  const diagnostics = [];
  let currentTexFile = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    const openMatch = /^\(([^\s()]+\.(?:tex|ltx))\b/.exec(trimmed);
    if (openMatch?.[1]) {
      currentTexFile = openMatch[1];
    }
    const fileLineMatch = FILE_LINE_RE.exec(trimmed);
    if (fileLineMatch && !trimmed.startsWith("Latexmk:")) {
      const rawFile = (fileLineMatch[1] ?? "").replace(/^\.\//, "");
      const lineNo = Number(fileLineMatch[2]);
      const message = normalizeMessage(fileLineMatch[3] ?? "");
      if (!message || shouldIgnoreMessage(message)) {
      } else {
        const isWarning = /warning:/i.test(message);
        let finalMessage = message;
        if (!isWarning) {
          for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
            const ctx = /^l\.(\d+)\s*(.*)$/.exec(lines[j] ?? "");
            if (ctx?.[2] && ctx[2].trim()) {
              finalMessage = `${message}\uFF08l.${ctx[1]}: ${ctx[2].trim().slice(0, 120)}\uFF09`;
              break;
            }
          }
        }
        diagnostics.push({
          severity: isWarning ? "warning" : "error",
          message: finalMessage,
          file: rawFile || currentTexFile,
          line: Number.isFinite(lineNo) && lineNo > 0 ? lineNo : null,
          column: null,
          source: "latex"
        });
      }
      continue;
    }
    const warningMatch = LATEX_WARNING_RE.exec(trimmed);
    if (warningMatch?.[1]) {
      const message = normalizeMessage(warningMatch[1]);
      if (shouldIgnoreMessage(message)) continue;
      diagnostics.push({
        severity: "warning",
        message,
        file: currentTexFile,
        line: extractLineFromWarning(message),
        column: null,
        source: "latex"
      });
      continue;
    }
    const bangMatch = BANG_ERROR_RE.exec(trimmed);
    if (bangMatch?.[1]) {
      const message = normalizeMessage(bangMatch[1]);
      if (shouldIgnoreMessage(message)) continue;
      let lineNo = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        const ctx = /^l\.(\d+)\s*(.*)$/.exec(lines[j] ?? "");
        if (ctx?.[1]) {
          lineNo = Number(ctx[1]);
          break;
        }
      }
      diagnostics.push({
        severity: "error",
        message,
        file: currentTexFile,
        line: Number.isFinite(lineNo) && (lineNo ?? 0) > 0 ? lineNo : null,
        column: null,
        source: "latex"
      });
      continue;
    }
  }
  const seen = /* @__PURE__ */ new Set();
  const unique = [];
  for (const d of diagnostics) {
    const key = `${d.severity}|${d.file ?? ""}|${d.line ?? ""}|${d.message}`;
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
    if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
    const fa = a.file ?? "";
    const fb = b.file ?? "";
    if (fa !== fb) return fa.localeCompare(fb);
    return (a.line ?? 0) - (b.line ?? 0);
  });
  return unique;
}
function summarizeFailure(logText, stdout, stderr, diagnostics) {
  const firstError = diagnostics.find((d) => d.severity === "error" && d.file?.toLowerCase().endsWith(".tex")) ?? diagnostics.find((d) => d.severity === "error");
  if (firstError) {
    const where = firstError.file ? `\uFF08${firstError.file}${firstError.line ? `:${firstError.line}` : ""}\uFF09` : "";
    return `${firstError.message}${where}`;
  }
  const combined = `${stderr}
${stdout}
${logText}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = combined.length - 1; i >= 0; i--) {
    const line = combined[i] ?? "";
    if (/error|fatal|failed|no such file/i.test(line) && !/did not complete making targets/i.test(line)) {
      return line.slice(0, 300);
    }
  }
  return combined.length > 0 ? (combined[combined.length - 1] ?? "").slice(0, 300) : "Compilation failed. Check the log.";
}

// packages/core/src/compile.ts
import { spawn } from "node:child_process";
import fs4 from "node:fs/promises";
import path4 from "node:path";
function engineLatexmkOption(engine) {
  switch (engine) {
    case "pdflatex":
      return "-pdf";
    case "xelatex":
      return "-xelatex";
    case "lualatex":
      return "-lualatex";
    default:
      throw new Error(`unsupported engine: ${String(engine)}`);
  }
}
function buildLatexmkArgs(options) {
  const { engine, mainFile, buildDir } = options;
  if (!mainFile || mainFile.startsWith("-") || /[\r\n\0]/.test(mainFile)) {
    throw new Error("invalid main file for compilation");
  }
  if (!buildDir || buildDir.includes("\0")) {
    throw new Error("invalid build directory");
  }
  return [
    "-norc",
    "-interaction=nonstopmode",
    "-halt-on-error",
    "-file-line-error",
    "-synctex=1",
    "-no-shell-escape",
    `-outdir=${buildDir}`,
    engineLatexmkOption(engine),
    mainFile
  ];
}
async function findExecutable(name, envPath = process.env.PATH ?? "", platform = process.platform) {
  if (!/^[A-Za-z0-9._+-]+$/.test(name)) return null;
  const dirs = envPath.split(platform === "win32" ? ";" : ":").filter(Boolean);
  const executable = platform === "win32" && !name.toLowerCase().endsWith(".exe") ? name + ".exe" : name;
  for (const dir of dirs) {
    const candidate = path4.join(dir, executable);
    try {
      const stat4 = await fs4.stat(candidate);
      if (!stat4.isFile()) continue;
      await fs4.access(candidate, fs4.constants.X_OK);
      return candidate;
    } catch {
    }
  }
  return null;
}
var MAX_CAPTURE = 512 * 1024;
function appendCapped(current, chunk) {
  const next = current + chunk;
  return next.length > MAX_CAPTURE ? next.slice(next.length - MAX_CAPTURE) : next;
}
async function runLatexmkCompile(options) {
  const { projectRoot, mainFileAbs, engine, buildDir, latexmkPath, signal, onOutput } = options;
  const base = path4.basename(mainFileAbs).replace(/\.tex$/i, "");
  const pdfPath = path4.join(buildDir, `${base}.pdf`);
  const synctexPath = path4.join(buildDir, `${base}.synctex.gz`);
  const args = buildLatexmkArgs({ engine, mainFile: mainFileAbs, buildDir });
  let stdout = "";
  let stderr = "";
  let stopped = false;
  let exitCode = null;
  let spawnError = null;
  await fs4.mkdir(buildDir, { recursive: true });
  await options.beforeSpawn?.();
  const env = {
    ...process.env,
    max_print_line: "10000",
    error_line: "254",
    half_error_line: "238",
    TEXPANE: "1",
    TEXINPUTS: process.env.TEXINPUTS ?? "",
    BIBINPUTS: process.env.BIBINPUTS ?? "",
    BSTINPUTS: process.env.BSTINPUTS ?? ""
  };
  delete env.SHELL_ESCAPE;
  try {
    await new Promise((resolve3) => {
      const child = spawn(latexmkPath, args, {
        cwd: projectRoot,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32"
      });
      let killTimer = null;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (killTimer) clearTimeout(killTimer);
        resolve3();
      };
      const killGroup = (sig) => {
        try {
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, sig);
          else child.kill(sig);
        } catch {
          try {
            child.kill(sig);
          } catch {
          }
        }
      };
      const requestStop = () => {
        if (stopped) return;
        stopped = true;
        killGroup("SIGTERM");
        killTimer = setTimeout(() => killGroup("SIGKILL"), 1500);
      };
      if (signal?.aborted) requestStop();
      else signal?.addEventListener("abort", requestStop, { once: true });
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (data) => {
        stdout = appendCapped(stdout, data);
        onOutput?.(data);
      });
      child.stderr?.on("data", (data) => {
        stderr = appendCapped(stderr, data);
        onOutput?.(data);
      });
      child.on("error", (err) => {
        spawnError = err.message;
        exitCode = null;
        finish();
      });
      child.on("close", (code) => {
        exitCode = code;
        signal?.removeEventListener("abort", requestStop);
        finish();
      });
    });
  } catch (err) {
    spawnError = err instanceof Error ? err.message : String(err);
  }
  let pdfExists;
  try {
    const stat4 = await fs4.stat(pdfPath);
    pdfExists = stat4.isFile() && stat4.size > 0;
  } catch {
    pdfExists = false;
  }
  const combined = `${stdout}
${stderr}`;
  let logText;
  try {
    const logFile = path4.join(buildDir, `${base}.log`);
    const fileLog = await fs4.readFile(logFile, "utf8");
    logText = `${fileLog}
${stderr}`;
  } catch {
    logText = combined;
  }
  const diagnostics = parseLatexLog(logText);
  const targets = /* @__PURE__ */ new Map();
  for (const diag of diagnostics) {
    const raw = diag.file;
    if (!raw) continue;
    if (!targets.has(raw)) {
      const resolved = await resolveToolReportedPath(projectRoot, raw);
      targets.set(raw, resolved?.rel ?? null);
    }
    diag.file = targets.get(raw) ?? null;
  }
  const ok = !stopped && exitCode === 0 && pdfExists;
  let errorSummary = null;
  if (!ok) {
    if (stopped) {
      errorSummary = "Compilation stopped.";
    } else if (spawnError) {
      errorSummary = `Could not start latexmk. ${spawnError}`;
    } else if (exitCode === 0 && !pdfExists) {
      errorSummary = "latexmk exited without creating a PDF.";
      diagnostics.unshift({
        severity: "error",
        message: errorSummary,
        file: null,
        line: null,
        column: null,
        source: "texpane"
      });
    } else {
      errorSummary = summarizeFailure(logText, stdout, stderr, diagnostics);
    }
  }
  return {
    ok,
    stopped,
    exitCode,
    diagnostics,
    errorSummary,
    stdout,
    stderr,
    logText,
    pdfPath,
    synctexPath,
    buildBase: base
  };
}

// packages/core/src/synctex.ts
import { execFile } from "node:child_process";
function execSynctex(synctexPath, args, options) {
  return new Promise((resolve3, reject) => {
    execFile(
      synctexPath,
      args,
      { cwd: options.cwd, timeout: options.timeoutMs ?? 1e4, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        const out = typeof stdout === "string" ? stdout : String(stdout ?? "");
        const err = typeof stderr === "string" ? stderr : String(stderr ?? "");
        if (out.includes("SyncTeX result begin")) {
          resolve3(out);
          return;
        }
        if (error && error.code === "ENOENT") {
          reject(new Error("SyncTeX is unavailable. Install the synctex executable and check PATH."));
          return;
        }
        if (error) {
          reject(new Error(`SyncTeX failed. ${err.trim() || error.message}`));
          return;
        }
        resolve3(out);
      }
    );
  });
}
function parseBlocks(output) {
  const blocks = [];
  let current = null;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "SyncTeX result begin") {
      current = {};
      continue;
    }
    if (line === "SyncTeX result end") {
      if (current) blocks.push(current);
      current = null;
      continue;
    }
    if (!current) continue;
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!(key in current)) current[key] = value;
    const lower = key.toLowerCase();
    if (key.length > 1 && !(lower in current) && lower !== key) current[lower] = value;
  }
  return blocks;
}
function toNumber(value) {
  if (value === void 0) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
async function synctexForward(synctexPath, pdfPath, fileAbs, line, column, options) {
  const output = await execSynctex(
    synctexPath,
    ["view", "-i", `${Math.trunc(line)}:${Math.trunc(column)}:${fileAbs}`, "-o", pdfPath],
    options
  );
  for (const block of parseBlocks(output)) {
    const page = toNumber(block.Page ?? block.page);
    const width = toNumber(block.W ?? block.width) ?? 0;
    const height = toNumber(block.H ?? block.height) ?? 0;
    const boxX = toNumber(block.h);
    const boxBottom = toNumber(block.v);
    const hasBox = boxX !== null && boxBottom !== null && width > 0 && height > 0;
    const x = hasBox ? boxX : toNumber(block.x);
    const y = hasBox ? boxBottom - height : toNumber(block.y);
    if (page === null || x === null || y === null) continue;
    if (page < 1 || x < -1e3 || y < -1e3) continue;
    return { page, x, y, width, height };
  }
  return null;
}
async function synctexReverse(synctexPath, pdfPath, page, x, y, options) {
  const output = await execSynctex(
    synctexPath,
    ["edit", "-o", `${Math.trunc(page)}:${x}:${y}:${pdfPath}`],
    options
  );
  const results = [];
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

// packages/core/src/word-count-types.ts
var wordCategories = [
  "body",
  "abstract",
  "title",
  "headings",
  "captions",
  "tables",
  "footnotes",
  "appendix",
  "citations",
  "references",
  "math"
];
function emptyStats() {
  return {
    words: Object.fromEntries(wordCategories.map((k) => [k, { en: 0, zh: 0 }])),
    inlineMath: 0,
    displayMath: 0,
    figures: 0,
    tables: 0
  };
}
function addStats(target, part) {
  for (const key of wordCategories) {
    target.words[key].en += part.words[key].en;
    target.words[key].zh += part.words[key].zh;
  }
  target.inlineMath += part.inlineMath;
  target.displayMath += part.displayMath;
  target.figures += part.figures;
  target.tables += part.tables;
}

// packages/core/src/word-count.ts
import fs5 from "node:fs/promises";
import path6 from "node:path";

// packages/core/src/tex-include.ts
import path5 from "node:path";
function resolveTexInclude(file, raw, has) {
  const target = raw.trim();
  if (!target || target.length > 512) return null;
  try {
    const name = normalizeRelativePath(target);
    const tex = name.toLowerCase().endsWith(".tex") ? name : name + ".tex";
    if (has(tex)) return tex;
    const nested = path5.posix.join(path5.posix.dirname(file), tex);
    return nested !== tex && has(nested) ? nested : null;
  } catch {
    return null;
  }
}

// packages/core/src/word-rules.ts
var HEADING_COMMANDS = /* @__PURE__ */ new Set([
  "part",
  "chapter",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "subparagraph"
]);
var ACCENT_LETTER_COMMANDS = /* @__PURE__ */ new Set(["c", "v", "u", "H", "k", "r", "b", "d", "t"]);
var TRANSPARENT_COMMANDS = /* @__PURE__ */ new Set([
  "textbf",
  "textit",
  "textsl",
  "textsc",
  "textrm",
  "textsf",
  "texttt",
  "textup",
  "textmd",
  "textnormal",
  "textsuperscript",
  "textsubscript",
  "text",
  "emph",
  "underline",
  "uline",
  "sout",
  "st",
  "xout",
  "mbox",
  "hbox",
  "vbox",
  "fbox",
  "bfseries",
  "itshape",
  "slshape",
  "scshape",
  "rmfamily",
  "sffamily",
  "ttfamily",
  "mdseries",
  "upshape",
  "normalfont",
  "selectfont",
  "tiny",
  "scriptsize",
  "footnotesize",
  "small",
  "normalsize",
  "large",
  "Large",
  "LARGE",
  "huge",
  "Huge",
  "em",
  "bf",
  "it",
  "sl",
  "sc",
  "tt",
  "rm",
  "sf",
  "up",
  "md",
  "relax",
  "protect",
  "noindent",
  "indent",
  "centering",
  "raggedright",
  "raggedleft",
  "hline",
  "toprule",
  "midrule",
  "bottomrule",
  "addlinespace",
  "arraybackslash",
  "leavevmode",
  "unskip",
  "ignorespaces",
  "ignorespacesafterend",
  "nobreakspace"
]);
var SPACING_COMMANDS = /* @__PURE__ */ new Set([
  "newline",
  "linebreak",
  "pagebreak",
  "nolinebreak",
  "nopagebreak",
  "clearpage",
  "cleardoublepage",
  "newpage",
  "par",
  "hfill",
  "vfill",
  "hrule",
  "vrule",
  "smallskip",
  "medskip",
  "bigskip",
  "smallbreak",
  "medbreak",
  "bigbreak",
  "strut",
  "mathstrut",
  "maketitle",
  "tableofcontents",
  "listoffigures",
  "listoftables",
  "printindex",
  "frontmatter",
  "mainmatter",
  "backmatter",
  "today",
  "quad",
  "qquad",
  "enspace",
  "thinspace",
  "negthinspace",
  "sloppy",
  "fussy",
  "flushbottom",
  "raggedbottom",
  "allowbreak",
  "break",
  "dots",
  "ldots",
  "cdots",
  "textellipsis",
  "textendash",
  "textemdash",
  "textbackslash",
  "copyright",
  "dag",
  "ddag",
  "S",
  "P",
  "LaTeXe"
]);
var WORD_COMMANDS = /* @__PURE__ */ new Set([
  "LaTeX",
  "TeX",
  "XeTeX",
  "XeLaTeX",
  "LuaTeX",
  "LuaLaTeX",
  "BibTeX",
  "AmS",
  "AmSTeX"
]);
var SKIP_ARGS = {
  documentclass: [1, 1],
  documentstyle: [1, 1],
  usepackage: [1, 1],
  RequirePackage: [1, 1],
  LoadClass: [1, 1],
  author: [1, 0],
  date: [1, 0],
  address: [1, 0],
  email: [1, 0],
  affiliation: [1, 0],
  institute: [1, 0],
  keywords: [1, 0],
  subject: [1, 0],
  publisher: [1, 0],
  geometry: [1, 1],
  newgeometry: [1, 0],
  restoregeometry: [0, 0],
  hypersetup: [1, 0],
  pagestyle: [1, 0],
  thispagestyle: [1, 0],
  pagenumbering: [1, 0],
  graphicspath: [1, 0],
  DeclareGraphicsExtensions: [1, 0],
  sisetup: [1, 0],
  captionsetup: [1, 1],
  crefname: [3, 0],
  Crefname: [3, 0],
  definecolor: [3, 0],
  colorlet: [2, 0],
  pagecolor: [1, 0],
  rowcolor: [1, 1],
  cellcolor: [1, 1],
  arrayrulecolor: [1, 1],
  urlstyle: [1, 0],
  setmainfont: [1, 1],
  setsansfont: [1, 1],
  setmonofont: [1, 1],
  usetheme: [1, 1],
  usecolortheme: [1, 1],
  lstset: [1, 0],
  lstdefinestyle: [2, 0],
  setstretch: [1, 0],
  linespread: [1, 0],
  fontsize: [2, 0],
  vspace: [1, 1],
  hspace: [1, 1],
  vskip: [0, 0],
  hskip: [0, 0],
  setlength: [2, 0],
  addtolength: [2, 0],
  setcounter: [2, 0],
  addtocounter: [2, 0],
  stepcounter: [1, 0],
  refstepcounter: [1, 0],
  numberwithin: [2, 0],
  settowidth: [2, 0],
  settoheight: [2, 0],
  settodepth: [2, 0],
  includeonly: [1, 0],
  bibliography: [1, 0],
  bibliographystyle: [1, 0],
  addbibresource: [1, 1],
  printbibliography: [0, 1],
  label: [1, 0],
  phantom: [1, 0],
  hphantom: [1, 0],
  vphantom: [1, 0],
  includegraphics: [1, 2],
  lstinputlisting: [1, 1],
  verbatiminput: [1, 0],
  rule: [2, 1],
  special: [1, 0],
  newcolumntype: [1, 1]
};
var FIGURE_ENVS = /* @__PURE__ */ new Set(["figure", "figure*", "wrapfigure", "wrapfigure*", "SCfigure"]);
var TABLE_LIKE_ENVS = /* @__PURE__ */ new Set([
  "table",
  "table*",
  "longtable",
  "longtable*",
  "tabular",
  "tabular*",
  "tabularx",
  "tabulary",
  "tabu",
  "tabu*"
]);
var DISPLAY_MATH_ENVS = /* @__PURE__ */ new Set([
  "equation",
  "equation*",
  "align",
  "align*",
  "alignat",
  "alignat*",
  "gather",
  "gather*",
  "multline",
  "multline*",
  "eqnarray",
  "eqnarray*",
  "flalign",
  "flalign*",
  "displaymath",
  "dmath",
  "dmath*",
  "IEEEeqnarray",
  "IEEEeqnarray*"
]);
var VERBATIM_ENVS = /* @__PURE__ */ new Set([
  "verbatim",
  "verbatim*",
  "Verbatim",
  "Verbatim*",
  "lstlisting",
  "lstlisting*",
  "minted",
  "minted*",
  "alltt",
  "code",
  "code*",
  "pythoncode",
  "luacode",
  "luacode*",
  "comment",
  "filecontents",
  "filecontents*",
  "filecontentsdef"
]);
var DRAWING_ENVS = /* @__PURE__ */ new Set([
  "tikzpicture",
  "tikzpicture*",
  "pgfpicture",
  "pspicture",
  "picture",
  "tikzcd",
  "circuitikz",
  "forest",
  "forest*",
  "axis",
  "semilogxaxis",
  "semilogyaxis",
  "loglogaxis",
  "polaraxis",
  "smithchart",
  "ternaryaxis"
]);
var TIKZ_STATEMENT_COMMANDS = /* @__PURE__ */ new Set([
  "draw",
  "fill",
  "filldraw",
  "node",
  "path",
  "coordinate",
  "foreach",
  "plot",
  "shade",
  "clip",
  "pattern",
  "matrix",
  "pic",
  "graph"
]);
var ENV_OPT1 = /* @__PURE__ */ new Set([
  "figure",
  "figure*",
  "table",
  "table*",
  "wrapfigure",
  "wrapfigure*",
  "SCfigure",
  "enumerate",
  "itemize",
  "description",
  "minipage",
  "tabular",
  "tabular*",
  "tabularx",
  "tabulary",
  "longtable",
  "longtable*",
  "frame",
  "SCfigure*"
]);
var ENV_MANDATORY = {
  thebibliography: 1,
  tabular: 1,
  "tabular*": 1,
  tabularx: 2,
  tabulary: 2,
  longtable: 1,
  "longtable*": 1,
  minipage: 1,
  wrapfigure: 2,
  "wrapfigure*": 2,
  alignat: 1,
  "alignat*": 1,
  frame: 1
};
var DEFINITION_COMMANDS = {
  newcommand: 1,
  renewcommand: 1,
  providecommand: 1,
  DeclareRobustCommand: 1,
  NewDocumentCommand: 2,
  RenewDocumentCommand: 2,
  ProvideDocumentCommand: 2,
  DeclareDocumentCommand: 2,
  newenvironment: 2,
  renewenvironment: 2,
  provideenvironment: 2,
  NewDocumentEnvironment: 3,
  RenewDocumentEnvironment: 3,
  ProvideDocumentEnvironment: 3,
  DeclareDocumentEnvironment: 3,
  newtheorem: 2,
  DeclareMathOperator: 1,
  DeclarePairedDelimiter: 2,
  newcolumntype: 1
};
var TOKEN_ONLY_DEFINITIONS = /* @__PURE__ */ new Set([
  "newlength",
  "newsavebox",
  "newcounter",
  "newtoks",
  "newbox",
  "newif",
  "newboolean",
  "newfloat",
  "newcaption",
  "newrobustcmd",
  "renewrobustcmd",
  "providerobustcmd"
]);
var CITATION_NAMES = /* @__PURE__ */ new Set([
  "nocite",
  "parencite",
  "Parencite",
  "textcite",
  "Textcite",
  "autocite",
  "Autocite",
  "footcite",
  "Footcite",
  "smartcite",
  "Smartcite",
  "supercite",
  "fullcite",
  "footfullcite",
  "citetext",
  "citenum",
  "citestyle",
  "ref",
  "Ref",
  "eqref",
  "autoref",
  "Autoref",
  "cref",
  "Cref",
  "cpageref",
  "Cpageref",
  "namecref",
  "labelcref",
  "nameref",
  "Nameref",
  "pageref",
  "Pageref",
  "vref",
  "Vref",
  "vpageref",
  "Vpageref",
  "vrefrange",
  "Vrefrange",
  "crefrange",
  "Crefrange",
  "subref",
  "Subref",
  "thref",
  "fref",
  "Fref"
]);
var CITATION_RANGE_NAMES = /* @__PURE__ */ new Set([
  "vrefrange",
  "Vrefrange",
  "crefrange",
  "Crefrange",
  "crefrangeconjunction"
]);
function isCitationCommand(name) {
  if (CITATION_NAMES.has(name)) return true;
  return /^[A-Z]?[Cc]ite[a-zA-Z]*$/.test(name);
}

// packages/core/src/word-syntax.ts
function isAsciiLetter(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return c >= 65 && c <= 90 || c >= 97 && c <= 122;
}
function isHanCodePoint(cp) {
  return cp >= 13312 && cp <= 19903 || cp >= 19968 && cp <= 40959 || cp >= 63744 && cp <= 64255 || cp >= 131072 && cp <= 173791 || cp >= 173824 && cp <= 191471 || cp >= 191472 && cp <= 192095 || cp >= 194560 && cp <= 195103 || cp >= 196608 && cp <= 205743;
}
var LETTER_RE = new RegExp("^\\p{L}$", "u");
var MARK_RE = new RegExp("^\\p{M}$", "u");
var NUMBER_RE = new RegExp("^\\p{N}$", "u");
function isWordCodePoint(ch) {
  return LETTER_RE.test(ch) || MARK_RE.test(ch) || NUMBER_RE.test(ch);
}
function isConnector(ch) {
  return ch === "'" || ch === "\u2019" || ch === "-" || ch === "\u2010" || ch === "\u2011";
}
function normalizeSpace(s) {
  return s.replace(/\s+/g, " ").trim();
}
function skipSpaces(text, p, end) {
  while (p < end) {
    const c = text[p];
    if (c === " " || c === "	" || c === "\n" || c === "\r") p++;
    else break;
  }
  return p;
}
function skipStar(text, p, end) {
  return p < end && text[p] === "*" ? p + 1 : p;
}
function readGroup(text, p, limit) {
  if (p >= limit || text[p] !== "{") return null;
  let depth = 0;
  let i = p;
  while (i < limit) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "%") {
      const nl = text.indexOf("\n", i + 1);
      i = nl === -1 || nl >= limit ? limit : nl + 1;
      continue;
    }
    if (ch === "{") {
      depth++;
      i++;
      continue;
    }
    if (ch === "}") {
      depth--;
      if (depth === 0) {
        return {
          content: text.slice(p + 1, i),
          start: p + 1,
          contentEnd: i,
          end: i + 1,
          closed: true
        };
      }
      i++;
      continue;
    }
    i++;
  }
  return {
    content: text.slice(p + 1, limit),
    start: p + 1,
    contentEnd: limit,
    end: limit,
    closed: false
  };
}
function readOptional(text, p, limit) {
  if (p >= limit || text[p] !== "[") return null;
  let braceDepth = 0;
  let i = p + 1;
  while (i < limit) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "%") {
      const nl = text.indexOf("\n", i + 1);
      i = nl === -1 || nl >= limit ? limit : nl + 1;
      continue;
    }
    if (ch === "{") {
      braceDepth++;
      i++;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth--;
      i++;
      continue;
    }
    if (ch === "]" && braceDepth === 0) {
      return {
        content: text.slice(p + 1, i),
        start: p + 1,
        contentEnd: i,
        end: i + 1,
        closed: true
      };
    }
    i++;
  }
  return null;
}
function skipImmediateOpt(text, p, end, max) {
  let n = 0;
  while (n < max && p < end && text[p] === "[") {
    const g = readOptional(text, p, end);
    if (!g) break;
    p = g.end;
    n++;
  }
  return p;
}
function skipOptGroups(text, p, end, max) {
  let n = 0;
  while (n < max) {
    const sp = skipSpaces(text, p, end);
    if (text[sp] !== "[") break;
    const g = readOptional(text, sp, end);
    if (!g) break;
    p = g.end;
    n++;
  }
  return p;
}
function skipMandatory(text, p, end, count) {
  let n = 0;
  while (n < count) {
    const sp = skipSpaces(text, p, end);
    if (text[sp] !== "{") break;
    const g = readGroup(text, sp, end);
    if (!g) break;
    p = g.end;
    n++;
  }
  return p;
}
function skipGroups(text, p, end, mandatory, optional) {
  let m = 0;
  let o = 0;
  while (true) {
    const sp = skipSpaces(text, p, end);
    if (o < optional && text[sp] === "[") {
      const g = readOptional(text, sp, end);
      if (!g) break;
      p = g.end;
      o++;
      continue;
    }
    if (m < mandatory && text[sp] === "{") {
      const g = readGroup(text, sp, end);
      if (!g) break;
      p = g.end;
      m++;
      continue;
    }
    break;
  }
  return p;
}
function skipSimple(text, p, end, mandatory, optional) {
  const afterStar = skipStar(text, p, end);
  return skipGroups(text, afterStar, end, mandatory, optional);
}
function skipToken(text, p, end) {
  if (p >= end) return p;
  if (text[p] === "\\") {
    let q = p + 1;
    if (q < end && isAsciiLetter(text[q])) {
      q++;
      while (q < end && isAsciiLetter(text[q])) q++;
      return q;
    }
    return Math.min(q + 1, end);
  }
  if (text[p] === "{") {
    const g = readGroup(text, p, end);
    return g ? g.end : p + 1;
  }
  return p + 1;
}
function parseEnvName(text, p, end) {
  const q = skipSpaces(text, p, end);
  if (q >= end || text[q] !== "{") return null;
  const g = readGroup(text, q, end);
  if (!g) return null;
  return { name: g.content.trim(), after: g.end };
}
function matchesEnvToken(text, i, limit, kind) {
  const word = "\\" + kind;
  if (i + word.length > limit || !text.startsWith(word, i)) return false;
  const after = i + word.length;
  if (after >= limit) return true;
  return !isAsciiLetter(text[after]);
}
function findDollarClose(text, from, end, double) {
  let i = from;
  while (i < end) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "%") {
      const nl = text.indexOf("\n", i + 1);
      i = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    if (ch === "$") {
      if (double) {
        if (text[i + 1] === "$") return i;
        i++;
        continue;
      }
      return i;
    }
    i++;
  }
  return -1;
}
function findBackslashDelim(text, from, end, close) {
  let i = from;
  while (i < end) {
    const ch = text[i];
    if (ch === "\\") {
      if (i + 1 < end && text[i + 1] === close) return i;
      i += 2;
      continue;
    }
    if (ch === "%") {
      const nl = text.indexOf("\n", i + 1);
      i = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    i++;
  }
  return -1;
}
function skipToSemicolon(text, p, end) {
  let depth = 0;
  let i = p;
  while (i < end) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "{") {
      depth++;
      i++;
      continue;
    }
    if (ch === "}") {
      if (depth > 0) depth--;
      i++;
      continue;
    }
    if (ch === ";" && depth === 0) return i + 1;
    i++;
  }
  return end;
}
function skipRuleArg(text, p, end) {
  let q = p;
  if (text[q] === "(") {
    const close = text.indexOf(")", q + 1);
    if (close !== -1 && close < end) q = close + 1;
  }
  q = skipImmediateOpt(text, q, end, 1);
  return skipMandatory(text, q, end, 1);
}
function skipVerb(text, nameEnd, end) {
  const p = skipStar(text, nameEnd, end);
  if (p >= end) return end;
  const delim = text[p];
  if (/\s/.test(delim)) return p;
  const close = text.indexOf(delim, p + 1);
  if (close === -1 || close >= end) return end;
  return close + 1;
}
function skipLstInline(text, nameEnd, end) {
  let p = skipStar(text, nameEnd, end);
  p = skipImmediateOpt(text, p, end, 1);
  if (p >= end) return end;
  const delim = text[p];
  if (/\s/.test(delim)) return p;
  const close = text.indexOf(delim, p + 1);
  if (close === -1 || close >= end) return end;
  return close + 1;
}
function skipIfFalse(text, p, end) {
  let depth = 1;
  let i = p;
  while (i < end) {
    const ch = text[i];
    if (ch === "%") {
      const nl = text.indexOf("\n", i + 1);
      i = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 < end && text[i + 1] === "%") {
        i += 2;
        continue;
      }
      if (i + 1 < end && isAsciiLetter(text[i + 1])) {
        let q = i + 2;
        while (q < end && isAsciiLetter(text[q])) q++;
        const n = text.slice(i + 1, q);
        if (n === "fi") {
          depth--;
          if (depth === 0) return q;
        } else if (n.startsWith("if")) {
          depth++;
        }
        i = q;
        continue;
      }
      i += 2;
      continue;
    }
    i++;
  }
  return end;
}
function skipLet(text, p, end) {
  let q = skipSpaces(text, p, end);
  q = skipToken(text, q, end);
  q = skipSpaces(text, q, end);
  if (q < end && text[q] === "=") q++;
  q = skipSpaces(text, q, end);
  if (q < end) q = skipToken(text, q, end);
  return q;
}
function skipDef(text, p, end) {
  let q = skipSpaces(text, p, end);
  q = skipToken(text, q, end);
  while (q < end && text[q] !== "{") {
    if (text[q] === "\\") {
      q += 2;
      continue;
    }
    if (text[q] === "%") {
      const nl = text.indexOf("\n", q + 1);
      q = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    q++;
  }
  if (q < end) {
    const g = readGroup(text, q, end);
    return g ? g.end : q + 1;
  }
  return q;
}
function skipDefinition(text, p, end, maxMandatory) {
  let q = skipStar(text, p, end);
  q = skipSpaces(text, q, end);
  q = skipToken(text, q, end);
  let m = 0;
  let o = 0;
  while (true) {
    const sp = skipSpaces(text, q, end);
    if (o < 3 && text[sp] === "[") {
      const g = readOptional(text, sp, end);
      if (!g) break;
      q = g.end;
      o++;
      continue;
    }
    if (m < maxMandatory && text[sp] === "{") {
      const g = readGroup(text, sp, end);
      if (!g) break;
      q = g.end;
      m++;
      continue;
    }
    break;
  }
  return q;
}
function findMatchingEnd(text, from, limit, env) {
  let depth = 1;
  let i = from;
  while (i < limit) {
    const ch = text[i];
    if (ch === "%") {
      const nl = text.indexOf("\n", i + 1);
      i = nl === -1 || nl >= limit ? limit : nl + 1;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 < limit && text[i + 1] === "%") {
        i += 2;
        continue;
      }
      if (matchesEnvToken(text, i, limit, "begin")) {
        const info = parseEnvName(text, i + 6, limit);
        if (info) {
          if (info.name === env) depth++;
          i = info.after;
          continue;
        }
      }
      if (matchesEnvToken(text, i, limit, "end")) {
        const info = parseEnvName(text, i + 4, limit);
        if (info) {
          if (info.name === env) {
            depth--;
            if (depth === 0) return { start: i, end: info.after };
          }
          i = info.after;
          continue;
        }
      }
      if (text.startsWith("\\verb", i) && !isAsciiLetter(text[i + 5])) {
        let q = i + 5;
        if (text[q] === "*") q++;
        const delim = text[q];
        if (delim && !/\s/.test(delim)) {
          const close = text.indexOf(delim, q + 1);
          if (close !== -1 && close < limit) {
            i = close + 1;
            continue;
          }
        }
      }
      i += 2;
      continue;
    }
    i++;
  }
  return null;
}
function findLiteralEnd(text, from, limit, env) {
  const tag = `\\end{${env}}`;
  const idx = text.indexOf(tag, from);
  if (idx === -1 || idx >= limit) return null;
  return { start: idx, end: idx + tag.length };
}
function findBeginDocument(text) {
  const limit = text.length;
  let i = 0;
  while (i < limit) {
    const ch = text[i];
    if (ch === "%") {
      const nl = text.indexOf("\n", i + 1);
      i = nl === -1 ? limit : nl + 1;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 < limit && text[i + 1] === "%") {
        i += 2;
        continue;
      }
      if (matchesEnvToken(text, i, limit, "begin")) {
        const info = parseEnvName(text, i + 6, limit);
        if (info && info.name === "document") {
          return { cmdStart: i, after: info.after };
        }
      }
      i += 2;
      continue;
    }
    i++;
  }
  return null;
}

// packages/core/src/word-parser.ts
var MAX_DEPTH = 128;
var MAX_NOTICES = 20;
function hasCounts(stats) {
  for (const key of wordCategories) {
    const tally = stats.words[key];
    if (tally.en !== 0 || tally.zh !== 0) return true;
  }
  return stats.inlineMath !== 0 || stats.displayMath !== 0 || stats.figures !== 0 || stats.tables !== 0;
}
var WordParser = class {
  text;
  options;
  events = [];
  lineStarts = [0];
  seenNotices = /* @__PURE__ */ new Set();
  accStack = [];
  cur = emptyStats();
  depth = 0;
  suppressed = 0;
  noticeCount = 0;
  tcIgnore = false;
  constructor(text, options) {
    this.text = text;
    this.options = options;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n") this.lineStarts.push(i + 1);
    }
  }
  parse() {
    const acc = this.makeAcc(this.options.bibliography ? "references" : "body", false);
    this.accStack.push(acc);
    try {
      if (this.options.bibliography) {
        this.scanRange(0, this.text.length, acc, {});
      } else if (!this.options.fragment) {
        const begin = this.findBeginDocument();
        if (begin) {
          const preAcc = this.makeAcc("body", false);
          this.accStack.push(preAcc);
          try {
            this.scanRange(0, begin.cmdStart, preAcc, { preamble: true });
          } finally {
            this.accStack.pop();
          }
          this.scanRange(begin.after, this.text.length, acc, {});
        } else {
          this.scanRange(0, this.text.length, acc, {});
        }
      } else {
        this.scanRange(0, this.text.length, acc, {});
      }
      this.endToken(acc);
    } finally {
      this.accStack.pop();
    }
    this.flushChunk();
    return this.events;
  }
  // ---------------------------------------------------------------------------
  // Accumulators and chunks
  // ---------------------------------------------------------------------------
  makeAcc(category, collect) {
    return { category, collect, out: [], inToken: false, hasLetter: false, pending: false };
  }
  endToken(acc) {
    if (acc.inToken) {
      if (acc.hasLetter) this.cur.words[acc.category].en += 1;
      acc.inToken = false;
      acc.hasLetter = false;
    }
    acc.pending = false;
  }
  feedText(acc, s) {
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (isHanCodePoint(cp)) {
        if (acc.inToken) this.endToken(acc);
        this.cur.words[acc.category].zh += 1;
        if (acc.collect) acc.out.push(ch);
        continue;
      }
      if (isWordCodePoint(ch)) {
        if (acc.pending) {
          acc.pending = false;
        } else if (!acc.inToken) {
          acc.inToken = true;
          acc.hasLetter = false;
        }
        if (LETTER_RE.test(ch)) acc.hasLetter = true;
        if (acc.collect) acc.out.push(ch);
        continue;
      }
      if (isConnector(ch)) {
        if (acc.inToken && !acc.pending) {
          acc.pending = true;
          if (acc.collect) acc.out.push(ch);
          continue;
        }
      }
      this.endToken(acc);
      if (acc.collect) acc.out.push(" ");
    }
  }
  flushChunk() {
    if (this.suppressed > 0) return;
    for (const acc of this.accStack) this.endToken(acc);
    if (hasCounts(this.cur)) {
      this.events.push({ kind: "stats", stats: this.cur });
    }
    this.cur = emptyStats();
  }
  pushEvent(ev) {
    if (this.suppressed > 0) return;
    this.events.push(ev);
  }
  addNotice(message) {
    if (this.suppressed > 0) return;
    if (this.noticeCount >= MAX_NOTICES || this.seenNotices.has(message)) return;
    this.seenNotices.add(message);
    this.noticeCount++;
    this.events.push({ kind: "notice", message });
  }
  lineAt(index) {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = lo + hi + 1 >> 1;
      if (this.lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }
  scanWithAcc(start, end, category, ctx, collect) {
    const acc = this.makeAcc(category, collect);
    this.accStack.push(acc);
    try {
      this.scanRange(start, end, acc, ctx);
    } finally {
      this.endToken(acc);
      this.accStack.pop();
    }
    return acc;
  }
  // ---------------------------------------------------------------------------
  // Low-level argument parsing (thin wrappers over word-syntax helpers)
  // ---------------------------------------------------------------------------
  skipSpaces(p, end) {
    return skipSpaces(this.text, p, end);
  }
  skipStar(p, end) {
    return skipStar(this.text, p, end);
  }
  readGroup(p, limit) {
    return readGroup(this.text, p, limit);
  }
  readOptional(p, limit) {
    return readOptional(this.text, p, limit);
  }
  skipImmediateOpt(p, end, max) {
    return skipImmediateOpt(this.text, p, end, max);
  }
  skipOptGroups(p, end, max) {
    return skipOptGroups(this.text, p, end, max);
  }
  skipMandatory(p, end, count) {
    return skipMandatory(this.text, p, end, count);
  }
  skipGroups(p, end, mandatory, optional) {
    return skipGroups(this.text, p, end, mandatory, optional);
  }
  skipSimple(p, end, mandatory, optional) {
    return skipSimple(this.text, p, end, mandatory, optional);
  }
  skipToken(p, end) {
    return skipToken(this.text, p, end);
  }
  parseEnvName(p, end) {
    return parseEnvName(this.text, p, end);
  }
  matchesEnvToken(i, limit, kind) {
    return matchesEnvToken(this.text, i, limit, kind);
  }
  // ---------------------------------------------------------------------------
  // Main scanner
  // ---------------------------------------------------------------------------
  scanRange(start, end, acc, ctx) {
    if (this.depth >= MAX_DEPTH) {
      this.addNotice("Nesting limit reached. Counts are partial.");
      return;
    }
    this.depth++;
    try {
      this.scanInner(start, end, acc, ctx);
    } finally {
      this.depth--;
    }
  }
  scanInner(start, end, acc, ctx) {
    const text = this.text;
    let p = start;
    while (p < end) {
      if (this.tcIgnore) {
        if (text[p] === "%") {
          const nl = text.indexOf("\n", p + 1);
          const lineEnd = nl === -1 || nl >= end ? end : nl;
          this.checkTcDirective(text.slice(p + 1, lineEnd));
          p = lineEnd;
          continue;
        }
        if (text[p] === "\\" && p + 1 < end) {
          p += 2;
          continue;
        }
        p++;
        continue;
      }
      const ch = text[p];
      if (ch === "\\") {
        if (p + 1 >= end) break;
        const nxt = text[p + 1];
        if (isAsciiLetter(nxt)) {
          let q2 = p + 2;
          while (q2 < end && isAsciiLetter(text[q2])) q2++;
          const name = text.slice(p + 1, q2);
          p = this.handleCommand(name, p, q2, end, acc, ctx);
        } else {
          p = this.handleSymbol(nxt, p, end, acc, ctx);
        }
        continue;
      }
      if (ch === "%") {
        const nl = text.indexOf("\n", p + 1);
        const lineEnd = nl === -1 || nl >= end ? end : nl;
        this.checkTcDirective(text.slice(p + 1, lineEnd));
        this.endToken(acc);
        if (acc.collect) acc.out.push(" ");
        p = lineEnd;
        continue;
      }
      if (ch === "$") {
        p = this.handleDollar(p, end, acc, ctx);
        continue;
      }
      if (ch === "{" || ch === "}") {
        p++;
        continue;
      }
      if (ch === "~") {
        this.endToken(acc);
        if (acc.collect) acc.out.push(" ");
        p++;
        continue;
      }
      let q = p;
      while (q < end) {
        const c = text[q];
        if (c === "\\" || c === "%" || c === "$" || c === "{" || c === "}" || c === "~") break;
        q++;
      }
      if (q === p) {
        p++;
        continue;
      }
      if (!ctx.skipProse && !ctx.preamble) {
        this.feedText(acc, text.slice(p, q));
      }
      p = q;
    }
  }
  checkTcDirective(comment) {
    const trimmed = comment.trim();
    if (/^TC:ignore\b/.test(trimmed)) this.tcIgnore = true;
    else if (/^TC:endignore\b/.test(trimmed)) this.tcIgnore = false;
  }
  handleSymbol(nxt, p, end, acc, ctx) {
    const text = this.text;
    const q = p + 2;
    if (nxt === "\\") {
      let r = this.skipStar(q, end);
      r = this.skipImmediateOpt(r, end, 1);
      this.endToken(acc);
      if (acc.collect) acc.out.push(" ");
      return r;
    }
    if (nxt === "%" || nxt === "&" || nxt === "_" || nxt === "#" || nxt === "$" || nxt === "{" || nxt === "}") {
      this.endToken(acc);
      if (acc.collect) acc.out.push(nxt);
      return q;
    }
    if (nxt === "," || nxt === ";" || nxt === ":" || nxt === "!" || nxt === " " || nxt === "	" || nxt === "\n") {
      this.endToken(acc);
      if (acc.collect) acc.out.push(" ");
      return q;
    }
    if (nxt === "-") {
      return q;
    }
    if (nxt === "/") {
      return q;
    }
    if (nxt === "'" || nxt === "`" || nxt === "^" || nxt === '"' || nxt === "~" || nxt === "=" || nxt === ".") {
      return q;
    }
    if (nxt === "(") {
      const close = this.findBackslashDelim(q, end, ")");
      if (close < 0) {
        this.addNotice("Unclosed inline math.");
        return end;
      }
      this.recordMath(false, acc, ctx, text.slice(q, close));
      return close + 2;
    }
    if (nxt === "[") {
      const close = this.findBackslashDelim(q, end, "]");
      if (close < 0) {
        this.addNotice("Unclosed display math.");
        return end;
      }
      this.recordMath(true, acc, ctx, text.slice(q, close));
      return close + 2;
    }
    if (nxt === ")" || nxt === "]") {
      this.endToken(acc);
      return q;
    }
    this.endToken(acc);
    return q;
  }
  handleDollar(p, end, acc, ctx) {
    const text = this.text;
    if (text[p + 1] === "$") {
      const close2 = this.findDollarClose(p + 2, end, true);
      if (close2 < 0) {
        this.addNotice("Unclosed display math.");
        return end;
      }
      this.recordMath(true, acc, ctx, text.slice(p + 2, close2));
      return close2 + 2;
    }
    const close = this.findDollarClose(p + 1, end, false);
    if (close < 0) {
      this.addNotice("Unclosed inline math.");
      return end;
    }
    this.recordMath(false, acc, ctx, text.slice(p + 1, close));
    return close + 1;
  }
  findDollarClose(from, end, double) {
    return findDollarClose(this.text, from, end, double);
  }
  findBackslashDelim(from, end, close) {
    return findBackslashDelim(this.text, from, end, close);
  }
  recordMath(display, acc, ctx, inner) {
    if (!ctx.skipProse) {
      this.endToken(acc);
      this.cur.words.math.en += 1;
      if (display) this.cur.displayMath += 1;
      else this.cur.inlineMath += 1;
    }
    if (acc.collect) acc.out.push(" ", inner, " ");
  }
  // ---------------------------------------------------------------------------
  // Command dispatch
  // ---------------------------------------------------------------------------
  handleCommand(name, cmdStart, nameEnd, end, acc, ctx) {
    if (ctx.preamble) {
      if (name === "title") return this.handleTitle(nameEnd, end, acc);
      return nameEnd;
    }
    if (HEADING_COMMANDS.has(name)) return this.handleHeading(cmdStart, nameEnd, end);
    switch (name) {
      case "title":
        return this.handleTitle(nameEnd, end, acc);
      case "appendix":
        this.flushChunk();
        this.pushEvent({ kind: "appendix" });
        return nameEnd;
      case "input":
      case "include":
        return this.handleInclude(nameEnd, end);
      case "begin":
        return this.handleBegin(nameEnd, end, acc, ctx);
      case "end":
        return this.handleEnd(nameEnd, end, acc);
      case "caption":
        return this.handleCaption(nameEnd, end, acc);
      case "footnote":
      case "footnotetext":
        return this.handleNote(nameEnd, end, acc, true);
      case "thanks":
        return this.handleNote(nameEnd, end, acc, false);
      case "bibliography":
      case "printbibliography":
        this.pushEvent({ kind: "bibliography" });
        return this.skipSimple(nameEnd, end, ...SKIP_ARGS[name]);
      case "bibitem":
        this.endToken(acc);
        return this.skipSimple(nameEnd, end, 1, 1);
      case "item": {
        const p2 = this.skipImmediateOpt(this.skipStar(nameEnd, end), end, 1);
        this.endToken(acc);
        return p2;
      }
      case "url":
      case "nolinkurl":
        return this.handleUrl(nameEnd, end, acc, ctx);
      case "href":
      case "hyperlink":
      case "hypertarget":
        return this.skipMandatory(this.skipStar(nameEnd, end), end, 1);
      case "textcolor":
      case "colorbox": {
        let p2 = this.skipStar(nameEnd, end);
        p2 = this.skipImmediateOpt(p2, end, 1);
        return this.skipMandatory(p2, end, 1);
      }
      case "fcolorbox": {
        let p2 = this.skipStar(nameEnd, end);
        p2 = this.skipImmediateOpt(p2, end, 1);
        return this.skipMandatory(p2, end, 2);
      }
      case "color": {
        let p2 = this.skipStar(nameEnd, end);
        p2 = this.skipImmediateOpt(p2, end, 1);
        return this.skipMandatory(p2, end, 1);
      }
      case "texorpdfstring":
        return this.handleTexOrPdf(nameEnd, end, acc, ctx);
      case "raisebox": {
        let p2 = this.skipStar(nameEnd, end);
        p2 = this.skipMandatory(p2, end, 1);
        return this.skipImmediateOpt(p2, end, 2);
      }
      case "scalebox": {
        let p2 = this.skipStar(nameEnd, end);
        p2 = this.skipMandatory(p2, end, 1);
        return this.skipImmediateOpt(p2, end, 1);
      }
      case "resizebox":
        return this.skipMandatory(this.skipStar(nameEnd, end), end, 2);
      case "rotatebox": {
        let p2 = this.skipStar(nameEnd, end);
        p2 = this.skipImmediateOpt(p2, end, 1);
        return this.skipMandatory(p2, end, 1);
      }
      case "parbox": {
        let p2 = this.skipStar(nameEnd, end);
        p2 = this.skipImmediateOpt(p2, end, 1);
        p2 = this.skipMandatory(p2, end, 1);
        return this.skipImmediateOpt(p2, end, 2);
      }
      case "makebox":
      case "framebox": {
        const p2 = this.skipStar(nameEnd, end);
        return this.skipImmediateOpt(p2, end, 2);
      }
      case "multicolumn":
        return this.skipMandatory(nameEnd, end, 2);
      case "multirow": {
        const p2 = this.skipImmediateOpt(nameEnd, end, 1);
        return this.skipMandatory(p2, end, 2);
      }
      case "cline":
      case "cmidrule":
        return this.skipRuleArg(nameEnd, end);
      case "tikz":
        return this.skipTikz(nameEnd, end);
      case "tikzset":
      case "pgfplotsset":
      case "usetikzlibrary":
        return this.skipSimple(nameEnd, end, 1, 1);
      case "verb":
        return this.handleVerb(nameEnd, end);
      case "lstinline":
        return this.handleLstInline(nameEnd, end);
      case "iffalse":
        return this.skipIfFalse(nameEnd, end);
      case "let":
        return this.skipLet(nameEnd, end);
      case "def":
      case "gdef":
      case "edef":
      case "xdef":
        return this.skipDef(nameEnd, end);
      default:
        break;
    }
    const defMax = DEFINITION_COMMANDS[name];
    if (defMax !== void 0) return this.skipDefinition(nameEnd, end, defMax);
    if (TOKEN_ONLY_DEFINITIONS.has(name)) return this.skipDefinition(nameEnd, end, 0);
    if (name === "path" && this.text[this.skipSpaces(nameEnd, end)] === "{") {
      return this.handleUrl(nameEnd, end, acc, ctx);
    }
    if (TIKZ_STATEMENT_COMMANDS.has(name)) {
      this.endToken(acc);
      return this.skipToSemicolon(nameEnd, end);
    }
    if (isCitationCommand(name)) return this.handleCitation(name, nameEnd, end, acc, ctx);
    if (TRANSPARENT_COMMANDS.has(name)) return nameEnd;
    if (SPACING_COMMANDS.has(name)) {
      this.endToken(acc);
      if (acc.collect) acc.out.push(" ");
      return nameEnd;
    }
    if (WORD_COMMANDS.has(name)) {
      this.countUnitWord(acc, ctx, name);
      return nameEnd;
    }
    const skip = SKIP_ARGS[name];
    if (skip) return this.skipSimple(nameEnd, end, skip[0], skip[1]);
    if (ACCENT_LETTER_COMMANDS.has(name)) return nameEnd;
    let p = this.skipStar(nameEnd, end);
    p = this.skipImmediateOpt(p, end, 2);
    this.endToken(acc);
    return p;
  }
  countUnitWord(acc, ctx, word) {
    if (!ctx.skipProse) {
      this.endToken(acc);
      this.cur.words[acc.category].en += 1;
    }
    if (acc.collect) acc.out.push(word, " ");
  }
  handleHeading(cmdStart, nameEnd, end) {
    if (this.suppressed > 0) {
      let p2 = this.skipStar(nameEnd, end);
      p2 = this.skipImmediateOpt(p2, end, 1);
      return this.skipMandatory(p2, end, 1);
    }
    let p = this.skipStar(nameEnd, end);
    p = this.skipImmediateOpt(p, end, 1);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;
    this.flushChunk();
    this.suppressed++;
    let titleText;
    try {
      const acc = this.scanWithAcc(g.start, g.contentEnd, "headings", {}, true);
      titleText = normalizeSpace(acc.out.join(""));
    } finally {
      this.suppressed--;
    }
    if (!titleText) titleText = "(untitled)";
    this.pushEvent({ kind: "heading", title: titleText, line: this.lineAt(cmdStart) });
    return g.end;
  }
  handleTitle(nameEnd, end, outer) {
    let p = this.skipStar(nameEnd, end);
    p = this.skipImmediateOpt(p, end, 1);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;
    this.endToken(outer);
    this.scanWithAcc(g.start, g.contentEnd, "title", {}, false);
    return g.end;
  }
  handleCaption(nameEnd, end, outer) {
    let p = this.skipStar(nameEnd, end);
    p = this.skipImmediateOpt(p, end, 1);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;
    this.endToken(outer);
    this.scanWithAcc(g.start, g.contentEnd, "captions", {}, false);
    return g.end;
  }
  handleNote(nameEnd, end, outer, optional) {
    let p = this.skipStar(nameEnd, end);
    if (optional) p = this.skipImmediateOpt(p, end, 1);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;
    this.endToken(outer);
    this.scanWithAcc(g.start, g.contentEnd, "footnotes", {}, false);
    return g.end;
  }
  handleUrl(nameEnd, end, acc, ctx) {
    const p = this.skipStar(nameEnd, end);
    const sp = this.skipSpaces(p, end);
    const g = this.readGroup(sp, end);
    if (!g) return p;
    if (!ctx.skipProse && g.content.trim() !== "") {
      this.endToken(acc);
      this.cur.words[acc.category].en += 1;
    }
    if (acc.collect) acc.out.push(g.content, " ");
    return g.end;
  }
  handleTexOrPdf(nameEnd, end, acc, ctx) {
    const p = this.skipSpaces(nameEnd, end);
    const g1 = this.readGroup(p, end);
    if (!g1) return p;
    const q = this.skipSpaces(g1.end, end);
    const g2 = this.readGroup(q, end);
    this.scanRange(g1.start, g1.contentEnd, acc, ctx);
    return g2 ? g2.end : g1.end;
  }
  handleInclude(nameEnd, end) {
    const p = this.skipSpaces(nameEnd, end);
    let raw;
    let after;
    if (this.text[p] === "{") {
      const g = this.readGroup(p, end);
      if (!g) return p;
      raw = g.content;
      after = g.end;
    } else {
      let q = p;
      while (q < end && !/[\s{}\\%#]/.test(this.text[q])) q++;
      if (q === p) {
        this.addNotice("Skipped an ambiguous include.");
        return p;
      }
      raw = this.text.slice(p, q);
      after = q;
    }
    raw = raw.trim();
    if (raw === "" || /[\\{}%#\n\r]/.test(raw)) {
      this.addNotice(`Skipped a dynamic include.`);
      return after;
    }
    this.flushChunk();
    this.pushEvent({ kind: "include", path: raw });
    return after;
  }
  handleCitation(name, nameEnd, end, acc, ctx) {
    if (!ctx.skipProse) {
      this.endToken(acc);
      this.cur.words.citations.en += 1;
    }
    let p = this.skipStar(nameEnd, end);
    p = this.skipOptGroups(p, end, 3);
    const maxMandatory = CITATION_RANGE_NAMES.has(name) ? 2 : 1;
    let m = 0;
    while (m < maxMandatory) {
      const sp = this.skipSpaces(p, end);
      if (this.text[sp] !== "{") break;
      const g = this.readGroup(sp, end);
      if (!g) break;
      p = g.end;
      m++;
    }
    return p;
  }
  skipToSemicolon(p, end) {
    return skipToSemicolon(this.text, p, end);
  }
  skipTikz(p, end) {
    let q = this.skipStar(p, end);
    q = this.skipImmediateOpt(q, end, 1);
    if (this.text[q] === "{") {
      const g = this.readGroup(q, end);
      if (g) return g.end;
    }
    return this.skipToSemicolon(q, end);
  }
  skipRuleArg(p, end) {
    return skipRuleArg(this.text, p, end);
  }
  handleVerb(nameEnd, end) {
    return skipVerb(this.text, nameEnd, end);
  }
  handleLstInline(nameEnd, end) {
    return skipLstInline(this.text, nameEnd, end);
  }
  skipIfFalse(p, end) {
    return skipIfFalse(this.text, p, end);
  }
  skipLet(p, end) {
    return skipLet(this.text, p, end);
  }
  skipDef(p, end) {
    return skipDef(this.text, p, end);
  }
  skipDefinition(p, end, maxMandatory) {
    return skipDefinition(this.text, p, end, maxMandatory);
  }
  // ---------------------------------------------------------------------------
  // Environments
  // ---------------------------------------------------------------------------
  handleBegin(pos, end, acc, ctx) {
    const info = this.parseEnvName(pos, end);
    if (!info) return pos;
    const env = info.name;
    const after = info.after;
    if (env === "document") {
      const found2 = this.findMatchingEnd(after, end, env);
      if (!found2) {
        this.addNotice("document environment is not closed.");
        return end;
      }
      this.scanRange(after, found2.start, acc, ctx);
      return found2.end;
    }
    if (env === "abstract") {
      this.endToken(acc);
      return this.runEnv(after, end, env, "abstract", ctx);
    }
    if (env === "thebibliography") {
      this.endToken(acc);
      const inner2 = this.skipEnvArgs(env, after, end);
      return this.runEnv(inner2, end, env, "references", ctx);
    }
    if (FIGURE_ENVS.has(env)) {
      if (!ctx.skipProse) this.cur.figures += 1;
      this.endToken(acc);
      const inner2 = this.skipEnvArgs(env, after, end);
      return this.runEnv(inner2, end, env, "body", { ...ctx, skipProse: true });
    }
    if (TABLE_LIKE_ENVS.has(env)) {
      if (!ctx.skipProse && acc.category !== "tables") this.cur.tables += 1;
      this.endToken(acc);
      const inner2 = this.skipEnvArgs(env, after, end);
      return this.runEnv(inner2, end, env, "tables", ctx);
    }
    if (env === "math") {
      if (!ctx.skipProse) {
        this.endToken(acc);
        this.cur.words.math.en += 1;
        this.cur.inlineMath += 1;
      }
      const found2 = this.findMatchingEnd(after, end, env);
      return found2 ? found2.end : end;
    }
    if (DISPLAY_MATH_ENVS.has(env)) {
      if (!ctx.skipProse) {
        this.endToken(acc);
        this.cur.words.math.en += 1;
        this.cur.displayMath += 1;
      }
      const found2 = this.findMatchingEnd(after, end, env);
      return found2 ? found2.end : end;
    }
    if (DRAWING_ENVS.has(env)) {
      this.endToken(acc);
      const found2 = this.findMatchingEnd(after, end, env);
      if (!found2) {
        this.addNotice(`${env} environment is not closed.`);
        return end;
      }
      return found2.end;
    }
    if (VERBATIM_ENVS.has(env)) {
      this.endToken(acc);
      const found2 = this.findLiteralEnd(after, end, env);
      if (!found2) {
        this.addNotice(`${env} environment is not closed.`);
        return end;
      }
      return found2.end;
    }
    const inner = this.skipEnvArgs(env, after, end);
    const found = this.findMatchingEnd(inner, end, env);
    if (!found) {
      this.addNotice(`${env} environment is not closed.`);
      this.scanRange(inner, end, acc, ctx);
      return end;
    }
    this.scanRange(inner, found.start, acc, ctx);
    return found.end;
  }
  runEnv(after, end, env, category, ctx) {
    const found = this.findMatchingEnd(after, end, env);
    if (!found) {
      this.addNotice(`${env} environment is not closed.`);
      this.scanWithAcc(after, end, category, ctx, false);
      return end;
    }
    this.scanWithAcc(after, found.start, category, ctx, false);
    return found.end;
  }
  handleEnd(pos, end, acc) {
    const info = this.parseEnvName(pos, end);
    if (!info) return pos;
    if (info.name === "document") return end;
    this.endToken(acc);
    return info.after;
  }
  skipEnvArgs(env, p, end) {
    let q = p;
    if (ENV_OPT1.has(env)) q = this.skipImmediateOpt(q, end, 1);
    const mandatory = ENV_MANDATORY[env];
    if (mandatory) q = this.skipMandatory(q, end, mandatory);
    return q;
  }
  findMatchingEnd(from, limit, env) {
    return findMatchingEnd(this.text, from, limit, env);
  }
  findLiteralEnd(from, limit, env) {
    return findLiteralEnd(this.text, from, limit, env);
  }
  findBeginDocument() {
    return findBeginDocument(this.text);
  }
};
function parseWordEvents(text, options = {}) {
  return new WordParser(text, options).parse();
}

// packages/core/src/word-count.ts
var MAX_FILES = 256;
var MAX_BYTES = 12 * 1024 * 1024;
var MAX_SECTIONS = 180;
async function readBibliography(state, session) {
  if (!state.mainFile || !state.pdf || state.pdf.stale || state.compile.running || state.pdf.mainFile !== state.mainFile || state.pdf.engine !== state.config.engine)
    return null;
  const name = path6.parse(state.mainFile).name + ".bbl";
  const target = path6.join(session.buildDirFor(state.mainFile, state.config.engine), name);
  try {
    if (await fs5.realpath(target) !== target) return null;
    const stat4 = await fs5.lstat(target);
    if (!stat4.isFile() || stat4.size > 2 * 1024 * 1024) return null;
    const text = await fs5.readFile(target, "utf8");
    if (!/\\begin\s*\{thebibliography\}/.test(text)) return null;
    const stats = emptyStats();
    for (const event of parseWordEvents(text, { bibliography: true })) {
      if (event.kind === "stats") addStats(stats, event.stats);
    }
    return stats;
  } catch {
    return null;
  }
}
function append(target, part, appendix) {
  const before = { ...target.words.body };
  addStats(target, part);
  if (appendix) {
    target.words.appendix.en += part.words.body.en;
    target.words.appendix.zh += part.words.body.zh;
    target.words.body = before;
  }
}
var ProjectWordCounter = class {
  constructor(session) {
    this.session = session;
  }
  parsed = /* @__PURE__ */ new Map();
  async count(file, refresh = false) {
    const state = this.session.getState();
    const root = file ?? state.mainFile;
    const allowed = new Set(state.sourceFiles);
    if (!root || !root.toLowerCase().endsWith(".tex") || !allowed.has(root)) {
      throw new Error(file ? "Open a source file in TeXPane." : "Select a main document.");
    }
    const report = { stats: emptyStats(), sections: [], notices: [] };
    const notices = /* @__PURE__ */ new Set();
    const active = /* @__PURE__ */ new Set();
    let bytes = 0;
    let visited = 0;
    let appendix = false;
    let bibliography = false;
    let section;
    const visit = async (rel) => {
      if (active.has(rel)) {
        notices.add("Skipped a circular include.");
        return;
      }
      if (active.size >= 48 || ++visited > MAX_FILES || bytes > MAX_BYTES) {
        notices.add("Document limit reached. Counts are partial.");
        return;
      }
      const source = await this.session.readFile(rel);
      bytes += source.size;
      if (bytes > MAX_BYTES) {
        notices.add("Document limit reached. Counts are partial.");
        return;
      }
      let cache = this.parsed.get(rel);
      if (refresh || cache?.hash !== source.hash) {
        cache = { hash: source.hash, events: parseWordEvents(source.content) };
        if (this.parsed.size >= MAX_FILES) this.parsed.clear();
        this.parsed.set(rel, cache);
      }
      active.add(rel);
      for (const event of cache.events) {
        if (event.kind === "include") {
          if (file) continue;
          const child = resolveTexInclude(rel, event.path, (candidate) => allowed.has(candidate));
          if (!child) {
            notices.add("Skipped unreadable includes.");
            continue;
          }
          try {
            await visit(child);
          } catch {
            notices.add("Skipped unreadable includes.");
          }
        } else if (event.kind === "heading") {
          section = void 0;
          if (report.sections.length < MAX_SECTIONS) {
            section = emptyStats();
            report.sections.push({
              file: rel,
              line: event.line,
              title: event.title.slice(0, 180),
              stats: section
            });
          } else notices.add("Showing the first 180 sections. Totals include all sections.");
        } else if (event.kind === "stats") {
          append(report.stats, event.stats, appendix);
          if (section) append(section, event.stats, appendix);
        } else if (event.kind === "appendix") appendix = true;
        else if (event.kind === "bibliography") bibliography = true;
        else if (event.kind === "notice") notices.add(event.message);
      }
      active.delete(rel);
    };
    await visit(root);
    if (!file && bibliography && !report.stats.words.references.en && !report.stats.words.references.zh) {
      report.usesBibliography = true;
      const bib = await readBibliography(state, this.session);
      if (bib) addStats(report.stats, bib);
      else notices.add("External references need an up-to-date BibTeX build.");
    }
    report.notices = [...notices].slice(0, 5);
    return report;
  }
};

// packages/core/package.json
var version = "0.2.2";

// packages/core/src/project-session.ts
import { EventEmitter as EventEmitter2 } from "node:events";
import fsSync3 from "node:fs";
import fs7 from "node:fs/promises";
import path9 from "node:path";

// node_modules/chokidar/esm/index.js
import { stat as statcb } from "fs";
import { stat as stat3, readdir as readdir2 } from "fs/promises";
import { EventEmitter } from "events";
import * as sysPath2 from "path";

// node_modules/readdirp/esm/index.js
import { stat, lstat, readdir, realpath } from "node:fs/promises";
import { Readable } from "node:stream";
import { resolve as presolve, relative as prelative, join as pjoin, sep as psep } from "node:path";
var EntryTypes = {
  FILE_TYPE: "files",
  DIR_TYPE: "directories",
  FILE_DIR_TYPE: "files_directories",
  EVERYTHING_TYPE: "all"
};
var defaultOptions = {
  root: ".",
  fileFilter: (_entryInfo) => true,
  directoryFilter: (_entryInfo) => true,
  type: EntryTypes.FILE_TYPE,
  lstat: false,
  depth: 2147483648,
  alwaysStat: false,
  highWaterMark: 4096
};
Object.freeze(defaultOptions);
var RECURSIVE_ERROR_CODE = "READDIRP_RECURSIVE_ERROR";
var NORMAL_FLOW_ERRORS = /* @__PURE__ */ new Set(["ENOENT", "EPERM", "EACCES", "ELOOP", RECURSIVE_ERROR_CODE]);
var ALL_TYPES = [
  EntryTypes.DIR_TYPE,
  EntryTypes.EVERYTHING_TYPE,
  EntryTypes.FILE_DIR_TYPE,
  EntryTypes.FILE_TYPE
];
var DIR_TYPES = /* @__PURE__ */ new Set([
  EntryTypes.DIR_TYPE,
  EntryTypes.EVERYTHING_TYPE,
  EntryTypes.FILE_DIR_TYPE
]);
var FILE_TYPES = /* @__PURE__ */ new Set([
  EntryTypes.EVERYTHING_TYPE,
  EntryTypes.FILE_DIR_TYPE,
  EntryTypes.FILE_TYPE
]);
var isNormalFlowError = (error) => NORMAL_FLOW_ERRORS.has(error.code);
var wantBigintFsStats = process.platform === "win32";
var emptyFn = (_entryInfo) => true;
var normalizeFilter = (filter) => {
  if (filter === void 0)
    return emptyFn;
  if (typeof filter === "function")
    return filter;
  if (typeof filter === "string") {
    const fl = filter.trim();
    return (entry) => entry.basename === fl;
  }
  if (Array.isArray(filter)) {
    const trItems = filter.map((item) => item.trim());
    return (entry) => trItems.some((f) => entry.basename === f);
  }
  return emptyFn;
};
var ReaddirpStream = class extends Readable {
  constructor(options = {}) {
    super({
      objectMode: true,
      autoDestroy: true,
      highWaterMark: options.highWaterMark
    });
    const opts = { ...defaultOptions, ...options };
    const { root, type } = opts;
    this._fileFilter = normalizeFilter(opts.fileFilter);
    this._directoryFilter = normalizeFilter(opts.directoryFilter);
    const statMethod = opts.lstat ? lstat : stat;
    if (wantBigintFsStats) {
      this._stat = (path14) => statMethod(path14, { bigint: true });
    } else {
      this._stat = statMethod;
    }
    this._maxDepth = opts.depth ?? defaultOptions.depth;
    this._wantsDir = type ? DIR_TYPES.has(type) : false;
    this._wantsFile = type ? FILE_TYPES.has(type) : false;
    this._wantsEverything = type === EntryTypes.EVERYTHING_TYPE;
    this._root = presolve(root);
    this._isDirent = !opts.alwaysStat;
    this._statsProp = this._isDirent ? "dirent" : "stats";
    this._rdOptions = { encoding: "utf8", withFileTypes: this._isDirent };
    this.parents = [this._exploreDir(root, 1)];
    this.reading = false;
    this.parent = void 0;
  }
  async _read(batch) {
    if (this.reading)
      return;
    this.reading = true;
    try {
      while (!this.destroyed && batch > 0) {
        const par = this.parent;
        const fil = par && par.files;
        if (fil && fil.length > 0) {
          const { path: path14, depth } = par;
          const slice = fil.splice(0, batch).map((dirent) => this._formatEntry(dirent, path14));
          const awaited = await Promise.all(slice);
          for (const entry of awaited) {
            if (!entry)
              continue;
            if (this.destroyed)
              return;
            const entryType = await this._getEntryType(entry);
            if (entryType === "directory" && this._directoryFilter(entry)) {
              if (depth <= this._maxDepth) {
                this.parents.push(this._exploreDir(entry.fullPath, depth + 1));
              }
              if (this._wantsDir) {
                this.push(entry);
                batch--;
              }
            } else if ((entryType === "file" || this._includeAsFile(entry)) && this._fileFilter(entry)) {
              if (this._wantsFile) {
                this.push(entry);
                batch--;
              }
            }
          }
        } else {
          const parent = this.parents.pop();
          if (!parent) {
            this.push(null);
            break;
          }
          this.parent = await parent;
          if (this.destroyed)
            return;
        }
      }
    } catch (error) {
      this.destroy(error);
    } finally {
      this.reading = false;
    }
  }
  async _exploreDir(path14, depth) {
    let files;
    try {
      files = await readdir(path14, this._rdOptions);
    } catch (error) {
      this._onError(error);
    }
    return { files, depth, path: path14 };
  }
  async _formatEntry(dirent, path14) {
    let entry;
    const basename3 = this._isDirent ? dirent.name : dirent;
    try {
      const fullPath = presolve(pjoin(path14, basename3));
      entry = { path: prelative(this._root, fullPath), fullPath, basename: basename3 };
      entry[this._statsProp] = this._isDirent ? dirent : await this._stat(fullPath);
    } catch (err) {
      this._onError(err);
      return;
    }
    return entry;
  }
  _onError(err) {
    if (isNormalFlowError(err) && !this.destroyed) {
      this.emit("warn", err);
    } else {
      this.destroy(err);
    }
  }
  async _getEntryType(entry) {
    if (!entry && this._statsProp in entry) {
      return "";
    }
    const stats = entry[this._statsProp];
    if (stats.isFile())
      return "file";
    if (stats.isDirectory())
      return "directory";
    if (stats && stats.isSymbolicLink()) {
      const full = entry.fullPath;
      try {
        const entryRealPath = await realpath(full);
        const entryRealPathStats = await lstat(entryRealPath);
        if (entryRealPathStats.isFile()) {
          return "file";
        }
        if (entryRealPathStats.isDirectory()) {
          const len = entryRealPath.length;
          if (full.startsWith(entryRealPath) && full.substr(len, 1) === psep) {
            const recursiveError = new Error(`Circular symlink detected: "${full}" points to "${entryRealPath}"`);
            recursiveError.code = RECURSIVE_ERROR_CODE;
            return this._onError(recursiveError);
          }
          return "directory";
        }
      } catch (error) {
        this._onError(error);
        return "";
      }
    }
  }
  _includeAsFile(entry) {
    const stats = entry && entry[this._statsProp];
    return stats && this._wantsEverything && !stats.isDirectory();
  }
};
function readdirp(root, options = {}) {
  let type = options.entryType || options.type;
  if (type === "both")
    type = EntryTypes.FILE_DIR_TYPE;
  if (type)
    options.type = type;
  if (!root) {
    throw new Error("readdirp: root argument is required. Usage: readdirp(root, options)");
  } else if (typeof root !== "string") {
    throw new TypeError("readdirp: root argument must be a string. Usage: readdirp(root, options)");
  } else if (type && !ALL_TYPES.includes(type)) {
    throw new Error(`readdirp: Invalid type passed. Use one of ${ALL_TYPES.join(", ")}`);
  }
  options.root = root;
  return new ReaddirpStream(options);
}

// node_modules/chokidar/esm/handler.js
import { watchFile, unwatchFile, watch as fs_watch } from "fs";
import { open, stat as stat2, lstat as lstat2, realpath as fsrealpath } from "fs/promises";
import * as sysPath from "path";
import { type as osType } from "os";
var STR_DATA = "data";
var STR_END = "end";
var STR_CLOSE = "close";
var EMPTY_FN = () => {
};
var pl = process.platform;
var isWindows = pl === "win32";
var isMacos = pl === "darwin";
var isLinux = pl === "linux";
var isFreeBSD = pl === "freebsd";
var isIBMi = osType() === "OS400";
var EVENTS = {
  ALL: "all",
  READY: "ready",
  ADD: "add",
  CHANGE: "change",
  ADD_DIR: "addDir",
  UNLINK: "unlink",
  UNLINK_DIR: "unlinkDir",
  RAW: "raw",
  ERROR: "error"
};
var EV = EVENTS;
var THROTTLE_MODE_WATCH = "watch";
var statMethods = { lstat: lstat2, stat: stat2 };
var KEY_LISTENERS = "listeners";
var KEY_ERR = "errHandlers";
var KEY_RAW = "rawEmitters";
var HANDLER_KEYS = [KEY_LISTENERS, KEY_ERR, KEY_RAW];
var binaryExtensions = /* @__PURE__ */ new Set([
  "3dm",
  "3ds",
  "3g2",
  "3gp",
  "7z",
  "a",
  "aac",
  "adp",
  "afdesign",
  "afphoto",
  "afpub",
  "ai",
  "aif",
  "aiff",
  "alz",
  "ape",
  "apk",
  "appimage",
  "ar",
  "arj",
  "asf",
  "au",
  "avi",
  "bak",
  "baml",
  "bh",
  "bin",
  "bk",
  "bmp",
  "btif",
  "bz2",
  "bzip2",
  "cab",
  "caf",
  "cgm",
  "class",
  "cmx",
  "cpio",
  "cr2",
  "cur",
  "dat",
  "dcm",
  "deb",
  "dex",
  "djvu",
  "dll",
  "dmg",
  "dng",
  "doc",
  "docm",
  "docx",
  "dot",
  "dotm",
  "dra",
  "DS_Store",
  "dsk",
  "dts",
  "dtshd",
  "dvb",
  "dwg",
  "dxf",
  "ecelp4800",
  "ecelp7470",
  "ecelp9600",
  "egg",
  "eol",
  "eot",
  "epub",
  "exe",
  "f4v",
  "fbs",
  "fh",
  "fla",
  "flac",
  "flatpak",
  "fli",
  "flv",
  "fpx",
  "fst",
  "fvt",
  "g3",
  "gh",
  "gif",
  "graffle",
  "gz",
  "gzip",
  "h261",
  "h263",
  "h264",
  "icns",
  "ico",
  "ief",
  "img",
  "ipa",
  "iso",
  "jar",
  "jpeg",
  "jpg",
  "jpgv",
  "jpm",
  "jxr",
  "key",
  "ktx",
  "lha",
  "lib",
  "lvp",
  "lz",
  "lzh",
  "lzma",
  "lzo",
  "m3u",
  "m4a",
  "m4v",
  "mar",
  "mdi",
  "mht",
  "mid",
  "midi",
  "mj2",
  "mka",
  "mkv",
  "mmr",
  "mng",
  "mobi",
  "mov",
  "movie",
  "mp3",
  "mp4",
  "mp4a",
  "mpeg",
  "mpg",
  "mpga",
  "mxu",
  "nef",
  "npx",
  "numbers",
  "nupkg",
  "o",
  "odp",
  "ods",
  "odt",
  "oga",
  "ogg",
  "ogv",
  "otf",
  "ott",
  "pages",
  "pbm",
  "pcx",
  "pdb",
  "pdf",
  "pea",
  "pgm",
  "pic",
  "png",
  "pnm",
  "pot",
  "potm",
  "potx",
  "ppa",
  "ppam",
  "ppm",
  "pps",
  "ppsm",
  "ppsx",
  "ppt",
  "pptm",
  "pptx",
  "psd",
  "pya",
  "pyc",
  "pyo",
  "pyv",
  "qt",
  "rar",
  "ras",
  "raw",
  "resources",
  "rgb",
  "rip",
  "rlc",
  "rmf",
  "rmvb",
  "rpm",
  "rtf",
  "rz",
  "s3m",
  "s7z",
  "scpt",
  "sgi",
  "shar",
  "snap",
  "sil",
  "sketch",
  "slk",
  "smv",
  "snk",
  "so",
  "stl",
  "suo",
  "sub",
  "swf",
  "tar",
  "tbz",
  "tbz2",
  "tga",
  "tgz",
  "thmx",
  "tif",
  "tiff",
  "tlz",
  "ttc",
  "ttf",
  "txz",
  "udf",
  "uvh",
  "uvi",
  "uvm",
  "uvp",
  "uvs",
  "uvu",
  "viv",
  "vob",
  "war",
  "wav",
  "wax",
  "wbmp",
  "wdp",
  "weba",
  "webm",
  "webp",
  "whl",
  "wim",
  "wm",
  "wma",
  "wmv",
  "wmx",
  "woff",
  "woff2",
  "wrm",
  "wvx",
  "xbm",
  "xif",
  "xla",
  "xlam",
  "xls",
  "xlsb",
  "xlsm",
  "xlsx",
  "xlt",
  "xltm",
  "xltx",
  "xm",
  "xmind",
  "xpi",
  "xpm",
  "xwd",
  "xz",
  "z",
  "zip",
  "zipx"
]);
var isBinaryPath = (filePath) => binaryExtensions.has(sysPath.extname(filePath).slice(1).toLowerCase());
var foreach = (val, fn) => {
  if (val instanceof Set) {
    val.forEach(fn);
  } else {
    fn(val);
  }
};
var addAndConvert = (main, prop, item) => {
  let container = main[prop];
  if (!(container instanceof Set)) {
    main[prop] = container = /* @__PURE__ */ new Set([container]);
  }
  container.add(item);
};
var clearItem = (cont) => (key) => {
  const set = cont[key];
  if (set instanceof Set) {
    set.clear();
  } else {
    delete cont[key];
  }
};
var delFromSet = (main, prop, item) => {
  const container = main[prop];
  if (container instanceof Set) {
    container.delete(item);
  } else if (container === item) {
    delete main[prop];
  }
};
var isEmptySet = (val) => val instanceof Set ? val.size === 0 : !val;
var FsWatchInstances = /* @__PURE__ */ new Map();
function createFsWatchInstance(path14, options, listener, errHandler, emitRaw) {
  const handleEvent = (rawEvent, evPath) => {
    listener(path14);
    emitRaw(rawEvent, evPath, { watchedPath: path14 });
    if (evPath && path14 !== evPath) {
      fsWatchBroadcast(sysPath.resolve(path14, evPath), KEY_LISTENERS, sysPath.join(path14, evPath));
    }
  };
  try {
    return fs_watch(path14, {
      persistent: options.persistent
    }, handleEvent);
  } catch (error) {
    errHandler(error);
    return void 0;
  }
}
var fsWatchBroadcast = (fullPath, listenerType, val1, val2, val3) => {
  const cont = FsWatchInstances.get(fullPath);
  if (!cont)
    return;
  foreach(cont[listenerType], (listener) => {
    listener(val1, val2, val3);
  });
};
var setFsWatchListener = (path14, fullPath, options, handlers) => {
  const { listener, errHandler, rawEmitter } = handlers;
  let cont = FsWatchInstances.get(fullPath);
  let watcher;
  if (!options.persistent) {
    watcher = createFsWatchInstance(path14, options, listener, errHandler, rawEmitter);
    if (!watcher)
      return;
    return watcher.close.bind(watcher);
  }
  if (cont) {
    addAndConvert(cont, KEY_LISTENERS, listener);
    addAndConvert(cont, KEY_ERR, errHandler);
    addAndConvert(cont, KEY_RAW, rawEmitter);
  } else {
    watcher = createFsWatchInstance(
      path14,
      options,
      fsWatchBroadcast.bind(null, fullPath, KEY_LISTENERS),
      errHandler,
      // no need to use broadcast here
      fsWatchBroadcast.bind(null, fullPath, KEY_RAW)
    );
    if (!watcher)
      return;
    watcher.on(EV.ERROR, async (error) => {
      const broadcastErr = fsWatchBroadcast.bind(null, fullPath, KEY_ERR);
      if (cont)
        cont.watcherUnusable = true;
      if (isWindows && error.code === "EPERM") {
        try {
          const fd = await open(path14, "r");
          await fd.close();
          broadcastErr(error);
        } catch (err) {
        }
      } else {
        broadcastErr(error);
      }
    });
    cont = {
      listeners: listener,
      errHandlers: errHandler,
      rawEmitters: rawEmitter,
      watcher
    };
    FsWatchInstances.set(fullPath, cont);
  }
  return () => {
    delFromSet(cont, KEY_LISTENERS, listener);
    delFromSet(cont, KEY_ERR, errHandler);
    delFromSet(cont, KEY_RAW, rawEmitter);
    if (isEmptySet(cont.listeners)) {
      cont.watcher.close();
      FsWatchInstances.delete(fullPath);
      HANDLER_KEYS.forEach(clearItem(cont));
      cont.watcher = void 0;
      Object.freeze(cont);
    }
  };
};
var FsWatchFileInstances = /* @__PURE__ */ new Map();
var setFsWatchFileListener = (path14, fullPath, options, handlers) => {
  const { listener, rawEmitter } = handlers;
  let cont = FsWatchFileInstances.get(fullPath);
  const copts = cont && cont.options;
  if (copts && (copts.persistent < options.persistent || copts.interval > options.interval)) {
    unwatchFile(fullPath);
    cont = void 0;
  }
  if (cont) {
    addAndConvert(cont, KEY_LISTENERS, listener);
    addAndConvert(cont, KEY_RAW, rawEmitter);
  } else {
    cont = {
      listeners: listener,
      rawEmitters: rawEmitter,
      options,
      watcher: watchFile(fullPath, options, (curr, prev) => {
        foreach(cont.rawEmitters, (rawEmitter2) => {
          rawEmitter2(EV.CHANGE, fullPath, { curr, prev });
        });
        const currmtime = curr.mtimeMs;
        if (curr.size !== prev.size || currmtime > prev.mtimeMs || currmtime === 0) {
          foreach(cont.listeners, (listener2) => listener2(path14, curr));
        }
      })
    };
    FsWatchFileInstances.set(fullPath, cont);
  }
  return () => {
    delFromSet(cont, KEY_LISTENERS, listener);
    delFromSet(cont, KEY_RAW, rawEmitter);
    if (isEmptySet(cont.listeners)) {
      FsWatchFileInstances.delete(fullPath);
      unwatchFile(fullPath);
      cont.options = cont.watcher = void 0;
      Object.freeze(cont);
    }
  };
};
var NodeFsHandler = class {
  constructor(fsW) {
    this.fsw = fsW;
    this._boundHandleError = (error) => fsW._handleError(error);
  }
  /**
   * Watch file for changes with fs_watchFile or fs_watch.
   * @param path to file or dir
   * @param listener on fs change
   * @returns closer for the watcher instance
   */
  _watchWithNodeFs(path14, listener) {
    const opts = this.fsw.options;
    const directory = sysPath.dirname(path14);
    const basename3 = sysPath.basename(path14);
    const parent = this.fsw._getWatchedDir(directory);
    parent.add(basename3);
    const absolutePath = sysPath.resolve(path14);
    const options = {
      persistent: opts.persistent
    };
    if (!listener)
      listener = EMPTY_FN;
    let closer;
    if (opts.usePolling) {
      const enableBin = opts.interval !== opts.binaryInterval;
      options.interval = enableBin && isBinaryPath(basename3) ? opts.binaryInterval : opts.interval;
      closer = setFsWatchFileListener(path14, absolutePath, options, {
        listener,
        rawEmitter: this.fsw._emitRaw
      });
    } else {
      closer = setFsWatchListener(path14, absolutePath, options, {
        listener,
        errHandler: this._boundHandleError,
        rawEmitter: this.fsw._emitRaw
      });
    }
    return closer;
  }
  /**
   * Watch a file and emit add event if warranted.
   * @returns closer for the watcher instance
   */
  _handleFile(file, stats, initialAdd) {
    if (this.fsw.closed) {
      return;
    }
    const dirname3 = sysPath.dirname(file);
    const basename3 = sysPath.basename(file);
    const parent = this.fsw._getWatchedDir(dirname3);
    let prevStats = stats;
    if (parent.has(basename3))
      return;
    const listener = async (path14, newStats) => {
      if (!this.fsw._throttle(THROTTLE_MODE_WATCH, file, 5))
        return;
      if (!newStats || newStats.mtimeMs === 0) {
        try {
          const newStats2 = await stat2(file);
          if (this.fsw.closed)
            return;
          const at = newStats2.atimeMs;
          const mt = newStats2.mtimeMs;
          if (!at || at <= mt || mt !== prevStats.mtimeMs) {
            this.fsw._emit(EV.CHANGE, file, newStats2);
          }
          if ((isMacos || isLinux || isFreeBSD) && prevStats.ino !== newStats2.ino) {
            this.fsw._closeFile(path14);
            prevStats = newStats2;
            const closer2 = this._watchWithNodeFs(file, listener);
            if (closer2)
              this.fsw._addPathCloser(path14, closer2);
          } else {
            prevStats = newStats2;
          }
        } catch (error) {
          this.fsw._remove(dirname3, basename3);
        }
      } else if (parent.has(basename3)) {
        const at = newStats.atimeMs;
        const mt = newStats.mtimeMs;
        if (!at || at <= mt || mt !== prevStats.mtimeMs) {
          this.fsw._emit(EV.CHANGE, file, newStats);
        }
        prevStats = newStats;
      }
    };
    const closer = this._watchWithNodeFs(file, listener);
    if (!(initialAdd && this.fsw.options.ignoreInitial) && this.fsw._isntIgnored(file)) {
      if (!this.fsw._throttle(EV.ADD, file, 0))
        return;
      this.fsw._emit(EV.ADD, file, stats);
    }
    return closer;
  }
  /**
   * Handle symlinks encountered while reading a dir.
   * @param entry returned by readdirp
   * @param directory path of dir being read
   * @param path of this item
   * @param item basename of this item
   * @returns true if no more processing is needed for this entry.
   */
  async _handleSymlink(entry, directory, path14, item) {
    if (this.fsw.closed) {
      return;
    }
    const full = entry.fullPath;
    const dir = this.fsw._getWatchedDir(directory);
    if (!this.fsw.options.followSymlinks) {
      this.fsw._incrReadyCount();
      let linkPath;
      try {
        linkPath = await fsrealpath(path14);
      } catch (e) {
        this.fsw._emitReady();
        return true;
      }
      if (this.fsw.closed)
        return;
      if (dir.has(item)) {
        if (this.fsw._symlinkPaths.get(full) !== linkPath) {
          this.fsw._symlinkPaths.set(full, linkPath);
          this.fsw._emit(EV.CHANGE, path14, entry.stats);
        }
      } else {
        dir.add(item);
        this.fsw._symlinkPaths.set(full, linkPath);
        this.fsw._emit(EV.ADD, path14, entry.stats);
      }
      this.fsw._emitReady();
      return true;
    }
    if (this.fsw._symlinkPaths.has(full)) {
      return true;
    }
    this.fsw._symlinkPaths.set(full, true);
  }
  _handleRead(directory, initialAdd, wh, target, dir, depth, throttler) {
    directory = sysPath.join(directory, "");
    throttler = this.fsw._throttle("readdir", directory, 1e3);
    if (!throttler)
      return;
    const previous = this.fsw._getWatchedDir(wh.path);
    const current = /* @__PURE__ */ new Set();
    let stream = this.fsw._readdirp(directory, {
      fileFilter: (entry) => wh.filterPath(entry),
      directoryFilter: (entry) => wh.filterDir(entry)
    });
    if (!stream)
      return;
    stream.on(STR_DATA, async (entry) => {
      if (this.fsw.closed) {
        stream = void 0;
        return;
      }
      const item = entry.path;
      let path14 = sysPath.join(directory, item);
      current.add(item);
      if (entry.stats.isSymbolicLink() && await this._handleSymlink(entry, directory, path14, item)) {
        return;
      }
      if (this.fsw.closed) {
        stream = void 0;
        return;
      }
      if (item === target || !target && !previous.has(item)) {
        this.fsw._incrReadyCount();
        path14 = sysPath.join(dir, sysPath.relative(dir, path14));
        this._addToNodeFs(path14, initialAdd, wh, depth + 1);
      }
    }).on(EV.ERROR, this._boundHandleError);
    return new Promise((resolve3, reject) => {
      if (!stream)
        return reject();
      stream.once(STR_END, () => {
        if (this.fsw.closed) {
          stream = void 0;
          return;
        }
        const wasThrottled = throttler ? throttler.clear() : false;
        resolve3(void 0);
        previous.getChildren().filter((item) => {
          return item !== directory && !current.has(item);
        }).forEach((item) => {
          this.fsw._remove(directory, item);
        });
        stream = void 0;
        if (wasThrottled)
          this._handleRead(directory, false, wh, target, dir, depth, throttler);
      });
    });
  }
  /**
   * Read directory to add / remove files from `@watched` list and re-read it on change.
   * @param dir fs path
   * @param stats
   * @param initialAdd
   * @param depth relative to user-supplied path
   * @param target child path targeted for watch
   * @param wh Common watch helpers for this path
   * @param realpath
   * @returns closer for the watcher instance.
   */
  async _handleDir(dir, stats, initialAdd, depth, target, wh, realpath3) {
    const parentDir = this.fsw._getWatchedDir(sysPath.dirname(dir));
    const tracked = parentDir.has(sysPath.basename(dir));
    if (!(initialAdd && this.fsw.options.ignoreInitial) && !target && !tracked) {
      this.fsw._emit(EV.ADD_DIR, dir, stats);
    }
    parentDir.add(sysPath.basename(dir));
    this.fsw._getWatchedDir(dir);
    let throttler;
    let closer;
    const oDepth = this.fsw.options.depth;
    if ((oDepth == null || depth <= oDepth) && !this.fsw._symlinkPaths.has(realpath3)) {
      if (!target) {
        await this._handleRead(dir, initialAdd, wh, target, dir, depth, throttler);
        if (this.fsw.closed)
          return;
      }
      closer = this._watchWithNodeFs(dir, (dirPath, stats2) => {
        if (stats2 && stats2.mtimeMs === 0)
          return;
        this._handleRead(dirPath, false, wh, target, dir, depth, throttler);
      });
    }
    return closer;
  }
  /**
   * Handle added file, directory, or glob pattern.
   * Delegates call to _handleFile / _handleDir after checks.
   * @param path to file or ir
   * @param initialAdd was the file added at watch instantiation?
   * @param priorWh depth relative to user-supplied path
   * @param depth Child path actually targeted for watch
   * @param target Child path actually targeted for watch
   */
  async _addToNodeFs(path14, initialAdd, priorWh, depth, target) {
    const ready = this.fsw._emitReady;
    if (this.fsw._isIgnored(path14) || this.fsw.closed) {
      ready();
      return false;
    }
    const wh = this.fsw._getWatchHelpers(path14);
    if (priorWh) {
      wh.filterPath = (entry) => priorWh.filterPath(entry);
      wh.filterDir = (entry) => priorWh.filterDir(entry);
    }
    try {
      const stats = await statMethods[wh.statMethod](wh.watchPath);
      if (this.fsw.closed)
        return;
      if (this.fsw._isIgnored(wh.watchPath, stats)) {
        ready();
        return false;
      }
      const follow = this.fsw.options.followSymlinks;
      let closer;
      if (stats.isDirectory()) {
        const absPath = sysPath.resolve(path14);
        const targetPath = follow ? await fsrealpath(path14) : path14;
        if (this.fsw.closed)
          return;
        closer = await this._handleDir(wh.watchPath, stats, initialAdd, depth, target, wh, targetPath);
        if (this.fsw.closed)
          return;
        if (absPath !== targetPath && targetPath !== void 0) {
          this.fsw._symlinkPaths.set(absPath, targetPath);
        }
      } else if (stats.isSymbolicLink()) {
        const targetPath = follow ? await fsrealpath(path14) : path14;
        if (this.fsw.closed)
          return;
        const parent = sysPath.dirname(wh.watchPath);
        this.fsw._getWatchedDir(parent).add(wh.watchPath);
        this.fsw._emit(EV.ADD, wh.watchPath, stats);
        closer = await this._handleDir(parent, stats, initialAdd, depth, path14, wh, targetPath);
        if (this.fsw.closed)
          return;
        if (targetPath !== void 0) {
          this.fsw._symlinkPaths.set(sysPath.resolve(path14), targetPath);
        }
      } else {
        closer = this._handleFile(wh.watchPath, stats, initialAdd);
      }
      ready();
      if (closer)
        this.fsw._addPathCloser(path14, closer);
      return false;
    } catch (error) {
      if (this.fsw._handleError(error)) {
        ready();
        return path14;
      }
    }
  }
};

// node_modules/chokidar/esm/index.js
var SLASH = "/";
var SLASH_SLASH = "//";
var ONE_DOT = ".";
var TWO_DOTS = "..";
var STRING_TYPE = "string";
var BACK_SLASH_RE = /\\/g;
var DOUBLE_SLASH_RE = /\/\//;
var DOT_RE = /\..*\.(sw[px])$|~$|\.subl.*\.tmp/;
var REPLACER_RE = /^\.[/\\]/;
function arrify(item) {
  return Array.isArray(item) ? item : [item];
}
var isMatcherObject = (matcher) => typeof matcher === "object" && matcher !== null && !(matcher instanceof RegExp);
function createPattern(matcher) {
  if (typeof matcher === "function")
    return matcher;
  if (typeof matcher === "string")
    return (string) => matcher === string;
  if (matcher instanceof RegExp)
    return (string) => matcher.test(string);
  if (typeof matcher === "object" && matcher !== null) {
    return (string) => {
      if (matcher.path === string)
        return true;
      if (matcher.recursive) {
        const relative3 = sysPath2.relative(matcher.path, string);
        if (!relative3) {
          return false;
        }
        return !relative3.startsWith("..") && !sysPath2.isAbsolute(relative3);
      }
      return false;
    };
  }
  return () => false;
}
function normalizePath(path14) {
  if (typeof path14 !== "string")
    throw new Error("string expected");
  path14 = sysPath2.normalize(path14);
  path14 = path14.replace(/\\/g, "/");
  let prepend = false;
  if (path14.startsWith("//"))
    prepend = true;
  const DOUBLE_SLASH_RE2 = /\/\//;
  while (path14.match(DOUBLE_SLASH_RE2))
    path14 = path14.replace(DOUBLE_SLASH_RE2, "/");
  if (prepend)
    path14 = "/" + path14;
  return path14;
}
function matchPatterns(patterns, testString, stats) {
  const path14 = normalizePath(testString);
  for (let index = 0; index < patterns.length; index++) {
    const pattern = patterns[index];
    if (pattern(path14, stats)) {
      return true;
    }
  }
  return false;
}
function anymatch(matchers, testString) {
  if (matchers == null) {
    throw new TypeError("anymatch: specify first argument");
  }
  const matchersArray = arrify(matchers);
  const patterns = matchersArray.map((matcher) => createPattern(matcher));
  if (testString == null) {
    return (testString2, stats) => {
      return matchPatterns(patterns, testString2, stats);
    };
  }
  return matchPatterns(patterns, testString);
}
var unifyPaths = (paths_) => {
  const paths = arrify(paths_).flat();
  if (!paths.every((p) => typeof p === STRING_TYPE)) {
    throw new TypeError(`Non-string provided as watch path: ${paths}`);
  }
  return paths.map(normalizePathToUnix);
};
var toUnix = (string) => {
  let str = string.replace(BACK_SLASH_RE, SLASH);
  let prepend = false;
  if (str.startsWith(SLASH_SLASH)) {
    prepend = true;
  }
  while (str.match(DOUBLE_SLASH_RE)) {
    str = str.replace(DOUBLE_SLASH_RE, SLASH);
  }
  if (prepend) {
    str = SLASH + str;
  }
  return str;
};
var normalizePathToUnix = (path14) => toUnix(sysPath2.normalize(toUnix(path14)));
var normalizeIgnored = (cwd = "") => (path14) => {
  if (typeof path14 === "string") {
    return normalizePathToUnix(sysPath2.isAbsolute(path14) ? path14 : sysPath2.join(cwd, path14));
  } else {
    return path14;
  }
};
var getAbsolutePath = (path14, cwd) => {
  if (sysPath2.isAbsolute(path14)) {
    return path14;
  }
  return sysPath2.join(cwd, path14);
};
var EMPTY_SET = Object.freeze(/* @__PURE__ */ new Set());
var DirEntry = class {
  constructor(dir, removeWatcher) {
    this.path = dir;
    this._removeWatcher = removeWatcher;
    this.items = /* @__PURE__ */ new Set();
  }
  add(item) {
    const { items } = this;
    if (!items)
      return;
    if (item !== ONE_DOT && item !== TWO_DOTS)
      items.add(item);
  }
  async remove(item) {
    const { items } = this;
    if (!items)
      return;
    items.delete(item);
    if (items.size > 0)
      return;
    const dir = this.path;
    try {
      await readdir2(dir);
    } catch (err) {
      if (this._removeWatcher) {
        this._removeWatcher(sysPath2.dirname(dir), sysPath2.basename(dir));
      }
    }
  }
  has(item) {
    const { items } = this;
    if (!items)
      return;
    return items.has(item);
  }
  getChildren() {
    const { items } = this;
    if (!items)
      return [];
    return [...items.values()];
  }
  dispose() {
    this.items.clear();
    this.path = "";
    this._removeWatcher = EMPTY_FN;
    this.items = EMPTY_SET;
    Object.freeze(this);
  }
};
var STAT_METHOD_F = "stat";
var STAT_METHOD_L = "lstat";
var WatchHelper = class {
  constructor(path14, follow, fsw) {
    this.fsw = fsw;
    const watchPath = path14;
    this.path = path14 = path14.replace(REPLACER_RE, "");
    this.watchPath = watchPath;
    this.fullWatchPath = sysPath2.resolve(watchPath);
    this.dirParts = [];
    this.dirParts.forEach((parts) => {
      if (parts.length > 1)
        parts.pop();
    });
    this.followSymlinks = follow;
    this.statMethod = follow ? STAT_METHOD_F : STAT_METHOD_L;
  }
  entryPath(entry) {
    return sysPath2.join(this.watchPath, sysPath2.relative(this.watchPath, entry.fullPath));
  }
  filterPath(entry) {
    const { stats } = entry;
    if (stats && stats.isSymbolicLink())
      return this.filterDir(entry);
    const resolvedPath = this.entryPath(entry);
    return this.fsw._isntIgnored(resolvedPath, stats) && this.fsw._hasReadPermissions(stats);
  }
  filterDir(entry) {
    return this.fsw._isntIgnored(this.entryPath(entry), entry.stats);
  }
};
var FSWatcher = class extends EventEmitter {
  // Not indenting methods for history sake; for now.
  constructor(_opts = {}) {
    super();
    this.closed = false;
    this._closers = /* @__PURE__ */ new Map();
    this._ignoredPaths = /* @__PURE__ */ new Set();
    this._throttled = /* @__PURE__ */ new Map();
    this._streams = /* @__PURE__ */ new Set();
    this._symlinkPaths = /* @__PURE__ */ new Map();
    this._watched = /* @__PURE__ */ new Map();
    this._pendingWrites = /* @__PURE__ */ new Map();
    this._pendingUnlinks = /* @__PURE__ */ new Map();
    this._readyCount = 0;
    this._readyEmitted = false;
    const awf = _opts.awaitWriteFinish;
    const DEF_AWF = { stabilityThreshold: 2e3, pollInterval: 100 };
    const opts = {
      // Defaults
      persistent: true,
      ignoreInitial: false,
      ignorePermissionErrors: false,
      interval: 100,
      binaryInterval: 300,
      followSymlinks: true,
      usePolling: false,
      // useAsync: false,
      atomic: true,
      // NOTE: overwritten later (depends on usePolling)
      ..._opts,
      // Change format
      ignored: _opts.ignored ? arrify(_opts.ignored) : arrify([]),
      awaitWriteFinish: awf === true ? DEF_AWF : typeof awf === "object" ? { ...DEF_AWF, ...awf } : false
    };
    if (isIBMi)
      opts.usePolling = true;
    if (opts.atomic === void 0)
      opts.atomic = !opts.usePolling;
    const envPoll = process.env.CHOKIDAR_USEPOLLING;
    if (envPoll !== void 0) {
      const envLower = envPoll.toLowerCase();
      if (envLower === "false" || envLower === "0")
        opts.usePolling = false;
      else if (envLower === "true" || envLower === "1")
        opts.usePolling = true;
      else
        opts.usePolling = !!envLower;
    }
    const envInterval = process.env.CHOKIDAR_INTERVAL;
    if (envInterval)
      opts.interval = Number.parseInt(envInterval, 10);
    let readyCalls = 0;
    this._emitReady = () => {
      readyCalls++;
      if (readyCalls >= this._readyCount) {
        this._emitReady = EMPTY_FN;
        this._readyEmitted = true;
        process.nextTick(() => this.emit(EVENTS.READY));
      }
    };
    this._emitRaw = (...args) => this.emit(EVENTS.RAW, ...args);
    this._boundRemove = this._remove.bind(this);
    this.options = opts;
    this._nodeFsHandler = new NodeFsHandler(this);
    Object.freeze(opts);
  }
  _addIgnoredPath(matcher) {
    if (isMatcherObject(matcher)) {
      for (const ignored of this._ignoredPaths) {
        if (isMatcherObject(ignored) && ignored.path === matcher.path && ignored.recursive === matcher.recursive) {
          return;
        }
      }
    }
    this._ignoredPaths.add(matcher);
  }
  _removeIgnoredPath(matcher) {
    this._ignoredPaths.delete(matcher);
    if (typeof matcher === "string") {
      for (const ignored of this._ignoredPaths) {
        if (isMatcherObject(ignored) && ignored.path === matcher) {
          this._ignoredPaths.delete(ignored);
        }
      }
    }
  }
  // Public methods
  /**
   * Adds paths to be watched on an existing FSWatcher instance.
   * @param paths_ file or file list. Other arguments are unused
   */
  add(paths_, _origAdd, _internal) {
    const { cwd } = this.options;
    this.closed = false;
    this._closePromise = void 0;
    let paths = unifyPaths(paths_);
    if (cwd) {
      paths = paths.map((path14) => {
        const absPath = getAbsolutePath(path14, cwd);
        return absPath;
      });
    }
    paths.forEach((path14) => {
      this._removeIgnoredPath(path14);
    });
    this._userIgnored = void 0;
    if (!this._readyCount)
      this._readyCount = 0;
    this._readyCount += paths.length;
    Promise.all(paths.map(async (path14) => {
      const res = await this._nodeFsHandler._addToNodeFs(path14, !_internal, void 0, 0, _origAdd);
      if (res)
        this._emitReady();
      return res;
    })).then((results) => {
      if (this.closed)
        return;
      results.forEach((item) => {
        if (item)
          this.add(sysPath2.dirname(item), sysPath2.basename(_origAdd || item));
      });
    });
    return this;
  }
  /**
   * Close watchers or start ignoring events from specified paths.
   */
  unwatch(paths_) {
    if (this.closed)
      return this;
    const paths = unifyPaths(paths_);
    const { cwd } = this.options;
    paths.forEach((path14) => {
      if (!sysPath2.isAbsolute(path14) && !this._closers.has(path14)) {
        if (cwd)
          path14 = sysPath2.join(cwd, path14);
        path14 = sysPath2.resolve(path14);
      }
      this._closePath(path14);
      this._addIgnoredPath(path14);
      if (this._watched.has(path14)) {
        this._addIgnoredPath({
          path: path14,
          recursive: true
        });
      }
      this._userIgnored = void 0;
    });
    return this;
  }
  /**
   * Close watchers and remove all listeners from watched paths.
   */
  close() {
    if (this._closePromise) {
      return this._closePromise;
    }
    this.closed = true;
    this.removeAllListeners();
    const closers = [];
    this._closers.forEach((closerList) => closerList.forEach((closer) => {
      const promise = closer();
      if (promise instanceof Promise)
        closers.push(promise);
    }));
    this._streams.forEach((stream) => stream.destroy());
    this._userIgnored = void 0;
    this._readyCount = 0;
    this._readyEmitted = false;
    this._watched.forEach((dirent) => dirent.dispose());
    this._closers.clear();
    this._watched.clear();
    this._streams.clear();
    this._symlinkPaths.clear();
    this._throttled.clear();
    this._closePromise = closers.length ? Promise.all(closers).then(() => void 0) : Promise.resolve();
    return this._closePromise;
  }
  /**
   * Expose list of watched paths
   * @returns for chaining
   */
  getWatched() {
    const watchList = {};
    this._watched.forEach((entry, dir) => {
      const key = this.options.cwd ? sysPath2.relative(this.options.cwd, dir) : dir;
      const index = key || ONE_DOT;
      watchList[index] = entry.getChildren().sort();
    });
    return watchList;
  }
  emitWithAll(event, args) {
    this.emit(event, ...args);
    if (event !== EVENTS.ERROR)
      this.emit(EVENTS.ALL, event, ...args);
  }
  // Common helpers
  // --------------
  /**
   * Normalize and emit events.
   * Calling _emit DOES NOT MEAN emit() would be called!
   * @param event Type of event
   * @param path File or directory path
   * @param stats arguments to be passed with event
   * @returns the error if defined, otherwise the value of the FSWatcher instance's `closed` flag
   */
  async _emit(event, path14, stats) {
    if (this.closed)
      return;
    const opts = this.options;
    if (isWindows)
      path14 = sysPath2.normalize(path14);
    if (opts.cwd)
      path14 = sysPath2.relative(opts.cwd, path14);
    const args = [path14];
    if (stats != null)
      args.push(stats);
    const awf = opts.awaitWriteFinish;
    let pw;
    if (awf && (pw = this._pendingWrites.get(path14))) {
      pw.lastChange = /* @__PURE__ */ new Date();
      return this;
    }
    if (opts.atomic) {
      if (event === EVENTS.UNLINK) {
        this._pendingUnlinks.set(path14, [event, ...args]);
        setTimeout(() => {
          this._pendingUnlinks.forEach((entry, path15) => {
            this.emit(...entry);
            this.emit(EVENTS.ALL, ...entry);
            this._pendingUnlinks.delete(path15);
          });
        }, typeof opts.atomic === "number" ? opts.atomic : 100);
        return this;
      }
      if (event === EVENTS.ADD && this._pendingUnlinks.has(path14)) {
        event = EVENTS.CHANGE;
        this._pendingUnlinks.delete(path14);
      }
    }
    if (awf && (event === EVENTS.ADD || event === EVENTS.CHANGE) && this._readyEmitted) {
      const awfEmit = (err, stats2) => {
        if (err) {
          event = EVENTS.ERROR;
          args[0] = err;
          this.emitWithAll(event, args);
        } else if (stats2) {
          if (args.length > 1) {
            args[1] = stats2;
          } else {
            args.push(stats2);
          }
          this.emitWithAll(event, args);
        }
      };
      this._awaitWriteFinish(path14, awf.stabilityThreshold, event, awfEmit);
      return this;
    }
    if (event === EVENTS.CHANGE) {
      const isThrottled = !this._throttle(EVENTS.CHANGE, path14, 50);
      if (isThrottled)
        return this;
    }
    if (opts.alwaysStat && stats === void 0 && (event === EVENTS.ADD || event === EVENTS.ADD_DIR || event === EVENTS.CHANGE)) {
      const fullPath = opts.cwd ? sysPath2.join(opts.cwd, path14) : path14;
      let stats2;
      try {
        stats2 = await stat3(fullPath);
      } catch (err) {
      }
      if (!stats2 || this.closed)
        return;
      args.push(stats2);
    }
    this.emitWithAll(event, args);
    return this;
  }
  /**
   * Common handler for errors
   * @returns The error if defined, otherwise the value of the FSWatcher instance's `closed` flag
   */
  _handleError(error) {
    const code = error && error.code;
    if (error && code !== "ENOENT" && code !== "ENOTDIR" && (!this.options.ignorePermissionErrors || code !== "EPERM" && code !== "EACCES")) {
      this.emit(EVENTS.ERROR, error);
    }
    return error || this.closed;
  }
  /**
   * Helper utility for throttling
   * @param actionType type being throttled
   * @param path being acted upon
   * @param timeout duration of time to suppress duplicate actions
   * @returns tracking object or false if action should be suppressed
   */
  _throttle(actionType, path14, timeout) {
    if (!this._throttled.has(actionType)) {
      this._throttled.set(actionType, /* @__PURE__ */ new Map());
    }
    const action = this._throttled.get(actionType);
    if (!action)
      throw new Error("invalid throttle");
    const actionPath = action.get(path14);
    if (actionPath) {
      actionPath.count++;
      return false;
    }
    let timeoutObject;
    const clear = () => {
      const item = action.get(path14);
      const count = item ? item.count : 0;
      action.delete(path14);
      clearTimeout(timeoutObject);
      if (item)
        clearTimeout(item.timeoutObject);
      return count;
    };
    timeoutObject = setTimeout(clear, timeout);
    const thr = { timeoutObject, clear, count: 0 };
    action.set(path14, thr);
    return thr;
  }
  _incrReadyCount() {
    return this._readyCount++;
  }
  /**
   * Awaits write operation to finish.
   * Polls a newly created file for size variations. When files size does not change for 'threshold' milliseconds calls callback.
   * @param path being acted upon
   * @param threshold Time in milliseconds a file size must be fixed before acknowledging write OP is finished
   * @param event
   * @param awfEmit Callback to be called when ready for event to be emitted.
   */
  _awaitWriteFinish(path14, threshold, event, awfEmit) {
    const awf = this.options.awaitWriteFinish;
    if (typeof awf !== "object")
      return;
    const pollInterval = awf.pollInterval;
    let timeoutHandler;
    let fullPath = path14;
    if (this.options.cwd && !sysPath2.isAbsolute(path14)) {
      fullPath = sysPath2.join(this.options.cwd, path14);
    }
    const now = /* @__PURE__ */ new Date();
    const writes = this._pendingWrites;
    function awaitWriteFinishFn(prevStat) {
      statcb(fullPath, (err, curStat) => {
        if (err || !writes.has(path14)) {
          if (err && err.code !== "ENOENT")
            awfEmit(err);
          return;
        }
        const now2 = Number(/* @__PURE__ */ new Date());
        if (prevStat && curStat.size !== prevStat.size) {
          writes.get(path14).lastChange = now2;
        }
        const pw = writes.get(path14);
        const df = now2 - pw.lastChange;
        if (df >= threshold) {
          writes.delete(path14);
          awfEmit(void 0, curStat);
        } else {
          timeoutHandler = setTimeout(awaitWriteFinishFn, pollInterval, curStat);
        }
      });
    }
    if (!writes.has(path14)) {
      writes.set(path14, {
        lastChange: now,
        cancelWait: () => {
          writes.delete(path14);
          clearTimeout(timeoutHandler);
          return event;
        }
      });
      timeoutHandler = setTimeout(awaitWriteFinishFn, pollInterval);
    }
  }
  /**
   * Determines whether user has asked to ignore this path.
   */
  _isIgnored(path14, stats) {
    if (this.options.atomic && DOT_RE.test(path14))
      return true;
    if (!this._userIgnored) {
      const { cwd } = this.options;
      const ign = this.options.ignored;
      const ignored = (ign || []).map(normalizeIgnored(cwd));
      const ignoredPaths = [...this._ignoredPaths];
      const list = [...ignoredPaths.map(normalizeIgnored(cwd)), ...ignored];
      this._userIgnored = anymatch(list, void 0);
    }
    return this._userIgnored(path14, stats);
  }
  _isntIgnored(path14, stat4) {
    return !this._isIgnored(path14, stat4);
  }
  /**
   * Provides a set of common helpers and properties relating to symlink handling.
   * @param path file or directory pattern being watched
   */
  _getWatchHelpers(path14) {
    return new WatchHelper(path14, this.options.followSymlinks, this);
  }
  // Directory helpers
  // -----------------
  /**
   * Provides directory tracking objects
   * @param directory path of the directory
   */
  _getWatchedDir(directory) {
    const dir = sysPath2.resolve(directory);
    if (!this._watched.has(dir))
      this._watched.set(dir, new DirEntry(dir, this._boundRemove));
    return this._watched.get(dir);
  }
  // File helpers
  // ------------
  /**
   * Check for read permissions: https://stackoverflow.com/a/11781404/1358405
   */
  _hasReadPermissions(stats) {
    if (this.options.ignorePermissionErrors)
      return true;
    return Boolean(Number(stats.mode) & 256);
  }
  /**
   * Handles emitting unlink events for
   * files and directories, and via recursion, for
   * files and directories within directories that are unlinked
   * @param directory within which the following item is located
   * @param item      base path of item/directory
   */
  _remove(directory, item, isDirectory) {
    const path14 = sysPath2.join(directory, item);
    const fullPath = sysPath2.resolve(path14);
    isDirectory = isDirectory != null ? isDirectory : this._watched.has(path14) || this._watched.has(fullPath);
    if (!this._throttle("remove", path14, 100))
      return;
    if (!isDirectory && this._watched.size === 1) {
      this.add(directory, item, true);
    }
    const wp = this._getWatchedDir(path14);
    const nestedDirectoryChildren = wp.getChildren();
    nestedDirectoryChildren.forEach((nested) => this._remove(path14, nested));
    const parent = this._getWatchedDir(directory);
    const wasTracked = parent.has(item);
    parent.remove(item);
    if (this._symlinkPaths.has(fullPath)) {
      this._symlinkPaths.delete(fullPath);
    }
    let relPath = path14;
    if (this.options.cwd)
      relPath = sysPath2.relative(this.options.cwd, path14);
    if (this.options.awaitWriteFinish && this._pendingWrites.has(relPath)) {
      const event = this._pendingWrites.get(relPath).cancelWait();
      if (event === EVENTS.ADD)
        return;
    }
    this._watched.delete(path14);
    this._watched.delete(fullPath);
    const eventName = isDirectory ? EVENTS.UNLINK_DIR : EVENTS.UNLINK;
    if (wasTracked && !this._isIgnored(path14))
      this._emit(eventName, path14);
    this._closePath(path14);
  }
  /**
   * Closes all watchers for a path
   */
  _closePath(path14) {
    this._closeFile(path14);
    const dir = sysPath2.dirname(path14);
    this._getWatchedDir(dir).remove(sysPath2.basename(path14));
  }
  /**
   * Closes only file-specific watchers
   */
  _closeFile(path14) {
    const closers = this._closers.get(path14);
    if (!closers)
      return;
    closers.forEach((closer) => closer());
    this._closers.delete(path14);
  }
  _addPathCloser(path14, closer) {
    if (!closer)
      return;
    let list = this._closers.get(path14);
    if (!list) {
      list = [];
      this._closers.set(path14, list);
    }
    list.push(closer);
  }
  _readdirp(root, opts) {
    if (this.closed)
      return;
    const options = { type: EVENTS.ALL, alwaysStat: true, lstat: true, ...opts, depth: 0 };
    let stream = readdirp(root, options);
    this._streams.add(stream);
    stream.once(STR_CLOSE, () => {
      stream = void 0;
    });
    stream.once(STR_END, () => {
      if (stream) {
        this._streams.delete(stream);
        stream = void 0;
      }
    });
    return stream;
  }
};
function watch(paths, options = {}) {
  const watcher = new FSWatcher(options);
  watcher.add(paths);
  return watcher;
}
var esm_default = { watch, FSWatcher };

// packages/core/src/project-index.ts
import path7 from "node:path";
var ASSET_REFERENCE_RE = /\\includegraphics\*?(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g;
var MAX_ASSET_REFERENCES_PER_FILE = 1024;
function emptyFileMetadata() {
  return {
    hash: null,
    normalizedHash: null,
    mainScore: null,
    title: null,
    assets: [],
    outline: null
  };
}
function extractAssetReferences(sourceRel, content) {
  const out = [];
  const dir = path7.posix.dirname(sourceRel);
  const baseDir = dir === "." ? "" : dir;
  let match;
  ASSET_REFERENCE_RE.lastIndex = 0;
  while ((match = ASSET_REFERENCE_RE.exec(content)) !== null) {
    if (out.length >= MAX_ASSET_REFERENCES_PER_FILE) break;
    const raw = (match[1] ?? "").trim();
    if (!raw || raw.length > 512 || raw.includes("\\") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) continue;
    const joined = baseDir ? `${baseDir}/${raw}` : raw;
    let rel;
    try {
      rel = normalizeRelativePath(joined);
    } catch {
      continue;
    }
    const candidates = hasAllowedAssetExtension(rel) ? [rel] : [".pdf", ".png", ".jpg", ".jpeg", ".eps"].map((ext) => `${rel}${ext}`);
    for (const candidate of candidates) {
      if (out.length >= MAX_ASSET_REFERENCES_PER_FILE) break;
      if (!hasAllowedAssetExtension(candidate)) continue;
      if (isForbiddenRelativePath(candidate)) continue;
      out.push(candidate);
    }
  }
  return out;
}
function buildFileMetadata(rel, buf, rootReal) {
  const hash = sha256Hex(buf);
  if (!rel.toLowerCase().endsWith(".tex")) {
    return {
      hash,
      normalizedHash: null,
      mainScore: null,
      title: null,
      assets: [],
      outline: null
    };
  }
  const content = buf.toString("utf8");
  const normalizedHash = content.includes("\r\n") || content.includes("\uFFFD") ? sha256Hex(content.replace(/\r\n/g, "\n")) : hash;
  const mainScore = scoreMainCandidate(rel, content);
  const title = mainScore >= 0 ? extractDocumentTitle(content) : null;
  const assets = [
    ...new Set(extractAssetReferences(rel, content).filter((asset) => !isNestedRepositoryPath(rootReal, asset)))
  ];
  return {
    hash,
    normalizedHash,
    mainScore,
    title,
    assets,
    outline: extractOutlineEvents(content)
  };
}
var ProjectIndex = class {
  entries = /* @__PURE__ */ new Map();
  texByHash = /* @__PURE__ */ new Map();
  dirty = /* @__PURE__ */ new Set();
  resetting = false;
  revision = 0;
  /** Track changes against the existing index, without a second hash table for word counts. */
  get texRevision() {
    return this.revision;
  }
  beginReset() {
    this.resetting = true;
  }
  endReset() {
    this.resetting = false;
  }
  reset(entries, keepDirty = []) {
    const previous = this.entries;
    this.entries = new Map(entries);
    this.texByHash.clear();
    let changed = false;
    for (const [rel, meta] of this.entries) {
      this.addReverse(rel, meta);
      if (!changed && previous.get(rel)?.hash !== meta.hash && rel.toLowerCase().endsWith(".tex")) changed = true;
    }
    if (!changed) {
      for (const rel of previous.keys()) {
        if (!this.entries.has(rel) && rel.toLowerCase().endsWith(".tex")) {
          changed = true;
          break;
        }
      }
    }
    if (changed) this.revision++;
    this.dirty = new Set(keepDirty);
  }
  addReverse(rel, meta) {
    if (!meta.normalizedHash || !rel.toLowerCase().endsWith(".tex")) return;
    let set = this.texByHash.get(meta.normalizedHash);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      this.texByHash.set(meta.normalizedHash, set);
    }
    set.add(rel);
  }
  removeReverse(rel) {
    const previous = this.entries.get(rel);
    if (!previous?.normalizedHash) return;
    const set = this.texByHash.get(previous.normalizedHash);
    if (!set) return;
    set.delete(rel);
    if (set.size === 0) this.texByHash.delete(previous.normalizedHash);
  }
  setEntry(rel, meta) {
    if (this.entries.get(rel)?.hash !== meta.hash && rel.toLowerCase().endsWith(".tex")) this.revision++;
    this.removeReverse(rel);
    this.entries.set(rel, meta);
    this.addReverse(rel, meta);
  }
  deleteEntry(rel) {
    this.removeReverse(rel);
    if (this.entries.delete(rel) && rel.toLowerCase().endsWith(".tex")) this.revision++;
  }
  get(rel) {
    return this.entries.get(rel);
  }
  paths() {
    return [...this.entries.keys()].sort((a, b) => a.localeCompare(b));
  }
  outlineEvents(rel) {
    const meta = this.entries.get(rel);
    if (!meta || meta.outline === null) return null;
    return meta.outline;
  }
  markDirty(rel) {
    this.dirty.add(rel);
  }
  clearDirty(rel) {
    this.dirty.delete(rel);
  }
  isDirty(rel) {
    return this.dirty.has(rel);
  }
  /**
   * Returns all allowed .tex paths whose CRLF-normalized UTF-8 source hash matches. Dirty or
   * in-flight entries are omitted conservatively; a full scan reset returns no stale matches.
   */
  findTexCandidates(normalizedSha256) {
    if (this.resetting || typeof normalizedSha256 !== "string" || normalizedSha256.length === 0) {
      return [];
    }
    const matches = this.texByHash.get(normalizedSha256);
    if (!matches) return [];
    return [...matches].filter((rel) => !this.dirty.has(rel)).sort((a, b) => a.localeCompare(b));
  }
};
function buildOutlineFromIndex(index, mainFile) {
  if (!mainFile) return [];
  const maxDepth = 64;
  const maxSections = 4096;
  let remainingEvents = 32768;
  if (!index.get(mainFile)) return [];
  const items = [];
  const visiting = /* @__PURE__ */ new Set();
  const resolvedCache = /* @__PURE__ */ new Map();
  const resolveInclude = (currentFile, rawTarget) => {
    const key = `${currentFile}\0${rawTarget}`;
    if (resolvedCache.has(key)) return resolvedCache.get(key) ?? null;
    const result = resolveTexInclude(currentFile, rawTarget, (candidate) => Boolean(index.get(candidate)));
    resolvedCache.set(key, result);
    return result;
  };
  const visit = (fileRel) => {
    if (visiting.has(fileRel) || visiting.size >= maxDepth) return;
    visiting.add(fileRel);
    const events = index.outlineEvents(fileRel);
    if (events === null) {
      visiting.delete(fileRel);
      return;
    }
    for (const event of events) {
      if (--remainingEvents < 0 || items.length >= maxSections) break;
      if (event.kind === "section") {
        items.push({ level: event.level, title: event.title, file: fileRel, line: event.line });
      } else {
        const included = resolveInclude(fileRel, event.target);
        if (included) visit(included);
      }
    }
    visiting.delete(fileRel);
  };
  visit(mainFile);
  return items;
}

// packages/core/src/revision-store.ts
import crypto2 from "node:crypto";
import fs6 from "node:fs/promises";
import path8 from "node:path";
var MAX_REVISION_RANGE_BYTES = 384 * 1024;
var REVISION_RE = /^[a-z0-9][a-z0-9-]{3,63}$/;
var RevisionStore = class {
  constructor(projectStateDir) {
    this.projectStateDir = projectStateDir;
    this.revisionDir = path8.join(projectStateDir, "revisions");
  }
  revisionDir;
  revisionCounter = 0;
  revisionPath(rev, ext) {
    return path8.join(this.revisionDir, `${rev}${ext}`);
  }
  lastSuccessMetaPath() {
    return path8.join(this.projectStateDir, "last-success.json");
  }
  async restoreLastSuccess() {
    try {
      const raw = await fs6.readFile(this.lastSuccessMetaPath(), "utf8");
      const meta = JSON.parse(raw);
      if (typeof meta.rev === "string" && REVISION_RE.test(meta.rev) && typeof meta.mainFile === "string" && (meta.engine === "pdflatex" || meta.engine === "xelatex" || meta.engine === "lualatex") && typeof meta.builtAt === "number") {
        const pdf = this.revisionPath(meta.rev, ".pdf");
        const stat4 = await fs6.stat(pdf);
        if (!stat4.isFile() || stat4.size === 0) return null;
        let hasSynctex = false;
        try {
          await fs6.access(this.revisionPath(meta.rev, ".synctex.gz"));
          hasSynctex = true;
        } catch {
          hasSynctex = false;
        }
        return {
          rev: meta.rev,
          mainFile: meta.mainFile,
          engine: meta.engine,
          builtAt: meta.builtAt,
          hasSynctex
        };
      }
      return null;
    } catch {
      return null;
    }
  }
  async persistLastSuccess(meta) {
    const file = this.lastSuccessMetaPath();
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs6.mkdir(path8.dirname(file), { recursive: true });
    await fs6.writeFile(tmp, `${JSON.stringify(meta, null, 2)}
`, "utf8");
    await fs6.rename(tmp, file);
  }
  async pruneRevisions(protectedRev, keep = 6) {
    try {
      const entries = await fs6.readdir(this.revisionDir);
      const groups = /* @__PURE__ */ new Map();
      for (const name of entries) {
        const base = name.split(".")[0] ?? "";
        if (!REVISION_RE.test(base)) continue;
        const list = groups.get(base) ?? [];
        list.push(name);
        groups.set(base, list);
      }
      const revs = [...groups.keys()].sort((a, b) => {
        const [timeA, , sequenceA] = a.split("-");
        const [timeB, , sequenceB] = b.split("-");
        return parseInt(timeB, 36) - parseInt(timeA, 36) || parseInt(sequenceB || "0", 36) - parseInt(sequenceA || "0", 36);
      });
      const remove = revs.slice(keep);
      for (const rev of remove) {
        if (protectedRev === rev) continue;
        for (const name of groups.get(rev) ?? []) {
          await fs6.rm(path8.join(this.revisionDir, name), { force: true });
        }
      }
    } catch {
    }
  }
  async storeRevision(pdfSrc, synctexSrc, mainFile, engine) {
    await fs6.mkdir(this.revisionDir, { recursive: true });
    this.revisionCounter++;
    const rev = `${Date.now().toString(36)}-${crypto2.randomBytes(4).toString("hex")}-${this.revisionCounter.toString(36)}`;
    const pdfDest = this.revisionPath(rev, ".pdf");
    const synctexDest = this.revisionPath(rev, ".synctex.gz");
    await fs6.copyFile(pdfSrc, pdfDest);
    let hasSynctex = false;
    try {
      await fs6.copyFile(synctexSrc, synctexDest);
      hasSynctex = true;
    } catch {
      await fs6.rm(synctexDest, { force: true }).catch(() => void 0);
    }
    if (hasSynctex && !await fileExists(synctexDest)) hasSynctex = false;
    const meta = { rev, mainFile, engine, builtAt: Date.now(), hasSynctex };
    await fs6.writeFile(this.revisionPath(rev, ".json"), `${JSON.stringify(meta, null, 2)}
`, "utf8");
    return meta;
  }
  async getRevisionFile(rev, kind) {
    if (!REVISION_RE.test(rev)) return null;
    const file = kind === "pdf" ? this.revisionPath(rev, ".pdf") : kind === "synctex" ? this.revisionPath(rev, ".synctex.gz") : this.revisionPath(rev, ".json");
    if (!await fileExists(file)) return null;
    return file;
  }
  async getRevisionMeta(rev) {
    const file = await this.getRevisionFile(rev, "meta");
    if (!file) return null;
    try {
      const meta = JSON.parse(await fs6.readFile(file, "utf8"));
      if (typeof meta.rev !== "string" || meta.rev !== rev) return null;
      if (typeof meta.mainFile !== "string") return null;
      if (meta.engine !== "pdflatex" && meta.engine !== "xelatex" && meta.engine !== "lualatex") return null;
      return {
        rev,
        mainFile: meta.mainFile,
        engine: meta.engine,
        builtAt: typeof meta.builtAt === "number" ? meta.builtAt : 0,
        hasSynctex: Boolean(meta.hasSynctex)
      };
    } catch {
      return null;
    }
  }
  /**
   * Reads a bounded byte range of a stored PDF revision. Used by the Orca adapter to transfer
   * real revision bytes in chunks small enough for host request/response limits.
   */
  async readRevisionRange(rev, offset, length) {
    if (!REVISION_RE.test(rev)) return null;
    if (!Number.isSafeInteger(offset) || offset < 0) return null;
    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_REVISION_RANGE_BYTES) return null;
    const file = await this.getRevisionFile(rev, "pdf");
    if (!file) return null;
    let handle;
    try {
      handle = await fs6.open(file, "r");
      const stat4 = await handle.stat();
      if (!stat4.isFile()) return null;
      if (offset >= stat4.size) return { bytes: Buffer.alloc(0), size: stat4.size, offset };
      const toRead = Math.min(length, stat4.size - offset);
      const buf = Buffer.alloc(toRead);
      const { bytesRead } = await handle.read(buf, 0, toRead, offset);
      return { bytes: buf.subarray(0, bytesRead), size: stat4.size, offset };
    } catch {
      return null;
    } finally {
      await handle?.close().catch(() => void 0);
    }
  }
  /** Resolves the stored PDF and its paired SyncTeX file (gzip or plain) for a revision. */
  async getSyncFiles(rev) {
    if (!REVISION_RE.test(rev)) return null;
    const pdfPath = this.revisionPath(rev, ".pdf");
    if (!await fileExists(pdfPath)) return null;
    let synctexPath = this.revisionPath(rev, ".synctex.gz");
    let has = await fileExists(synctexPath);
    if (!has) {
      const alt = this.revisionPath(rev, ".synctex");
      if (await fileExists(alt)) {
        synctexPath = alt;
        has = true;
      }
    }
    return { pdfPath, synctexPath: has ? synctexPath : null };
  }
  /** Requires a usable PDF + SyncTeX pair, raising the session's sync errors otherwise. */
  async requireSyncFiles(rev) {
    const files = await this.getSyncFiles(rev);
    if (!files) throw new ProjectError("sync_unavailable", "Compile again to generate a PDF.");
    if (!files.synctexPath) {
      throw new ProjectError("sync_unavailable", "Compile again to generate SyncTeX data.");
    }
    return { pdfPath: files.pdfPath, synctexPath: files.synctexPath };
  }
};
async function fileExists(p) {
  try {
    const stat4 = await fs6.stat(p);
    return stat4.isFile();
  } catch {
    return false;
  }
}

// packages/core/src/project-session.ts
var REMOTE_PROTOCOL_VERSION = 2;
var MAX_EDITABLE_BYTES = 5 * 1024 * 1024;
var DEFAULT_DEBOUNCE_MS = 400;
var AUTOMATIC_COMPILES = /* @__PURE__ */ new Set(["external", "config"]);
var ProjectSession = class _ProjectSession {
  rootReal;
  projectName;
  stateDir;
  projectStateDir;
  revisionDir;
  serverVersion;
  configStore;
  emitter = new EventEmitter2();
  externalDebounceMs;
  watchEnabledOption;
  workspaceAnchor;
  nestedProjectExcludes;
  config = { ...DEFAULT_PROJECT_CONFIG };
  files = [];
  sourceFiles = [];
  knownHashes = /* @__PURE__ */ new Map();
  mainCandidates = [];
  mainFile = null;
  mainSource = "none";
  outline = [];
  compile = {
    status: "idle",
    running: false,
    queued: false,
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    mainFile: null,
    engine: "pdflatex",
    diagnostics: [],
    errorSummary: null,
    logTail: "",
    pdfRev: null,
    lastSuccess: null,
    runCount: 0,
    pdfStale: false
  };
  lastSuccess = null;
  lastLog = "";
  watcher = null;
  referencedAssets = /* @__PURE__ */ new Set();
  knownAssetHashes = /* @__PURE__ */ new Map();
  initialAssets = /* @__PURE__ */ new Map();
  closed = false;
  initialized = false;
  currentRun = null;
  queued = false;
  queuedReason = null;
  externalCompileTimer = null;
  refreshTimer = null;
  configChain = Promise.resolve();
  refreshChain = Promise.resolve();
  idleWaiters = [];
  revisions;
  index = new ProjectIndex();
  changeCounter = 0;
  changeVersions = /* @__PURE__ */ new Map();
  pendingChanges = /* @__PURE__ */ new Map();
  constructor(options, scope = { workspaceAnchor: null, nestedProjects: options.nestedProjects ?? [] }) {
    this.rootReal = options.root;
    this.projectName = path9.basename(options.root);
    this.stateDir = path9.resolve(options.stateDir);
    this.projectStateDir = path9.join(options.stateDir, "projects", projectIdFor(options.root));
    this.revisions = new RevisionStore(this.projectStateDir);
    this.revisionDir = this.revisions.revisionDir;
    this.serverVersion = options.serverVersion ?? version;
    this.configStore = options.configStore ?? new FileProjectConfigStore(this.stateDir);
    this.externalDebounceMs = options.externalDebounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.watchEnabledOption = options.watch !== false;
    this.workspaceAnchor = scope.workspaceAnchor;
    this.nestedProjectExcludes = normalizeNestedProjects(scope.nestedProjects);
  }
  static async open(options) {
    let root;
    try {
      root = await fs7.realpath(options.root);
      if (!(await fs7.stat(root)).isDirectory()) throw new Error("not a directory");
    } catch {
      throw new ProjectError("not_found", "Project directory does not exist or cannot be accessed.");
    }
    if (options.pinRoot && root !== path9.resolve(options.root)) {
      throw new ProjectError("symlink", "Project directory changed while opening.");
    }
    const stateDir2 = await resolveStateDir(options.stateDir, root);
    const session = new _ProjectSession({ ...options, root, stateDir: stateDir2 });
    await session.init();
    return session;
  }
  /**
   * Opens a workspace-scoped child session. The requested root path must already be the canonical
   * directory inside the immutable workspace anchor; a replaced directory is never silently rebound.
   */
  static async openScoped(options, scope) {
    const anchor = scope.workspaceAnchor;
    const expected = path9.resolve(options.root);
    if (expected !== anchor && !isInsideRoot(anchor, expected)) {
      throw new ProjectError("outside_project", "Project directory escapes the workspace root.");
    }
    const failure = await checkRootIdentity(expected, anchor);
    if (failure) throw new ProjectError(failure.code, failure.message);
    const stateDir2 = await resolveStateDir(options.stateDir, expected);
    const session = new _ProjectSession(
      { ...options, root: expected, stateDir: stateDir2 },
      { workspaceAnchor: anchor, nestedProjects: scope.nestedProjects ?? [] }
    );
    await session.init();
    return session;
  }
  async init() {
    const stored = await this.configStore.load(this.rootReal);
    if (stored) {
      this.config = {
        main: stored.main ?? null,
        engine: stored.engine ?? DEFAULT_PROJECT_CONFIG.engine,
        compileMode: stored.compileMode ?? DEFAULT_PROJECT_CONFIG.compileMode,
        trusted: stored.trusted ?? false
      };
    }
    await fs7.mkdir(this.revisionDir, { recursive: true });
    await this.restoreLastSuccess();
    await this.refreshDerived();
    this.compile.mainFile = this.mainFile;
    this.compile.engine = this.config.engine;
    this.syncPdfState();
    if (this.watchEnabledOption) await this.startWatcher();
    this.initialized = true;
  }
  get projectBuildRoot() {
    return path9.join(this.projectStateDir, "build");
  }
  async verifyRootIdentity() {
    const failure = await checkRootIdentity(this.rootReal, this.workspaceAnchor);
    if (failure) throw new ProjectError(failure.code, failure.message);
  }
  verifyRootIdentitySync() {
    const failure = checkRootIdentitySync(this.rootReal, this.workspaceAnchor);
    if (failure) throw new ProjectError(failure.code, failure.message);
  }
  rootIdentityValidSync() {
    return checkRootIdentitySync(this.rootReal, this.workspaceAnchor) === null;
  }
  isInNestedProject(rel) {
    for (const prefix of this.nestedProjectExcludes) {
      if (rel === prefix || rel.startsWith(`${prefix}/`)) return true;
    }
    return false;
  }
  /**
   * Updates the child-relative directories of separate detected nested projects. Used by the
   * workspace session after rediscovery so parent selections never offer nested project mains.
   */
  setNestedProjects(projects) {
    const normalized = normalizeNestedProjects(projects);
    const run = this.refreshChain.then(async () => {
      if (this.closed) return;
      if (sameProjects(this.nestedProjectExcludes, normalized)) return;
      this.nestedProjectExcludes = normalized;
      if (this.workspaceAnchor === null) {
        this.clearExternalCompileTimer();
        if (this.currentRun && this.isInNestedProject(this.currentRun.mainFile)) this.stopCompile();
        await this.scanAndParse();
        this.emitState();
        return;
      }
      await this.clearStalePinnedMain();
      if (this.closed) return;
      this.applyDerivedFromIndex();
      this.emitState();
    });
    this.refreshChain = run.catch(() => void 0);
    return run;
  }
  buildDirFor(mainFile, engine) {
    const key = sha256Hex(`${engine}|${mainFile}`).slice(0, 10);
    return path9.join(this.projectBuildRoot, key);
  }
  async restoreLastSuccess() {
    const restored = await this.revisions.restoreLastSuccess();
    if (!restored) {
      this.lastSuccess = null;
      return;
    }
    this.lastSuccess = restored;
    this.compile.lastSuccess = {
      rev: restored.rev,
      mainFile: restored.mainFile,
      engine: restored.engine,
      at: restored.builtAt
    };
    this.compile.pdfRev = restored.rev;
  }
  // ---------------------------------------------------------------- events
  on(event, listener) {
    this.emitter.on(event, listener);
    return () => this.emitter.off(event, listener);
  }
  emitState() {
    if (this.closed) return;
    try {
      this.emitter.emit("state", this.getState());
    } catch {
    }
  }
  // --------------------------------------------------------------- scanning
  scheduleRefresh() {
    if (this.closed) return;
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshPending().then(() => this.emitState()).catch(() => void 0);
    }, 100);
  }
  /** Full project discovery. Manual refresh and initial open always read the complete tree. */
  async refreshDerived() {
    const run = this.refreshChain.then(() => this.scanAndParse());
    this.refreshChain = run.catch(() => void 0);
    await run;
  }
  /** Applies only the source paths whose saved or watched changes are pending. */
  refreshPending() {
    const run = this.refreshChain.then(() => this.processPendingChanges());
    this.refreshChain = run.catch(() => void 0);
    return run;
  }
  /** Recomputes derived session state from the index without reading project files. */
  refreshStateFromIndex() {
    const run = this.refreshChain.then(() => {
      if (this.closed) return;
      const previousMain = this.mainFile;
      this.resolveMain();
      if (this.mainFile !== previousMain) this.outline = buildOutlineFromIndex(this.index, this.mainFile);
      this.compile.mainFile = this.mainFile;
      this.compile.engine = this.config.engine;
      this.syncPdfState();
    });
    this.refreshChain = run.catch(() => void 0);
    return run;
  }
  async scanAndParse() {
    if (this.closed) return;
    await this.verifyRootIdentity();
    this.index.beginReset();
    try {
      const { files } = await walkProjectFiles(this.rootReal, { pinRoot: true });
      const entries = /* @__PURE__ */ new Map();
      const readVersions = /* @__PURE__ */ new Map();
      const scanFile = async (rel) => {
        if (this.workspaceAnchor === null && this.isInNestedProject(rel)) return;
        const versionBefore = this.changeVersions.get(rel) ?? 0;
        const metadata = await this.readPathMetadata(rel);
        const versionAfter = this.changeVersions.get(rel) ?? 0;
        if (metadata === null) {
          if (this.pendingChanges.has(rel)) return;
          entries.set(rel, emptyFileMetadata());
        } else {
          entries.set(rel, metadata);
        }
        if (versionBefore === versionAfter) readVersions.set(rel, versionAfter);
      };
      const concurrency = 4;
      for (let offset = 0; offset < files.length; offset += concurrency) {
        if (this.closed) return;
        await Promise.all(files.slice(offset, offset + concurrency).map(scanFile));
      }
      for (const [rel, pending] of [...this.pendingChanges]) {
        const readVersion = readVersions.get(rel);
        if (readVersion !== void 0 && pending.version <= readVersion) {
          this.pendingChanges.delete(rel);
          this.index.clearDirty(rel);
        }
      }
      this.index.reset(entries, new Set(this.pendingChanges.keys()));
      for (const rel of [...this.changeVersions.keys()]) {
        if (!entries.has(rel) && !this.pendingChanges.has(rel)) this.changeVersions.delete(rel);
      }
      await this.clearStalePinnedMain();
    } finally {
      this.index.endReset();
    }
    if (this.pendingChanges.size > 0) {
      await this.processPendingChanges();
    } else {
      this.applyDerivedFromIndex();
    }
  }
  /** Removes a pinned main that no longer exists as an allowed own main inside the project. */
  async clearStalePinnedMain() {
    const pinned = this.config.main;
    if (!pinned || this.pendingChanges.has(pinned)) return;
    let exists = false;
    if (!this.isInNestedProject(pinned)) {
      try {
        const resolved = await resolveAllowedProjectPath(this.rootReal, pinned, {
          extensions: [".tex"],
          pinRoot: true
        });
        exists = resolved.rel === pinned;
      } catch {
      }
    }
    if (!exists) this.forgetPinnedMain(pinned);
  }
  forgetPinnedMain(rel) {
    if (this.config.main !== rel) return;
    this.config = { ...this.config, main: null };
    const persist = this.configChain.then(async () => {
      try {
        await this.verifyRootIdentity();
        await patchStoredConfig(this.configStore, this.rootReal, { main: null }, rel);
      } catch {
      }
    });
    this.configChain = persist.then(
      () => void 0,
      () => void 0
    );
  }
  /**
   * Reads one allowed source path into bounded metadata. Returns null when the path no longer
   * exists or is not an allowed regular file inside the project root.
   */
  async readPathMetadata(rel) {
    if (!rel || isForbiddenRelativePath(rel) || isNestedRepositoryPath(this.rootReal, rel)) return null;
    const abs = path9.join(this.rootReal, ...rel.split("/"));
    let lstat3;
    try {
      lstat3 = await fs7.lstat(abs);
    } catch {
      return null;
    }
    if (lstat3.isSymbolicLink() || !lstat3.isFile()) return null;
    let real;
    try {
      real = await fs7.realpath(abs);
    } catch {
      return null;
    }
    if (!isInsideRoot(this.rootReal, real)) return null;
    const realRel = toPosix(path9.relative(this.rootReal, real));
    if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(this.rootReal, realRel)) return null;
    if (lstat3.size > MAX_EDITABLE_BYTES) return emptyFileMetadata();
    let buf;
    try {
      buf = await fs7.readFile(real);
    } catch {
      return emptyFileMetadata();
    }
    if (buf.length > MAX_EDITABLE_BYTES) return emptyFileMetadata();
    return buildFileMetadata(rel, buf, this.rootReal);
  }
  noteSourceChange(rel, buffer) {
    const version2 = ++this.changeCounter;
    this.changeVersions.set(rel, version2);
    this.pendingChanges.set(rel, buffer ? { version: version2, buffer } : { version: version2 });
    this.index.markDirty(rel);
  }
  async processPendingChanges() {
    if (this.closed) return;
    let mutated = false;
    let guard = 0;
    while (this.pendingChanges.size > 0 && guard++ < 1e3) {
      if (this.closed) break;
      const batch = [...this.pendingChanges.entries()];
      for (const [rel, pending] of batch) {
        if (this.closed) break;
        if (this.pendingChanges.get(rel)?.version !== pending.version) continue;
        let metadata;
        if (pending.buffer) {
          metadata = buildFileMetadata(rel, pending.buffer, this.rootReal);
        } else {
          metadata = await this.readPathMetadata(rel);
        }
        if (this.pendingChanges.get(rel)?.version !== pending.version) continue;
        if (metadata === null) {
          this.index.deleteEntry(rel);
          this.forgetPinnedMain(rel);
        } else {
          this.index.setEntry(rel, metadata);
        }
        this.pendingChanges.delete(rel);
        this.index.clearDirty(rel);
        mutated = true;
      }
    }
    if (mutated) this.applyDerivedFromIndex();
  }
  /** Rebuilds candidates, tree, hashes, assets, main selection, outline and PDF staleness. */
  applyDerivedFromIndex() {
    const paths = this.index.paths();
    const hashes = /* @__PURE__ */ new Map();
    const candidates = [];
    const assets = /* @__PURE__ */ new Set();
    for (const rel of paths) {
      const pending = this.pendingChanges.get(rel);
      if (pending && !pending.buffer) continue;
      const meta = this.index.get(rel);
      if (!meta) continue;
      if (meta.hash !== null) hashes.set(rel, meta.hash);
      if (meta.mainScore !== null && meta.mainScore >= 0 && !this.isInNestedProject(rel)) {
        candidates.push({ file: rel, score: meta.mainScore, title: meta.title });
      }
      for (const asset of meta.assets) assets.add(asset);
    }
    candidates.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
    this.sourceFiles = paths;
    this.files = buildFileTree(paths, collectUsefulDirs(paths));
    this.knownHashes = hashes;
    for (const previous of this.referencedAssets) {
      if (!assets.has(previous)) {
        this.initialAssets.delete(previous);
        this.knownAssetHashes.delete(previous);
      }
    }
    this.referencedAssets = assets;
    this.mainCandidates = candidates;
    this.resolveMain();
    this.outline = buildOutlineFromIndex(this.index, this.mainFile);
    this.compile.mainFile = this.mainFile;
    this.compile.engine = this.config.engine;
    this.syncPdfState();
  }
  resolveMain() {
    if (this.config.main && this.sourceFiles.includes(this.config.main) && !this.isInNestedProject(this.config.main)) {
      this.mainFile = this.config.main;
      this.mainSource = "pinned";
      return;
    }
    const top = this.mainCandidates[0];
    if (top) {
      this.mainFile = top.file;
      this.mainSource = "auto";
    } else {
      this.mainFile = null;
      this.mainSource = "none";
      this.queued = this.compile.queued = false;
      this.queuedReason = null;
    }
  }
  /** Returns allowed .tex paths whose CRLF-normalized UTF-8 source hash matches. */
  findTexCandidates(normalizedSha256) {
    return this.index.findTexCandidates(normalizedSha256);
  }
  // --------------------------------------------------------------- reading
  async readFile(relInput) {
    await this.verifyRootIdentity();
    const resolved = await this.resolveProjectPath(relInput, { extensions: ALLOWED_SOURCE_EXTENSIONS });
    let buf;
    let stat4;
    try {
      buf = await fs7.readFile(resolved.abs);
      stat4 = await fs7.stat(resolved.abs);
    } catch {
      throw new ProjectError("not_found", "File not found.");
    }
    if (buf.length > MAX_EDITABLE_BYTES) {
      throw new ProjectError("too_large", "File is too large to open in the editor.");
    }
    const content = buf.toString("utf8");
    const hash = sha256Hex(buf);
    return { path: resolved.rel, content, hash, mtimeMs: stat4.mtimeMs, size: stat4.size };
  }
  async resolveProjectPath(relInput, options = {}) {
    try {
      return await resolveAllowedProjectPath(this.rootReal, relInput, { ...options, pinRoot: true });
    } catch (err) {
      if (err instanceof PathError) throw new ProjectError(err.code, err.message);
      throw err;
    }
  }
  // --------------------------------------------------------------- config
  updateConfig(patch) {
    const update = this.configChain.then(() => this.persistConfig(patch));
    this.configChain = update.then(
      () => void 0,
      () => void 0
    );
    return update;
  }
  async persistConfig(patch) {
    if (this.closed) throw new ProjectError("bad_request", "Project session is closed.");
    if (!patch || typeof patch !== "object") throw new ProjectError("bad_request", "Invalid config");
    await this.verifyRootIdentity();
    const normalized = { ...patch };
    if (typeof patch.main === "string") {
      const resolved = await this.resolveProjectPath(patch.main, {
        extensions: [".tex"]
      });
      if (this.isInNestedProject(resolved.rel)) {
        throw new ProjectError("not_allowed", "The main file belongs to a separate nested project.");
      }
      normalized.main = resolved.rel;
    }
    let next;
    try {
      next = await patchStoredConfig(this.configStore, this.rootReal, normalized);
    } catch (err) {
      if (err instanceof PathError) throw new ProjectError(err.code, err.message);
      if (err instanceof ProjectError) throw err;
      throw new ProjectError("bad_request", err instanceof Error ? err.message : String(err));
    }
    const previous = this.config;
    this.config = next;
    if (!next.trusted) {
      this.clearExternalCompileTimer();
      this.queued = false;
      this.queuedReason = null;
      this.compile.queued = false;
    } else if (next.compileMode === "manual") {
      this.clearExternalCompileTimer();
      if (AUTOMATIC_COMPILES.has(this.queuedReason ?? "")) {
        this.queued = false;
        this.queuedReason = null;
        this.compile.queued = false;
      }
    }
    await this.refreshStateFromIndex();
    this.emitState();
    const mainChanged = previous.main !== next.main || previous.engine !== next.engine;
    if (mainChanged && this.mainFile && this.config.trusted && this.config.compileMode !== "manual") {
      this.enqueueCompile("config");
    }
    return this.config;
  }
  // ------------------------------------------------------------- watching
  async startWatcher() {
    await this.verifyRootIdentity();
    const ignored = (candidate) => {
      const rel = toPosix(path9.relative(this.rootReal, candidate));
      if (!rel || rel === "" || rel.startsWith("..")) return false;
      const segments = rel.split("/");
      if (segments.some((s) => s.startsWith(".") || s === "node_modules")) return true;
      if (segments.some((s) => isForbiddenSegment(s))) return true;
      if (isNestedRepositoryPath(this.rootReal, rel)) return true;
      const base = segments[segments.length - 1] ?? "";
      if (isBuildArtifactName(base)) return true;
      let isDir;
      try {
        const stat4 = fsSync3.lstatSync(candidate);
        if (stat4.isSymbolicLink()) return true;
        isDir = stat4.isDirectory();
        if (!this.initialized && stat4.isFile() && this.referencedAssets.has(rel) && !this.initialAssets.has(rel)) {
          this.initialAssets.set(rel, stat4);
        }
      } catch {
        isDir = !base.includes(".");
      }
      if (isDir) return hasGitMarker(candidate);
      return !(hasAllowedExtension(rel) || hasAllowedAssetExtension(rel));
    };
    try {
      this.watcher = esm_default.watch(this.rootReal, {
        ignored,
        ignoreInitial: true,
        persistent: true,
        followSymlinks: false,
        awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
        depth: 20
      });
      this.watcher.on("add", (p) => void this.handleFsEvent(p, "change"));
      this.watcher.on("change", (p) => void this.handleFsEvent(p, "change"));
      this.watcher.on("unlink", (p) => void this.handleFsEvent(p, "unlink"));
      this.watcher.on("error", () => void 0);
      await new Promise((resolve3) => {
        const timer = setTimeout(resolve3, 1500);
        this.watcher?.once("ready", () => {
          clearTimeout(timer);
          resolve3();
        });
      });
    } catch {
      this.watcher = null;
    }
  }
  async handleFsEvent(absPath, kind) {
    if (this.closed) return;
    if (!this.rootIdentityValidSync()) return;
    if (!absPath.startsWith(this.rootReal + path9.sep)) return;
    const rel = toPosix(path9.relative(this.rootReal, absPath));
    if (!rel || isForbiddenRelativePath(rel) || isNestedRepositoryPath(this.rootReal, rel)) return;
    if (this.workspaceAnchor === null && this.isInNestedProject(rel)) return;
    if (isBuildArtifactName(path9.posix.basename(rel))) return;
    const isSource = hasAllowedExtension(rel);
    const isAsset = !isSource && hasAllowedAssetExtension(rel);
    if (!isSource && !isAsset) return;
    if (isAsset) {
      await this.handleAssetFsEvent(absPath, rel, kind);
      return;
    }
    if (kind === "unlink") {
      const previouslyKnown = this.knownHashes.has(rel);
      this.knownHashes.delete(rel);
      if (!previouslyKnown) return;
      this.noteSourceChange(rel);
      const now2 = Date.now();
      this.emitter.emit("file-changed", {
        path: rel,
        hash: null,
        mtimeMs: null,
        origin: "delete",
        at: now2
      });
      this.scheduleRefresh();
      this.scheduleExternalCompile();
      return;
    }
    let buf;
    let stat4;
    try {
      stat4 = await fs7.lstat(absPath);
      if (!stat4.isFile() || stat4.size > MAX_EDITABLE_BYTES) return;
      const real = await fs7.realpath(absPath);
      const canonicalRel = toPosix(path9.relative(this.rootReal, real));
      if (!isInsideRoot(this.rootReal, real) || isForbiddenRelativePath(canonicalRel) || isNestedRepositoryPath(this.rootReal, canonicalRel))
        return;
      buf = await fs7.readFile(real);
    } catch {
      return;
    }
    if (this.closed || buf.length > MAX_EDITABLE_BYTES || this.workspaceAnchor === null && this.isInNestedProject(rel))
      return;
    const hash = sha256Hex(buf);
    const prev = this.knownHashes.get(rel);
    if (prev === hash) return;
    const now = Date.now();
    this.knownHashes.set(rel, hash);
    this.noteSourceChange(rel, buf);
    this.emitter.emit("file-changed", {
      path: rel,
      hash,
      mtimeMs: stat4.mtimeMs,
      origin: "external",
      at: now
    });
    this.scheduleRefresh();
    this.scheduleExternalCompile();
  }
  async handleAssetFsEvent(absPath, rel, kind) {
    if (this.closed) return;
    if (!this.rootIdentityValidSync()) return;
    if (kind === "unlink") {
      this.initialAssets.delete(rel);
      this.knownAssetHashes.delete(rel);
      if (this.referencedAssets.has(rel)) this.scheduleExternalCompile();
      return;
    }
    if (!this.referencedAssets.has(rel)) return;
    let buf;
    try {
      const lstat3 = await fs7.lstat(absPath);
      if (lstat3.isSymbolicLink() || !lstat3.isFile()) return;
      const real = await fs7.realpath(absPath);
      if (!isInsideRoot(this.rootReal, real)) return;
      const realRel = toPosix(path9.relative(this.rootReal, real));
      if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(this.rootReal, realRel)) return;
      if (lstat3.size > 128 * 1024 * 1024) return;
      const before = this.initialAssets.get(rel);
      if (before && before.ino === lstat3.ino && before.size === lstat3.size && before.mtimeMs === lstat3.mtimeMs && before.ctimeMs === lstat3.ctimeMs)
        return;
      this.initialAssets.delete(rel);
      buf = await fs7.readFile(real);
    } catch {
      return;
    }
    if (this.closed || this.workspaceAnchor === null && this.isInNestedProject(rel)) return;
    const hash = sha256Hex(buf);
    const prev = this.knownAssetHashes.get(rel);
    if (prev === hash) return;
    this.knownAssetHashes.set(rel, hash);
    if (this.referencedAssets.has(rel)) {
      this.scheduleExternalCompile();
    }
  }
  clearExternalCompileTimer() {
    if (this.externalCompileTimer) {
      clearTimeout(this.externalCompileTimer);
      this.externalCompileTimer = null;
    }
  }
  scheduleExternalCompile() {
    if (this.closed) return;
    if (!this.config.trusted) return;
    if (this.config.compileMode === "manual") return;
    if (!this.rootIdentityValidSync()) return;
    this.clearExternalCompileTimer();
    this.externalCompileTimer = setTimeout(() => {
      this.externalCompileTimer = null;
      if (this.closed) return;
      if (!this.config.trusted || this.config.compileMode === "manual") return;
      if (!this.mainFile) return;
      try {
        this.enqueueCompile("external");
      } catch {
      }
    }, this.externalDebounceMs);
  }
  // ------------------------------------------------------------- compiling
  syncPdfState() {
    const success = this.lastSuccess;
    if (success) {
      this.compile.pdfRev = success.rev;
      this.compile.lastSuccess = {
        rev: success.rev,
        mainFile: success.mainFile,
        engine: success.engine,
        at: success.builtAt
      };
      const mismatch = success.mainFile !== this.mainFile || success.engine !== this.config.engine;
      if (!this.compile.running) {
        this.compile.pdfStale = mismatch || this.compile.status === "error" || this.compile.status === "stopped";
      } else {
        this.compile.pdfStale = true;
      }
    } else {
      this.compile.pdfRev = null;
      this.compile.lastSuccess = null;
      this.compile.pdfStale = false;
    }
  }
  setErrorDiagnostic(message) {
    this.compile.diagnostics = [
      { severity: "error", message, file: null, line: null, column: null, source: "texpane" }
    ];
    this.compile.errorSummary = message;
  }
  enqueueCompile(reason) {
    if (this.closed) return { started: false, queued: false };
    this.verifyRootIdentitySync();
    if (!this.config.trusted) {
      throw new ProjectError(
        "untrusted",
        "Project is not trusted; enable compilation in the configuration first."
      );
    }
    if (!this.mainFile) {
      if (this.currentRun) {
        this.queued = this.compile.queued = false;
        this.queuedReason = null;
        this.emitState();
        throw new ProjectError("no_main", "No compilable main file found.");
      }
      this.compile.status = "error";
      this.compile.running = false;
      this.compile.queued = false;
      this.compile.finishedAt = Date.now();
      this.compile.mainFile = null;
      this.compile.engine = this.config.engine;
      this.setErrorDiagnostic(
        "No compilable main file found (a .tex file containing \\documentclass is required)."
      );
      this.emitState();
      throw new ProjectError("no_main", "No compilable main file found.");
    }
    if (this.currentRun) {
      this.queued = true;
      if (!this.queuedReason || !AUTOMATIC_COMPILES.has(reason)) this.queuedReason = reason;
      this.compile.queued = true;
      this.emitState();
      return { started: false, queued: true };
    }
    this.startCompile();
    return { started: true, queued: false };
  }
  startCompile() {
    const mainFile = this.mainFile;
    const engine = this.config.engine;
    if (!mainFile) return;
    const mainFileAbs = path9.join(this.rootReal, ...mainFile.split("/"));
    const buildDir = this.buildDirFor(mainFile, engine);
    const abort = new AbortController();
    const startedAt = Date.now();
    this.compile = {
      ...this.compile,
      status: "running",
      running: true,
      queued: this.queued,
      startedAt,
      finishedAt: null,
      exitCode: null,
      mainFile,
      engine,
      diagnostics: [],
      errorSummary: null,
      logTail: "",
      runCount: this.compile.runCount + 1
    };
    this.lastLog = "";
    this.emitState();
    const promise = (async () => {
      let result = null;
      let failure = null;
      try {
        const rootFailure = await checkRootIdentity(this.rootReal, this.workspaceAnchor);
        if (rootFailure) throw new ProjectError(rootFailure.code, rootFailure.message);
        const latexmkPath = await findExecutable("latexmk");
        if (!latexmkPath) {
          throw new Error("latexmk was not found; check the TeX Live installation and PATH.");
        }
        const rootFailureAfter = await checkRootIdentity(this.rootReal, this.workspaceAnchor);
        if (rootFailureAfter) throw new ProjectError(rootFailureAfter.code, rootFailureAfter.message);
        result = await runLatexmkCompile({
          projectRoot: this.rootReal,
          mainFileAbs,
          engine,
          buildDir,
          latexmkPath,
          signal: abort.signal,
          beforeSpawn: async () => {
            const stored = await this.configStore.load(this.rootReal);
            if (!this.config.trusted || !stored?.trusted) {
              this.config = { ...this.config, trusted: false };
              this.clearExternalCompileTimer();
              throw new ProjectError("untrusted", "Compilation is disabled for this project.");
            }
            if (this.isInNestedProject(mainFile))
              throw new ProjectError("not_allowed", "Main file belongs to another project.");
            this.verifyRootIdentitySync();
          },
          onOutput: (chunk) => {
            if (this.closed) return;
            this.lastLog = (this.lastLog + chunk).slice(-18e4);
            this.emitter.emit("compile-log", chunk);
          }
        });
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
      await this.finishCompile({
        mainFile,
        engine,
        result,
        failure
      });
    })();
    this.currentRun = { abort, promise, mainFile, mainFileAbs, engine, buildDir };
  }
  async finishCompile(args) {
    const { result, failure, mainFile, engine } = args;
    const finishedAt = Date.now();
    try {
      if (failure || !result) {
        this.compile.status = "error";
        this.compile.exitCode = null;
        this.setErrorDiagnostic(failure ?? "Compilation failed.");
        this.compile.logTail = this.lastLog.slice(-8e3);
        this.compile.pdfStale = this.lastSuccess ? true : false;
      } else if (result.stopped) {
        this.compile.status = "stopped";
        this.compile.exitCode = result.exitCode;
        this.compile.diagnostics = result.diagnostics.filter((d) => d.severity === "warning").slice(0, 50);
        this.compile.errorSummary = "Compilation stopped.";
        this.compile.logTail = result.logText.slice(-8e3);
        this.compile.pdfStale = this.lastSuccess ? true : false;
      } else if (result.ok) {
        const stored = await this.revisions.storeRevision(result.pdfPath, result.synctexPath, mainFile, engine);
        const meta = { ...stored, builtAt: finishedAt };
        this.lastSuccess = meta;
        this.compile.pdfRev = meta.rev;
        this.compile.lastSuccess = { rev: meta.rev, mainFile, engine, at: finishedAt };
        this.compile.status = "success";
        this.compile.exitCode = result.exitCode;
        this.compile.diagnostics = result.diagnostics;
        this.compile.errorSummary = null;
        this.compile.logTail = result.logText.slice(-8e3);
        await this.revisions.persistLastSuccess(meta);
        await this.revisions.pruneRevisions(this.lastSuccess?.rev ?? null);
        this.compile.pdfStale = this.mainFile !== mainFile || this.config.engine !== engine;
      } else {
        this.compile.status = "error";
        this.compile.exitCode = result.exitCode;
        this.compile.diagnostics = result.diagnostics;
        this.compile.errorSummary = result.errorSummary ?? "Compilation failed.";
        this.compile.logTail = result.logText.slice(-8e3);
        this.compile.pdfStale = this.lastSuccess ? true : false;
      }
      this.compile.finishedAt = finishedAt;
      this.compile.mainFile = this.mainFile;
      this.compile.engine = this.config.engine;
    } catch (err) {
      this.compile.status = "error";
      this.setErrorDiagnostic(
        `Failed to save compilation results: ${err instanceof Error ? err.message : String(err)}`
      );
      this.compile.finishedAt = finishedAt;
    } finally {
      this.currentRun = null;
      this.compile.running = false;
      const shouldQueue = this.queued && !this.closed && this.config.trusted && this.mainFile !== null;
      this.queued = false;
      this.queuedReason = null;
      this.compile.queued = false;
      this.emitState();
      if (shouldQueue) {
        try {
          this.enqueueCompile("queued");
        } catch {
          this.notifyIdle();
        }
      } else {
        this.notifyIdle();
      }
    }
  }
  stopCompile() {
    this.clearExternalCompileTimer();
    this.queued = false;
    this.queuedReason = null;
    this.compile.queued = false;
    if (this.currentRun) {
      this.currentRun.abort.abort();
      this.emitState();
    } else {
      this.notifyIdle();
    }
  }
  isIdle() {
    return this.currentRun === null && !this.queued;
  }
  whenIdle() {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((resolve3) => {
      this.idleWaiters.push(resolve3);
    });
  }
  notifyIdle() {
    if (!this.isIdle()) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve3 of waiters) resolve3();
  }
  // --------------------------------------------------------------- synctex
  async requirePdfForSync() {
    const success = this.lastSuccess;
    if (!success || this.isInNestedProject(success.mainFile))
      throw new ProjectError("sync_unavailable", "No successfully compiled PDF is available for navigation.");
    const { pdfPath, synctexPath } = await this.revisions.requireSyncFiles(success.rev);
    return { pdfPath, synctexPath, meta: success };
  }
  async forwardSync(relInput, line, column = 0) {
    if (!Number.isInteger(line) || line < 1 || line > 1e6) {
      throw new ProjectError("bad_request", "Invalid line number");
    }
    const col = Number.isFinite(column) ? Math.max(0, Math.min(1e5, Math.trunc(column))) : 0;
    const resolved = await this.resolveProjectPath(relInput, {
      extensions: [".tex"]
    });
    const { pdfPath } = await this.requirePdfForSync();
    const synctexBin = await findExecutable("synctex");
    if (!synctexBin) throw new ProjectError("tool_missing", "synctex command not found.");
    const hit = await synctexForward(synctexBin, pdfPath, resolved.abs, line, col, { cwd: this.rootReal });
    if (!hit) return null;
    return {
      page: hit.page,
      x: hit.x,
      y: hit.y,
      width: hit.width,
      height: hit.height,
      file: resolved.rel,
      line
    };
  }
  async reverseSync(page, x, y) {
    if (!Number.isInteger(page) || page < 1 || page > 1e4) {
      throw new ProjectError("bad_request", "Invalid page number");
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 2e4 || y > 2e4) {
      throw new ProjectError("bad_request", "Invalid PDF coordinates");
    }
    const { pdfPath } = await this.requirePdfForSync();
    const synctexBin = await findExecutable("synctex");
    if (!synctexBin) throw new ProjectError("tool_missing", "synctex command not found.");
    const hits = await synctexReverse(synctexBin, pdfPath, Math.trunc(page), x, y, { cwd: this.rootReal });
    for (const hit of hits) {
      const resolved = await resolveToolReportedPath(this.rootReal, hit.input, {
        extensions: [".tex"],
        pinRoot: true
      });
      if (!resolved) continue;
      if (!hasAllowedExtension(resolved.rel)) continue;
      return { file: resolved.rel, line: hit.line, column: hit.column };
    }
    return null;
  }
  // ---------------------------------------------------------------- state
  async getEffectiveConfig() {
    const [latexmkPath, engineBinary, synctexPath] = await Promise.all([
      findExecutable("latexmk"),
      findExecutable(this.config.engine),
      findExecutable("synctex")
    ]);
    const buildDir = this.mainFile ? this.buildDirFor(this.mainFile, this.config.engine) : path9.join(this.projectBuildRoot, "unresolved");
    let command;
    if (this.mainFile) {
      const mainAbs = path9.join(this.rootReal, ...this.mainFile.split("/"));
      try {
        command = [
          latexmkPath ?? "latexmk",
          ...buildLatexmkArgs({ engine: this.config.engine, mainFile: mainAbs, buildDir })
        ];
      } catch {
        command = [latexmkPath ?? "latexmk"];
      }
    } else {
      command = [latexmkPath ?? "latexmk"];
    }
    const buildDirOutsideProject = !isInsideRoot(this.rootReal, buildDir) && buildDir !== this.rootReal;
    return {
      projectRoot: this.rootReal,
      trusted: this.config.trusted,
      mainFile: this.mainFile,
      mainSource: this.mainSource,
      engine: this.config.engine,
      compileMode: this.config.compileMode,
      latexmkPath,
      engineBinary,
      synctexPath,
      command,
      buildDir,
      stateDir: this.stateDir,
      shellEscape: false,
      latexmkrc: false,
      synctex: true,
      buildDirOutsideProject,
      watched: this.watcher !== null
    };
  }
  getPdfInfo() {
    const success = this.lastSuccess;
    if (!success || this.isInNestedProject(success.mainFile)) return null;
    return {
      rev: success.rev,
      mainFile: success.mainFile,
      engine: success.engine,
      builtAt: success.builtAt,
      hasSynctex: success.hasSynctex,
      stale: this.compile.pdfStale || success.mainFile !== this.mainFile || success.engine !== this.config.engine
    };
  }
  getState() {
    return {
      projectRoot: this.rootReal,
      projectName: this.projectName,
      trusted: this.config.trusted,
      config: { ...this.config },
      mainFiles: this.mainCandidates.map((c) => ({ ...c })),
      mainFile: this.mainFile,
      mainSource: this.mainSource,
      files: cloneFileNodes(this.files),
      sourceFiles: [...this.sourceFiles],
      wordSourceRevision: this.index.texRevision,
      outline: this.outline.map((o) => ({ ...o })),
      compile: {
        ...this.compile,
        diagnostics: this.compile.diagnostics.map((d) => ({ ...d })),
        lastSuccess: this.compile.lastSuccess ? { ...this.compile.lastSuccess } : null
      },
      pdf: this.getPdfInfo(),
      updatedAt: Date.now(),
      watchEnabled: this.watcher !== null,
      serverVersion: this.serverVersion
    };
  }
  getFullLog() {
    return this.lastLog;
  }
  getLogTail() {
    return this.compile.logTail;
  }
  /** See {@link RevisionStore.readRevisionRange}. */
  readRevisionRange(rev, offset, length) {
    return this.revisions.readRevisionRange(rev, offset, length);
  }
  /** See {@link RevisionStore.getRevisionFile}. */
  getRevisionFile(rev, kind) {
    return this.revisions.getRevisionFile(rev, kind);
  }
  /** See {@link RevisionStore.getRevisionMeta}. */
  getRevisionMeta(rev) {
    return this.revisions.getRevisionMeta(rev);
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.clearExternalCompileTimer();
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    if (this.watcher) {
      const watcher = this.watcher;
      this.watcher = null;
      try {
        await watcher.close();
      } catch {
      }
    }
    const run = this.currentRun;
    this.queued = false;
    if (run) {
      run.abort.abort();
      try {
        await run.promise;
      } catch {
      }
    }
    await Promise.all([this.configChain, this.refreshChain]);
    this.notifyIdle();
    this.emitter.removeAllListeners();
  }
};
function collectUsefulDirs(files) {
  const dirs = /* @__PURE__ */ new Set();
  for (const rel of files) {
    let idx = rel.indexOf("/");
    while (idx !== -1) {
      dirs.add(rel.slice(0, idx));
      idx = rel.indexOf("/", idx + 1);
    }
  }
  return [...dirs].sort((a, b) => a.localeCompare(b));
}
function cloneFileNodes(nodes) {
  return nodes.map(
    (node) => node.type === "dir" ? { ...node, children: cloneFileNodes(node.children ?? []) } : { ...node }
  );
}
function normalizeNestedProjects(projects) {
  if (!projects) return [];
  const out = /* @__PURE__ */ new Set();
  for (const raw of projects) {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_RELATIVE_PATH_LENGTH) continue;
    let rel;
    try {
      rel = normalizeRelativePath(raw);
    } catch {
      continue;
    }
    if (rel === "." || rel !== raw) continue;
    if (!isSafeRelativePath(rel) || isForbiddenRelativePath(rel)) continue;
    out.add(rel);
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}
function sameProjects(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
async function resolveStateDir(stateDirInput, root) {
  const stateDir2 = await canonicalizePath(stateDirInput);
  for (const candidate of [stateDir2, path9.resolve(stateDirInput)]) {
    if (candidate === root || isInsideRoot(root, candidate)) {
      throw new ProjectError(
        "not_allowed",
        "The state directory must not be inside the project source directory."
      );
    }
  }
  return stateDir2;
}

// packages/core/src/workspace-session.ts
import { EventEmitter as EventEmitter3 } from "node:events";
import fs10 from "node:fs/promises";
import path11 from "node:path";

// packages/core/src/workspace-discovery.ts
import fs9 from "node:fs/promises";
import path10 from "node:path";

// packages/core/src/bounded-read.ts
import { constants as fsConstants } from "node:fs";
import fs8 from "node:fs/promises";
var NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
async function readFileBounded(absPath, maxBytes) {
  let handle;
  try {
    handle = await fs8.open(absPath, fsConstants.O_RDONLY | NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const stat4 = await handle.stat();
    if (!stat4.isFile() || stat4.size > maxBytes) return null;
    const capacity = stat4.size + 1;
    const buf = Buffer.allocUnsafe(capacity);
    let total = 0;
    while (total < capacity) {
      const { bytesRead } = await handle.read(buf, total, capacity - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > stat4.size || total > maxBytes) return null;
    return buf.subarray(0, total);
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => void 0);
  }
}

// packages/core/src/workspace-discovery.ts
var MAX_SCAN_DEPTH = 16;
var MAX_SCAN_ENTRIES = 5e3;
var MAX_SCAN_TEX_FILES = 1e3;
var MAX_SCAN_TOTAL_TEX_BYTES = 64 * 1024 * 1024;
var MAX_TEX_FILE_BYTES = 5 * 1024 * 1024;
var MAX_PROJECTS = 100;
var MAX_FOLDERS = 200;
function compareDirectory(a, b) {
  if (a === b) return 0;
  if (a === ".") return -1;
  if (b === ".") return 1;
  return a.localeCompare(b);
}
function directoryLabel(relDir) {
  return relDir === "" ? "." : relDir;
}
function looksBinary(buf) {
  if (buf.includes(0)) return true;
  const n = Math.min(buf.length, 8192);
  if (n === 0) return false;
  let control = 0;
  for (let i = 0; i < n; i++) {
    const byte = buf[i];
    if (byte < 9 || byte > 13 && byte < 32 || byte === 127) control++;
  }
  return control / n > 0.1;
}
async function readBoundedTex(absPath) {
  let before;
  try {
    before = await fs9.lstat(absPath);
  } catch {
    return null;
  }
  if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_TEX_FILE_BYTES) return null;
  let real;
  try {
    real = await fs9.realpath(absPath);
  } catch {
    return null;
  }
  if (real !== absPath) return null;
  return readFileBounded(absPath, MAX_TEX_FILE_BYTES);
}
function noteTexFolder(relDir, state) {
  let current = directoryLabel(relDir);
  for (; ; ) {
    state.folderDirs.add(current);
    if (current === ".") break;
    const index = current.lastIndexOf("/");
    current = index === -1 ? "." : current.slice(0, index);
  }
}
async function verifyDirectory(rootReal, absDir) {
  let real;
  try {
    const stat4 = await fs9.lstat(absDir);
    if (stat4.isSymbolicLink() || !stat4.isDirectory()) return false;
    real = await fs9.realpath(absDir);
  } catch {
    return false;
  }
  return real === absDir && isInsideRoot(rootReal, real);
}
async function visitDiscoveryDirectory(rootReal, absDir, relDir, depth, state) {
  if (state.stopped) return;
  if (relDir !== "" && !await verifyDirectory(rootReal, absDir)) return;
  let entries;
  try {
    entries = await fs9.readdir(absDir, { withFileTypes: true });
  } catch (err) {
    const code = err.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") state.truncated = true;
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (state.stopped) return;
    state.entries++;
    if (state.entries > MAX_SCAN_ENTRIES) {
      state.truncated = true;
      state.stopped = true;
      return;
    }
    if (!isSafePathSegment(entry.name) || isForbiddenSegment(entry.name)) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (!isSafeRelativePath(rel) || isForbiddenRelativePath(rel)) continue;
    if (entry.isSymbolicLink()) continue;
    const abs = path10.join(absDir, entry.name);
    if (entry.isDirectory()) {
      if (hasGitMarker(abs)) continue;
      if (depth + 1 > MAX_SCAN_DEPTH) {
        state.truncated = true;
        continue;
      }
      await visitDiscoveryDirectory(rootReal, abs, rel, depth + 1, state);
    } else if (entry.isFile()) {
      if (!rel.toLowerCase().endsWith(".tex")) continue;
      noteTexFolder(relDir, state);
      state.texFiles++;
      if (state.texFiles > MAX_SCAN_TEX_FILES || state.texBytes >= MAX_SCAN_TOTAL_TEX_BYTES) {
        state.truncated = true;
        state.stopped = true;
        return;
      }
      const buf = await readBoundedTex(abs);
      if (!buf) continue;
      state.texBytes += buf.length;
      if (state.texBytes > MAX_SCAN_TOTAL_TEX_BYTES) {
        state.truncated = true;
        state.stopped = true;
        return;
      }
      if (looksBinary(buf)) continue;
      state.readableTex.push(rel);
      let usable;
      try {
        usable = scoreMainCandidate(rel, buf.toString("utf8")) >= 0;
      } catch {
        usable = false;
      }
      if (usable) state.projects.add(directoryLabel(relDir));
    }
  }
}
async function discoverWorkspace(rootReal) {
  const failure = await checkRootIdentity(rootReal, null);
  if (failure) throw new ProjectError(failure.code, failure.message);
  const state = {
    projects: /* @__PURE__ */ new Set(),
    folderDirs: /* @__PURE__ */ new Set(),
    readableTex: [],
    truncated: false,
    stopped: false,
    entries: 0,
    texFiles: 0,
    texBytes: 0
  };
  await visitDiscoveryDirectory(rootReal, rootReal, "", 0, state);
  const detected = [...state.projects].filter((dir) => dir === "." || isSafeRelativePath(dir) && !isForbiddenRelativePath(dir)).sort(compareDirectory);
  let truncated = state.truncated;
  if (detected.length > MAX_PROJECTS) truncated = true;
  const projects = detected.slice(0, MAX_PROJECTS);
  const detectedAll = new Set(detected);
  const folderSet = new Set(
    [...state.folderDirs].filter((dir) => dir === "." || isSafeRelativePath(dir) && !isForbiddenRelativePath(dir))
  );
  folderSet.add(".");
  for (const project of detectedAll) {
    folderSet.delete(project);
    if (project === ".") continue;
    const prefix = `${project}/`;
    for (const folder of [...folderSet]) {
      if (folder.startsWith(prefix)) folderSet.delete(folder);
    }
  }
  const folderList = [...folderSet].sort(compareDirectory);
  if (folderList.length > MAX_FOLDERS) truncated = true;
  const folders = folderList.slice(0, MAX_FOLDERS);
  const fallbackFiles = projects.length ? [] : state.readableTex.filter((file) => folders.includes(path10.posix.dirname(file)));
  return { projects, folders, fallbackFiles, truncated };
}

// packages/core/src/workspace-session.ts
function nextGeneration(current) {
  if (!Number.isSafeInteger(current) || current < 1 || current >= Number.MAX_SAFE_INTEGER) return 2;
  return current + 1;
}
function idleCompileState() {
  return {
    status: "idle",
    running: false,
    queued: false,
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    mainFile: null,
    engine: DEFAULT_PROJECT_CONFIG.engine,
    diagnostics: [],
    errorSummary: null,
    logTail: "",
    pdfRev: null,
    lastSuccess: null,
    runCount: 0,
    pdfStale: false
  };
}
function nestedProjectExcludes(selectedDir, projects) {
  const excludes = [];
  for (const project of projects) {
    if (project === selectedDir) continue;
    if (selectedDir === ".") {
      if (project !== ".") excludes.push(project);
    } else if (project.startsWith(`${selectedDir}/`)) {
      excludes.push(project.slice(selectedDir.length + 1));
    }
  }
  return [...new Set(excludes)].sort((a, b) => a.localeCompare(b));
}
var WorkspaceSession = class _WorkspaceSession {
  rootReal;
  stateDir;
  projectName;
  serverVersion;
  options;
  emitter = new EventEmitter3();
  childSession = null;
  childToken = 0;
  detachChild = null;
  selection;
  fallbackFiles = [];
  closed = false;
  closePromise = null;
  chain = Promise.resolve();
  constructor(options, rootReal, stateDir2) {
    this.rootReal = rootReal;
    this.stateDir = stateDir2;
    this.projectName = path11.basename(rootReal) || rootReal;
    this.serverVersion = options.serverVersion ?? version;
    this.options = { ...options, root: rootReal, stateDir: stateDir2 };
    this.selection = {
      directory: null,
      projects: [],
      folders: ["."],
      generation: 1,
      truncated: false
    };
  }
  static async open(options) {
    let root;
    try {
      root = await fs10.realpath(options.root);
      if (!(await fs10.stat(root)).isDirectory()) throw new Error("not a directory");
    } catch {
      throw new ProjectError("not_found", "Workspace directory does not exist or cannot be accessed.");
    }
    const stateDir2 = await canonicalizePath(options.stateDir);
    for (const candidate of [stateDir2, path11.resolve(options.stateDir)]) {
      if (candidate === root || isInsideRoot(root, candidate)) {
        throw new ProjectError(
          "not_allowed",
          "The state directory must not be inside the project source directory."
        );
      }
    }
    const session = new _WorkspaceSession(options, root, stateDir2);
    await session.init();
    return session;
  }
  async init() {
    const scan = await discoverWorkspace(this.rootReal);
    await this.applyScan(scan, true);
  }
  /** The real scoped child session for the currently selected project, or null when idle. */
  get current() {
    return this.childSession;
  }
  on(event, listener) {
    this.emitter.on(event, listener);
    return () => this.emitter.off(event, listener);
  }
  emitState() {
    if (this.closed) return;
    try {
      this.emitter.emit("state", this.getState());
    } catch {
    }
  }
  emitEvent(event, payload) {
    if (this.closed) return;
    try {
      this.emitter.emit(event, payload);
    } catch {
    }
  }
  attachChild(child, token) {
    const active = () => !this.closed && this.childSession === child && this.childToken === token;
    const offState = child.on("state", () => {
      if (active()) this.emitState();
    });
    const offFile = child.on("file-changed", (event) => {
      if (active()) this.emitEvent("file-changed", { ...event });
    });
    const offLog = child.on("compile-log", (chunk) => {
      if (active()) this.emitEvent("compile-log", chunk);
    });
    return () => {
      offState();
      offFile();
      offLog();
    };
  }
  /** Selection checks do not need a deep copy of the project tree and build state. */
  getSelection() {
    return {
      directory: this.selection.directory,
      projects: [...this.selection.projects],
      folders: [...this.selection.folders],
      generation: this.selection.generation,
      truncated: this.selection.truncated
    };
  }
  ensureFolderChoice(selection, dir) {
    if (selection.projects.includes(dir) || selection.folders.includes(dir)) return selection;
    const others = selection.folders.filter((folder) => folder !== dir);
    let truncated = selection.truncated;
    let folders;
    if (others.length >= MAX_FOLDERS) {
      folders = [dir, ...others.slice(0, MAX_FOLDERS - 1)].sort(compareDirectory);
      truncated = true;
    } else {
      folders = [dir, ...others].sort(compareDirectory);
    }
    return { ...selection, folders, truncated };
  }
  outwardFromChild(child) {
    const state = child.getState();
    return {
      ...state,
      projectRoot: this.rootReal,
      projectName: this.projectName,
      selection: this.getSelection(),
      ...this.fallbackFiles.length ? { fallbackFiles: [...this.fallbackFiles] } : {}
    };
  }
  idleState() {
    return {
      projectRoot: this.rootReal,
      projectName: this.projectName,
      trusted: false,
      config: { ...DEFAULT_PROJECT_CONFIG },
      mainFiles: [],
      mainFile: null,
      mainSource: "none",
      files: [],
      sourceFiles: [],
      outline: [],
      compile: idleCompileState(),
      pdf: null,
      updatedAt: Date.now(),
      watchEnabled: false,
      serverVersion: this.serverVersion,
      selection: this.getSelection(),
      ...this.fallbackFiles.length ? { fallbackFiles: [...this.fallbackFiles] } : {}
    };
  }
  getState() {
    if (this.childSession && this.selection.directory !== null) {
      return this.outwardFromChild(this.childSession);
    }
    return this.idleState();
  }
  currentScope() {
    return {
      directory: this.selection.directory,
      projects: this.selection.projects,
      folders: this.selection.folders
    };
  }
  isOfferedSelection(dir, scope) {
    return dir === scope.directory || scope.projects.includes(dir) || scope.folders.includes(dir);
  }
  async validateDirectory(input, scope) {
    if (typeof input !== "string") {
      throw new ProjectError("invalid_path", "directory must be a string");
    }
    if (input.length === 0 || input.length > MAX_RELATIVE_PATH_LENGTH) {
      throw new ProjectError("invalid_path", "directory is empty or too long");
    }
    let rel;
    if (input === ".") {
      rel = ".";
    } else {
      try {
        rel = normalizeRelativePath(input);
      } catch (err) {
        if (err instanceof PathError) throw new ProjectError(err.code, err.message);
        throw new ProjectError("invalid_path", "Invalid project directory.");
      }
      if (rel !== input) {
        throw new ProjectError("invalid_path", "directory must be a normalized workspace-relative path");
      }
      if (isForbiddenRelativePath(rel)) {
        throw new ProjectError("forbidden_path", "path is not accessible");
      }
      if (!isSafeRelativePath(rel)) {
        throw new ProjectError("invalid_path", "directory is not a valid workspace-relative path");
      }
      let current = this.rootReal;
      for (const segment of rel.split("/")) {
        current = path11.join(current, segment);
        if (hasGitMarker(current)) {
          throw new ProjectError("forbidden_path", "path is inside a nested repository and is not accessible");
        }
      }
    }
    const expected = rel === "." ? this.rootReal : path11.join(this.rootReal, ...rel.split("/"));
    if (rel !== "." && !isInsideRoot(this.rootReal, expected)) {
      throw new ProjectError("outside_project", "path escapes the workspace root");
    }
    let stat4;
    try {
      stat4 = await fs10.lstat(expected);
    } catch {
      throw new ProjectError("not_found", "Selected folder does not exist.");
    }
    if (stat4.isSymbolicLink()) {
      throw await this.symlinkSelectionError(expected);
    }
    if (!stat4.isDirectory()) {
      throw new ProjectError("not_allowed", "Selected path is not a directory.");
    }
    let real;
    try {
      real = await fs10.realpath(expected);
    } catch {
      throw new ProjectError("not_found", "Selected folder does not exist.");
    }
    if (!isInsideRoot(this.rootReal, real) && (rel !== "." || real !== expected)) {
      throw new ProjectError("outside_project", "symbolic link escapes the workspace root");
    }
    if (real !== expected) {
      throw new ProjectError("symlink", "symbolic links are not allowed in the workspace selection");
    }
    if (!this.isOfferedSelection(rel, scope)) {
      throw new ProjectError("not_allowed", "Selected folder is not an offered project or folder.");
    }
    return rel;
  }
  async symlinkSelectionError(expected) {
    let real;
    try {
      real = await fs10.realpath(expected);
    } catch {
      real = null;
    }
    if (real !== null && !isInsideRoot(this.rootReal, real)) {
      return new ProjectError("outside_project", "symbolic link escapes the workspace root");
    }
    return new ProjectError("symlink", "symbolic links are not allowed in the workspace selection");
  }
  async validateDirectorySafe(input, scope) {
    try {
      await this.validateDirectory(input, scope);
      return true;
    } catch {
      return false;
    }
  }
  expectedChildRoot(dir) {
    return dir === "." ? this.rootReal : path11.join(this.rootReal, ...dir.split("/"));
  }
  async openChild(dir, scope) {
    await this.validateDirectory(dir, scope);
    const expected = this.expectedChildRoot(dir);
    const child = await ProjectSession.openScoped(
      {
        root: expected,
        stateDir: this.stateDir,
        configStore: this.options.configStore,
        externalDebounceMs: this.options.externalDebounceMs,
        serverVersion: this.options.serverVersion,
        watch: this.options.watch
      },
      {
        workspaceAnchor: this.rootReal,
        nestedProjects: nestedProjectExcludes(dir, scope.projects)
      }
    );
    const stillValid = await this.validateDirectorySafe(dir, scope);
    if (child.rootReal !== expected || !stillValid) {
      await child.close().catch(() => void 0);
      throw new ProjectError("outside_project", "The selected folder changed while opening.");
    }
    return child;
  }
  async attachNewChild(dir, scope) {
    let child;
    try {
      child = await this.openChild(dir, scope);
    } catch {
      return false;
    }
    if (this.closed) {
      await child.close().catch(() => void 0);
      return false;
    }
    this.childSession = child;
    this.childToken++;
    this.detachChild = this.attachChild(child, this.childToken);
    return true;
  }
  async disposeChild() {
    const oldChild = this.childSession;
    const detach = this.detachChild;
    this.childSession = null;
    this.detachChild = null;
    if (detach) detach();
    if (oldChild) await oldChild.close().catch(() => void 0);
  }
  enqueue(task) {
    const run = this.chain.then(task);
    this.chain = run.then(
      () => void 0,
      () => void 0
    );
    return run;
  }
  /**
   * Explicit project selection. `generation` must match the current selection generation so
   * stale panel choices cannot switch projects after a refresh or invalidation.
   */
  selectProject(directory, generation) {
    if (this.closed) {
      return Promise.reject(new ProjectError("bad_request", "Workspace session is closed."));
    }
    return this.enqueue(() => this.doSelectProject(directory, generation));
  }
  async doSelectProject(directoryInput, generation) {
    if (this.closed) throw new ProjectError("bad_request", "Workspace session is closed.");
    if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation <= 0 || generation !== this.selection.generation) {
      throw new ProjectError("conflict", "Project selection changed. Refresh and try again.");
    }
    const scope = this.currentScope();
    let dir;
    try {
      dir = await this.validateDirectory(directoryInput, scope);
    } catch (err) {
      if (typeof directoryInput === "string" && directoryInput === this.selection.directory && this.childSession !== null) {
        await this.disposeChild();
        this.selection = {
          ...this.selection,
          directory: null,
          generation: nextGeneration(this.selection.generation)
        };
        if (!this.closed) this.emitState();
      }
      throw err;
    }
    if (this.closed) throw new ProjectError("bad_request", "Workspace session is closed.");
    if (dir === this.selection.directory) {
      if (!this.childSession) {
        const child = await this.openChild(dir, scope);
        if (this.closed) {
          await child.close().catch(() => void 0);
          throw new ProjectError("bad_request", "Workspace session is closed.");
        }
        this.childSession = child;
        this.childToken++;
        this.detachChild = this.attachChild(child, this.childToken);
        this.emitState();
      }
      return this.getState();
    }
    const newChild = await this.openChild(dir, scope);
    if (this.closed) {
      await newChild.close().catch(() => void 0);
      throw new ProjectError("bad_request", "Workspace session is closed.");
    }
    const oldChild = this.childSession;
    const oldDetach = this.detachChild;
    this.detachChild = null;
    if (oldDetach) oldDetach();
    this.childSession = newChild;
    this.childToken++;
    this.detachChild = this.attachChild(newChild, this.childToken);
    this.selection = this.ensureFolderChoice(
      {
        ...this.selection,
        directory: dir,
        generation: nextGeneration(this.selection.generation)
      },
      dir
    );
    this.emitState();
    if (oldChild) await oldChild.close().catch(() => void 0);
    return this.getState();
  }
  /** Rescans the workspace for nested projects and refreshes the selected child session. */
  refreshDerived() {
    if (this.closed) return Promise.resolve();
    return this.enqueue(() => this.doRefreshDerived());
  }
  async doRefreshDerived() {
    if (this.closed) return;
    let scan;
    try {
      scan = await discoverWorkspace(this.rootReal);
    } catch {
      if (this.closed) return;
      await this.disposeChild();
      this.fallbackFiles = [];
      this.selection = {
        directory: null,
        projects: [],
        folders: ["."],
        generation: nextGeneration(this.selection.generation),
        truncated: false
      };
      if (!this.closed) this.emitState();
      return;
    }
    if (this.closed) return;
    await this.applyScan(scan, false);
  }
  async applyScan(scan, initial) {
    let selection = {
      directory: this.selection.directory,
      projects: scan.projects,
      folders: scan.folders,
      generation: this.selection.generation,
      truncated: scan.truncated
    };
    let selectionChanged = false;
    const scopeFor = (directory) => ({
      directory,
      projects: selection.projects,
      folders: selection.folders
    });
    const selected = selection.directory;
    if (selected !== null) {
      const scope = scopeFor(selected);
      let valid = await this.validateDirectorySafe(selected, scope);
      let reopened = false;
      if (valid && !this.childSession) {
        valid = await this.attachNewChild(selected, scope);
        reopened = valid;
      }
      if (valid && this.childSession) {
        if (!reopened) {
          try {
            await this.childSession.setNestedProjects(nestedProjectExcludes(selected, selection.projects));
            await this.childSession.refreshDerived();
          } catch {
          }
        }
        if (!await this.validateDirectorySafe(selected, scope)) valid = false;
      }
      if (!valid) {
        await this.disposeChild();
        selection = { ...selection, directory: null };
        selectionChanged = true;
      } else {
        selection = this.ensureFolderChoice({ ...selection, directory: selected }, selected);
      }
    }
    if (this.closed) return;
    if (selection.directory === null && !this.childSession && !selection.truncated && selection.projects.length === 1) {
      const dir = selection.projects[0];
      const scope = scopeFor(dir);
      if (await this.validateDirectorySafe(dir, scope)) {
        if (await this.attachNewChild(dir, scope)) {
          selection = this.ensureFolderChoice({ ...selection, directory: dir }, dir);
          selectionChanged = true;
        }
      }
    }
    if (selectionChanged && !initial) {
      selection = { ...selection, generation: nextGeneration(this.selection.generation) };
    }
    this.selection = selection;
    this.fallbackFiles = scan.fallbackFiles;
    if (!this.closed) this.emitState();
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    const run = async () => {
      await this.chain.catch(() => void 0);
      await this.disposeChild();
      if (this.selection.directory !== null) {
        this.selection = { ...this.selection, directory: null };
      }
      this.emitter.removeAllListeners();
    };
    this.closePromise = run().catch(() => void 0);
    return this.closePromise;
  }
};

// plugin/src/fingerprint.ts
var FINGERPRINT_EDGE = 512;
function normalizeEditorText(text) {
  return text.replace(/\r\n/g, "\n");
}
var K = new Uint32Array([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
function rotr(x, n) {
  return x >>> n | x << 32 - n;
}
function sha256Hex2(text) {
  const bytes = new TextEncoder().encode(text);
  const bitLength = bytes.length * 8;
  const paddedLength = bytes.length + 9 + 63 >> 6 << 6;
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 128;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 4294967296), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);
  const h = new Uint32Array([
    1779033703,
    3144134277,
    1013904242,
    2773480762,
    1359893119,
    2600822924,
    528734635,
    1541459225
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ w[i - 15] >>> 3;
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ w[i - 2] >>> 10;
      w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = e & f ^ ~e & g;
      const temp1 = hh + S1 + ch + K[i] + w[i] >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = a & b ^ a & c ^ b & c;
      const temp2 = S0 + maj >>> 0;
      hh = g;
      g = f;
      f = e;
      e = d + temp1 >>> 0;
      d = c;
      c = b;
      b = a;
      a = temp1 + temp2 >>> 0;
    }
    h[0] = h[0] + a >>> 0;
    h[1] = h[1] + b >>> 0;
    h[2] = h[2] + c >>> 0;
    h[3] = h[3] + d >>> 0;
    h[4] = h[4] + e >>> 0;
    h[5] = h[5] + f >>> 0;
    h[6] = h[6] + g >>> 0;
    h[7] = h[7] + hh >>> 0;
  }
  let out = "";
  for (let i = 0; i < 8; i++) out += h[i].toString(16).padStart(8, "0");
  return out;
}
function isValidFingerprint(value) {
  if (!value || typeof value !== "object") return false;
  const fp = value;
  if (!Number.isSafeInteger(fp.length) || fp.length < 0 || fp.length > 128 * 1024 * 1024) {
    return false;
  }
  if (typeof fp.hash !== "string" || !/^[0-9a-f]{64}$/.test(fp.hash)) return false;
  if (typeof fp.head !== "string" || typeof fp.tail !== "string") return false;
  if (fp.head.length > FINGERPRINT_EDGE || fp.tail.length > FINGERPRINT_EDGE) return false;
  return true;
}
function candidateMatchesFingerprint(normalized, fp) {
  if (normalized.length !== fp.length) return false;
  if (fp.head && normalized.slice(0, FINGERPRINT_EDGE) !== fp.head) return false;
  if (fp.tail && normalized.slice(-FINGERPRINT_EDGE) !== fp.tail) return false;
  return sha256Hex2(normalized) === fp.hash;
}

// plugin/src/remote-connection.ts
import { randomUUID as randomUUID3 } from "node:crypto";

// plugin/src/managed-target.ts
import { execFile as execFile2 } from "node:child_process";
var DEFAULT_CLI_TIMEOUT_MS = 5e3;
var MAX_CLI_TIMEOUT_MS = 15e3;
var DEFAULT_CLI_MAX_OUTPUT_BYTES = 512 * 1024;
var MAX_CLI_MAX_OUTPUT_BYTES = 1024 * 1024;
var DEFAULT_WORKTREE_LIMIT = 200;
var MAX_WORKTREE_LIMIT = 500;
var MAX_WORKSPACE_ID_LENGTH = 4096;
var MAX_HOST_ID_LENGTH = 4096;
var MAX_WORKTREE_ID_LENGTH = 8192;
var MAX_PATH_LENGTH = 8192;
var MAX_NAME_LENGTH = 1024;
var MAX_TARGET_ID_LENGTH = 512;
var MAX_ALIAS_LENGTH = 64;
var ROUTING_ENV_KEYS = ["ORCA_ENVIRONMENT", "ORCA_PAIRING_CODE"];
var SSH_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
var SAFE_MESSAGES = {
  invalid_request: "The workspace selection is invalid.",
  invalid_binding: "The managed target binding is invalid.",
  not_approved: "The SSH target was not explicitly approved.",
  invalid_alias: "The SSH target is not a safe OpenSSH host destination.",
  workspace_local: "This workspace is local and does not use a managed SSH target.",
  unsupported_host: "This workspace host is not supported for managed SSH discovery.",
  runtime_missing: "The selected runtime was not found in Orca.",
  runtime_duplicate: "Orca returned multiple records for the selected runtime.",
  runtime_stale: "The selected runtime no longer matches Orca\u2019s current host records.",
  deployment_missing: "The SSH target is not associated with an Orca managed deployment.",
  deployment_ambiguous: "More than one runtime is associated with this SSH target.",
  ssh_target_missing: "The managed SSH target was not found in Orca\u2019s host list.",
  ssh_target_duplicate: "Orca returned multiple records for the managed SSH target.",
  worktree_missing: "The project path was not found in the host worktree list.",
  worktree_duplicate: "Orca returned multiple worktrees for this workspace.",
  worktree_mismatch: "The workspace no longer matches Orca\u2019s worktree record.",
  worktree_truncated: "The host worktree list is truncated or incomplete.",
  host_not_covered: "The host worktree list does not cover the workspace host.",
  list_truncated: "Orca returned a truncated list.",
  cli_unavailable: "The Orca CLI is not available.",
  cli_failed: "The Orca CLI request failed.",
  cli_timeout: "The Orca CLI request timed out.",
  cli_aborted: "The Orca CLI request was cancelled.",
  cli_output_too_large: "The Orca CLI response was too large.",
  invalid_cli_output: "The Orca CLI returned an unexpected response.",
  binding_changed: "The managed target changed since it was discovered."
};
var KNOWN_REASONS = new Set(Object.keys(SAFE_MESSAGES));
function managedTargetMessage(reason) {
  return SAFE_MESSAGES[reason] ?? SAFE_MESSAGES.invalid_request;
}
var ManagedTargetError = class extends Error {
  code;
  constructor(code) {
    super(managedTargetMessage(code));
    this.name = "ManagedTargetError";
    this.code = code;
  }
};
function fail(code) {
  throw new ManagedTargetError(code);
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function hasControlCharacters(value) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function isSafeCliToken(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TARGET_ID_LENGTH) return false;
  if (value.startsWith("-")) return false;
  if (hasControlCharacters(value)) return false;
  return !/\s/.test(value);
}
function isHostIdString(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TARGET_ID_LENGTH) return false;
  if (hasControlCharacters(value)) return false;
  return !/\s/.test(value);
}
function isDisplayString(value) {
  return typeof value === "string" && value.length <= MAX_NAME_LENGTH && !hasControlCharacters(value);
}
function isValidRemotePath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PATH_LENGTH) return false;
  if (value.trim().length === 0) return false;
  return !hasControlCharacters(value);
}
function isValidWorkspaceId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_WORKSPACE_ID_LENGTH && value.trim().length > 0;
}
function isValidWorktreeId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_WORKTREE_ID_LENGTH && value.trim().length > 0 && !hasControlCharacters(value);
}
function isSafeSshDestination(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_ALIAS_LENGTH) return false;
  return SSH_ALIAS_PATTERN.test(value);
}
function resolveTimeout(value) {
  if (value === void 0) return DEFAULT_CLI_TIMEOUT_MS;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) fail("invalid_request");
  return Math.max(1, Math.min(Math.floor(value), MAX_CLI_TIMEOUT_MS));
}
function resolveMaxOutputBytes(value) {
  if (value === void 0) return DEFAULT_CLI_MAX_OUTPUT_BYTES;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) fail("invalid_request");
  return Math.max(1, Math.min(Math.floor(value), MAX_CLI_MAX_OUTPUT_BYTES));
}
function buildInvocation(request) {
  if (!isPlainObject(request)) fail("invalid_request");
  const command = request.command;
  const scope = request.scope;
  if (!isPlainObject(scope)) fail("invalid_request");
  if (command === "host list" || command === "environment list") {
    if (scope.kind !== "local") fail("invalid_request");
    return [command === "host list" ? "host" : "environment", "list", "--json"];
  }
  if (command === "worktree list") {
    let selector;
    if (scope.kind === "local") {
      selector = "local";
    } else if (scope.kind === "paired") {
      if (!isSafeCliToken(scope.environmentId)) fail("invalid_request");
      selector = scope.environmentId;
    } else {
      fail("invalid_request");
    }
    const limit = request.limit;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_WORKTREE_LIMIT) {
      fail("invalid_request");
    }
    return ["worktree", "list", "--environment", selector, "--limit", String(limit), "--json"];
  }
  fail("invalid_request");
}
function sanitizeEnv(base) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === void 0) continue;
    if (ROUTING_ENV_KEYS.includes(key)) continue;
    env[key] = value;
  }
  return env;
}
function mapExecFailure(error) {
  if (error instanceof ManagedTargetError) return error;
  if (isPlainObject(error)) {
    const failure = error;
    if (failure.name === "AbortError" || failure.code === "ABORT_ERR") {
      return new ManagedTargetError("cli_aborted");
    }
    if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return new ManagedTargetError("cli_output_too_large");
    }
    if (failure.killed === true) {
      return new ManagedTargetError("cli_timeout");
    }
    if (failure.code === "ENOENT" || failure.code === "EACCES" || failure.code === "ENOTDIR") {
      return new ManagedTargetError("cli_unavailable");
    }
  }
  return new ManagedTargetError("cli_failed");
}
function createOrcaCliRunner(options = {}) {
  const executable = options.executable === void 0 ? process.platform === "linux" ? "orca-ide" : "orca" : options.executable;
  if (typeof executable !== "string" || executable.length === 0 || hasControlCharacters(executable)) {
    fail("invalid_request");
  }
  const execFileImpl = options.execFile ?? execFile2;
  const baseEnv = options.env ?? process.env;
  return {
    async run(request, runOptions = {}) {
      const args = buildInvocation(request);
      const timeout = resolveTimeout(runOptions?.timeoutMs ?? options.timeoutMs);
      const maxOutputBytes = resolveMaxOutputBytes(runOptions?.maxOutputBytes ?? options.maxOutputBytes);
      const signal = runOptions?.signal;
      if (signal?.aborted) fail("cli_aborted");
      const env = sanitizeEnv(baseEnv);
      const stdout = await new Promise((resolve3, reject) => {
        let settled = false;
        const resolveOnce = (value) => {
          if (!settled) {
            settled = true;
            resolve3(value);
          }
        };
        const rejectOnce = (error) => {
          if (!settled) {
            settled = true;
            reject(mapExecFailure(error));
          }
        };
        try {
          execFileImpl(
            executable,
            args,
            {
              encoding: "utf8",
              shell: false,
              timeout,
              killSignal: "SIGKILL",
              maxBuffer: maxOutputBytes,
              env,
              windowsHide: true,
              ...signal ? { signal } : {}
            },
            (error, out) => {
              if (error) {
                rejectOnce(error);
                return;
              }
              resolveOnce(typeof out === "string" ? out : String(out ?? ""));
            }
          );
        } catch (error) {
          rejectOnce(error);
        }
      });
      if (Buffer.byteLength(stdout, "utf8") > maxOutputBytes) fail("cli_output_too_large");
      return { stdout };
    }
  };
}
function parseSelection(input) {
  if (!isPlainObject(input)) fail("invalid_request");
  const kind = input.kind;
  const workspaceId = input.workspaceId;
  if (!isValidWorkspaceId(workspaceId)) fail("invalid_request");
  if (kind === "desktop-unlisted") {
    const environmentId = input.environmentId;
    if (environmentId !== void 0 && !isSafeCliToken(environmentId)) fail("invalid_request");
    return {
      kind,
      workspaceId,
      hostId: null,
      path: null,
      hostKind: environmentId === void 0 ? "unknown" : "runtime",
      targetId: environmentId ?? null,
      environmentId: environmentId ?? null
    };
  }
  if (kind !== "listed") fail("invalid_request");
  const hostId = input.hostId;
  if (hostId !== null && (typeof hostId !== "string" || hostId.length === 0 || hostId.length > MAX_HOST_ID_LENGTH || hasControlCharacters(hostId))) {
    fail("invalid_request");
  }
  if (hostId === null || hostId === "local") fail("workspace_local");
  const path14 = input.path;
  if (!isValidRemotePath(path14)) fail("invalid_request");
  if (hostId.startsWith("ssh:")) {
    const targetId = hostId.slice(4);
    if (!isSafeCliToken(targetId)) fail("unsupported_host");
    return { kind, workspaceId, hostId, path: path14, hostKind: "ssh", targetId, environmentId: null };
  }
  if (hostId.startsWith("runtime:")) {
    const targetId = hostId.slice(8);
    if (!isSafeCliToken(targetId)) fail("unsupported_host");
    return { kind, workspaceId, hostId, path: path14, hostKind: "runtime", targetId, environmentId: null };
  }
  fail("unsupported_host");
}
function normalizeDeps(deps) {
  if (!isPlainObject(deps)) fail("invalid_request");
  const cli = deps.cli;
  if (!isPlainObject(cli) || typeof cli.run !== "function") fail("invalid_request");
  const signal = deps.signal;
  if (signal !== void 0 && (typeof signal !== "object" || signal === null)) fail("invalid_request");
  const timeoutMs = deps.timeoutMs === void 0 ? void 0 : resolveTimeout(deps.timeoutMs);
  const maxOutputBytes = deps.maxOutputBytes === void 0 ? void 0 : resolveMaxOutputBytes(deps.maxOutputBytes);
  return {
    cli,
    ...signal !== void 0 ? { signal } : {},
    ...timeoutMs !== void 0 ? { timeoutMs } : {},
    ...maxOutputBytes !== void 0 ? { maxOutputBytes } : {},
    outputLimit: maxOutputBytes ?? DEFAULT_CLI_MAX_OUTPUT_BYTES
  };
}
function parseEnvelope(stdout, maxBytes) {
  if (typeof stdout !== "string") fail("invalid_cli_output");
  if (Buffer.byteLength(stdout, "utf8") > maxBytes) fail("cli_output_too_large");
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    fail("invalid_cli_output");
  }
  if (!isPlainObject(parsed)) fail("invalid_cli_output");
  if (parsed.ok === false) fail("cli_failed");
  if (parsed.ok !== true || !isPlainObject(parsed.result) || !isPlainObject(parsed._meta)) {
    fail("invalid_cli_output");
  }
  const runtimeId = parsed._meta.runtimeId;
  if (!isSafeCliToken(runtimeId)) fail("invalid_cli_output");
  return { result: parsed.result, runtimeId };
}
async function callCli(context, request) {
  if (context.signal?.aborted) fail("cli_aborted");
  const runOptions = {
    ...context.signal ? { signal: context.signal } : {},
    ...context.timeoutMs !== void 0 ? { timeoutMs: context.timeoutMs } : {},
    ...context.maxOutputBytes !== void 0 ? { maxOutputBytes: context.maxOutputBytes } : {}
  };
  let output;
  try {
    const response = await context.cli.run(request, runOptions);
    if (context.signal?.aborted) fail("cli_aborted");
    if (!isPlainObject(response) || typeof response.stdout !== "string") fail("invalid_cli_output");
    output = response.stdout;
  } catch (error) {
    if (context.signal?.aborted) fail("cli_aborted");
    if (error instanceof ManagedTargetError) throw error;
    if (isPlainObject(error)) {
      const failure = error;
      if (failure.name === "AbortError" || failure.code === "ABORT_ERR") fail("cli_aborted");
      if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") fail("cli_output_too_large");
      if (failure.killed === true) fail("cli_timeout");
    }
    fail("cli_failed");
  }
  return parseEnvelope(output, context.outputLimit);
}
function parseHostList(result) {
  if (result.truncated !== void 0) {
    if (result.truncated === true) fail("list_truncated");
    if (result.truncated !== false) fail("invalid_cli_output");
  }
  const hosts = result.hosts;
  if (!Array.isArray(hosts)) fail("invalid_cli_output");
  let localRows = 0;
  const ssh = [];
  const environments = [];
  for (const row of hosts) {
    if (!isPlainObject(row) || typeof row.kind !== "string") fail("invalid_cli_output");
    if (row.kind === "local") {
      if (row.id !== "local") fail("invalid_cli_output");
      if (!isDisplayString(row.name)) fail("invalid_cli_output");
      localRows += 1;
      continue;
    }
    if (row.kind === "ssh") {
      if (!isSafeCliToken(row.id)) fail("invalid_cli_output");
      if (!isDisplayString(row.name)) fail("invalid_cli_output");
      if (row.connected !== void 0 && typeof row.connected !== "boolean") fail("invalid_cli_output");
      ssh.push({
        id: row.id,
        name: row.name,
        ...row.connected !== void 0 ? { connected: row.connected } : {}
      });
      continue;
    }
    if (row.kind === "environment") {
      if (!isSafeCliToken(row.id)) fail("invalid_cli_output");
      if (!isDisplayString(row.name)) fail("invalid_cli_output");
      environments.push({ id: row.id, name: row.name });
      continue;
    }
  }
  if (localRows !== 1) fail("invalid_cli_output");
  return { ssh, environments };
}
function parseDeployment(row) {
  const deployment = row.orcadDeployment;
  if (deployment === void 0 || deployment === null) {
    return { sshTargetId: null, deploymentGeneration: null };
  }
  if (!isPlainObject(deployment)) fail("invalid_cli_output");
  if (deployment.kind !== void 0) {
    if (typeof deployment.kind !== "string") fail("invalid_cli_output");
    if (deployment.kind !== "ssh" && deployment.kind !== "orcad") {
      return { sshTargetId: null, deploymentGeneration: null };
    }
  }
  let sshTargetId = null;
  if (deployment.sshTargetId !== void 0 && deployment.sshTargetId !== null) {
    if (!isSafeCliToken(deployment.sshTargetId)) fail("invalid_cli_output");
    sshTargetId = deployment.sshTargetId;
  }
  let deploymentGeneration = null;
  if (deployment.sshTargetGeneration !== void 0 && deployment.sshTargetGeneration !== null) {
    const generation = deployment.sshTargetGeneration;
    if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0) {
      fail("invalid_cli_output");
    }
    deploymentGeneration = generation;
  }
  return { sshTargetId, deploymentGeneration };
}
function parseEnvironmentList(result) {
  if (result.truncated !== void 0) {
    if (result.truncated === true) fail("list_truncated");
    if (result.truncated !== false) fail("invalid_cli_output");
  }
  const rows = result.environments;
  if (!Array.isArray(rows)) fail("invalid_cli_output");
  const environments = [];
  for (const row of rows) {
    if (!isPlainObject(row)) fail("invalid_cli_output");
    if (!isSafeCliToken(row.id)) fail("invalid_cli_output");
    if (!isDisplayString(row.name)) fail("invalid_cli_output");
    if (!isSafeCliToken(row.runtimeId)) fail("invalid_cli_output");
    const deployment = parseDeployment(row);
    environments.push({
      id: row.id,
      name: row.name,
      runtimeId: row.runtimeId,
      sshTargetId: deployment.sshTargetId,
      deploymentGeneration: deployment.deploymentGeneration
    });
  }
  return environments;
}
function parseHostIdArray(value) {
  if (!Array.isArray(value)) fail("invalid_cli_output");
  const result = [];
  for (const entry of value) {
    if (!isHostIdString(entry)) fail("invalid_cli_output");
    result.push(entry);
  }
  return result;
}
function parseWorktreeList(result, runtimeId) {
  const rows = result.worktrees;
  if (!Array.isArray(rows)) fail("invalid_cli_output");
  const hostScope = result.hostScope;
  if (!isPlainObject(hostScope)) fail("invalid_cli_output");
  const hostIds = parseHostIdArray(hostScope.hostIds);
  const omittedHostIds = parseHostIdArray(hostScope.omittedHostIds);
  const totalCount = result.totalCount;
  if (typeof totalCount !== "number" || !Number.isSafeInteger(totalCount) || totalCount < 0) {
    fail("invalid_cli_output");
  }
  if (typeof result.truncated !== "boolean") fail("invalid_cli_output");
  const worktrees = [];
  for (const row of rows) {
    if (!isPlainObject(row)) fail("invalid_cli_output");
    if (!isValidWorktreeId(row.id)) fail("invalid_cli_output");
    if (!isHostIdString(row.hostId)) fail("invalid_cli_output");
    if (!isValidRemotePath(row.path)) fail("invalid_cli_output");
    worktrees.push({ id: row.id, hostId: row.hostId, path: row.path });
  }
  return {
    worktrees,
    hostIds,
    omittedHostIds,
    totalCount,
    truncated: result.truncated,
    runtimeId
  };
}
async function loadOrcaState(context) {
  const [environments, hosts] = await Promise.all([
    callCli(context, { command: "environment list", scope: { kind: "local" } }),
    callCli(context, { command: "host list", scope: { kind: "local" } })
  ]);
  return { envList: parseEnvironmentList(environments.result), hostList: parseHostList(hosts.result) };
}
async function fetchLocalWorktrees(context) {
  const response = await callCli(context, {
    command: "worktree list",
    scope: { kind: "local" },
    limit: DEFAULT_WORKTREE_LIMIT
  });
  const list = parseWorktreeList(response.result, response.runtimeId);
  assertWorktreeIntegrity(list);
  return list;
}
function assertWorktreeIntegrity(list) {
  if (list.truncated) fail("worktree_truncated");
  if (list.totalCount !== list.worktrees.length) fail("worktree_truncated");
  if (!isSafeCliToken(list.runtimeId)) fail("invalid_cli_output");
}
function findExactWorktreeRow(list, workspaceId) {
  const matches = list.worktrees.filter((row) => row.id === workspaceId);
  if (matches.length > 1) fail("worktree_duplicate");
  if (matches.length === 0) fail("worktree_missing");
  return matches[0];
}
function assertHostCovered(list, hostId) {
  if (list.omittedHostIds.includes(hostId)) fail("host_not_covered");
  if (!list.hostIds.includes(hostId)) fail("host_not_covered");
}
function findRuntimeForSshTarget(targetId, envList) {
  const matches = envList.filter((row) => row.sshTargetId === targetId);
  if (matches.length === 0) {
    if (envList.length === 0) fail("runtime_missing");
    fail("deployment_missing");
  }
  if (matches.length > 1) fail("deployment_ambiguous");
  return matches[0];
}
function assertSafeSshTarget(target, hostList) {
  if (!isSafeSshDestination(target.name)) fail("invalid_alias");
  const lowerName = target.name.toLowerCase();
  const sameName = hostList.ssh.filter((row) => row.name.toLowerCase() === lowerName);
  if (sameName.length !== 1 || sameName[0].id !== target.id) fail("invalid_alias");
}
function verifyRuntimeAndTarget(env, envList, hostList) {
  const envMatches = envList.filter((row) => row.id === env.id);
  if (envMatches.length === 0) fail("runtime_missing");
  if (envMatches.length > 1) fail("runtime_duplicate");
  const hostEnvRows = hostList.environments.filter((row) => row.id === env.id);
  if (hostEnvRows.length === 0) fail("runtime_stale");
  if (hostEnvRows.length > 1) fail("runtime_duplicate");
  if (env.sshTargetId === null || env.deploymentGeneration === null) fail("deployment_missing");
  const targetRows = hostList.ssh.filter((row) => row.id === env.sshTargetId);
  if (targetRows.length === 0) fail("ssh_target_missing");
  if (targetRows.length > 1) fail("ssh_target_duplicate");
  const targetOwners = envList.filter((row) => row.sshTargetId === env.sshTargetId);
  if (targetOwners.length > 1) fail("deployment_ambiguous");
  assertSafeSshTarget(targetRows[0], hostList);
  return targetRows[0];
}
function managedEnvironmentLabel(binding) {
  if (binding.runtimeName.length === 0 || binding.runtimeName === binding.sshTargetName) {
    return binding.sshTargetName;
  }
  return `${binding.runtimeName} \xB7 ${binding.sshTargetName}`;
}
function buildCandidate(selection, env, target, row, discovery, runtimeQuery, workspaceHostId) {
  if (env.deploymentGeneration === null) fail("deployment_missing");
  const binding = {
    workspaceId: selection.workspaceId,
    discovery,
    workspaceHostId,
    runtimeId: env.id,
    runtimeInstanceId: env.runtimeId,
    deploymentGeneration: env.deploymentGeneration,
    runtimeName: env.name,
    runtimeQuery,
    sshTargetId: target.id,
    sshTargetName: target.name,
    projectPath: row.path,
    requiresConfirmation: true
  };
  return { status: "candidate", binding };
}
async function discoverListedRuntime(context, selection) {
  const { hostList, envList } = await loadOrcaState(context);
  const envId = selection.targetId;
  if (envId === null) fail("unsupported_host");
  const envMatches = envList.filter((row2) => row2.id === envId);
  if (envMatches.length === 0) fail("runtime_missing");
  if (envMatches.length > 1) fail("runtime_duplicate");
  const env = envMatches[0];
  const target = verifyRuntimeAndTarget(env, envList, hostList);
  const response = await callCli(context, {
    command: "worktree list",
    scope: { kind: "paired", environmentId: env.id },
    limit: DEFAULT_WORKTREE_LIMIT
  });
  if (response.runtimeId !== env.runtimeId) fail("runtime_stale");
  const worktrees = parseWorktreeList(response.result, response.runtimeId);
  assertWorktreeIntegrity(worktrees);
  const row = findExactWorktreeRow(worktrees, selection.workspaceId);
  if (row.hostId !== "local" && row.hostId !== `runtime:${env.id}`) fail("worktree_mismatch");
  assertHostCovered(worktrees, row.hostId);
  if (row.path !== selection.path) fail("worktree_mismatch");
  return buildCandidate(selection, env, target, row, "listed", "paired", selection.hostId);
}
async function discoverListedSsh(context, selection) {
  const { hostList, envList } = await loadOrcaState(context);
  const targetId = selection.targetId;
  if (targetId === null) fail("unsupported_host");
  const env = findRuntimeForSshTarget(targetId, envList);
  const target = verifyRuntimeAndTarget(env, envList, hostList);
  if (target.id !== targetId) fail("deployment_missing");
  const worktrees = await fetchLocalWorktrees(context);
  const row = findExactWorktreeRow(worktrees, selection.workspaceId);
  if (row.hostId !== selection.hostId) fail("worktree_mismatch");
  assertHostCovered(worktrees, row.hostId);
  if (row.path !== selection.path) fail("worktree_mismatch");
  return buildCandidate(selection, env, target, row, "listed", "local", selection.hostId);
}
async function discoverDesktopUnlisted(context, selection) {
  const worktrees = await fetchLocalWorktrees(context);
  const row = findExactWorktreeRow(worktrees, selection.workspaceId);
  if (row.hostId === "local") fail("workspace_local");
  if (!row.hostId.startsWith("ssh:")) fail("unsupported_host");
  const targetId = row.hostId.slice(4);
  if (!isSafeCliToken(targetId)) fail("unsupported_host");
  assertHostCovered(worktrees, row.hostId);
  const { hostList, envList } = await loadOrcaState(context);
  const env = findRuntimeForSshTarget(targetId, envList);
  const target = verifyRuntimeAndTarget(env, envList, hostList);
  if (target.id !== targetId) fail("deployment_missing");
  return buildCandidate(selection, env, target, row, "desktop-unlisted", "local", row.hostId);
}
function assertLocalInventoryComplete(list) {
  const { worktrees, hostIds, omittedHostIds } = list;
  if (worktrees.length === 0 && hostIds.length === 0) {
    if (omittedHostIds.length === 0 || omittedHostIds.length === 1 && omittedHostIds[0] === "local") return;
  }
  if (omittedHostIds.length > 0 || !hostIds.includes("local")) fail("host_not_covered");
}
async function discoverDesktopUnlistedPicked(context, selection) {
  const [{ hostList, envList }, localWorktrees] = await Promise.all([
    loadOrcaState(context),
    fetchLocalWorktrees(context)
  ]);
  const envId = selection.environmentId;
  if (envId === null) fail("invalid_request");
  const envMatches = envList.filter((row2) => row2.id === envId);
  if (envMatches.length === 0) fail("runtime_missing");
  if (envMatches.length > 1) fail("runtime_duplicate");
  const env = envMatches[0];
  const target = verifyRuntimeAndTarget(env, envList, hostList);
  assertLocalInventoryComplete(localWorktrees);
  const localMatches = localWorktrees.worktrees.filter((row2) => row2.id === selection.workspaceId);
  if (localMatches.length > 1) fail("worktree_duplicate");
  if (localMatches.length === 1) {
    if (localMatches[0].hostId === "local") fail("workspace_local");
    fail("worktree_mismatch");
  }
  const response = await callCli(context, {
    command: "worktree list",
    scope: { kind: "paired", environmentId: env.id },
    limit: DEFAULT_WORKTREE_LIMIT
  });
  if (response.runtimeId !== env.runtimeId) fail("runtime_stale");
  const worktrees = parseWorktreeList(response.result, response.runtimeId);
  assertWorktreeIntegrity(worktrees);
  const row = findExactWorktreeRow(worktrees, selection.workspaceId);
  if (row.hostId !== "local" && row.hostId !== `runtime:${env.id}`) fail("worktree_mismatch");
  assertHostCovered(worktrees, row.hostId);
  return buildCandidate(selection, env, target, row, "desktop-unlisted", "paired", `runtime:${env.id}`);
}
function reasonFromError(error) {
  if (error instanceof ManagedTargetError && KNOWN_REASONS.has(error.code)) return error.code;
  return "cli_failed";
}
async function discover(selection, deps) {
  const context = normalizeDeps(deps);
  const parsed = parseSelection(selection);
  if (parsed.kind === "desktop-unlisted") {
    if (parsed.environmentId !== null) return discoverDesktopUnlistedPicked(context, parsed);
    return discoverDesktopUnlisted(context, parsed);
  }
  if (parsed.hostKind === "runtime") return discoverListedRuntime(context, parsed);
  return discoverListedSsh(context, parsed);
}
async function listManagedRuntimes(deps) {
  try {
    const context = normalizeDeps(deps);
    const { hostList, envList } = await loadOrcaState(context);
    const choices = [];
    let firstFailure = null;
    for (const env of envList) {
      try {
        const target = verifyRuntimeAndTarget(env, envList, hostList);
        choices.push({
          environmentId: env.id,
          name: managedEnvironmentLabel({ runtimeName: env.name, sshTargetName: target.name })
        });
      } catch (error) {
        if (firstFailure === null) firstFailure = reasonFromError(error);
      }
    }
    if (choices.length > 0) return { status: "choices", choices };
    return { status: "none", reason: firstFailure ?? "runtime_missing" };
  } catch (error) {
    return { status: "none", reason: reasonFromError(error) };
  }
}
async function discoverManagedTarget(selection, deps) {
  try {
    return await discover(selection, deps);
  } catch (error) {
    return { status: "none", reason: reasonFromError(error) };
  }
}
function parseBinding(value) {
  if (!isPlainObject(value)) fail("invalid_binding");
  if (!isValidWorkspaceId(value.workspaceId)) fail("invalid_binding");
  const discovery = value.discovery;
  if (discovery !== "listed" && discovery !== "desktop-unlisted") fail("invalid_binding");
  const runtimeId = value.runtimeId;
  if (!isSafeCliToken(runtimeId)) fail("invalid_binding");
  const runtimeInstanceId = value.runtimeInstanceId;
  if (!isSafeCliToken(runtimeInstanceId)) fail("invalid_binding");
  const deploymentGeneration = value.deploymentGeneration;
  if (typeof deploymentGeneration !== "number" || !Number.isSafeInteger(deploymentGeneration) || deploymentGeneration < 0) {
    fail("invalid_binding");
  }
  const sshTargetId = value.sshTargetId;
  if (!isSafeCliToken(sshTargetId)) fail("invalid_binding");
  const workspaceHostId = value.workspaceHostId;
  if (workspaceHostId !== `runtime:${runtimeId}` && workspaceHostId !== `ssh:${sshTargetId}`) {
    fail("invalid_binding");
  }
  if (!isDisplayString(value.runtimeName)) fail("invalid_binding");
  if (!isSafeSshDestination(value.sshTargetName)) fail("invalid_alias");
  const expectedQuery = workspaceHostId.startsWith("runtime:") ? "paired" : "local";
  if (value.runtimeQuery !== expectedQuery) fail("invalid_binding");
  if (!isValidRemotePath(value.projectPath)) fail("invalid_binding");
  if (value.requiresConfirmation !== true) fail("invalid_binding");
  return {
    workspaceId: value.workspaceId,
    discovery,
    workspaceHostId,
    runtimeId,
    runtimeInstanceId,
    deploymentGeneration,
    runtimeName: value.runtimeName,
    runtimeQuery: expectedQuery,
    sshTargetId,
    sshTargetName: value.sshTargetName,
    projectPath: value.projectPath,
    requiresConfirmation: true
  };
}
function sameBinding(left, right) {
  return left.workspaceId === right.workspaceId && left.discovery === right.discovery && left.workspaceHostId === right.workspaceHostId && left.runtimeId === right.runtimeId && left.runtimeInstanceId === right.runtimeInstanceId && left.deploymentGeneration === right.deploymentGeneration && left.runtimeName === right.runtimeName && left.runtimeQuery === right.runtimeQuery && left.sshTargetId === right.sshTargetId && left.sshTargetName === right.sshTargetName && left.projectPath === right.projectPath && left.requiresConfirmation === right.requiresConfirmation;
}
function selectionMatchesBinding(parsed, binding) {
  if (parsed.workspaceId !== binding.workspaceId || parsed.kind !== binding.discovery) return false;
  if (parsed.kind === "listed") {
    return parsed.hostId === binding.workspaceHostId && parsed.path === binding.projectPath;
  }
  if (binding.workspaceHostId.startsWith("runtime:")) return parsed.environmentId === binding.runtimeId;
  return parsed.environmentId === null;
}
async function revalidateManagedTarget(input, deps) {
  let binding;
  try {
    if (!isPlainObject(input)) fail("invalid_binding");
    binding = parseBinding(input.binding);
  } catch (error) {
    return { status: "stale", reason: reasonFromError(error) };
  }
  let selection;
  const rawSelection = input.selection;
  if (rawSelection !== void 0) {
    let parsed;
    try {
      parsed = parseSelection(rawSelection);
    } catch (error) {
      return { status: "stale", reason: reasonFromError(error) };
    }
    if (!selectionMatchesBinding(parsed, binding)) {
      return { status: "stale", reason: "binding_changed" };
    }
    selection = rawSelection;
  } else if (binding.discovery === "listed") {
    selection = {
      kind: "listed",
      workspaceId: binding.workspaceId,
      hostId: binding.workspaceHostId,
      path: binding.projectPath
    };
  } else if (binding.workspaceHostId.startsWith("runtime:")) {
    selection = {
      kind: "desktop-unlisted",
      workspaceId: binding.workspaceId,
      environmentId: binding.runtimeId
    };
  } else {
    selection = { kind: "desktop-unlisted", workspaceId: binding.workspaceId };
  }
  const result = await discoverManagedTarget(selection, deps);
  if (result.status !== "candidate") return { status: "stale", reason: result.reason };
  if (!sameBinding(binding, result.binding)) return { status: "stale", reason: "binding_changed" };
  return { status: "current", binding: result.binding };
}
function approveManagedTarget(input) {
  try {
    if (!isPlainObject(input)) fail("invalid_binding");
    if (Object.prototype.hasOwnProperty.call(input, "sshAlias") || Object.prototype.hasOwnProperty.call(input, "destination")) {
      return { status: "rejected", reason: "invalid_request" };
    }
    const binding = parseBinding(input.binding);
    if (input.approved !== true) return { status: "rejected", reason: "not_approved" };
    const target = {
      ...binding,
      approved: true
    };
    return { status: "approved", target };
  } catch (error) {
    if (error instanceof ManagedTargetError && (error.code === "invalid_binding" || error.code === "invalid_alias")) {
      return { status: "rejected", reason: error.code };
    }
    return { status: "rejected", reason: "invalid_binding" };
  }
}

// plugin/src/managed-connection.ts
import { randomUUID as randomUUID2 } from "node:crypto";

// plugin/src/managed-assets.ts
import { createHash } from "node:crypto";
var SHA256_HEX_RE = /^[0-9a-f]{64}$/;
var MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;
function embeddedString(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Managed remote ${name} asset is missing.`);
  }
  return value;
}
function sha256Hex3(data) {
  return createHash("sha256").update(data).digest("hex");
}
function getManagedAssets() {
  const launcherSource = embeddedString(
    true ? `#!/bin/sh
# TeXPane managed remote launcher (POSIX sh).
#
# Invocation over SSH (positional arguments only; user data is never eval'd):
#   sh -c '<launcher source>' texpane-remote \\
#     <workspace> <payload-sha256> <payload-length> [node-path] [startup-timeout-seconds]
#
# Orca selects the workspace. The service discovers projects within that root.
#
# stdin:
#   17 bytes: 16 lowercase hex payload byte length + LF
#   65 bytes: 64 lowercase hex payload SHA-256 + LF
#   <payload-length> raw payload bytes (workspace service bundle)
#   then held open by the SSH client; EOF requests shutdown.
#
# stdout:
#   exactly one line: workspace service startup JSON. Private; contains the token.
# stderr:
#   "texpane-remote: error: <code>: <message>" without credentials.
#
# Exit status: 0 clean EOF shutdown; 2 invalid args/header/project; 3 payload/runtime;
#              4 Node missing; 5 startup failure/timeout; 6 server exited;
#              7 signal-triggered shutdown; 8 Node too old; 9 Node verification failed.

set -u
umask 077
LC_ALL=C
export LC_ALL

# Preserve the launcher input on fd 3. POSIX assigns /dev/null to stdin of asynchronous lists
# before explicit redirections, so the watcher must attach to fd 3 explicitly. Main-shell helpers
# get /dev/null on fd 0; the server child and watchdog close fd 3.
exec 3<&0
exec 0</dev/null
unset NODE_OPTIONS NODE_PATH 2>/dev/null || true

PROG=texpane-remote
CLEANED=0
RUNTIME_BASE=
RUNTIME=
SERVER_PID=
WATCHER_PID=
WATCHDOG_PID=

cleanup() {
  if [ "\${CLEANED:-0}" = 1 ]; then
    return 0
  fi
  CLEANED=1
  trap '' HUP INT TERM
  trap - 0
  if [ -n "\${WATCHDOG_PID:-}" ]; then
    kill -KILL "$WATCHDOG_PID" 2>/dev/null || true
    wait "$WATCHDOG_PID" 2>/dev/null || true
    WATCHDOG_PID=
  fi
  if [ -n "\${WATCHER_PID:-}" ]; then
    kill -KILL "$WATCHER_PID" 2>/dev/null || true
    wait "$WATCHER_PID" 2>/dev/null || true
    WATCHER_PID=
  fi
  if [ -n "\${SERVER_PID:-}" ]; then
    if kill -0 "$SERVER_PID" 2>/dev/null; then
      kill -TERM "$SERVER_PID" 2>/dev/null || true
      cleanup_tries=0
      while kill -0 "$SERVER_PID" 2>/dev/null && [ "$cleanup_tries" -lt 30 ]; do
        cleanup_tries=$((cleanup_tries + 1))
        sleep 0.1 2>/dev/null || sleep 1
      done
      if kill -0 "$SERVER_PID" 2>/dev/null; then
        kill -KILL "$SERVER_PID" 2>/dev/null || true
      fi
    fi
    wait "$SERVER_PID" 2>/dev/null || true
    SERVER_PID=
  fi
  if [ -n "\${RUNTIME:-}" ] && [ -n "\${RUNTIME_BASE:-}" ]; then
    case "$RUNTIME" in
      "$RUNTIME_BASE"/texpane-remote.*)
        if [ -L "$RUNTIME" ]; then
          rm -f -- "$RUNTIME" 2>/dev/null || true
        elif [ -d "$RUNTIME" ]; then
          rm -rf -- "$RUNTIME" 2>/dev/null || true
        fi
        ;;
    esac
  fi
  RUNTIME=
  return 0
}

trap 'cleanup' 0
trap 'cleanup; exit 7' HUP INT TERM

die() {
  die_code=$1
  die_status=$2
  shift 2
  printf '%s: error: %s: %s\\n' "$PROG" "$die_code" "$*" >&2
  exit "$die_status"
}

choose_runtime_base() {
  base=
  if [ -n "\${XDG_RUNTIME_DIR:-}" ] && [ -d "$XDG_RUNTIME_DIR" ] && [ -w "$XDG_RUNTIME_DIR" ]; then
    base=$XDG_RUNTIME_DIR
  elif [ -n "\${TMPDIR:-}" ] && [ -d "$TMPDIR" ] && [ -w "$TMPDIR" ]; then
    base=$TMPDIR
  else
    base=/tmp
  fi
  case "$base" in
    /*) ;;
    *) base=/tmp ;;
  esac
  while [ "$base" != "/" ] && [ "\${base%/}" != "$base" ]; do
    base=\${base%/}
  done
  printf '%s' "$base"
}

read_exact() {
  read_want=$1
  read_out=$2
  if [ -e "$read_out" ] || [ -L "$read_out" ]; then
    return 1
  fi
  : > "$read_out" 2>/dev/null || return 1
  read_got=0
  while [ "$read_got" -lt "$read_want" ]; do
    read_remain=$((read_want - read_got))
    read_chunk=$read_remain
    if [ "$read_chunk" -gt 65536 ]; then
      read_chunk=65536
    fi
    if ! dd bs="$read_chunk" count=1 <&3 2>/dev/null >> "$read_out"; then
      return 1
    fi
    read_size=$(wc -c < "$read_out" 2>/dev/null) || return 1
    read_size=$((read_size + 0))
    if [ "$read_size" -le "$read_got" ]; then
      return 1
    fi
    read_got=$read_size
  done
  return 0
}

sha256_of() {
  sha_file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha_out=$(sha256sum "$sha_file" 2>/dev/null) || return 1
    printf '%s' "\${sha_out%% *}"
    return 0
  fi
  if command -v shasum >/dev/null 2>&1; then
    sha_out=$(shasum -a 256 "$sha_file" 2>/dev/null) || return 1
    printf '%s' "\${sha_out%% *}"
    return 0
  fi
  if command -v openssl >/dev/null 2>&1; then
    sha_out=$(openssl dgst -sha256 "$sha_file" 2>/dev/null) || return 1
    printf '%s' "\${sha_out##* }"
    return 0
  fi
  return 1
}

node_major() {
  nm_bin=$1
  nm_out=$("$nm_bin" --version < /dev/null 3<&- 2>/dev/null) || return 1
  case "$nm_out" in
    v*) nm_rest=\${nm_out#v} ;;
    *) return 1 ;;
  esac
  nm_major=\${nm_rest%%.*}
  case "$nm_major" in
    '' | *[!0-9]*) return 1 ;;
  esac
  printf '%s' "$nm_major"
  return 0
}

stat_meta() {
  sm_path=$1
  if sm_line=$(stat -c '%F|%a|%u|%s|%h' "$sm_path" 2>/dev/null); then
    printf '%s' "$sm_line"
    return 0
  fi
  if sm_line=$(stat -f '%HT|%Lp|%u|%z|%l' "$sm_path" 2>/dev/null); then
    printf '%s' "$sm_line"
    return 0
  fi
  return 1
}

# Read-only fallback to the already-provisioned Orca-managed Node runtime. Returns 0 when the
# exact pinned path exists and is verified, 1 when it is absent or unsupported on this host, and
# 2 when a candidate exists but fails symlink, ownership, permission, size or SHA-256 checks.
# A foreign-owned regular executable is copied to a private session file under the TeXPane
# runtime, and the copy is verified by size and SHA-256 before being made executable. No
# candidate is ever executed before all checks pass.
verify_orca_node() {
  orca_node_candidate=
  von_os=$(uname -s 2>/dev/null) || return 1
  [ "$von_os" = "Linux" ] || return 1
  von_arch=$(uname -m 2>/dev/null) || return 1
  case "$von_arch" in
    x86_64 | amd64)
      von_sha=a7ec1b37e6ff9d187e4198c5b6df9a4eb1c74dd31804fb3bac55cc4ceca1ac01
      von_size=126891984
      ;;
    aarch64 | arm64)
      von_sha=8f9c2a55879e9705cb285b6cdd649d95df642c6720f052cb30f300d2677da99f
      von_size=123446736
      ;;
    *) return 1 ;;
  esac
  [ -n "\${HOME:-}" ] || return 1
  case "$HOME" in
    /*) ;;
    *) return 1 ;;
  esac
  von_uid=$(id -u 2>/dev/null) || return 2
  case "$von_uid" in
    '' | *[!0-9]*) return 2 ;;
  esac
  von_dir="$HOME/.orca-remote/runtimes/node-$von_sha"
  von_candidate="$von_dir/bin/node"
  von_index=0
  von_dir_write_mask=$((0022))
  for von_part in "$HOME" "$HOME/.orca-remote" "$HOME/.orca-remote/runtimes" "$von_dir" "$von_dir/bin" "$von_candidate"; do
    if [ ! -e "$von_part" ] && [ ! -L "$von_part" ]; then
      return 1
    fi
    if [ -L "$von_part" ]; then
      return 2
    fi
    von_meta=$(stat_meta "$von_part") || return 2
    von_type=\${von_meta%%|*}
    von_rest=\${von_meta#*|}
    von_mode=\${von_rest%%|*}
    von_rest=\${von_rest#*|}
    von_owner=\${von_rest%%|*}
    von_rest=\${von_rest#*|}
    von_bytes=\${von_rest%%|*}
    von_links=\${von_rest#*|}
    case "$von_mode" in
      '' | *[!0-7]*) return 2 ;;
    esac
    case "$von_owner" in
      '' | *[!0-9]*) return 2 ;;
    esac
    case "$von_bytes" in
      '' | *[!0-9]*) return 2 ;;
    esac
    case "$von_links" in
      '' | *[!0-9]*) return 2 ;;
    esac
    von_mode_num=$((0$von_mode))
    if [ "$von_index" -lt 5 ]; then
      case "$von_type" in
        directory | Directory) ;;
        *) return 2 ;;
      esac
      if [ "$von_owner" -ne "$von_uid" ] || [ $((von_mode_num & von_dir_write_mask)) -ne 0 ]; then
        return 2
      fi
      # Orca can create 0775 directories under its private 0700 root. Only
      # the owner can traverse that root. Keep rejecting world-writable paths.
      if [ "$von_part" = "$HOME/.orca-remote" ] && [ "$von_mode_num" -eq $((0700)) ]; then
        von_dir_write_mask=$((0002))
      fi
    else
      case "$von_type" in
        "regular file" | "Regular File") ;;
        *) return 2 ;;
      esac
      if [ "$von_links" -ne 1 ] || [ $((von_mode_num & 0022)) -ne 0 ]; then
        return 2
      fi
      if [ $((von_mode_num & 0100)) -eq 0 ]; then
        return 2
      fi
      if [ "$von_bytes" -ne "$von_size" ]; then
        return 2
      fi
      von_leaf_owner=$von_owner
    fi
    von_index=$((von_index + 1))
  done
  von_actual=$(sha256_of "$von_candidate") || return 2
  if [ "$von_actual" != "$von_sha" ]; then
    return 2
  fi
  if [ "$von_leaf_owner" -eq "$von_uid" ]; then
    orca_node_candidate=$von_candidate
    return 0
  fi
  von_copy="$RUNTIME/orca-node"
  if [ -e "$von_copy" ] || [ -L "$von_copy" ]; then
    return 2
  fi
  von_blocks=$(((von_size + 65535) / 65536))
  if ! dd if="$von_candidate" of="$von_copy" bs=65536 count="$von_blocks" < /dev/null 3<&- 2>/dev/null; then
    return 2
  fi
  if [ -L "$von_copy" ] || [ ! -f "$von_copy" ]; then
    return 2
  fi
  von_copy_bytes=$(wc -c < "$von_copy" 2>/dev/null) || return 2
  von_copy_bytes=$((von_copy_bytes + 0))
  if [ "$von_copy_bytes" -ne "$von_size" ]; then
    return 2
  fi
  von_copy_sha=$(sha256_of "$von_copy") || return 2
  if [ "$von_copy_sha" != "$von_sha" ]; then
    return 2
  fi
  chmod 500 "$von_copy" 2>/dev/null || return 2
  orca_node_candidate=$von_copy
  return 0
}

if [ "$#" -lt 4 ] || [ "$#" -gt 5 ]; then
  die invalid_args 2 "Expected 4 or 5 arguments: project payload-sha256 payload-length [node-path] [startup-timeout-seconds]."
fi

project=$1
expected_sha=$2
payload_len=$3
node_arg=\${4:-}
timeout_arg=\${5:-15}

case "$project" in
  '') die invalid_project 2 "Project path is empty." ;;
  /*) ;;
  *) die invalid_project 2 "Project path must be absolute." ;;
esac
case "$project" in
  *"
"* | *"$(printf '\\r')"*)
    die invalid_project 2 "Project path must not contain newline or carriage return characters."
    ;;
esac
if [ ! -d "$project" ]; then
  die invalid_project 2 "Project directory does not exist or is not a directory."
fi

case "$expected_sha" in
  '' | *[!0-9a-f]*) die invalid_args 2 "Payload SHA-256 must be 64 lowercase hex characters." ;;
esac
if [ "\${#expected_sha}" -ne 64 ]; then
  die invalid_args 2 "Payload SHA-256 must be 64 lowercase hex characters."
fi

case "$payload_len" in
  '' | *[!0-9]*) die invalid_args 2 "Payload length must be a positive decimal integer." ;;
  0*) die invalid_args 2 "Payload length must be a positive decimal integer without leading zeros." ;;
esac
if [ "$payload_len" -le 0 ] 2>/dev/null || [ "$payload_len" -gt 33554432 ] 2>/dev/null; then
  die invalid_args 2 "Payload length is out of range."
fi

if [ -n "$node_arg" ]; then
  case "$node_arg" in
    /*) ;;
    *) die invalid_args 2 "Node path must be absolute." ;;
  esac
  case "$node_arg" in
    *"
"* | *"$(printf '\\r')"*)
      die invalid_args 2 "Node path must not contain newline or carriage return characters."
      ;;
  esac
fi

case "$timeout_arg" in
  '' | *[!0-9]*) die invalid_args 2 "Startup timeout must be an integer from 1 to 120 seconds." ;;
  0*) die invalid_args 2 "Startup timeout must be an integer from 1 to 120 seconds." ;;
esac
if [ "$timeout_arg" -lt 1 ] 2>/dev/null || [ "$timeout_arg" -gt 120 ] 2>/dev/null; then
  die invalid_args 2 "Startup timeout must be an integer from 1 to 120 seconds."
fi

if ! command -v mktemp >/dev/null 2>&1; then
  die runtime_setup 3 "mktemp is required to create a private runtime directory."
fi
RUNTIME_BASE=$(choose_runtime_base)
RUNTIME=$(mktemp -d "$RUNTIME_BASE/texpane-remote.XXXXXXXX" 2>/dev/null) || {
  die runtime_setup 3 "Could not create a private runtime directory."
}
case "$RUNTIME" in
  "$RUNTIME_BASE"/texpane-remote.*) ;;
  *) die runtime_setup 3 "Unexpected runtime directory path." ;;
esac
if [ -L "$RUNTIME" ] || [ ! -d "$RUNTIME" ]; then
  die runtime_setup 3 "Runtime directory is not a private directory."
fi
chmod 700 "$RUNTIME" 2>/dev/null || die runtime_setup 3 "Could not restrict runtime directory permissions."

hdr_len_file="$RUNTIME/header.len"
hdr_sha_file="$RUNTIME/header.sha"
if ! read_exact 17 "$hdr_len_file"; then
  die payload_incomplete 3 "stdin ended before the payload header was received."
fi
if ! read_exact 65 "$hdr_sha_file"; then
  die payload_incomplete 3 "stdin ended before the payload header was received."
fi
hdr_len=$(cat "$hdr_len_file" 2>/dev/null) || die runtime_setup 3 "Could not read the payload header."
hdr_sha=$(cat "$hdr_sha_file" 2>/dev/null) || die runtime_setup 3 "Could not read the payload header."
case "$hdr_len" in
  '' | *[!0-9a-f]*) die invalid_header 2 "Payload length header is invalid." ;;
esac
if [ "\${#hdr_len}" -ne 16 ]; then
  die invalid_header 2 "Payload length header is invalid."
fi
case "$hdr_sha" in
  '' | *[!0-9a-f]*) die invalid_header 2 "Payload hash header is invalid." ;;
esac
if [ "\${#hdr_sha}" -ne 64 ]; then
  die invalid_header 2 "Payload hash header is invalid."
fi
len_hex=$(printf '%016x' "$payload_len") || die invalid_header 2 "Could not format the payload length."
if [ "$hdr_len" != "$len_hex" ]; then
  die invalid_header 2 "Payload length header does not match the launch argument."
fi
if [ "$hdr_sha" != "$expected_sha" ]; then
  die invalid_header 2 "Payload hash header does not match the launch argument."
fi

payload_file="$RUNTIME/texpane-server.mjs"
if ! read_exact "$payload_len" "$payload_file"; then
  die payload_incomplete 3 "stdin ended before the complete server payload was received."
fi
if [ -L "$payload_file" ] || [ ! -f "$payload_file" ]; then
  die runtime_setup 3 "Payload path is not a regular file."
fi

actual_sha=$(sha256_of "$payload_file") || {
  die payload_hash_mismatch 3 "No SHA-256 tool (sha256sum, shasum or openssl) is available to verify the payload."
}
case "$actual_sha" in
  '' | *[!0-9a-f]*) die payload_hash_mismatch 3 "Could not compute the payload SHA-256." ;;
esac
if [ "\${#actual_sha}" -ne 64 ]; then
  die payload_hash_mismatch 3 "Could not compute the payload SHA-256."
fi
if [ "$actual_sha" != "$expected_sha" ]; then
  die payload_hash_mismatch 3 "Payload SHA-256 does not match the expected verified server payload."
fi
chmod 400 "$payload_file" 2>/dev/null || die runtime_setup 3 "Could not restrict payload permissions."

state_dir="$RUNTIME/state"
mkdir -m 700 "$state_dir" 2>/dev/null || die runtime_setup 3 "Could not create the private state directory."
if [ -L "$state_dir" ] || [ ! -d "$state_dir" ]; then
  die runtime_setup 3 "State directory is not a private directory."
fi
chmod 700 "$state_dir" 2>/dev/null || die runtime_setup 3 "Could not restrict state directory permissions."

# Probe only conventional locations owned by the login user. Never source
# shell profiles or follow symlinks outside the verified directory chain.
safe_user_path() {
  sup_path=$1
  while :; do
    [ ! -L "$sup_path" ] || return 1
    sup_meta=$(stat_meta "$sup_path") || return 1
    sup_rest=\${sup_meta#*|}
    sup_mode=\${sup_rest%%|*}
    sup_rest=\${sup_rest#*|}
    [ "\${sup_rest%%|*}" = "$user_uid" ] || return 1
    case "$sup_mode" in
      '' | *[!0-7]*) return 1 ;;
    esac
    [ $((0$sup_mode & 0022)) -eq 0 ] || return 1
    if [ "$sup_path" = "$HOME" ]; then return 0; fi
    case "$sup_path" in
      "$HOME"/*) sup_path=\${sup_path%/*} ;;
      *) return 1 ;;
    esac
  done
}

# Print only numeric version components for sorting. Limit the number of
# installations that will be executed, even if many NVM versions are present.
nvm_versions() {
  for nv_dir in "$HOME"/.nvm/versions/node/v[0-9]*; do
    nv=\${nv_dir##*/v}
    case "$nv" in
      *[!0-9.]* | *..* | *.*.*.* | *.) continue ;;
      *.*.*) printf '%s\\n' "$nv" ;;
    esac
  done
}

try_user_node() {
  [ -e "$1" ] || [ -L "$1" ] || return 1
  if [ ! -f "$1" ] || [ ! -x "$1" ] || ! safe_user_path "$1"; then
    invalid_node=1
    return 1
  fi
  try_node "$1"
}

find_user_node() {
  case "\${HOME:-}" in
    /*) ;;
    *) return 1 ;;
  esac
  user_uid=$(id -u 2>/dev/null) || return 1
  for user_node in "$HOME/.local/bin/node" "$HOME/.local/node24/bin/node" "$HOME/.local/node22/bin/node"; do
    try_user_node "$user_node" && return 0
  done
  nvm_root="$HOME/.nvm/versions/node"
  [ -d "$nvm_root" ] || return 1
  if ! safe_user_path "$nvm_root"; then
    invalid_node=1
    return 1
  fi
  nvm_count=0
  for nvm_version in $(nvm_versions | sort -t. -k1,1nr -k2,2nr -k3,3nr); do
    nvm_count=$((nvm_count + 1))
    [ "$nvm_count" -le 8 ] || break
    try_user_node "$nvm_root/v$nvm_version/bin/node" && return 0
  done
  return 1
}

try_node() {
  candidate_major=$(node_major "$1") || {
    invalid_node=1
    return 1
  }
  if [ "$candidate_major" -lt 22 ] 2>/dev/null; then
    old_node=1
    return 1
  fi
  [ "$candidate_major" -ge 22 ] 2>/dev/null || { invalid_node=1; return 1; }
  node_bin=$1
}

node_bin=
old_node=0
invalid_node=0
if [ -n "$node_arg" ]; then
  # An explicit path must never silently select a different runtime.
  if [ -f "$node_arg" ] && [ -x "$node_arg" ]; then
    try_node "$node_arg"
  fi
else
  path_node=$(command -v node 2>/dev/null) || path_node=
  case "$path_node" in
    /*) try_node "$path_node" ;;
  esac
  if [ -z "$node_bin" ]; then
    verify_orca_node
    case $? in
      0) try_node "$orca_node_candidate" || invalid_node=1 ;;
      1) find_user_node ;;
      *) invalid_node=1 ;;
    esac
  fi
fi
if [ -z "$node_bin" ]; then
  if [ "$invalid_node" -eq 1 ]; then
    die node_runtime_invalid 9 "Node.js verification failed. Check the installation and permissions."
  elif [ "$old_node" -eq 1 ]; then
    die node_incompatible 8 "Node.js 22 or newer is required."
  fi
  die node_missing 4 "Node.js 22 or newer was not found. Add it to the SSH session PATH."
fi

if ! command -v mkfifo >/dev/null 2>&1; then
  die runtime_setup 3 "mkfifo is required to capture private startup data."
fi
startup_fifo="$RUNTIME/startup.fifo"
mkfifo -m 600 "$startup_fifo" 2>/dev/null || die runtime_setup 3 "Could not create the private startup channel."
if [ -L "$startup_fifo" ] || [ ! -p "$startup_fifo" ]; then
  die runtime_setup 3 "Startup channel is not a private FIFO."
fi

(
  cd "$RUNTIME" 2>/dev/null || exit 1
  exec "$node_bin" "$payload_file" "$project" "$state_dir"
) < /dev/null > "$startup_fifo" 2>/dev/null 3<&- &
SERVER_PID=$!

timeout_marker="$RUNTIME/startup.timeout"
(
  if sleep 0.2 2>/dev/null; then
    tick=0.2
    ticks_per_sec=5
  else
    tick=1
    ticks_per_sec=1
  fi
  limit=$((timeout_arg * ticks_per_sec))
  elapsed=0
  while [ "$elapsed" -lt "$limit" ]; do
    sleep "$tick" 2>/dev/null || true
    kill -0 "$SERVER_PID" 2>/dev/null || exit 0
    elapsed=$((elapsed + 1))
  done
  : > "$timeout_marker" 2>/dev/null || true
  kill -TERM "$SERVER_PID" 2>/dev/null || true
) < /dev/null 3<&- &
WATCHDOG_PID=$!

startup=
read_ok=0
if IFS= read -r startup < "$startup_fifo"; then
  read_ok=1
fi
kill -KILL "$WATCHDOG_PID" 2>/dev/null || true
wait "$WATCHDOG_PID" 2>/dev/null || true
WATCHDOG_PID=

if [ "$read_ok" -ne 1 ] || [ -z "$startup" ]; then
  if [ -f "$timeout_marker" ]; then
    die startup_timeout 5 "Server did not report startup data within the startup timeout."
  fi
  if kill -0 "$SERVER_PID" 2>/dev/null; then
    die startup_failed 5 "Server did not report startup data."
  fi
  die startup_failed 5 "Server exited before reporting startup data."
fi
case "$startup" in
  '{'*) ;;
  *) die startup_failed 5 "Server returned invalid startup data." ;;
esac
if ! printf '%s\\n' "$startup" 2>/dev/null; then
  die runtime_setup 3 "Could not write startup data to stdout."
fi
startup=

eof_marker="$RUNTIME/stdin.eof"
(
  exec 3<&-
  while IFS= read -r _line; do
    :
  done
  : > "$eof_marker" 2>/dev/null || true
  kill -TERM "$SERVER_PID" 2>/dev/null || true
) <&3 &
WATCHER_PID=$!
exec 3<&-

wait "$SERVER_PID"
server_status=$?
SERVER_PID=
if [ -n "\${WATCHER_PID:-}" ]; then
  kill -KILL "$WATCHER_PID" 2>/dev/null || true
  wait "$WATCHER_PID" 2>/dev/null || true
  WATCHER_PID=
fi
if [ -f "$eof_marker" ]; then
  exit 0
fi
if [ "$server_status" -eq 0 ]; then
  die server_exited 6 "Server exited before the SSH session stdin closed."
fi
die server_exited 6 "Server exited unexpectedly before the SSH session stdin closed."
` : void 0,
    "launcher"
  );
  const launcherSha256 = embeddedString(
    true ? "2f6e65b41f6afaa1690caa3fc0e2ffdec7fad5945e76cc027aea3e002f6ca6bd" : void 0,
    "launcher digest"
  );
  const serverSource = embeddedString(
    true ? '// packages/server/src/managed.ts\nimport path12 from "node:path";\n\n// packages/server/src/server.ts\nimport crypto3 from "node:crypto";\nimport http from "node:http";\n\n// packages/core/src/types.ts\nvar ENGINES = ["pdflatex", "xelatex", "lualatex"];\nvar COMPILE_MODES = ["on-save", "auto", "manual"];\n\n// packages/core/src/paths.ts\nimport crypto from "node:crypto";\nimport fsSync2 from "node:fs";\nimport fs2 from "node:fs/promises";\nimport path2 from "node:path";\n\n// packages/core/src/root-identity.ts\nimport fsSync from "node:fs";\nimport fs from "node:fs/promises";\nimport path from "node:path";\nfunction isStrictlyInside(root, candidate) {\n  const rel = path.relative(root, candidate);\n  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);\n}\nfunction classifyReplacement(rootReal, anchorRoot, real) {\n  if (real === null) {\n    return { code: "symlink", message: "The project root was replaced by a symbolic link." };\n  }\n  const anchor = anchorRoot ?? rootReal;\n  if (!isStrictlyInside(anchor, real)) {\n    return {\n      code: "outside_project",\n      message: anchorRoot ? "The project root was replaced by a symbolic link outside the workspace." : "The project root was replaced by a symbolic link outside the project."\n    };\n  }\n  return { code: "symlink", message: "The project root was replaced by a symbolic link." };\n}\nasync function checkRootIdentity(rootReal, anchorRoot) {\n  let stat4;\n  try {\n    stat4 = await fs.lstat(rootReal);\n  } catch {\n    return { code: "not_found", message: "Project directory does not exist or cannot be accessed." };\n  }\n  if (stat4.isSymbolicLink()) {\n    let real2;\n    try {\n      real2 = await fs.realpath(rootReal);\n    } catch {\n      real2 = null;\n    }\n    return classifyReplacement(rootReal, anchorRoot, real2);\n  }\n  if (!stat4.isDirectory()) {\n    return { code: "not_allowed", message: "Project root is not a directory." };\n  }\n  let real;\n  try {\n    real = await fs.realpath(rootReal);\n  } catch {\n    return { code: "not_found", message: "Project directory does not exist or cannot be accessed." };\n  }\n  if (real !== rootReal) return classifyReplacement(rootReal, anchorRoot, real);\n  return null;\n}\nfunction checkRootIdentitySync(rootReal, anchorRoot) {\n  let stat4;\n  try {\n    stat4 = fsSync.lstatSync(rootReal);\n  } catch {\n    return { code: "not_found", message: "Project directory does not exist or cannot be accessed." };\n  }\n  if (stat4.isSymbolicLink()) {\n    let real2;\n    try {\n      real2 = fsSync.realpathSync(rootReal);\n    } catch {\n      real2 = null;\n    }\n    return classifyReplacement(rootReal, anchorRoot, real2);\n  }\n  if (!stat4.isDirectory()) {\n    return { code: "not_allowed", message: "Project root is not a directory." };\n  }\n  let real;\n  try {\n    real = fsSync.realpathSync(rootReal);\n  } catch {\n    return { code: "not_found", message: "Project directory does not exist or cannot be accessed." };\n  }\n  if (real !== rootReal) return classifyReplacement(rootReal, anchorRoot, real);\n  return null;\n}\n\n// packages/core/src/safe-paths.ts\nvar MAX_SEGMENT_BYTES = 255;\nvar MAX_RELATIVE_PATH_LENGTH = 1024;\nvar MAX_RELATIVE_PATH_DEPTH = 64;\nfunction isSafePathSegment(segment) {\n  if (!segment || segment === "." || segment === "..") return false;\n  if (segment.includes("/") || segment.includes("\\\\")) return false;\n  for (let i = 0; i < segment.length; i++) {\n    const code = segment.charCodeAt(i);\n    if (code < 32 || code === 127) return false;\n  }\n  return Buffer.byteLength(segment, "utf8") <= MAX_SEGMENT_BYTES;\n}\nfunction isSafeRelativePath(rel) {\n  if (!rel || rel.length > MAX_RELATIVE_PATH_LENGTH) return false;\n  const segments = rel.split("/");\n  if (segments.length > MAX_RELATIVE_PATH_DEPTH) return false;\n  return segments.every(isSafePathSegment);\n}\n\n// packages/core/src/paths.ts\nvar ALLOWED_SOURCE_EXTENSIONS = [".tex", ".bib", ".sty", ".cls", ".bst"];\nvar ALLOWED_ASSET_EXTENSIONS = [\n  ".png",\n  ".jpg",\n  ".jpeg",\n  ".pdf",\n  ".eps",\n  ".svg",\n  ".gif",\n  ".bmp",\n  ".webp"\n];\nvar BUILD_ARTIFACT_RE = /^(.*\\.)?(aux|log|fls|fdb_latexmk|synctex(\\.gz)?|out|toc|bbl|blg|run\\.xml|bcf|nav|snm|vrb|xdv|dvi|latexmk)$/i;\nvar FORBIDDEN_SEGMENTS = /* @__PURE__ */ new Set(["private", "docs", "node_modules", "secrets", "credentials"]);\nvar SECRET_BASENAME_RE = /^(id_(rsa|dsa|ecdsa|ed25519)(\\.pub)?(\\.[A-Za-z0-9_-]+)?|.*\\.(pem|key|p12|pfx|kdbx|secret|credentials?))$/i;\nvar PathError = class extends Error {\n  code;\n  constructor(code, message) {\n    super(message);\n    this.name = "PathError";\n    this.code = code;\n  }\n};\nfunction toPosix(p) {\n  return p.split(path2.sep).join("/");\n}\nfunction isForbiddenSegment(segment) {\n  if (!segment) return true;\n  if (segment.startsWith(".")) return true;\n  if (FORBIDDEN_SEGMENTS.has(segment.toLowerCase())) return true;\n  return false;\n}\nfunction hasGitMarker(absDir) {\n  try {\n    fsSync2.lstatSync(path2.join(absDir, ".git"));\n    return true;\n  } catch {\n    return false;\n  }\n}\nfunction isNestedRepositoryPath(rootReal, rel) {\n  const segments = rel.split("/").filter((s) => s.length > 0);\n  let current = rootReal;\n  for (let i = 0; i < segments.length - 1; i++) {\n    current = path2.join(current, segments[i] ?? "");\n    if (hasGitMarker(current)) return true;\n  }\n  return false;\n}\nfunction isBuildArtifactName(name) {\n  return BUILD_ARTIFACT_RE.test(name);\n}\nfunction hasAllowedAssetExtension(rel, extensions = ALLOWED_ASSET_EXTENSIONS) {\n  const lower = rel.toLowerCase();\n  return extensions.some((ext) => lower.endsWith(ext));\n}\nfunction isForbiddenRelativePath(rel) {\n  const segments = rel.split("/").filter((s) => s.length > 0);\n  if (segments.length === 0) return true;\n  if (segments.some(isForbiddenSegment)) return true;\n  const base = segments[segments.length - 1] ?? "";\n  return SECRET_BASENAME_RE.test(base);\n}\nfunction normalizeRelativePath(input) {\n  if (typeof input !== "string") {\n    throw new PathError("invalid_path", "path must be a string");\n  }\n  if (input.length === 0 || input.length > 1024) {\n    throw new PathError("invalid_path", "path is empty or too long");\n  }\n  for (const ch of input) {\n    const code = ch.charCodeAt(0);\n    if (code < 32 || code === 127) {\n      throw new PathError("invalid_path", "path contains control characters");\n    }\n  }\n  if (input.includes("\\\\")) {\n    throw new PathError("invalid_path", "backslashes are not allowed in project paths");\n  }\n  if (input.startsWith("/") || /^[A-Za-z]:/.test(input)) {\n    throw new PathError("invalid_path", "absolute paths are not allowed");\n  }\n  const rawSegments = input.split("/");\n  const segments = [];\n  for (const segment of rawSegments) {\n    if (segment === "" || segment === ".") continue;\n    if (segment === "..") {\n      throw new PathError("invalid_path", "parent directory segments are not allowed");\n    }\n    segments.push(segment);\n  }\n  if (segments.length === 0) {\n    throw new PathError("invalid_path", "path has no file name");\n  }\n  return segments.join("/");\n}\nfunction hasAllowedExtension(rel, extensions = ALLOWED_SOURCE_EXTENSIONS) {\n  const lower = rel.toLowerCase();\n  return extensions.some((ext) => lower.endsWith(ext));\n}\nfunction isInsideRoot(rootReal, candidateAbs) {\n  const rel = path2.relative(rootReal, candidateAbs);\n  return rel !== "" && !rel.startsWith("..") && !path2.isAbsolute(rel);\n}\nfunction sha256Hex(data) {\n  return crypto.createHash("sha256").update(data).digest("hex");\n}\nfunction projectIdFor(rootReal) {\n  return sha256Hex(rootReal).slice(0, 16);\n}\nasync function canonicalRoot(root, pinRoot = false) {\n  if (pinRoot) {\n    const failure = await checkRootIdentity(root, null);\n    if (failure) throw new PathError(failure.code, failure.message);\n    return root;\n  }\n  try {\n    return await fs2.realpath(root);\n  } catch {\n    return path2.resolve(root);\n  }\n}\nasync function canonicalizePath(input) {\n  let current = path2.resolve(input);\n  const tail = [];\n  for (; ; ) {\n    try {\n      return path2.join(await fs2.realpath(current), ...tail);\n    } catch (error) {\n      if (error.code !== "ENOENT" || path2.dirname(current) === current) throw error;\n      const entry = await fs2.lstat(current).catch((err) => {\n        if (err.code !== "ENOENT") throw err;\n        return null;\n      });\n      if (entry) throw error;\n      tail.unshift(path2.basename(current));\n      current = path2.dirname(current);\n    }\n  }\n}\nasync function resolveAllowedProjectPath(root, relInput, options = {}) {\n  const { extensions = ALLOWED_SOURCE_EXTENSIONS, allowAnyExtension = false, pinRoot = false } = options;\n  const rootReal = await canonicalRoot(root, pinRoot);\n  let rel;\n  try {\n    rel = normalizeRelativePath(relInput);\n  } catch (err) {\n    throw err instanceof PathError ? err : new PathError("invalid_path", String(err));\n  }\n  if (isForbiddenRelativePath(rel)) {\n    throw new PathError("forbidden_path", "path is not accessible");\n  }\n  if (isNestedRepositoryPath(rootReal, rel)) {\n    throw new PathError("forbidden_path", "path is inside a nested repository and is not accessible");\n  }\n  if (!allowAnyExtension && !hasAllowedExtension(rel, extensions)) {\n    throw new PathError("not_allowed", "file type is not allowed");\n  }\n  const candidate = path2.resolve(rootReal, ...rel.split("/"));\n  if (!isInsideRoot(rootReal, candidate)) {\n    throw new PathError("outside_project", "path escapes the project root");\n  }\n  let stat4;\n  try {\n    stat4 = await fs2.lstat(candidate);\n  } catch {\n    throw new PathError("not_found", "file not found");\n  }\n  if (stat4.isDirectory()) {\n    throw new PathError("not_allowed", "path is a directory");\n  }\n  let real;\n  try {\n    real = await fs2.realpath(candidate);\n  } catch {\n    throw new PathError("not_found", "file not found");\n  }\n  if (!isInsideRoot(rootReal, real)) {\n    throw new PathError("outside_project", "symbolic link escapes the project root");\n  }\n  const realRel = toPosix(path2.relative(rootReal, real));\n  if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(rootReal, realRel)) {\n    throw new PathError("forbidden_path", "path is not accessible");\n  }\n  if (!allowAnyExtension && !hasAllowedExtension(realRel, extensions)) {\n    throw new PathError("not_allowed", "file type is not allowed");\n  }\n  return { abs: real, rel: realRel, requestedRel: rel };\n}\nasync function resolveToolReportedPathInternal(root, reported, options = {}) {\n  if (typeof reported !== "string" || reported.length === 0 || reported.includes("\\0")) return null;\n  const extensions = options.extensions ?? ALLOWED_SOURCE_EXTENSIONS;\n  try {\n    let rootReal;\n    try {\n      rootReal = await canonicalRoot(root, options.pinRoot ?? false);\n    } catch {\n      return null;\n    }\n    const absInput = path2.isAbsolute(reported) ? path2.normalize(reported) : path2.resolve(rootReal, reported);\n    const real = await canonicalizePath(absInput);\n    if (!isInsideRoot(rootReal, real)) return null;\n    const rel = toPosix(path2.relative(rootReal, real));\n    if (isForbiddenRelativePath(rel) || isNestedRepositoryPath(rootReal, rel)) return null;\n    if (!hasAllowedExtension(rel, extensions)) return null;\n    return { abs: real, rel, requestedRel: rel };\n  } catch {\n    return null;\n  }\n}\nfunction resolveToolReportedPath(root, reported, options = {}) {\n  return resolveToolReportedPathInternal(root, reported, options);\n}\nasync function walkProjectFiles(rootRealInput, options = {}) {\n  const rootReal = await canonicalRoot(rootRealInput, options.pinRoot ?? false);\n  const files = [];\n  const dirs = [];\n  const maxFiles = 5e3;\n  const maxDepth = 24;\n  async function visit(relDir, depth) {\n    if (depth > maxDepth) return;\n    const absDir = relDir ? path2.join(rootReal, ...relDir.split("/")) : rootReal;\n    let entries;\n    try {\n      entries = await fs2.readdir(absDir, { withFileTypes: true });\n    } catch {\n      return;\n    }\n    entries.sort((a, b) => a.name.localeCompare(b.name));\n    for (const entry of entries) {\n      if (files.length >= maxFiles) return;\n      if (!isSafePathSegment(entry.name)) continue;\n      if (isForbiddenSegment(entry.name)) continue;\n      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;\n      if (isForbiddenRelativePath(rel)) continue;\n      const abs = path2.join(absDir, entry.name);\n      if (entry.isSymbolicLink()) continue;\n      if (entry.isDirectory()) {\n        if (hasGitMarker(abs)) continue;\n        dirs.push(rel);\n        await visit(rel, depth + 1);\n      } else if (entry.isFile()) {\n        if (!hasAllowedExtension(rel)) continue;\n        if (SECRET_BASENAME_RE.test(entry.name)) continue;\n        try {\n          const real = await fs2.realpath(abs);\n          if (!isInsideRoot(rootReal, real)) continue;\n        } catch {\n          continue;\n        }\n        files.push(rel);\n      }\n    }\n  }\n  await visit("", 0);\n  files.sort((a, b) => a.localeCompare(b));\n  dirs.sort((a, b) => a.localeCompare(b));\n  const usefulDirs = dirs.filter((dir) => files.some((f) => f.startsWith(`${dir}/`)));\n  return { files, dirs: usefulDirs };\n}\nfunction buildFileTree(files, dirs) {\n  const rootChildren = [];\n  const dirMap = /* @__PURE__ */ new Map();\n  function ensureDir(dirRel) {\n    const existing = dirMap.get(dirRel);\n    if (existing) return existing;\n    const parts = dirRel.split("/");\n    const name = parts[parts.length - 1] ?? dirRel;\n    const node = { name, path: dirRel, type: "dir", children: [] };\n    dirMap.set(dirRel, node);\n    if (parts.length === 1) {\n      rootChildren.push(node);\n    } else {\n      const parent = ensureDir(parts.slice(0, -1).join("/"));\n      parent.children?.push(node);\n    }\n    return node;\n  }\n  for (const d of dirs) {\n    if (d.split("/").some(isForbiddenSegment)) continue;\n    ensureDir(d);\n  }\n  for (const f of files) {\n    const parts = f.split("/");\n    const name = parts[parts.length - 1] ?? f;\n    const node = { name, path: f, type: "file" };\n    if (parts.length === 1) {\n      rootChildren.push(node);\n    } else {\n      const parent = ensureDir(parts.slice(0, -1).join("/"));\n      parent.children?.push(node);\n    }\n  }\n  function sortNodes(nodes) {\n    nodes.sort((a, b) => {\n      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;\n      return a.name.localeCompare(b.name);\n    });\n    for (const n of nodes) {\n      if (n.children) {\n        n.children = n.children.filter((c) => c.type === "file" || c.children && c.children.length > 0);\n        sortNodes(n.children);\n      }\n    }\n  }\n  rootChildren.sort((a, b) => {\n    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;\n    return a.name.localeCompare(b.name);\n  });\n  for (const n of rootChildren) {\n    if (n.children) {\n      n.children = n.children.filter((c) => c.type === "file" || c.children && c.children.length > 0);\n      sortNodes(n.children);\n    }\n  }\n  const finalize = (nodes) => nodes.map((n) => {\n    if (n.type === "dir") {\n      return { name: n.name, path: n.path, type: "dir", children: finalize(n.children ?? []) };\n    }\n    return { name: n.name, path: n.path, type: "file" };\n  });\n  return finalize(rootChildren);\n}\n\n// packages/core/src/errors.ts\nvar ProjectError = class extends Error {\n  code;\n  details;\n  constructor(code, message, details = {}) {\n    super(message);\n    this.name = "ProjectError";\n    this.code = code;\n    this.details = details;\n  }\n};\n\n// packages/core/src/config-store.ts\nimport { randomUUID } from "node:crypto";\nimport { setTimeout as delay } from "node:timers/promises";\nimport fs3 from "node:fs/promises";\nimport path3 from "node:path";\nvar DEFAULT_PROJECT_CONFIG = {\n  main: null,\n  engine: "pdflatex",\n  compileMode: "on-save",\n  trusted: false\n};\nfunction isEngine(value) {\n  return typeof value === "string" && ENGINES.includes(value);\n}\nfunction isCompileMode(value) {\n  return typeof value === "string" && COMPILE_MODES.includes(value);\n}\nfunction sanitizeStoredConfig(raw) {\n  if (!raw || typeof raw !== "object") return {};\n  const obj = raw;\n  const out = {};\n  if (obj.main === null) out.main = null;\n  else if (typeof obj.main === "string") {\n    try {\n      const rel = normalizeRelativePath(obj.main);\n      if (hasAllowedExtension(rel, [".tex"]) && !isForbiddenRelativePath(rel)) out.main = rel;\n    } catch {\n    }\n  }\n  if (isEngine(obj.engine)) out.engine = obj.engine;\n  if (isCompileMode(obj.compileMode)) out.compileMode = obj.compileMode;\n  if (typeof obj.trusted === "boolean") out.trusted = obj.trusted;\n  return out;\n}\nfunction applyConfigPatch(current, patch) {\n  const next = { ...current };\n  if ("main" in patch) {\n    if (patch.main === null || patch.main === void 0) {\n      next.main = null;\n    } else {\n      if (typeof patch.main !== "string") throw new PathError("invalid_path", "main must be a string or null");\n      const rel = normalizeRelativePath(patch.main);\n      if (!hasAllowedExtension(rel, [".tex"]) || isForbiddenRelativePath(rel)) {\n        throw new PathError("not_allowed", "main file must be an allowed .tex file inside the project");\n      }\n      next.main = rel;\n    }\n  }\n  if ("engine" in patch) {\n    if (!isEngine(patch.engine)) throw new PathError("not_allowed", "unsupported engine");\n    next.engine = patch.engine;\n  }\n  if ("compileMode" in patch) {\n    if (!isCompileMode(patch.compileMode)) throw new PathError("not_allowed", "unsupported compile mode");\n    next.compileMode = patch.compileMode;\n  }\n  if ("trusted" in patch) {\n    if (typeof patch.trusted !== "boolean") throw new PathError("not_allowed", "trusted must be a boolean");\n    next.trusted = patch.trusted;\n  }\n  return next;\n}\nfunction configFilePath(stateDir, rootReal) {\n  return path3.join(stateDir, "projects", projectIdFor(rootReal), "config.json");\n}\nvar FileProjectConfigStore = class {\n  stateDir;\n  constructor(stateDir) {\n    this.stateDir = stateDir;\n  }\n  async load(rootReal) {\n    try {\n      const raw = await fs3.readFile(configFilePath(this.stateDir, rootReal), "utf8");\n      return sanitizeStoredConfig(JSON.parse(raw));\n    } catch {\n      return null;\n    }\n  }\n  async withLock(rootReal, update) {\n    const lock = configFilePath(this.stateDir, rootReal) + ".lock";\n    await fs3.mkdir(path3.dirname(lock), { recursive: true });\n    const deadline = Date.now() + 5e3;\n    for (; ; ) {\n      try {\n        await fs3.mkdir(lock);\n        break;\n      } catch (err) {\n        if (err.code !== "EEXIST" || Date.now() >= deadline) throw err;\n        const stat4 = await fs3.stat(lock).catch(() => null);\n        if (stat4 && Date.now() - stat4.mtimeMs > 6e4) await fs3.rmdir(lock).catch(() => void 0);\n        await delay(15);\n      }\n    }\n    try {\n      return await update();\n    } finally {\n      await fs3.rmdir(lock);\n    }\n  }\n  async save(rootReal, config) {\n    const file = configFilePath(this.stateDir, rootReal);\n    await fs3.mkdir(path3.dirname(file), { recursive: true });\n    const tmp = `${file}.${randomUUID()}.tmp`;\n    try {\n      await fs3.writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, {\n        encoding: "utf8",\n        mode: 384,\n        flag: "wx"\n      });\n      await fs3.rename(tmp, file);\n    } finally {\n      await fs3.rm(tmp, { force: true }).catch(() => void 0);\n    }\n  }\n};\nasync function patchStoredConfig(store, root, patch, expectedMain) {\n  const update = async () => {\n    const current = { ...DEFAULT_PROJECT_CONFIG, ...await store.load(root) };\n    if (expectedMain !== void 0 && current.main !== expectedMain) return current;\n    const next = applyConfigPatch(current, patch);\n    await store.save(root, next);\n    return next;\n  };\n  return store instanceof FileProjectConfigStore ? store.withLock(root, update) : update();\n}\n\n// packages/core/src/outline.ts\nvar SECTION_LEVELS = {\n  part: 0,\n  chapter: 1,\n  section: 2,\n  subsection: 3,\n  subsubsection: 4,\n  paragraph: 5\n};\nvar OUTLINE_COMMAND = /\\\\(part|chapter|section|subsection|subsubsection|paragraph|input|include)\\b\\*?\\s*(?:\\[[^\\]]*\\]\\s*)?\\{/g;\nvar MAX_EVENTS = 4096;\nvar MAX_TITLE_LENGTH = 512;\nfunction stripTexComment(line) {\n  for (let i = 0; i < line.length; i++) {\n    if (line[i] === "%") {\n      let backslashes = 0;\n      for (let j = i - 1; j >= 0 && line[j] === "\\\\"; j--) backslashes++;\n      if (backslashes % 2 === 0) return line.slice(0, i);\n    }\n  }\n  return line;\n}\nfunction extractBraceGroup(text, openIndex) {\n  if (text[openIndex] !== "{") return null;\n  let depth = 0;\n  for (let i = openIndex; i < text.length; i++) {\n    const ch = text[i];\n    if (ch === "\\\\") {\n      i++;\n      continue;\n    }\n    if (ch === "{") depth++;\n    else if (ch === "}") {\n      depth--;\n      if (depth === 0) return { content: text.slice(openIndex + 1, i), endIndex: i };\n    }\n  }\n  return null;\n}\nfunction cleanOutlineTitle(raw) {\n  let title = raw.replace(/\\\\label\\s*\\{[^{}]*\\}/g, "").replace(/\\\\(?:protect|bfseries|itshape|sffamily|rmfamily|normalfont)\\b/g, "").replace(/\\\\texorpdfstring\\s*\\{([^{}]*)\\}\\s*\\{[^{}]*\\}/g, "$1").replace(/[~]/g, " ").replace(/\\s+/g, " ").trim();\n  if (title.startsWith("{") && title.endsWith("}")) title = title.slice(1, -1).trim();\n  return title || "(Untitled section)";\n}\nfunction extractOutlineEvents(content) {\n  const lines = content.split(/\\r?\\n/).map(stripTexComment);\n  const events = [];\n  for (let i = 0; i < lines.length && events.length < MAX_EVENTS; i++) {\n    let line = lines[i] ?? "";\n    OUTLINE_COMMAND.lastIndex = 0;\n    let match;\n    while (events.length < MAX_EVENTS && (match = OUTLINE_COMMAND.exec(line))) {\n      const name = match[1];\n      const start = OUTLINE_COMMAND.lastIndex - 1;\n      let end = i;\n      let group = extractBraceGroup(line, start);\n      while (!group && end < i + 4 && end + 1 < lines.length) {\n        line += " " + lines[++end];\n        group = extractBraceGroup(line, start);\n      }\n      if (!group) break;\n      if (name === "input" || name === "include") {\n        const target = group.content.trim();\n        if (target && target.length <= 512 && !/[\\\\#]/.test(target)) {\n          events.push({ kind: "include", target });\n        }\n      } else {\n        events.push({\n          kind: "section",\n          level: SECTION_LEVELS[name],\n          title: cleanOutlineTitle(group.content).slice(0, MAX_TITLE_LENGTH),\n          line: i + 1\n        });\n      }\n      if (end === i) {\n        OUTLINE_COMMAND.lastIndex = group.endIndex + 1;\n      } else {\n        i = end;\n        const last = lines[i] ?? "";\n        OUTLINE_COMMAND.lastIndex = group.endIndex + 1 - (line.length - last.length);\n        line = last;\n      }\n    }\n  }\n  return events;\n}\nfunction scoreMainCandidate(rel, content) {\n  const visible = content.split(/\\r?\\n/).map(stripTexComment).join("\\n");\n  const hasDocumentClass = /\\\\documentclass\\b/.test(visible);\n  if (!hasDocumentClass) return -1;\n  let score = 50;\n  if (/\\\\begin\\s*\\{document\\}/.test(visible)) score += 30;\n  const base = (rel.split("/").pop() ?? "").toLowerCase();\n  if (base === "main.tex") score += 40;\n  else if (base === "paper.tex" || base === "article.tex" || base === "thesis.tex") score += 25;\n  if (!rel.includes("/")) score += 10;\n  const includes = (visible.match(/\\\\(?:input|include)\\s*\\{/g) ?? []).length;\n  score += Math.min(10, includes * 2);\n  if (rel.includes("sections/") || rel.includes("chapters/")) score -= 15;\n  return score;\n}\nfunction extractDocumentTitle(content) {\n  const match = /\\\\title\\s*(?:\\[[^\\]]*\\])?\\s*\\{/.exec(content);\n  if (!match) return null;\n  const group = extractBraceGroup(content, match.index + match[0].length - 1);\n  if (!group) return null;\n  return cleanOutlineTitle(group.content).slice(0, MAX_TITLE_LENGTH);\n}\n\n// packages/core/src/texlog.ts\nvar FILE_LINE_RE = /^(.+?\\.(?:tex|sty|cls|bib|bst|ltx|aux)):(\\d+):\\s*(.*)$/i;\nvar LATEX_WARNING_RE = /^(?:LaTeX|Package\\s+\\S+|Class\\s+\\S+|LaTeX\\s+Font)\\s+Warning:\\s+(.*)$/;\nvar BANG_ERROR_RE = /^!\\s*(.*)$/;\nfunction normalizeMessage(message) {\n  return message.replace(/\\s+/g, " ").trim();\n}\nfunction extractLineFromWarning(message) {\n  const match = /(?:on input line|at line|input line)\\s+(\\d+)/i.exec(message);\n  if (!match) return null;\n  const n = Number(match[1]);\n  return Number.isFinite(n) && n > 0 ? n : null;\n}\nfunction shouldIgnoreMessage(message) {\n  const lower = message.toLowerCase();\n  if (lower.includes("shell escape feature is not enabled")) return true;\n  if (lower.startsWith("==> fatal error occurred")) return true;\n  if (lower.startsWith("emergency stop")) return true;\n  if (lower.startsWith("latexmk:")) return true;\n  return false;\n}\nfunction parseLatexLog(logText) {\n  const rawLines = logText.replace(/\\r\\n?/g, "\\n").split("\\n");\n  const lines = [];\n  for (let i = 0; i < rawLines.length; i++) {\n    let current = rawLines[i] ?? "";\n    if (LATEX_WARNING_RE.test(current) && !/[.!?)]\\s*$/.test(current)) {\n      let guard = 0;\n      while (i + 1 < rawLines.length && guard < 5 && !/^\\s*(?:LaTeX|Package|Class|LaTeX Font|Overfull|Underfull|!)\\b/.test(rawLines[i + 1] ?? "") && !/^[^\\s]/.test(rawLines[i + 1] ?? "") && (rawLines[i + 1] ?? "").trim().length > 0) {\n        i++;\n        current = `${current}${rawLines[i] ?? ""}`;\n        guard++;\n      }\n    } else if (LATEX_WARNING_RE.test(current) && !/line\\s+\\d+/i.test(current)) {\n      if (i + 1 < rawLines.length && /^(?:put line|line|input line)\\b/i.test(rawLines[i + 1] ?? "")) {\n        i++;\n        current = `${current}${rawLines[i] ?? ""}`;\n      }\n    }\n    lines.push(current);\n  }\n  const diagnostics = [];\n  let currentTexFile = null;\n  for (let i = 0; i < lines.length; i++) {\n    const line = lines[i] ?? "";\n    const trimmed = line.trim();\n    const openMatch = /^\\(([^\\s()]+\\.(?:tex|ltx))\\b/.exec(trimmed);\n    if (openMatch?.[1]) {\n      currentTexFile = openMatch[1];\n    }\n    const fileLineMatch = FILE_LINE_RE.exec(trimmed);\n    if (fileLineMatch && !trimmed.startsWith("Latexmk:")) {\n      const rawFile = (fileLineMatch[1] ?? "").replace(/^\\.\\//, "");\n      const lineNo = Number(fileLineMatch[2]);\n      const message = normalizeMessage(fileLineMatch[3] ?? "");\n      if (!message || shouldIgnoreMessage(message)) {\n      } else {\n        const isWarning = /warning:/i.test(message);\n        let finalMessage = message;\n        if (!isWarning) {\n          for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {\n            const ctx = /^l\\.(\\d+)\\s*(.*)$/.exec(lines[j] ?? "");\n            if (ctx?.[2] && ctx[2].trim()) {\n              finalMessage = `${message}\\uFF08l.${ctx[1]}: ${ctx[2].trim().slice(0, 120)}\\uFF09`;\n              break;\n            }\n          }\n        }\n        diagnostics.push({\n          severity: isWarning ? "warning" : "error",\n          message: finalMessage,\n          file: rawFile || currentTexFile,\n          line: Number.isFinite(lineNo) && lineNo > 0 ? lineNo : null,\n          column: null,\n          source: "latex"\n        });\n      }\n      continue;\n    }\n    const warningMatch = LATEX_WARNING_RE.exec(trimmed);\n    if (warningMatch?.[1]) {\n      const message = normalizeMessage(warningMatch[1]);\n      if (shouldIgnoreMessage(message)) continue;\n      diagnostics.push({\n        severity: "warning",\n        message,\n        file: currentTexFile,\n        line: extractLineFromWarning(message),\n        column: null,\n        source: "latex"\n      });\n      continue;\n    }\n    const bangMatch = BANG_ERROR_RE.exec(trimmed);\n    if (bangMatch?.[1]) {\n      const message = normalizeMessage(bangMatch[1]);\n      if (shouldIgnoreMessage(message)) continue;\n      let lineNo = null;\n      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {\n        const ctx = /^l\\.(\\d+)\\s*(.*)$/.exec(lines[j] ?? "");\n        if (ctx?.[1]) {\n          lineNo = Number(ctx[1]);\n          break;\n        }\n      }\n      diagnostics.push({\n        severity: "error",\n        message,\n        file: currentTexFile,\n        line: Number.isFinite(lineNo) && (lineNo ?? 0) > 0 ? lineNo : null,\n        column: null,\n        source: "latex"\n      });\n      continue;\n    }\n  }\n  const seen = /* @__PURE__ */ new Set();\n  const unique = [];\n  for (const d of diagnostics) {\n    const key = `${d.severity}|${d.file ?? ""}|${d.line ?? ""}|${d.message}`;\n    if (seen.has(key)) continue;\n    seen.add(key);\n    unique.push({\n      severity: d.severity,\n      message: d.message,\n      file: d.file,\n      line: d.line,\n      column: d.column,\n      source: d.source\n    });\n    if (unique.length >= 300) break;\n  }\n  unique.sort((a, b) => {\n    if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;\n    const fa = a.file ?? "";\n    const fb = b.file ?? "";\n    if (fa !== fb) return fa.localeCompare(fb);\n    return (a.line ?? 0) - (b.line ?? 0);\n  });\n  return unique;\n}\nfunction summarizeFailure(logText, stdout, stderr, diagnostics) {\n  const firstError = diagnostics.find((d) => d.severity === "error" && d.file?.toLowerCase().endsWith(".tex")) ?? diagnostics.find((d) => d.severity === "error");\n  if (firstError) {\n    const where = firstError.file ? `\\uFF08${firstError.file}${firstError.line ? `:${firstError.line}` : ""}\\uFF09` : "";\n    return `${firstError.message}${where}`;\n  }\n  const combined = `${stderr}\n${stdout}\n${logText}`.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);\n  for (let i = combined.length - 1; i >= 0; i--) {\n    const line = combined[i] ?? "";\n    if (/error|fatal|failed|no such file/i.test(line) && !/did not complete making targets/i.test(line)) {\n      return line.slice(0, 300);\n    }\n  }\n  return combined.length > 0 ? (combined[combined.length - 1] ?? "").slice(0, 300) : "Compilation failed. Check the log.";\n}\n\n// packages/core/src/compile.ts\nimport { spawn } from "node:child_process";\nimport fs4 from "node:fs/promises";\nimport path4 from "node:path";\nfunction engineLatexmkOption(engine) {\n  switch (engine) {\n    case "pdflatex":\n      return "-pdf";\n    case "xelatex":\n      return "-xelatex";\n    case "lualatex":\n      return "-lualatex";\n    default:\n      throw new Error(`unsupported engine: ${String(engine)}`);\n  }\n}\nfunction buildLatexmkArgs(options) {\n  const { engine, mainFile, buildDir } = options;\n  if (!mainFile || mainFile.startsWith("-") || /[\\r\\n\\0]/.test(mainFile)) {\n    throw new Error("invalid main file for compilation");\n  }\n  if (!buildDir || buildDir.includes("\\0")) {\n    throw new Error("invalid build directory");\n  }\n  return [\n    "-norc",\n    "-interaction=nonstopmode",\n    "-halt-on-error",\n    "-file-line-error",\n    "-synctex=1",\n    "-no-shell-escape",\n    `-outdir=${buildDir}`,\n    engineLatexmkOption(engine),\n    mainFile\n  ];\n}\nasync function findExecutable(name, envPath = process.env.PATH ?? "", platform = process.platform) {\n  if (!/^[A-Za-z0-9._+-]+$/.test(name)) return null;\n  const dirs = envPath.split(platform === "win32" ? ";" : ":").filter(Boolean);\n  const executable = platform === "win32" && !name.toLowerCase().endsWith(".exe") ? name + ".exe" : name;\n  for (const dir of dirs) {\n    const candidate = path4.join(dir, executable);\n    try {\n      const stat4 = await fs4.stat(candidate);\n      if (!stat4.isFile()) continue;\n      await fs4.access(candidate, fs4.constants.X_OK);\n      return candidate;\n    } catch {\n    }\n  }\n  return null;\n}\nvar MAX_CAPTURE = 512 * 1024;\nfunction appendCapped(current, chunk) {\n  const next = current + chunk;\n  return next.length > MAX_CAPTURE ? next.slice(next.length - MAX_CAPTURE) : next;\n}\nasync function runLatexmkCompile(options) {\n  const { projectRoot, mainFileAbs, engine, buildDir, latexmkPath, signal, onOutput } = options;\n  const base = path4.basename(mainFileAbs).replace(/\\.tex$/i, "");\n  const pdfPath = path4.join(buildDir, `${base}.pdf`);\n  const synctexPath = path4.join(buildDir, `${base}.synctex.gz`);\n  const args = buildLatexmkArgs({ engine, mainFile: mainFileAbs, buildDir });\n  let stdout = "";\n  let stderr = "";\n  let stopped = false;\n  let exitCode = null;\n  let spawnError = null;\n  await fs4.mkdir(buildDir, { recursive: true });\n  await options.beforeSpawn?.();\n  const env = {\n    ...process.env,\n    max_print_line: "10000",\n    error_line: "254",\n    half_error_line: "238",\n    TEXPANE: "1",\n    TEXINPUTS: process.env.TEXINPUTS ?? "",\n    BIBINPUTS: process.env.BIBINPUTS ?? "",\n    BSTINPUTS: process.env.BSTINPUTS ?? ""\n  };\n  delete env.SHELL_ESCAPE;\n  try {\n    await new Promise((resolve3) => {\n      const child = spawn(latexmkPath, args, {\n        cwd: projectRoot,\n        env,\n        stdio: ["ignore", "pipe", "pipe"],\n        detached: process.platform !== "win32"\n      });\n      let killTimer = null;\n      let settled = false;\n      const finish = () => {\n        if (settled) return;\n        settled = true;\n        if (killTimer) clearTimeout(killTimer);\n        resolve3();\n      };\n      const killGroup = (sig) => {\n        try {\n          if (child.pid && process.platform !== "win32") process.kill(-child.pid, sig);\n          else child.kill(sig);\n        } catch {\n          try {\n            child.kill(sig);\n          } catch {\n          }\n        }\n      };\n      const requestStop = () => {\n        if (stopped) return;\n        stopped = true;\n        killGroup("SIGTERM");\n        killTimer = setTimeout(() => killGroup("SIGKILL"), 1500);\n      };\n      if (signal?.aborted) requestStop();\n      else signal?.addEventListener("abort", requestStop, { once: true });\n      child.stdout?.setEncoding("utf8");\n      child.stderr?.setEncoding("utf8");\n      child.stdout?.on("data", (data) => {\n        stdout = appendCapped(stdout, data);\n        onOutput?.(data);\n      });\n      child.stderr?.on("data", (data) => {\n        stderr = appendCapped(stderr, data);\n        onOutput?.(data);\n      });\n      child.on("error", (err) => {\n        spawnError = err.message;\n        exitCode = null;\n        finish();\n      });\n      child.on("close", (code) => {\n        exitCode = code;\n        signal?.removeEventListener("abort", requestStop);\n        finish();\n      });\n    });\n  } catch (err) {\n    spawnError = err instanceof Error ? err.message : String(err);\n  }\n  let pdfExists;\n  try {\n    const stat4 = await fs4.stat(pdfPath);\n    pdfExists = stat4.isFile() && stat4.size > 0;\n  } catch {\n    pdfExists = false;\n  }\n  const combined = `${stdout}\n${stderr}`;\n  let logText;\n  try {\n    const logFile = path4.join(buildDir, `${base}.log`);\n    const fileLog = await fs4.readFile(logFile, "utf8");\n    logText = `${fileLog}\n${stderr}`;\n  } catch {\n    logText = combined;\n  }\n  const diagnostics = parseLatexLog(logText);\n  const targets = /* @__PURE__ */ new Map();\n  for (const diag of diagnostics) {\n    const raw = diag.file;\n    if (!raw) continue;\n    if (!targets.has(raw)) {\n      const resolved = await resolveToolReportedPath(projectRoot, raw);\n      targets.set(raw, resolved?.rel ?? null);\n    }\n    diag.file = targets.get(raw) ?? null;\n  }\n  const ok = !stopped && exitCode === 0 && pdfExists;\n  let errorSummary = null;\n  if (!ok) {\n    if (stopped) {\n      errorSummary = "Compilation stopped.";\n    } else if (spawnError) {\n      errorSummary = `Could not start latexmk. ${spawnError}`;\n    } else if (exitCode === 0 && !pdfExists) {\n      errorSummary = "latexmk exited without creating a PDF.";\n      diagnostics.unshift({\n        severity: "error",\n        message: errorSummary,\n        file: null,\n        line: null,\n        column: null,\n        source: "texpane"\n      });\n    } else {\n      errorSummary = summarizeFailure(logText, stdout, stderr, diagnostics);\n    }\n  }\n  return {\n    ok,\n    stopped,\n    exitCode,\n    diagnostics,\n    errorSummary,\n    stdout,\n    stderr,\n    logText,\n    pdfPath,\n    synctexPath,\n    buildBase: base\n  };\n}\n\n// packages/core/src/synctex.ts\nimport { execFile } from "node:child_process";\nfunction execSynctex(synctexPath, args, options) {\n  return new Promise((resolve3, reject) => {\n    execFile(\n      synctexPath,\n      args,\n      { cwd: options.cwd, timeout: options.timeoutMs ?? 1e4, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" },\n      (error, stdout, stderr) => {\n        const out = typeof stdout === "string" ? stdout : String(stdout ?? "");\n        const err = typeof stderr === "string" ? stderr : String(stderr ?? "");\n        if (out.includes("SyncTeX result begin")) {\n          resolve3(out);\n          return;\n        }\n        if (error && error.code === "ENOENT") {\n          reject(new Error("SyncTeX is unavailable. Install the synctex executable and check PATH."));\n          return;\n        }\n        if (error) {\n          reject(new Error(`SyncTeX failed. ${err.trim() || error.message}`));\n          return;\n        }\n        resolve3(out);\n      }\n    );\n  });\n}\nfunction parseBlocks(output) {\n  const blocks = [];\n  let current = null;\n  for (const rawLine of output.split(/\\r?\\n/)) {\n    const line = rawLine.trim();\n    if (line === "SyncTeX result begin") {\n      current = {};\n      continue;\n    }\n    if (line === "SyncTeX result end") {\n      if (current) blocks.push(current);\n      current = null;\n      continue;\n    }\n    if (!current) continue;\n    const idx = line.indexOf(":");\n    if (idx <= 0) continue;\n    const key = line.slice(0, idx).trim();\n    const value = line.slice(idx + 1).trim();\n    if (!(key in current)) current[key] = value;\n    const lower = key.toLowerCase();\n    if (key.length > 1 && !(lower in current) && lower !== key) current[lower] = value;\n  }\n  return blocks;\n}\nfunction toNumber(value) {\n  if (value === void 0) return null;\n  const n = Number(value);\n  return Number.isFinite(n) ? n : null;\n}\nasync function synctexForward(synctexPath, pdfPath, fileAbs, line, column, options) {\n  const output = await execSynctex(\n    synctexPath,\n    ["view", "-i", `${Math.trunc(line)}:${Math.trunc(column)}:${fileAbs}`, "-o", pdfPath],\n    options\n  );\n  for (const block of parseBlocks(output)) {\n    const page = toNumber(block.Page ?? block.page);\n    const width = toNumber(block.W ?? block.width) ?? 0;\n    const height = toNumber(block.H ?? block.height) ?? 0;\n    const boxX = toNumber(block.h);\n    const boxBottom = toNumber(block.v);\n    const hasBox = boxX !== null && boxBottom !== null && width > 0 && height > 0;\n    const x = hasBox ? boxX : toNumber(block.x);\n    const y = hasBox ? boxBottom - height : toNumber(block.y);\n    if (page === null || x === null || y === null) continue;\n    if (page < 1 || x < -1e3 || y < -1e3) continue;\n    return { page, x, y, width, height };\n  }\n  return null;\n}\nasync function synctexReverse(synctexPath, pdfPath, page, x, y, options) {\n  const output = await execSynctex(\n    synctexPath,\n    ["edit", "-o", `${Math.trunc(page)}:${x}:${y}:${pdfPath}`],\n    options\n  );\n  const results = [];\n  for (const block of parseBlocks(output)) {\n    const input = block.Input ?? block.input;\n    const line = toNumber(block.Line ?? block.line);\n    if (!input || line === null || line < 1) continue;\n    const column = toNumber(block.Column ?? block.column);\n    results.push({\n      input,\n      line: Math.trunc(line),\n      column: column === null || column < 0 ? null : Math.trunc(column)\n    });\n  }\n  return results;\n}\n\n// packages/core/src/word-count-types.ts\nvar wordCategories = [\n  "body",\n  "abstract",\n  "title",\n  "headings",\n  "captions",\n  "tables",\n  "footnotes",\n  "appendix",\n  "citations",\n  "references",\n  "math"\n];\nfunction emptyStats() {\n  return {\n    words: Object.fromEntries(wordCategories.map((k) => [k, { en: 0, zh: 0 }])),\n    inlineMath: 0,\n    displayMath: 0,\n    figures: 0,\n    tables: 0\n  };\n}\nfunction addStats(target, part) {\n  for (const key of wordCategories) {\n    target.words[key].en += part.words[key].en;\n    target.words[key].zh += part.words[key].zh;\n  }\n  target.inlineMath += part.inlineMath;\n  target.displayMath += part.displayMath;\n  target.figures += part.figures;\n  target.tables += part.tables;\n}\n\n// packages/core/src/word-count.ts\nimport fs5 from "node:fs/promises";\nimport path6 from "node:path";\n\n// packages/core/src/tex-include.ts\nimport path5 from "node:path";\nfunction resolveTexInclude(file, raw, has) {\n  const target = raw.trim();\n  if (!target || target.length > 512) return null;\n  try {\n    const name = normalizeRelativePath(target);\n    const tex = name.toLowerCase().endsWith(".tex") ? name : name + ".tex";\n    if (has(tex)) return tex;\n    const nested = path5.posix.join(path5.posix.dirname(file), tex);\n    return nested !== tex && has(nested) ? nested : null;\n  } catch {\n    return null;\n  }\n}\n\n// packages/core/src/word-rules.ts\nvar HEADING_COMMANDS = /* @__PURE__ */ new Set([\n  "part",\n  "chapter",\n  "section",\n  "subsection",\n  "subsubsection",\n  "paragraph",\n  "subparagraph"\n]);\nvar ACCENT_LETTER_COMMANDS = /* @__PURE__ */ new Set(["c", "v", "u", "H", "k", "r", "b", "d", "t"]);\nvar TRANSPARENT_COMMANDS = /* @__PURE__ */ new Set([\n  "textbf",\n  "textit",\n  "textsl",\n  "textsc",\n  "textrm",\n  "textsf",\n  "texttt",\n  "textup",\n  "textmd",\n  "textnormal",\n  "textsuperscript",\n  "textsubscript",\n  "text",\n  "emph",\n  "underline",\n  "uline",\n  "sout",\n  "st",\n  "xout",\n  "mbox",\n  "hbox",\n  "vbox",\n  "fbox",\n  "bfseries",\n  "itshape",\n  "slshape",\n  "scshape",\n  "rmfamily",\n  "sffamily",\n  "ttfamily",\n  "mdseries",\n  "upshape",\n  "normalfont",\n  "selectfont",\n  "tiny",\n  "scriptsize",\n  "footnotesize",\n  "small",\n  "normalsize",\n  "large",\n  "Large",\n  "LARGE",\n  "huge",\n  "Huge",\n  "em",\n  "bf",\n  "it",\n  "sl",\n  "sc",\n  "tt",\n  "rm",\n  "sf",\n  "up",\n  "md",\n  "relax",\n  "protect",\n  "noindent",\n  "indent",\n  "centering",\n  "raggedright",\n  "raggedleft",\n  "hline",\n  "toprule",\n  "midrule",\n  "bottomrule",\n  "addlinespace",\n  "arraybackslash",\n  "leavevmode",\n  "unskip",\n  "ignorespaces",\n  "ignorespacesafterend",\n  "nobreakspace"\n]);\nvar SPACING_COMMANDS = /* @__PURE__ */ new Set([\n  "newline",\n  "linebreak",\n  "pagebreak",\n  "nolinebreak",\n  "nopagebreak",\n  "clearpage",\n  "cleardoublepage",\n  "newpage",\n  "par",\n  "hfill",\n  "vfill",\n  "hrule",\n  "vrule",\n  "smallskip",\n  "medskip",\n  "bigskip",\n  "smallbreak",\n  "medbreak",\n  "bigbreak",\n  "strut",\n  "mathstrut",\n  "maketitle",\n  "tableofcontents",\n  "listoffigures",\n  "listoftables",\n  "printindex",\n  "frontmatter",\n  "mainmatter",\n  "backmatter",\n  "today",\n  "quad",\n  "qquad",\n  "enspace",\n  "thinspace",\n  "negthinspace",\n  "sloppy",\n  "fussy",\n  "flushbottom",\n  "raggedbottom",\n  "allowbreak",\n  "break",\n  "dots",\n  "ldots",\n  "cdots",\n  "textellipsis",\n  "textendash",\n  "textemdash",\n  "textbackslash",\n  "copyright",\n  "dag",\n  "ddag",\n  "S",\n  "P",\n  "LaTeXe"\n]);\nvar WORD_COMMANDS = /* @__PURE__ */ new Set([\n  "LaTeX",\n  "TeX",\n  "XeTeX",\n  "XeLaTeX",\n  "LuaTeX",\n  "LuaLaTeX",\n  "BibTeX",\n  "AmS",\n  "AmSTeX"\n]);\nvar SKIP_ARGS = {\n  documentclass: [1, 1],\n  documentstyle: [1, 1],\n  usepackage: [1, 1],\n  RequirePackage: [1, 1],\n  LoadClass: [1, 1],\n  author: [1, 0],\n  date: [1, 0],\n  address: [1, 0],\n  email: [1, 0],\n  affiliation: [1, 0],\n  institute: [1, 0],\n  keywords: [1, 0],\n  subject: [1, 0],\n  publisher: [1, 0],\n  geometry: [1, 1],\n  newgeometry: [1, 0],\n  restoregeometry: [0, 0],\n  hypersetup: [1, 0],\n  pagestyle: [1, 0],\n  thispagestyle: [1, 0],\n  pagenumbering: [1, 0],\n  graphicspath: [1, 0],\n  DeclareGraphicsExtensions: [1, 0],\n  sisetup: [1, 0],\n  captionsetup: [1, 1],\n  crefname: [3, 0],\n  Crefname: [3, 0],\n  definecolor: [3, 0],\n  colorlet: [2, 0],\n  pagecolor: [1, 0],\n  rowcolor: [1, 1],\n  cellcolor: [1, 1],\n  arrayrulecolor: [1, 1],\n  urlstyle: [1, 0],\n  setmainfont: [1, 1],\n  setsansfont: [1, 1],\n  setmonofont: [1, 1],\n  usetheme: [1, 1],\n  usecolortheme: [1, 1],\n  lstset: [1, 0],\n  lstdefinestyle: [2, 0],\n  setstretch: [1, 0],\n  linespread: [1, 0],\n  fontsize: [2, 0],\n  vspace: [1, 1],\n  hspace: [1, 1],\n  vskip: [0, 0],\n  hskip: [0, 0],\n  setlength: [2, 0],\n  addtolength: [2, 0],\n  setcounter: [2, 0],\n  addtocounter: [2, 0],\n  stepcounter: [1, 0],\n  refstepcounter: [1, 0],\n  numberwithin: [2, 0],\n  settowidth: [2, 0],\n  settoheight: [2, 0],\n  settodepth: [2, 0],\n  includeonly: [1, 0],\n  bibliography: [1, 0],\n  bibliographystyle: [1, 0],\n  addbibresource: [1, 1],\n  printbibliography: [0, 1],\n  label: [1, 0],\n  phantom: [1, 0],\n  hphantom: [1, 0],\n  vphantom: [1, 0],\n  includegraphics: [1, 2],\n  lstinputlisting: [1, 1],\n  verbatiminput: [1, 0],\n  rule: [2, 1],\n  special: [1, 0],\n  newcolumntype: [1, 1]\n};\nvar FIGURE_ENVS = /* @__PURE__ */ new Set(["figure", "figure*", "wrapfigure", "wrapfigure*", "SCfigure"]);\nvar TABLE_LIKE_ENVS = /* @__PURE__ */ new Set([\n  "table",\n  "table*",\n  "longtable",\n  "longtable*",\n  "tabular",\n  "tabular*",\n  "tabularx",\n  "tabulary",\n  "tabu",\n  "tabu*"\n]);\nvar DISPLAY_MATH_ENVS = /* @__PURE__ */ new Set([\n  "equation",\n  "equation*",\n  "align",\n  "align*",\n  "alignat",\n  "alignat*",\n  "gather",\n  "gather*",\n  "multline",\n  "multline*",\n  "eqnarray",\n  "eqnarray*",\n  "flalign",\n  "flalign*",\n  "displaymath",\n  "dmath",\n  "dmath*",\n  "IEEEeqnarray",\n  "IEEEeqnarray*"\n]);\nvar VERBATIM_ENVS = /* @__PURE__ */ new Set([\n  "verbatim",\n  "verbatim*",\n  "Verbatim",\n  "Verbatim*",\n  "lstlisting",\n  "lstlisting*",\n  "minted",\n  "minted*",\n  "alltt",\n  "code",\n  "code*",\n  "pythoncode",\n  "luacode",\n  "luacode*",\n  "comment",\n  "filecontents",\n  "filecontents*",\n  "filecontentsdef"\n]);\nvar DRAWING_ENVS = /* @__PURE__ */ new Set([\n  "tikzpicture",\n  "tikzpicture*",\n  "pgfpicture",\n  "pspicture",\n  "picture",\n  "tikzcd",\n  "circuitikz",\n  "forest",\n  "forest*",\n  "axis",\n  "semilogxaxis",\n  "semilogyaxis",\n  "loglogaxis",\n  "polaraxis",\n  "smithchart",\n  "ternaryaxis"\n]);\nvar TIKZ_STATEMENT_COMMANDS = /* @__PURE__ */ new Set([\n  "draw",\n  "fill",\n  "filldraw",\n  "node",\n  "path",\n  "coordinate",\n  "foreach",\n  "plot",\n  "shade",\n  "clip",\n  "pattern",\n  "matrix",\n  "pic",\n  "graph"\n]);\nvar ENV_OPT1 = /* @__PURE__ */ new Set([\n  "figure",\n  "figure*",\n  "table",\n  "table*",\n  "wrapfigure",\n  "wrapfigure*",\n  "SCfigure",\n  "enumerate",\n  "itemize",\n  "description",\n  "minipage",\n  "tabular",\n  "tabular*",\n  "tabularx",\n  "tabulary",\n  "longtable",\n  "longtable*",\n  "frame",\n  "SCfigure*"\n]);\nvar ENV_MANDATORY = {\n  thebibliography: 1,\n  tabular: 1,\n  "tabular*": 1,\n  tabularx: 2,\n  tabulary: 2,\n  longtable: 1,\n  "longtable*": 1,\n  minipage: 1,\n  wrapfigure: 2,\n  "wrapfigure*": 2,\n  alignat: 1,\n  "alignat*": 1,\n  frame: 1\n};\nvar DEFINITION_COMMANDS = {\n  newcommand: 1,\n  renewcommand: 1,\n  providecommand: 1,\n  DeclareRobustCommand: 1,\n  NewDocumentCommand: 2,\n  RenewDocumentCommand: 2,\n  ProvideDocumentCommand: 2,\n  DeclareDocumentCommand: 2,\n  newenvironment: 2,\n  renewenvironment: 2,\n  provideenvironment: 2,\n  NewDocumentEnvironment: 3,\n  RenewDocumentEnvironment: 3,\n  ProvideDocumentEnvironment: 3,\n  DeclareDocumentEnvironment: 3,\n  newtheorem: 2,\n  DeclareMathOperator: 1,\n  DeclarePairedDelimiter: 2,\n  newcolumntype: 1\n};\nvar TOKEN_ONLY_DEFINITIONS = /* @__PURE__ */ new Set([\n  "newlength",\n  "newsavebox",\n  "newcounter",\n  "newtoks",\n  "newbox",\n  "newif",\n  "newboolean",\n  "newfloat",\n  "newcaption",\n  "newrobustcmd",\n  "renewrobustcmd",\n  "providerobustcmd"\n]);\nvar CITATION_NAMES = /* @__PURE__ */ new Set([\n  "nocite",\n  "parencite",\n  "Parencite",\n  "textcite",\n  "Textcite",\n  "autocite",\n  "Autocite",\n  "footcite",\n  "Footcite",\n  "smartcite",\n  "Smartcite",\n  "supercite",\n  "fullcite",\n  "footfullcite",\n  "citetext",\n  "citenum",\n  "citestyle",\n  "ref",\n  "Ref",\n  "eqref",\n  "autoref",\n  "Autoref",\n  "cref",\n  "Cref",\n  "cpageref",\n  "Cpageref",\n  "namecref",\n  "labelcref",\n  "nameref",\n  "Nameref",\n  "pageref",\n  "Pageref",\n  "vref",\n  "Vref",\n  "vpageref",\n  "Vpageref",\n  "vrefrange",\n  "Vrefrange",\n  "crefrange",\n  "Crefrange",\n  "subref",\n  "Subref",\n  "thref",\n  "fref",\n  "Fref"\n]);\nvar CITATION_RANGE_NAMES = /* @__PURE__ */ new Set([\n  "vrefrange",\n  "Vrefrange",\n  "crefrange",\n  "Crefrange",\n  "crefrangeconjunction"\n]);\nfunction isCitationCommand(name) {\n  if (CITATION_NAMES.has(name)) return true;\n  return /^[A-Z]?[Cc]ite[a-zA-Z]*$/.test(name);\n}\n\n// packages/core/src/word-syntax.ts\nfunction isAsciiLetter(ch) {\n  if (!ch) return false;\n  const c = ch.charCodeAt(0);\n  return c >= 65 && c <= 90 || c >= 97 && c <= 122;\n}\nfunction isHanCodePoint(cp) {\n  return cp >= 13312 && cp <= 19903 || cp >= 19968 && cp <= 40959 || cp >= 63744 && cp <= 64255 || cp >= 131072 && cp <= 173791 || cp >= 173824 && cp <= 191471 || cp >= 191472 && cp <= 192095 || cp >= 194560 && cp <= 195103 || cp >= 196608 && cp <= 205743;\n}\nvar LETTER_RE = new RegExp("^\\\\p{L}$", "u");\nvar MARK_RE = new RegExp("^\\\\p{M}$", "u");\nvar NUMBER_RE = new RegExp("^\\\\p{N}$", "u");\nfunction isWordCodePoint(ch) {\n  return LETTER_RE.test(ch) || MARK_RE.test(ch) || NUMBER_RE.test(ch);\n}\nfunction isConnector(ch) {\n  return ch === "\'" || ch === "\\u2019" || ch === "-" || ch === "\\u2010" || ch === "\\u2011";\n}\nfunction normalizeSpace(s) {\n  return s.replace(/\\s+/g, " ").trim();\n}\nfunction skipSpaces(text, p, end) {\n  while (p < end) {\n    const c = text[p];\n    if (c === " " || c === "	" || c === "\\n" || c === "\\r") p++;\n    else break;\n  }\n  return p;\n}\nfunction skipStar(text, p, end) {\n  return p < end && text[p] === "*" ? p + 1 : p;\n}\nfunction readGroup(text, p, limit) {\n  if (p >= limit || text[p] !== "{") return null;\n  let depth = 0;\n  let i = p;\n  while (i < limit) {\n    const ch = text[i];\n    if (ch === "\\\\") {\n      i += 2;\n      continue;\n    }\n    if (ch === "%") {\n      const nl = text.indexOf("\\n", i + 1);\n      i = nl === -1 || nl >= limit ? limit : nl + 1;\n      continue;\n    }\n    if (ch === "{") {\n      depth++;\n      i++;\n      continue;\n    }\n    if (ch === "}") {\n      depth--;\n      if (depth === 0) {\n        return {\n          content: text.slice(p + 1, i),\n          start: p + 1,\n          contentEnd: i,\n          end: i + 1,\n          closed: true\n        };\n      }\n      i++;\n      continue;\n    }\n    i++;\n  }\n  return {\n    content: text.slice(p + 1, limit),\n    start: p + 1,\n    contentEnd: limit,\n    end: limit,\n    closed: false\n  };\n}\nfunction readOptional(text, p, limit) {\n  if (p >= limit || text[p] !== "[") return null;\n  let braceDepth = 0;\n  let i = p + 1;\n  while (i < limit) {\n    const ch = text[i];\n    if (ch === "\\\\") {\n      i += 2;\n      continue;\n    }\n    if (ch === "%") {\n      const nl = text.indexOf("\\n", i + 1);\n      i = nl === -1 || nl >= limit ? limit : nl + 1;\n      continue;\n    }\n    if (ch === "{") {\n      braceDepth++;\n      i++;\n      continue;\n    }\n    if (ch === "}") {\n      if (braceDepth > 0) braceDepth--;\n      i++;\n      continue;\n    }\n    if (ch === "]" && braceDepth === 0) {\n      return {\n        content: text.slice(p + 1, i),\n        start: p + 1,\n        contentEnd: i,\n        end: i + 1,\n        closed: true\n      };\n    }\n    i++;\n  }\n  return null;\n}\nfunction skipImmediateOpt(text, p, end, max) {\n  let n = 0;\n  while (n < max && p < end && text[p] === "[") {\n    const g = readOptional(text, p, end);\n    if (!g) break;\n    p = g.end;\n    n++;\n  }\n  return p;\n}\nfunction skipOptGroups(text, p, end, max) {\n  let n = 0;\n  while (n < max) {\n    const sp = skipSpaces(text, p, end);\n    if (text[sp] !== "[") break;\n    const g = readOptional(text, sp, end);\n    if (!g) break;\n    p = g.end;\n    n++;\n  }\n  return p;\n}\nfunction skipMandatory(text, p, end, count) {\n  let n = 0;\n  while (n < count) {\n    const sp = skipSpaces(text, p, end);\n    if (text[sp] !== "{") break;\n    const g = readGroup(text, sp, end);\n    if (!g) break;\n    p = g.end;\n    n++;\n  }\n  return p;\n}\nfunction skipGroups(text, p, end, mandatory, optional) {\n  let m = 0;\n  let o = 0;\n  while (true) {\n    const sp = skipSpaces(text, p, end);\n    if (o < optional && text[sp] === "[") {\n      const g = readOptional(text, sp, end);\n      if (!g) break;\n      p = g.end;\n      o++;\n      continue;\n    }\n    if (m < mandatory && text[sp] === "{") {\n      const g = readGroup(text, sp, end);\n      if (!g) break;\n      p = g.end;\n      m++;\n      continue;\n    }\n    break;\n  }\n  return p;\n}\nfunction skipSimple(text, p, end, mandatory, optional) {\n  const afterStar = skipStar(text, p, end);\n  return skipGroups(text, afterStar, end, mandatory, optional);\n}\nfunction skipToken(text, p, end) {\n  if (p >= end) return p;\n  if (text[p] === "\\\\") {\n    let q = p + 1;\n    if (q < end && isAsciiLetter(text[q])) {\n      q++;\n      while (q < end && isAsciiLetter(text[q])) q++;\n      return q;\n    }\n    return Math.min(q + 1, end);\n  }\n  if (text[p] === "{") {\n    const g = readGroup(text, p, end);\n    return g ? g.end : p + 1;\n  }\n  return p + 1;\n}\nfunction parseEnvName(text, p, end) {\n  const q = skipSpaces(text, p, end);\n  if (q >= end || text[q] !== "{") return null;\n  const g = readGroup(text, q, end);\n  if (!g) return null;\n  return { name: g.content.trim(), after: g.end };\n}\nfunction matchesEnvToken(text, i, limit, kind) {\n  const word = "\\\\" + kind;\n  if (i + word.length > limit || !text.startsWith(word, i)) return false;\n  const after = i + word.length;\n  if (after >= limit) return true;\n  return !isAsciiLetter(text[after]);\n}\nfunction findDollarClose(text, from, end, double) {\n  let i = from;\n  while (i < end) {\n    const ch = text[i];\n    if (ch === "\\\\") {\n      i += 2;\n      continue;\n    }\n    if (ch === "%") {\n      const nl = text.indexOf("\\n", i + 1);\n      i = nl === -1 || nl >= end ? end : nl + 1;\n      continue;\n    }\n    if (ch === "$") {\n      if (double) {\n        if (text[i + 1] === "$") return i;\n        i++;\n        continue;\n      }\n      return i;\n    }\n    i++;\n  }\n  return -1;\n}\nfunction findBackslashDelim(text, from, end, close) {\n  let i = from;\n  while (i < end) {\n    const ch = text[i];\n    if (ch === "\\\\") {\n      if (i + 1 < end && text[i + 1] === close) return i;\n      i += 2;\n      continue;\n    }\n    if (ch === "%") {\n      const nl = text.indexOf("\\n", i + 1);\n      i = nl === -1 || nl >= end ? end : nl + 1;\n      continue;\n    }\n    i++;\n  }\n  return -1;\n}\nfunction skipToSemicolon(text, p, end) {\n  let depth = 0;\n  let i = p;\n  while (i < end) {\n    const ch = text[i];\n    if (ch === "\\\\") {\n      i += 2;\n      continue;\n    }\n    if (ch === "{") {\n      depth++;\n      i++;\n      continue;\n    }\n    if (ch === "}") {\n      if (depth > 0) depth--;\n      i++;\n      continue;\n    }\n    if (ch === ";" && depth === 0) return i + 1;\n    i++;\n  }\n  return end;\n}\nfunction skipRuleArg(text, p, end) {\n  let q = p;\n  if (text[q] === "(") {\n    const close = text.indexOf(")", q + 1);\n    if (close !== -1 && close < end) q = close + 1;\n  }\n  q = skipImmediateOpt(text, q, end, 1);\n  return skipMandatory(text, q, end, 1);\n}\nfunction skipVerb(text, nameEnd, end) {\n  const p = skipStar(text, nameEnd, end);\n  if (p >= end) return end;\n  const delim = text[p];\n  if (/\\s/.test(delim)) return p;\n  const close = text.indexOf(delim, p + 1);\n  if (close === -1 || close >= end) return end;\n  return close + 1;\n}\nfunction skipLstInline(text, nameEnd, end) {\n  let p = skipStar(text, nameEnd, end);\n  p = skipImmediateOpt(text, p, end, 1);\n  if (p >= end) return end;\n  const delim = text[p];\n  if (/\\s/.test(delim)) return p;\n  const close = text.indexOf(delim, p + 1);\n  if (close === -1 || close >= end) return end;\n  return close + 1;\n}\nfunction skipIfFalse(text, p, end) {\n  let depth = 1;\n  let i = p;\n  while (i < end) {\n    const ch = text[i];\n    if (ch === "%") {\n      const nl = text.indexOf("\\n", i + 1);\n      i = nl === -1 || nl >= end ? end : nl + 1;\n      continue;\n    }\n    if (ch === "\\\\") {\n      if (i + 1 < end && text[i + 1] === "%") {\n        i += 2;\n        continue;\n      }\n      if (i + 1 < end && isAsciiLetter(text[i + 1])) {\n        let q = i + 2;\n        while (q < end && isAsciiLetter(text[q])) q++;\n        const n = text.slice(i + 1, q);\n        if (n === "fi") {\n          depth--;\n          if (depth === 0) return q;\n        } else if (n.startsWith("if")) {\n          depth++;\n        }\n        i = q;\n        continue;\n      }\n      i += 2;\n      continue;\n    }\n    i++;\n  }\n  return end;\n}\nfunction skipLet(text, p, end) {\n  let q = skipSpaces(text, p, end);\n  q = skipToken(text, q, end);\n  q = skipSpaces(text, q, end);\n  if (q < end && text[q] === "=") q++;\n  q = skipSpaces(text, q, end);\n  if (q < end) q = skipToken(text, q, end);\n  return q;\n}\nfunction skipDef(text, p, end) {\n  let q = skipSpaces(text, p, end);\n  q = skipToken(text, q, end);\n  while (q < end && text[q] !== "{") {\n    if (text[q] === "\\\\") {\n      q += 2;\n      continue;\n    }\n    if (text[q] === "%") {\n      const nl = text.indexOf("\\n", q + 1);\n      q = nl === -1 || nl >= end ? end : nl + 1;\n      continue;\n    }\n    q++;\n  }\n  if (q < end) {\n    const g = readGroup(text, q, end);\n    return g ? g.end : q + 1;\n  }\n  return q;\n}\nfunction skipDefinition(text, p, end, maxMandatory) {\n  let q = skipStar(text, p, end);\n  q = skipSpaces(text, q, end);\n  q = skipToken(text, q, end);\n  let m = 0;\n  let o = 0;\n  while (true) {\n    const sp = skipSpaces(text, q, end);\n    if (o < 3 && text[sp] === "[") {\n      const g = readOptional(text, sp, end);\n      if (!g) break;\n      q = g.end;\n      o++;\n      continue;\n    }\n    if (m < maxMandatory && text[sp] === "{") {\n      const g = readGroup(text, sp, end);\n      if (!g) break;\n      q = g.end;\n      m++;\n      continue;\n    }\n    break;\n  }\n  return q;\n}\nfunction findMatchingEnd(text, from, limit, env) {\n  let depth = 1;\n  let i = from;\n  while (i < limit) {\n    const ch = text[i];\n    if (ch === "%") {\n      const nl = text.indexOf("\\n", i + 1);\n      i = nl === -1 || nl >= limit ? limit : nl + 1;\n      continue;\n    }\n    if (ch === "\\\\") {\n      if (i + 1 < limit && text[i + 1] === "%") {\n        i += 2;\n        continue;\n      }\n      if (matchesEnvToken(text, i, limit, "begin")) {\n        const info = parseEnvName(text, i + 6, limit);\n        if (info) {\n          if (info.name === env) depth++;\n          i = info.after;\n          continue;\n        }\n      }\n      if (matchesEnvToken(text, i, limit, "end")) {\n        const info = parseEnvName(text, i + 4, limit);\n        if (info) {\n          if (info.name === env) {\n            depth--;\n            if (depth === 0) return { start: i, end: info.after };\n          }\n          i = info.after;\n          continue;\n        }\n      }\n      if (text.startsWith("\\\\verb", i) && !isAsciiLetter(text[i + 5])) {\n        let q = i + 5;\n        if (text[q] === "*") q++;\n        const delim = text[q];\n        if (delim && !/\\s/.test(delim)) {\n          const close = text.indexOf(delim, q + 1);\n          if (close !== -1 && close < limit) {\n            i = close + 1;\n            continue;\n          }\n        }\n      }\n      i += 2;\n      continue;\n    }\n    i++;\n  }\n  return null;\n}\nfunction findLiteralEnd(text, from, limit, env) {\n  const tag = `\\\\end{${env}}`;\n  const idx = text.indexOf(tag, from);\n  if (idx === -1 || idx >= limit) return null;\n  return { start: idx, end: idx + tag.length };\n}\nfunction findBeginDocument(text) {\n  const limit = text.length;\n  let i = 0;\n  while (i < limit) {\n    const ch = text[i];\n    if (ch === "%") {\n      const nl = text.indexOf("\\n", i + 1);\n      i = nl === -1 ? limit : nl + 1;\n      continue;\n    }\n    if (ch === "\\\\") {\n      if (i + 1 < limit && text[i + 1] === "%") {\n        i += 2;\n        continue;\n      }\n      if (matchesEnvToken(text, i, limit, "begin")) {\n        const info = parseEnvName(text, i + 6, limit);\n        if (info && info.name === "document") {\n          return { cmdStart: i, after: info.after };\n        }\n      }\n      i += 2;\n      continue;\n    }\n    i++;\n  }\n  return null;\n}\n\n// packages/core/src/word-parser.ts\nvar MAX_DEPTH = 128;\nvar MAX_NOTICES = 20;\nfunction hasCounts(stats) {\n  for (const key of wordCategories) {\n    const tally = stats.words[key];\n    if (tally.en !== 0 || tally.zh !== 0) return true;\n  }\n  return stats.inlineMath !== 0 || stats.displayMath !== 0 || stats.figures !== 0 || stats.tables !== 0;\n}\nvar WordParser = class {\n  text;\n  options;\n  events = [];\n  lineStarts = [0];\n  seenNotices = /* @__PURE__ */ new Set();\n  accStack = [];\n  cur = emptyStats();\n  depth = 0;\n  suppressed = 0;\n  noticeCount = 0;\n  tcIgnore = false;\n  constructor(text, options) {\n    this.text = text;\n    this.options = options;\n    for (let i = 0; i < text.length; i++) {\n      if (text[i] === "\\n") this.lineStarts.push(i + 1);\n    }\n  }\n  parse() {\n    const acc = this.makeAcc(this.options.bibliography ? "references" : "body", false);\n    this.accStack.push(acc);\n    try {\n      if (this.options.bibliography) {\n        this.scanRange(0, this.text.length, acc, {});\n      } else if (!this.options.fragment) {\n        const begin = this.findBeginDocument();\n        if (begin) {\n          const preAcc = this.makeAcc("body", false);\n          this.accStack.push(preAcc);\n          try {\n            this.scanRange(0, begin.cmdStart, preAcc, { preamble: true });\n          } finally {\n            this.accStack.pop();\n          }\n          this.scanRange(begin.after, this.text.length, acc, {});\n        } else {\n          this.scanRange(0, this.text.length, acc, {});\n        }\n      } else {\n        this.scanRange(0, this.text.length, acc, {});\n      }\n      this.endToken(acc);\n    } finally {\n      this.accStack.pop();\n    }\n    this.flushChunk();\n    return this.events;\n  }\n  // ---------------------------------------------------------------------------\n  // Accumulators and chunks\n  // ---------------------------------------------------------------------------\n  makeAcc(category, collect) {\n    return { category, collect, out: [], inToken: false, hasLetter: false, pending: false };\n  }\n  endToken(acc) {\n    if (acc.inToken) {\n      if (acc.hasLetter) this.cur.words[acc.category].en += 1;\n      acc.inToken = false;\n      acc.hasLetter = false;\n    }\n    acc.pending = false;\n  }\n  feedText(acc, s) {\n    for (const ch of s) {\n      const cp = ch.codePointAt(0);\n      if (isHanCodePoint(cp)) {\n        if (acc.inToken) this.endToken(acc);\n        this.cur.words[acc.category].zh += 1;\n        if (acc.collect) acc.out.push(ch);\n        continue;\n      }\n      if (isWordCodePoint(ch)) {\n        if (acc.pending) {\n          acc.pending = false;\n        } else if (!acc.inToken) {\n          acc.inToken = true;\n          acc.hasLetter = false;\n        }\n        if (LETTER_RE.test(ch)) acc.hasLetter = true;\n        if (acc.collect) acc.out.push(ch);\n        continue;\n      }\n      if (isConnector(ch)) {\n        if (acc.inToken && !acc.pending) {\n          acc.pending = true;\n          if (acc.collect) acc.out.push(ch);\n          continue;\n        }\n      }\n      this.endToken(acc);\n      if (acc.collect) acc.out.push(" ");\n    }\n  }\n  flushChunk() {\n    if (this.suppressed > 0) return;\n    for (const acc of this.accStack) this.endToken(acc);\n    if (hasCounts(this.cur)) {\n      this.events.push({ kind: "stats", stats: this.cur });\n    }\n    this.cur = emptyStats();\n  }\n  pushEvent(ev) {\n    if (this.suppressed > 0) return;\n    this.events.push(ev);\n  }\n  addNotice(message) {\n    if (this.suppressed > 0) return;\n    if (this.noticeCount >= MAX_NOTICES || this.seenNotices.has(message)) return;\n    this.seenNotices.add(message);\n    this.noticeCount++;\n    this.events.push({ kind: "notice", message });\n  }\n  lineAt(index) {\n    let lo = 0;\n    let hi = this.lineStarts.length - 1;\n    while (lo < hi) {\n      const mid = lo + hi + 1 >> 1;\n      if (this.lineStarts[mid] <= index) lo = mid;\n      else hi = mid - 1;\n    }\n    return lo + 1;\n  }\n  scanWithAcc(start, end, category, ctx, collect) {\n    const acc = this.makeAcc(category, collect);\n    this.accStack.push(acc);\n    try {\n      this.scanRange(start, end, acc, ctx);\n    } finally {\n      this.endToken(acc);\n      this.accStack.pop();\n    }\n    return acc;\n  }\n  // ---------------------------------------------------------------------------\n  // Low-level argument parsing (thin wrappers over word-syntax helpers)\n  // ---------------------------------------------------------------------------\n  skipSpaces(p, end) {\n    return skipSpaces(this.text, p, end);\n  }\n  skipStar(p, end) {\n    return skipStar(this.text, p, end);\n  }\n  readGroup(p, limit) {\n    return readGroup(this.text, p, limit);\n  }\n  readOptional(p, limit) {\n    return readOptional(this.text, p, limit);\n  }\n  skipImmediateOpt(p, end, max) {\n    return skipImmediateOpt(this.text, p, end, max);\n  }\n  skipOptGroups(p, end, max) {\n    return skipOptGroups(this.text, p, end, max);\n  }\n  skipMandatory(p, end, count) {\n    return skipMandatory(this.text, p, end, count);\n  }\n  skipGroups(p, end, mandatory, optional) {\n    return skipGroups(this.text, p, end, mandatory, optional);\n  }\n  skipSimple(p, end, mandatory, optional) {\n    return skipSimple(this.text, p, end, mandatory, optional);\n  }\n  skipToken(p, end) {\n    return skipToken(this.text, p, end);\n  }\n  parseEnvName(p, end) {\n    return parseEnvName(this.text, p, end);\n  }\n  matchesEnvToken(i, limit, kind) {\n    return matchesEnvToken(this.text, i, limit, kind);\n  }\n  // ---------------------------------------------------------------------------\n  // Main scanner\n  // ---------------------------------------------------------------------------\n  scanRange(start, end, acc, ctx) {\n    if (this.depth >= MAX_DEPTH) {\n      this.addNotice("Nesting limit reached. Counts are partial.");\n      return;\n    }\n    this.depth++;\n    try {\n      this.scanInner(start, end, acc, ctx);\n    } finally {\n      this.depth--;\n    }\n  }\n  scanInner(start, end, acc, ctx) {\n    const text = this.text;\n    let p = start;\n    while (p < end) {\n      if (this.tcIgnore) {\n        if (text[p] === "%") {\n          const nl = text.indexOf("\\n", p + 1);\n          const lineEnd = nl === -1 || nl >= end ? end : nl;\n          this.checkTcDirective(text.slice(p + 1, lineEnd));\n          p = lineEnd;\n          continue;\n        }\n        if (text[p] === "\\\\" && p + 1 < end) {\n          p += 2;\n          continue;\n        }\n        p++;\n        continue;\n      }\n      const ch = text[p];\n      if (ch === "\\\\") {\n        if (p + 1 >= end) break;\n        const nxt = text[p + 1];\n        if (isAsciiLetter(nxt)) {\n          let q2 = p + 2;\n          while (q2 < end && isAsciiLetter(text[q2])) q2++;\n          const name = text.slice(p + 1, q2);\n          p = this.handleCommand(name, p, q2, end, acc, ctx);\n        } else {\n          p = this.handleSymbol(nxt, p, end, acc, ctx);\n        }\n        continue;\n      }\n      if (ch === "%") {\n        const nl = text.indexOf("\\n", p + 1);\n        const lineEnd = nl === -1 || nl >= end ? end : nl;\n        this.checkTcDirective(text.slice(p + 1, lineEnd));\n        this.endToken(acc);\n        if (acc.collect) acc.out.push(" ");\n        p = lineEnd;\n        continue;\n      }\n      if (ch === "$") {\n        p = this.handleDollar(p, end, acc, ctx);\n        continue;\n      }\n      if (ch === "{" || ch === "}") {\n        p++;\n        continue;\n      }\n      if (ch === "~") {\n        this.endToken(acc);\n        if (acc.collect) acc.out.push(" ");\n        p++;\n        continue;\n      }\n      let q = p;\n      while (q < end) {\n        const c = text[q];\n        if (c === "\\\\" || c === "%" || c === "$" || c === "{" || c === "}" || c === "~") break;\n        q++;\n      }\n      if (q === p) {\n        p++;\n        continue;\n      }\n      if (!ctx.skipProse && !ctx.preamble) {\n        this.feedText(acc, text.slice(p, q));\n      }\n      p = q;\n    }\n  }\n  checkTcDirective(comment) {\n    const trimmed = comment.trim();\n    if (/^TC:ignore\\b/.test(trimmed)) this.tcIgnore = true;\n    else if (/^TC:endignore\\b/.test(trimmed)) this.tcIgnore = false;\n  }\n  handleSymbol(nxt, p, end, acc, ctx) {\n    const text = this.text;\n    const q = p + 2;\n    if (nxt === "\\\\") {\n      let r = this.skipStar(q, end);\n      r = this.skipImmediateOpt(r, end, 1);\n      this.endToken(acc);\n      if (acc.collect) acc.out.push(" ");\n      return r;\n    }\n    if (nxt === "%" || nxt === "&" || nxt === "_" || nxt === "#" || nxt === "$" || nxt === "{" || nxt === "}") {\n      this.endToken(acc);\n      if (acc.collect) acc.out.push(nxt);\n      return q;\n    }\n    if (nxt === "," || nxt === ";" || nxt === ":" || nxt === "!" || nxt === " " || nxt === "	" || nxt === "\\n") {\n      this.endToken(acc);\n      if (acc.collect) acc.out.push(" ");\n      return q;\n    }\n    if (nxt === "-") {\n      return q;\n    }\n    if (nxt === "/") {\n      return q;\n    }\n    if (nxt === "\'" || nxt === "`" || nxt === "^" || nxt === \'"\' || nxt === "~" || nxt === "=" || nxt === ".") {\n      return q;\n    }\n    if (nxt === "(") {\n      const close = this.findBackslashDelim(q, end, ")");\n      if (close < 0) {\n        this.addNotice("Unclosed inline math.");\n        return end;\n      }\n      this.recordMath(false, acc, ctx, text.slice(q, close));\n      return close + 2;\n    }\n    if (nxt === "[") {\n      const close = this.findBackslashDelim(q, end, "]");\n      if (close < 0) {\n        this.addNotice("Unclosed display math.");\n        return end;\n      }\n      this.recordMath(true, acc, ctx, text.slice(q, close));\n      return close + 2;\n    }\n    if (nxt === ")" || nxt === "]") {\n      this.endToken(acc);\n      return q;\n    }\n    this.endToken(acc);\n    return q;\n  }\n  handleDollar(p, end, acc, ctx) {\n    const text = this.text;\n    if (text[p + 1] === "$") {\n      const close2 = this.findDollarClose(p + 2, end, true);\n      if (close2 < 0) {\n        this.addNotice("Unclosed display math.");\n        return end;\n      }\n      this.recordMath(true, acc, ctx, text.slice(p + 2, close2));\n      return close2 + 2;\n    }\n    const close = this.findDollarClose(p + 1, end, false);\n    if (close < 0) {\n      this.addNotice("Unclosed inline math.");\n      return end;\n    }\n    this.recordMath(false, acc, ctx, text.slice(p + 1, close));\n    return close + 1;\n  }\n  findDollarClose(from, end, double) {\n    return findDollarClose(this.text, from, end, double);\n  }\n  findBackslashDelim(from, end, close) {\n    return findBackslashDelim(this.text, from, end, close);\n  }\n  recordMath(display, acc, ctx, inner) {\n    if (!ctx.skipProse) {\n      this.endToken(acc);\n      this.cur.words.math.en += 1;\n      if (display) this.cur.displayMath += 1;\n      else this.cur.inlineMath += 1;\n    }\n    if (acc.collect) acc.out.push(" ", inner, " ");\n  }\n  // ---------------------------------------------------------------------------\n  // Command dispatch\n  // ---------------------------------------------------------------------------\n  handleCommand(name, cmdStart, nameEnd, end, acc, ctx) {\n    if (ctx.preamble) {\n      if (name === "title") return this.handleTitle(nameEnd, end, acc);\n      return nameEnd;\n    }\n    if (HEADING_COMMANDS.has(name)) return this.handleHeading(cmdStart, nameEnd, end);\n    switch (name) {\n      case "title":\n        return this.handleTitle(nameEnd, end, acc);\n      case "appendix":\n        this.flushChunk();\n        this.pushEvent({ kind: "appendix" });\n        return nameEnd;\n      case "input":\n      case "include":\n        return this.handleInclude(nameEnd, end);\n      case "begin":\n        return this.handleBegin(nameEnd, end, acc, ctx);\n      case "end":\n        return this.handleEnd(nameEnd, end, acc);\n      case "caption":\n        return this.handleCaption(nameEnd, end, acc);\n      case "footnote":\n      case "footnotetext":\n        return this.handleNote(nameEnd, end, acc, true);\n      case "thanks":\n        return this.handleNote(nameEnd, end, acc, false);\n      case "bibliography":\n      case "printbibliography":\n        this.pushEvent({ kind: "bibliography" });\n        return this.skipSimple(nameEnd, end, ...SKIP_ARGS[name]);\n      case "bibitem":\n        this.endToken(acc);\n        return this.skipSimple(nameEnd, end, 1, 1);\n      case "item": {\n        const p2 = this.skipImmediateOpt(this.skipStar(nameEnd, end), end, 1);\n        this.endToken(acc);\n        return p2;\n      }\n      case "url":\n      case "nolinkurl":\n        return this.handleUrl(nameEnd, end, acc, ctx);\n      case "href":\n      case "hyperlink":\n      case "hypertarget":\n        return this.skipMandatory(this.skipStar(nameEnd, end), end, 1);\n      case "textcolor":\n      case "colorbox": {\n        let p2 = this.skipStar(nameEnd, end);\n        p2 = this.skipImmediateOpt(p2, end, 1);\n        return this.skipMandatory(p2, end, 1);\n      }\n      case "fcolorbox": {\n        let p2 = this.skipStar(nameEnd, end);\n        p2 = this.skipImmediateOpt(p2, end, 1);\n        return this.skipMandatory(p2, end, 2);\n      }\n      case "color": {\n        let p2 = this.skipStar(nameEnd, end);\n        p2 = this.skipImmediateOpt(p2, end, 1);\n        return this.skipMandatory(p2, end, 1);\n      }\n      case "texorpdfstring":\n        return this.handleTexOrPdf(nameEnd, end, acc, ctx);\n      case "raisebox": {\n        let p2 = this.skipStar(nameEnd, end);\n        p2 = this.skipMandatory(p2, end, 1);\n        return this.skipImmediateOpt(p2, end, 2);\n      }\n      case "scalebox": {\n        let p2 = this.skipStar(nameEnd, end);\n        p2 = this.skipMandatory(p2, end, 1);\n        return this.skipImmediateOpt(p2, end, 1);\n      }\n      case "resizebox":\n        return this.skipMandatory(this.skipStar(nameEnd, end), end, 2);\n      case "rotatebox": {\n        let p2 = this.skipStar(nameEnd, end);\n        p2 = this.skipImmediateOpt(p2, end, 1);\n        return this.skipMandatory(p2, end, 1);\n      }\n      case "parbox": {\n        let p2 = this.skipStar(nameEnd, end);\n        p2 = this.skipImmediateOpt(p2, end, 1);\n        p2 = this.skipMandatory(p2, end, 1);\n        return this.skipImmediateOpt(p2, end, 2);\n      }\n      case "makebox":\n      case "framebox": {\n        const p2 = this.skipStar(nameEnd, end);\n        return this.skipImmediateOpt(p2, end, 2);\n      }\n      case "multicolumn":\n        return this.skipMandatory(nameEnd, end, 2);\n      case "multirow": {\n        const p2 = this.skipImmediateOpt(nameEnd, end, 1);\n        return this.skipMandatory(p2, end, 2);\n      }\n      case "cline":\n      case "cmidrule":\n        return this.skipRuleArg(nameEnd, end);\n      case "tikz":\n        return this.skipTikz(nameEnd, end);\n      case "tikzset":\n      case "pgfplotsset":\n      case "usetikzlibrary":\n        return this.skipSimple(nameEnd, end, 1, 1);\n      case "verb":\n        return this.handleVerb(nameEnd, end);\n      case "lstinline":\n        return this.handleLstInline(nameEnd, end);\n      case "iffalse":\n        return this.skipIfFalse(nameEnd, end);\n      case "let":\n        return this.skipLet(nameEnd, end);\n      case "def":\n      case "gdef":\n      case "edef":\n      case "xdef":\n        return this.skipDef(nameEnd, end);\n      default:\n        break;\n    }\n    const defMax = DEFINITION_COMMANDS[name];\n    if (defMax !== void 0) return this.skipDefinition(nameEnd, end, defMax);\n    if (TOKEN_ONLY_DEFINITIONS.has(name)) return this.skipDefinition(nameEnd, end, 0);\n    if (name === "path" && this.text[this.skipSpaces(nameEnd, end)] === "{") {\n      return this.handleUrl(nameEnd, end, acc, ctx);\n    }\n    if (TIKZ_STATEMENT_COMMANDS.has(name)) {\n      this.endToken(acc);\n      return this.skipToSemicolon(nameEnd, end);\n    }\n    if (isCitationCommand(name)) return this.handleCitation(name, nameEnd, end, acc, ctx);\n    if (TRANSPARENT_COMMANDS.has(name)) return nameEnd;\n    if (SPACING_COMMANDS.has(name)) {\n      this.endToken(acc);\n      if (acc.collect) acc.out.push(" ");\n      return nameEnd;\n    }\n    if (WORD_COMMANDS.has(name)) {\n      this.countUnitWord(acc, ctx, name);\n      return nameEnd;\n    }\n    const skip = SKIP_ARGS[name];\n    if (skip) return this.skipSimple(nameEnd, end, skip[0], skip[1]);\n    if (ACCENT_LETTER_COMMANDS.has(name)) return nameEnd;\n    let p = this.skipStar(nameEnd, end);\n    p = this.skipImmediateOpt(p, end, 2);\n    this.endToken(acc);\n    return p;\n  }\n  countUnitWord(acc, ctx, word) {\n    if (!ctx.skipProse) {\n      this.endToken(acc);\n      this.cur.words[acc.category].en += 1;\n    }\n    if (acc.collect) acc.out.push(word, " ");\n  }\n  handleHeading(cmdStart, nameEnd, end) {\n    if (this.suppressed > 0) {\n      let p2 = this.skipStar(nameEnd, end);\n      p2 = this.skipImmediateOpt(p2, end, 1);\n      return this.skipMandatory(p2, end, 1);\n    }\n    let p = this.skipStar(nameEnd, end);\n    p = this.skipImmediateOpt(p, end, 1);\n    const sp = this.skipSpaces(p, end);\n    const g = this.readGroup(sp, end);\n    if (!g) return p;\n    this.flushChunk();\n    this.suppressed++;\n    let titleText;\n    try {\n      const acc = this.scanWithAcc(g.start, g.contentEnd, "headings", {}, true);\n      titleText = normalizeSpace(acc.out.join(""));\n    } finally {\n      this.suppressed--;\n    }\n    if (!titleText) titleText = "(untitled)";\n    this.pushEvent({ kind: "heading", title: titleText, line: this.lineAt(cmdStart) });\n    return g.end;\n  }\n  handleTitle(nameEnd, end, outer) {\n    let p = this.skipStar(nameEnd, end);\n    p = this.skipImmediateOpt(p, end, 1);\n    const sp = this.skipSpaces(p, end);\n    const g = this.readGroup(sp, end);\n    if (!g) return p;\n    this.endToken(outer);\n    this.scanWithAcc(g.start, g.contentEnd, "title", {}, false);\n    return g.end;\n  }\n  handleCaption(nameEnd, end, outer) {\n    let p = this.skipStar(nameEnd, end);\n    p = this.skipImmediateOpt(p, end, 1);\n    const sp = this.skipSpaces(p, end);\n    const g = this.readGroup(sp, end);\n    if (!g) return p;\n    this.endToken(outer);\n    this.scanWithAcc(g.start, g.contentEnd, "captions", {}, false);\n    return g.end;\n  }\n  handleNote(nameEnd, end, outer, optional) {\n    let p = this.skipStar(nameEnd, end);\n    if (optional) p = this.skipImmediateOpt(p, end, 1);\n    const sp = this.skipSpaces(p, end);\n    const g = this.readGroup(sp, end);\n    if (!g) return p;\n    this.endToken(outer);\n    this.scanWithAcc(g.start, g.contentEnd, "footnotes", {}, false);\n    return g.end;\n  }\n  handleUrl(nameEnd, end, acc, ctx) {\n    const p = this.skipStar(nameEnd, end);\n    const sp = this.skipSpaces(p, end);\n    const g = this.readGroup(sp, end);\n    if (!g) return p;\n    if (!ctx.skipProse && g.content.trim() !== "") {\n      this.endToken(acc);\n      this.cur.words[acc.category].en += 1;\n    }\n    if (acc.collect) acc.out.push(g.content, " ");\n    return g.end;\n  }\n  handleTexOrPdf(nameEnd, end, acc, ctx) {\n    const p = this.skipSpaces(nameEnd, end);\n    const g1 = this.readGroup(p, end);\n    if (!g1) return p;\n    const q = this.skipSpaces(g1.end, end);\n    const g2 = this.readGroup(q, end);\n    this.scanRange(g1.start, g1.contentEnd, acc, ctx);\n    return g2 ? g2.end : g1.end;\n  }\n  handleInclude(nameEnd, end) {\n    const p = this.skipSpaces(nameEnd, end);\n    let raw;\n    let after;\n    if (this.text[p] === "{") {\n      const g = this.readGroup(p, end);\n      if (!g) return p;\n      raw = g.content;\n      after = g.end;\n    } else {\n      let q = p;\n      while (q < end && !/[\\s{}\\\\%#]/.test(this.text[q])) q++;\n      if (q === p) {\n        this.addNotice("Skipped an ambiguous include.");\n        return p;\n      }\n      raw = this.text.slice(p, q);\n      after = q;\n    }\n    raw = raw.trim();\n    if (raw === "" || /[\\\\{}%#\\n\\r]/.test(raw)) {\n      this.addNotice(`Skipped a dynamic include.`);\n      return after;\n    }\n    this.flushChunk();\n    this.pushEvent({ kind: "include", path: raw });\n    return after;\n  }\n  handleCitation(name, nameEnd, end, acc, ctx) {\n    if (!ctx.skipProse) {\n      this.endToken(acc);\n      this.cur.words.citations.en += 1;\n    }\n    let p = this.skipStar(nameEnd, end);\n    p = this.skipOptGroups(p, end, 3);\n    const maxMandatory = CITATION_RANGE_NAMES.has(name) ? 2 : 1;\n    let m = 0;\n    while (m < maxMandatory) {\n      const sp = this.skipSpaces(p, end);\n      if (this.text[sp] !== "{") break;\n      const g = this.readGroup(sp, end);\n      if (!g) break;\n      p = g.end;\n      m++;\n    }\n    return p;\n  }\n  skipToSemicolon(p, end) {\n    return skipToSemicolon(this.text, p, end);\n  }\n  skipTikz(p, end) {\n    let q = this.skipStar(p, end);\n    q = this.skipImmediateOpt(q, end, 1);\n    if (this.text[q] === "{") {\n      const g = this.readGroup(q, end);\n      if (g) return g.end;\n    }\n    return this.skipToSemicolon(q, end);\n  }\n  skipRuleArg(p, end) {\n    return skipRuleArg(this.text, p, end);\n  }\n  handleVerb(nameEnd, end) {\n    return skipVerb(this.text, nameEnd, end);\n  }\n  handleLstInline(nameEnd, end) {\n    return skipLstInline(this.text, nameEnd, end);\n  }\n  skipIfFalse(p, end) {\n    return skipIfFalse(this.text, p, end);\n  }\n  skipLet(p, end) {\n    return skipLet(this.text, p, end);\n  }\n  skipDef(p, end) {\n    return skipDef(this.text, p, end);\n  }\n  skipDefinition(p, end, maxMandatory) {\n    return skipDefinition(this.text, p, end, maxMandatory);\n  }\n  // ---------------------------------------------------------------------------\n  // Environments\n  // ---------------------------------------------------------------------------\n  handleBegin(pos, end, acc, ctx) {\n    const info = this.parseEnvName(pos, end);\n    if (!info) return pos;\n    const env = info.name;\n    const after = info.after;\n    if (env === "document") {\n      const found2 = this.findMatchingEnd(after, end, env);\n      if (!found2) {\n        this.addNotice("document environment is not closed.");\n        return end;\n      }\n      this.scanRange(after, found2.start, acc, ctx);\n      return found2.end;\n    }\n    if (env === "abstract") {\n      this.endToken(acc);\n      return this.runEnv(after, end, env, "abstract", ctx);\n    }\n    if (env === "thebibliography") {\n      this.endToken(acc);\n      const inner2 = this.skipEnvArgs(env, after, end);\n      return this.runEnv(inner2, end, env, "references", ctx);\n    }\n    if (FIGURE_ENVS.has(env)) {\n      if (!ctx.skipProse) this.cur.figures += 1;\n      this.endToken(acc);\n      const inner2 = this.skipEnvArgs(env, after, end);\n      return this.runEnv(inner2, end, env, "body", { ...ctx, skipProse: true });\n    }\n    if (TABLE_LIKE_ENVS.has(env)) {\n      if (!ctx.skipProse && acc.category !== "tables") this.cur.tables += 1;\n      this.endToken(acc);\n      const inner2 = this.skipEnvArgs(env, after, end);\n      return this.runEnv(inner2, end, env, "tables", ctx);\n    }\n    if (env === "math") {\n      if (!ctx.skipProse) {\n        this.endToken(acc);\n        this.cur.words.math.en += 1;\n        this.cur.inlineMath += 1;\n      }\n      const found2 = this.findMatchingEnd(after, end, env);\n      return found2 ? found2.end : end;\n    }\n    if (DISPLAY_MATH_ENVS.has(env)) {\n      if (!ctx.skipProse) {\n        this.endToken(acc);\n        this.cur.words.math.en += 1;\n        this.cur.displayMath += 1;\n      }\n      const found2 = this.findMatchingEnd(after, end, env);\n      return found2 ? found2.end : end;\n    }\n    if (DRAWING_ENVS.has(env)) {\n      this.endToken(acc);\n      const found2 = this.findMatchingEnd(after, end, env);\n      if (!found2) {\n        this.addNotice(`${env} environment is not closed.`);\n        return end;\n      }\n      return found2.end;\n    }\n    if (VERBATIM_ENVS.has(env)) {\n      this.endToken(acc);\n      const found2 = this.findLiteralEnd(after, end, env);\n      if (!found2) {\n        this.addNotice(`${env} environment is not closed.`);\n        return end;\n      }\n      return found2.end;\n    }\n    const inner = this.skipEnvArgs(env, after, end);\n    const found = this.findMatchingEnd(inner, end, env);\n    if (!found) {\n      this.addNotice(`${env} environment is not closed.`);\n      this.scanRange(inner, end, acc, ctx);\n      return end;\n    }\n    this.scanRange(inner, found.start, acc, ctx);\n    return found.end;\n  }\n  runEnv(after, end, env, category, ctx) {\n    const found = this.findMatchingEnd(after, end, env);\n    if (!found) {\n      this.addNotice(`${env} environment is not closed.`);\n      this.scanWithAcc(after, end, category, ctx, false);\n      return end;\n    }\n    this.scanWithAcc(after, found.start, category, ctx, false);\n    return found.end;\n  }\n  handleEnd(pos, end, acc) {\n    const info = this.parseEnvName(pos, end);\n    if (!info) return pos;\n    if (info.name === "document") return end;\n    this.endToken(acc);\n    return info.after;\n  }\n  skipEnvArgs(env, p, end) {\n    let q = p;\n    if (ENV_OPT1.has(env)) q = this.skipImmediateOpt(q, end, 1);\n    const mandatory = ENV_MANDATORY[env];\n    if (mandatory) q = this.skipMandatory(q, end, mandatory);\n    return q;\n  }\n  findMatchingEnd(from, limit, env) {\n    return findMatchingEnd(this.text, from, limit, env);\n  }\n  findLiteralEnd(from, limit, env) {\n    return findLiteralEnd(this.text, from, limit, env);\n  }\n  findBeginDocument() {\n    return findBeginDocument(this.text);\n  }\n};\nfunction parseWordEvents(text, options = {}) {\n  return new WordParser(text, options).parse();\n}\n\n// packages/core/src/word-count.ts\nvar MAX_FILES = 256;\nvar MAX_BYTES = 12 * 1024 * 1024;\nvar MAX_SECTIONS = 180;\nasync function readBibliography(state, session) {\n  if (!state.mainFile || !state.pdf || state.pdf.stale || state.compile.running || state.pdf.mainFile !== state.mainFile || state.pdf.engine !== state.config.engine)\n    return null;\n  const name = path6.parse(state.mainFile).name + ".bbl";\n  const target = path6.join(session.buildDirFor(state.mainFile, state.config.engine), name);\n  try {\n    if (await fs5.realpath(target) !== target) return null;\n    const stat4 = await fs5.lstat(target);\n    if (!stat4.isFile() || stat4.size > 2 * 1024 * 1024) return null;\n    const text = await fs5.readFile(target, "utf8");\n    if (!/\\\\begin\\s*\\{thebibliography\\}/.test(text)) return null;\n    const stats = emptyStats();\n    for (const event of parseWordEvents(text, { bibliography: true })) {\n      if (event.kind === "stats") addStats(stats, event.stats);\n    }\n    return stats;\n  } catch {\n    return null;\n  }\n}\nfunction append(target, part, appendix) {\n  const before = { ...target.words.body };\n  addStats(target, part);\n  if (appendix) {\n    target.words.appendix.en += part.words.body.en;\n    target.words.appendix.zh += part.words.body.zh;\n    target.words.body = before;\n  }\n}\nvar ProjectWordCounter = class {\n  constructor(session) {\n    this.session = session;\n  }\n  parsed = /* @__PURE__ */ new Map();\n  async count(file, refresh = false) {\n    const state = this.session.getState();\n    const root = file ?? state.mainFile;\n    const allowed = new Set(state.sourceFiles);\n    if (!root || !root.toLowerCase().endsWith(".tex") || !allowed.has(root)) {\n      throw new Error(file ? "Open a source file in TeXPane." : "Select a main document.");\n    }\n    const report = { stats: emptyStats(), sections: [], notices: [] };\n    const notices = /* @__PURE__ */ new Set();\n    const active = /* @__PURE__ */ new Set();\n    let bytes = 0;\n    let visited = 0;\n    let appendix = false;\n    let bibliography = false;\n    let section;\n    const visit = async (rel) => {\n      if (active.has(rel)) {\n        notices.add("Skipped a circular include.");\n        return;\n      }\n      if (active.size >= 48 || ++visited > MAX_FILES || bytes > MAX_BYTES) {\n        notices.add("Document limit reached. Counts are partial.");\n        return;\n      }\n      const source = await this.session.readFile(rel);\n      bytes += source.size;\n      if (bytes > MAX_BYTES) {\n        notices.add("Document limit reached. Counts are partial.");\n        return;\n      }\n      let cache = this.parsed.get(rel);\n      if (refresh || cache?.hash !== source.hash) {\n        cache = { hash: source.hash, events: parseWordEvents(source.content) };\n        if (this.parsed.size >= MAX_FILES) this.parsed.clear();\n        this.parsed.set(rel, cache);\n      }\n      active.add(rel);\n      for (const event of cache.events) {\n        if (event.kind === "include") {\n          if (file) continue;\n          const child = resolveTexInclude(rel, event.path, (candidate) => allowed.has(candidate));\n          if (!child) {\n            notices.add("Skipped unreadable includes.");\n            continue;\n          }\n          try {\n            await visit(child);\n          } catch {\n            notices.add("Skipped unreadable includes.");\n          }\n        } else if (event.kind === "heading") {\n          section = void 0;\n          if (report.sections.length < MAX_SECTIONS) {\n            section = emptyStats();\n            report.sections.push({\n              file: rel,\n              line: event.line,\n              title: event.title.slice(0, 180),\n              stats: section\n            });\n          } else notices.add("Showing the first 180 sections. Totals include all sections.");\n        } else if (event.kind === "stats") {\n          append(report.stats, event.stats, appendix);\n          if (section) append(section, event.stats, appendix);\n        } else if (event.kind === "appendix") appendix = true;\n        else if (event.kind === "bibliography") bibliography = true;\n        else if (event.kind === "notice") notices.add(event.message);\n      }\n      active.delete(rel);\n    };\n    await visit(root);\n    if (!file && bibliography && !report.stats.words.references.en && !report.stats.words.references.zh) {\n      report.usesBibliography = true;\n      const bib = await readBibliography(state, this.session);\n      if (bib) addStats(report.stats, bib);\n      else notices.add("External references need an up-to-date BibTeX build.");\n    }\n    report.notices = [...notices].slice(0, 5);\n    return report;\n  }\n};\n\n// packages/core/package.json\nvar version = "0.2.2";\n\n// packages/core/src/project-session.ts\nimport { EventEmitter as EventEmitter2 } from "node:events";\nimport fsSync3 from "node:fs";\nimport fs7 from "node:fs/promises";\nimport path9 from "node:path";\n\n// node_modules/chokidar/esm/index.js\nimport { stat as statcb } from "fs";\nimport { stat as stat3, readdir as readdir2 } from "fs/promises";\nimport { EventEmitter } from "events";\nimport * as sysPath2 from "path";\n\n// node_modules/readdirp/esm/index.js\nimport { stat, lstat, readdir, realpath } from "node:fs/promises";\nimport { Readable } from "node:stream";\nimport { resolve as presolve, relative as prelative, join as pjoin, sep as psep } from "node:path";\nvar EntryTypes = {\n  FILE_TYPE: "files",\n  DIR_TYPE: "directories",\n  FILE_DIR_TYPE: "files_directories",\n  EVERYTHING_TYPE: "all"\n};\nvar defaultOptions = {\n  root: ".",\n  fileFilter: (_entryInfo) => true,\n  directoryFilter: (_entryInfo) => true,\n  type: EntryTypes.FILE_TYPE,\n  lstat: false,\n  depth: 2147483648,\n  alwaysStat: false,\n  highWaterMark: 4096\n};\nObject.freeze(defaultOptions);\nvar RECURSIVE_ERROR_CODE = "READDIRP_RECURSIVE_ERROR";\nvar NORMAL_FLOW_ERRORS = /* @__PURE__ */ new Set(["ENOENT", "EPERM", "EACCES", "ELOOP", RECURSIVE_ERROR_CODE]);\nvar ALL_TYPES = [\n  EntryTypes.DIR_TYPE,\n  EntryTypes.EVERYTHING_TYPE,\n  EntryTypes.FILE_DIR_TYPE,\n  EntryTypes.FILE_TYPE\n];\nvar DIR_TYPES = /* @__PURE__ */ new Set([\n  EntryTypes.DIR_TYPE,\n  EntryTypes.EVERYTHING_TYPE,\n  EntryTypes.FILE_DIR_TYPE\n]);\nvar FILE_TYPES = /* @__PURE__ */ new Set([\n  EntryTypes.EVERYTHING_TYPE,\n  EntryTypes.FILE_DIR_TYPE,\n  EntryTypes.FILE_TYPE\n]);\nvar isNormalFlowError = (error) => NORMAL_FLOW_ERRORS.has(error.code);\nvar wantBigintFsStats = process.platform === "win32";\nvar emptyFn = (_entryInfo) => true;\nvar normalizeFilter = (filter) => {\n  if (filter === void 0)\n    return emptyFn;\n  if (typeof filter === "function")\n    return filter;\n  if (typeof filter === "string") {\n    const fl = filter.trim();\n    return (entry) => entry.basename === fl;\n  }\n  if (Array.isArray(filter)) {\n    const trItems = filter.map((item) => item.trim());\n    return (entry) => trItems.some((f) => entry.basename === f);\n  }\n  return emptyFn;\n};\nvar ReaddirpStream = class extends Readable {\n  constructor(options = {}) {\n    super({\n      objectMode: true,\n      autoDestroy: true,\n      highWaterMark: options.highWaterMark\n    });\n    const opts = { ...defaultOptions, ...options };\n    const { root, type } = opts;\n    this._fileFilter = normalizeFilter(opts.fileFilter);\n    this._directoryFilter = normalizeFilter(opts.directoryFilter);\n    const statMethod = opts.lstat ? lstat : stat;\n    if (wantBigintFsStats) {\n      this._stat = (path13) => statMethod(path13, { bigint: true });\n    } else {\n      this._stat = statMethod;\n    }\n    this._maxDepth = opts.depth ?? defaultOptions.depth;\n    this._wantsDir = type ? DIR_TYPES.has(type) : false;\n    this._wantsFile = type ? FILE_TYPES.has(type) : false;\n    this._wantsEverything = type === EntryTypes.EVERYTHING_TYPE;\n    this._root = presolve(root);\n    this._isDirent = !opts.alwaysStat;\n    this._statsProp = this._isDirent ? "dirent" : "stats";\n    this._rdOptions = { encoding: "utf8", withFileTypes: this._isDirent };\n    this.parents = [this._exploreDir(root, 1)];\n    this.reading = false;\n    this.parent = void 0;\n  }\n  async _read(batch) {\n    if (this.reading)\n      return;\n    this.reading = true;\n    try {\n      while (!this.destroyed && batch > 0) {\n        const par = this.parent;\n        const fil = par && par.files;\n        if (fil && fil.length > 0) {\n          const { path: path13, depth } = par;\n          const slice = fil.splice(0, batch).map((dirent) => this._formatEntry(dirent, path13));\n          const awaited = await Promise.all(slice);\n          for (const entry of awaited) {\n            if (!entry)\n              continue;\n            if (this.destroyed)\n              return;\n            const entryType = await this._getEntryType(entry);\n            if (entryType === "directory" && this._directoryFilter(entry)) {\n              if (depth <= this._maxDepth) {\n                this.parents.push(this._exploreDir(entry.fullPath, depth + 1));\n              }\n              if (this._wantsDir) {\n                this.push(entry);\n                batch--;\n              }\n            } else if ((entryType === "file" || this._includeAsFile(entry)) && this._fileFilter(entry)) {\n              if (this._wantsFile) {\n                this.push(entry);\n                batch--;\n              }\n            }\n          }\n        } else {\n          const parent = this.parents.pop();\n          if (!parent) {\n            this.push(null);\n            break;\n          }\n          this.parent = await parent;\n          if (this.destroyed)\n            return;\n        }\n      }\n    } catch (error) {\n      this.destroy(error);\n    } finally {\n      this.reading = false;\n    }\n  }\n  async _exploreDir(path13, depth) {\n    let files;\n    try {\n      files = await readdir(path13, this._rdOptions);\n    } catch (error) {\n      this._onError(error);\n    }\n    return { files, depth, path: path13 };\n  }\n  async _formatEntry(dirent, path13) {\n    let entry;\n    const basename3 = this._isDirent ? dirent.name : dirent;\n    try {\n      const fullPath = presolve(pjoin(path13, basename3));\n      entry = { path: prelative(this._root, fullPath), fullPath, basename: basename3 };\n      entry[this._statsProp] = this._isDirent ? dirent : await this._stat(fullPath);\n    } catch (err) {\n      this._onError(err);\n      return;\n    }\n    return entry;\n  }\n  _onError(err) {\n    if (isNormalFlowError(err) && !this.destroyed) {\n      this.emit("warn", err);\n    } else {\n      this.destroy(err);\n    }\n  }\n  async _getEntryType(entry) {\n    if (!entry && this._statsProp in entry) {\n      return "";\n    }\n    const stats = entry[this._statsProp];\n    if (stats.isFile())\n      return "file";\n    if (stats.isDirectory())\n      return "directory";\n    if (stats && stats.isSymbolicLink()) {\n      const full = entry.fullPath;\n      try {\n        const entryRealPath = await realpath(full);\n        const entryRealPathStats = await lstat(entryRealPath);\n        if (entryRealPathStats.isFile()) {\n          return "file";\n        }\n        if (entryRealPathStats.isDirectory()) {\n          const len = entryRealPath.length;\n          if (full.startsWith(entryRealPath) && full.substr(len, 1) === psep) {\n            const recursiveError = new Error(`Circular symlink detected: "${full}" points to "${entryRealPath}"`);\n            recursiveError.code = RECURSIVE_ERROR_CODE;\n            return this._onError(recursiveError);\n          }\n          return "directory";\n        }\n      } catch (error) {\n        this._onError(error);\n        return "";\n      }\n    }\n  }\n  _includeAsFile(entry) {\n    const stats = entry && entry[this._statsProp];\n    return stats && this._wantsEverything && !stats.isDirectory();\n  }\n};\nfunction readdirp(root, options = {}) {\n  let type = options.entryType || options.type;\n  if (type === "both")\n    type = EntryTypes.FILE_DIR_TYPE;\n  if (type)\n    options.type = type;\n  if (!root) {\n    throw new Error("readdirp: root argument is required. Usage: readdirp(root, options)");\n  } else if (typeof root !== "string") {\n    throw new TypeError("readdirp: root argument must be a string. Usage: readdirp(root, options)");\n  } else if (type && !ALL_TYPES.includes(type)) {\n    throw new Error(`readdirp: Invalid type passed. Use one of ${ALL_TYPES.join(", ")}`);\n  }\n  options.root = root;\n  return new ReaddirpStream(options);\n}\n\n// node_modules/chokidar/esm/handler.js\nimport { watchFile, unwatchFile, watch as fs_watch } from "fs";\nimport { open, stat as stat2, lstat as lstat2, realpath as fsrealpath } from "fs/promises";\nimport * as sysPath from "path";\nimport { type as osType } from "os";\nvar STR_DATA = "data";\nvar STR_END = "end";\nvar STR_CLOSE = "close";\nvar EMPTY_FN = () => {\n};\nvar pl = process.platform;\nvar isWindows = pl === "win32";\nvar isMacos = pl === "darwin";\nvar isLinux = pl === "linux";\nvar isFreeBSD = pl === "freebsd";\nvar isIBMi = osType() === "OS400";\nvar EVENTS = {\n  ALL: "all",\n  READY: "ready",\n  ADD: "add",\n  CHANGE: "change",\n  ADD_DIR: "addDir",\n  UNLINK: "unlink",\n  UNLINK_DIR: "unlinkDir",\n  RAW: "raw",\n  ERROR: "error"\n};\nvar EV = EVENTS;\nvar THROTTLE_MODE_WATCH = "watch";\nvar statMethods = { lstat: lstat2, stat: stat2 };\nvar KEY_LISTENERS = "listeners";\nvar KEY_ERR = "errHandlers";\nvar KEY_RAW = "rawEmitters";\nvar HANDLER_KEYS = [KEY_LISTENERS, KEY_ERR, KEY_RAW];\nvar binaryExtensions = /* @__PURE__ */ new Set([\n  "3dm",\n  "3ds",\n  "3g2",\n  "3gp",\n  "7z",\n  "a",\n  "aac",\n  "adp",\n  "afdesign",\n  "afphoto",\n  "afpub",\n  "ai",\n  "aif",\n  "aiff",\n  "alz",\n  "ape",\n  "apk",\n  "appimage",\n  "ar",\n  "arj",\n  "asf",\n  "au",\n  "avi",\n  "bak",\n  "baml",\n  "bh",\n  "bin",\n  "bk",\n  "bmp",\n  "btif",\n  "bz2",\n  "bzip2",\n  "cab",\n  "caf",\n  "cgm",\n  "class",\n  "cmx",\n  "cpio",\n  "cr2",\n  "cur",\n  "dat",\n  "dcm",\n  "deb",\n  "dex",\n  "djvu",\n  "dll",\n  "dmg",\n  "dng",\n  "doc",\n  "docm",\n  "docx",\n  "dot",\n  "dotm",\n  "dra",\n  "DS_Store",\n  "dsk",\n  "dts",\n  "dtshd",\n  "dvb",\n  "dwg",\n  "dxf",\n  "ecelp4800",\n  "ecelp7470",\n  "ecelp9600",\n  "egg",\n  "eol",\n  "eot",\n  "epub",\n  "exe",\n  "f4v",\n  "fbs",\n  "fh",\n  "fla",\n  "flac",\n  "flatpak",\n  "fli",\n  "flv",\n  "fpx",\n  "fst",\n  "fvt",\n  "g3",\n  "gh",\n  "gif",\n  "graffle",\n  "gz",\n  "gzip",\n  "h261",\n  "h263",\n  "h264",\n  "icns",\n  "ico",\n  "ief",\n  "img",\n  "ipa",\n  "iso",\n  "jar",\n  "jpeg",\n  "jpg",\n  "jpgv",\n  "jpm",\n  "jxr",\n  "key",\n  "ktx",\n  "lha",\n  "lib",\n  "lvp",\n  "lz",\n  "lzh",\n  "lzma",\n  "lzo",\n  "m3u",\n  "m4a",\n  "m4v",\n  "mar",\n  "mdi",\n  "mht",\n  "mid",\n  "midi",\n  "mj2",\n  "mka",\n  "mkv",\n  "mmr",\n  "mng",\n  "mobi",\n  "mov",\n  "movie",\n  "mp3",\n  "mp4",\n  "mp4a",\n  "mpeg",\n  "mpg",\n  "mpga",\n  "mxu",\n  "nef",\n  "npx",\n  "numbers",\n  "nupkg",\n  "o",\n  "odp",\n  "ods",\n  "odt",\n  "oga",\n  "ogg",\n  "ogv",\n  "otf",\n  "ott",\n  "pages",\n  "pbm",\n  "pcx",\n  "pdb",\n  "pdf",\n  "pea",\n  "pgm",\n  "pic",\n  "png",\n  "pnm",\n  "pot",\n  "potm",\n  "potx",\n  "ppa",\n  "ppam",\n  "ppm",\n  "pps",\n  "ppsm",\n  "ppsx",\n  "ppt",\n  "pptm",\n  "pptx",\n  "psd",\n  "pya",\n  "pyc",\n  "pyo",\n  "pyv",\n  "qt",\n  "rar",\n  "ras",\n  "raw",\n  "resources",\n  "rgb",\n  "rip",\n  "rlc",\n  "rmf",\n  "rmvb",\n  "rpm",\n  "rtf",\n  "rz",\n  "s3m",\n  "s7z",\n  "scpt",\n  "sgi",\n  "shar",\n  "snap",\n  "sil",\n  "sketch",\n  "slk",\n  "smv",\n  "snk",\n  "so",\n  "stl",\n  "suo",\n  "sub",\n  "swf",\n  "tar",\n  "tbz",\n  "tbz2",\n  "tga",\n  "tgz",\n  "thmx",\n  "tif",\n  "tiff",\n  "tlz",\n  "ttc",\n  "ttf",\n  "txz",\n  "udf",\n  "uvh",\n  "uvi",\n  "uvm",\n  "uvp",\n  "uvs",\n  "uvu",\n  "viv",\n  "vob",\n  "war",\n  "wav",\n  "wax",\n  "wbmp",\n  "wdp",\n  "weba",\n  "webm",\n  "webp",\n  "whl",\n  "wim",\n  "wm",\n  "wma",\n  "wmv",\n  "wmx",\n  "woff",\n  "woff2",\n  "wrm",\n  "wvx",\n  "xbm",\n  "xif",\n  "xla",\n  "xlam",\n  "xls",\n  "xlsb",\n  "xlsm",\n  "xlsx",\n  "xlt",\n  "xltm",\n  "xltx",\n  "xm",\n  "xmind",\n  "xpi",\n  "xpm",\n  "xwd",\n  "xz",\n  "z",\n  "zip",\n  "zipx"\n]);\nvar isBinaryPath = (filePath) => binaryExtensions.has(sysPath.extname(filePath).slice(1).toLowerCase());\nvar foreach = (val, fn) => {\n  if (val instanceof Set) {\n    val.forEach(fn);\n  } else {\n    fn(val);\n  }\n};\nvar addAndConvert = (main2, prop, item) => {\n  let container = main2[prop];\n  if (!(container instanceof Set)) {\n    main2[prop] = container = /* @__PURE__ */ new Set([container]);\n  }\n  container.add(item);\n};\nvar clearItem = (cont) => (key) => {\n  const set = cont[key];\n  if (set instanceof Set) {\n    set.clear();\n  } else {\n    delete cont[key];\n  }\n};\nvar delFromSet = (main2, prop, item) => {\n  const container = main2[prop];\n  if (container instanceof Set) {\n    container.delete(item);\n  } else if (container === item) {\n    delete main2[prop];\n  }\n};\nvar isEmptySet = (val) => val instanceof Set ? val.size === 0 : !val;\nvar FsWatchInstances = /* @__PURE__ */ new Map();\nfunction createFsWatchInstance(path13, options, listener, errHandler, emitRaw) {\n  const handleEvent = (rawEvent, evPath) => {\n    listener(path13);\n    emitRaw(rawEvent, evPath, { watchedPath: path13 });\n    if (evPath && path13 !== evPath) {\n      fsWatchBroadcast(sysPath.resolve(path13, evPath), KEY_LISTENERS, sysPath.join(path13, evPath));\n    }\n  };\n  try {\n    return fs_watch(path13, {\n      persistent: options.persistent\n    }, handleEvent);\n  } catch (error) {\n    errHandler(error);\n    return void 0;\n  }\n}\nvar fsWatchBroadcast = (fullPath, listenerType, val1, val2, val3) => {\n  const cont = FsWatchInstances.get(fullPath);\n  if (!cont)\n    return;\n  foreach(cont[listenerType], (listener) => {\n    listener(val1, val2, val3);\n  });\n};\nvar setFsWatchListener = (path13, fullPath, options, handlers) => {\n  const { listener, errHandler, rawEmitter } = handlers;\n  let cont = FsWatchInstances.get(fullPath);\n  let watcher;\n  if (!options.persistent) {\n    watcher = createFsWatchInstance(path13, options, listener, errHandler, rawEmitter);\n    if (!watcher)\n      return;\n    return watcher.close.bind(watcher);\n  }\n  if (cont) {\n    addAndConvert(cont, KEY_LISTENERS, listener);\n    addAndConvert(cont, KEY_ERR, errHandler);\n    addAndConvert(cont, KEY_RAW, rawEmitter);\n  } else {\n    watcher = createFsWatchInstance(\n      path13,\n      options,\n      fsWatchBroadcast.bind(null, fullPath, KEY_LISTENERS),\n      errHandler,\n      // no need to use broadcast here\n      fsWatchBroadcast.bind(null, fullPath, KEY_RAW)\n    );\n    if (!watcher)\n      return;\n    watcher.on(EV.ERROR, async (error) => {\n      const broadcastErr = fsWatchBroadcast.bind(null, fullPath, KEY_ERR);\n      if (cont)\n        cont.watcherUnusable = true;\n      if (isWindows && error.code === "EPERM") {\n        try {\n          const fd = await open(path13, "r");\n          await fd.close();\n          broadcastErr(error);\n        } catch (err) {\n        }\n      } else {\n        broadcastErr(error);\n      }\n    });\n    cont = {\n      listeners: listener,\n      errHandlers: errHandler,\n      rawEmitters: rawEmitter,\n      watcher\n    };\n    FsWatchInstances.set(fullPath, cont);\n  }\n  return () => {\n    delFromSet(cont, KEY_LISTENERS, listener);\n    delFromSet(cont, KEY_ERR, errHandler);\n    delFromSet(cont, KEY_RAW, rawEmitter);\n    if (isEmptySet(cont.listeners)) {\n      cont.watcher.close();\n      FsWatchInstances.delete(fullPath);\n      HANDLER_KEYS.forEach(clearItem(cont));\n      cont.watcher = void 0;\n      Object.freeze(cont);\n    }\n  };\n};\nvar FsWatchFileInstances = /* @__PURE__ */ new Map();\nvar setFsWatchFileListener = (path13, fullPath, options, handlers) => {\n  const { listener, rawEmitter } = handlers;\n  let cont = FsWatchFileInstances.get(fullPath);\n  const copts = cont && cont.options;\n  if (copts && (copts.persistent < options.persistent || copts.interval > options.interval)) {\n    unwatchFile(fullPath);\n    cont = void 0;\n  }\n  if (cont) {\n    addAndConvert(cont, KEY_LISTENERS, listener);\n    addAndConvert(cont, KEY_RAW, rawEmitter);\n  } else {\n    cont = {\n      listeners: listener,\n      rawEmitters: rawEmitter,\n      options,\n      watcher: watchFile(fullPath, options, (curr, prev) => {\n        foreach(cont.rawEmitters, (rawEmitter2) => {\n          rawEmitter2(EV.CHANGE, fullPath, { curr, prev });\n        });\n        const currmtime = curr.mtimeMs;\n        if (curr.size !== prev.size || currmtime > prev.mtimeMs || currmtime === 0) {\n          foreach(cont.listeners, (listener2) => listener2(path13, curr));\n        }\n      })\n    };\n    FsWatchFileInstances.set(fullPath, cont);\n  }\n  return () => {\n    delFromSet(cont, KEY_LISTENERS, listener);\n    delFromSet(cont, KEY_RAW, rawEmitter);\n    if (isEmptySet(cont.listeners)) {\n      FsWatchFileInstances.delete(fullPath);\n      unwatchFile(fullPath);\n      cont.options = cont.watcher = void 0;\n      Object.freeze(cont);\n    }\n  };\n};\nvar NodeFsHandler = class {\n  constructor(fsW) {\n    this.fsw = fsW;\n    this._boundHandleError = (error) => fsW._handleError(error);\n  }\n  /**\n   * Watch file for changes with fs_watchFile or fs_watch.\n   * @param path to file or dir\n   * @param listener on fs change\n   * @returns closer for the watcher instance\n   */\n  _watchWithNodeFs(path13, listener) {\n    const opts = this.fsw.options;\n    const directory = sysPath.dirname(path13);\n    const basename3 = sysPath.basename(path13);\n    const parent = this.fsw._getWatchedDir(directory);\n    parent.add(basename3);\n    const absolutePath = sysPath.resolve(path13);\n    const options = {\n      persistent: opts.persistent\n    };\n    if (!listener)\n      listener = EMPTY_FN;\n    let closer;\n    if (opts.usePolling) {\n      const enableBin = opts.interval !== opts.binaryInterval;\n      options.interval = enableBin && isBinaryPath(basename3) ? opts.binaryInterval : opts.interval;\n      closer = setFsWatchFileListener(path13, absolutePath, options, {\n        listener,\n        rawEmitter: this.fsw._emitRaw\n      });\n    } else {\n      closer = setFsWatchListener(path13, absolutePath, options, {\n        listener,\n        errHandler: this._boundHandleError,\n        rawEmitter: this.fsw._emitRaw\n      });\n    }\n    return closer;\n  }\n  /**\n   * Watch a file and emit add event if warranted.\n   * @returns closer for the watcher instance\n   */\n  _handleFile(file, stats, initialAdd) {\n    if (this.fsw.closed) {\n      return;\n    }\n    const dirname3 = sysPath.dirname(file);\n    const basename3 = sysPath.basename(file);\n    const parent = this.fsw._getWatchedDir(dirname3);\n    let prevStats = stats;\n    if (parent.has(basename3))\n      return;\n    const listener = async (path13, newStats) => {\n      if (!this.fsw._throttle(THROTTLE_MODE_WATCH, file, 5))\n        return;\n      if (!newStats || newStats.mtimeMs === 0) {\n        try {\n          const newStats2 = await stat2(file);\n          if (this.fsw.closed)\n            return;\n          const at = newStats2.atimeMs;\n          const mt = newStats2.mtimeMs;\n          if (!at || at <= mt || mt !== prevStats.mtimeMs) {\n            this.fsw._emit(EV.CHANGE, file, newStats2);\n          }\n          if ((isMacos || isLinux || isFreeBSD) && prevStats.ino !== newStats2.ino) {\n            this.fsw._closeFile(path13);\n            prevStats = newStats2;\n            const closer2 = this._watchWithNodeFs(file, listener);\n            if (closer2)\n              this.fsw._addPathCloser(path13, closer2);\n          } else {\n            prevStats = newStats2;\n          }\n        } catch (error) {\n          this.fsw._remove(dirname3, basename3);\n        }\n      } else if (parent.has(basename3)) {\n        const at = newStats.atimeMs;\n        const mt = newStats.mtimeMs;\n        if (!at || at <= mt || mt !== prevStats.mtimeMs) {\n          this.fsw._emit(EV.CHANGE, file, newStats);\n        }\n        prevStats = newStats;\n      }\n    };\n    const closer = this._watchWithNodeFs(file, listener);\n    if (!(initialAdd && this.fsw.options.ignoreInitial) && this.fsw._isntIgnored(file)) {\n      if (!this.fsw._throttle(EV.ADD, file, 0))\n        return;\n      this.fsw._emit(EV.ADD, file, stats);\n    }\n    return closer;\n  }\n  /**\n   * Handle symlinks encountered while reading a dir.\n   * @param entry returned by readdirp\n   * @param directory path of dir being read\n   * @param path of this item\n   * @param item basename of this item\n   * @returns true if no more processing is needed for this entry.\n   */\n  async _handleSymlink(entry, directory, path13, item) {\n    if (this.fsw.closed) {\n      return;\n    }\n    const full = entry.fullPath;\n    const dir = this.fsw._getWatchedDir(directory);\n    if (!this.fsw.options.followSymlinks) {\n      this.fsw._incrReadyCount();\n      let linkPath;\n      try {\n        linkPath = await fsrealpath(path13);\n      } catch (e) {\n        this.fsw._emitReady();\n        return true;\n      }\n      if (this.fsw.closed)\n        return;\n      if (dir.has(item)) {\n        if (this.fsw._symlinkPaths.get(full) !== linkPath) {\n          this.fsw._symlinkPaths.set(full, linkPath);\n          this.fsw._emit(EV.CHANGE, path13, entry.stats);\n        }\n      } else {\n        dir.add(item);\n        this.fsw._symlinkPaths.set(full, linkPath);\n        this.fsw._emit(EV.ADD, path13, entry.stats);\n      }\n      this.fsw._emitReady();\n      return true;\n    }\n    if (this.fsw._symlinkPaths.has(full)) {\n      return true;\n    }\n    this.fsw._symlinkPaths.set(full, true);\n  }\n  _handleRead(directory, initialAdd, wh, target, dir, depth, throttler) {\n    directory = sysPath.join(directory, "");\n    throttler = this.fsw._throttle("readdir", directory, 1e3);\n    if (!throttler)\n      return;\n    const previous = this.fsw._getWatchedDir(wh.path);\n    const current = /* @__PURE__ */ new Set();\n    let stream = this.fsw._readdirp(directory, {\n      fileFilter: (entry) => wh.filterPath(entry),\n      directoryFilter: (entry) => wh.filterDir(entry)\n    });\n    if (!stream)\n      return;\n    stream.on(STR_DATA, async (entry) => {\n      if (this.fsw.closed) {\n        stream = void 0;\n        return;\n      }\n      const item = entry.path;\n      let path13 = sysPath.join(directory, item);\n      current.add(item);\n      if (entry.stats.isSymbolicLink() && await this._handleSymlink(entry, directory, path13, item)) {\n        return;\n      }\n      if (this.fsw.closed) {\n        stream = void 0;\n        return;\n      }\n      if (item === target || !target && !previous.has(item)) {\n        this.fsw._incrReadyCount();\n        path13 = sysPath.join(dir, sysPath.relative(dir, path13));\n        this._addToNodeFs(path13, initialAdd, wh, depth + 1);\n      }\n    }).on(EV.ERROR, this._boundHandleError);\n    return new Promise((resolve3, reject) => {\n      if (!stream)\n        return reject();\n      stream.once(STR_END, () => {\n        if (this.fsw.closed) {\n          stream = void 0;\n          return;\n        }\n        const wasThrottled = throttler ? throttler.clear() : false;\n        resolve3(void 0);\n        previous.getChildren().filter((item) => {\n          return item !== directory && !current.has(item);\n        }).forEach((item) => {\n          this.fsw._remove(directory, item);\n        });\n        stream = void 0;\n        if (wasThrottled)\n          this._handleRead(directory, false, wh, target, dir, depth, throttler);\n      });\n    });\n  }\n  /**\n   * Read directory to add / remove files from `@watched` list and re-read it on change.\n   * @param dir fs path\n   * @param stats\n   * @param initialAdd\n   * @param depth relative to user-supplied path\n   * @param target child path targeted for watch\n   * @param wh Common watch helpers for this path\n   * @param realpath\n   * @returns closer for the watcher instance.\n   */\n  async _handleDir(dir, stats, initialAdd, depth, target, wh, realpath2) {\n    const parentDir = this.fsw._getWatchedDir(sysPath.dirname(dir));\n    const tracked = parentDir.has(sysPath.basename(dir));\n    if (!(initialAdd && this.fsw.options.ignoreInitial) && !target && !tracked) {\n      this.fsw._emit(EV.ADD_DIR, dir, stats);\n    }\n    parentDir.add(sysPath.basename(dir));\n    this.fsw._getWatchedDir(dir);\n    let throttler;\n    let closer;\n    const oDepth = this.fsw.options.depth;\n    if ((oDepth == null || depth <= oDepth) && !this.fsw._symlinkPaths.has(realpath2)) {\n      if (!target) {\n        await this._handleRead(dir, initialAdd, wh, target, dir, depth, throttler);\n        if (this.fsw.closed)\n          return;\n      }\n      closer = this._watchWithNodeFs(dir, (dirPath, stats2) => {\n        if (stats2 && stats2.mtimeMs === 0)\n          return;\n        this._handleRead(dirPath, false, wh, target, dir, depth, throttler);\n      });\n    }\n    return closer;\n  }\n  /**\n   * Handle added file, directory, or glob pattern.\n   * Delegates call to _handleFile / _handleDir after checks.\n   * @param path to file or ir\n   * @param initialAdd was the file added at watch instantiation?\n   * @param priorWh depth relative to user-supplied path\n   * @param depth Child path actually targeted for watch\n   * @param target Child path actually targeted for watch\n   */\n  async _addToNodeFs(path13, initialAdd, priorWh, depth, target) {\n    const ready = this.fsw._emitReady;\n    if (this.fsw._isIgnored(path13) || this.fsw.closed) {\n      ready();\n      return false;\n    }\n    const wh = this.fsw._getWatchHelpers(path13);\n    if (priorWh) {\n      wh.filterPath = (entry) => priorWh.filterPath(entry);\n      wh.filterDir = (entry) => priorWh.filterDir(entry);\n    }\n    try {\n      const stats = await statMethods[wh.statMethod](wh.watchPath);\n      if (this.fsw.closed)\n        return;\n      if (this.fsw._isIgnored(wh.watchPath, stats)) {\n        ready();\n        return false;\n      }\n      const follow = this.fsw.options.followSymlinks;\n      let closer;\n      if (stats.isDirectory()) {\n        const absPath = sysPath.resolve(path13);\n        const targetPath = follow ? await fsrealpath(path13) : path13;\n        if (this.fsw.closed)\n          return;\n        closer = await this._handleDir(wh.watchPath, stats, initialAdd, depth, target, wh, targetPath);\n        if (this.fsw.closed)\n          return;\n        if (absPath !== targetPath && targetPath !== void 0) {\n          this.fsw._symlinkPaths.set(absPath, targetPath);\n        }\n      } else if (stats.isSymbolicLink()) {\n        const targetPath = follow ? await fsrealpath(path13) : path13;\n        if (this.fsw.closed)\n          return;\n        const parent = sysPath.dirname(wh.watchPath);\n        this.fsw._getWatchedDir(parent).add(wh.watchPath);\n        this.fsw._emit(EV.ADD, wh.watchPath, stats);\n        closer = await this._handleDir(parent, stats, initialAdd, depth, path13, wh, targetPath);\n        if (this.fsw.closed)\n          return;\n        if (targetPath !== void 0) {\n          this.fsw._symlinkPaths.set(sysPath.resolve(path13), targetPath);\n        }\n      } else {\n        closer = this._handleFile(wh.watchPath, stats, initialAdd);\n      }\n      ready();\n      if (closer)\n        this.fsw._addPathCloser(path13, closer);\n      return false;\n    } catch (error) {\n      if (this.fsw._handleError(error)) {\n        ready();\n        return path13;\n      }\n    }\n  }\n};\n\n// node_modules/chokidar/esm/index.js\nvar SLASH = "/";\nvar SLASH_SLASH = "//";\nvar ONE_DOT = ".";\nvar TWO_DOTS = "..";\nvar STRING_TYPE = "string";\nvar BACK_SLASH_RE = /\\\\/g;\nvar DOUBLE_SLASH_RE = /\\/\\//;\nvar DOT_RE = /\\..*\\.(sw[px])$|~$|\\.subl.*\\.tmp/;\nvar REPLACER_RE = /^\\.[/\\\\]/;\nfunction arrify(item) {\n  return Array.isArray(item) ? item : [item];\n}\nvar isMatcherObject = (matcher) => typeof matcher === "object" && matcher !== null && !(matcher instanceof RegExp);\nfunction createPattern(matcher) {\n  if (typeof matcher === "function")\n    return matcher;\n  if (typeof matcher === "string")\n    return (string) => matcher === string;\n  if (matcher instanceof RegExp)\n    return (string) => matcher.test(string);\n  if (typeof matcher === "object" && matcher !== null) {\n    return (string) => {\n      if (matcher.path === string)\n        return true;\n      if (matcher.recursive) {\n        const relative3 = sysPath2.relative(matcher.path, string);\n        if (!relative3) {\n          return false;\n        }\n        return !relative3.startsWith("..") && !sysPath2.isAbsolute(relative3);\n      }\n      return false;\n    };\n  }\n  return () => false;\n}\nfunction normalizePath(path13) {\n  if (typeof path13 !== "string")\n    throw new Error("string expected");\n  path13 = sysPath2.normalize(path13);\n  path13 = path13.replace(/\\\\/g, "/");\n  let prepend = false;\n  if (path13.startsWith("//"))\n    prepend = true;\n  const DOUBLE_SLASH_RE2 = /\\/\\//;\n  while (path13.match(DOUBLE_SLASH_RE2))\n    path13 = path13.replace(DOUBLE_SLASH_RE2, "/");\n  if (prepend)\n    path13 = "/" + path13;\n  return path13;\n}\nfunction matchPatterns(patterns, testString, stats) {\n  const path13 = normalizePath(testString);\n  for (let index = 0; index < patterns.length; index++) {\n    const pattern = patterns[index];\n    if (pattern(path13, stats)) {\n      return true;\n    }\n  }\n  return false;\n}\nfunction anymatch(matchers, testString) {\n  if (matchers == null) {\n    throw new TypeError("anymatch: specify first argument");\n  }\n  const matchersArray = arrify(matchers);\n  const patterns = matchersArray.map((matcher) => createPattern(matcher));\n  if (testString == null) {\n    return (testString2, stats) => {\n      return matchPatterns(patterns, testString2, stats);\n    };\n  }\n  return matchPatterns(patterns, testString);\n}\nvar unifyPaths = (paths_) => {\n  const paths = arrify(paths_).flat();\n  if (!paths.every((p) => typeof p === STRING_TYPE)) {\n    throw new TypeError(`Non-string provided as watch path: ${paths}`);\n  }\n  return paths.map(normalizePathToUnix);\n};\nvar toUnix = (string) => {\n  let str = string.replace(BACK_SLASH_RE, SLASH);\n  let prepend = false;\n  if (str.startsWith(SLASH_SLASH)) {\n    prepend = true;\n  }\n  while (str.match(DOUBLE_SLASH_RE)) {\n    str = str.replace(DOUBLE_SLASH_RE, SLASH);\n  }\n  if (prepend) {\n    str = SLASH + str;\n  }\n  return str;\n};\nvar normalizePathToUnix = (path13) => toUnix(sysPath2.normalize(toUnix(path13)));\nvar normalizeIgnored = (cwd = "") => (path13) => {\n  if (typeof path13 === "string") {\n    return normalizePathToUnix(sysPath2.isAbsolute(path13) ? path13 : sysPath2.join(cwd, path13));\n  } else {\n    return path13;\n  }\n};\nvar getAbsolutePath = (path13, cwd) => {\n  if (sysPath2.isAbsolute(path13)) {\n    return path13;\n  }\n  return sysPath2.join(cwd, path13);\n};\nvar EMPTY_SET = Object.freeze(/* @__PURE__ */ new Set());\nvar DirEntry = class {\n  constructor(dir, removeWatcher) {\n    this.path = dir;\n    this._removeWatcher = removeWatcher;\n    this.items = /* @__PURE__ */ new Set();\n  }\n  add(item) {\n    const { items } = this;\n    if (!items)\n      return;\n    if (item !== ONE_DOT && item !== TWO_DOTS)\n      items.add(item);\n  }\n  async remove(item) {\n    const { items } = this;\n    if (!items)\n      return;\n    items.delete(item);\n    if (items.size > 0)\n      return;\n    const dir = this.path;\n    try {\n      await readdir2(dir);\n    } catch (err) {\n      if (this._removeWatcher) {\n        this._removeWatcher(sysPath2.dirname(dir), sysPath2.basename(dir));\n      }\n    }\n  }\n  has(item) {\n    const { items } = this;\n    if (!items)\n      return;\n    return items.has(item);\n  }\n  getChildren() {\n    const { items } = this;\n    if (!items)\n      return [];\n    return [...items.values()];\n  }\n  dispose() {\n    this.items.clear();\n    this.path = "";\n    this._removeWatcher = EMPTY_FN;\n    this.items = EMPTY_SET;\n    Object.freeze(this);\n  }\n};\nvar STAT_METHOD_F = "stat";\nvar STAT_METHOD_L = "lstat";\nvar WatchHelper = class {\n  constructor(path13, follow, fsw) {\n    this.fsw = fsw;\n    const watchPath = path13;\n    this.path = path13 = path13.replace(REPLACER_RE, "");\n    this.watchPath = watchPath;\n    this.fullWatchPath = sysPath2.resolve(watchPath);\n    this.dirParts = [];\n    this.dirParts.forEach((parts) => {\n      if (parts.length > 1)\n        parts.pop();\n    });\n    this.followSymlinks = follow;\n    this.statMethod = follow ? STAT_METHOD_F : STAT_METHOD_L;\n  }\n  entryPath(entry) {\n    return sysPath2.join(this.watchPath, sysPath2.relative(this.watchPath, entry.fullPath));\n  }\n  filterPath(entry) {\n    const { stats } = entry;\n    if (stats && stats.isSymbolicLink())\n      return this.filterDir(entry);\n    const resolvedPath = this.entryPath(entry);\n    return this.fsw._isntIgnored(resolvedPath, stats) && this.fsw._hasReadPermissions(stats);\n  }\n  filterDir(entry) {\n    return this.fsw._isntIgnored(this.entryPath(entry), entry.stats);\n  }\n};\nvar FSWatcher = class extends EventEmitter {\n  // Not indenting methods for history sake; for now.\n  constructor(_opts = {}) {\n    super();\n    this.closed = false;\n    this._closers = /* @__PURE__ */ new Map();\n    this._ignoredPaths = /* @__PURE__ */ new Set();\n    this._throttled = /* @__PURE__ */ new Map();\n    this._streams = /* @__PURE__ */ new Set();\n    this._symlinkPaths = /* @__PURE__ */ new Map();\n    this._watched = /* @__PURE__ */ new Map();\n    this._pendingWrites = /* @__PURE__ */ new Map();\n    this._pendingUnlinks = /* @__PURE__ */ new Map();\n    this._readyCount = 0;\n    this._readyEmitted = false;\n    const awf = _opts.awaitWriteFinish;\n    const DEF_AWF = { stabilityThreshold: 2e3, pollInterval: 100 };\n    const opts = {\n      // Defaults\n      persistent: true,\n      ignoreInitial: false,\n      ignorePermissionErrors: false,\n      interval: 100,\n      binaryInterval: 300,\n      followSymlinks: true,\n      usePolling: false,\n      // useAsync: false,\n      atomic: true,\n      // NOTE: overwritten later (depends on usePolling)\n      ..._opts,\n      // Change format\n      ignored: _opts.ignored ? arrify(_opts.ignored) : arrify([]),\n      awaitWriteFinish: awf === true ? DEF_AWF : typeof awf === "object" ? { ...DEF_AWF, ...awf } : false\n    };\n    if (isIBMi)\n      opts.usePolling = true;\n    if (opts.atomic === void 0)\n      opts.atomic = !opts.usePolling;\n    const envPoll = process.env.CHOKIDAR_USEPOLLING;\n    if (envPoll !== void 0) {\n      const envLower = envPoll.toLowerCase();\n      if (envLower === "false" || envLower === "0")\n        opts.usePolling = false;\n      else if (envLower === "true" || envLower === "1")\n        opts.usePolling = true;\n      else\n        opts.usePolling = !!envLower;\n    }\n    const envInterval = process.env.CHOKIDAR_INTERVAL;\n    if (envInterval)\n      opts.interval = Number.parseInt(envInterval, 10);\n    let readyCalls = 0;\n    this._emitReady = () => {\n      readyCalls++;\n      if (readyCalls >= this._readyCount) {\n        this._emitReady = EMPTY_FN;\n        this._readyEmitted = true;\n        process.nextTick(() => this.emit(EVENTS.READY));\n      }\n    };\n    this._emitRaw = (...args) => this.emit(EVENTS.RAW, ...args);\n    this._boundRemove = this._remove.bind(this);\n    this.options = opts;\n    this._nodeFsHandler = new NodeFsHandler(this);\n    Object.freeze(opts);\n  }\n  _addIgnoredPath(matcher) {\n    if (isMatcherObject(matcher)) {\n      for (const ignored of this._ignoredPaths) {\n        if (isMatcherObject(ignored) && ignored.path === matcher.path && ignored.recursive === matcher.recursive) {\n          return;\n        }\n      }\n    }\n    this._ignoredPaths.add(matcher);\n  }\n  _removeIgnoredPath(matcher) {\n    this._ignoredPaths.delete(matcher);\n    if (typeof matcher === "string") {\n      for (const ignored of this._ignoredPaths) {\n        if (isMatcherObject(ignored) && ignored.path === matcher) {\n          this._ignoredPaths.delete(ignored);\n        }\n      }\n    }\n  }\n  // Public methods\n  /**\n   * Adds paths to be watched on an existing FSWatcher instance.\n   * @param paths_ file or file list. Other arguments are unused\n   */\n  add(paths_, _origAdd, _internal) {\n    const { cwd } = this.options;\n    this.closed = false;\n    this._closePromise = void 0;\n    let paths = unifyPaths(paths_);\n    if (cwd) {\n      paths = paths.map((path13) => {\n        const absPath = getAbsolutePath(path13, cwd);\n        return absPath;\n      });\n    }\n    paths.forEach((path13) => {\n      this._removeIgnoredPath(path13);\n    });\n    this._userIgnored = void 0;\n    if (!this._readyCount)\n      this._readyCount = 0;\n    this._readyCount += paths.length;\n    Promise.all(paths.map(async (path13) => {\n      const res = await this._nodeFsHandler._addToNodeFs(path13, !_internal, void 0, 0, _origAdd);\n      if (res)\n        this._emitReady();\n      return res;\n    })).then((results) => {\n      if (this.closed)\n        return;\n      results.forEach((item) => {\n        if (item)\n          this.add(sysPath2.dirname(item), sysPath2.basename(_origAdd || item));\n      });\n    });\n    return this;\n  }\n  /**\n   * Close watchers or start ignoring events from specified paths.\n   */\n  unwatch(paths_) {\n    if (this.closed)\n      return this;\n    const paths = unifyPaths(paths_);\n    const { cwd } = this.options;\n    paths.forEach((path13) => {\n      if (!sysPath2.isAbsolute(path13) && !this._closers.has(path13)) {\n        if (cwd)\n          path13 = sysPath2.join(cwd, path13);\n        path13 = sysPath2.resolve(path13);\n      }\n      this._closePath(path13);\n      this._addIgnoredPath(path13);\n      if (this._watched.has(path13)) {\n        this._addIgnoredPath({\n          path: path13,\n          recursive: true\n        });\n      }\n      this._userIgnored = void 0;\n    });\n    return this;\n  }\n  /**\n   * Close watchers and remove all listeners from watched paths.\n   */\n  close() {\n    if (this._closePromise) {\n      return this._closePromise;\n    }\n    this.closed = true;\n    this.removeAllListeners();\n    const closers = [];\n    this._closers.forEach((closerList) => closerList.forEach((closer) => {\n      const promise = closer();\n      if (promise instanceof Promise)\n        closers.push(promise);\n    }));\n    this._streams.forEach((stream) => stream.destroy());\n    this._userIgnored = void 0;\n    this._readyCount = 0;\n    this._readyEmitted = false;\n    this._watched.forEach((dirent) => dirent.dispose());\n    this._closers.clear();\n    this._watched.clear();\n    this._streams.clear();\n    this._symlinkPaths.clear();\n    this._throttled.clear();\n    this._closePromise = closers.length ? Promise.all(closers).then(() => void 0) : Promise.resolve();\n    return this._closePromise;\n  }\n  /**\n   * Expose list of watched paths\n   * @returns for chaining\n   */\n  getWatched() {\n    const watchList = {};\n    this._watched.forEach((entry, dir) => {\n      const key = this.options.cwd ? sysPath2.relative(this.options.cwd, dir) : dir;\n      const index = key || ONE_DOT;\n      watchList[index] = entry.getChildren().sort();\n    });\n    return watchList;\n  }\n  emitWithAll(event, args) {\n    this.emit(event, ...args);\n    if (event !== EVENTS.ERROR)\n      this.emit(EVENTS.ALL, event, ...args);\n  }\n  // Common helpers\n  // --------------\n  /**\n   * Normalize and emit events.\n   * Calling _emit DOES NOT MEAN emit() would be called!\n   * @param event Type of event\n   * @param path File or directory path\n   * @param stats arguments to be passed with event\n   * @returns the error if defined, otherwise the value of the FSWatcher instance\'s `closed` flag\n   */\n  async _emit(event, path13, stats) {\n    if (this.closed)\n      return;\n    const opts = this.options;\n    if (isWindows)\n      path13 = sysPath2.normalize(path13);\n    if (opts.cwd)\n      path13 = sysPath2.relative(opts.cwd, path13);\n    const args = [path13];\n    if (stats != null)\n      args.push(stats);\n    const awf = opts.awaitWriteFinish;\n    let pw;\n    if (awf && (pw = this._pendingWrites.get(path13))) {\n      pw.lastChange = /* @__PURE__ */ new Date();\n      return this;\n    }\n    if (opts.atomic) {\n      if (event === EVENTS.UNLINK) {\n        this._pendingUnlinks.set(path13, [event, ...args]);\n        setTimeout(() => {\n          this._pendingUnlinks.forEach((entry, path14) => {\n            this.emit(...entry);\n            this.emit(EVENTS.ALL, ...entry);\n            this._pendingUnlinks.delete(path14);\n          });\n        }, typeof opts.atomic === "number" ? opts.atomic : 100);\n        return this;\n      }\n      if (event === EVENTS.ADD && this._pendingUnlinks.has(path13)) {\n        event = EVENTS.CHANGE;\n        this._pendingUnlinks.delete(path13);\n      }\n    }\n    if (awf && (event === EVENTS.ADD || event === EVENTS.CHANGE) && this._readyEmitted) {\n      const awfEmit = (err, stats2) => {\n        if (err) {\n          event = EVENTS.ERROR;\n          args[0] = err;\n          this.emitWithAll(event, args);\n        } else if (stats2) {\n          if (args.length > 1) {\n            args[1] = stats2;\n          } else {\n            args.push(stats2);\n          }\n          this.emitWithAll(event, args);\n        }\n      };\n      this._awaitWriteFinish(path13, awf.stabilityThreshold, event, awfEmit);\n      return this;\n    }\n    if (event === EVENTS.CHANGE) {\n      const isThrottled = !this._throttle(EVENTS.CHANGE, path13, 50);\n      if (isThrottled)\n        return this;\n    }\n    if (opts.alwaysStat && stats === void 0 && (event === EVENTS.ADD || event === EVENTS.ADD_DIR || event === EVENTS.CHANGE)) {\n      const fullPath = opts.cwd ? sysPath2.join(opts.cwd, path13) : path13;\n      let stats2;\n      try {\n        stats2 = await stat3(fullPath);\n      } catch (err) {\n      }\n      if (!stats2 || this.closed)\n        return;\n      args.push(stats2);\n    }\n    this.emitWithAll(event, args);\n    return this;\n  }\n  /**\n   * Common handler for errors\n   * @returns The error if defined, otherwise the value of the FSWatcher instance\'s `closed` flag\n   */\n  _handleError(error) {\n    const code = error && error.code;\n    if (error && code !== "ENOENT" && code !== "ENOTDIR" && (!this.options.ignorePermissionErrors || code !== "EPERM" && code !== "EACCES")) {\n      this.emit(EVENTS.ERROR, error);\n    }\n    return error || this.closed;\n  }\n  /**\n   * Helper utility for throttling\n   * @param actionType type being throttled\n   * @param path being acted upon\n   * @param timeout duration of time to suppress duplicate actions\n   * @returns tracking object or false if action should be suppressed\n   */\n  _throttle(actionType, path13, timeout) {\n    if (!this._throttled.has(actionType)) {\n      this._throttled.set(actionType, /* @__PURE__ */ new Map());\n    }\n    const action = this._throttled.get(actionType);\n    if (!action)\n      throw new Error("invalid throttle");\n    const actionPath = action.get(path13);\n    if (actionPath) {\n      actionPath.count++;\n      return false;\n    }\n    let timeoutObject;\n    const clear = () => {\n      const item = action.get(path13);\n      const count = item ? item.count : 0;\n      action.delete(path13);\n      clearTimeout(timeoutObject);\n      if (item)\n        clearTimeout(item.timeoutObject);\n      return count;\n    };\n    timeoutObject = setTimeout(clear, timeout);\n    const thr = { timeoutObject, clear, count: 0 };\n    action.set(path13, thr);\n    return thr;\n  }\n  _incrReadyCount() {\n    return this._readyCount++;\n  }\n  /**\n   * Awaits write operation to finish.\n   * Polls a newly created file for size variations. When files size does not change for \'threshold\' milliseconds calls callback.\n   * @param path being acted upon\n   * @param threshold Time in milliseconds a file size must be fixed before acknowledging write OP is finished\n   * @param event\n   * @param awfEmit Callback to be called when ready for event to be emitted.\n   */\n  _awaitWriteFinish(path13, threshold, event, awfEmit) {\n    const awf = this.options.awaitWriteFinish;\n    if (typeof awf !== "object")\n      return;\n    const pollInterval = awf.pollInterval;\n    let timeoutHandler;\n    let fullPath = path13;\n    if (this.options.cwd && !sysPath2.isAbsolute(path13)) {\n      fullPath = sysPath2.join(this.options.cwd, path13);\n    }\n    const now = /* @__PURE__ */ new Date();\n    const writes = this._pendingWrites;\n    function awaitWriteFinishFn(prevStat) {\n      statcb(fullPath, (err, curStat) => {\n        if (err || !writes.has(path13)) {\n          if (err && err.code !== "ENOENT")\n            awfEmit(err);\n          return;\n        }\n        const now2 = Number(/* @__PURE__ */ new Date());\n        if (prevStat && curStat.size !== prevStat.size) {\n          writes.get(path13).lastChange = now2;\n        }\n        const pw = writes.get(path13);\n        const df = now2 - pw.lastChange;\n        if (df >= threshold) {\n          writes.delete(path13);\n          awfEmit(void 0, curStat);\n        } else {\n          timeoutHandler = setTimeout(awaitWriteFinishFn, pollInterval, curStat);\n        }\n      });\n    }\n    if (!writes.has(path13)) {\n      writes.set(path13, {\n        lastChange: now,\n        cancelWait: () => {\n          writes.delete(path13);\n          clearTimeout(timeoutHandler);\n          return event;\n        }\n      });\n      timeoutHandler = setTimeout(awaitWriteFinishFn, pollInterval);\n    }\n  }\n  /**\n   * Determines whether user has asked to ignore this path.\n   */\n  _isIgnored(path13, stats) {\n    if (this.options.atomic && DOT_RE.test(path13))\n      return true;\n    if (!this._userIgnored) {\n      const { cwd } = this.options;\n      const ign = this.options.ignored;\n      const ignored = (ign || []).map(normalizeIgnored(cwd));\n      const ignoredPaths = [...this._ignoredPaths];\n      const list = [...ignoredPaths.map(normalizeIgnored(cwd)), ...ignored];\n      this._userIgnored = anymatch(list, void 0);\n    }\n    return this._userIgnored(path13, stats);\n  }\n  _isntIgnored(path13, stat4) {\n    return !this._isIgnored(path13, stat4);\n  }\n  /**\n   * Provides a set of common helpers and properties relating to symlink handling.\n   * @param path file or directory pattern being watched\n   */\n  _getWatchHelpers(path13) {\n    return new WatchHelper(path13, this.options.followSymlinks, this);\n  }\n  // Directory helpers\n  // -----------------\n  /**\n   * Provides directory tracking objects\n   * @param directory path of the directory\n   */\n  _getWatchedDir(directory) {\n    const dir = sysPath2.resolve(directory);\n    if (!this._watched.has(dir))\n      this._watched.set(dir, new DirEntry(dir, this._boundRemove));\n    return this._watched.get(dir);\n  }\n  // File helpers\n  // ------------\n  /**\n   * Check for read permissions: https://stackoverflow.com/a/11781404/1358405\n   */\n  _hasReadPermissions(stats) {\n    if (this.options.ignorePermissionErrors)\n      return true;\n    return Boolean(Number(stats.mode) & 256);\n  }\n  /**\n   * Handles emitting unlink events for\n   * files and directories, and via recursion, for\n   * files and directories within directories that are unlinked\n   * @param directory within which the following item is located\n   * @param item      base path of item/directory\n   */\n  _remove(directory, item, isDirectory) {\n    const path13 = sysPath2.join(directory, item);\n    const fullPath = sysPath2.resolve(path13);\n    isDirectory = isDirectory != null ? isDirectory : this._watched.has(path13) || this._watched.has(fullPath);\n    if (!this._throttle("remove", path13, 100))\n      return;\n    if (!isDirectory && this._watched.size === 1) {\n      this.add(directory, item, true);\n    }\n    const wp = this._getWatchedDir(path13);\n    const nestedDirectoryChildren = wp.getChildren();\n    nestedDirectoryChildren.forEach((nested) => this._remove(path13, nested));\n    const parent = this._getWatchedDir(directory);\n    const wasTracked = parent.has(item);\n    parent.remove(item);\n    if (this._symlinkPaths.has(fullPath)) {\n      this._symlinkPaths.delete(fullPath);\n    }\n    let relPath = path13;\n    if (this.options.cwd)\n      relPath = sysPath2.relative(this.options.cwd, path13);\n    if (this.options.awaitWriteFinish && this._pendingWrites.has(relPath)) {\n      const event = this._pendingWrites.get(relPath).cancelWait();\n      if (event === EVENTS.ADD)\n        return;\n    }\n    this._watched.delete(path13);\n    this._watched.delete(fullPath);\n    const eventName = isDirectory ? EVENTS.UNLINK_DIR : EVENTS.UNLINK;\n    if (wasTracked && !this._isIgnored(path13))\n      this._emit(eventName, path13);\n    this._closePath(path13);\n  }\n  /**\n   * Closes all watchers for a path\n   */\n  _closePath(path13) {\n    this._closeFile(path13);\n    const dir = sysPath2.dirname(path13);\n    this._getWatchedDir(dir).remove(sysPath2.basename(path13));\n  }\n  /**\n   * Closes only file-specific watchers\n   */\n  _closeFile(path13) {\n    const closers = this._closers.get(path13);\n    if (!closers)\n      return;\n    closers.forEach((closer) => closer());\n    this._closers.delete(path13);\n  }\n  _addPathCloser(path13, closer) {\n    if (!closer)\n      return;\n    let list = this._closers.get(path13);\n    if (!list) {\n      list = [];\n      this._closers.set(path13, list);\n    }\n    list.push(closer);\n  }\n  _readdirp(root, opts) {\n    if (this.closed)\n      return;\n    const options = { type: EVENTS.ALL, alwaysStat: true, lstat: true, ...opts, depth: 0 };\n    let stream = readdirp(root, options);\n    this._streams.add(stream);\n    stream.once(STR_CLOSE, () => {\n      stream = void 0;\n    });\n    stream.once(STR_END, () => {\n      if (stream) {\n        this._streams.delete(stream);\n        stream = void 0;\n      }\n    });\n    return stream;\n  }\n};\nfunction watch(paths, options = {}) {\n  const watcher = new FSWatcher(options);\n  watcher.add(paths);\n  return watcher;\n}\nvar esm_default = { watch, FSWatcher };\n\n// packages/core/src/project-index.ts\nimport path7 from "node:path";\nvar ASSET_REFERENCE_RE = /\\\\includegraphics\\*?(?:\\s*\\[[^\\]]*\\])?\\s*\\{([^}]+)\\}/g;\nvar MAX_ASSET_REFERENCES_PER_FILE = 1024;\nfunction emptyFileMetadata() {\n  return {\n    hash: null,\n    normalizedHash: null,\n    mainScore: null,\n    title: null,\n    assets: [],\n    outline: null\n  };\n}\nfunction extractAssetReferences(sourceRel, content) {\n  const out = [];\n  const dir = path7.posix.dirname(sourceRel);\n  const baseDir = dir === "." ? "" : dir;\n  let match;\n  ASSET_REFERENCE_RE.lastIndex = 0;\n  while ((match = ASSET_REFERENCE_RE.exec(content)) !== null) {\n    if (out.length >= MAX_ASSET_REFERENCES_PER_FILE) break;\n    const raw = (match[1] ?? "").trim();\n    if (!raw || raw.length > 512 || raw.includes("\\\\") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) continue;\n    const joined = baseDir ? `${baseDir}/${raw}` : raw;\n    let rel;\n    try {\n      rel = normalizeRelativePath(joined);\n    } catch {\n      continue;\n    }\n    const candidates = hasAllowedAssetExtension(rel) ? [rel] : [".pdf", ".png", ".jpg", ".jpeg", ".eps"].map((ext) => `${rel}${ext}`);\n    for (const candidate of candidates) {\n      if (out.length >= MAX_ASSET_REFERENCES_PER_FILE) break;\n      if (!hasAllowedAssetExtension(candidate)) continue;\n      if (isForbiddenRelativePath(candidate)) continue;\n      out.push(candidate);\n    }\n  }\n  return out;\n}\nfunction buildFileMetadata(rel, buf, rootReal) {\n  const hash = sha256Hex(buf);\n  if (!rel.toLowerCase().endsWith(".tex")) {\n    return {\n      hash,\n      normalizedHash: null,\n      mainScore: null,\n      title: null,\n      assets: [],\n      outline: null\n    };\n  }\n  const content = buf.toString("utf8");\n  const normalizedHash = content.includes("\\r\\n") || content.includes("\\uFFFD") ? sha256Hex(content.replace(/\\r\\n/g, "\\n")) : hash;\n  const mainScore = scoreMainCandidate(rel, content);\n  const title = mainScore >= 0 ? extractDocumentTitle(content) : null;\n  const assets = [\n    ...new Set(extractAssetReferences(rel, content).filter((asset) => !isNestedRepositoryPath(rootReal, asset)))\n  ];\n  return {\n    hash,\n    normalizedHash,\n    mainScore,\n    title,\n    assets,\n    outline: extractOutlineEvents(content)\n  };\n}\nvar ProjectIndex = class {\n  entries = /* @__PURE__ */ new Map();\n  texByHash = /* @__PURE__ */ new Map();\n  dirty = /* @__PURE__ */ new Set();\n  resetting = false;\n  revision = 0;\n  /** Track changes against the existing index, without a second hash table for word counts. */\n  get texRevision() {\n    return this.revision;\n  }\n  beginReset() {\n    this.resetting = true;\n  }\n  endReset() {\n    this.resetting = false;\n  }\n  reset(entries, keepDirty = []) {\n    const previous = this.entries;\n    this.entries = new Map(entries);\n    this.texByHash.clear();\n    let changed = false;\n    for (const [rel, meta] of this.entries) {\n      this.addReverse(rel, meta);\n      if (!changed && previous.get(rel)?.hash !== meta.hash && rel.toLowerCase().endsWith(".tex")) changed = true;\n    }\n    if (!changed) {\n      for (const rel of previous.keys()) {\n        if (!this.entries.has(rel) && rel.toLowerCase().endsWith(".tex")) {\n          changed = true;\n          break;\n        }\n      }\n    }\n    if (changed) this.revision++;\n    this.dirty = new Set(keepDirty);\n  }\n  addReverse(rel, meta) {\n    if (!meta.normalizedHash || !rel.toLowerCase().endsWith(".tex")) return;\n    let set = this.texByHash.get(meta.normalizedHash);\n    if (!set) {\n      set = /* @__PURE__ */ new Set();\n      this.texByHash.set(meta.normalizedHash, set);\n    }\n    set.add(rel);\n  }\n  removeReverse(rel) {\n    const previous = this.entries.get(rel);\n    if (!previous?.normalizedHash) return;\n    const set = this.texByHash.get(previous.normalizedHash);\n    if (!set) return;\n    set.delete(rel);\n    if (set.size === 0) this.texByHash.delete(previous.normalizedHash);\n  }\n  setEntry(rel, meta) {\n    if (this.entries.get(rel)?.hash !== meta.hash && rel.toLowerCase().endsWith(".tex")) this.revision++;\n    this.removeReverse(rel);\n    this.entries.set(rel, meta);\n    this.addReverse(rel, meta);\n  }\n  deleteEntry(rel) {\n    this.removeReverse(rel);\n    if (this.entries.delete(rel) && rel.toLowerCase().endsWith(".tex")) this.revision++;\n  }\n  get(rel) {\n    return this.entries.get(rel);\n  }\n  paths() {\n    return [...this.entries.keys()].sort((a, b) => a.localeCompare(b));\n  }\n  outlineEvents(rel) {\n    const meta = this.entries.get(rel);\n    if (!meta || meta.outline === null) return null;\n    return meta.outline;\n  }\n  markDirty(rel) {\n    this.dirty.add(rel);\n  }\n  clearDirty(rel) {\n    this.dirty.delete(rel);\n  }\n  isDirty(rel) {\n    return this.dirty.has(rel);\n  }\n  /**\n   * Returns all allowed .tex paths whose CRLF-normalized UTF-8 source hash matches. Dirty or\n   * in-flight entries are omitted conservatively; a full scan reset returns no stale matches.\n   */\n  findTexCandidates(normalizedSha256) {\n    if (this.resetting || typeof normalizedSha256 !== "string" || normalizedSha256.length === 0) {\n      return [];\n    }\n    const matches = this.texByHash.get(normalizedSha256);\n    if (!matches) return [];\n    return [...matches].filter((rel) => !this.dirty.has(rel)).sort((a, b) => a.localeCompare(b));\n  }\n};\nfunction buildOutlineFromIndex(index, mainFile) {\n  if (!mainFile) return [];\n  const maxDepth = 64;\n  const maxSections = 4096;\n  let remainingEvents = 32768;\n  if (!index.get(mainFile)) return [];\n  const items = [];\n  const visiting = /* @__PURE__ */ new Set();\n  const resolvedCache = /* @__PURE__ */ new Map();\n  const resolveInclude = (currentFile, rawTarget) => {\n    const key = `${currentFile}\\0${rawTarget}`;\n    if (resolvedCache.has(key)) return resolvedCache.get(key) ?? null;\n    const result = resolveTexInclude(currentFile, rawTarget, (candidate) => Boolean(index.get(candidate)));\n    resolvedCache.set(key, result);\n    return result;\n  };\n  const visit = (fileRel) => {\n    if (visiting.has(fileRel) || visiting.size >= maxDepth) return;\n    visiting.add(fileRel);\n    const events = index.outlineEvents(fileRel);\n    if (events === null) {\n      visiting.delete(fileRel);\n      return;\n    }\n    for (const event of events) {\n      if (--remainingEvents < 0 || items.length >= maxSections) break;\n      if (event.kind === "section") {\n        items.push({ level: event.level, title: event.title, file: fileRel, line: event.line });\n      } else {\n        const included = resolveInclude(fileRel, event.target);\n        if (included) visit(included);\n      }\n    }\n    visiting.delete(fileRel);\n  };\n  visit(mainFile);\n  return items;\n}\n\n// packages/core/src/revision-store.ts\nimport crypto2 from "node:crypto";\nimport fs6 from "node:fs/promises";\nimport path8 from "node:path";\nvar MAX_REVISION_RANGE_BYTES = 384 * 1024;\nvar REVISION_RE = /^[a-z0-9][a-z0-9-]{3,63}$/;\nvar RevisionStore = class {\n  constructor(projectStateDir) {\n    this.projectStateDir = projectStateDir;\n    this.revisionDir = path8.join(projectStateDir, "revisions");\n  }\n  revisionDir;\n  revisionCounter = 0;\n  revisionPath(rev, ext) {\n    return path8.join(this.revisionDir, `${rev}${ext}`);\n  }\n  lastSuccessMetaPath() {\n    return path8.join(this.projectStateDir, "last-success.json");\n  }\n  async restoreLastSuccess() {\n    try {\n      const raw = await fs6.readFile(this.lastSuccessMetaPath(), "utf8");\n      const meta = JSON.parse(raw);\n      if (typeof meta.rev === "string" && REVISION_RE.test(meta.rev) && typeof meta.mainFile === "string" && (meta.engine === "pdflatex" || meta.engine === "xelatex" || meta.engine === "lualatex") && typeof meta.builtAt === "number") {\n        const pdf = this.revisionPath(meta.rev, ".pdf");\n        const stat4 = await fs6.stat(pdf);\n        if (!stat4.isFile() || stat4.size === 0) return null;\n        let hasSynctex = false;\n        try {\n          await fs6.access(this.revisionPath(meta.rev, ".synctex.gz"));\n          hasSynctex = true;\n        } catch {\n          hasSynctex = false;\n        }\n        return {\n          rev: meta.rev,\n          mainFile: meta.mainFile,\n          engine: meta.engine,\n          builtAt: meta.builtAt,\n          hasSynctex\n        };\n      }\n      return null;\n    } catch {\n      return null;\n    }\n  }\n  async persistLastSuccess(meta) {\n    const file = this.lastSuccessMetaPath();\n    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;\n    await fs6.mkdir(path8.dirname(file), { recursive: true });\n    await fs6.writeFile(tmp, `${JSON.stringify(meta, null, 2)}\n`, "utf8");\n    await fs6.rename(tmp, file);\n  }\n  async pruneRevisions(protectedRev, keep = 6) {\n    try {\n      const entries = await fs6.readdir(this.revisionDir);\n      const groups = /* @__PURE__ */ new Map();\n      for (const name of entries) {\n        const base = name.split(".")[0] ?? "";\n        if (!REVISION_RE.test(base)) continue;\n        const list = groups.get(base) ?? [];\n        list.push(name);\n        groups.set(base, list);\n      }\n      const revs = [...groups.keys()].sort((a, b) => {\n        const [timeA, , sequenceA] = a.split("-");\n        const [timeB, , sequenceB] = b.split("-");\n        return parseInt(timeB, 36) - parseInt(timeA, 36) || parseInt(sequenceB || "0", 36) - parseInt(sequenceA || "0", 36);\n      });\n      const remove = revs.slice(keep);\n      for (const rev of remove) {\n        if (protectedRev === rev) continue;\n        for (const name of groups.get(rev) ?? []) {\n          await fs6.rm(path8.join(this.revisionDir, name), { force: true });\n        }\n      }\n    } catch {\n    }\n  }\n  async storeRevision(pdfSrc, synctexSrc, mainFile, engine) {\n    await fs6.mkdir(this.revisionDir, { recursive: true });\n    this.revisionCounter++;\n    const rev = `${Date.now().toString(36)}-${crypto2.randomBytes(4).toString("hex")}-${this.revisionCounter.toString(36)}`;\n    const pdfDest = this.revisionPath(rev, ".pdf");\n    const synctexDest = this.revisionPath(rev, ".synctex.gz");\n    await fs6.copyFile(pdfSrc, pdfDest);\n    let hasSynctex = false;\n    try {\n      await fs6.copyFile(synctexSrc, synctexDest);\n      hasSynctex = true;\n    } catch {\n      await fs6.rm(synctexDest, { force: true }).catch(() => void 0);\n    }\n    if (hasSynctex && !await fileExists(synctexDest)) hasSynctex = false;\n    const meta = { rev, mainFile, engine, builtAt: Date.now(), hasSynctex };\n    await fs6.writeFile(this.revisionPath(rev, ".json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");\n    return meta;\n  }\n  async getRevisionFile(rev, kind) {\n    if (!REVISION_RE.test(rev)) return null;\n    const file = kind === "pdf" ? this.revisionPath(rev, ".pdf") : kind === "synctex" ? this.revisionPath(rev, ".synctex.gz") : this.revisionPath(rev, ".json");\n    if (!await fileExists(file)) return null;\n    return file;\n  }\n  async getRevisionMeta(rev) {\n    const file = await this.getRevisionFile(rev, "meta");\n    if (!file) return null;\n    try {\n      const meta = JSON.parse(await fs6.readFile(file, "utf8"));\n      if (typeof meta.rev !== "string" || meta.rev !== rev) return null;\n      if (typeof meta.mainFile !== "string") return null;\n      if (meta.engine !== "pdflatex" && meta.engine !== "xelatex" && meta.engine !== "lualatex") return null;\n      return {\n        rev,\n        mainFile: meta.mainFile,\n        engine: meta.engine,\n        builtAt: typeof meta.builtAt === "number" ? meta.builtAt : 0,\n        hasSynctex: Boolean(meta.hasSynctex)\n      };\n    } catch {\n      return null;\n    }\n  }\n  /**\n   * Reads a bounded byte range of a stored PDF revision. Used by the Orca adapter to transfer\n   * real revision bytes in chunks small enough for host request/response limits.\n   */\n  async readRevisionRange(rev, offset, length) {\n    if (!REVISION_RE.test(rev)) return null;\n    if (!Number.isSafeInteger(offset) || offset < 0) return null;\n    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_REVISION_RANGE_BYTES) return null;\n    const file = await this.getRevisionFile(rev, "pdf");\n    if (!file) return null;\n    let handle;\n    try {\n      handle = await fs6.open(file, "r");\n      const stat4 = await handle.stat();\n      if (!stat4.isFile()) return null;\n      if (offset >= stat4.size) return { bytes: Buffer.alloc(0), size: stat4.size, offset };\n      const toRead = Math.min(length, stat4.size - offset);\n      const buf = Buffer.alloc(toRead);\n      const { bytesRead } = await handle.read(buf, 0, toRead, offset);\n      return { bytes: buf.subarray(0, bytesRead), size: stat4.size, offset };\n    } catch {\n      return null;\n    } finally {\n      await handle?.close().catch(() => void 0);\n    }\n  }\n  /** Resolves the stored PDF and its paired SyncTeX file (gzip or plain) for a revision. */\n  async getSyncFiles(rev) {\n    if (!REVISION_RE.test(rev)) return null;\n    const pdfPath = this.revisionPath(rev, ".pdf");\n    if (!await fileExists(pdfPath)) return null;\n    let synctexPath = this.revisionPath(rev, ".synctex.gz");\n    let has = await fileExists(synctexPath);\n    if (!has) {\n      const alt = this.revisionPath(rev, ".synctex");\n      if (await fileExists(alt)) {\n        synctexPath = alt;\n        has = true;\n      }\n    }\n    return { pdfPath, synctexPath: has ? synctexPath : null };\n  }\n  /** Requires a usable PDF + SyncTeX pair, raising the session\'s sync errors otherwise. */\n  async requireSyncFiles(rev) {\n    const files = await this.getSyncFiles(rev);\n    if (!files) throw new ProjectError("sync_unavailable", "Compile again to generate a PDF.");\n    if (!files.synctexPath) {\n      throw new ProjectError("sync_unavailable", "Compile again to generate SyncTeX data.");\n    }\n    return { pdfPath: files.pdfPath, synctexPath: files.synctexPath };\n  }\n};\nasync function fileExists(p) {\n  try {\n    const stat4 = await fs6.stat(p);\n    return stat4.isFile();\n  } catch {\n    return false;\n  }\n}\n\n// packages/core/src/project-session.ts\nvar REMOTE_PROTOCOL_VERSION = 2;\nvar MAX_EDITABLE_BYTES = 5 * 1024 * 1024;\nvar DEFAULT_DEBOUNCE_MS = 400;\nvar AUTOMATIC_COMPILES = /* @__PURE__ */ new Set(["external", "config"]);\nvar ProjectSession = class _ProjectSession {\n  rootReal;\n  projectName;\n  stateDir;\n  projectStateDir;\n  revisionDir;\n  serverVersion;\n  configStore;\n  emitter = new EventEmitter2();\n  externalDebounceMs;\n  watchEnabledOption;\n  workspaceAnchor;\n  nestedProjectExcludes;\n  config = { ...DEFAULT_PROJECT_CONFIG };\n  files = [];\n  sourceFiles = [];\n  knownHashes = /* @__PURE__ */ new Map();\n  mainCandidates = [];\n  mainFile = null;\n  mainSource = "none";\n  outline = [];\n  compile = {\n    status: "idle",\n    running: false,\n    queued: false,\n    startedAt: null,\n    finishedAt: null,\n    exitCode: null,\n    mainFile: null,\n    engine: "pdflatex",\n    diagnostics: [],\n    errorSummary: null,\n    logTail: "",\n    pdfRev: null,\n    lastSuccess: null,\n    runCount: 0,\n    pdfStale: false\n  };\n  lastSuccess = null;\n  lastLog = "";\n  watcher = null;\n  referencedAssets = /* @__PURE__ */ new Set();\n  knownAssetHashes = /* @__PURE__ */ new Map();\n  initialAssets = /* @__PURE__ */ new Map();\n  closed = false;\n  initialized = false;\n  currentRun = null;\n  queued = false;\n  queuedReason = null;\n  externalCompileTimer = null;\n  refreshTimer = null;\n  configChain = Promise.resolve();\n  refreshChain = Promise.resolve();\n  idleWaiters = [];\n  revisions;\n  index = new ProjectIndex();\n  changeCounter = 0;\n  changeVersions = /* @__PURE__ */ new Map();\n  pendingChanges = /* @__PURE__ */ new Map();\n  constructor(options, scope = { workspaceAnchor: null, nestedProjects: options.nestedProjects ?? [] }) {\n    this.rootReal = options.root;\n    this.projectName = path9.basename(options.root);\n    this.stateDir = path9.resolve(options.stateDir);\n    this.projectStateDir = path9.join(options.stateDir, "projects", projectIdFor(options.root));\n    this.revisions = new RevisionStore(this.projectStateDir);\n    this.revisionDir = this.revisions.revisionDir;\n    this.serverVersion = options.serverVersion ?? version;\n    this.configStore = options.configStore ?? new FileProjectConfigStore(this.stateDir);\n    this.externalDebounceMs = options.externalDebounceMs ?? DEFAULT_DEBOUNCE_MS;\n    this.watchEnabledOption = options.watch !== false;\n    this.workspaceAnchor = scope.workspaceAnchor;\n    this.nestedProjectExcludes = normalizeNestedProjects(scope.nestedProjects);\n  }\n  static async open(options) {\n    let root;\n    try {\n      root = await fs7.realpath(options.root);\n      if (!(await fs7.stat(root)).isDirectory()) throw new Error("not a directory");\n    } catch {\n      throw new ProjectError("not_found", "Project directory does not exist or cannot be accessed.");\n    }\n    if (options.pinRoot && root !== path9.resolve(options.root)) {\n      throw new ProjectError("symlink", "Project directory changed while opening.");\n    }\n    const stateDir = await resolveStateDir(options.stateDir, root);\n    const session = new _ProjectSession({ ...options, root, stateDir });\n    await session.init();\n    return session;\n  }\n  /**\n   * Opens a workspace-scoped child session. The requested root path must already be the canonical\n   * directory inside the immutable workspace anchor; a replaced directory is never silently rebound.\n   */\n  static async openScoped(options, scope) {\n    const anchor = scope.workspaceAnchor;\n    const expected = path9.resolve(options.root);\n    if (expected !== anchor && !isInsideRoot(anchor, expected)) {\n      throw new ProjectError("outside_project", "Project directory escapes the workspace root.");\n    }\n    const failure = await checkRootIdentity(expected, anchor);\n    if (failure) throw new ProjectError(failure.code, failure.message);\n    const stateDir = await resolveStateDir(options.stateDir, expected);\n    const session = new _ProjectSession(\n      { ...options, root: expected, stateDir },\n      { workspaceAnchor: anchor, nestedProjects: scope.nestedProjects ?? [] }\n    );\n    await session.init();\n    return session;\n  }\n  async init() {\n    const stored = await this.configStore.load(this.rootReal);\n    if (stored) {\n      this.config = {\n        main: stored.main ?? null,\n        engine: stored.engine ?? DEFAULT_PROJECT_CONFIG.engine,\n        compileMode: stored.compileMode ?? DEFAULT_PROJECT_CONFIG.compileMode,\n        trusted: stored.trusted ?? false\n      };\n    }\n    await fs7.mkdir(this.revisionDir, { recursive: true });\n    await this.restoreLastSuccess();\n    await this.refreshDerived();\n    this.compile.mainFile = this.mainFile;\n    this.compile.engine = this.config.engine;\n    this.syncPdfState();\n    if (this.watchEnabledOption) await this.startWatcher();\n    this.initialized = true;\n  }\n  get projectBuildRoot() {\n    return path9.join(this.projectStateDir, "build");\n  }\n  async verifyRootIdentity() {\n    const failure = await checkRootIdentity(this.rootReal, this.workspaceAnchor);\n    if (failure) throw new ProjectError(failure.code, failure.message);\n  }\n  verifyRootIdentitySync() {\n    const failure = checkRootIdentitySync(this.rootReal, this.workspaceAnchor);\n    if (failure) throw new ProjectError(failure.code, failure.message);\n  }\n  rootIdentityValidSync() {\n    return checkRootIdentitySync(this.rootReal, this.workspaceAnchor) === null;\n  }\n  isInNestedProject(rel) {\n    for (const prefix of this.nestedProjectExcludes) {\n      if (rel === prefix || rel.startsWith(`${prefix}/`)) return true;\n    }\n    return false;\n  }\n  /**\n   * Updates the child-relative directories of separate detected nested projects. Used by the\n   * workspace session after rediscovery so parent selections never offer nested project mains.\n   */\n  setNestedProjects(projects) {\n    const normalized = normalizeNestedProjects(projects);\n    const run = this.refreshChain.then(async () => {\n      if (this.closed) return;\n      if (sameProjects(this.nestedProjectExcludes, normalized)) return;\n      this.nestedProjectExcludes = normalized;\n      if (this.workspaceAnchor === null) {\n        this.clearExternalCompileTimer();\n        if (this.currentRun && this.isInNestedProject(this.currentRun.mainFile)) this.stopCompile();\n        await this.scanAndParse();\n        this.emitState();\n        return;\n      }\n      await this.clearStalePinnedMain();\n      if (this.closed) return;\n      this.applyDerivedFromIndex();\n      this.emitState();\n    });\n    this.refreshChain = run.catch(() => void 0);\n    return run;\n  }\n  buildDirFor(mainFile, engine) {\n    const key = sha256Hex(`${engine}|${mainFile}`).slice(0, 10);\n    return path9.join(this.projectBuildRoot, key);\n  }\n  async restoreLastSuccess() {\n    const restored = await this.revisions.restoreLastSuccess();\n    if (!restored) {\n      this.lastSuccess = null;\n      return;\n    }\n    this.lastSuccess = restored;\n    this.compile.lastSuccess = {\n      rev: restored.rev,\n      mainFile: restored.mainFile,\n      engine: restored.engine,\n      at: restored.builtAt\n    };\n    this.compile.pdfRev = restored.rev;\n  }\n  // ---------------------------------------------------------------- events\n  on(event, listener) {\n    this.emitter.on(event, listener);\n    return () => this.emitter.off(event, listener);\n  }\n  emitState() {\n    if (this.closed) return;\n    try {\n      this.emitter.emit("state", this.getState());\n    } catch {\n    }\n  }\n  // --------------------------------------------------------------- scanning\n  scheduleRefresh() {\n    if (this.closed) return;\n    if (this.refreshTimer) return;\n    this.refreshTimer = setTimeout(() => {\n      this.refreshTimer = null;\n      void this.refreshPending().then(() => this.emitState()).catch(() => void 0);\n    }, 100);\n  }\n  /** Full project discovery. Manual refresh and initial open always read the complete tree. */\n  async refreshDerived() {\n    const run = this.refreshChain.then(() => this.scanAndParse());\n    this.refreshChain = run.catch(() => void 0);\n    await run;\n  }\n  /** Applies only the source paths whose saved or watched changes are pending. */\n  refreshPending() {\n    const run = this.refreshChain.then(() => this.processPendingChanges());\n    this.refreshChain = run.catch(() => void 0);\n    return run;\n  }\n  /** Recomputes derived session state from the index without reading project files. */\n  refreshStateFromIndex() {\n    const run = this.refreshChain.then(() => {\n      if (this.closed) return;\n      const previousMain = this.mainFile;\n      this.resolveMain();\n      if (this.mainFile !== previousMain) this.outline = buildOutlineFromIndex(this.index, this.mainFile);\n      this.compile.mainFile = this.mainFile;\n      this.compile.engine = this.config.engine;\n      this.syncPdfState();\n    });\n    this.refreshChain = run.catch(() => void 0);\n    return run;\n  }\n  async scanAndParse() {\n    if (this.closed) return;\n    await this.verifyRootIdentity();\n    this.index.beginReset();\n    try {\n      const { files } = await walkProjectFiles(this.rootReal, { pinRoot: true });\n      const entries = /* @__PURE__ */ new Map();\n      const readVersions = /* @__PURE__ */ new Map();\n      const scanFile = async (rel) => {\n        if (this.workspaceAnchor === null && this.isInNestedProject(rel)) return;\n        const versionBefore = this.changeVersions.get(rel) ?? 0;\n        const metadata = await this.readPathMetadata(rel);\n        const versionAfter = this.changeVersions.get(rel) ?? 0;\n        if (metadata === null) {\n          if (this.pendingChanges.has(rel)) return;\n          entries.set(rel, emptyFileMetadata());\n        } else {\n          entries.set(rel, metadata);\n        }\n        if (versionBefore === versionAfter) readVersions.set(rel, versionAfter);\n      };\n      const concurrency = 4;\n      for (let offset = 0; offset < files.length; offset += concurrency) {\n        if (this.closed) return;\n        await Promise.all(files.slice(offset, offset + concurrency).map(scanFile));\n      }\n      for (const [rel, pending] of [...this.pendingChanges]) {\n        const readVersion = readVersions.get(rel);\n        if (readVersion !== void 0 && pending.version <= readVersion) {\n          this.pendingChanges.delete(rel);\n          this.index.clearDirty(rel);\n        }\n      }\n      this.index.reset(entries, new Set(this.pendingChanges.keys()));\n      for (const rel of [...this.changeVersions.keys()]) {\n        if (!entries.has(rel) && !this.pendingChanges.has(rel)) this.changeVersions.delete(rel);\n      }\n      await this.clearStalePinnedMain();\n    } finally {\n      this.index.endReset();\n    }\n    if (this.pendingChanges.size > 0) {\n      await this.processPendingChanges();\n    } else {\n      this.applyDerivedFromIndex();\n    }\n  }\n  /** Removes a pinned main that no longer exists as an allowed own main inside the project. */\n  async clearStalePinnedMain() {\n    const pinned = this.config.main;\n    if (!pinned || this.pendingChanges.has(pinned)) return;\n    let exists = false;\n    if (!this.isInNestedProject(pinned)) {\n      try {\n        const resolved = await resolveAllowedProjectPath(this.rootReal, pinned, {\n          extensions: [".tex"],\n          pinRoot: true\n        });\n        exists = resolved.rel === pinned;\n      } catch {\n      }\n    }\n    if (!exists) this.forgetPinnedMain(pinned);\n  }\n  forgetPinnedMain(rel) {\n    if (this.config.main !== rel) return;\n    this.config = { ...this.config, main: null };\n    const persist = this.configChain.then(async () => {\n      try {\n        await this.verifyRootIdentity();\n        await patchStoredConfig(this.configStore, this.rootReal, { main: null }, rel);\n      } catch {\n      }\n    });\n    this.configChain = persist.then(\n      () => void 0,\n      () => void 0\n    );\n  }\n  /**\n   * Reads one allowed source path into bounded metadata. Returns null when the path no longer\n   * exists or is not an allowed regular file inside the project root.\n   */\n  async readPathMetadata(rel) {\n    if (!rel || isForbiddenRelativePath(rel) || isNestedRepositoryPath(this.rootReal, rel)) return null;\n    const abs = path9.join(this.rootReal, ...rel.split("/"));\n    let lstat3;\n    try {\n      lstat3 = await fs7.lstat(abs);\n    } catch {\n      return null;\n    }\n    if (lstat3.isSymbolicLink() || !lstat3.isFile()) return null;\n    let real;\n    try {\n      real = await fs7.realpath(abs);\n    } catch {\n      return null;\n    }\n    if (!isInsideRoot(this.rootReal, real)) return null;\n    const realRel = toPosix(path9.relative(this.rootReal, real));\n    if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(this.rootReal, realRel)) return null;\n    if (lstat3.size > MAX_EDITABLE_BYTES) return emptyFileMetadata();\n    let buf;\n    try {\n      buf = await fs7.readFile(real);\n    } catch {\n      return emptyFileMetadata();\n    }\n    if (buf.length > MAX_EDITABLE_BYTES) return emptyFileMetadata();\n    return buildFileMetadata(rel, buf, this.rootReal);\n  }\n  noteSourceChange(rel, buffer) {\n    const version2 = ++this.changeCounter;\n    this.changeVersions.set(rel, version2);\n    this.pendingChanges.set(rel, buffer ? { version: version2, buffer } : { version: version2 });\n    this.index.markDirty(rel);\n  }\n  async processPendingChanges() {\n    if (this.closed) return;\n    let mutated = false;\n    let guard = 0;\n    while (this.pendingChanges.size > 0 && guard++ < 1e3) {\n      if (this.closed) break;\n      const batch = [...this.pendingChanges.entries()];\n      for (const [rel, pending] of batch) {\n        if (this.closed) break;\n        if (this.pendingChanges.get(rel)?.version !== pending.version) continue;\n        let metadata;\n        if (pending.buffer) {\n          metadata = buildFileMetadata(rel, pending.buffer, this.rootReal);\n        } else {\n          metadata = await this.readPathMetadata(rel);\n        }\n        if (this.pendingChanges.get(rel)?.version !== pending.version) continue;\n        if (metadata === null) {\n          this.index.deleteEntry(rel);\n          this.forgetPinnedMain(rel);\n        } else {\n          this.index.setEntry(rel, metadata);\n        }\n        this.pendingChanges.delete(rel);\n        this.index.clearDirty(rel);\n        mutated = true;\n      }\n    }\n    if (mutated) this.applyDerivedFromIndex();\n  }\n  /** Rebuilds candidates, tree, hashes, assets, main selection, outline and PDF staleness. */\n  applyDerivedFromIndex() {\n    const paths = this.index.paths();\n    const hashes = /* @__PURE__ */ new Map();\n    const candidates = [];\n    const assets = /* @__PURE__ */ new Set();\n    for (const rel of paths) {\n      const pending = this.pendingChanges.get(rel);\n      if (pending && !pending.buffer) continue;\n      const meta = this.index.get(rel);\n      if (!meta) continue;\n      if (meta.hash !== null) hashes.set(rel, meta.hash);\n      if (meta.mainScore !== null && meta.mainScore >= 0 && !this.isInNestedProject(rel)) {\n        candidates.push({ file: rel, score: meta.mainScore, title: meta.title });\n      }\n      for (const asset of meta.assets) assets.add(asset);\n    }\n    candidates.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));\n    this.sourceFiles = paths;\n    this.files = buildFileTree(paths, collectUsefulDirs(paths));\n    this.knownHashes = hashes;\n    for (const previous of this.referencedAssets) {\n      if (!assets.has(previous)) {\n        this.initialAssets.delete(previous);\n        this.knownAssetHashes.delete(previous);\n      }\n    }\n    this.referencedAssets = assets;\n    this.mainCandidates = candidates;\n    this.resolveMain();\n    this.outline = buildOutlineFromIndex(this.index, this.mainFile);\n    this.compile.mainFile = this.mainFile;\n    this.compile.engine = this.config.engine;\n    this.syncPdfState();\n  }\n  resolveMain() {\n    if (this.config.main && this.sourceFiles.includes(this.config.main) && !this.isInNestedProject(this.config.main)) {\n      this.mainFile = this.config.main;\n      this.mainSource = "pinned";\n      return;\n    }\n    const top = this.mainCandidates[0];\n    if (top) {\n      this.mainFile = top.file;\n      this.mainSource = "auto";\n    } else {\n      this.mainFile = null;\n      this.mainSource = "none";\n      this.queued = this.compile.queued = false;\n      this.queuedReason = null;\n    }\n  }\n  /** Returns allowed .tex paths whose CRLF-normalized UTF-8 source hash matches. */\n  findTexCandidates(normalizedSha256) {\n    return this.index.findTexCandidates(normalizedSha256);\n  }\n  // --------------------------------------------------------------- reading\n  async readFile(relInput) {\n    await this.verifyRootIdentity();\n    const resolved = await this.resolveProjectPath(relInput, { extensions: ALLOWED_SOURCE_EXTENSIONS });\n    let buf;\n    let stat4;\n    try {\n      buf = await fs7.readFile(resolved.abs);\n      stat4 = await fs7.stat(resolved.abs);\n    } catch {\n      throw new ProjectError("not_found", "File not found.");\n    }\n    if (buf.length > MAX_EDITABLE_BYTES) {\n      throw new ProjectError("too_large", "File is too large to open in the editor.");\n    }\n    const content = buf.toString("utf8");\n    const hash = sha256Hex(buf);\n    return { path: resolved.rel, content, hash, mtimeMs: stat4.mtimeMs, size: stat4.size };\n  }\n  async resolveProjectPath(relInput, options = {}) {\n    try {\n      return await resolveAllowedProjectPath(this.rootReal, relInput, { ...options, pinRoot: true });\n    } catch (err) {\n      if (err instanceof PathError) throw new ProjectError(err.code, err.message);\n      throw err;\n    }\n  }\n  // --------------------------------------------------------------- config\n  updateConfig(patch) {\n    const update = this.configChain.then(() => this.persistConfig(patch));\n    this.configChain = update.then(\n      () => void 0,\n      () => void 0\n    );\n    return update;\n  }\n  async persistConfig(patch) {\n    if (this.closed) throw new ProjectError("bad_request", "Project session is closed.");\n    if (!patch || typeof patch !== "object") throw new ProjectError("bad_request", "Invalid config");\n    await this.verifyRootIdentity();\n    const normalized = { ...patch };\n    if (typeof patch.main === "string") {\n      const resolved = await this.resolveProjectPath(patch.main, {\n        extensions: [".tex"]\n      });\n      if (this.isInNestedProject(resolved.rel)) {\n        throw new ProjectError("not_allowed", "The main file belongs to a separate nested project.");\n      }\n      normalized.main = resolved.rel;\n    }\n    let next;\n    try {\n      next = await patchStoredConfig(this.configStore, this.rootReal, normalized);\n    } catch (err) {\n      if (err instanceof PathError) throw new ProjectError(err.code, err.message);\n      if (err instanceof ProjectError) throw err;\n      throw new ProjectError("bad_request", err instanceof Error ? err.message : String(err));\n    }\n    const previous = this.config;\n    this.config = next;\n    if (!next.trusted) {\n      this.clearExternalCompileTimer();\n      this.queued = false;\n      this.queuedReason = null;\n      this.compile.queued = false;\n    } else if (next.compileMode === "manual") {\n      this.clearExternalCompileTimer();\n      if (AUTOMATIC_COMPILES.has(this.queuedReason ?? "")) {\n        this.queued = false;\n        this.queuedReason = null;\n        this.compile.queued = false;\n      }\n    }\n    await this.refreshStateFromIndex();\n    this.emitState();\n    const mainChanged = previous.main !== next.main || previous.engine !== next.engine;\n    if (mainChanged && this.mainFile && this.config.trusted && this.config.compileMode !== "manual") {\n      this.enqueueCompile("config");\n    }\n    return this.config;\n  }\n  // ------------------------------------------------------------- watching\n  async startWatcher() {\n    await this.verifyRootIdentity();\n    const ignored = (candidate) => {\n      const rel = toPosix(path9.relative(this.rootReal, candidate));\n      if (!rel || rel === "" || rel.startsWith("..")) return false;\n      const segments = rel.split("/");\n      if (segments.some((s) => s.startsWith(".") || s === "node_modules")) return true;\n      if (segments.some((s) => isForbiddenSegment(s))) return true;\n      if (isNestedRepositoryPath(this.rootReal, rel)) return true;\n      const base = segments[segments.length - 1] ?? "";\n      if (isBuildArtifactName(base)) return true;\n      let isDir;\n      try {\n        const stat4 = fsSync3.lstatSync(candidate);\n        if (stat4.isSymbolicLink()) return true;\n        isDir = stat4.isDirectory();\n        if (!this.initialized && stat4.isFile() && this.referencedAssets.has(rel) && !this.initialAssets.has(rel)) {\n          this.initialAssets.set(rel, stat4);\n        }\n      } catch {\n        isDir = !base.includes(".");\n      }\n      if (isDir) return hasGitMarker(candidate);\n      return !(hasAllowedExtension(rel) || hasAllowedAssetExtension(rel));\n    };\n    try {\n      this.watcher = esm_default.watch(this.rootReal, {\n        ignored,\n        ignoreInitial: true,\n        persistent: true,\n        followSymlinks: false,\n        awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },\n        depth: 20\n      });\n      this.watcher.on("add", (p) => void this.handleFsEvent(p, "change"));\n      this.watcher.on("change", (p) => void this.handleFsEvent(p, "change"));\n      this.watcher.on("unlink", (p) => void this.handleFsEvent(p, "unlink"));\n      this.watcher.on("error", () => void 0);\n      await new Promise((resolve3) => {\n        const timer = setTimeout(resolve3, 1500);\n        this.watcher?.once("ready", () => {\n          clearTimeout(timer);\n          resolve3();\n        });\n      });\n    } catch {\n      this.watcher = null;\n    }\n  }\n  async handleFsEvent(absPath, kind) {\n    if (this.closed) return;\n    if (!this.rootIdentityValidSync()) return;\n    if (!absPath.startsWith(this.rootReal + path9.sep)) return;\n    const rel = toPosix(path9.relative(this.rootReal, absPath));\n    if (!rel || isForbiddenRelativePath(rel) || isNestedRepositoryPath(this.rootReal, rel)) return;\n    if (this.workspaceAnchor === null && this.isInNestedProject(rel)) return;\n    if (isBuildArtifactName(path9.posix.basename(rel))) return;\n    const isSource = hasAllowedExtension(rel);\n    const isAsset = !isSource && hasAllowedAssetExtension(rel);\n    if (!isSource && !isAsset) return;\n    if (isAsset) {\n      await this.handleAssetFsEvent(absPath, rel, kind);\n      return;\n    }\n    if (kind === "unlink") {\n      const previouslyKnown = this.knownHashes.has(rel);\n      this.knownHashes.delete(rel);\n      if (!previouslyKnown) return;\n      this.noteSourceChange(rel);\n      const now2 = Date.now();\n      this.emitter.emit("file-changed", {\n        path: rel,\n        hash: null,\n        mtimeMs: null,\n        origin: "delete",\n        at: now2\n      });\n      this.scheduleRefresh();\n      this.scheduleExternalCompile();\n      return;\n    }\n    let buf;\n    let stat4;\n    try {\n      stat4 = await fs7.lstat(absPath);\n      if (!stat4.isFile() || stat4.size > MAX_EDITABLE_BYTES) return;\n      const real = await fs7.realpath(absPath);\n      const canonicalRel = toPosix(path9.relative(this.rootReal, real));\n      if (!isInsideRoot(this.rootReal, real) || isForbiddenRelativePath(canonicalRel) || isNestedRepositoryPath(this.rootReal, canonicalRel))\n        return;\n      buf = await fs7.readFile(real);\n    } catch {\n      return;\n    }\n    if (this.closed || buf.length > MAX_EDITABLE_BYTES || this.workspaceAnchor === null && this.isInNestedProject(rel))\n      return;\n    const hash = sha256Hex(buf);\n    const prev = this.knownHashes.get(rel);\n    if (prev === hash) return;\n    const now = Date.now();\n    this.knownHashes.set(rel, hash);\n    this.noteSourceChange(rel, buf);\n    this.emitter.emit("file-changed", {\n      path: rel,\n      hash,\n      mtimeMs: stat4.mtimeMs,\n      origin: "external",\n      at: now\n    });\n    this.scheduleRefresh();\n    this.scheduleExternalCompile();\n  }\n  async handleAssetFsEvent(absPath, rel, kind) {\n    if (this.closed) return;\n    if (!this.rootIdentityValidSync()) return;\n    if (kind === "unlink") {\n      this.initialAssets.delete(rel);\n      this.knownAssetHashes.delete(rel);\n      if (this.referencedAssets.has(rel)) this.scheduleExternalCompile();\n      return;\n    }\n    if (!this.referencedAssets.has(rel)) return;\n    let buf;\n    try {\n      const lstat3 = await fs7.lstat(absPath);\n      if (lstat3.isSymbolicLink() || !lstat3.isFile()) return;\n      const real = await fs7.realpath(absPath);\n      if (!isInsideRoot(this.rootReal, real)) return;\n      const realRel = toPosix(path9.relative(this.rootReal, real));\n      if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(this.rootReal, realRel)) return;\n      if (lstat3.size > 128 * 1024 * 1024) return;\n      const before = this.initialAssets.get(rel);\n      if (before && before.ino === lstat3.ino && before.size === lstat3.size && before.mtimeMs === lstat3.mtimeMs && before.ctimeMs === lstat3.ctimeMs)\n        return;\n      this.initialAssets.delete(rel);\n      buf = await fs7.readFile(real);\n    } catch {\n      return;\n    }\n    if (this.closed || this.workspaceAnchor === null && this.isInNestedProject(rel)) return;\n    const hash = sha256Hex(buf);\n    const prev = this.knownAssetHashes.get(rel);\n    if (prev === hash) return;\n    this.knownAssetHashes.set(rel, hash);\n    if (this.referencedAssets.has(rel)) {\n      this.scheduleExternalCompile();\n    }\n  }\n  clearExternalCompileTimer() {\n    if (this.externalCompileTimer) {\n      clearTimeout(this.externalCompileTimer);\n      this.externalCompileTimer = null;\n    }\n  }\n  scheduleExternalCompile() {\n    if (this.closed) return;\n    if (!this.config.trusted) return;\n    if (this.config.compileMode === "manual") return;\n    if (!this.rootIdentityValidSync()) return;\n    this.clearExternalCompileTimer();\n    this.externalCompileTimer = setTimeout(() => {\n      this.externalCompileTimer = null;\n      if (this.closed) return;\n      if (!this.config.trusted || this.config.compileMode === "manual") return;\n      if (!this.mainFile) return;\n      try {\n        this.enqueueCompile("external");\n      } catch {\n      }\n    }, this.externalDebounceMs);\n  }\n  // ------------------------------------------------------------- compiling\n  syncPdfState() {\n    const success = this.lastSuccess;\n    if (success) {\n      this.compile.pdfRev = success.rev;\n      this.compile.lastSuccess = {\n        rev: success.rev,\n        mainFile: success.mainFile,\n        engine: success.engine,\n        at: success.builtAt\n      };\n      const mismatch = success.mainFile !== this.mainFile || success.engine !== this.config.engine;\n      if (!this.compile.running) {\n        this.compile.pdfStale = mismatch || this.compile.status === "error" || this.compile.status === "stopped";\n      } else {\n        this.compile.pdfStale = true;\n      }\n    } else {\n      this.compile.pdfRev = null;\n      this.compile.lastSuccess = null;\n      this.compile.pdfStale = false;\n    }\n  }\n  setErrorDiagnostic(message) {\n    this.compile.diagnostics = [\n      { severity: "error", message, file: null, line: null, column: null, source: "texpane" }\n    ];\n    this.compile.errorSummary = message;\n  }\n  enqueueCompile(reason) {\n    if (this.closed) return { started: false, queued: false };\n    this.verifyRootIdentitySync();\n    if (!this.config.trusted) {\n      throw new ProjectError(\n        "untrusted",\n        "Project is not trusted; enable compilation in the configuration first."\n      );\n    }\n    if (!this.mainFile) {\n      if (this.currentRun) {\n        this.queued = this.compile.queued = false;\n        this.queuedReason = null;\n        this.emitState();\n        throw new ProjectError("no_main", "No compilable main file found.");\n      }\n      this.compile.status = "error";\n      this.compile.running = false;\n      this.compile.queued = false;\n      this.compile.finishedAt = Date.now();\n      this.compile.mainFile = null;\n      this.compile.engine = this.config.engine;\n      this.setErrorDiagnostic(\n        "No compilable main file found (a .tex file containing \\\\documentclass is required)."\n      );\n      this.emitState();\n      throw new ProjectError("no_main", "No compilable main file found.");\n    }\n    if (this.currentRun) {\n      this.queued = true;\n      if (!this.queuedReason || !AUTOMATIC_COMPILES.has(reason)) this.queuedReason = reason;\n      this.compile.queued = true;\n      this.emitState();\n      return { started: false, queued: true };\n    }\n    this.startCompile();\n    return { started: true, queued: false };\n  }\n  startCompile() {\n    const mainFile = this.mainFile;\n    const engine = this.config.engine;\n    if (!mainFile) return;\n    const mainFileAbs = path9.join(this.rootReal, ...mainFile.split("/"));\n    const buildDir = this.buildDirFor(mainFile, engine);\n    const abort = new AbortController();\n    const startedAt = Date.now();\n    this.compile = {\n      ...this.compile,\n      status: "running",\n      running: true,\n      queued: this.queued,\n      startedAt,\n      finishedAt: null,\n      exitCode: null,\n      mainFile,\n      engine,\n      diagnostics: [],\n      errorSummary: null,\n      logTail: "",\n      runCount: this.compile.runCount + 1\n    };\n    this.lastLog = "";\n    this.emitState();\n    const promise = (async () => {\n      let result = null;\n      let failure = null;\n      try {\n        const rootFailure = await checkRootIdentity(this.rootReal, this.workspaceAnchor);\n        if (rootFailure) throw new ProjectError(rootFailure.code, rootFailure.message);\n        const latexmkPath = await findExecutable("latexmk");\n        if (!latexmkPath) {\n          throw new Error("latexmk was not found; check the TeX Live installation and PATH.");\n        }\n        const rootFailureAfter = await checkRootIdentity(this.rootReal, this.workspaceAnchor);\n        if (rootFailureAfter) throw new ProjectError(rootFailureAfter.code, rootFailureAfter.message);\n        result = await runLatexmkCompile({\n          projectRoot: this.rootReal,\n          mainFileAbs,\n          engine,\n          buildDir,\n          latexmkPath,\n          signal: abort.signal,\n          beforeSpawn: async () => {\n            const stored = await this.configStore.load(this.rootReal);\n            if (!this.config.trusted || !stored?.trusted) {\n              this.config = { ...this.config, trusted: false };\n              this.clearExternalCompileTimer();\n              throw new ProjectError("untrusted", "Compilation is disabled for this project.");\n            }\n            if (this.isInNestedProject(mainFile))\n              throw new ProjectError("not_allowed", "Main file belongs to another project.");\n            this.verifyRootIdentitySync();\n          },\n          onOutput: (chunk) => {\n            if (this.closed) return;\n            this.lastLog = (this.lastLog + chunk).slice(-18e4);\n            this.emitter.emit("compile-log", chunk);\n          }\n        });\n      } catch (err) {\n        failure = err instanceof Error ? err.message : String(err);\n      }\n      await this.finishCompile({\n        mainFile,\n        engine,\n        result,\n        failure\n      });\n    })();\n    this.currentRun = { abort, promise, mainFile, mainFileAbs, engine, buildDir };\n  }\n  async finishCompile(args) {\n    const { result, failure, mainFile, engine } = args;\n    const finishedAt = Date.now();\n    try {\n      if (failure || !result) {\n        this.compile.status = "error";\n        this.compile.exitCode = null;\n        this.setErrorDiagnostic(failure ?? "Compilation failed.");\n        this.compile.logTail = this.lastLog.slice(-8e3);\n        this.compile.pdfStale = this.lastSuccess ? true : false;\n      } else if (result.stopped) {\n        this.compile.status = "stopped";\n        this.compile.exitCode = result.exitCode;\n        this.compile.diagnostics = result.diagnostics.filter((d) => d.severity === "warning").slice(0, 50);\n        this.compile.errorSummary = "Compilation stopped.";\n        this.compile.logTail = result.logText.slice(-8e3);\n        this.compile.pdfStale = this.lastSuccess ? true : false;\n      } else if (result.ok) {\n        const stored = await this.revisions.storeRevision(result.pdfPath, result.synctexPath, mainFile, engine);\n        const meta = { ...stored, builtAt: finishedAt };\n        this.lastSuccess = meta;\n        this.compile.pdfRev = meta.rev;\n        this.compile.lastSuccess = { rev: meta.rev, mainFile, engine, at: finishedAt };\n        this.compile.status = "success";\n        this.compile.exitCode = result.exitCode;\n        this.compile.diagnostics = result.diagnostics;\n        this.compile.errorSummary = null;\n        this.compile.logTail = result.logText.slice(-8e3);\n        await this.revisions.persistLastSuccess(meta);\n        await this.revisions.pruneRevisions(this.lastSuccess?.rev ?? null);\n        this.compile.pdfStale = this.mainFile !== mainFile || this.config.engine !== engine;\n      } else {\n        this.compile.status = "error";\n        this.compile.exitCode = result.exitCode;\n        this.compile.diagnostics = result.diagnostics;\n        this.compile.errorSummary = result.errorSummary ?? "Compilation failed.";\n        this.compile.logTail = result.logText.slice(-8e3);\n        this.compile.pdfStale = this.lastSuccess ? true : false;\n      }\n      this.compile.finishedAt = finishedAt;\n      this.compile.mainFile = this.mainFile;\n      this.compile.engine = this.config.engine;\n    } catch (err) {\n      this.compile.status = "error";\n      this.setErrorDiagnostic(\n        `Failed to save compilation results: ${err instanceof Error ? err.message : String(err)}`\n      );\n      this.compile.finishedAt = finishedAt;\n    } finally {\n      this.currentRun = null;\n      this.compile.running = false;\n      const shouldQueue = this.queued && !this.closed && this.config.trusted && this.mainFile !== null;\n      this.queued = false;\n      this.queuedReason = null;\n      this.compile.queued = false;\n      this.emitState();\n      if (shouldQueue) {\n        try {\n          this.enqueueCompile("queued");\n        } catch {\n          this.notifyIdle();\n        }\n      } else {\n        this.notifyIdle();\n      }\n    }\n  }\n  stopCompile() {\n    this.clearExternalCompileTimer();\n    this.queued = false;\n    this.queuedReason = null;\n    this.compile.queued = false;\n    if (this.currentRun) {\n      this.currentRun.abort.abort();\n      this.emitState();\n    } else {\n      this.notifyIdle();\n    }\n  }\n  isIdle() {\n    return this.currentRun === null && !this.queued;\n  }\n  whenIdle() {\n    if (this.isIdle()) return Promise.resolve();\n    return new Promise((resolve3) => {\n      this.idleWaiters.push(resolve3);\n    });\n  }\n  notifyIdle() {\n    if (!this.isIdle()) return;\n    const waiters = this.idleWaiters;\n    this.idleWaiters = [];\n    for (const resolve3 of waiters) resolve3();\n  }\n  // --------------------------------------------------------------- synctex\n  async requirePdfForSync() {\n    const success = this.lastSuccess;\n    if (!success || this.isInNestedProject(success.mainFile))\n      throw new ProjectError("sync_unavailable", "No successfully compiled PDF is available for navigation.");\n    const { pdfPath, synctexPath } = await this.revisions.requireSyncFiles(success.rev);\n    return { pdfPath, synctexPath, meta: success };\n  }\n  async forwardSync(relInput, line, column = 0) {\n    if (!Number.isInteger(line) || line < 1 || line > 1e6) {\n      throw new ProjectError("bad_request", "Invalid line number");\n    }\n    const col = Number.isFinite(column) ? Math.max(0, Math.min(1e5, Math.trunc(column))) : 0;\n    const resolved = await this.resolveProjectPath(relInput, {\n      extensions: [".tex"]\n    });\n    const { pdfPath } = await this.requirePdfForSync();\n    const synctexBin = await findExecutable("synctex");\n    if (!synctexBin) throw new ProjectError("tool_missing", "synctex command not found.");\n    const hit = await synctexForward(synctexBin, pdfPath, resolved.abs, line, col, { cwd: this.rootReal });\n    if (!hit) return null;\n    return {\n      page: hit.page,\n      x: hit.x,\n      y: hit.y,\n      width: hit.width,\n      height: hit.height,\n      file: resolved.rel,\n      line\n    };\n  }\n  async reverseSync(page, x, y) {\n    if (!Number.isInteger(page) || page < 1 || page > 1e4) {\n      throw new ProjectError("bad_request", "Invalid page number");\n    }\n    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 2e4 || y > 2e4) {\n      throw new ProjectError("bad_request", "Invalid PDF coordinates");\n    }\n    const { pdfPath } = await this.requirePdfForSync();\n    const synctexBin = await findExecutable("synctex");\n    if (!synctexBin) throw new ProjectError("tool_missing", "synctex command not found.");\n    const hits = await synctexReverse(synctexBin, pdfPath, Math.trunc(page), x, y, { cwd: this.rootReal });\n    for (const hit of hits) {\n      const resolved = await resolveToolReportedPath(this.rootReal, hit.input, {\n        extensions: [".tex"],\n        pinRoot: true\n      });\n      if (!resolved) continue;\n      if (!hasAllowedExtension(resolved.rel)) continue;\n      return { file: resolved.rel, line: hit.line, column: hit.column };\n    }\n    return null;\n  }\n  // ---------------------------------------------------------------- state\n  async getEffectiveConfig() {\n    const [latexmkPath, engineBinary, synctexPath] = await Promise.all([\n      findExecutable("latexmk"),\n      findExecutable(this.config.engine),\n      findExecutable("synctex")\n    ]);\n    const buildDir = this.mainFile ? this.buildDirFor(this.mainFile, this.config.engine) : path9.join(this.projectBuildRoot, "unresolved");\n    let command;\n    if (this.mainFile) {\n      const mainAbs = path9.join(this.rootReal, ...this.mainFile.split("/"));\n      try {\n        command = [\n          latexmkPath ?? "latexmk",\n          ...buildLatexmkArgs({ engine: this.config.engine, mainFile: mainAbs, buildDir })\n        ];\n      } catch {\n        command = [latexmkPath ?? "latexmk"];\n      }\n    } else {\n      command = [latexmkPath ?? "latexmk"];\n    }\n    const buildDirOutsideProject = !isInsideRoot(this.rootReal, buildDir) && buildDir !== this.rootReal;\n    return {\n      projectRoot: this.rootReal,\n      trusted: this.config.trusted,\n      mainFile: this.mainFile,\n      mainSource: this.mainSource,\n      engine: this.config.engine,\n      compileMode: this.config.compileMode,\n      latexmkPath,\n      engineBinary,\n      synctexPath,\n      command,\n      buildDir,\n      stateDir: this.stateDir,\n      shellEscape: false,\n      latexmkrc: false,\n      synctex: true,\n      buildDirOutsideProject,\n      watched: this.watcher !== null\n    };\n  }\n  getPdfInfo() {\n    const success = this.lastSuccess;\n    if (!success || this.isInNestedProject(success.mainFile)) return null;\n    return {\n      rev: success.rev,\n      mainFile: success.mainFile,\n      engine: success.engine,\n      builtAt: success.builtAt,\n      hasSynctex: success.hasSynctex,\n      stale: this.compile.pdfStale || success.mainFile !== this.mainFile || success.engine !== this.config.engine\n    };\n  }\n  getState() {\n    return {\n      projectRoot: this.rootReal,\n      projectName: this.projectName,\n      trusted: this.config.trusted,\n      config: { ...this.config },\n      mainFiles: this.mainCandidates.map((c) => ({ ...c })),\n      mainFile: this.mainFile,\n      mainSource: this.mainSource,\n      files: cloneFileNodes(this.files),\n      sourceFiles: [...this.sourceFiles],\n      wordSourceRevision: this.index.texRevision,\n      outline: this.outline.map((o) => ({ ...o })),\n      compile: {\n        ...this.compile,\n        diagnostics: this.compile.diagnostics.map((d) => ({ ...d })),\n        lastSuccess: this.compile.lastSuccess ? { ...this.compile.lastSuccess } : null\n      },\n      pdf: this.getPdfInfo(),\n      updatedAt: Date.now(),\n      watchEnabled: this.watcher !== null,\n      serverVersion: this.serverVersion\n    };\n  }\n  getFullLog() {\n    return this.lastLog;\n  }\n  getLogTail() {\n    return this.compile.logTail;\n  }\n  /** See {@link RevisionStore.readRevisionRange}. */\n  readRevisionRange(rev, offset, length) {\n    return this.revisions.readRevisionRange(rev, offset, length);\n  }\n  /** See {@link RevisionStore.getRevisionFile}. */\n  getRevisionFile(rev, kind) {\n    return this.revisions.getRevisionFile(rev, kind);\n  }\n  /** See {@link RevisionStore.getRevisionMeta}. */\n  getRevisionMeta(rev) {\n    return this.revisions.getRevisionMeta(rev);\n  }\n  async close() {\n    if (this.closed) return;\n    this.closed = true;\n    this.clearExternalCompileTimer();\n    if (this.refreshTimer) clearTimeout(this.refreshTimer);\n    this.refreshTimer = null;\n    if (this.watcher) {\n      const watcher = this.watcher;\n      this.watcher = null;\n      try {\n        await watcher.close();\n      } catch {\n      }\n    }\n    const run = this.currentRun;\n    this.queued = false;\n    if (run) {\n      run.abort.abort();\n      try {\n        await run.promise;\n      } catch {\n      }\n    }\n    await Promise.all([this.configChain, this.refreshChain]);\n    this.notifyIdle();\n    this.emitter.removeAllListeners();\n  }\n};\nfunction collectUsefulDirs(files) {\n  const dirs = /* @__PURE__ */ new Set();\n  for (const rel of files) {\n    let idx = rel.indexOf("/");\n    while (idx !== -1) {\n      dirs.add(rel.slice(0, idx));\n      idx = rel.indexOf("/", idx + 1);\n    }\n  }\n  return [...dirs].sort((a, b) => a.localeCompare(b));\n}\nfunction cloneFileNodes(nodes) {\n  return nodes.map(\n    (node) => node.type === "dir" ? { ...node, children: cloneFileNodes(node.children ?? []) } : { ...node }\n  );\n}\nfunction normalizeNestedProjects(projects) {\n  if (!projects) return [];\n  const out = /* @__PURE__ */ new Set();\n  for (const raw of projects) {\n    if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_RELATIVE_PATH_LENGTH) continue;\n    let rel;\n    try {\n      rel = normalizeRelativePath(raw);\n    } catch {\n      continue;\n    }\n    if (rel === "." || rel !== raw) continue;\n    if (!isSafeRelativePath(rel) || isForbiddenRelativePath(rel)) continue;\n    out.add(rel);\n  }\n  return [...out].sort((a, b) => a.localeCompare(b));\n}\nfunction sameProjects(a, b) {\n  return a.length === b.length && a.every((value, index) => value === b[index]);\n}\nasync function resolveStateDir(stateDirInput, root) {\n  const stateDir = await canonicalizePath(stateDirInput);\n  for (const candidate of [stateDir, path9.resolve(stateDirInput)]) {\n    if (candidate === root || isInsideRoot(root, candidate)) {\n      throw new ProjectError(\n        "not_allowed",\n        "The state directory must not be inside the project source directory."\n      );\n    }\n  }\n  return stateDir;\n}\n\n// packages/core/src/workspace-session.ts\nimport { EventEmitter as EventEmitter3 } from "node:events";\nimport fs10 from "node:fs/promises";\nimport path11 from "node:path";\n\n// packages/core/src/workspace-discovery.ts\nimport fs9 from "node:fs/promises";\nimport path10 from "node:path";\n\n// packages/core/src/bounded-read.ts\nimport { constants as fsConstants } from "node:fs";\nimport fs8 from "node:fs/promises";\nvar NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;\nasync function readFileBounded(absPath, maxBytes) {\n  let handle;\n  try {\n    handle = await fs8.open(absPath, fsConstants.O_RDONLY | NOFOLLOW);\n  } catch {\n    return null;\n  }\n  try {\n    const stat4 = await handle.stat();\n    if (!stat4.isFile() || stat4.size > maxBytes) return null;\n    const capacity = stat4.size + 1;\n    const buf = Buffer.allocUnsafe(capacity);\n    let total = 0;\n    while (total < capacity) {\n      const { bytesRead } = await handle.read(buf, total, capacity - total, total);\n      if (bytesRead === 0) break;\n      total += bytesRead;\n    }\n    if (total > stat4.size || total > maxBytes) return null;\n    return buf.subarray(0, total);\n  } catch {\n    return null;\n  } finally {\n    await handle.close().catch(() => void 0);\n  }\n}\n\n// packages/core/src/workspace-discovery.ts\nvar MAX_SCAN_DEPTH = 16;\nvar MAX_SCAN_ENTRIES = 5e3;\nvar MAX_SCAN_TEX_FILES = 1e3;\nvar MAX_SCAN_TOTAL_TEX_BYTES = 64 * 1024 * 1024;\nvar MAX_TEX_FILE_BYTES = 5 * 1024 * 1024;\nvar MAX_PROJECTS = 100;\nvar MAX_FOLDERS = 200;\nfunction compareDirectory(a, b) {\n  if (a === b) return 0;\n  if (a === ".") return -1;\n  if (b === ".") return 1;\n  return a.localeCompare(b);\n}\nfunction directoryLabel(relDir) {\n  return relDir === "" ? "." : relDir;\n}\nfunction looksBinary(buf) {\n  if (buf.includes(0)) return true;\n  const n = Math.min(buf.length, 8192);\n  if (n === 0) return false;\n  let control = 0;\n  for (let i = 0; i < n; i++) {\n    const byte = buf[i];\n    if (byte < 9 || byte > 13 && byte < 32 || byte === 127) control++;\n  }\n  return control / n > 0.1;\n}\nasync function readBoundedTex(absPath) {\n  let before;\n  try {\n    before = await fs9.lstat(absPath);\n  } catch {\n    return null;\n  }\n  if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_TEX_FILE_BYTES) return null;\n  let real;\n  try {\n    real = await fs9.realpath(absPath);\n  } catch {\n    return null;\n  }\n  if (real !== absPath) return null;\n  return readFileBounded(absPath, MAX_TEX_FILE_BYTES);\n}\nfunction noteTexFolder(relDir, state) {\n  let current = directoryLabel(relDir);\n  for (; ; ) {\n    state.folderDirs.add(current);\n    if (current === ".") break;\n    const index = current.lastIndexOf("/");\n    current = index === -1 ? "." : current.slice(0, index);\n  }\n}\nasync function verifyDirectory(rootReal, absDir) {\n  let real;\n  try {\n    const stat4 = await fs9.lstat(absDir);\n    if (stat4.isSymbolicLink() || !stat4.isDirectory()) return false;\n    real = await fs9.realpath(absDir);\n  } catch {\n    return false;\n  }\n  return real === absDir && isInsideRoot(rootReal, real);\n}\nasync function visitDiscoveryDirectory(rootReal, absDir, relDir, depth, state) {\n  if (state.stopped) return;\n  if (relDir !== "" && !await verifyDirectory(rootReal, absDir)) return;\n  let entries;\n  try {\n    entries = await fs9.readdir(absDir, { withFileTypes: true });\n  } catch (err) {\n    const code = err.code;\n    if (code !== "ENOENT" && code !== "ENOTDIR") state.truncated = true;\n    return;\n  }\n  entries.sort((a, b) => a.name.localeCompare(b.name));\n  for (const entry of entries) {\n    if (state.stopped) return;\n    state.entries++;\n    if (state.entries > MAX_SCAN_ENTRIES) {\n      state.truncated = true;\n      state.stopped = true;\n      return;\n    }\n    if (!isSafePathSegment(entry.name) || isForbiddenSegment(entry.name)) continue;\n    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;\n    if (!isSafeRelativePath(rel) || isForbiddenRelativePath(rel)) continue;\n    if (entry.isSymbolicLink()) continue;\n    const abs = path10.join(absDir, entry.name);\n    if (entry.isDirectory()) {\n      if (hasGitMarker(abs)) continue;\n      if (depth + 1 > MAX_SCAN_DEPTH) {\n        state.truncated = true;\n        continue;\n      }\n      await visitDiscoveryDirectory(rootReal, abs, rel, depth + 1, state);\n    } else if (entry.isFile()) {\n      if (!rel.toLowerCase().endsWith(".tex")) continue;\n      noteTexFolder(relDir, state);\n      state.texFiles++;\n      if (state.texFiles > MAX_SCAN_TEX_FILES || state.texBytes >= MAX_SCAN_TOTAL_TEX_BYTES) {\n        state.truncated = true;\n        state.stopped = true;\n        return;\n      }\n      const buf = await readBoundedTex(abs);\n      if (!buf) continue;\n      state.texBytes += buf.length;\n      if (state.texBytes > MAX_SCAN_TOTAL_TEX_BYTES) {\n        state.truncated = true;\n        state.stopped = true;\n        return;\n      }\n      if (looksBinary(buf)) continue;\n      state.readableTex.push(rel);\n      let usable;\n      try {\n        usable = scoreMainCandidate(rel, buf.toString("utf8")) >= 0;\n      } catch {\n        usable = false;\n      }\n      if (usable) state.projects.add(directoryLabel(relDir));\n    }\n  }\n}\nasync function discoverWorkspace(rootReal) {\n  const failure = await checkRootIdentity(rootReal, null);\n  if (failure) throw new ProjectError(failure.code, failure.message);\n  const state = {\n    projects: /* @__PURE__ */ new Set(),\n    folderDirs: /* @__PURE__ */ new Set(),\n    readableTex: [],\n    truncated: false,\n    stopped: false,\n    entries: 0,\n    texFiles: 0,\n    texBytes: 0\n  };\n  await visitDiscoveryDirectory(rootReal, rootReal, "", 0, state);\n  const detected = [...state.projects].filter((dir) => dir === "." || isSafeRelativePath(dir) && !isForbiddenRelativePath(dir)).sort(compareDirectory);\n  let truncated = state.truncated;\n  if (detected.length > MAX_PROJECTS) truncated = true;\n  const projects = detected.slice(0, MAX_PROJECTS);\n  const detectedAll = new Set(detected);\n  const folderSet = new Set(\n    [...state.folderDirs].filter((dir) => dir === "." || isSafeRelativePath(dir) && !isForbiddenRelativePath(dir))\n  );\n  folderSet.add(".");\n  for (const project of detectedAll) {\n    folderSet.delete(project);\n    if (project === ".") continue;\n    const prefix = `${project}/`;\n    for (const folder of [...folderSet]) {\n      if (folder.startsWith(prefix)) folderSet.delete(folder);\n    }\n  }\n  const folderList = [...folderSet].sort(compareDirectory);\n  if (folderList.length > MAX_FOLDERS) truncated = true;\n  const folders = folderList.slice(0, MAX_FOLDERS);\n  const fallbackFiles = projects.length ? [] : state.readableTex.filter((file) => folders.includes(path10.posix.dirname(file)));\n  return { projects, folders, fallbackFiles, truncated };\n}\n\n// packages/core/src/workspace-session.ts\nfunction nextGeneration(current) {\n  if (!Number.isSafeInteger(current) || current < 1 || current >= Number.MAX_SAFE_INTEGER) return 2;\n  return current + 1;\n}\nfunction idleCompileState() {\n  return {\n    status: "idle",\n    running: false,\n    queued: false,\n    startedAt: null,\n    finishedAt: null,\n    exitCode: null,\n    mainFile: null,\n    engine: DEFAULT_PROJECT_CONFIG.engine,\n    diagnostics: [],\n    errorSummary: null,\n    logTail: "",\n    pdfRev: null,\n    lastSuccess: null,\n    runCount: 0,\n    pdfStale: false\n  };\n}\nfunction nestedProjectExcludes(selectedDir, projects) {\n  const excludes = [];\n  for (const project of projects) {\n    if (project === selectedDir) continue;\n    if (selectedDir === ".") {\n      if (project !== ".") excludes.push(project);\n    } else if (project.startsWith(`${selectedDir}/`)) {\n      excludes.push(project.slice(selectedDir.length + 1));\n    }\n  }\n  return [...new Set(excludes)].sort((a, b) => a.localeCompare(b));\n}\nvar WorkspaceSession = class _WorkspaceSession {\n  rootReal;\n  stateDir;\n  projectName;\n  serverVersion;\n  options;\n  emitter = new EventEmitter3();\n  childSession = null;\n  childToken = 0;\n  detachChild = null;\n  selection;\n  fallbackFiles = [];\n  closed = false;\n  closePromise = null;\n  chain = Promise.resolve();\n  constructor(options, rootReal, stateDir) {\n    this.rootReal = rootReal;\n    this.stateDir = stateDir;\n    this.projectName = path11.basename(rootReal) || rootReal;\n    this.serverVersion = options.serverVersion ?? version;\n    this.options = { ...options, root: rootReal, stateDir };\n    this.selection = {\n      directory: null,\n      projects: [],\n      folders: ["."],\n      generation: 1,\n      truncated: false\n    };\n  }\n  static async open(options) {\n    let root;\n    try {\n      root = await fs10.realpath(options.root);\n      if (!(await fs10.stat(root)).isDirectory()) throw new Error("not a directory");\n    } catch {\n      throw new ProjectError("not_found", "Workspace directory does not exist or cannot be accessed.");\n    }\n    const stateDir = await canonicalizePath(options.stateDir);\n    for (const candidate of [stateDir, path11.resolve(options.stateDir)]) {\n      if (candidate === root || isInsideRoot(root, candidate)) {\n        throw new ProjectError(\n          "not_allowed",\n          "The state directory must not be inside the project source directory."\n        );\n      }\n    }\n    const session = new _WorkspaceSession(options, root, stateDir);\n    await session.init();\n    return session;\n  }\n  async init() {\n    const scan = await discoverWorkspace(this.rootReal);\n    await this.applyScan(scan, true);\n  }\n  /** The real scoped child session for the currently selected project, or null when idle. */\n  get current() {\n    return this.childSession;\n  }\n  on(event, listener) {\n    this.emitter.on(event, listener);\n    return () => this.emitter.off(event, listener);\n  }\n  emitState() {\n    if (this.closed) return;\n    try {\n      this.emitter.emit("state", this.getState());\n    } catch {\n    }\n  }\n  emitEvent(event, payload) {\n    if (this.closed) return;\n    try {\n      this.emitter.emit(event, payload);\n    } catch {\n    }\n  }\n  attachChild(child, token) {\n    const active = () => !this.closed && this.childSession === child && this.childToken === token;\n    const offState = child.on("state", () => {\n      if (active()) this.emitState();\n    });\n    const offFile = child.on("file-changed", (event) => {\n      if (active()) this.emitEvent("file-changed", { ...event });\n    });\n    const offLog = child.on("compile-log", (chunk) => {\n      if (active()) this.emitEvent("compile-log", chunk);\n    });\n    return () => {\n      offState();\n      offFile();\n      offLog();\n    };\n  }\n  /** Selection checks do not need a deep copy of the project tree and build state. */\n  getSelection() {\n    return {\n      directory: this.selection.directory,\n      projects: [...this.selection.projects],\n      folders: [...this.selection.folders],\n      generation: this.selection.generation,\n      truncated: this.selection.truncated\n    };\n  }\n  ensureFolderChoice(selection, dir) {\n    if (selection.projects.includes(dir) || selection.folders.includes(dir)) return selection;\n    const others = selection.folders.filter((folder) => folder !== dir);\n    let truncated = selection.truncated;\n    let folders;\n    if (others.length >= MAX_FOLDERS) {\n      folders = [dir, ...others.slice(0, MAX_FOLDERS - 1)].sort(compareDirectory);\n      truncated = true;\n    } else {\n      folders = [dir, ...others].sort(compareDirectory);\n    }\n    return { ...selection, folders, truncated };\n  }\n  outwardFromChild(child) {\n    const state = child.getState();\n    return {\n      ...state,\n      projectRoot: this.rootReal,\n      projectName: this.projectName,\n      selection: this.getSelection(),\n      ...this.fallbackFiles.length ? { fallbackFiles: [...this.fallbackFiles] } : {}\n    };\n  }\n  idleState() {\n    return {\n      projectRoot: this.rootReal,\n      projectName: this.projectName,\n      trusted: false,\n      config: { ...DEFAULT_PROJECT_CONFIG },\n      mainFiles: [],\n      mainFile: null,\n      mainSource: "none",\n      files: [],\n      sourceFiles: [],\n      outline: [],\n      compile: idleCompileState(),\n      pdf: null,\n      updatedAt: Date.now(),\n      watchEnabled: false,\n      serverVersion: this.serverVersion,\n      selection: this.getSelection(),\n      ...this.fallbackFiles.length ? { fallbackFiles: [...this.fallbackFiles] } : {}\n    };\n  }\n  getState() {\n    if (this.childSession && this.selection.directory !== null) {\n      return this.outwardFromChild(this.childSession);\n    }\n    return this.idleState();\n  }\n  currentScope() {\n    return {\n      directory: this.selection.directory,\n      projects: this.selection.projects,\n      folders: this.selection.folders\n    };\n  }\n  isOfferedSelection(dir, scope) {\n    return dir === scope.directory || scope.projects.includes(dir) || scope.folders.includes(dir);\n  }\n  async validateDirectory(input, scope) {\n    if (typeof input !== "string") {\n      throw new ProjectError("invalid_path", "directory must be a string");\n    }\n    if (input.length === 0 || input.length > MAX_RELATIVE_PATH_LENGTH) {\n      throw new ProjectError("invalid_path", "directory is empty or too long");\n    }\n    let rel;\n    if (input === ".") {\n      rel = ".";\n    } else {\n      try {\n        rel = normalizeRelativePath(input);\n      } catch (err) {\n        if (err instanceof PathError) throw new ProjectError(err.code, err.message);\n        throw new ProjectError("invalid_path", "Invalid project directory.");\n      }\n      if (rel !== input) {\n        throw new ProjectError("invalid_path", "directory must be a normalized workspace-relative path");\n      }\n      if (isForbiddenRelativePath(rel)) {\n        throw new ProjectError("forbidden_path", "path is not accessible");\n      }\n      if (!isSafeRelativePath(rel)) {\n        throw new ProjectError("invalid_path", "directory is not a valid workspace-relative path");\n      }\n      let current = this.rootReal;\n      for (const segment of rel.split("/")) {\n        current = path11.join(current, segment);\n        if (hasGitMarker(current)) {\n          throw new ProjectError("forbidden_path", "path is inside a nested repository and is not accessible");\n        }\n      }\n    }\n    const expected = rel === "." ? this.rootReal : path11.join(this.rootReal, ...rel.split("/"));\n    if (rel !== "." && !isInsideRoot(this.rootReal, expected)) {\n      throw new ProjectError("outside_project", "path escapes the workspace root");\n    }\n    let stat4;\n    try {\n      stat4 = await fs10.lstat(expected);\n    } catch {\n      throw new ProjectError("not_found", "Selected folder does not exist.");\n    }\n    if (stat4.isSymbolicLink()) {\n      throw await this.symlinkSelectionError(expected);\n    }\n    if (!stat4.isDirectory()) {\n      throw new ProjectError("not_allowed", "Selected path is not a directory.");\n    }\n    let real;\n    try {\n      real = await fs10.realpath(expected);\n    } catch {\n      throw new ProjectError("not_found", "Selected folder does not exist.");\n    }\n    if (!isInsideRoot(this.rootReal, real) && (rel !== "." || real !== expected)) {\n      throw new ProjectError("outside_project", "symbolic link escapes the workspace root");\n    }\n    if (real !== expected) {\n      throw new ProjectError("symlink", "symbolic links are not allowed in the workspace selection");\n    }\n    if (!this.isOfferedSelection(rel, scope)) {\n      throw new ProjectError("not_allowed", "Selected folder is not an offered project or folder.");\n    }\n    return rel;\n  }\n  async symlinkSelectionError(expected) {\n    let real;\n    try {\n      real = await fs10.realpath(expected);\n    } catch {\n      real = null;\n    }\n    if (real !== null && !isInsideRoot(this.rootReal, real)) {\n      return new ProjectError("outside_project", "symbolic link escapes the workspace root");\n    }\n    return new ProjectError("symlink", "symbolic links are not allowed in the workspace selection");\n  }\n  async validateDirectorySafe(input, scope) {\n    try {\n      await this.validateDirectory(input, scope);\n      return true;\n    } catch {\n      return false;\n    }\n  }\n  expectedChildRoot(dir) {\n    return dir === "." ? this.rootReal : path11.join(this.rootReal, ...dir.split("/"));\n  }\n  async openChild(dir, scope) {\n    await this.validateDirectory(dir, scope);\n    const expected = this.expectedChildRoot(dir);\n    const child = await ProjectSession.openScoped(\n      {\n        root: expected,\n        stateDir: this.stateDir,\n        configStore: this.options.configStore,\n        externalDebounceMs: this.options.externalDebounceMs,\n        serverVersion: this.options.serverVersion,\n        watch: this.options.watch\n      },\n      {\n        workspaceAnchor: this.rootReal,\n        nestedProjects: nestedProjectExcludes(dir, scope.projects)\n      }\n    );\n    const stillValid = await this.validateDirectorySafe(dir, scope);\n    if (child.rootReal !== expected || !stillValid) {\n      await child.close().catch(() => void 0);\n      throw new ProjectError("outside_project", "The selected folder changed while opening.");\n    }\n    return child;\n  }\n  async attachNewChild(dir, scope) {\n    let child;\n    try {\n      child = await this.openChild(dir, scope);\n    } catch {\n      return false;\n    }\n    if (this.closed) {\n      await child.close().catch(() => void 0);\n      return false;\n    }\n    this.childSession = child;\n    this.childToken++;\n    this.detachChild = this.attachChild(child, this.childToken);\n    return true;\n  }\n  async disposeChild() {\n    const oldChild = this.childSession;\n    const detach = this.detachChild;\n    this.childSession = null;\n    this.detachChild = null;\n    if (detach) detach();\n    if (oldChild) await oldChild.close().catch(() => void 0);\n  }\n  enqueue(task) {\n    const run = this.chain.then(task);\n    this.chain = run.then(\n      () => void 0,\n      () => void 0\n    );\n    return run;\n  }\n  /**\n   * Explicit project selection. `generation` must match the current selection generation so\n   * stale panel choices cannot switch projects after a refresh or invalidation.\n   */\n  selectProject(directory, generation) {\n    if (this.closed) {\n      return Promise.reject(new ProjectError("bad_request", "Workspace session is closed."));\n    }\n    return this.enqueue(() => this.doSelectProject(directory, generation));\n  }\n  async doSelectProject(directoryInput, generation) {\n    if (this.closed) throw new ProjectError("bad_request", "Workspace session is closed.");\n    if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation <= 0 || generation !== this.selection.generation) {\n      throw new ProjectError("conflict", "Project selection changed. Refresh and try again.");\n    }\n    const scope = this.currentScope();\n    let dir;\n    try {\n      dir = await this.validateDirectory(directoryInput, scope);\n    } catch (err) {\n      if (typeof directoryInput === "string" && directoryInput === this.selection.directory && this.childSession !== null) {\n        await this.disposeChild();\n        this.selection = {\n          ...this.selection,\n          directory: null,\n          generation: nextGeneration(this.selection.generation)\n        };\n        if (!this.closed) this.emitState();\n      }\n      throw err;\n    }\n    if (this.closed) throw new ProjectError("bad_request", "Workspace session is closed.");\n    if (dir === this.selection.directory) {\n      if (!this.childSession) {\n        const child = await this.openChild(dir, scope);\n        if (this.closed) {\n          await child.close().catch(() => void 0);\n          throw new ProjectError("bad_request", "Workspace session is closed.");\n        }\n        this.childSession = child;\n        this.childToken++;\n        this.detachChild = this.attachChild(child, this.childToken);\n        this.emitState();\n      }\n      return this.getState();\n    }\n    const newChild = await this.openChild(dir, scope);\n    if (this.closed) {\n      await newChild.close().catch(() => void 0);\n      throw new ProjectError("bad_request", "Workspace session is closed.");\n    }\n    const oldChild = this.childSession;\n    const oldDetach = this.detachChild;\n    this.detachChild = null;\n    if (oldDetach) oldDetach();\n    this.childSession = newChild;\n    this.childToken++;\n    this.detachChild = this.attachChild(newChild, this.childToken);\n    this.selection = this.ensureFolderChoice(\n      {\n        ...this.selection,\n        directory: dir,\n        generation: nextGeneration(this.selection.generation)\n      },\n      dir\n    );\n    this.emitState();\n    if (oldChild) await oldChild.close().catch(() => void 0);\n    return this.getState();\n  }\n  /** Rescans the workspace for nested projects and refreshes the selected child session. */\n  refreshDerived() {\n    if (this.closed) return Promise.resolve();\n    return this.enqueue(() => this.doRefreshDerived());\n  }\n  async doRefreshDerived() {\n    if (this.closed) return;\n    let scan;\n    try {\n      scan = await discoverWorkspace(this.rootReal);\n    } catch {\n      if (this.closed) return;\n      await this.disposeChild();\n      this.fallbackFiles = [];\n      this.selection = {\n        directory: null,\n        projects: [],\n        folders: ["."],\n        generation: nextGeneration(this.selection.generation),\n        truncated: false\n      };\n      if (!this.closed) this.emitState();\n      return;\n    }\n    if (this.closed) return;\n    await this.applyScan(scan, false);\n  }\n  async applyScan(scan, initial) {\n    let selection = {\n      directory: this.selection.directory,\n      projects: scan.projects,\n      folders: scan.folders,\n      generation: this.selection.generation,\n      truncated: scan.truncated\n    };\n    let selectionChanged = false;\n    const scopeFor = (directory) => ({\n      directory,\n      projects: selection.projects,\n      folders: selection.folders\n    });\n    const selected = selection.directory;\n    if (selected !== null) {\n      const scope = scopeFor(selected);\n      let valid = await this.validateDirectorySafe(selected, scope);\n      let reopened = false;\n      if (valid && !this.childSession) {\n        valid = await this.attachNewChild(selected, scope);\n        reopened = valid;\n      }\n      if (valid && this.childSession) {\n        if (!reopened) {\n          try {\n            await this.childSession.setNestedProjects(nestedProjectExcludes(selected, selection.projects));\n            await this.childSession.refreshDerived();\n          } catch {\n          }\n        }\n        if (!await this.validateDirectorySafe(selected, scope)) valid = false;\n      }\n      if (!valid) {\n        await this.disposeChild();\n        selection = { ...selection, directory: null };\n        selectionChanged = true;\n      } else {\n        selection = this.ensureFolderChoice({ ...selection, directory: selected }, selected);\n      }\n    }\n    if (this.closed) return;\n    if (selection.directory === null && !this.childSession && !selection.truncated && selection.projects.length === 1) {\n      const dir = selection.projects[0];\n      const scope = scopeFor(dir);\n      if (await this.validateDirectorySafe(dir, scope)) {\n        if (await this.attachNewChild(dir, scope)) {\n          selection = this.ensureFolderChoice({ ...selection, directory: dir }, dir);\n          selectionChanged = true;\n        }\n      }\n    }\n    if (selectionChanged && !initial) {\n      selection = { ...selection, generation: nextGeneration(this.selection.generation) };\n    }\n    this.selection = selection;\n    this.fallbackFiles = scan.fallbackFiles;\n    if (!this.closed) this.emitState();\n  }\n  async close() {\n    if (this.closePromise) return this.closePromise;\n    this.closed = true;\n    const run = async () => {\n      await this.chain.catch(() => void 0);\n      await this.disposeChild();\n      if (this.selection.directory !== null) {\n        this.selection = { ...this.selection, directory: null };\n      }\n      this.emitter.removeAllListeners();\n    };\n    this.closePromise = run().catch(() => void 0);\n    return this.closePromise;\n  }\n};\n\n// packages/server/src/server.ts\nvar MAX_BODY = 6 * 1024 * 1024;\nvar MUTATING_METHODS = /* @__PURE__ */ new Set(["POST", "PUT", "PATCH", "DELETE"]);\nvar MAX_TEX_CANDIDATES = 64;\nvar HASH_RE = /^[0-9a-f]{64}$/;\nvar MAX_SELECTION_DIRECTORY_LENGTH = 1024;\nvar GENERATION_HEADER = "x-texpane-generation";\nfunction json(res, status, body) {\n  const data = Buffer.from(JSON.stringify(body));\n  res.writeHead(status, {\n    "Content-Type": "application/json; charset=utf-8",\n    "Content-Length": String(data.length),\n    "Cache-Control": "no-store"\n  });\n  res.end(data);\n}\nfunction securityHeaders() {\n  return {\n    "X-Content-Type-Options": "nosniff",\n    "Referrer-Policy": "no-referrer",\n    "X-Frame-Options": "DENY",\n    "Cross-Origin-Resource-Policy": "same-origin",\n    "Content-Security-Policy": "default-src \'none\'; frame-ancestors \'none\'; base-uri \'none\'; form-action \'none\'"\n  };\n}\nfunction safeEqual(a, b) {\n  const ha = crypto3.createHash("sha256").update(a).digest();\n  const hb = crypto3.createHash("sha256").update(b).digest();\n  return crypto3.timingSafeEqual(ha, hb);\n}\nvar HttpError = class extends Error {\n  status;\n  code;\n  constructor(status, code, message) {\n    super(message);\n    this.status = status;\n    this.code = code;\n  }\n};\nfunction mapError(err) {\n  if (err instanceof ProjectError) {\n    const map = {\n      invalid_path: 400,\n      bad_request: 400,\n      forbidden_path: 403,\n      outside_project: 403,\n      not_allowed: 403,\n      symlink: 403,\n      not_found: 404,\n      untrusted: 409,\n      no_main: 409,\n      conflict: 409,\n      too_large: 413,\n      sync_unavailable: 404,\n      tool_missing: 500,\n      compile_failed: 500,\n      no_project: 409,\n      stale_generation: 409,\n      invalid_selection: 400\n    };\n    return {\n      status: map[err.code] ?? 500,\n      body: { error: { code: err.code, message: err.message, details: err.details } }\n    };\n  }\n  if (err instanceof HttpError) {\n    return { status: err.status, body: { error: { code: err.code, message: err.message } } };\n  }\n  return {\n    status: 500,\n    body: { error: { code: "internal", message: "Internal server error." } }\n  };\n}\nasync function readJsonBody(req) {\n  const contentType = (req.headers["content-type"] ?? "").toLowerCase();\n  if (!contentType.startsWith("application/json")) {\n    throw new HttpError(415, "unsupported_media_type", "Expected application/json.");\n  }\n  const chunks = [];\n  let total = 0;\n  for await (const chunk of req) {\n    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);\n    total += buf.length;\n    if (total > MAX_BODY) throw new HttpError(413, "payload_too_large", "Request body too large.");\n    chunks.push(buf);\n  }\n  if (total === 0) return {};\n  try {\n    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));\n    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {\n      throw new Error("not object");\n    }\n    return parsed;\n  } catch {\n    throw new HttpError(400, "invalid_json", "Invalid JSON request body.");\n  }\n}\nfunction parseSelectionDirectory(value) {\n  if (typeof value !== "string" || value.length === 0 || value.length > MAX_SELECTION_DIRECTORY_LENGTH) {\n    throw new HttpError(400, "invalid_params", "A safe workspace-relative project directory is required.");\n  }\n  for (let i = 0; i < value.length; i += 1) {\n    const code = value.charCodeAt(i);\n    if (code < 32 || code === 127) {\n      throw new HttpError(400, "invalid_params", "A safe workspace-relative project directory is required.");\n    }\n  }\n  if (value === ".") return ".";\n  if (value.includes("\\\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {\n    throw new HttpError(400, "invalid_params", "A safe workspace-relative project directory is required.");\n  }\n  const segments = value.split("/");\n  if (segments.some(\n    (segment) => segment.length === 0 || segment === "." || segment === ".." || isForbiddenSegment(segment)\n  )) {\n    throw new HttpError(400, "invalid_params", "A safe workspace-relative project directory is required.");\n  }\n  return segments.join("/");\n}\nfunction parseSelectionGeneration(value) {\n  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {\n    throw new HttpError(400, "invalid_params", "A valid workspace selection generation is required.");\n  }\n  return value;\n}\nvar TexPaneServer = class {\n  options;\n  server;\n  workspaceSession;\n  wordCounters = /* @__PURE__ */ new WeakMap();\n  selectionChain = Promise.resolve();\n  token;\n  sockets = /* @__PURE__ */ new Set();\n  sseClients = /* @__PURE__ */ new Set();\n  actualPort = 0;\n  allowedHosts = /* @__PURE__ */ new Set();\n  allowedOrigins = /* @__PURE__ */ new Set();\n  closing = false;\n  constructor(options) {\n    const host = options.host ?? "127.0.0.1";\n    if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {\n      throw new Error("TeXPane requires a loopback address.");\n    }\n    this.options = {\n      ...options,\n      host,\n      port: options.port ?? 0,\n      watch: options.watch !== false\n    };\n    this.token = options.token ?? crypto3.randomBytes(24).toString("base64url");\n    this.server = http.createServer((req, res) => {\n      void this.handle(req, res).catch((err) => {\n        if (!res.headersSent) {\n          const mapped = mapError(err);\n          json(res, mapped.status, mapped.body);\n        } else {\n          res.end();\n        }\n      });\n    });\n    this.server.on("connection", (socket) => {\n      this.sockets.add(socket);\n      socket.on("close", () => this.sockets.delete(socket));\n    });\n  }\n  get url() {\n    return `http://127.0.0.1:${this.actualPort}/`;\n  }\n  get info() {\n    return {\n      port: this.actualPort,\n      host: "127.0.0.1",\n      url: this.url,\n      token: this.token,\n      projectRoot: this.workspaceSession?.rootReal ?? this.options.projectRoot,\n      stateDir: this.options.stateDir,\n      version\n    };\n  }\n  async start() {\n    const sessionOptions = {\n      root: this.options.projectRoot,\n      stateDir: this.options.stateDir,\n      watch: this.options.watch,\n      externalDebounceMs: this.options.externalDebounceMs,\n      serverVersion: version\n    };\n    this.workspaceSession = await WorkspaceSession.open(sessionOptions);\n    await new Promise((resolve3, reject) => {\n      const onError = (err) => reject(err);\n      this.server.once("error", onError);\n      this.server.listen(this.options.port, this.options.host, () => {\n        this.server.off("error", onError);\n        const addr = this.server.address();\n        if (!addr || typeof addr === "string") {\n          reject(new Error("Could not determine the listening port."));\n          return;\n        }\n        this.actualPort = addr.port;\n        const hosts = [`127.0.0.1:${this.actualPort}`, `localhost:${this.actualPort}`];\n        if (this.options.host === "::1") hosts.push(`[::1]:${this.actualPort}`);\n        this.allowedHosts = new Set(hosts);\n        this.allowedOrigins = new Set(hosts.map((h) => `http://${h}`));\n        resolve3();\n      });\n    });\n    return this.info;\n  }\n  async close() {\n    if (this.closing) return;\n    this.closing = true;\n    for (const res of this.sseClients) {\n      try {\n        res.end();\n      } catch {\n      }\n    }\n    this.sseClients.clear();\n    for (const socket of this.sockets) {\n      try {\n        socket.destroy();\n      } catch {\n      }\n    }\n    await new Promise((resolve3) => {\n      this.server.close(() => resolve3());\n    });\n    await this.workspaceSession?.close();\n  }\n  requestedGeneration(req) {\n    const raw = req.headers[GENERATION_HEADER];\n    if (raw === void 0) return void 0;\n    if (typeof raw !== "string" || !/^[1-9][0-9]*$/.test(raw)) {\n      throw new HttpError(400, "invalid_params", "A valid workspace selection generation is required.");\n    }\n    const value = Number(raw);\n    if (!Number.isSafeInteger(value) || value < 1) {\n      throw new HttpError(400, "invalid_params", "A valid workspace selection generation is required.");\n    }\n    return value;\n  }\n  /**\n   * Captures the selected child for one request. An explicit generation header\n   * pins the request to the selection the caller acted on; mutating actions require it so a\n   * delayed request can never be applied to a different project selected in the meantime.\n   */\n  captureTarget(req, requireGeneration = false) {\n    const workspace = this.workspaceSession;\n    const state = workspace.getState();\n    const selection = state.selection;\n    const child = workspace.current;\n    if (!child || !selection || selection.directory === null) {\n      throw new HttpError(409, "no_project", "No LaTeX project is selected in this workspace.");\n    }\n    const expected = this.requestedGeneration(req);\n    if (requireGeneration && expected === void 0) {\n      throw new HttpError(409, "stale_generation", "A project selection generation is required.");\n    }\n    if (expected !== void 0 && expected !== selection.generation) {\n      throw new HttpError(409, "stale_generation", "The selected project changed. Reload and try again.");\n    }\n    return { child, generation: selection.generation };\n  }\n  assertTargetCurrent(target) {\n    const state = this.workspaceSession.getState();\n    if (this.workspaceSession.current !== target.child || !state.selection || state.selection.directory === null || state.selection.generation !== target.generation) {\n      throw new HttpError(409, "stale_generation", "The selected project changed. Reload and try again.");\n    }\n    return target.child;\n  }\n  counterFor(child) {\n    let counter = this.wordCounters.get(child);\n    if (!counter) {\n      counter = new ProjectWordCounter(child);\n      this.wordCounters.set(child, counter);\n    }\n    return counter;\n  }\n  selectWorkspaceProject(workspace, request) {\n    const run = this.selectionChain.then(async () => {\n      const before = workspace.getState();\n      if (!before.selection || before.selection.generation !== request.generation) {\n        throw new HttpError(409, "stale_generation", "The workspace selection changed. Reload and try again.");\n      }\n      let selected;\n      try {\n        selected = await workspace.selectProject(request.directory, request.generation);\n      } catch (err) {\n        if (err instanceof ProjectError && err.code === "conflict") {\n          throw new HttpError(409, "stale_generation", "The workspace selection changed. Reload and try again.");\n        }\n        throw err;\n      }\n      const latest = workspace.getState();\n      if (!selected.selection || selected.selection.directory !== request.directory || !latest.selection || latest.selection.directory !== request.directory || latest.selection.generation !== selected.selection.generation || workspace.current === null) {\n        throw new HttpError(409, "stale_generation", "The workspace selection changed. Reload and try again.");\n      }\n      return selected;\n    });\n    this.selectionChain = run.then(\n      () => void 0,\n      () => void 0\n    );\n    return run;\n  }\n  // -------------------------------------------------------------- request guards\n  validateHost(req) {\n    const host = (req.headers.host ?? "").toLowerCase();\n    if (!host || !this.allowedHosts.has(host)) {\n      throw new HttpError(403, "bad_host", "Invalid Host header.");\n    }\n    const origin = req.headers.origin;\n    if (typeof origin === "string" && origin.length > 0) {\n      if (!this.allowedOrigins.has(origin.toLowerCase())) {\n        throw new HttpError(403, "bad_origin", "Invalid origin.");\n      }\n    }\n    const site = req.headers["sec-fetch-site"];\n    if (typeof site === "string" && site !== "same-origin" && site !== "none") {\n      throw new HttpError(403, "bad_fetch_site", "Cross-site request denied.");\n    }\n  }\n  isAuthenticated(req) {\n    const auth = req.headers.authorization;\n    if (typeof auth === "string" && auth.startsWith("Bearer ")) {\n      const bearer = auth.slice(7).trim();\n      if (safeEqual(bearer, this.token)) return true;\n    }\n    return false;\n  }\n  requireAuth(req) {\n    if (!this.isAuthenticated(req)) {\n      throw new HttpError(401, "unauthorized", "Authentication required.");\n    }\n  }\n  requireMutationGuard(req) {\n    if (req.headers["x-texpane-request"] !== "1") {\n      throw new HttpError(403, "missing_request_header", "Missing TeXPane request header.");\n    }\n  }\n  // -------------------------------------------------------------- routing\n  async handle(req, res) {\n    this.validateHost(req);\n    const method = (req.method ?? "GET").toUpperCase();\n    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);\n    const pathname = url.pathname;\n    if (!pathname.startsWith("/api/")) throw new HttpError(404, "not_found", "Endpoint not found.");\n    for (const [key, value] of Object.entries(securityHeaders())) res.setHeader(key, value);\n    if (MUTATING_METHODS.has(method)) this.requireMutationGuard(req);\n    await this.handleApi(req, res, method, pathname, url);\n  }\n  async handleApi(req, res, method, pathname, url) {\n    if (pathname === "/api/health" && method === "GET") {\n      json(res, 200, {\n        ok: true,\n        name: "texpane",\n        version,\n        protocol: REMOTE_PROTOCOL_VERSION,\n        auth: this.isAuthenticated(req)\n      });\n      return;\n    }\n    this.requireAuth(req);\n    if (pathname === "/api/state" && method === "GET") {\n      json(res, 200, this.workspaceSession.getState());\n      return;\n    }\n    if (pathname === "/api/select-project" && method === "POST") {\n      const workspace = this.workspaceSession;\n      const body = await readJsonBody(req);\n      const request = {\n        directory: parseSelectionDirectory(body.directory),\n        generation: parseSelectionGeneration(body.generation)\n      };\n      const state = await this.selectWorkspaceProject(workspace, request);\n      json(res, 200, { state });\n      return;\n    }\n    if (pathname === "/api/tex-candidates" && method === "GET") {\n      const target = this.captureTarget(req);\n      const hash = url.searchParams.get("hash") ?? "";\n      if (!HASH_RE.test(hash)) {\n        throw new HttpError(400, "invalid_params", "Invalid content hash.");\n      }\n      const all = target.child.findTexCandidates(hash);\n      const candidates = all.filter((file) => typeof file === "string" && file.toLowerCase().endsWith(".tex")).slice(0, MAX_TEX_CANDIDATES);\n      json(res, 200, { hash, candidates, truncated: all.length > MAX_TEX_CANDIDATES });\n      return;\n    }\n    if (pathname === "/api/refresh" && method === "POST") {\n      const workspace = this.workspaceSession;\n      await readJsonBody(req);\n      await workspace.refreshDerived();\n      json(res, 200, { state: workspace.getState() });\n      return;\n    }\n    if (pathname === "/api/word-count" && method === "POST") {\n      const target = this.captureTarget(req, true);\n      const body = await readJsonBody(req);\n      this.assertTargetCurrent(target);\n      let file;\n      if (body.file !== void 0) {\n        if (typeof body.file !== "string" || body.file.length === 0) {\n          throw new HttpError(400, "invalid_params", "Open a source file in TeXPane.");\n        }\n        try {\n          file = normalizeRelativePath(body.file);\n        } catch {\n          throw new HttpError(400, "invalid_params", "Open a source file in TeXPane.");\n        }\n      }\n      if (body.refresh !== void 0 && typeof body.refresh !== "boolean") {\n        throw new HttpError(400, "invalid_params", "Invalid word count refresh flag.");\n      }\n      const refresh = body.refresh === true;\n      const child = target.child;\n      try {\n        const report = await this.counterFor(child).count(file, refresh);\n        this.assertTargetCurrent(target);\n        json(res, 200, { report });\n      } catch (err) {\n        this.assertTargetCurrent(target);\n        if (err instanceof ProjectError) throw err;\n        if (err instanceof Error && (err.message === "Open a source file in TeXPane." || err.message === "Select a main document.")) {\n          throw new HttpError(400, "invalid_params", err.message);\n        }\n        throw err;\n      }\n      return;\n    }\n    if (pathname === "/api/config" && method === "PATCH") {\n      const target = this.captureTarget(req, true);\n      const body = await readJsonBody(req);\n      this.assertTargetCurrent(target);\n      const patch = {};\n      if ("main" in body) patch.main = body.main;\n      if ("engine" in body) patch.engine = body.engine;\n      if ("compileMode" in body) patch.compileMode = body.compileMode;\n      if ("trusted" in body) patch.trusted = body.trusted;\n      let config;\n      try {\n        config = await target.child.updateConfig(patch);\n      } catch (err) {\n        this.assertTargetCurrent(target);\n        throw err;\n      }\n      this.assertTargetCurrent(target);\n      json(res, 200, { config, state: this.workspaceSession.getState() });\n      return;\n    }\n    if (pathname === "/api/file" && method === "GET") {\n      const target = this.captureTarget(req);\n      const rel = url.searchParams.get("path") ?? "";\n      let file;\n      try {\n        file = await target.child.readFile(rel);\n      } catch (err) {\n        this.assertTargetCurrent(target);\n        throw err;\n      }\n      this.assertTargetCurrent(target);\n      json(res, 200, file);\n      return;\n    }\n    if (pathname === "/api/file" && method === "PUT") {\n      throw new HttpError(403, "forbidden", "Only Orca can save source files.");\n    }\n    if (pathname === "/api/compile" && method === "POST") {\n      const target = this.captureTarget(req, true);\n      await readJsonBody(req);\n      this.assertTargetCurrent(target);\n      const info = target.child.enqueueCompile("manual");\n      this.assertTargetCurrent(target);\n      json(res, 202, { ...info, state: this.workspaceSession.getState() });\n      return;\n    }\n    if (pathname === "/api/compile/stop" && method === "POST") {\n      const target = this.captureTarget(req, true);\n      await readJsonBody(req);\n      this.assertTargetCurrent(target);\n      target.child.stopCompile();\n      this.assertTargetCurrent(target);\n      json(res, 200, { ok: true, state: this.workspaceSession.getState() });\n      return;\n    }\n    if (pathname === "/api/log" && method === "GET") {\n      const target = this.captureTarget(req);\n      json(res, 200, { log: target.child.getLogTail(), fullLog: target.child.getFullLog() });\n      return;\n    }\n    if (pathname.startsWith("/api/pdf/") && pathname.endsWith("/chunk") && method === "GET") {\n      const target = this.captureTarget(req);\n      const rest = pathname.slice("/api/pdf/".length);\n      let rev;\n      try {\n        rev = decodeURIComponent(rest.slice(0, -"/chunk".length));\n      } catch {\n        throw new HttpError(400, "invalid_params", "Invalid PDF revision identifier.");\n      }\n      if (!/^[a-z0-9][a-z0-9-]{3,63}$/.test(rev)) {\n        throw new HttpError(400, "invalid_params", "Invalid PDF revision identifier.");\n      }\n      const offsetRaw = url.searchParams.get("offset");\n      const lengthRaw = url.searchParams.get("length");\n      const offset = offsetRaw === null ? NaN : Number(offsetRaw);\n      const length = lengthRaw === null ? NaN : Number(lengthRaw);\n      if (!Number.isSafeInteger(offset) || offset < 0) {\n        throw new HttpError(400, "invalid_params", "Invalid PDF chunk offset.");\n      }\n      if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_REVISION_RANGE_BYTES) {\n        throw new HttpError(\n          400,\n          "invalid_params",\n          `PDF chunk length must be between 1 and ${MAX_REVISION_RANGE_BYTES} bytes.`\n        );\n      }\n      const child = this.assertTargetCurrent(target);\n      const current = child.getPdfInfo();\n      if (!current) {\n        throw new HttpError(409, "no_pdf", "This project has no successfully compiled PDF yet.");\n      }\n      if (current.rev !== rev) {\n        throw new HttpError(409, "stale_revision", "The PDF revision has changed; refresh the preview.");\n      }\n      let range;\n      try {\n        range = await child.readRevisionRange(rev, offset, length);\n      } catch (err) {\n        this.assertTargetCurrent(target);\n        throw err;\n      }\n      this.assertTargetCurrent(target);\n      if (!range || range.bytes.length === 0 && range.offset < range.size) {\n        this.requireSyncRevision(target, rev);\n        throw new HttpError(404, "not_found", "That PDF revision does not exist or is incomplete.");\n      }\n      this.requireSyncRevision(target, rev);\n      json(res, 200, {\n        rev,\n        offset: range.offset,\n        size: range.size,\n        length: range.bytes.length,\n        base64: range.bytes.toString("base64")\n      });\n      return;\n    }\n    if (pathname === "/api/sync/forward" && method === "POST") {\n      const target = this.captureTarget(req);\n      const body = await readJsonBody(req);\n      this.assertTargetCurrent(target);\n      const file = typeof body.file === "string" ? body.file : "";\n      const line = typeof body.line === "number" ? body.line : NaN;\n      const column = typeof body.column === "number" ? body.column : 0;\n      const result = await this.withSyncRevision(\n        target,\n        body.rev,\n        () => target.child.forwardSync(file, line, column)\n      );\n      json(res, 200, { result });\n      return;\n    }\n    if (pathname === "/api/sync/reverse" && method === "POST") {\n      const target = this.captureTarget(req);\n      const body = await readJsonBody(req);\n      this.assertTargetCurrent(target);\n      const page = typeof body.page === "number" ? body.page : NaN;\n      const x = typeof body.x === "number" ? body.x : NaN;\n      const y = typeof body.y === "number" ? body.y : NaN;\n      const result = await this.withSyncRevision(target, body.rev, () => target.child.reverseSync(page, x, y));\n      json(res, 200, { result });\n      return;\n    }\n    if (pathname === "/api/events" && method === "GET") {\n      this.handleSse(req, res);\n      return;\n    }\n    throw new HttpError(404, "not_found", "Endpoint not found.");\n  }\n  /** When a client pins a SyncTeX lookup to a PDF revision, reject stale lookups. */\n  requireSyncRevision(target, value) {\n    if (value === void 0) return;\n    const child = this.assertTargetCurrent(target);\n    if (typeof value !== "string" || child.getPdfInfo()?.rev !== value) {\n      throw new HttpError(409, "stale_revision", "The PDF has been updated; locate again.");\n    }\n  }\n  /**\n   * Runs a SyncTeX lookup pinned to a revision and rechecks after it settles. A compile can\n   * finish while the lookup is in flight; both a late result and a late failure must report\n   * `stale_revision` instead of returning data or an error from the previous PDF.\n   */\n  async withSyncRevision(target, value, lookup) {\n    this.requireSyncRevision(target, value);\n    try {\n      const result = await lookup();\n      this.requireSyncRevision(target, value);\n      return result;\n    } catch (err) {\n      this.requireSyncRevision(target, value);\n      throw err;\n    }\n  }\n  handleSse(req, res) {\n    res.writeHead(200, {\n      "Content-Type": "text/event-stream; charset=utf-8",\n      "Cache-Control": "no-cache, no-transform",\n      Connection: "keep-alive",\n      "X-Accel-Buffering": "no"\n    });\n    res.write(": connected\\n\\n");\n    this.sseClients.add(res);\n    let closed = false;\n    const cleanup = () => {\n      if (closed) return;\n      closed = true;\n      clearInterval(heartbeat);\n      this.sseClients.delete(res);\n      offState();\n      offFile();\n      offLog();\n    };\n    const send = (event, payload) => {\n      if (closed) return;\n      try {\n        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);\n      } catch {\n        cleanup();\n      }\n    };\n    const workspace = this.workspaceSession;\n    const offState = workspace.on("state", (state) => send("state", state));\n    const offFile = workspace.on("file-changed", (evt) => send("file-changed", evt));\n    const offLog = workspace.on("compile-log", (chunk) => send("compile-log", { chunk }));\n    const heartbeat = setInterval(() => {\n      if (!closed) {\n        try {\n          res.write(": ping\\n\\n");\n        } catch {\n          cleanup();\n        }\n      }\n    }, 15e3);\n    req.on("close", cleanup);\n    res.on("close", cleanup);\n    send("state", this.workspaceSession.getState());\n  }\n};\nasync function startTexPaneServer(options) {\n  const server = new TexPaneServer(options);\n  const info = await server.start();\n  return { server, info };\n}\n\n// packages/server/src/managed.ts\nasync function main() {\n  const [projectRoot, stateDir, ...extra] = process.argv.slice(2);\n  if (!projectRoot || !stateDir || extra.length || !path12.isAbsolute(projectRoot) || !path12.isAbsolute(stateDir)) {\n    throw new Error("Expected absolute workspace and state directories.");\n  }\n  const { server, info } = await startTexPaneServer({ projectRoot, stateDir });\n  process.stdout.write(JSON.stringify(info) + "\\n");\n  let stopping = false;\n  const shutdown = async () => {\n    if (stopping) return;\n    stopping = true;\n    try {\n      await server.close();\n    } catch {\n    }\n    process.exit(0);\n  };\n  process.on("SIGINT", () => void shutdown());\n  process.on("SIGTERM", () => void shutdown());\n}\nmain().catch(() => {\n  console.error("Could not start the TeXPane workspace service.");\n  process.exit(1);\n});\n/*! Bundled license information:\n\nchokidar/esm/index.js:\n  (*! chokidar - MIT License (c) 2012 Paul Miller (paulmillr.com) *)\n*/\n' : void 0,
    "server"
  );
  const serverSha256 = embeddedString(
    true ? "d1d371b5afca7051e1d30bc51e6d9bb44a7b37b8196f69419802e0513ee9b0b3" : void 0,
    "server digest"
  );
  if (!SHA256_HEX_RE.test(launcherSha256) || !SHA256_HEX_RE.test(serverSha256)) {
    throw new Error("Managed remote asset digest is invalid.");
  }
  if (launcherSource.includes("\0") || !launcherSource.includes("texpane-remote")) {
    throw new Error("Managed remote launcher asset is invalid.");
  }
  const launcherBytes = Buffer.from(launcherSource, "utf8");
  if (sha256Hex3(launcherBytes) !== launcherSha256) {
    throw new Error("Managed remote launcher asset failed its integrity check.");
  }
  const payload = Buffer.from(serverSource, "utf8");
  if (payload.length === 0 || payload.length > MAX_PAYLOAD_BYTES) {
    throw new Error("Managed remote server asset is invalid.");
  }
  if (sha256Hex3(payload) !== serverSha256) {
    throw new Error("Managed remote server asset failed its integrity check.");
  }
  return { launcherSource, payload, sha256: serverSha256 };
}

// plugin/src/managed-ssh.ts
import { spawn as nodeSpawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

// plugin/src/remote-project-client.ts
var RemoteProjectError = class extends Error {
  code;
  status;
  constructor(code, message, status2) {
    super(message);
    this.name = "RemoteProjectError";
    this.code = code;
    this.status = status2;
  }
};
var REVISION_RE2 = /^[a-z0-9][a-z0-9-]{3,63}$/;
var MAX_ENDPOINT_URL_LENGTH = 2048;
var MAX_TOKEN_LENGTH = 4096;
var MAX_TEX_CANDIDATES = 64;
var MAX_SELECTION_DIRECTORY_LENGTH = 1024;
var MAX_SELECTION_ITEMS = 1024;
var DEFAULT_REQUEST_TIMEOUT_MS = 15e3;
var DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
var DEFAULT_RECONNECT_MS = 250;
var DEFAULT_MAX_RECONNECT_MS = 5e3;
var MAX_SSE_BUFFER_BYTES = 8 * 1024 * 1024;
var SKIPPABLE_FILE_ERRORS = /* @__PURE__ */ new Set([
  "not_found",
  "too_large",
  "not_allowed",
  "invalid_path",
  "outside_project",
  "forbidden_path",
  "symlink"
]);
var FATAL_STREAM_ERRORS = /* @__PURE__ */ new Set([
  "unauthorized",
  "forbidden",
  "bad_token",
  "bad_host",
  "bad_origin",
  "bad_fetch_site",
  "not_texpane",
  "protocol_unsupported",
  "project_mismatch",
  "version_mismatch",
  "unexpected_redirect",
  "invalid_response",
  "response_too_large",
  "not_found",
  "method_not_allowed"
]);
var ERROR_MESSAGES = {
  unauthorized: "Remote authentication failed; reconnect to start a new session.",
  bad_token: "Remote authentication failed; reconnect to start a new session.",
  forbidden: "The remote TeXPane service denied the request.",
  not_found: "The requested remote resource was not found.",
  stale_revision: "The remote PDF has been updated; try again.",
  no_pdf: "The remote project has no compiled PDF yet.",
  invalid_path: "The remote project path is invalid.",
  invalid_params: "The remote request was invalid.",
  bad_request: "The remote request was invalid.",
  not_allowed: "The remote project does not allow that file.",
  too_large: "The remote file is too large.",
  untrusted: "The remote project is not trusted for compilation.",
  no_main: "The remote project has no main document.",
  sync_unavailable: "The remote project has no PDF with SyncTeX data.",
  tool_missing: "A required TeX tool is missing on the remote host.",
  compile_failed: "The remote compilation failed.",
  conflict: "The remote file changed.",
  no_project: "No LaTeX project is selected in the remote workspace.",
  stale_generation: "The remote workspace selection changed; reload and try again.",
  protocol_unsupported: "The remote TeXPane service does not support the required remote protocol.",
  version_mismatch: "The remote TeXPane service version is not supported.",
  project_mismatch: "The remote TeXPane service is serving a different project than the configured workspace.",
  unexpected_redirect: "The remote service redirected an API request.",
  response_too_large: "The remote response exceeds the size limit.",
  invalid_response: "The remote TeXPane service returned an invalid response.",
  not_texpane: "The loopback service is not TeXPane.",
  timeout: "The remote TeXPane service did not respond in time.",
  aborted: "The remote request was cancelled.",
  unreachable: "Could not reach the remote TeXPane service."
};
function messageFor(code, status2) {
  return ERROR_MESSAGES[code] ?? `The remote TeXPane service rejected the request (HTTP ${status2}).`;
}
function statusCode(status2) {
  if (status2 === 401) return "unauthorized";
  if (status2 === 403) return "forbidden";
  if (status2 === 404) return "not_found";
  if (status2 === 405) return "method_not_allowed";
  return `http_${status2}`;
}
function normalizeRemoteEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== "object") {
    throw new RemoteProjectError("invalid_endpoint", "A remote TeXPane endpoint and token are required.");
  }
  const rawUrl = endpoint.url;
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > MAX_ENDPOINT_URL_LENGTH) {
    throw new RemoteProjectError("invalid_endpoint", "The remote TeXPane endpoint URL is invalid.");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new RemoteProjectError("invalid_endpoint", "The remote TeXPane endpoint URL is invalid.");
  }
  if (parsed.protocol !== "http:") {
    throw new RemoteProjectError("invalid_endpoint", "Remote TeXPane connections require local HTTP forwarding.");
  }
  if (parsed.hostname !== "127.0.0.1") {
    throw new RemoteProjectError("invalid_endpoint", "Remote TeXPane connections must use 127.0.0.1.");
  }
  if (parsed.username || parsed.password) {
    throw new RemoteProjectError("invalid_endpoint", "Credentials must not be embedded in the remote URL.");
  }
  if (parsed.search || parsed.hash) {
    throw new RemoteProjectError("invalid_endpoint", "Remote endpoints must not include a query or fragment.");
  }
  if (parsed.pathname !== "/") {
    throw new RemoteProjectError(
      "invalid_endpoint",
      "The remote TeXPane endpoint must be an origin without a path."
    );
  }
  if (!parsed.port) {
    throw new RemoteProjectError("invalid_endpoint", "The forwarded loopback port is required.");
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RemoteProjectError("invalid_endpoint", "The forwarded loopback port is invalid.");
  }
  const token = endpoint.token;
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH || !/^[\x21-\x7e]+$/.test(token)) {
    throw new RemoteProjectError("invalid_token", "The remote TeXPane token is invalid.");
  }
  return {
    baseUrl: `http://127.0.0.1:${port}/`,
    origin: `http://127.0.0.1:${port}`,
    port,
    token
  };
}
function normalizeExpectedProjectRoot(root) {
  if (typeof root !== "string" || root.length === 0 || root.length > 4096) {
    throw new RemoteProjectError("invalid_expected_root", "An exact remote project root is required.");
  }
  for (let i = 0; i < root.length; i += 1) {
    const code = root.charCodeAt(i);
    if (code < 32 || code === 127) {
      throw new RemoteProjectError("invalid_expected_root", "An exact remote project root is required.");
    }
  }
  return root;
}
function defaultSleep(ms, signal) {
  return new Promise((resolve3) => {
    if (signal.aborted) {
      resolve3();
      return;
    }
    let timer = null;
    const finish = () => {
      if (timer !== null) clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve3();
    };
    const onAbort = () => finish();
    timer = setTimeout(finish, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
async function cancelBody(response) {
  try {
    await response.body?.cancel();
  } catch {
  }
}
function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function isFiniteNonNegative(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function isSyncForward(value) {
  return isRecord(value) && typeof value.file === "string" && typeof value.line === "number" && typeof value.page === "number" && isFiniteNonNegative(value.x) && isFiniteNonNegative(value.y) && isFiniteNonNegative(value.width) && isFiniteNonNegative(value.height);
}
function isSyncReverse(value) {
  return isRecord(value) && typeof value.file === "string" && typeof value.line === "number" && (value.column === null || typeof value.column === "number");
}
function isTally(value) {
  return isRecord(value) && isFiniteNonNegative(value.en) && isFiniteNonNegative(value.zh);
}
function isWordStats(value) {
  if (!isRecord(value) || !isRecord(value.words)) return false;
  const words = value.words;
  return wordCategories.every((key) => isTally(words[key])) && isFiniteNonNegative(value.inlineMath) && isFiniteNonNegative(value.displayMath) && isFiniteNonNegative(value.figures) && isFiniteNonNegative(value.tables);
}
function isWordReport(value) {
  if (!isRecord(value)) return false;
  if (!isWordStats(value.stats) || !Array.isArray(value.sections) || !Array.isArray(value.notices)) {
    return false;
  }
  if (value.sections.length > 180 || value.usesBibliography !== void 0 && typeof value.usesBibliography !== "boolean")
    return false;
  if (!value.notices.every((notice) => typeof notice === "string" && notice.length <= 2048)) return false;
  if (!value.sections.every(
    (section) => isRecord(section) && typeof section.file === "string" && typeof section.line === "number" && typeof section.title === "string" && isWordStats(section.stats)
  )) {
    return false;
  }
  return true;
}
function isStringOrNull(value) {
  return value === null || typeof value === "string";
}
function normalizeGeneration(generation) {
  if (generation === void 0) return void 0;
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 1) {
    throw new RemoteProjectError("invalid_params", "A valid workspace selection generation is required.");
  }
  return generation;
}
function isSafeSelectionDirectory(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_SELECTION_DIRECTORY_LENGTH) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  if (value === ".") return true;
  if (value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  const segments = value.split("/");
  if (segments.some(
    (segment) => segment.length === 0 || segment === "." || segment === ".." || isForbiddenSegment(segment)
  )) {
    return false;
  }
  return segments.join("/") === value;
}
function isSelectionDirectoryList(value) {
  if (!Array.isArray(value) || value.length > MAX_SELECTION_ITEMS) return false;
  const seen = /* @__PURE__ */ new Set();
  for (const item of value) {
    if (!isSafeSelectionDirectory(item) || seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}
function isProjectSelection(value) {
  return isRecord(value) && (value.directory === null || isSafeSelectionDirectory(value.directory)) && isSelectionDirectoryList(value.projects) && isSelectionDirectoryList(value.folders) && typeof value.generation === "number" && Number.isSafeInteger(value.generation) && value.generation >= 1 && typeof value.truncated === "boolean";
}
function isFiniteNumberOrNull(value) {
  return value === null || typeof value === "number" && Number.isFinite(value);
}
function isEngine2(value) {
  return typeof value === "string" && ENGINES.includes(value);
}
function isCompileMode2(value) {
  return typeof value === "string" && COMPILE_MODES.includes(value);
}
function isProjectConfig(value) {
  return isRecord(value) && (value.main === null || typeof value.main === "string") && isEngine2(value.engine) && isCompileMode2(value.compileMode) && typeof value.trusted === "boolean";
}
function isMainCandidate(value) {
  return isRecord(value) && typeof value.file === "string" && typeof value.score === "number" && Number.isFinite(value.score) && (value.title === null || typeof value.title === "string");
}
function isOutlineItem(value) {
  return isRecord(value) && typeof value.level === "number" && Number.isFinite(value.level) && typeof value.title === "string" && typeof value.file === "string" && typeof value.line === "number" && Number.isFinite(value.line);
}
function isFileNode(value, depth = 0) {
  if (depth > 128 || !isRecord(value)) return false;
  if (typeof value.name !== "string" || typeof value.path !== "string" || value.type !== "file" && value.type !== "dir") {
    return false;
  }
  if (value.children === void 0) return true;
  return Array.isArray(value.children) && value.children.every((child) => isFileNode(child, depth + 1));
}
function isDiagnostic(value) {
  return isRecord(value) && (value.severity === "error" || value.severity === "warning") && typeof value.message === "string" && isStringOrNull(value.file) && isFiniteNumberOrNull(value.line) && isFiniteNumberOrNull(value.column) && (value.source === "latex" || value.source === "latexmk" || value.source === "texpane");
}
function isCompileSuccess(value) {
  return isRecord(value) && typeof value.rev === "string" && typeof value.mainFile === "string" && isEngine2(value.engine) && typeof value.at === "number" && Number.isFinite(value.at);
}
function isCompileState(value) {
  if (!isRecord(value)) return false;
  if (value.status !== "idle" && value.status !== "queued" && value.status !== "running" && value.status !== "success" && value.status !== "error" && value.status !== "stopped" || typeof value.running !== "boolean" || typeof value.queued !== "boolean" || !isFiniteNumberOrNull(value.startedAt) || !isFiniteNumberOrNull(value.finishedAt) || !isFiniteNumberOrNull(value.exitCode) || !isStringOrNull(value.mainFile) || !isEngine2(value.engine) || !Array.isArray(value.diagnostics) || !value.diagnostics.every(isDiagnostic) || !isStringOrNull(value.errorSummary) || typeof value.logTail !== "string" || !isStringOrNull(value.pdfRev) || !(value.lastSuccess === null || isCompileSuccess(value.lastSuccess)) || typeof value.runCount !== "number" || !Number.isFinite(value.runCount) || typeof value.pdfStale !== "boolean") {
    return false;
  }
  return true;
}
function isPdfInfo(value) {
  return isRecord(value) && typeof value.rev === "string" && typeof value.mainFile === "string" && isEngine2(value.engine) && typeof value.builtAt === "number" && Number.isFinite(value.builtAt) && typeof value.hasSynctex === "boolean" && typeof value.stale === "boolean";
}
function isProjectState(value) {
  return isRecord(value) && typeof value.projectRoot === "string" && value.projectRoot.length > 0 && typeof value.projectName === "string" && typeof value.trusted === "boolean" && isProjectConfig(value.config) && Array.isArray(value.mainFiles) && value.mainFiles.every(isMainCandidate) && isStringOrNull(value.mainFile) && (value.mainSource === "pinned" || value.mainSource === "auto" || value.mainSource === "none") && Array.isArray(value.files) && value.files.every((node) => isFileNode(node)) && (value.fallbackFiles === void 0 || Array.isArray(value.fallbackFiles) && value.fallbackFiles.length <= 1e3 && value.fallbackFiles.every((file) => typeof file === "string")) && Array.isArray(value.sourceFiles) && value.sourceFiles.every((file) => typeof file === "string") && Array.isArray(value.outline) && value.outline.every(isOutlineItem) && isCompileState(value.compile) && (value.pdf === null || isPdfInfo(value.pdf)) && typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) && (value.wordSourceRevision === void 0 || Number.isSafeInteger(value.wordSourceRevision) && Number(value.wordSourceRevision) >= 0) && typeof value.watchEnabled === "boolean" && typeof value.serverVersion === "string" && (value.selection === void 0 || isProjectSelection(value.selection));
}
function requestSignal(parent, timeoutMs) {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const clearTimer = () => clearTimeout(timer);
  return {
    controller,
    timedOut: () => timedOut,
    clearTimer,
    release: () => {
      clearTimer();
      parent?.removeEventListener("abort", onParentAbort);
    }
  };
}
var RemoteProjectClient = class {
  endpoint;
  expectedProjectRoot;
  requestTimeoutMs;
  maxResponseBytes;
  identity = null;
  constructor(options) {
    if (!options || typeof options !== "object") {
      throw new RemoteProjectError("invalid_options", "Remote project client options are required.");
    }
    this.endpoint = normalizeRemoteEndpoint(options.endpoint);
    this.expectedProjectRoot = normalizeExpectedProjectRoot(options.expectedProjectRoot);
    const timeout = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0 || timeout > 6e5) {
      throw new RemoteProjectError("invalid_options", "The remote request timeout is invalid.");
    }
    this.requestTimeoutMs = timeout;
    const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024) {
      throw new RemoteProjectError("invalid_options", "The remote response limit is invalid.");
    }
    this.maxResponseBytes = maxBytes;
  }
  /** The forwarded loopback origin; the bearer token is never exposed. */
  get origin() {
    return this.endpoint.origin;
  }
  /** Exact remote project root this client is bound to. */
  get projectRoot() {
    return this.expectedProjectRoot;
  }
  get connectedIdentity() {
    return this.identity ? { ...this.identity } : null;
  }
  /**
   * Preflights service identity and remote protocol support without credentials, then
   * authenticates via /api/state and verifies the exact project root and server version.
   * The health probe is only a protocol/identity preflight, not authentication.
   */
  async connect() {
    await this.preflight();
    await this.getState();
    return this.connectedIdentity;
  }
  async getState() {
    return this.remember(this.verifyState(await this.requestJson("GET", "api/state")));
  }
  async refresh() {
    return this.stateFrom("POST", "api/refresh", {});
  }
  /**
   * Selects the workspace project directory using the generation from the latest verified state.
   * The returned state is validated as a workspace state whose selection matches the request.
   */
  async selectProject(directory, generation) {
    if (!isSafeSelectionDirectory(directory)) {
      throw new RemoteProjectError("invalid_params", "A safe workspace-relative project directory is required.");
    }
    if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 1) {
      throw new RemoteProjectError("invalid_params", "A valid workspace selection generation is required.");
    }
    const data = await this.requestJson("POST", "api/select-project", { directory, generation });
    const state = this.verifyState(data.state);
    if (!state.selection || state.selection.directory !== directory) {
      throw new RemoteProjectError(
        "invalid_response",
        "The remote service returned an invalid project selection."
      );
    }
    return this.remember(state);
  }
  async wordCount(file, refresh = false, generation) {
    if (typeof refresh !== "boolean") {
      throw new RemoteProjectError("invalid_params", "Invalid word count refresh flag.");
    }
    const expectedGeneration = normalizeGeneration(generation);
    const body = { refresh };
    if (file !== void 0) body.file = this.normalizeProjectPath(file);
    const data = await this.requestJson("POST", "api/word-count", body, {
      generation: expectedGeneration
    });
    if (!isWordReport(data.report)) {
      throw new RemoteProjectError("invalid_response", "The remote service returned an invalid word count.");
    }
    return data.report;
  }
  async updateConfig(patch, generation) {
    const expectedGeneration = normalizeGeneration(generation);
    const input = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const body = {};
    for (const key of ["main", "engine", "compileMode", "trusted"]) {
      if (Object.prototype.hasOwnProperty.call(input, key)) {
        body[key] = input[key];
      }
    }
    if (typeof body.main === "string") {
      try {
        body.main = normalizeRelativePath(body.main);
      } catch {
        throw new RemoteProjectError("invalid_path", "The main file path is invalid.");
      }
    }
    const data = await this.requestJson("PATCH", "api/config", body, {
      generation: expectedGeneration
    });
    const state = this.verifyState(data.state);
    if (!isProjectConfig(data.config)) {
      throw new RemoteProjectError(
        "invalid_response",
        "The remote service returned invalid project configuration."
      );
    }
    return { config: data.config, state };
  }
  async compile(generation) {
    const expectedGeneration = normalizeGeneration(generation);
    return this.stateFrom("POST", "api/compile", {}, expectedGeneration);
  }
  async stopCompile(generation) {
    const expectedGeneration = normalizeGeneration(generation);
    return this.stateFrom("POST", "api/compile/stop", {}, expectedGeneration);
  }
  async getLog() {
    const data = await this.requestJson("GET", "api/log");
    if (typeof data.log !== "string" || typeof data.fullLog !== "string") {
      throw new RemoteProjectError("invalid_response", "The remote service returned an invalid compile log.");
    }
    return { log: data.log, fullLog: data.fullLog };
  }
  async readFile(relInput) {
    const rel = this.normalizeProjectPath(relInput);
    const data = await this.requestJson("GET", `api/file?path=${encodeURIComponent(rel)}`);
    if (data.path !== rel || typeof data.content !== "string" || typeof data.hash !== "string" || typeof data.size !== "number") {
      throw new RemoteProjectError("invalid_response", "The remote service returned invalid file content.");
    }
    return data;
  }
  /**
   * Queries the remote hash index for candidate .tex paths and revalidates only those candidates
   * against the bounded fingerprint. Only the content hash is sent; editor text and excerpts
   * never leave the client. Ambiguous matches are returned together rather than guessed.
   */
  async locateByFingerprint(fingerprint) {
    if (!isValidFingerprint(fingerprint)) {
      throw new RemoteProjectError(
        "invalid_params",
        "The document fingerprint is invalid or exceeds the length limit."
      );
    }
    const data = await this.requestJson("GET", `api/tex-candidates?hash=${fingerprint.hash}`);
    if (data.hash !== fingerprint.hash || !Array.isArray(data.candidates) || data.candidates.length > MAX_TEX_CANDIDATES || typeof data.truncated !== "boolean") {
      throw new RemoteProjectError("invalid_response", "The remote service returned invalid candidate paths.");
    }
    if (data.truncated) {
      throw new RemoteProjectError(
        "candidate_limit",
        "Too many remote files share this content hash; resolve the document manually."
      );
    }
    const invalidCandidates = () => new RemoteProjectError("invalid_response", "The remote service returned invalid candidate paths.");
    const candidates = [];
    for (const item of data.candidates) {
      if (typeof item !== "string" || !item.toLowerCase().endsWith(".tex")) throw invalidCandidates();
      let rel;
      try {
        rel = normalizeRelativePath(item);
      } catch {
        throw invalidCandidates();
      }
      if (rel !== item) throw invalidCandidates();
      if (!candidates.includes(rel)) candidates.push(rel);
    }
    const matches = [];
    for (const file of candidates) {
      try {
        const fc = await this.readFile(file);
        if (candidateMatchesFingerprint(normalizeEditorText(fc.content), fingerprint)) matches.push(file);
      } catch (err) {
        if (err instanceof RemoteProjectError && SKIPPABLE_FILE_ERRORS.has(err.code)) continue;
        throw err;
      }
    }
    return matches.sort((a, b) => a.localeCompare(b));
  }
  async readPdfChunk(rev, offset, length) {
    this.assertRevision(rev);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new RemoteProjectError("invalid_params", "Invalid PDF chunk offset.");
    }
    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_REVISION_RANGE_BYTES) {
      throw new RemoteProjectError(
        "invalid_params",
        `PDF chunk length must be between 1 and ${MAX_REVISION_RANGE_BYTES} bytes.`
      );
    }
    const data = await this.requestJson(
      "GET",
      `api/pdf/${encodeURIComponent(rev)}/chunk?offset=${offset}&length=${length}`
    );
    if (data.rev !== rev || data.offset !== offset || typeof data.size !== "number" || !Number.isSafeInteger(data.size) || data.size < 0 || typeof data.length !== "number" || !Number.isSafeInteger(data.length) || data.length < 0 || typeof data.base64 !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(data.base64) || data.base64.length % 4 !== 0) {
      throw new RemoteProjectError("invalid_response", "The remote service returned an invalid PDF chunk.");
    }
    const bytes = Buffer.from(data.base64, "base64");
    if (data.length !== bytes.length) {
      throw new RemoteProjectError("invalid_response", "The remote service returned an invalid PDF chunk.");
    }
    if (bytes.length === 0) {
      if (offset < data.size) {
        throw new RemoteProjectError("invalid_response", "The remote PDF chunk is empty before end of file.");
      }
    } else if (bytes.length > length || offset + bytes.length > data.size) {
      throw new RemoteProjectError("invalid_response", "The remote PDF chunk exceeds the revision bounds.");
    }
    return {
      rev,
      offset,
      size: data.size,
      length: bytes.length,
      base64: bytes.toString("base64")
    };
  }
  async forwardSync(input) {
    const rev = input?.rev;
    this.assertRevision(rev);
    const file = this.normalizeProjectPath(input?.file);
    const line = input?.line;
    if (!Number.isInteger(line) || line < 1 || line > 1e6) {
      throw new RemoteProjectError("invalid_params", "Invalid line number.");
    }
    const column = typeof input.column === "number" && Number.isFinite(input.column) ? Math.trunc(input.column) : 0;
    const data = await this.requestJson("POST", "api/sync/forward", { file, line, column, rev });
    return this.syncResult(data, isSyncForward);
  }
  async reverseSync(input) {
    const rev = input?.rev;
    this.assertRevision(rev);
    const page = input?.page;
    const x = input?.x;
    const y = input?.y;
    if (!Number.isInteger(page) || page < 1 || page > 1e4) {
      throw new RemoteProjectError("invalid_params", "Invalid page number.");
    }
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RemoteProjectError("invalid_params", "Invalid PDF coordinates.");
    }
    const data = await this.requestJson("POST", "api/sync/reverse", { page, x, y, rev });
    return this.syncResult(data, isSyncReverse);
  }
  /**
   * Watches the remote project's SSE stream. Transient connection failures retry with bounded
   * backoff; authentication loss, identity/version/protocol mismatch and malformed responses
   * stop the watcher through `onFatal` so the worker can ask the user to reconnect.
   */
  watch(handlers, options = {}) {
    const initial = options.initialReconnectMs ?? DEFAULT_RECONNECT_MS;
    const maximum = options.maxReconnectMs ?? DEFAULT_MAX_RECONNECT_MS;
    if (!Number.isFinite(initial) || initial < 0 || !Number.isFinite(maximum) || maximum < initial) {
      throw new RemoteProjectError("invalid_options", "The reconnect timing is invalid.");
    }
    const sleep = options.sleep ?? defaultSleep;
    const stop = new AbortController();
    let active = true;
    const onParentAbort = () => stop.abort();
    if (options.signal) {
      if (options.signal.aborted) stop.abort();
      else options.signal.addEventListener("abort", onParentAbort, { once: true });
    }
    const close = () => {
      if (!active) return;
      active = false;
      stop.abort();
    };
    void this.runWatch(handlers, stop.signal, () => active, { initial, maximum, sleep }).catch(() => void 0).finally(() => {
      active = false;
      options.signal?.removeEventListener("abort", onParentAbort);
    });
    return { close };
  }
  async runWatch(handlers, signal, isActive, timing) {
    let delay2 = timing.initial;
    while (!signal.aborted && isActive()) {
      try {
        await this.preflight();
        await this.getState();
        const opened = await this.openEventStream(signal);
        try {
          const { response } = opened;
          if (response.status >= 300 && response.status < 400) {
            await cancelBody(response);
            throw new RemoteProjectError(
              "unexpected_redirect",
              messageFor("unexpected_redirect", response.status),
              response.status
            );
          }
          if (!response.ok) {
            await cancelBody(response);
            const code = statusCode(response.status);
            throw new RemoteProjectError(code, messageFor(code, response.status), response.status);
          }
          const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
          if (!contentType.includes("text/event-stream")) {
            await cancelBody(response);
            throw new RemoteProjectError(
              "invalid_response",
              "The remote event stream returned an unexpected content type."
            );
          }
          delay2 = timing.initial;
          handlers.onConnected?.();
          await this.consumeEventStream(response, handlers, signal);
          if (signal.aborted || !isActive()) return;
          handlers.onDisconnected?.(new RemoteProjectError("stream_closed", "The remote event stream closed."));
        } finally {
          opened.release();
        }
      } catch (err) {
        if (signal.aborted || !isActive()) return;
        const remoteError = err instanceof RemoteProjectError ? err : new RemoteProjectError("unreachable", messageFor("unreachable", 0));
        if (FATAL_STREAM_ERRORS.has(remoteError.code)) {
          handlers.onFatal?.(remoteError);
          return;
        }
        handlers.onDisconnected?.(remoteError);
      }
      if (signal.aborted || !isActive()) return;
      await timing.sleep(delay2, signal);
      delay2 = Math.min(timing.maximum, Math.max(timing.initial, delay2 > 0 ? delay2 * 2 : timing.initial));
    }
  }
  async openEventStream(signal) {
    const request = requestSignal(signal, this.requestTimeoutMs);
    try {
      const response = await fetch(`${this.endpoint.baseUrl}api/events`, {
        method: "GET",
        headers: { Accept: "text/event-stream", Authorization: `Bearer ${this.endpoint.token}` },
        redirect: "manual",
        signal: request.controller.signal
      });
      request.clearTimer();
      return { response, release: request.release };
    } catch {
      request.release();
      if (signal.aborted) throw new RemoteProjectError("aborted", messageFor("aborted", 0));
      if (request.timedOut()) {
        throw new RemoteProjectError("timeout", "The remote event stream did not open in time.");
      }
      throw new RemoteProjectError("unreachable", messageFor("unreachable", 0));
    }
  }
  async consumeEventStream(response, handlers, signal) {
    const body = response.body;
    if (!body) throw new RemoteProjectError("invalid_response", "The remote event stream has no body.");
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const onAbort = () => {
      void reader.cancel().catch(() => void 0);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (; ; ) {
        if (signal.aborted) return;
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, "\n");
        if (buffer.length > MAX_SSE_BUFFER_BYTES) {
          throw new RemoteProjectError("invalid_response", "The remote event stream exceeded the buffer limit.");
        }
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          this.dispatchEventBlock(block, handlers);
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof RemoteProjectError) throw err;
      throw new RemoteProjectError("unreachable", "The remote event stream disconnected.");
    } finally {
      signal.removeEventListener("abort", onAbort);
      try {
        await reader.cancel();
      } catch {
      }
    }
  }
  dispatchEventBlock(block, handlers) {
    let event = "message";
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "data") dataLines.push(value);
    }
    if (dataLines.length === 0) return;
    let payload;
    try {
      payload = JSON.parse(dataLines.join("\n"));
    } catch {
      throw new RemoteProjectError("invalid_response", "The remote event stream sent invalid JSON.");
    }
    if (event === "state") {
      const verified = this.verifyState(payload);
      handlers.onState?.(verified);
    } else if (event === "file-changed") {
      if (!isRecord(payload) || typeof payload.path !== "string") {
        throw new RemoteProjectError("invalid_response", "The remote event stream sent an invalid file event.");
      }
      handlers.onFileChanged?.(payload);
    } else if (event === "compile-log") {
      if (isRecord(payload) && typeof payload.chunk === "string") handlers.onCompileLog?.(payload.chunk);
    }
  }
  async preflight() {
    const health = await this.requestJson("GET", "api/health", void 0, { authenticated: false });
    if (health.ok !== true || health.name !== "texpane") {
      throw new RemoteProjectError("not_texpane", messageFor("not_texpane", 200));
    }
    if (typeof health.version !== "string" || health.version.length === 0) {
      throw new RemoteProjectError("invalid_response", "The remote service returned an invalid health response.");
    }
    if (health.version !== version) {
      throw new RemoteProjectError("version_mismatch", messageFor("version_mismatch", 200));
    }
    if (health.protocol !== REMOTE_PROTOCOL_VERSION) {
      throw new RemoteProjectError("protocol_unsupported", messageFor("protocol_unsupported", 200));
    }
  }
  remember(state) {
    this.identity = {
      origin: this.endpoint.origin,
      projectRoot: state.projectRoot,
      projectName: state.projectName,
      serverVersion: version
    };
    return state;
  }
  async stateFrom(method, path14, body, generation) {
    return this.remember(this.verifyState((await this.requestJson(method, path14, body, { generation })).state));
  }
  syncResult(data, valid) {
    if (!Object.prototype.hasOwnProperty.call(data, "result")) {
      throw new RemoteProjectError("invalid_response", "The remote service returned an invalid sync result.");
    }
    if (data.result === null) return null;
    if (!valid(data.result)) {
      throw new RemoteProjectError("invalid_response", "The remote service returned an invalid sync result.");
    }
    return data.result;
  }
  verifyState(value) {
    if (!isProjectState(value)) {
      throw new RemoteProjectError("invalid_response", "The remote service returned invalid project state.");
    }
    if (value.serverVersion !== version) {
      throw new RemoteProjectError("version_mismatch", messageFor("version_mismatch", 200));
    }
    if (value.projectRoot !== this.expectedProjectRoot) {
      throw new RemoteProjectError("project_mismatch", messageFor("project_mismatch", 200));
    }
    return value;
  }
  normalizeProjectPath(input) {
    if (typeof input !== "string") {
      throw new RemoteProjectError("invalid_path", "A project-relative path is required.");
    }
    try {
      return normalizeRelativePath(input);
    } catch {
      throw new RemoteProjectError("invalid_path", "A project-relative path is required.");
    }
  }
  assertRevision(rev) {
    if (typeof rev !== "string" || !REVISION_RE2.test(rev)) {
      throw new RemoteProjectError("invalid_params", "Invalid PDF revision identifier.");
    }
  }
  async requestJson(method, path14, body, options = {}) {
    const request = requestSignal(options.signal, this.requestTimeoutMs);
    const classify = (err) => {
      if (err instanceof RemoteProjectError) return err;
      if (options.signal?.aborted) return new RemoteProjectError("aborted", messageFor("aborted", 0));
      if (request.timedOut()) return new RemoteProjectError("timeout", messageFor("timeout", 0));
      return new RemoteProjectError("unreachable", messageFor("unreachable", 0));
    };
    try {
      const headers = { Accept: "application/json" };
      if (options.authenticated !== false) {
        headers.Authorization = `Bearer ${this.endpoint.token}`;
      }
      if (options.generation !== void 0) {
        headers["X-TexPane-Generation"] = String(options.generation);
      }
      let payload;
      if (method !== "GET") {
        headers["Content-Type"] = "application/json";
        headers["X-TexPane-Request"] = "1";
        payload = JSON.stringify(body ?? {});
      }
      const response = await fetch(`${this.endpoint.baseUrl}${path14.replace(/^\//, "")}`, {
        method,
        headers,
        body: payload,
        redirect: "manual",
        signal: request.controller.signal
      });
      if (response.status >= 300 && response.status < 400) {
        await cancelBody(response);
        throw new RemoteProjectError(
          "unexpected_redirect",
          messageFor("unexpected_redirect", response.status),
          response.status
        );
      }
      if (!response.ok) {
        let code = statusCode(response.status);
        try {
          const data2 = await this.readBoundedJson(response);
          const remoteCode = isRecord(data2) && isRecord(data2.error) ? data2.error.code : void 0;
          if (typeof remoteCode === "string" && Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, remoteCode)) {
            code = remoteCode;
          }
        } catch (err) {
          const mapped = classify(err);
          if (mapped.code === "timeout" || mapped.code === "aborted") throw mapped;
        }
        throw new RemoteProjectError(code, messageFor(code, response.status), response.status);
      }
      const data = await this.readBoundedJson(response);
      if (!isRecord(data)) {
        throw new RemoteProjectError("invalid_response", "The remote service returned an invalid response.");
      }
      return data;
    } catch (err) {
      throw classify(err);
    } finally {
      request.release();
    }
  }
  async readBoundedJson(response) {
    const lengthHeader = response.headers.get("content-length");
    if (lengthHeader !== null) {
      const declared = Number(lengthHeader);
      if (Number.isFinite(declared) && declared > this.maxResponseBytes) {
        await cancelBody(response);
        throw new RemoteProjectError("response_too_large", messageFor("response_too_large", 413));
      }
    }
    const body = response.body;
    if (!body) return null;
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (; ; ) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        total += value.length;
        if (total > this.maxResponseBytes) {
          throw new RemoteProjectError("response_too_large", messageFor("response_too_large", 413));
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
      }
    }
    if (total === 0) return null;
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new RemoteProjectError("invalid_response", "The remote service returned invalid JSON.");
    }
  }
};

// plugin/src/managed-ssh.ts
var SAFE_MESSAGES2 = {
  cancelled: "The managed SSH connection attempt was cancelled.",
  invalid_spec: "The managed SSH launch specification is invalid.",
  invalid_destination: "The SSH destination must be an explicit alias, not a user and host.",
  destination_not_mapped: "The SSH destination is not an explicit OpenSSH host mapping.",
  invalid_expected_root: "An exact remote project root is required.",
  invalid_launch: "The remote launch command is invalid.",
  invalid_options: "Managed SSH lifecycle options are invalid.",
  spawn_failed: "Could not start the OpenSSH process.",
  node_required: "The remote host requires Node.js 22 or newer to run TeXPane.",
  node_incompatible: "The remote Node.js version is incompatible. Upgrade to Node.js 22 or newer.",
  node_runtime_invalid: "Remote Node.js runtime verification failed.",
  unsafe_ssh_config: "The SSH alias configuration contains unsafe forwarding options.",
  launch_failed: "The remote TeXPane service did not start.",
  launch_timeout: "The remote TeXPane service did not start in time.",
  invalid_launch_output: "The remote launcher returned invalid startup data.",
  project_mismatch: "The remote service is serving a different project root.",
  unsupported_port: "The remote service reported an unusable loopback port.",
  tunnel_failed: "Could not establish the loopback SSH tunnel.",
  tunnel_timeout: "The loopback SSH tunnel was not established in time.",
  closed: "The managed SSH connection is closed."
};
var ManagedSshError = class extends Error {
  code;
  constructor(code, message = SAFE_MESSAGES2[code]) {
    super(message);
    this.name = "ManagedSshError";
    this.code = code;
  }
};
var approvedSshDestinations = /* @__PURE__ */ new WeakSet();
function approveSshDestination(destination) {
  if (!isSafeDestination(destination)) throw new ManagedSshError("invalid_destination");
  const proof = Object.freeze({ destination });
  approvedSshDestinations.add(proof);
  return proof;
}
function isApprovedSshDestination(value) {
  return typeof value === "object" && value !== null && approvedSshDestinations.has(value);
}
var DEFAULT_LAUNCH_TIMEOUT_MS = 2e4;
var DEFAULT_TUNNEL_TIMEOUT_MS = 15e3;
var DEFAULT_CONNECT_TIMEOUT_MS = 1e4;
var DEFAULT_TERMINATE_TIMEOUT_MS = 2e3;
var MAX_TIMEOUT_MS = 6e5;
var MAX_DESTINATION_LENGTH = 253;
var MAX_ROOT_LENGTH = 4096;
var MAX_COMMAND_BYTES = 64 * 1024;
var LAUNCH_HEADER_BYTES = 82;
var MAX_PAYLOAD_BYTES2 = 32 * 1024 * 1024;
var MAX_LAUNCH_STDIN_BYTES = LAUNCH_HEADER_BYTES + MAX_PAYLOAD_BYTES2;
var MAX_LAUNCH_STDOUT_BYTES = 64 * 1024;
var MAX_SSH_G_OUTPUT_BYTES = 256 * 1024;
var MAX_SSH_G_STDERR_BYTES = 256 * 1024;
var MAX_SSH_G_LINE_CHARS = 16 * 1024;
var MAX_STDERR_LINE_CHARS = 8192;
var SAFE_ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
function isSafeDestination(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_DESTINATION_LENGTH && SAFE_ALIAS_RE.test(value);
}
var SAFE_VERSION_RE = /^[\x21-\x7e]+$/;
var TUNNEL_PORT_LISTENER_RE = /^debug1: channel 0: new port-listener \[port listener\] \(inactive timeout: 0\)$/;
var TUNNEL_ENTERING_SESSION = "debug1: Entering interactive session.";
var REFUSED_PORTS = /* @__PURE__ */ new Set([
  1,
  7,
  9,
  11,
  13,
  15,
  17,
  19,
  20,
  21,
  22,
  23,
  25,
  37,
  42,
  43,
  53,
  69,
  77,
  79,
  87,
  95,
  101,
  102,
  103,
  104,
  109,
  110,
  111,
  113,
  115,
  117,
  119,
  123,
  135,
  137,
  139,
  143,
  161,
  179,
  389,
  427,
  465,
  512,
  513,
  514,
  515,
  526,
  530,
  531,
  532,
  540,
  548,
  554,
  556,
  563,
  587,
  601,
  636,
  989,
  990,
  993,
  995,
  1719,
  1720,
  1723,
  2049,
  3659,
  4045,
  4190,
  5060,
  5061,
  6e3,
  6566,
  6679,
  6697,
  10080
]);
var defaultSpawn = (command, args, options) => nodeSpawn(command, args, {
  stdio: ["pipe", "pipe", "pipe"],
  env: options.env,
  shell: false
});
function hasControlCharacters2(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function normalizeTimeout(value, fallback) {
  if (value === void 0) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_TIMEOUT_MS) {
    throw new ManagedSshError("invalid_options");
  }
  return value;
}
function normalizeStdin(value) {
  if (typeof value === "string") {
    if (Buffer.byteLength(value, "utf8") > MAX_LAUNCH_STDIN_BYTES) {
      throw new ManagedSshError("invalid_launch");
    }
    return Buffer.from(value, "utf8");
  }
  if (value instanceof Uint8Array) {
    if (value.byteLength > MAX_LAUNCH_STDIN_BYTES) {
      throw new ManagedSshError("invalid_launch");
    }
    return Buffer.from(value);
  }
  throw new ManagedSshError("invalid_launch");
}
function normalizeSpec(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ManagedSshError("invalid_spec");
  }
  const input = spec;
  const approvedDestination = input.approvedDestination;
  if (!isApprovedSshDestination(approvedDestination)) {
    throw new ManagedSshError("invalid_spec");
  }
  const destination = approvedDestination.destination;
  if (!isSafeDestination(destination)) {
    throw new ManagedSshError("invalid_destination");
  }
  const expectedProjectRoot = input.expectedProjectRoot;
  if (typeof expectedProjectRoot !== "string" || expectedProjectRoot.length === 0 || expectedProjectRoot.length > MAX_ROOT_LENGTH || hasControlCharacters2(expectedProjectRoot)) {
    throw new ManagedSshError("invalid_expected_root");
  }
  const launch = input.launch;
  if (!launch || typeof launch !== "object" || Array.isArray(launch)) {
    throw new ManagedSshError("invalid_launch");
  }
  const command = launch.command;
  if (typeof command !== "string" || command.length === 0 || command.includes("\0") || Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) {
    throw new ManagedSshError("invalid_launch");
  }
  const stdin = normalizeStdin(launch.stdin);
  const signal = input.signal;
  if (signal !== void 0 && (typeof signal !== "object" || signal === null || typeof signal.aborted !== "boolean" || typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function")) {
    throw new ManagedSshError("invalid_spec");
  }
  return {
    destination,
    expectedProjectRoot,
    launchCommand: command,
    stdin,
    signal,
    launchTimeoutMs: normalizeTimeout(input.launchTimeoutMs, DEFAULT_LAUNCH_TIMEOUT_MS),
    tunnelTimeoutMs: normalizeTimeout(input.tunnelTimeoutMs, DEFAULT_TUNNEL_TIMEOUT_MS),
    connectTimeoutMs: normalizeTimeout(input.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS),
    terminateTimeoutMs: normalizeTimeout(input.terminateTimeoutMs, DEFAULT_TERMINATE_TIMEOUT_MS)
  };
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseLaunchLine(line, expectedProjectRoot) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new ManagedSshError("invalid_launch_output");
  }
  if (!isRecord2(parsed)) throw new ManagedSshError("invalid_launch_output");
  if (typeof parsed.projectRoot !== "string") throw new ManagedSshError("invalid_launch_output");
  if (parsed.projectRoot !== expectedProjectRoot) {
    throw new ManagedSshError("project_mismatch");
  }
  if (parsed.host !== "127.0.0.1") throw new ManagedSshError("invalid_launch_output");
  const portValue = parsed.port;
  if (typeof portValue !== "number" || !Number.isInteger(portValue) || portValue < 1 || portValue > 65535) {
    throw new ManagedSshError("invalid_launch_output");
  }
  if (portValue < 1024 || REFUSED_PORTS.has(portValue)) {
    throw new ManagedSshError("unsupported_port");
  }
  if (typeof parsed.url !== "string" || typeof parsed.token !== "string") {
    throw new ManagedSshError("invalid_launch_output");
  }
  let normalizedEndpoint;
  try {
    normalizedEndpoint = normalizeRemoteEndpoint({ url: parsed.url, token: parsed.token });
  } catch {
    throw new ManagedSshError("invalid_launch_output");
  }
  if (normalizedEndpoint.port !== portValue) {
    throw new ManagedSshError("invalid_launch_output");
  }
  if (typeof parsed.version !== "string" || parsed.version.length === 0 || parsed.version.length > 256 || !SAFE_VERSION_RE.test(parsed.version)) {
    throw new ManagedSshError("invalid_launch_output");
  }
  return {
    endpoint: { url: normalizedEndpoint.baseUrl, token: normalizedEndpoint.token },
    port: portValue
  };
}
function connectTimeoutSeconds(connectTimeoutMs) {
  return Math.max(1, Math.min(600, Math.ceil(connectTimeoutMs / 1e3)));
}
function commonSshArgs(connectTimeoutMs, logLevel) {
  return [
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ForwardX11=no",
    "-o",
    "ForwardX11Trusted=no",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    "RemoteCommand=none",
    "-o",
    "ControlMaster=no",
    "-o",
    "ControlPath=none",
    "-o",
    "ControlPersist=no",
    "-o",
    "ForkAfterAuthentication=no",
    "-o",
    "GatewayPorts=no",
    "-o",
    "RequestTTY=no",
    "-o",
    `LogLevel=${logLevel}`,
    "-o",
    `ConnectTimeout=${connectTimeoutSeconds(connectTimeoutMs)}`
  ];
}
function preflightArgs(config) {
  return [
    "-v",
    "-G",
    ...commonSshArgs(config.connectTimeoutMs, "ERROR"),
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ClearAllForwardings=no",
    "--",
    config.destination
  ];
}
function launcherArgs(config) {
  return [
    ...commonSshArgs(config.connectTimeoutMs, "ERROR"),
    "-o",
    "ClearAllForwardings=yes",
    "--",
    config.destination,
    config.launchCommand
  ];
}
function tunnelArgs(config, port) {
  return [
    "-N",
    "-v",
    ...commonSshArgs(config.connectTimeoutMs, "DEBUG1"),
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ClearAllForwardings=no",
    "-L",
    `127.0.0.1:${port}:127.0.0.1:${port}`,
    "--",
    config.destination
  ];
}
function isUnsafeSshConfigLine(line) {
  if (line.trim().length === 0) return false;
  const parts = line.trim().split(/\s+/);
  const key = (parts[0] ?? "").toLowerCase();
  const value = parts.slice(1).join(" ").toLowerCase();
  if (key === "localforward" || key === "remoteforward" || key === "dynamicforward") {
    return true;
  }
  switch (key) {
    case "forwardagent":
    case "forwardx11":
    case "forwardx11trusted":
    case "forkafterauthentication":
    case "permitlocalcommand":
    case "clearallforwardings":
    case "gatewayports":
    case "controlmaster":
    case "requesttty":
      return value !== "no" && value !== "false";
    case "controlpersist":
      return value !== "no" && value !== "false" && value !== "0";
    case "exitonforwardfailure":
    case "batchmode":
    case "stricthostkeychecking":
      return value !== "yes" && value !== "true";
    case "remotecommand":
      return value !== "none";
    case "controlpath":
      return value !== "none" && value !== "no";
    default:
      return false;
  }
}
function launchFailureForEnd(end) {
  if (end?.kind === "error") return new ManagedSshError("spawn_failed");
  if (end?.kind === "exit") {
    if (end.code === 4) return new ManagedSshError("node_required");
    if (end.code === 8) return new ManagedSshError("node_incompatible");
    if (end.code === 9) return new ManagedSshError("node_runtime_invalid");
  }
  return new ManagedSshError("launch_failed");
}
function spawnOptions() {
  const stdio = ["pipe", "pipe", "pipe"];
  return {
    stdio,
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
    shell: false
  };
}
function chunkToBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === "string") return Buffer.from(chunk, "utf8");
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return Buffer.from(String(chunk), "utf8");
}
function trackProcess(child) {
  const listeners = /* @__PURE__ */ new Set();
  const tracker = {
    child,
    ended: false,
    end: null,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
  const finish = (end) => {
    if (tracker.ended) return;
    tracker.ended = true;
    tracker.end = end;
    for (const listener of Array.from(listeners)) {
      try {
        listener(end);
      } catch {
      }
    }
    listeners.clear();
  };
  child.on("exit", (code, signal) => {
    finish({ kind: "exit", code: code ?? null, signal: signal ?? null });
  });
  child.on("error", () => {
    finish({ kind: "error", code: null, signal: null });
  });
  try {
    child.stdin?.on("error", () => {
    });
    child.stdout?.on("error", () => {
    });
    child.stderr?.on("error", () => {
    });
  } catch {
  }
  return tracker;
}
function endStdinStrict(child) {
  const stdin = child.stdin;
  if (!stdin) return;
  try {
    const writable = stdin;
    if (writable.writableEnded !== true) stdin.end();
  } catch {
  }
}
async function waitForProcessEnd(process2, timeoutMs) {
  if (process2.ended) return true;
  return new Promise((resolve3) => {
    let done = false;
    let timer = null;
    let unsubscribe = null;
    const finish = (ended) => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe?.();
      resolve3(ended);
    };
    unsubscribe = process2.subscribe(() => finish(true));
    timer = setTimeout(() => finish(process2.ended), Math.max(1, timeoutMs));
    if (process2.ended) finish(true);
  });
}
async function terminateProcess(process2, timeoutMs) {
  if (!process2) return;
  endStdinStrict(process2.child);
  if (process2.ended) return;
  try {
    process2.child.kill("SIGTERM");
  } catch {
  }
  if (await waitForProcessEnd(process2, timeoutMs)) return;
  if (process2.ended) return;
  try {
    process2.child.kill("SIGKILL");
  } catch {
  }
  await waitForProcessEnd(process2, timeoutMs);
}
function classifyTunnelLine(line, state, expectedConnections, expectedListening) {
  if (line.startsWith("bind [") || line.startsWith("channel_setup_fwd_listener_tcpip: cannot listen to port:") || line === "Could not request local forwarding." || /^debug1: [Rr]emote (?:connections|forward)/.test(line)) {
    return "fail";
  }
  if (line.startsWith("debug1: Local connections to ")) {
    return state === 0 && line === expectedConnections ? 1 : "fail";
  }
  if (line.startsWith("debug1: Local forwarding listening on ")) {
    return state === 1 && line === expectedListening ? 2 : "fail";
  }
  if (/^debug1: channel \d+: new port-listener\b/.test(line)) {
    return state === 2 && TUNNEL_PORT_LISTENER_RE.test(line) ? 3 : "fail";
  }
  if (line.startsWith("debug1: Entering interactive session")) {
    return state === 3 && line === TUNNEL_ENTERING_SESSION ? 4 : "fail";
  }
  return "ignore";
}
function parseSshConfigLine(line, config) {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  const separator = trimmed.search(/\s/);
  const key = (separator === -1 ? trimmed : trimmed.slice(0, separator)).toLowerCase();
  const value = separator === -1 ? "" : trimmed.slice(separator + 1).trim();
  const values = config.get(key);
  if (values) values.push(value);
  else config.set(key, [value]);
}
var LITERAL_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
var DESTINATION_DIAGNOSTIC_RE = /^debug1: (.+?) line ([1-9][0-9]*): Applying options for ([^\r\n]+)$/;
function isAuthenticConfigPath(value) {
  if (value.length === 0 || value.length > 4096) return false;
  if (hasControlCharacters2(value)) return false;
  if (value === "/" || value === "~/") return false;
  return value.startsWith("/") || value.startsWith("~/");
}
function isDestinationDiagnostic(line, destination) {
  const match = DESTINATION_DIAGNOSTIC_RE.exec(line);
  if (!match) return false;
  const configPath = match[1];
  const hostPattern = match[3];
  if (!isAuthenticConfigPath(configPath)) return false;
  if (!LITERAL_HOST_RE.test(hostPattern)) return false;
  return hostPattern.toLowerCase() === destination.toLowerCase();
}
function querySshConfig(config, spawnProcess, onTracked) {
  return new Promise((resolve3, reject) => {
    let child;
    try {
      child = spawnProcess("ssh", preflightArgs(config), spawnOptions());
    } catch {
      reject(new ManagedSshError("spawn_failed"));
      return;
    }
    const tracked = trackProcess(child);
    onTracked(tracked);
    endStdinStrict(child);
    let settled = false;
    let timer = null;
    let unsubscribeEnd = null;
    let processEnd = null;
    let stdoutEnded = false;
    let stderrEnded = false;
    let pending = "";
    let stderrPending = "";
    let destinationDiagnostic = false;
    const parsed = /* @__PURE__ */ new Map();
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribeEnd?.();
      config.signal?.removeEventListener("abort", onAbort);
    };
    const fail2 = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve3(parsed);
    };
    const consumeLine = (raw) => {
      let line = raw;
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.length > MAX_SSH_G_LINE_CHARS || isUnsafeSshConfigLine(line)) {
        fail2(new ManagedSshError("unsafe_ssh_config"));
        return false;
      }
      parseSshConfigLine(line, parsed);
      return true;
    };
    const consumeStderrLine = (raw) => {
      let line = raw;
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.length > MAX_SSH_G_LINE_CHARS) {
        fail2(new ManagedSshError("unsafe_ssh_config"));
        return false;
      }
      if (isDestinationDiagnostic(line, config.destination)) destinationDiagnostic = true;
      return true;
    };
    const maybeComplete = () => {
      if (settled || !processEnd || !stdoutEnded || !stderrEnded) return;
      if (processEnd.kind === "error") {
        fail2(new ManagedSshError("spawn_failed"));
      } else if (processEnd.code !== 0) {
        fail2(new ManagedSshError("unsafe_ssh_config"));
      } else if (!destinationDiagnostic) {
        fail2(new ManagedSshError("destination_not_mapped"));
      } else {
        succeed();
      }
    };
    const handleProcessEnd = (end) => {
      if (settled) return;
      processEnd = end;
      if (end.kind === "error") {
        fail2(new ManagedSshError("spawn_failed"));
        return;
      }
      if (end.code !== 0) {
        fail2(new ManagedSshError("unsafe_ssh_config"));
        return;
      }
      maybeComplete();
    };
    const onAbort = () => fail2(new ManagedSshError("cancelled"));
    if (config.signal?.aborted) {
      fail2(new ManagedSshError("cancelled"));
      return;
    }
    config.signal?.addEventListener("abort", onAbort, { once: true });
    const stdout = child.stdout;
    const stderr = child.stderr;
    if (!stdout || !stderr) {
      fail2(new ManagedSshError("spawn_failed"));
      return;
    }
    const stdoutDecoder = new StringDecoder("utf8");
    let stdoutBytes = 0;
    stdout.on("data", (chunk) => {
      if (settled) return;
      const bytes = chunkToBuffer(chunk);
      stdoutBytes += bytes.byteLength;
      if (stdoutBytes > MAX_SSH_G_OUTPUT_BYTES) {
        fail2(new ManagedSshError("unsafe_ssh_config"));
        return;
      }
      pending += stdoutDecoder.write(bytes);
      let newlineIndex = pending.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = pending.slice(0, newlineIndex);
        pending = pending.slice(newlineIndex + 1);
        if (!consumeLine(line)) return;
        newlineIndex = pending.indexOf("\n");
      }
      if (pending.length > MAX_SSH_G_LINE_CHARS) {
        fail2(new ManagedSshError("unsafe_ssh_config"));
      }
    });
    stdout.on("end", () => {
      if (settled) return;
      pending += stdoutDecoder.end();
      if (pending.length > 0) {
        if (!consumeLine(pending)) return;
        pending = "";
      }
      stdoutEnded = true;
      maybeComplete();
    });
    const stderrDecoder = new StringDecoder("utf8");
    let stderrBytes = 0;
    stderr.on("data", (chunk) => {
      if (settled) return;
      const bytes = chunkToBuffer(chunk);
      stderrBytes += bytes.byteLength;
      if (stderrBytes > MAX_SSH_G_STDERR_BYTES) {
        fail2(new ManagedSshError("unsafe_ssh_config"));
        return;
      }
      stderrPending += stderrDecoder.write(bytes);
      let newlineIndex = stderrPending.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = stderrPending.slice(0, newlineIndex);
        stderrPending = stderrPending.slice(newlineIndex + 1);
        if (!consumeStderrLine(line)) return;
        newlineIndex = stderrPending.indexOf("\n");
      }
      if (stderrPending.length > MAX_SSH_G_LINE_CHARS) {
        fail2(new ManagedSshError("unsafe_ssh_config"));
      }
    });
    stderr.on("end", () => {
      if (settled) return;
      stderrPending += stderrDecoder.end();
      if (stderrPending.length > 0) {
        if (!consumeStderrLine(stderrPending)) return;
        stderrPending = "";
      }
      stderrEnded = true;
      maybeComplete();
    });
    unsubscribeEnd = tracked.subscribe(handleProcessEnd);
    if (tracked.ended) {
      handleProcessEnd(tracked.end ?? { kind: "exit", code: null, signal: null });
      if (settled) return;
    }
    timer = setTimeout(() => fail2(new ManagedSshError("tunnel_timeout")), config.tunnelTimeoutMs);
  });
}
async function verifySshConfig(config, spawnProcess, onTracked) {
  await querySshConfig(config, spawnProcess, onTracked);
  if (config.signal?.aborted) throw new ManagedSshError("cancelled");
}
async function startLauncher(config, spawnProcess, onTracked) {
  return new Promise((resolve3, reject) => {
    let child;
    try {
      child = spawnProcess("ssh", launcherArgs(config), spawnOptions());
    } catch {
      reject(new ManagedSshError("spawn_failed"));
      return;
    }
    const tracked = trackProcess(child);
    onTracked(tracked);
    if (config.stdin.byteLength > 0) {
      const stdin = child.stdin;
      if (!stdin) {
        reject(new ManagedSshError("spawn_failed"));
        return;
      }
      try {
        stdin.write(config.stdin);
      } catch {
        reject(new ManagedSshError("launch_failed"));
        return;
      }
    }
    let settled = false;
    let timer = null;
    let unsubscribeEnd = null;
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribeEnd?.();
      config.signal?.removeEventListener("abort", onAbort);
    };
    const fail2 = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve3(result);
    };
    const onAbort = () => fail2(new ManagedSshError("cancelled"));
    if (config.signal?.aborted) {
      fail2(new ManagedSshError("cancelled"));
      return;
    }
    config.signal?.addEventListener("abort", onAbort, { once: true });
    child.stderr?.on("data", () => {
    });
    const decoder = new StringDecoder("utf8");
    let lineBuffer = "";
    let totalBytes = 0;
    child.stdout?.on("data", (chunk) => {
      if (settled) return;
      const bytes = chunkToBuffer(chunk);
      totalBytes += bytes.byteLength;
      if (totalBytes > MAX_LAUNCH_STDOUT_BYTES) {
        fail2(new ManagedSshError("invalid_launch_output"));
        return;
      }
      lineBuffer += decoder.write(bytes);
      let newlineIndex = lineBuffer.indexOf("\n");
      while (newlineIndex !== -1) {
        let line = lineBuffer.slice(0, newlineIndex);
        lineBuffer = lineBuffer.slice(newlineIndex + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line.trim().length > 0) {
          try {
            succeed(parseLaunchLine(line, config.expectedProjectRoot));
          } catch (error) {
            fail2(error instanceof ManagedSshError ? error : new ManagedSshError("invalid_launch_output"));
          }
          return;
        }
        newlineIndex = lineBuffer.indexOf("\n");
      }
      if (lineBuffer.length > MAX_LAUNCH_STDOUT_BYTES) {
        fail2(new ManagedSshError("invalid_launch_output"));
      }
    });
    unsubscribeEnd = tracked.subscribe((end) => {
      fail2(launchFailureForEnd(end));
    });
    if (tracked.ended) {
      fail2(launchFailureForEnd(tracked.end));
      return;
    }
    timer = setTimeout(() => fail2(new ManagedSshError("launch_timeout")), config.launchTimeoutMs);
  });
}
async function startTunnel(config, spawnProcess, port, launcher, onTracked) {
  return new Promise((resolve3, reject) => {
    let child;
    try {
      child = spawnProcess("ssh", tunnelArgs(config, port), spawnOptions());
    } catch {
      reject(new ManagedSshError("spawn_failed"));
      return;
    }
    const tracked = trackProcess(child);
    onTracked(tracked);
    endStdinStrict(child);
    let settled = false;
    let timer = null;
    let unsubscribeEnd = null;
    let unsubscribeLauncher = null;
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribeEnd?.();
      unsubscribeLauncher?.();
      config.signal?.removeEventListener("abort", onAbort);
    };
    const fail2 = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = () => {
      if (settled) return;
      if (tracked.ended) {
        fail2(new ManagedSshError(tracked.end?.kind === "error" ? "spawn_failed" : "tunnel_failed"));
        return;
      }
      if (launcher.ended) {
        fail2(launchFailureForEnd(launcher.end));
        return;
      }
      settled = true;
      cleanup();
      resolve3();
    };
    const onAbort = () => fail2(new ManagedSshError("cancelled"));
    if (config.signal?.aborted) {
      fail2(new ManagedSshError("cancelled"));
      return;
    }
    config.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", () => {
    });
    const decoder = new StringDecoder("utf8");
    const expectedConnections = `debug1: Local connections to 127.0.0.1:${port} forwarded to remote address 127.0.0.1:${port}`;
    const expectedListening = `debug1: Local forwarding listening on 127.0.0.1 port ${port}.`;
    let readinessState = 0;
    let pending = "";
    child.stderr?.on("data", (chunk) => {
      if (settled) return;
      pending += decoder.write(chunkToBuffer(chunk));
      let newlineIndex = pending.indexOf("\n");
      while (newlineIndex !== -1) {
        let line = pending.slice(0, newlineIndex);
        pending = pending.slice(newlineIndex + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        const outcome = classifyTunnelLine(line, readinessState, expectedConnections, expectedListening);
        if (outcome === "fail") {
          fail2(new ManagedSshError("tunnel_failed"));
          return;
        }
        if (outcome !== "ignore") {
          readinessState = outcome;
          if (readinessState === 4) {
            succeed();
            return;
          }
        }
        newlineIndex = pending.indexOf("\n");
      }
      if (pending.length > MAX_STDERR_LINE_CHARS) {
        fail2(new ManagedSshError("tunnel_failed"));
      }
    });
    unsubscribeEnd = tracked.subscribe((end) => {
      fail2(new ManagedSshError(end.kind === "error" ? "spawn_failed" : "tunnel_failed"));
    });
    unsubscribeLauncher = launcher.subscribe((end) => {
      fail2(launchFailureForEnd(end));
    });
    if (tracked.ended) {
      fail2(new ManagedSshError(tracked.end?.kind === "error" ? "spawn_failed" : "tunnel_failed"));
      return;
    }
    if (launcher.ended) {
      fail2(launchFailureForEnd(launcher.end));
      return;
    }
    timer = setTimeout(() => fail2(new ManagedSshError("tunnel_timeout")), config.tunnelTimeoutMs);
  });
}
var ManagedSshConnectionImpl = class {
  #launcher;
  #tunnel;
  #url;
  #token;
  #origin;
  #port;
  #projectRoot;
  #terminateTimeoutMs;
  #signal;
  #exited;
  #resolveExited;
  #exitListeners = /* @__PURE__ */ new Set();
  #abortListener = null;
  #unsubscribeLauncher = null;
  #unsubscribeTunnel = null;
  #shutdownPromise = null;
  #exit = null;
  #closed = false;
  constructor(init) {
    this.#launcher = init.launcher;
    this.#tunnel = init.tunnel;
    this.#url = init.endpoint.url;
    this.#token = init.endpoint.token;
    this.#origin = `http://127.0.0.1:${init.port}`;
    this.#port = init.port;
    this.#projectRoot = init.projectRoot;
    this.#terminateTimeoutMs = init.terminateTimeoutMs;
    this.#signal = init.signal;
    let resolveExited = () => {
    };
    this.#exited = new Promise((resolve3) => {
      resolveExited = resolve3;
    });
    this.#resolveExited = resolveExited;
    this.#unsubscribeLauncher = init.launcher.subscribe((end) => {
      this.#handleProcessEnd("launcher", end);
    });
    this.#unsubscribeTunnel = init.tunnel.subscribe((end) => {
      this.#handleProcessEnd("tunnel", end);
    });
    if (init.signal) {
      if (init.signal.aborted) {
        void this.close();
      } else {
        this.#abortListener = () => {
          void this.close();
        };
        init.signal.addEventListener("abort", this.#abortListener, { once: true });
      }
    }
    if (init.launcher.ended) {
      this.#handleProcessEnd("launcher", init.launcher.end ?? { kind: "exit", code: null, signal: null });
    } else if (init.tunnel.ended) {
      this.#handleProcessEnd("tunnel", init.tunnel.end ?? { kind: "exit", code: null, signal: null });
    }
  }
  get origin() {
    return this.#origin;
  }
  get port() {
    return this.#port;
  }
  get projectRoot() {
    return this.#projectRoot;
  }
  get endpoint() {
    return { url: this.#url, token: this.#token };
  }
  get closed() {
    return this.#closed;
  }
  get exited() {
    return this.#exited;
  }
  onExit(listener) {
    if (this.#exit) {
      const exit = this.#exit;
      queueMicrotask(() => {
        try {
          listener(exit);
        } catch {
        }
      });
      return () => {
      };
    }
    this.#exitListeners.add(listener);
    return () => {
      this.#exitListeners.delete(listener);
    };
  }
  createClient(options) {
    if (this.#closed) throw new ManagedSshError("closed");
    const clientOptions = {
      endpoint: this.endpoint,
      expectedProjectRoot: this.#projectRoot
    };
    if (options?.requestTimeoutMs !== void 0) clientOptions.requestTimeoutMs = options.requestTimeoutMs;
    if (options?.maxResponseBytes !== void 0) clientOptions.maxResponseBytes = options.maxResponseBytes;
    return new RemoteProjectClient(clientOptions);
  }
  close() {
    if (this.#shutdownPromise) return this.#shutdownPromise;
    return this.#shutdown({ reason: "closed", expected: true, code: null, signal: null });
  }
  dispose() {
    void this.close();
  }
  #handleProcessEnd(source, end) {
    if (this.#closed) return;
    void this.#shutdown({
      reason: source === "tunnel" ? "tunnel_exit" : "launcher_exit",
      expected: false,
      code: end.kind === "exit" ? end.code : null,
      signal: end.kind === "exit" ? end.signal : null
    });
  }
  #shutdown(exit) {
    if (this.#shutdownPromise) return this.#shutdownPromise;
    this.#closed = true;
    if (!this.#exit) this.#exit = exit;
    this.#removeListeners();
    this.#shutdownPromise = (async () => {
      await Promise.all([
        terminateProcess(this.#launcher, this.#terminateTimeoutMs),
        terminateProcess(this.#tunnel, this.#terminateTimeoutMs)
      ]);
      const finalExit = this.#exit ?? exit;
      const listeners = Array.from(this.#exitListeners);
      this.#exitListeners.clear();
      for (const listener of listeners) {
        try {
          listener(finalExit);
        } catch {
        }
      }
      this.#resolveExited(finalExit);
    })();
    return this.#shutdownPromise;
  }
  #removeListeners() {
    this.#unsubscribeLauncher?.();
    this.#unsubscribeLauncher = null;
    this.#unsubscribeTunnel?.();
    this.#unsubscribeTunnel = null;
    if (this.#signal && this.#abortListener) {
      this.#signal.removeEventListener("abort", this.#abortListener);
    }
    this.#abortListener = null;
  }
};
async function startManagedSsh(spec, options = {}) {
  const config = normalizeSpec(spec);
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new ManagedSshError("invalid_options");
  }
  const spawnProcess = options.spawn ?? defaultSpawn;
  if (typeof spawnProcess !== "function") {
    throw new ManagedSshError("invalid_options");
  }
  if (config.signal?.aborted) {
    throw new ManagedSshError("cancelled");
  }
  const preflights = [];
  let launcher = null;
  let tunnel = null;
  try {
    await verifySshConfig(config, spawnProcess, (tracked) => {
      preflights.push(tracked);
    });
    if (config.signal?.aborted) throw new ManagedSshError("cancelled");
    const launchResult = await startLauncher(config, spawnProcess, (tracked) => {
      launcher = tracked;
    });
    if (config.signal?.aborted) throw new ManagedSshError("cancelled");
    if (!launcher || launcher.ended) {
      throw launcher ? launchFailureForEnd(launcher.end) : new ManagedSshError("launch_failed");
    }
    const activeLauncher = launcher;
    await startTunnel(config, spawnProcess, launchResult.port, activeLauncher, (tracked) => {
      tunnel = tracked;
    });
    if (config.signal?.aborted) throw new ManagedSshError("cancelled");
    if (!tunnel || tunnel.ended) {
      throw new ManagedSshError("tunnel_failed");
    }
    return new ManagedSshConnectionImpl({
      launcher: activeLauncher,
      tunnel,
      endpoint: launchResult.endpoint,
      port: launchResult.port,
      projectRoot: config.expectedProjectRoot,
      terminateTimeoutMs: config.terminateTimeoutMs,
      signal: config.signal
    });
  } catch (error) {
    await Promise.all([
      ...preflights.map((process2) => terminateProcess(process2, config.terminateTimeoutMs)),
      terminateProcess(tunnel, config.terminateTimeoutMs),
      terminateProcess(launcher, config.terminateTimeoutMs)
    ]);
    if (error instanceof ManagedSshError) throw error;
    throw new ManagedSshError("spawn_failed");
  }
}

// scripts/managed-remote/remote-command.mjs
import { createHash as createHash2 } from "node:crypto";
var DEFAULT_STARTUP_TIMEOUT_SECONDS = 15;
var MAX_STARTUP_TIMEOUT_SECONDS = 120;
var MAX_PAYLOAD_BYTES3 = 32 * 1024 * 1024;
var REMOTE_LAUNCHER_PROGRAM = "texpane-remote";
var SHA256_RE = /^[0-9a-f]{64}$/;
var MAX_PATH_LENGTH2 = 4096;
var ManagedRemoteError = class extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ManagedRemoteError";
    this.code = code;
  }
};
function sha256Hex4(data) {
  return createHash2("sha256").update(data).digest("hex");
}
function toPayloadBuffer(serverJs) {
  if (Buffer.isBuffer(serverJs)) return serverJs;
  if (serverJs instanceof Uint8Array) return Buffer.from(serverJs);
  throw new ManagedRemoteError("invalid_arguments", "Server payload must be a Buffer or Uint8Array.");
}
function hasControlBreak(value) {
  return value.includes("\n") || value.includes("\r");
}
function validateProjectPath(project) {
  if (typeof project !== "string" || project.length === 0) {
    throw new ManagedRemoteError("invalid_arguments", "Project path is required.");
  }
  if (project.length > MAX_PATH_LENGTH2 || project.includes("\0") || hasControlBreak(project)) {
    throw new ManagedRemoteError("invalid_arguments", "Project path is invalid.");
  }
  if (!project.startsWith("/")) {
    throw new ManagedRemoteError("invalid_arguments", "Project path must be absolute.");
  }
  return project;
}
function validateNodePath(nodePath) {
  if (typeof nodePath !== "string") {
    throw new ManagedRemoteError("invalid_arguments", "Node path must be a string.");
  }
  if (nodePath.length === 0) return nodePath;
  if (nodePath.length > MAX_PATH_LENGTH2 || nodePath.includes("\0") || hasControlBreak(nodePath)) {
    throw new ManagedRemoteError("invalid_arguments", "Node path is invalid.");
  }
  if (!nodePath.startsWith("/")) {
    throw new ManagedRemoteError("invalid_arguments", "Node path must be absolute.");
  }
  return nodePath;
}
function validatePayload(sha256, length) {
  if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) {
    throw new ManagedRemoteError("invalid_arguments", "Payload SHA-256 must be 64 lowercase hex characters.");
  }
  if (!Number.isInteger(length) || length < 1 || length > MAX_PAYLOAD_BYTES3) {
    throw new ManagedRemoteError("invalid_arguments", "Payload length is out of range.");
  }
}
function validateStartupTimeout(seconds) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_STARTUP_TIMEOUT_SECONDS) {
    throw new ManagedRemoteError(
      "invalid_arguments",
      `Startup timeout must be an integer from 1 to ${MAX_STARTUP_TIMEOUT_SECONDS} seconds.`
    );
  }
  return seconds;
}
function shellQuote(value) {
  if (typeof value !== "string" || value.includes("\0")) {
    throw new ManagedRemoteError("invalid_arguments", "Shell arguments must be strings without NUL bytes.");
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}
function encodeLaunchHeader({ sha256, length }) {
  validatePayload(sha256, length);
  const lengthHex = length.toString(16).padStart(16, "0");
  if (lengthHex.length !== 16) {
    throw new ManagedRemoteError("invalid_arguments", "Payload length does not fit the launch header.");
  }
  const header = Buffer.from(`${lengthHex}
${sha256}
`, "ascii");
  if (header.length !== 82) {
    throw new ManagedRemoteError("invalid_arguments", "Launch header has an unexpected size.");
  }
  return header;
}
function encodeLaunchInput(payload, options = {}) {
  const bytes = toPayloadBuffer(payload);
  if (bytes.length === 0) {
    throw new ManagedRemoteError("invalid_arguments", "Payload must be non-empty.");
  }
  if (bytes.length > MAX_PAYLOAD_BYTES3) {
    throw new ManagedRemoteError("invalid_arguments", "Payload is too large.");
  }
  const sha256 = options.sha256 ?? sha256Hex4(bytes);
  const length = options.length ?? bytes.length;
  if (length !== bytes.length) {
    throw new ManagedRemoteError("invalid_arguments", "Payload length does not match the payload bytes.");
  }
  validatePayload(sha256, length);
  if (sha256 !== sha256Hex4(bytes)) {
    throw new ManagedRemoteError("invalid_arguments", "Payload SHA-256 does not match the payload bytes.");
  }
  return Buffer.concat([encodeLaunchHeader({ sha256, length }), bytes]);
}
function buildRemoteCommand(options = {}) {
  const {
    launcherSource,
    project,
    payloadSha256,
    payloadLength,
    nodePath = "",
    startupTimeoutSeconds = DEFAULT_STARTUP_TIMEOUT_SECONDS
  } = options;
  if (typeof launcherSource !== "string" || launcherSource.trim().length === 0) {
    throw new ManagedRemoteError("invalid_arguments", "Launcher source is required.");
  }
  if (launcherSource.includes("\0")) {
    throw new ManagedRemoteError("invalid_arguments", "Launcher source must not contain NUL bytes.");
  }
  validateProjectPath(project);
  validatePayload(payloadSha256, payloadLength);
  validateNodePath(nodePath);
  validateStartupTimeout(startupTimeoutSeconds);
  return [
    "sh",
    "-c",
    shellQuote(launcherSource),
    REMOTE_LAUNCHER_PROGRAM,
    shellQuote(project),
    shellQuote(payloadSha256),
    shellQuote(String(payloadLength)),
    shellQuote(nodePath),
    shellQuote(String(startupTimeoutSeconds))
  ].join(" ");
}
function createManagedRemoteLaunchPlan(options = {}) {
  const {
    launcherSource,
    serverJs,
    expectedSha256,
    project,
    nodePath = "",
    startupTimeoutSeconds = DEFAULT_STARTUP_TIMEOUT_SECONDS
  } = options ?? {};
  if (typeof launcherSource !== "string" || launcherSource.trim().length === 0) {
    throw new ManagedRemoteError("invalid_arguments", "Launcher source is required.");
  }
  if (launcherSource.includes("\0")) {
    throw new ManagedRemoteError("invalid_arguments", "Launcher source must not contain NUL bytes.");
  }
  if (typeof expectedSha256 !== "string" || !SHA256_RE.test(expectedSha256)) {
    throw new ManagedRemoteError(
      "invalid_arguments",
      "Expected server payload SHA-256 must be 64 lowercase hex characters."
    );
  }
  const payload = toPayloadBuffer(serverJs);
  if (payload.length === 0 || payload.length > MAX_PAYLOAD_BYTES3) {
    throw new ManagedRemoteError("invalid_arguments", "Server payload is empty or too large.");
  }
  const sha256 = sha256Hex4(payload);
  if (sha256 !== expectedSha256) {
    throw new ManagedRemoteError(
      "payload_hash_mismatch",
      "Server payload SHA-256 does not match the expected digest."
    );
  }
  const stdin = encodeLaunchInput(payload, { sha256, length: payload.length });
  const command = buildRemoteCommand({
    launcherSource,
    project,
    payloadSha256: sha256,
    payloadLength: payload.length,
    nodePath,
    startupTimeoutSeconds
  });
  return { command, stdin };
}

// plugin/src/managed-connection.ts
var MANAGED_TOKEN_TTL_MS = 12e4;
var MAX_MANAGED_TOKENS = 32;
var MAX_MANAGED_CHOICES = 16;
var ManagedTokenStore = class {
  entries = /* @__PURE__ */ new Map();
  maxEntries;
  ttlMs;
  constructor(options = {}) {
    this.maxEntries = options.maxEntries ?? MAX_MANAGED_TOKENS;
    this.ttlMs = options.ttlMs ?? MANAGED_TOKEN_TTL_MS;
  }
  prune(now) {
    for (const [token, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(token);
    }
  }
  insert(entry) {
    const token = randomUUID2();
    this.entries.set(token, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (!oldest) break;
      this.entries.delete(oldest);
    }
    return token;
  }
  deleteWhere(predicate) {
    for (const [token, entry] of this.entries) {
      if (predicate(entry)) this.entries.delete(token);
    }
  }
  issueChoices(panelId, targetToken, workspaceId, choices, now = Date.now()) {
    this.prune(now);
    if (choices.length > MAX_MANAGED_CHOICES) return null;
    this.deleteWhere(
      (entry) => entry.panelId === panelId && entry.targetToken === targetToken && entry.workspaceId === workspaceId
    );
    const expiresAt = now + this.ttlMs;
    return choices.map((choice) => ({
      choiceToken: this.insert({
        kind: "choice",
        panelId,
        targetToken,
        workspaceId,
        environmentId: choice.environmentId,
        expiresAt
      }),
      label: choice.name
    }));
  }
  issueCandidate(panelId, targetToken, workspaceId, binding, now = Date.now()) {
    this.prune(now);
    this.invalidateCandidates(panelId, targetToken);
    return this.insert({
      kind: "candidate",
      panelId,
      targetToken,
      workspaceId,
      binding,
      expiresAt: now + this.ttlMs
    });
  }
  /** Returns an unexpired choice from the current selection list for the same panel and target. */
  lookupChoice(panelId, targetToken, token, now = Date.now()) {
    this.prune(now);
    const entry = this.entries.get(token);
    if (!entry || entry.kind !== "choice" || entry.panelId !== panelId || entry.targetToken !== targetToken) {
      return null;
    }
    return entry;
  }
  lookupCandidate(panelId, targetToken, token, now = Date.now()) {
    this.prune(now);
    const entry = this.entries.get(token);
    if (!entry || entry.kind !== "candidate" || entry.panelId !== panelId || entry.targetToken !== targetToken) {
      return null;
    }
    return entry;
  }
  /** Returns the single unexpired confirmation for this panel, target and workspace, if any. */
  lookupConfirmation(panelId, targetToken, workspaceId, now = Date.now()) {
    this.prune(now);
    let found = null;
    for (const entry of this.entries.values()) {
      if (entry.kind === "candidate" && entry.panelId === panelId && entry.targetToken === targetToken && entry.workspaceId === workspaceId && entry.expiresAt > now) {
        if (found) return null;
        found = entry;
      }
    }
    return found;
  }
  /** Returns the active choice token for one exact environment id, never by label or position. */
  choiceTokenForEnvironment(panelId, targetToken, workspaceId, environmentId, now = Date.now()) {
    this.prune(now);
    let found = null;
    for (const [token, entry] of this.entries) {
      if (entry.kind === "choice" && entry.panelId === panelId && entry.targetToken === targetToken && entry.workspaceId === workspaceId && entry.expiresAt > now && entry.environmentId === environmentId) {
        if (found !== null) return null;
        found = token;
      }
    }
    return found;
  }
  removeCandidate(panelId, targetToken, token) {
    const entry = this.entries.get(token);
    if (entry && entry.kind === "candidate" && entry.panelId === panelId && entry.targetToken === targetToken) {
      this.entries.delete(token);
    }
  }
  /** Drops every candidate for one panel and target while keeping its current choice list. */
  invalidateCandidates(panelId, targetToken) {
    this.deleteWhere(
      (entry) => entry.kind === "candidate" && entry.panelId === panelId && entry.targetToken === targetToken
    );
  }
  /** Drops every choice and candidate for one panel and exact target token. */
  invalidateTargetToken(panelId, targetToken) {
    this.deleteWhere((entry) => entry.panelId === panelId && entry.targetToken === targetToken);
  }
  invalidatePanel(panelId) {
    this.deleteWhere((entry) => entry.panelId === panelId);
  }
  invalidatePanelExcept(panelId, workspaceId) {
    this.deleteWhere((entry) => entry.panelId === panelId && entry.workspaceId !== workspaceId);
  }
  invalidateWorkspace(workspaceId) {
    this.deleteWhere((entry) => entry.workspaceId === workspaceId);
  }
  clear() {
    this.entries.clear();
  }
};
function managedCodeForDiscoveryReason(reason) {
  switch (reason) {
    case "cli_aborted":
      return "cancelled";
    case "cli_unavailable":
    case "cli_failed":
    case "cli_timeout":
    case "cli_output_too_large":
    case "invalid_cli_output":
    case "list_truncated":
    case "invalid_request":
    case "invalid_binding":
    case "not_approved":
    case "workspace_local":
    case "unsupported_host":
      return "managed_unavailable";
    case "invalid_alias":
      return "managed_invalid_alias";
    case "runtime_missing":
    case "deployment_missing":
    case "ssh_target_missing":
    case "worktree_missing":
      return "managed_no_match";
    case "runtime_duplicate":
    case "runtime_stale":
    case "deployment_ambiguous":
    case "ssh_target_duplicate":
    case "worktree_duplicate":
    case "worktree_mismatch":
    case "worktree_truncated":
    case "host_not_covered":
    case "binding_changed":
      return "managed_target_changed";
  }
}
function managedCodeForRevalidationReason(reason) {
  switch (reason) {
    case "cli_aborted":
      return "cancelled";
    case "cli_unavailable":
    case "cli_failed":
    case "cli_timeout":
    case "cli_output_too_large":
    case "invalid_cli_output":
    case "list_truncated":
    case "invalid_request":
      return "managed_unavailable";
    case "invalid_alias":
      return "managed_invalid_alias";
    default:
      return "managed_target_changed";
  }
}
function managedCodeForApprovalReason(reason) {
  switch (reason) {
    case "invalid_alias":
      return "managed_invalid_alias";
    case "invalid_binding":
    case "not_approved":
      return "managed_unavailable";
    default:
      return "managed_unavailable";
  }
}
function managedCodeForSshError(error) {
  if (!(error instanceof ManagedSshError)) return "managed_start_failed";
  switch (error.code) {
    case "cancelled":
      return "cancelled";
    case "node_required":
      return "managed_node_required";
    case "node_incompatible":
      return "managed_node_incompatible";
    case "node_runtime_invalid":
      return "managed_node_runtime_invalid";
    case "launch_timeout":
    case "tunnel_timeout":
      return "managed_timeout";
    case "tunnel_failed":
    case "unsupported_port":
    case "closed":
      return "managed_tunnel_failed";
    case "invalid_destination":
    case "destination_not_mapped":
    case "unsafe_ssh_config":
      return "managed_invalid_alias";
    default:
      return "managed_start_failed";
  }
}
function bindingMatchesTarget(binding, target, environmentId) {
  if (binding.workspaceId !== target.workspaceId) return false;
  if (target.kind === "listed") {
    return binding.discovery === "listed" && binding.workspaceHostId === target.hostId && binding.projectPath === target.root && environmentId === null;
  }
  if (binding.discovery !== "desktop-unlisted") return false;
  if (binding.workspaceHostId !== `ssh:${binding.sshTargetId}` && binding.workspaceHostId !== `runtime:${binding.runtimeId}`) {
    return false;
  }
  return environmentId === null || binding.runtimeId === environmentId;
}
function sameManagedBinding(left, right) {
  return left.workspaceId === right.workspaceId && left.discovery === right.discovery && left.workspaceHostId === right.workspaceHostId && left.runtimeId === right.runtimeId && left.runtimeInstanceId === right.runtimeInstanceId && left.deploymentGeneration === right.deploymentGeneration && left.runtimeName === right.runtimeName && left.runtimeQuery === right.runtimeQuery && left.sshTargetId === right.sshTargetId && left.sshTargetName === right.sshTargetName && left.projectPath === right.projectPath && left.requiresConfirmation === right.requiresConfirmation;
}
async function revalidateLiveBinding(binding, kind, cli, signal) {
  const expected = {
    ...binding,
    discovery: kind === "listed" ? "listed" : "desktop-unlisted"
  };
  const result = await revalidateManagedTarget({ binding: expected }, { cli, signal });
  if (result.status === "current") return "ok";
  switch (result.reason) {
    // An incomplete inventory cannot authorize a request or prove that a session moved.
    case "worktree_missing":
    case "worktree_truncated":
    case "host_not_covered":
    case "cli_aborted":
      return "workspace_unavailable";
    default:
      return managedCodeForRevalidationReason(result.reason) === "managed_unavailable" ? "workspace_unavailable" : "target_changed";
  }
}
async function openManagedSsh(approved, signal, deps) {
  const assets = (deps.assets ?? getManagedAssets)();
  const launch = createManagedRemoteLaunchPlan({
    launcherSource: assets.launcherSource,
    serverJs: assets.payload,
    expectedSha256: assets.sha256,
    project: approved.projectPath
  });
  return startManagedSsh(
    {
      approvedDestination: approveSshDestination(approved.sshTargetName),
      expectedProjectRoot: approved.projectPath,
      launch,
      signal
    },
    deps.spawn ? { spawn: deps.spawn } : {}
  );
}

// plugin/src/workspace-backend.ts
function selectionRequiredError() {
  return codedError("no_project", "Select a project in the TeXPane sidebar first.");
}
function staleSelectionError() {
  return codedError("stale_selection", "The selected project changed. Refresh and try again.");
}
function codedError(code, message) {
  return Object.assign(new Error(message), { code });
}
function validateRemoteTargetFile(raw) {
  if (raw === null || raw === void 0) return null;
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 1024) {
    throw codedError("invalid_params", "Invalid file path.");
  }
  let rel;
  try {
    rel = normalizeRelativePath(raw);
  } catch (err) {
    const code = err instanceof PathError ? err.code : "invalid_path";
    throw codedError(code, "The project file path is invalid.");
  }
  if (isForbiddenRelativePath(rel)) {
    throw codedError("forbidden_path", "The project file is not accessible.");
  }
  if (!rel.toLowerCase().endsWith(".tex")) {
    throw codedError("not_allowed", "The custom editor can only open editable .tex source files.");
  }
  return rel;
}
var REMOTE_REQUEST_MESSAGES = {
  invalid_params: "The remote request is invalid.",
  invalid_path: "The remote project path is invalid.",
  forbidden_path: "The remote project does not allow that file.",
  outside_project: "The remote project does not allow that file.",
  not_allowed: "The remote project does not allow that file.",
  symlink: "The remote project does not allow that file.",
  not_found: "The remote project file was not found.",
  too_large: "The remote file is too large.",
  untrusted: "Enable compilation for the remote project first.",
  no_main: "The remote project has no main document.",
  conflict: "The remote file changed.",
  sync_unavailable: "The remote project has no compiled PDF with SyncTeX data.",
  tool_missing: "A required TeX tool is missing on the remote host.",
  compile_failed: "The remote compilation failed.",
  stale_revision: "The PDF has been updated; locate again.",
  no_pdf: "This project has no successfully compiled PDF yet.",
  candidate_limit: "Too many remote files share this content hash; resolve the document manually.",
  unauthorized: "The remote TeXPane session is no longer authorized. Reconnect from the TeXPane panel.",
  bad_token: "The remote TeXPane session is no longer authorized. Reconnect from the TeXPane panel.",
  forbidden: "The remote TeXPane service denied the request.",
  timeout: "The remote TeXPane service did not respond in time.",
  aborted: "The remote request was cancelled.",
  unreachable: "Could not reach the remote TeXPane service.",
  invalid_response: "The remote TeXPane service returned an invalid response.",
  response_too_large: "The remote response was too large.",
  unexpected_redirect: "The remote service redirected the request.",
  project_mismatch: "The remote service is serving a different project root.",
  version_mismatch: "The remote TeXPane version does not match this plugin.",
  protocol_unsupported: "The remote TeXPane service does not support the required remote protocol.",
  not_texpane: "The loopback service is not TeXPane.",
  bad_host: "The remote TeXPane service rejected the request host.",
  bad_origin: "The remote TeXPane service rejected the request origin.",
  bad_fetch_site: "The remote TeXPane service rejected the request origin.",
  method_not_allowed: "The remote TeXPane service does not support this request.",
  no_project: "Select a project in the TeXPane sidebar first.",
  stale_selection: "The selected project changed. Refresh and try again.",
  invalid_selection: "The selected project is not available in this workspace."
};
function sanitizeRemoteRequestError(err) {
  const rawCode = err instanceof RemoteProjectError ? err.code : "";
  const code = rawCode === "stale_generation" ? "stale_selection" : rawCode;
  const safeCode = Object.prototype.hasOwnProperty.call(REMOTE_REQUEST_MESSAGES, code) ? code : "unavailable";
  return codedError(safeCode, REMOTE_REQUEST_MESSAGES[safeCode] ?? "The remote project request failed.");
}
var FATAL_CONNECTION_CODES = /* @__PURE__ */ new Set([
  "unauthorized",
  "forbidden",
  "bad_token",
  "bad_host",
  "bad_origin",
  "bad_fetch_site",
  "not_texpane",
  "protocol_unsupported",
  "project_mismatch",
  "version_mismatch",
  "unexpected_redirect",
  "invalid_response",
  "response_too_large",
  "method_not_allowed"
]);
function isFatalRemoteConnectionCode(code) {
  return FATAL_CONNECTION_CODES.has(code);
}
function connectionCodeForRemoteError(code) {
  switch (code) {
    case "unauthorized":
    case "bad_token":
      return "unauthorized";
    case "forbidden":
      return "forbidden";
    case "not_texpane":
      return "not_texpane";
    case "protocol_unsupported":
      return "protocol_unsupported";
    case "project_mismatch":
      return "project_mismatch";
    case "version_mismatch":
      return "version_mismatch";
    case "unexpected_redirect":
      return "unexpected_redirect";
    case "invalid_response":
      return "invalid_response";
    case "response_too_large":
      return "response_too_large";
    case "timeout":
      return "timeout";
    case "aborted":
      return "aborted";
    case "unreachable":
      return "unreachable";
    default:
      return "connect_failed";
  }
}

// plugin/src/workspace-resolution.ts
import { realpath as realpath2 } from "node:fs/promises";
import path12 from "node:path";
var MAX_WORKSPACE_ID_LENGTH2 = 4096;
var MAX_LIST_ATTEMPTS = 2;
var REMOTE_HOST_PREFIXES = ["ssh:", "runtime:"];
var WorkspaceResolutionError = class extends Error {
  code;
  /** Pinned workspace id when resolution failed after selecting a target. */
  workspaceId;
  constructor(code, message, workspaceId) {
    super(message);
    this.name = "WorkspaceResolutionError";
    this.code = code;
    this.workspaceId = workspaceId;
  }
};
function isValidWorkspaceId2(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_WORKSPACE_ID_LENGTH2;
}
function requestedWorkspaceId(input) {
  if (!input || typeof input !== "object") return null;
  const value = input.workspaceId;
  if (value == null) return null;
  if (!isValidWorkspaceId2(value)) {
    throw new WorkspaceResolutionError("invalid_params", "Invalid workspace identifier.");
  }
  return value;
}
function mayRetryListError(err) {
  if (typeof err !== "object" || err === null) return false;
  const failure = err;
  if (failure.retryable !== true || failure.code === "rate_limited") return false;
  const retryAfterMs = failure.retryAfterMs;
  if (typeof retryAfterMs === "number" && (!Number.isFinite(retryAfterMs) || retryAfterMs > 0)) return false;
  return true;
}
async function focusedWorkspaceId(host) {
  let context;
  try {
    context = await host.host.call("workspace.readContext");
  } catch {
    throw new WorkspaceResolutionError(
      "workspace_unavailable",
      "Could not read the focused workspace from Orca. Try again in a moment."
    );
  }
  if (context == null) {
    throw new WorkspaceResolutionError(
      "no_workspace",
      "No Orca workspace is focused. Open a project workspace first."
    );
  }
  if (typeof context !== "object" || Array.isArray(context)) {
    throw new WorkspaceResolutionError(
      "workspace_unavailable",
      "Could not read the focused workspace from Orca: invalid response."
    );
  }
  const workspaceId = context.workspaceId;
  if (workspaceId === void 0) {
    throw new WorkspaceResolutionError(
      "no_workspace",
      "No Orca workspace is focused. Open a project workspace first."
    );
  }
  if (!isValidWorkspaceId2(workspaceId)) {
    throw new WorkspaceResolutionError("workspace_unavailable", "The focused workspace identifier is invalid.");
  }
  return workspaceId;
}
async function readWorkspaceList(host, workspaceId) {
  let list;
  for (let attempt = 1; ; attempt++) {
    try {
      list = await host.host.call("workspace.list");
      break;
    } catch (err) {
      if (attempt >= MAX_LIST_ATTEMPTS || !mayRetryListError(err)) {
        throw new WorkspaceResolutionError(
          "workspace_unavailable",
          "Could not read the workspace list from Orca. Try again in a moment.",
          workspaceId
        );
      }
    }
  }
  if (!list || typeof list !== "object" || Array.isArray(list)) {
    throw new WorkspaceResolutionError(
      "workspace_unavailable",
      "Could not read the workspace list from Orca: invalid response.",
      workspaceId
    );
  }
  const { workspaces, truncated } = list;
  if (!Array.isArray(workspaces) || typeof truncated !== "boolean") {
    throw new WorkspaceResolutionError(
      "workspace_unavailable",
      "Could not read the workspace list from Orca: invalid response.",
      workspaceId
    );
  }
  return { workspaces, truncated };
}
function localPathProblem(value) {
  if (typeof value !== "string" || value.length === 0) {
    return "This workspace has no accessible folder path.";
  }
  if (value.includes("\0")) {
    return "The workspace path is not a valid local filesystem path.";
  }
  if (value.startsWith("\\\\") || value.startsWith("//")) {
    return "The workspace path is not a local filesystem path. Open a local folder or connect to a paired Linux workspace in Orca.";
  }
  if (!path12.isAbsolute(value)) {
    return "The workspace path is not absolute and cannot be opened as a local project.";
  }
  return null;
}
function remotePathProblem(value) {
  if (typeof value !== "string" || value.length === 0) return true;
  if (value.includes("\0")) return true;
  return value.trim().length === 0;
}
function isDocumentedRemoteHost(hostId) {
  const prefix = REMOTE_HOST_PREFIXES.find((candidate) => hostId.startsWith(candidate));
  if (!prefix) return false;
  const suffix = hostId.slice(prefix.length);
  if (suffix.length === 0 || /\s/.test(suffix)) return false;
  for (let index = 0; index < suffix.length; index++) {
    const code = suffix.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}
function classifyHost(row, workspaceId) {
  const hostId = row.hostId;
  if (hostId === null) {
    if (row.kind === "folder") return { kind: "local" };
    throw new WorkspaceResolutionError(
      "unsupported_host",
      "The workspace host could not be identified.",
      workspaceId
    );
  }
  if (hostId === "local") return { kind: "local" };
  if (typeof hostId === "string" && isDocumentedRemoteHost(hostId)) return { kind: "remote", hostId };
  throw new WorkspaceResolutionError(
    "unsupported_host",
    "The workspace host could not be identified.",
    workspaceId
  );
}
async function resolveWorkspace(host, requested, options = {}) {
  const explicit = requested != null;
  let workspaceId;
  let inventory;
  if (requested == null) {
    if (options.parallelInventory) {
      const [focus, rows] = await Promise.allSettled([focusedWorkspaceId(host), readWorkspaceList(host)]);
      if (focus.status === "rejected") throw focus.reason;
      workspaceId = focus.value;
      if (rows.status === "rejected") {
        throw new WorkspaceResolutionError(
          "workspace_unavailable",
          "Could not read the workspace list from Orca.",
          workspaceId
        );
      }
      inventory = rows.value;
    } else {
      workspaceId = await focusedWorkspaceId(host);
    }
  } else if (isValidWorkspaceId2(requested)) {
    workspaceId = requested;
  } else {
    throw new WorkspaceResolutionError("invalid_params", "Invalid workspace identifier.");
  }
  const { workspaces, truncated } = inventory ?? await readWorkspaceList(host, workspaceId);
  const matches = workspaces.filter(
    (row2) => row2 !== null && typeof row2 === "object" && row2.id === workspaceId
  );
  if (matches.length > 1) {
    throw new WorkspaceResolutionError(
      "workspace_unavailable",
      "The workspace list contains multiple entries for the requested workspace.",
      workspaceId
    );
  }
  const row = matches[0];
  if (!row) {
    if (truncated) {
      throw new WorkspaceResolutionError(
        "workspace_unavailable",
        "Orca's workspace list is truncated, so the requested workspace could not be looked up. Close unused workspaces or refresh Orca, then try again.",
        workspaceId
      );
    }
    throw new WorkspaceResolutionError(
      "workspace_unlisted",
      explicit ? "The requested workspace is not in Orca's workspace list. Open it in Orca or refresh the workspace list, then try again." : "The focused workspace is not in Orca's workspace list. Open or refresh that workspace in Orca, then try again.",
      workspaceId
    );
  }
  const classification = classifyHost(row, workspaceId);
  const rawPath = row.path;
  const rawName = row.name;
  if (classification.kind === "remote") {
    if (remotePathProblem(rawPath)) {
      throw new WorkspaceResolutionError(
        "workspace_unavailable",
        "The workspace has no folder path on its host.",
        workspaceId
      );
    }
    return {
      kind: "remote",
      workspaceId,
      hostId: classification.hostId,
      path: rawPath,
      name: typeof rawName === "string" ? rawName : workspaceId
    };
  }
  const problem = localPathProblem(rawPath);
  if (problem) throw new WorkspaceResolutionError("unsupported_host", problem, workspaceId);
  const localPath = rawPath;
  return canonicalizeLocalWorkspace(
    {
      kind: "local",
      workspaceId,
      root: localPath,
      name: typeof rawName === "string" ? rawName : path12.basename(localPath)
    },
    options.canonicalizeLocalPath
  );
}
async function canonicalizeLocalWorkspace(workspace, canonicalize = realpath2) {
  const { workspaceId } = workspace;
  let root;
  try {
    root = await canonicalize(workspace.root);
  } catch {
    throw new WorkspaceResolutionError(
      "workspace_unavailable",
      "Could not access the workspace folder. Check that it exists and is readable, then try again.",
      workspaceId
    );
  }
  const canonicalProblem = localPathProblem(root);
  if (canonicalProblem) throw new WorkspaceResolutionError("unsupported_host", canonicalProblem, workspaceId);
  return { ...workspace, root };
}

// plugin/src/remote-connection.ts
var MAX_RECORDS = 8;
var MAX_PENDING_CONNECTS = 4;
var MAX_TARGET_TOKENS = 64;
var MAX_MANAGED_TOKEN_LENGTH = 128;
var RemoteConnectionError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "RemoteConnectionError";
    this.code = code;
  }
};
var FOCUS_HANDOFF_MS = 1500;
var SAFE_MESSAGES3 = {
  not_remote: "This workspace is not a remote workspace.",
  no_workspace: "Open a workspace first.",
  workspace_unlisted: "The workspace is not listed by Orca.",
  workspace_unavailable: "The workspace could not be resolved safely.",
  unsupported_host: "The workspace host is not supported.",
  invalid_params: "The request is invalid.",
  too_many_connections: "Too many remote connections are active. Disconnect one first.",
  project_mismatch: "The remote service is serving a different project root.",
  version_mismatch: "The remote TeXPane version does not match this plugin.",
  not_texpane: "The remote service is not TeXPane.",
  protocol_unsupported: "The remote TeXPane service does not support the required remote protocol.",
  unauthorized: "The remote TeXPane token was rejected.",
  forbidden: "The remote TeXPane service denied the request.",
  bad_token: "The remote TeXPane token was rejected.",
  invalid_endpoint: "The remote TeXPane endpoint is invalid.",
  invalid_token: "The remote TeXPane token is invalid.",
  invalid_expected_root: "The remote project root is invalid.",
  unreachable: "Could not reach the remote TeXPane service.",
  timeout: "The remote TeXPane service did not respond in time.",
  aborted: "The connection attempt was cancelled.",
  invalid_response: "The remote TeXPane service returned an invalid response.",
  response_too_large: "The remote response was too large.",
  unexpected_redirect: "The remote service redirected the request.",
  target_changed: "The workspace changed before the connection completed. Try again.",
  cancelled: "The connection attempt was cancelled.",
  connect_failed: "Could not connect to the remote TeXPane service.",
  remote_not_connected: "This remote workspace is not connected. Connect it from the TeXPane panel.",
  managed_unavailable: "Managed SSH connection is not available for this workspace.",
  managed_no_match: "No managed SSH workspace was found for this workspace.",
  managed_target_changed: "The workspace changed before the connection completed. Try again.",
  managed_invalid_alias: "The SSH target is not a safe, verified OpenSSH host mapping.",
  managed_node_required: "The project host needs Node.js 22 or newer to run TeXPane.",
  managed_node_incompatible: "Upgrade Node.js on the project host to version 22 or newer.",
  managed_node_runtime_invalid: "Node.js runtime verification failed on the project host.",
  managed_start_failed: "Could not start TeXPane on the project host.",
  managed_tunnel_failed: "Could not establish the SSH tunnel to the project host.",
  managed_timeout: "The connection to the project host timed out."
};
function remoteConnectionMessage(code) {
  return SAFE_MESSAGES3[code] ?? SAFE_MESSAGES3.connect_failed;
}
var CLIENT_ERROR_CODES = /* @__PURE__ */ new Set([
  "invalid_endpoint",
  "invalid_token",
  "invalid_expected_root",
  "not_texpane",
  "protocol_unsupported",
  "project_mismatch",
  "version_mismatch",
  "unauthorized",
  "forbidden",
  "bad_token",
  "unreachable",
  "timeout",
  "aborted",
  "invalid_response",
  "response_too_large",
  "unexpected_redirect"
]);
var WORKSPACE_ERROR_CODES = /* @__PURE__ */ new Set([
  "invalid_params",
  "no_workspace",
  "workspace_unlisted",
  "workspace_unavailable",
  "unsupported_host"
]);
function connectionError(code) {
  return new RemoteConnectionError(code, SAFE_MESSAGES3[code]);
}
function clientErrorCode(err) {
  if (err instanceof RemoteProjectError && CLIENT_ERROR_CODES.has(err.code)) {
    return err.code;
  }
  return "connect_failed";
}
function workspaceErrorCode(err) {
  if (err instanceof WorkspaceResolutionError && WORKSPACE_ERROR_CODES.has(err.code)) {
    return err.code;
  }
  return "workspace_unavailable";
}
function validationError(err) {
  return workspaceErrorCode(err) === "workspace_unavailable" ? "workspace_unavailable" : "target_changed";
}
function status(target, phase, options = {}) {
  return {
    target,
    phase,
    canConnect: false,
    canDisconnect: false,
    ...options
  };
}
function recordStatus(record) {
  const phase = record?.phase ?? "idle";
  const hasClient = Boolean(record?.client);
  const reconnecting = phase === "retry" && hasClient;
  return {
    target: "remote",
    phase,
    canConnect: phase === "idle" || phase === "disconnected" || phase === "retry" && !hasClient,
    canDisconnect: phase === "connecting" || phase === "connected" || reconnecting,
    ...record?.environment && (phase === "connected" || reconnecting) ? { environment: record.environment } : {},
    ...record?.code ? { code: record.code } : {}
  };
}
function samePinnedTarget(left, right) {
  if (left.kind !== right.kind || left.workspaceId !== right.workspaceId) return false;
  if (left.kind === "listed" && right.kind === "listed") {
    return left.hostId === right.hostId && left.root === right.root;
  }
  return true;
}
var RemoteConnectionManager = class {
  host;
  callbacks;
  managed;
  managedTokens;
  records = /* @__PURE__ */ new Map();
  pending = /* @__PURE__ */ new Map();
  targetTokens = /* @__PURE__ */ new Map();
  targetTokenIndex = /* @__PURE__ */ new Map();
  operations = /* @__PURE__ */ new Set();
  teardowns = /* @__PURE__ */ new Set();
  disposed = false;
  nextConnectionId = 0;
  focusedWorkspaceId = null;
  focusVersion = 0;
  constructor(host, callbacks = {}, options) {
    this.host = host;
    this.callbacks = callbacks;
    this.managed = options.managed;
    this.managedTokens = new ManagedTokenStore(options.managedTokens);
  }
  /** SSH stays live while the event stream reconnects. Pending and failed attempts do not count. */
  activeCount() {
    let count = 0;
    for (const record of this.records.values()) {
      if (record.established) count++;
    }
    return count;
  }
  /** Passive status only. Never use this to authorize reads. */
  isConnected(workspaceId) {
    return !this.disposed && this.records.get(workspaceId)?.phase === "connected";
  }
  /** A returning workspace must prove its identity before its connection can be used. */
  noteFocus(workspaceId, prepare = false) {
    if (this.disposed || typeof workspaceId !== "string" || !workspaceId.trim()) return;
    const previous = this.focusedWorkspaceId;
    if (previous === workspaceId) return;
    this.focusVersion++;
    if (previous) this.cancelFocusCheck(this.records.get(previous));
    this.focusedWorkspaceId = workspaceId;
    const record = this.records.get(workspaceId);
    if (!record?.established) return;
    record.needsProof = true;
    record.proof?.abort.abort();
    record.proof = void 0;
    const binding = record.binding;
    if (!prepare || !binding || record.phase !== "connected") return;
    const abort = new AbortController();
    const result = this.resolveTarget(workspaceId).then(async (target) => {
      if (abort.signal.aborted || !this.matchesBinding(binding, target)) return null;
      const outcome = await revalidateLiveBinding(binding, target.kind, this.managed.cli, abort.signal);
      return { kind: target.kind, outcome, at: performance.now() };
    }).catch(() => null);
    record.focusCheck = { abort, result };
  }
  cancelFocusCheck(record) {
    if (!record?.focusCheck) return;
    record.focusCheck.abort.abort();
    record.focusCheck = void 0;
  }
  deleteTargetToken(token) {
    const entry = this.targetTokens.get(token);
    if (!entry) return;
    this.targetTokens.delete(token);
    if (this.targetTokenIndex.get(entry.key) === token) this.targetTokenIndex.delete(entry.key);
  }
  /**
   * Returns one stable token for the exact panel and verified target, including focused mode.
   * A changed target or mode replaces the panel's token and invalidates its managed tokens.
   */
  issueTargetToken(panelId, target) {
    const key = JSON.stringify([
      panelId,
      target.kind,
      target.workspaceId,
      target.kind === "listed" ? target.hostId : null,
      target.kind === "listed" ? target.root : null,
      target.focused
    ]);
    const existingToken = this.targetTokenIndex.get(key);
    if (existingToken) {
      const existing = this.targetTokens.get(existingToken);
      if (existing && existing.panelId === panelId && existing.key === key) return existingToken;
      this.targetTokenIndex.delete(key);
    }
    for (const [token2, entry] of this.targetTokens) {
      if (entry.panelId === panelId && entry.target.workspaceId === target.workspaceId) {
        this.managedTokens.invalidateTargetToken(panelId, token2);
        this.deleteTargetToken(token2);
      }
    }
    const token = randomUUID3();
    this.targetTokens.set(token, { panelId, target, key, discoverySeq: 0 });
    this.targetTokenIndex.set(key, token);
    while (this.targetTokens.size > MAX_TARGET_TOKENS) {
      const oldest = this.targetTokens.keys().next().value;
      if (!oldest) break;
      const oldestEntry = this.targetTokens.get(oldest);
      if (oldestEntry) this.managedTokens.invalidateTargetToken(oldestEntry.panelId, oldest);
      this.deleteTargetToken(oldest);
    }
    return token;
  }
  lookupTargetEntry(panelId, token) {
    if (typeof token !== "string" || token.length === 0 || token.length > 128) return null;
    const entry = this.targetTokens.get(token);
    if (!entry || entry.panelId !== panelId) return null;
    return entry;
  }
  /** Supersedes focused tokens for other workspaces (or all focused tokens when local). */
  supersedeFocusedTargets(panelId, keepWorkspaceId) {
    for (const [token, entry] of this.targetTokens) {
      if (entry.panelId === panelId && entry.target.focused && entry.target.workspaceId !== keepWorkspaceId) {
        entry.discoverySeq += 1;
        this.managedTokens.invalidateTargetToken(panelId, token);
      }
    }
  }
  lookupTargetToken(panelId, token) {
    return this.lookupTargetEntry(panelId, token)?.target ?? null;
  }
  hasTargetToken(panelId, token) {
    return this.lookupTargetEntry(panelId, token) !== null;
  }
  /** Creates an abort signal that also aborts when the manager is disposed. */
  operationSignal(requestSignal2) {
    const controller = new AbortController();
    this.operations.add(controller);
    const onAbort = () => controller.abort();
    if (requestSignal2) {
      if (requestSignal2.aborted) controller.abort();
      else requestSignal2.addEventListener("abort", onAbort, { once: true });
    }
    return {
      signal: controller.signal,
      release: () => {
        this.operations.delete(controller);
        requestSignal2?.removeEventListener("abort", onAbort);
      }
    };
  }
  closeTransport(transport) {
    let closing;
    try {
      closing = transport.close();
    } catch {
      closing = Promise.resolve();
    }
    const tracked = Promise.resolve(closing).catch(() => void 0).finally(() => {
      this.teardowns.delete(tracked);
    });
    this.teardowns.add(tracked);
  }
  async awaitTeardowns() {
    while (this.teardowns.size > 0) {
      await Promise.allSettled([...this.teardowns]);
    }
  }
  statusFor(record, targetToken) {
    const result = recordStatus(record);
    return targetToken ? { ...result, targetToken } : result;
  }
  notifyChanged(workspaceId, connected, connectionId) {
    try {
      this.callbacks.onConnectionChanged?.(workspaceId, connected, connectionId);
    } catch {
    }
  }
  notifyState(workspaceId, connectionId, state) {
    try {
      this.callbacks.onState?.(workspaceId, connectionId, state);
    } catch {
    }
  }
  currentConnection(workspaceId, connectionId) {
    if (this.disposed) return null;
    const record = this.records.get(workspaceId);
    if (!record || record.connectionId !== connectionId || !record.client) return null;
    if (record.phase !== "connected" && record.phase !== "retry") return null;
    return record;
  }
  currentConnected(workspaceId, connectionId) {
    const record = this.currentConnection(workspaceId, connectionId);
    return record && record.phase === "connected" ? record : null;
  }
  dropResources(record, notify) {
    const wasEstablished = record.established === true;
    const connectionId = record.connectionId;
    if (wasEstablished) this.clearWorkspaceTokens(record.target.workspaceId);
    this.cancelFocusCheck(record);
    record.proof?.abort.abort();
    record.proof = void 0;
    record.binding = void 0;
    record.announced = false;
    record.established = false;
    const watch2 = record.watch;
    record.watch = void 0;
    const transport = record.transport;
    record.transport = void 0;
    const exitUnsub = record.managedExitUnsub;
    record.managedExitUnsub = void 0;
    record.client = void 0;
    record.identity = void 0;
    record.connectionId = void 0;
    record.environment = void 0;
    try {
      watch2?.close();
    } catch {
    }
    try {
      exitUnsub?.();
    } catch {
    }
    if (transport) this.closeTransport(transport);
    if (wasEstablished && notify) {
      this.notifyChanged(record.target.workspaceId, false, connectionId);
    }
    return wasEstablished;
  }
  abortPending(workspaceId) {
    const attempt = this.pending.get(workspaceId);
    if (!attempt) return false;
    this.pending.delete(workspaceId);
    attempt.abort.abort();
    return true;
  }
  clearWorkspaceTokens(workspaceId, except) {
    for (const [token, entry] of this.targetTokens) {
      if (entry.target.workspaceId === workspaceId && token !== except) this.deleteTargetToken(token);
    }
    this.managedTokens.invalidateWorkspace(workspaceId);
  }
  invalidateWorkspace(workspaceId) {
    this.abortPending(workspaceId);
    this.clearWorkspaceTokens(workspaceId);
    const record = this.records.get(workspaceId);
    if (!record) return;
    this.dropResources(record, true);
    this.records.delete(workspaceId);
  }
  /** Removes all session state on workspace removal or local reclassification. */
  forgetWorkspace(workspaceId) {
    if (this.disposed) return;
    this.invalidateWorkspace(workspaceId);
  }
  hasActiveResources(record) {
    return Boolean(record && (record.client || record.watch || record.announced || record.established));
  }
  retryStatus(panelId, target, root, code, verified = false) {
    this.setRetry(target, root, panelId, code, verified);
    return this.statusFor(this.records.get(target.workspaceId), this.issueTargetToken(panelId, target));
  }
  async resolveTarget(requested, parallelInventory = false) {
    try {
      const resolved = await resolveWorkspace(this.host, requested, {
        canonicalizeLocalPath: async (root) => root,
        parallelInventory
      });
      if (resolved.kind === "local") return resolved;
      return {
        kind: "listed",
        workspaceId: resolved.workspaceId,
        hostId: resolved.hostId,
        root: resolved.path,
        focused: requested == null
      };
    } catch (err) {
      if (err instanceof WorkspaceResolutionError && err.code === "workspace_unlisted" && err.workspaceId) {
        const pinned = this.records.get(err.workspaceId);
        if (requested == null || pinned?.established || pinned?.target.kind === "unlisted") {
          return { kind: "unlisted", workspaceId: err.workspaceId, focused: requested == null };
        }
      }
      throw err;
    }
  }
  async verifyFocus(workspaceId) {
    let context;
    try {
      context = await this.host.host.call("workspace.readContext");
    } catch {
      return "workspace_unavailable";
    }
    if (!context || typeof context !== "object" || Array.isArray(context)) return "focus_changed";
    return context.workspaceId === workspaceId ? "ok" : "focus_changed";
  }
  async verifyTargetDetailed(target) {
    if (target.focused) {
      const focus = await this.verifyFocus(target.workspaceId);
      if (focus !== "ok") return focus;
    }
    return this.validatePinnedTarget(target);
  }
  async validatePinnedTarget(target) {
    try {
      const resolved = await resolveWorkspace(this.host, target.workspaceId);
      if (target.kind === "listed") {
        return resolved.kind === "remote" && resolved.workspaceId === target.workspaceId && resolved.hostId === target.hostId && resolved.path === target.root ? "ok" : "target_changed";
      }
      return "target_changed";
    } catch (err) {
      if (err instanceof WorkspaceResolutionError) {
        if (target.kind === "unlisted" && err.code === "workspace_unlisted") return "ok";
        if (err.code === "workspace_unavailable") return "workspace_unavailable";
        return "target_changed";
      }
      return "workspace_unavailable";
    }
  }
  matchesBinding(binding, target) {
    return target.workspaceId === binding.workspaceId && (target.kind === "unlisted" || target.kind === "listed" && target.hostId === binding.workspaceHostId && target.root === binding.projectPath);
  }
  /** Share the CLI proof across concurrent status and project requests for this session only. */
  async validateLive(record, target, statusRequest = false) {
    const binding = record.binding;
    if (!binding || !this.matchesBinding(binding, target) || record.root !== binding.projectPath || record.identity?.projectRoot !== binding.projectPath || record.client?.connectedIdentity?.projectRoot !== binding.projectPath) {
      return "target_changed";
    }
    if (record.proof) {
      return record.proof.kind === target.kind ? record.proof.result : "workspace_unavailable";
    }
    if (target.kind !== record.target.kind) record.needsProof = true;
    if (!statusRequest && !record.needsProof) return "ok";
    const prepared = statusRequest && target.focused ? record.focusCheck : void 0;
    if (prepared) record.focusCheck = void 0;
    else this.cancelFocusCheck(record);
    const abort = prepared?.abort ?? new AbortController();
    const check = async () => {
      const early = prepared && await prepared.result;
      if (abort.signal.aborted) return "workspace_unavailable";
      const result2 = early?.kind === target.kind && early.outcome === "ok" && performance.now() - early.at <= FOCUS_HANDOFF_MS ? early.outcome : await revalidateLiveBinding(binding, target.kind, this.managed.cli, abort.signal);
      if (abort.signal.aborted) return "workspace_unavailable";
      if (result2 !== "ok") return result2;
      const latest = await this.resolveTarget(binding.workspaceId);
      if (!this.matchesBinding(binding, latest)) return "target_changed";
      if (latest.kind !== target.kind || abort.signal.aborted) return "workspace_unavailable";
      record.target = target;
      return "ok";
    };
    const result = check().catch(validationError).then((outcome) => {
      if (!abort.signal.aborted) {
        record.needsProof = outcome !== "ok";
        record.proof = void 0;
      }
      return outcome;
    });
    record.proof = { kind: target.kind, abort, result };
    return result;
  }
  validateConnection(record) {
    if (record.validation) return record.validation;
    record.validation = this.resolveTarget(record.target.workspaceId).then((target) => this.validateLive(record, target)).catch(validationError).finally(() => {
      record.validation = void 0;
    });
    return record.validation;
  }
  ensureRecordCapacity(workspaceId) {
    if (this.records.has(workspaceId) || this.records.size < MAX_RECORDS) return true;
    for (const [id, record] of this.records) {
      if (this.hasActiveResources(record) || record.phase === "connecting" || this.pending.has(id)) continue;
      this.invalidateWorkspace(id);
      return true;
    }
    return false;
  }
  setRetry(target, root, panelId, code, verified = false) {
    if (this.disposed) return;
    const existing = this.records.get(target.workspaceId);
    const everEstablished = existing?.everEstablished === true;
    const priorVerifiedFailure = existing?.verifiedFailure === true && existing.code !== void 0;
    if (existing) this.dropResources(existing, true);
    if (!this.ensureRecordCapacity(target.workspaceId)) return;
    this.records.set(target.workspaceId, {
      target,
      root,
      phase: "retry",
      code,
      panelId,
      ...everEstablished ? { everEstablished: true } : {},
      ...verified || priorVerifiedFailure ? { verifiedFailure: true } : {}
    });
  }
  async currentStatus(panelId, target) {
    if (target.focused) {
      try {
        const resolved = await resolveWorkspace(this.host, null);
        if (resolved.kind === "local") return this.status(panelId, null);
      } catch {
      }
    }
    const record = this.records.get(target.workspaceId);
    if (!record || this.disposed || !samePinnedTarget(record.target, target)) {
      return status("none", "idle", { code: "cancelled" });
    }
    if (record.established) return this.status(panelId, target.focused ? null : target.workspaceId);
    return this.statusFor(record, this.issueTargetToken(panelId, target));
  }
  async status(panelId, requested, onResolved) {
    if (this.disposed) return status("none", "idle", { code: "cancelled" });
    const focusVersion = this.focusVersion;
    const lastConnection = this.nextConnectionId;
    const superseded = (id) => this.disposed || (this.records.get(id)?.connectionId ?? 0) > lastConnection;
    let target;
    try {
      target = await this.resolveTarget(requested, true);
    } catch (err) {
      const code = workspaceErrorCode(err);
      if (err instanceof WorkspaceResolutionError && err.workspaceId) {
        if (superseded(err.workspaceId)) return status("none", "idle", { code: "cancelled" });
        if (code !== "workspace_unavailable") this.invalidateWorkspace(err.workspaceId);
        else {
          const record = this.records.get(err.workspaceId);
          if (record?.established) record.needsProof = true;
        }
      }
      return status("none", "idle", { code });
    }
    if (superseded(target.workspaceId)) return status("none", "idle", { code: "cancelled" });
    if (requested == null) {
      if (focusVersion === this.focusVersion) this.noteFocus(target.workspaceId);
      else if (this.focusedWorkspaceId !== target.workspaceId) {
        return status("none", "idle", { code: "cancelled" });
      }
    }
    onResolved?.(target.workspaceId, target.kind === "local" ? target : void 0);
    if (target.kind === "local") {
      this.invalidateWorkspace(target.workspaceId);
      this.supersedeFocusedTargets(panelId, null);
      this.managedTokens.invalidatePanel(panelId);
      return status("local", "idle");
    }
    const existing = this.records.get(target.workspaceId);
    let changed = existing && !samePinnedTarget(existing.target, target);
    if (existing?.established) {
      const validation = await this.validateLive(existing, target, true);
      if (validation === "ok" && target.focused) {
        const focus = await this.verifyFocus(target.workspaceId);
        if (focus !== "ok") {
          return status("none", "idle", { code: focus === "focus_changed" ? "cancelled" : focus });
        }
      }
      if (!existing.established || this.records.get(target.workspaceId) !== existing || this.disposed) {
        return status("none", "idle", { code: "cancelled" });
      }
      if (validation === "workspace_unavailable") return status("none", "idle", { code: validation });
      changed = validation === "target_changed";
    }
    if (changed) {
      this.invalidateWorkspace(target.workspaceId);
      this.setRetry(target, target.kind === "listed" ? target.root : null, panelId, "target_changed", true);
    }
    if (target.focused && this.focusedWorkspaceId !== target.workspaceId) {
      return status("none", "idle", { code: "cancelled" });
    }
    this.supersedeFocusedTargets(panelId, target.focused ? target.workspaceId : null);
    this.managedTokens.invalidatePanelExcept(panelId, target.workspaceId);
    const token = this.issueTargetToken(panelId, target);
    return this.statusFor(this.records.get(target.workspaceId), token);
  }
  capacityFailureStatus(panelId, target, existing) {
    if (this.hasActiveResources(existing)) return status("none", "idle", { code: "too_many_connections" });
    if (existing) existing.code = "too_many_connections";
    return {
      ...existing ? this.statusFor(existing) : status("remote", "retry", {
        canConnect: true,
        code: "too_many_connections"
      }),
      code: "too_many_connections",
      targetToken: this.issueTargetToken(panelId, target)
    };
  }
  /**
   * Publishes a verified client and its managed SSH transport as the connected record and
   * starts watching it.
   */
  publishConnected(target, root, client, identity, options) {
    this.pending.delete(target.workspaceId);
    const connectionId = ++this.nextConnectionId;
    const record = {
      target,
      root,
      phase: "connected",
      panelId: options.panelId,
      client,
      identity,
      binding: options.binding,
      connectionId,
      announced: false,
      established: false,
      transport: options.transport,
      environment: options.environment
    };
    this.records.set(target.workspaceId, record);
    try {
      record.managedExitUnsub = options.transport.onExit(
        (exit) => this.transportExited(target.workspaceId, connectionId, exit)
      );
    } catch {
    }
    try {
      record.watch = client.watch({
        onState: (state) => {
          if (this.currentConnected(target.workspaceId, connectionId)) {
            if (record.needsProof) this.callbacks.onStateSkipped?.(target.workspaceId, connectionId);
            else this.notifyState(target.workspaceId, connectionId, state);
          }
        },
        onConnected: () => this.watchConnected(target.workspaceId, connectionId),
        onDisconnected: (error) => this.watchDisconnected(target.workspaceId, connectionId, error),
        onFatal: (error) => this.watchFatal(target.workspaceId, connectionId, error)
      });
    } catch (err) {
      this.dropResources(record, false);
      record.phase = "retry";
      record.code = connectionCodeForRemoteError(err instanceof RemoteProjectError ? err.code : "");
      return this.statusFor(record, options.token);
    }
    if (this.disposed) {
      this.dropResources(record, false);
      return status("none", "idle", { code: "cancelled" });
    }
    record.established = true;
    record.everEstablished = true;
    record.announced = true;
    this.notifyChanged(target.workspaceId, true, connectionId);
    return this.statusFor(record, options.token);
  }
  transportExited(workspaceId, connectionId, exit) {
    if (exit.expected || this.disposed) return;
    const record = this.currentConnection(workspaceId, connectionId);
    if (!record || record.connectionId !== connectionId) return;
    const code = exit.reason === "tunnel_exit" ? "managed_tunnel_failed" : "unreachable";
    this.dropResources(record, true);
    record.phase = "retry";
    record.code = code;
  }
  /**
   * Finds a managed SSH target for the exact workspace bound to the panel's target token.
   * Discovery only runs allowlisted Orca CLI metadata queries; it never starts SSH. Only a
   * confirmation result discloses the safe environment display label, which names the verified
   * SSH target when it differs from the runtime; paths and identifiers stay private.
   * An unexpired choice token may be inspected again while its selection list is still active;
   * starting a different selection invalidates earlier confirmations.
   */
  async managedDiscover(panelId, input, signal) {
    const fail2 = (code) => ({ kind: "error", code });
    if (this.disposed) return fail2("cancelled");
    const targetToken = input?.targetToken;
    const entry = this.lookupTargetEntry(panelId, targetToken);
    if (!entry || typeof targetToken !== "string") return fail2("managed_target_changed");
    const target = entry.target;
    if (this.records.get(target.workspaceId)?.established) return fail2("managed_target_changed");
    if (signal?.aborted) return fail2("cancelled");
    const deps = this.managed;
    const rawChoice = input?.choiceToken;
    if (rawChoice !== void 0 && (typeof rawChoice !== "string" || rawChoice.length === 0 || rawChoice.length > MAX_MANAGED_TOKEN_LENGTH)) {
      return fail2("managed_target_changed");
    }
    const choiceToken = typeof rawChoice === "string" ? rawChoice : null;
    if (choiceToken !== null) {
      if (target.kind !== "unlisted") return fail2("managed_target_changed");
      const choice = this.managedTokens.lookupChoice(panelId, targetToken, choiceToken);
      if (!choice || choice.workspaceId !== target.workspaceId) return fail2("managed_target_changed");
    }
    entry.discoverySeq += 1;
    const seq = entry.discoverySeq;
    const isLatest = () => !this.disposed && this.targetTokens.get(targetToken) === entry && entry.discoverySeq === seq;
    const invalidateTarget = () => {
      if (isLatest()) this.managedTokens.invalidateTargetToken(panelId, targetToken);
    };
    const aborted = () => this.disposed || signal?.aborted === true;
    let recoveredEnvironmentId = null;
    if (choiceToken !== null) {
      this.managedTokens.invalidateCandidates(panelId, targetToken);
    } else {
      if (target.kind === "unlisted" && target.focused) {
        const binding = this.managedTokens.lookupConfirmation(panelId, targetToken, target.workspaceId)?.binding;
        if (binding && typeof binding.runtimeId === "string" && binding.runtimeId.length > 0 && binding.requiresConfirmation === true && binding.discovery === "desktop-unlisted" && binding.runtimeQuery === "paired" && binding.workspaceHostId === `runtime:${binding.runtimeId}` && bindingMatchesTarget(binding, target, binding.runtimeId)) {
          recoveredEnvironmentId = binding.runtimeId;
        }
      }
      this.managedTokens.invalidateTargetToken(panelId, targetToken);
    }
    let verified = await this.verifyTargetDetailed(target);
    if (aborted()) {
      invalidateTarget();
      return fail2("cancelled");
    }
    if (!this.hasTargetToken(panelId, targetToken)) return fail2("managed_target_changed");
    if (!isLatest()) return fail2("cancelled");
    if (verified !== "ok") {
      invalidateTarget();
      return fail2(verified === "workspace_unavailable" ? "managed_unavailable" : "managed_target_changed");
    }
    let selection;
    let selectedEnvironmentId = null;
    if (choiceToken !== null) {
      const choice = this.managedTokens.lookupChoice(panelId, targetToken, choiceToken);
      if (!choice || choice.workspaceId !== target.workspaceId) return fail2("managed_target_changed");
      selectedEnvironmentId = choice.environmentId;
      selection = {
        kind: "desktop-unlisted",
        workspaceId: target.workspaceId,
        environmentId: choice.environmentId
      };
    } else {
      selection = target.kind === "listed" ? { kind: "listed", workspaceId: target.workspaceId, hostId: target.hostId, path: target.root } : { kind: "desktop-unlisted", workspaceId: target.workspaceId };
    }
    const operation = this.operationSignal(signal);
    try {
      const cliDeps = { cli: deps.cli, signal: operation.signal };
      const discovery = await discoverManagedTarget(selection, cliDeps);
      if (aborted()) {
        invalidateTarget();
        return fail2("cancelled");
      }
      if (!this.hasTargetToken(panelId, targetToken)) return fail2("managed_target_changed");
      if (!isLatest()) return fail2("cancelled");
      if (discovery.status === "candidate") {
        const binding = discovery.binding;
        verified = await this.verifyTargetDetailed(target);
        if (aborted()) {
          invalidateTarget();
          return fail2("cancelled");
        }
        if (!this.hasTargetToken(panelId, targetToken)) return fail2("managed_target_changed");
        if (!isLatest()) return fail2("cancelled");
        if (verified !== "ok") {
          invalidateTarget();
          return fail2(verified === "workspace_unavailable" ? "managed_unavailable" : "managed_target_changed");
        }
        if (!bindingMatchesTarget(binding, target, selectedEnvironmentId)) {
          invalidateTarget();
          return fail2("managed_target_changed");
        }
        const candidateToken = this.managedTokens.issueCandidate(
          panelId,
          targetToken,
          target.workspaceId,
          binding
        );
        return {
          kind: "confirm",
          candidateToken,
          environment: managedEnvironmentLabel(binding)
        };
      }
      if (target.kind === "unlisted" && selectedEnvironmentId === null && discovery.reason === "worktree_missing") {
        const listed = await listManagedRuntimes(cliDeps);
        if (aborted()) {
          invalidateTarget();
          return fail2("cancelled");
        }
        if (!this.hasTargetToken(panelId, targetToken)) return fail2("managed_target_changed");
        if (!isLatest()) return fail2("cancelled");
        verified = await this.verifyTargetDetailed(target);
        if (aborted()) {
          invalidateTarget();
          return fail2("cancelled");
        }
        if (!this.hasTargetToken(panelId, targetToken)) return fail2("managed_target_changed");
        if (!isLatest()) return fail2("cancelled");
        if (verified !== "ok") {
          invalidateTarget();
          return fail2(verified === "workspace_unavailable" ? "managed_unavailable" : "managed_target_changed");
        }
        if (listed.status === "none") return fail2(managedCodeForDiscoveryReason(listed.reason));
        if (!Array.isArray(listed.choices) || listed.choices.length === 0) return fail2("managed_no_match");
        for (const choice of listed.choices) {
          if (!choice || typeof choice.environmentId !== "string" || choice.environmentId.length === 0 || typeof choice.name !== "string") {
            return fail2("managed_unavailable");
          }
        }
        const issued = this.managedTokens.issueChoices(panelId, targetToken, target.workspaceId, listed.choices);
        if (!issued) return fail2("managed_unavailable");
        const selectedChoiceToken = recoveredEnvironmentId === null ? null : this.managedTokens.choiceTokenForEnvironment(
          panelId,
          targetToken,
          target.workspaceId,
          recoveredEnvironmentId
        );
        return selectedChoiceToken ? { kind: "choose", choices: issued, selectedChoiceToken } : { kind: "choose", choices: issued };
      }
      const code = managedCodeForDiscoveryReason(discovery.reason);
      if (code === "managed_target_changed") invalidateTarget();
      return fail2(code);
    } catch {
      if (aborted()) {
        invalidateTarget();
        return fail2("cancelled");
      }
      if (!isLatest()) return fail2("cancelled");
      return fail2("managed_unavailable");
    } finally {
      operation.release();
    }
  }
  /**
   * Connects the exact confirmed managed target through SSH after revalidating its binding and
   * desktop focus. Reuses the shared connection record, watch, reconnect and teardown lifecycle.
   */
  async managedConnect(panelId, input, signal) {
    if (this.disposed) return status("none", "idle", { code: "cancelled" });
    const targetToken = input?.targetToken;
    const target = this.lookupTargetToken(panelId, targetToken);
    if (!target || typeof targetToken !== "string") {
      return status("none", "idle", { code: "managed_target_changed" });
    }
    const deps = this.managed;
    const candidateToken = input?.candidateToken;
    if (typeof candidateToken !== "string" || candidateToken.length === 0 || candidateToken.length > MAX_MANAGED_TOKEN_LENGTH) {
      return status("none", "idle", { code: "managed_target_changed" });
    }
    const candidate = this.managedTokens.lookupCandidate(panelId, targetToken, candidateToken);
    if (!candidate || candidate.workspaceId !== target.workspaceId) {
      return status("none", "idle", { code: "managed_target_changed" });
    }
    if (input && (Object.prototype.hasOwnProperty.call(input, "sshAlias") || Object.prototype.hasOwnProperty.call(input, "destination"))) {
      return status("none", "idle", { code: "managed_unavailable" });
    }
    if (input?.approved !== true) return status("none", "idle", { code: "managed_unavailable" });
    const initialApproval = approveManagedTarget({
      binding: candidate.binding,
      approved: true
    });
    if (initialApproval.status !== "approved") {
      const code = managedCodeForApprovalReason(initialApproval.reason);
      if (code !== "managed_invalid_alias") this.managedTokens.invalidateTargetToken(panelId, targetToken);
      return status("none", "idle", { code });
    }
    const existing = this.records.get(target.workspaceId);
    if (existing?.established || existing && !samePinnedTarget(existing.target, target)) {
      this.managedTokens.invalidateTargetToken(panelId, targetToken);
      return status("none", "idle", { code: "managed_target_changed" });
    }
    const token = targetToken;
    if (this.pending.has(target.workspaceId)) {
      return this.statusFor(this.records.get(target.workspaceId), token);
    }
    if (this.pending.size >= MAX_PENDING_CONNECTS) {
      return this.capacityFailureStatus(panelId, target, existing);
    }
    const root = initialApproval.target.projectPath;
    if (signal?.aborted) {
      this.managedTokens.removeCandidate(panelId, targetToken, candidateToken);
      if (this.hasActiveResources(existing)) return this.currentStatus(panelId, target);
      return this.retryStatus(panelId, target, root, "cancelled");
    }
    const controller = new AbortController();
    const attempt = { workspaceId: target.workspaceId, abort: controller };
    this.pending.set(target.workspaceId, attempt);
    const stillCurrent = () => !this.disposed && this.pending.get(target.workspaceId) === attempt;
    const release = () => {
      if (stillCurrent()) this.pending.delete(target.workspaceId);
    };
    const onRequestAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onRequestAbort, { once: true });
    }
    const detachRequestSignal = () => signal?.removeEventListener("abort", onRequestAbort);
    const invalidateCandidate = () => this.managedTokens.removeCandidate(panelId, targetToken, candidateToken);
    const staleTarget = () => this.managedTokens.invalidateTargetToken(panelId, targetToken);
    const candidateCurrent = () => this.hasTargetToken(panelId, targetToken) && this.managedTokens.lookupCandidate(panelId, targetToken, candidateToken) !== null;
    let connection = null;
    let connectingRecord = null;
    const teardownConnection = async () => {
      if (!connection) return;
      const active = connection;
      connection = null;
      try {
        await active.close();
      } catch {
      }
    };
    const failAttempt = async (code, invalidate = "none") => {
      if (invalidate === "target") staleTarget();
      else if (invalidate === "candidate") invalidateCandidate();
      release();
      controller.abort();
      await teardownConnection();
      if (this.disposed) return status("none", "idle", { code: "cancelled" });
      const current = this.records.get(target.workspaceId);
      const pendingNow = this.pending.get(target.workspaceId);
      const ownsRecord = connectingRecord ? current === connectingRecord : current === existing;
      const superseded = pendingNow !== void 0 && pendingNow !== attempt;
      if (!ownsRecord || superseded) return this.currentStatus(panelId, target);
      if (connectingRecord) {
        this.dropResources(connectingRecord, false);
        this.records.delete(target.workspaceId);
        return this.retryStatus(panelId, target, root, code, true);
      }
      if (this.hasActiveResources(existing)) return status("none", "idle", { code });
      return this.retryStatus(panelId, target, root, code, true);
    };
    try {
      let verified = await this.verifyTargetDetailed(target);
      if (this.disposed) return status("none", "idle", { code: "cancelled" });
      if (!stillCurrent()) return this.currentStatus(panelId, target);
      if (signal?.aborted || controller.signal.aborted) return failAttempt("cancelled", "candidate");
      if (!candidateCurrent()) return failAttempt("managed_target_changed", "none");
      if (verified !== "ok") {
        return failAttempt(
          verified === "workspace_unavailable" ? "managed_unavailable" : "managed_target_changed",
          "target"
        );
      }
      const revalidated = await revalidateManagedTarget(
        { binding: candidate.binding },
        { cli: deps.cli, signal: controller.signal }
      );
      if (this.disposed) return status("none", "idle", { code: "cancelled" });
      if (!stillCurrent()) return this.currentStatus(panelId, target);
      if (signal?.aborted || controller.signal.aborted) return failAttempt("cancelled", "candidate");
      if (!candidateCurrent()) return failAttempt("managed_target_changed", "none");
      if (revalidated.status !== "current" || !sameManagedBinding(candidate.binding, revalidated.binding)) {
        const code = revalidated.status === "current" ? "managed_target_changed" : managedCodeForRevalidationReason(revalidated.reason);
        return failAttempt(
          code,
          code === "cancelled" ? "candidate" : code === "managed_target_changed" ? "target" : "candidate"
        );
      }
      const binding = revalidated.binding;
      const approval = approveManagedTarget({
        binding,
        approved: true
      });
      if (approval.status !== "approved") {
        const code = managedCodeForApprovalReason(approval.reason);
        return failAttempt(code, code === "managed_invalid_alias" ? "candidate" : "target");
      }
      const approved = approval.target;
      verified = await this.verifyTargetDetailed(target);
      if (this.disposed) return status("none", "idle", { code: "cancelled" });
      if (!stillCurrent()) return this.currentStatus(panelId, target);
      if (signal?.aborted || controller.signal.aborted) return failAttempt("cancelled", "candidate");
      if (!candidateCurrent()) return failAttempt("managed_target_changed", "none");
      if (verified !== "ok") {
        return failAttempt(
          verified === "workspace_unavailable" ? "managed_unavailable" : "managed_target_changed",
          "target"
        );
      }
      if (!this.ensureRecordCapacity(target.workspaceId)) {
        invalidateCandidate();
        release();
        return this.capacityFailureStatus(panelId, target, existing);
      }
      if (existing) this.dropResources(existing, true);
      connectingRecord = { target, root: approved.projectPath, phase: "connecting", panelId };
      this.records.set(target.workspaceId, connectingRecord);
      let opened;
      try {
        opened = await openManagedSsh(approved, controller.signal, deps);
      } catch (err) {
        detachRequestSignal();
        if (this.disposed) return status("none", "idle", { code: "cancelled" });
        if (!stillCurrent()) return this.currentStatus(panelId, target);
        if (signal?.aborted || controller.signal.aborted) return failAttempt("cancelled", "candidate");
        const code = managedCodeForSshError(err);
        return failAttempt(code, code === "cancelled" ? "candidate" : "none");
      }
      detachRequestSignal();
      connection = opened;
      if (this.disposed) {
        await teardownConnection();
        return status("none", "idle", { code: "cancelled" });
      }
      if (!stillCurrent()) {
        await teardownConnection();
        return this.currentStatus(panelId, target);
      }
      if (signal?.aborted || controller.signal.aborted) return failAttempt("cancelled", "candidate");
      if (!candidateCurrent()) return failAttempt("managed_target_changed", "none");
      verified = await this.verifyTargetDetailed(target);
      if (this.disposed) {
        await teardownConnection();
        return status("none", "idle", { code: "cancelled" });
      }
      if (!stillCurrent()) {
        await teardownConnection();
        return this.currentStatus(panelId, target);
      }
      if (signal?.aborted || controller.signal.aborted) return failAttempt("cancelled", "candidate");
      if (!candidateCurrent()) return failAttempt("managed_target_changed", "none");
      if (verified !== "ok") {
        return failAttempt(
          verified === "workspace_unavailable" ? "managed_unavailable" : "managed_target_changed",
          "target"
        );
      }
      let client;
      try {
        client = opened.createClient();
      } catch (err) {
        if (this.disposed) return status("none", "idle", { code: "cancelled" });
        if (!stillCurrent()) return this.currentStatus(panelId, target);
        return failAttempt(managedCodeForSshError(err));
      }
      let identity;
      try {
        identity = await client.connect();
      } catch (err) {
        if (this.disposed) return status("none", "idle", { code: "cancelled" });
        if (!stillCurrent()) return this.currentStatus(panelId, target);
        if (signal?.aborted || controller.signal.aborted) return failAttempt("cancelled", "candidate");
        return failAttempt(clientErrorCode(err));
      }
      if (this.disposed) {
        await teardownConnection();
        return status("none", "idle", { code: "cancelled" });
      }
      if (!stillCurrent()) {
        await teardownConnection();
        return this.currentStatus(panelId, target);
      }
      if (signal?.aborted || controller.signal.aborted) return failAttempt("cancelled", "candidate");
      if (!candidateCurrent()) return failAttempt("managed_target_changed", "none");
      if (!identity || identity.projectRoot !== approved.projectPath || client.connectedIdentity?.projectRoot !== approved.projectPath) {
        return failAttempt("project_mismatch");
      }
      verified = await this.verifyTargetDetailed(target);
      if (this.disposed) {
        await teardownConnection();
        return status("none", "idle", { code: "cancelled" });
      }
      if (!stillCurrent()) {
        await teardownConnection();
        return this.currentStatus(panelId, target);
      }
      if (signal?.aborted || controller.signal.aborted) return failAttempt("cancelled", "candidate");
      if (!candidateCurrent()) return failAttempt("managed_target_changed", "none");
      if (verified !== "ok") {
        return failAttempt(
          verified === "workspace_unavailable" ? "managed_unavailable" : "managed_target_changed",
          "target"
        );
      }
      if (opened.closed) return failAttempt("managed_tunnel_failed");
      this.clearWorkspaceTokens(target.workspaceId, token);
      connection = null;
      return this.publishConnected(target, approved.projectPath, client, identity, {
        panelId,
        token,
        transport: opened,
        binding,
        environment: managedEnvironmentLabel(approved)
      });
    } catch {
      if (this.disposed) return status("none", "idle", { code: "cancelled" });
      if (!stillCurrent()) return this.currentStatus(panelId, target);
      return failAttempt("managed_start_failed");
    } finally {
      detachRequestSignal();
    }
  }
  async disconnect(panelId, input) {
    if (this.disposed) return status("none", "idle", { code: "cancelled" });
    const targetToken = input?.targetToken;
    const target = this.lookupTargetToken(panelId, targetToken);
    if (!target) return status("none", "idle", { code: "target_changed" });
    if (input.requested != null && input.requested !== target.workspaceId) {
      return status("none", "idle", { code: "target_changed" });
    }
    const existing = this.records.get(target.workspaceId);
    if (existing && !samePinnedTarget(existing.target, target) && !(existing.binding && this.matchesBinding(existing.binding, target))) {
      return status("none", "idle", { code: "target_changed" });
    }
    const token = typeof targetToken === "string" ? targetToken : void 0;
    if (token) {
      const entry = this.lookupTargetEntry(panelId, token);
      if (entry) entry.discoverySeq += 1;
      this.managedTokens.invalidateTargetToken(panelId, token);
    }
    const hadPending = this.abortPending(target.workspaceId);
    if (!existing) {
      if (!hadPending) {
        return this.statusFor(void 0, token);
      }
      if (!this.ensureRecordCapacity(target.workspaceId)) {
        return this.statusFor(void 0, token);
      }
      const cancelled = {
        target,
        root: target.kind === "listed" ? target.root : null,
        phase: "disconnected",
        panelId
      };
      this.records.set(target.workspaceId, cancelled);
      await this.awaitTeardowns();
      return this.statusFor(cancelled, token);
    }
    this.dropResources(existing, true);
    const record = {
      target,
      root: target.kind === "listed" ? target.root : existing.root ?? null,
      phase: "disconnected",
      panelId
    };
    this.records.set(target.workspaceId, record);
    const disconnectedToken = this.issueTargetToken(panelId, target);
    await this.awaitTeardowns();
    return this.statusFor(record, disconnectedToken);
  }
  /**
   * Revalidates a pinned connection's target against Orca before a request uses it. No remote
   * file or project content is read here; cursor updates still only perform lexical path checks.
   */
  async use(workspaceId) {
    if (this.disposed) return { status: "inactive", code: "cancelled" };
    const record = this.records.get(workspaceId);
    if (!record) return null;
    if (record.phase !== "connected" || !record.client || !record.identity || record.connectionId === void 0) {
      const code = (record.everEstablished || record.verifiedFailure) && record.code ? record.code : "remote_not_connected";
      return { status: "inactive", code };
    }
    const connectionId = record.connectionId;
    const validation = await this.validateConnection(record);
    if (this.disposed) return { status: "inactive", code: "cancelled" };
    const current = this.records.get(workspaceId);
    if (!current || current !== record || current.connectionId !== connectionId || current.phase !== "connected") {
      return { status: "inactive", code: current?.code ?? "cancelled" };
    }
    if (validation === "workspace_unavailable" || validation === "ok" && current.needsProof) {
      current.needsProof = true;
      return { status: "inactive", code: "workspace_unavailable" };
    }
    if (validation !== "ok") {
      this.dropResources(current, true);
      current.phase = "retry";
      current.code = "target_changed";
      return { status: "inactive", code: "target_changed" };
    }
    return { status: "active", lookup: this.toLookup(current) };
  }
  /** Rejects a stale request after a disconnect, reconnect or target invalidation. */
  isCurrent(workspaceId, connectionId) {
    if (this.disposed) return false;
    const record = this.records.get(workspaceId);
    return Boolean(
      record && record.connectionId === connectionId && record.phase === "connected" && record.client && !record.needsProof
    );
  }
  /** Invalidates the active connection after a fatal authenticated request error. */
  reportFatalRequestError(workspaceId, connectionId, code) {
    if (this.disposed) return;
    const record = this.records.get(workspaceId);
    if (!record || record.connectionId !== connectionId || !record.client) return;
    const mapped = connectionCodeForRemoteError(code);
    this.dropResources(record, true);
    record.phase = "retry";
    record.code = mapped;
  }
  watchConnected(workspaceId, connectionId) {
    const record = this.currentConnection(workspaceId, connectionId);
    if (!record || record.phase !== "retry" || !record.client) return;
    record.phase = "connected";
    record.code = void 0;
    if (!record.announced) {
      record.announced = true;
      this.notifyChanged(workspaceId, true, connectionId);
    }
  }
  watchDisconnected(workspaceId, connectionId, error) {
    const record = this.currentConnection(workspaceId, connectionId);
    if (!record || record.phase !== "connected") return;
    record.phase = "retry";
    this.cancelFocusCheck(record);
    record.needsProof = true;
    record.code = error.code === "stream_closed" ? "unreachable" : connectionCodeForRemoteError(error.code);
    if (record.announced) {
      record.announced = false;
      this.notifyChanged(workspaceId, false, connectionId);
    }
  }
  watchFatal(workspaceId, connectionId, error) {
    const record = this.currentConnection(workspaceId, connectionId);
    if (!record) return;
    const mapped = connectionCodeForRemoteError(error.code);
    this.dropResources(record, true);
    record.phase = "retry";
    record.code = mapped;
  }
  toLookup(record) {
    if (!record.client || !record.identity || record.connectionId === void 0) {
      throw connectionError("remote_not_connected");
    }
    return {
      workspaceId: record.target.workspaceId,
      hostId: record.target.kind === "listed" ? record.target.hostId : null,
      projectRoot: record.root ?? record.identity.projectRoot,
      panelId: record.panelId,
      client: record.client,
      identity: { ...record.identity },
      connectionId: record.connectionId
    };
  }
  /** Returns the verified connection for later worker routing; never exposed to panels. */
  lookup(workspaceId) {
    if (this.disposed) return null;
    const record = this.records.get(workspaceId);
    if (!record || record.phase !== "connected" || !record.client || !record.identity || record.needsProof)
      return null;
    if (record.connectionId === void 0) return null;
    return this.toLookup(record);
  }
  /** Drops every client, token and pending attempt. Awaits managed transport teardown. */
  async closeAll(notify = false) {
    if (!this.disposed) {
      this.disposed = true;
      for (const attempt of this.pending.values()) attempt.abort.abort();
      this.pending.clear();
      for (const controller of this.operations) controller.abort();
      this.operations.clear();
      for (const record of this.records.values()) {
        this.dropResources(record, notify);
      }
      this.records.clear();
      this.targetTokens.clear();
      this.targetTokenIndex.clear();
      this.managedTokens.clear();
    }
    await this.awaitTeardowns();
  }
};

// plugin/src/worker.ts
var PENDING_GOTO_TTL_MS = 6e4;
var MAX_PENDING_GOTOS = 20;
var MAX_PDF_CHUNK_BYTES = MAX_REVISION_RANGE_BYTES;
var MAX_SELECTION_ENTRIES = 200;
var MAX_SELECTION_PATH_LENGTH = 1024;
var MAX_SELECTION_BYTES = 48 * 1024;
var sessions = /* @__PURE__ */ new Map();
var sessionOpens = /* @__PURE__ */ new Map();
var panelStates = /* @__PURE__ */ new Map();
var sessionWorkspaceIds = /* @__PURE__ */ new Map();
var pendingGotos = /* @__PURE__ */ new Map();
var lastEditorPath = /* @__PURE__ */ new Map();
var editorLocations = /* @__PURE__ */ new Map();
var counters = /* @__PURE__ */ new WeakMap();
var bindings = /* @__PURE__ */ new Map();
var workspaceGenerationSeq = /* @__PURE__ */ new Map();
var bindingSeq = 0;
var activeOrca = null;
var remoteConnections = null;
var workspaceSubscriptions = [];
var focusedId = null;
function stateDir() {
  return process.env.TEXPANE_STATE_DIR || path13.join(os.homedir(), ".texpane");
}
function hasControlCharacters3(value) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function isExecutableFile(candidate) {
  if (!path13.isAbsolute(candidate) || hasControlCharacters3(candidate)) return false;
  try {
    if (!fs11.statSync(candidate).isFile()) return false;
    fs11.accessSync(candidate, fs11.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function findOnPath(name) {
  const raw = process.env.PATH;
  if (typeof raw !== "string" || raw.length === 0) return false;
  for (const dir of raw.split(path13.delimiter)) {
    if (!dir || !path13.isAbsolute(dir)) continue;
    if (isExecutableFile(path13.join(dir, name))) return true;
  }
  return false;
}
function resolveOrcaCliExecutable() {
  const name = process.platform === "linux" ? "orca-ide" : "orca";
  const binDir = process.env.ORCA_CLI_BIN_DIR;
  if (typeof binDir === "string" && path13.isAbsolute(binDir) && !hasControlCharacters3(binDir)) {
    const candidate = path13.join(binDir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  const command = process.env.ORCA_CLI_COMMAND;
  if (typeof command === "string" && isExecutableFile(command)) return command;
  if (findOnPath(name)) return void 0;
  if (process.platform === "darwin") {
    const packaged = [
      path13.resolve(path13.dirname(process.execPath), "..", "Resources", "bin", name),
      `/Applications/Orca.app/Contents/Resources/bin/${name}`
    ];
    for (const candidate of packaged) {
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return void 0;
}
function codedError2(code, message) {
  return Object.assign(new Error(message), { code });
}
function withWorkspaceId(err, workspaceId) {
  if (!err.workspaceId) {
    err.workspaceId = workspaceId;
  }
  return err;
}
function remoteRequestError(code, workspaceId) {
  return withWorkspaceId(codedError2(code, remoteConnectionMessage(code)), workspaceId);
}
function readSelection(input) {
  if (input == null) return;
  const integer = (n) => {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1024 * 1024) {
      throw codedError2("invalid_params", "Invalid selection statistics.");
    }
    return n;
  };
  const result = emptyStats();
  for (const key of wordCategories) {
    result.words[key].en = integer(input.words?.[key]?.en);
    result.words[key].zh = integer(input.words?.[key]?.zh);
  }
  for (const key of ["inlineMath", "displayMath", "figures", "tables"]) {
    result[key] = integer(input[key]);
  }
  return result;
}
function requestSelection(workspaceId, location) {
  if (location.pending) return location.pending.result;
  let resolve3;
  const result = new Promise((done) => {
    resolve3 = done;
  });
  const finish = () => {
    clearTimeout(timer);
    delete location.pending;
    resolve3();
  };
  const timer = setTimeout(finish, 1500);
  timer.unref?.();
  location.pending = { result, finish };
  const { generation, file, line, selectionId } = location;
  post("texpane.selectionRequested", { workspaceId, generation, file, line, selectionId });
  return result;
}
function errorText(err) {
  return err instanceof Error ? err.message : String(err);
}
function post(event, payload) {
  try {
    const result = activeOrca?.panels.post(event, payload);
    if (result && typeof result.catch === "function") {
      result.catch(() => void 0);
    }
  } catch {
  }
}
function compileOrigin(input) {
  const value = input && typeof input === "object" ? input.origin : void 0;
  if (value == null) return "panel";
  if (value === "panel" || value === "editor") return value;
  throw codedError2("invalid_params", "Invalid compile origin.");
}
function requireRemotePanel(context) {
  const panel = context?.panel;
  if (!panel || panel.surface !== "panel" || typeof panel.id !== "string" || panel.id.trim().length === 0) {
    throw codedError2("not_permitted", "Only the TeXPane panel can manage remote connections.");
  }
  return panel.id;
}
function clearWorkspaceCaches(workspaceId) {
  panelStates.delete(workspaceId);
  pendingGotos.delete(workspaceId);
  lastEditorPath.delete(workspaceId);
  editorLocations.delete(workspaceId);
}
function releaseLocalSession(session) {
  if (sessions.get(session.rootReal) === session) sessions.delete(session.rootReal);
  for (const id of sessionWorkspaceIds.get(session) ?? []) {
    bindings.delete(id);
    clearWorkspaceCaches(id);
  }
  sessionWorkspaceIds.delete(session);
  void session.close();
}
function detachLocalWorkspace(id) {
  for (const { owners } of sessionOpens.values()) owners.delete(id);
  for (const [session, ids] of sessionWorkspaceIds) {
    if (ids.delete(id) && !ids.size) releaseLocalSession(session);
  }
}
function stopObservingWorkspaces() {
  for (const sub of workspaceSubscriptions.splice(0)) sub.dispose();
  focusedId = null;
}
function bindWorkspace(workspaceId, kind, key) {
  const previous = bindings.get(workspaceId);
  if (previous && previous.kind === kind && previous.key === key) return previous.generation;
  const generation = ++bindingSeq;
  bindings.set(workspaceId, { kind, key, selectionKey: null, generation, exposedGeneration: null });
  clearWorkspaceCaches(workspaceId);
  detachLocalWorkspace(workspaceId);
  return generation;
}
function nextWorkspaceGeneration(workspaceId) {
  const next = (workspaceGenerationSeq.get(workspaceId) ?? 0) + 1;
  workspaceGenerationSeq.set(workspaceId, next);
  return next;
}
function exposedGenerationOf(backend) {
  const binding = bindings.get(backend.workspaceId);
  if (!binding || binding.generation !== backend.binding || binding.exposedGeneration === null) return null;
  return binding.exposedGeneration;
}
function translateSelectionGeneration(backend, exposed, allowUnselected = false) {
  const binding = bindings.get(backend.workspaceId);
  if (!binding || binding.generation !== backend.binding || binding.exposedGeneration === null || binding.exposedGeneration !== exposed) {
    throw staleSelectionError();
  }
  const selection = binding.selectionKey ? parseSelectionKey(binding.selectionKey) : null;
  if (!selection) throw staleSelectionError();
  if (selection.directory === null && !allowUnselected) throw selectionRequiredError();
  return selection.generation;
}
function selectionKeyOf(selection) {
  if (!selection || typeof selection !== "object") return null;
  if (!Number.isSafeInteger(selection.generation) || selection.generation <= 0) return null;
  if (selection.directory !== null && typeof selection.directory !== "string") return null;
  return `${selection.generation}\0${selection.directory ?? ""}`;
}
function parseSelectionKey(key) {
  const split = key.indexOf("\0");
  if (split < 0) return null;
  const generation = Number(key.slice(0, split));
  if (!Number.isSafeInteger(generation) || generation <= 0) return null;
  const directory = key.slice(split + 1);
  return { generation, directory: directory === "" ? null : directory };
}
function observeSelection(workspaceId, kind, key, selection) {
  const current = bindings.get(workspaceId);
  if (!current || current.kind !== kind || current.key !== key) return "ignored";
  const nextKey = selectionKeyOf(selection);
  if (nextKey === null) return "ignored";
  if (current.selectionKey === nextKey) return "same";
  if (current.selectionKey === null) {
    current.selectionKey = nextKey;
    current.exposedGeneration = nextWorkspaceGeneration(workspaceId);
    return "initialized";
  }
  const next = parseSelectionKey(nextKey);
  const previous = parseSelectionKey(current.selectionKey);
  if (!next || !previous) {
    current.selectionKey = nextKey;
    const generation2 = ++bindingSeq;
    bindings.set(workspaceId, {
      ...current,
      selectionKey: nextKey,
      generation: generation2,
      exposedGeneration: nextWorkspaceGeneration(workspaceId)
    });
    clearWorkspaceCaches(workspaceId);
    return "changed";
  }
  if (next.generation < previous.generation) return "stale";
  if (next.generation === previous.generation && next.directory !== previous.directory) return "stale";
  const generation = ++bindingSeq;
  bindings.set(workspaceId, {
    ...current,
    selectionKey: nextKey,
    generation,
    exposedGeneration: nextWorkspaceGeneration(workspaceId)
  });
  clearWorkspaceCaches(workspaceId);
  return "changed";
}
function clearRemoteBinding(workspaceId) {
  const current = bindings.get(workspaceId);
  if (current && current.kind !== "remote") return;
  if (current) bindings.delete(workspaceId);
  clearWorkspaceCaches(workspaceId);
}
function localKey(root) {
  return `local:${root}`;
}
function remoteKey(connectionId) {
  return `remote:${connectionId}`;
}
function parseGeneration(value) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw codedError2("invalid_params", "A valid project selection generation is required.");
  }
  return value;
}
function isSelectionDirectory(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_SELECTION_PATH_LENGTH) return false;
  if (value === ".") return true;
  if (value.startsWith("/") || value.endsWith("/") || value.includes("\\")) return false;
  for (const segment of value.split("/")) {
    if (segment.length === 0 || segment === "." || segment === ".." || segment.startsWith(".")) return false;
    for (let index = 0; index < segment.length; index++) {
      const code = segment.charCodeAt(index);
      if (code < 32 || code === 127) return false;
    }
  }
  return true;
}
function joinWorkspacePath(directory, file) {
  if (directory === ".") return file;
  return `${directory}/${file}`;
}
function boundedSelectionPaths(value, preferred) {
  if (!Array.isArray(value)) throw codedError2("invalid_response", "The project selection is invalid.");
  const valid = [];
  let truncated = false;
  for (const entry of value) {
    if (typeof entry !== "string" || !isSelectionDirectory(entry)) {
      truncated = true;
      continue;
    }
    valid.push(entry);
  }
  if (preferred !== null) {
    const index = valid.indexOf(preferred);
    if (index > 0) {
      valid.splice(index, 1);
      valid.unshift(preferred);
    }
  }
  if (valid.length > MAX_SELECTION_ENTRIES) truncated = true;
  return { paths: valid.slice(0, MAX_SELECTION_ENTRIES), truncated };
}
function selectionByteLength(selection) {
  return Buffer.byteLength(JSON.stringify(selection), "utf8");
}
function prioritizeSelected(paths, directory) {
  if (directory === null) return [...paths];
  const index = paths.indexOf(directory);
  if (index <= 0) return [...paths];
  return [directory, ...paths.slice(0, index), ...paths.slice(index + 1)];
}
function toPluginSelection(selection, generation) {
  if (!selection || typeof selection !== "object") {
    throw codedError2("invalid_response", "The project state is missing workspace selection.");
  }
  const directory = selection.directory;
  if (directory !== null && !isSelectionDirectory(directory)) {
    throw codedError2("invalid_response", "The project selection directory is invalid.");
  }
  if (!Number.isSafeInteger(selection.generation) || selection.generation <= 0) {
    throw codedError2("invalid_response", "The project selection generation is invalid.");
  }
  if (!Number.isSafeInteger(generation) || generation <= 0) {
    throw codedError2("invalid_response", "The project selection generation is invalid.");
  }
  const projects = boundedSelectionPaths(selection.projects, directory);
  const folders = boundedSelectionPaths(selection.folders, directory);
  let truncated = selection.truncated === true || projects.truncated || folders.truncated;
  const full = {
    directory,
    projects: projects.paths,
    folders: folders.paths,
    generation,
    truncated
  };
  if (selectionByteLength(full) <= MAX_SELECTION_BYTES) return full;
  truncated = true;
  const orderedProjects = prioritizeSelected(projects.paths, directory);
  const orderedFolders = prioritizeSelected(folders.paths, directory);
  const keptProjects = [];
  const keptFolders = [];
  let projectIndex = 0;
  let folderIndex = 0;
  const fits = () => selectionByteLength({
    directory,
    projects: keptProjects,
    folders: keptFolders,
    generation,
    truncated
  }) <= MAX_SELECTION_BYTES;
  while (projectIndex < orderedProjects.length || folderIndex < orderedFolders.length) {
    let progressed = false;
    if (projectIndex < orderedProjects.length) {
      const candidate = orderedProjects[projectIndex];
      keptProjects.push(candidate);
      if (fits()) {
        projectIndex++;
        progressed = true;
      } else {
        keptProjects.pop();
        projectIndex = orderedProjects.length;
      }
    }
    if (folderIndex < orderedFolders.length) {
      const candidate = orderedFolders[folderIndex];
      keptFolders.push(candidate);
      if (fits()) {
        folderIndex++;
        progressed = true;
      } else {
        keptFolders.pop();
        folderIndex = orderedFolders.length;
      }
    }
    if (!progressed) break;
  }
  return {
    directory,
    projects: keptProjects,
    folders: keptFolders,
    generation,
    truncated
  };
}
function assertStateGeneration(state, generation) {
  const selection = state.selection;
  if (!selection) throw codedError2("invalid_response", "The project state is missing workspace selection.");
  if (selection.directory === null) throw selectionRequiredError();
  if (selection.generation !== generation) throw staleSelectionError();
}
function mainFilesPage(state, offset) {
  const selection = state.selection;
  if (!selection) throw selectionRequiredError();
  const fallback = !selection.projects.length && !!state.fallbackFiles;
  if (!fallback && selection.directory === null && selection.projects.length) throw selectionRequiredError();
  const prefix = !selection.directory || selection.directory === "." ? "" : `${selection.directory}/`;
  const nested = selection.projects.filter((dir) => dir !== selection.directory && dir.startsWith(prefix)).map((dir) => dir.slice(prefix.length));
  const paths = /* @__PURE__ */ new Set();
  const filesToList = fallback ? state.fallbackFiles : state.sourceFiles;
  for (const file of filesToList) {
    if (!file.toLowerCase().endsWith(".tex") || !isSafeRelativePath(file)) continue;
    try {
      if (validateRemoteTargetFile(file) !== file) continue;
    } catch {
      continue;
    }
    if (!nested.some((dir) => file === dir || file.startsWith(`${dir}/`))) paths.add(file);
  }
  const sorted = [...paths].sort();
  if (offset > sorted.length) throw codedError2("invalid_params", "Invalid main file offset.");
  const files = [];
  let bytes = Buffer.byteLength(JSON.stringify({ files, nextOffset: Number.MAX_SAFE_INTEGER }));
  for (const file of sorted.slice(offset, offset + MAX_SELECTION_ENTRIES)) {
    bytes += Buffer.byteLength(JSON.stringify(file)) + (files.length ? 1 : 0);
    if (bytes > MAX_SELECTION_BYTES) break;
    files.push(file);
  }
  const next = offset + files.length;
  return {
    files,
    nextOffset: next < sorted.length ? next : null,
    ...fallback ? { workspaceRelative: true } : {}
  };
}
function localBackend(ws, session, binding, ensureCurrent, ensureAnchored) {
  const key = localKey(ws.root);
  const requireCurrent = () => {
    const current = session.current;
    if (!current) throw selectionRequiredError();
    return current;
  };
  const requireSelectedGeneration = () => {
    const selection = session.getSelection();
    if (selection.directory === null) throw selectionRequiredError();
    return selection.generation;
  };
  const observe = (state) => observeSelection(ws.workspaceId, "local", key, state.selection);
  const checkGeneration = (expected) => {
    ensureAnchored();
    if (requireSelectedGeneration() !== expected) throw staleSelectionError();
    if (!session.current) throw selectionRequiredError();
  };
  const backend = {
    kind: "local",
    workspaceId: ws.workspaceId,
    name: ws.name,
    binding,
    ensureCurrent,
    async getState() {
      ensureCurrent();
      const state = session.getState();
      observe(state);
      return state;
    },
    async refresh() {
      ensureAnchored();
      await session.refreshDerived();
      ensureAnchored();
      const state = session.getState();
      observe(state);
      return state;
    },
    async selectProject(directory, generation) {
      ensureAnchored();
      let state;
      try {
        state = await session.selectProject(directory, generation);
      } catch (err) {
        if (err?.code === "conflict") throw staleSelectionError();
        throw err;
      }
      ensureAnchored();
      observe(state);
      return state;
    },
    async verifyGeneration(generation) {
      ensureCurrent();
      checkGeneration(generation);
    },
    async updateConfig(patch, generation) {
      ensureCurrent();
      checkGeneration(generation);
      const current = requireCurrent();
      await current.updateConfig(patch);
      ensureAnchored();
      if (session.getSelection().generation !== generation) throw staleSelectionError();
      return session.getState();
    },
    async compile(origin, generation) {
      ensureCurrent();
      checkGeneration(generation);
      const current = requireCurrent();
      current.enqueueCompile(origin);
      ensureAnchored();
      if (session.getSelection().generation !== generation) throw staleSelectionError();
      return session.getState();
    },
    async stop(generation) {
      ensureCurrent();
      checkGeneration(generation);
      const current = requireCurrent();
      current.stopCompile();
      ensureAnchored();
      if (session.getSelection().generation !== generation) throw staleSelectionError();
      return session.getState();
    },
    async wordCount(file, refresh, generation) {
      ensureCurrent();
      checkGeneration(generation);
      const current = requireCurrent();
      let entry = counters.get(current);
      if (!entry || entry.binding !== binding) {
        entry = { binding, counter: new ProjectWordCounter(current) };
        counters.set(current, entry);
      }
      const report = await entry.counter.count(file, refresh);
      ensureAnchored();
      if (session.getSelection().generation !== generation) throw staleSelectionError();
      return report;
    },
    async locateByFingerprint(fingerprint) {
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      const matches = await identifyByFingerprint(current, fingerprint);
      ensureAnchored();
      if (session.getSelection().generation !== expected) throw staleSelectionError();
      return matches;
    },
    async forwardSync(input) {
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      try {
        checkSyncRevision(current, input.rev);
        const hit = await current.forwardSync(input.file, input.line, input.column);
        checkSyncRevision(current, input.rev);
        ensureAnchored();
        if (session.getSelection().generation !== expected) throw staleSelectionError();
        return hit;
      } catch (err) {
        const code = err?.code ?? "sync_failed";
        throw codedError2(code, errorText(err));
      }
    },
    async reverseSync(input) {
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      try {
        checkSyncRevision(current, input.rev);
        const hit = await current.reverseSync(input.page, input.x, input.y);
        if (hit) checkSyncRevision(current, input.rev);
        ensureAnchored();
        if (session.getSelection().generation !== expected) throw staleSelectionError();
        return hit;
      } catch (err) {
        const code = err?.code ?? "sync_failed";
        throw codedError2(code, errorText(err));
      }
    },
    async readPdfChunk(rev, offset, length) {
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      const pdf = current.getPdfInfo();
      if (!pdf) throw codedError2("no_pdf", "This project has no successfully compiled PDF yet.");
      if (pdf.rev !== rev) {
        throw codedError2("stale_revision", "The PDF revision has changed; refresh the preview.");
      }
      const range = await current.readRevisionRange(rev, offset, length);
      if (!range) throw codedError2("not_found", "That PDF revision does not exist or is incomplete.");
      ensureAnchored();
      if (session.getSelection().generation !== expected) throw staleSelectionError();
      return {
        rev,
        offset: range.offset,
        size: range.size,
        length: range.bytes.length,
        base64: range.bytes.toString("base64")
      };
    },
    async resolveTargetFile(raw) {
      if (raw === null || raw === void 0) return null;
      const current = requireCurrent();
      const expected = requireSelectedGeneration();
      const file = await resolveLocalTargetFile(current, raw);
      ensureAnchored();
      if (session.getSelection().generation !== expected) throw staleSelectionError();
      return file;
    },
    async workspacePath(file, generation, rev) {
      ensureAnchored();
      const state = session.getState();
      if (observe(state) === "stale") throw staleSelectionError();
      const selection = state.selection;
      if (!selection || selection.directory === null) throw selectionRequiredError();
      if (generation !== void 0 && selection.generation !== generation) throw staleSelectionError();
      if (rev !== void 0 && state.pdf?.rev !== rev)
        throw codedError2("stale_revision", "The PDF revision has changed.");
      ensureCurrent();
      return joinWorkspacePath(selection.directory, file);
    }
  };
  return backend;
}
function remoteBackend(lookup) {
  const workspaceId = lookup.workspaceId;
  const key = remoteKey(lookup.connectionId);
  const binding = bindWorkspace(workspaceId, "remote", key);
  const ensureAnchored = () => {
    const current = bindings.get(workspaceId);
    if (!current || current.kind !== "remote" || current.key !== key || !remoteConnections?.isCurrent(workspaceId, lookup.connectionId)) {
      throw withWorkspaceId(
        codedError2("cancelled", "The remote connection changed. Reconnect and try again."),
        workspaceId
      );
    }
  };
  const ensureCurrent = () => {
    const current = bindings.get(workspaceId);
    const connected = remoteConnections?.isCurrent(workspaceId, lookup.connectionId);
    if (!current || current.kind !== "remote" || current.key !== key || !connected) {
      throw withWorkspaceId(
        codedError2("cancelled", "The remote connection changed. Reconnect and try again."),
        workspaceId
      );
    }
    if (current.generation !== binding) {
      throw withWorkspaceId(staleSelectionError(), workspaceId);
    }
  };
  const mapRemoteError = (err) => {
    if (err instanceof RemoteProjectError) {
      if (isFatalRemoteConnectionCode(err.code)) {
        remoteConnections?.reportFatalRequestError(workspaceId, lookup.connectionId, err.code);
      }
      throw withWorkspaceId(sanitizeRemoteRequestError(err), workspaceId);
    }
    throw err;
  };
  const call = async (action) => {
    try {
      const result = await action();
      ensureCurrent();
      return result;
    } catch (err) {
      return mapRemoteError(err);
    }
  };
  const callAnchored = async (action) => {
    try {
      const result = await action();
      ensureAnchored();
      return result;
    } catch (err) {
      return mapRemoteError(err);
    }
  };
  const observe = (state) => observeSelection(workspaceId, "remote", key, state.selection);
  const latestState = async (fetch2) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const state = await fetch2();
      if (observe(state) !== "stale") return state;
    }
    throw withWorkspaceId(staleSelectionError(), workspaceId);
  };
  return {
    kind: "remote",
    workspaceId,
    name: lookup.identity.projectName,
    binding,
    ensureCurrent,
    async getState() {
      return callAnchored(() => latestState(() => lookup.client.getState()));
    },
    async refresh() {
      return callAnchored(async () => {
        const state = await lookup.client.refresh();
        if (observe(state) !== "stale") return state;
        return latestState(() => lookup.client.getState());
      });
    },
    async selectProject(directory, generation) {
      ensureAnchored();
      try {
        let state = await lookup.client.selectProject(directory, generation);
        ensureAnchored();
        if (observe(state) === "stale") state = await latestState(() => lookup.client.getState());
        return state;
      } catch (err) {
        return mapRemoteError(err);
      }
    },
    async verifyGeneration(generation) {
      ensureCurrent();
      const current = bindings.get(workspaceId);
      const observed = current?.selectionKey ? parseSelectionKey(current.selectionKey) : null;
      if (!observed) throw withWorkspaceId(selectionRequiredError(), workspaceId);
      if (observed.directory === null) throw withWorkspaceId(selectionRequiredError(), workspaceId);
      if (observed.generation !== generation) throw withWorkspaceId(staleSelectionError(), workspaceId);
    },
    updateConfig: (patch, generation) => call(async () => (await lookup.client.updateConfig(patch, generation)).state),
    compile: (_origin, generation) => call(() => lookup.client.compile(generation)),
    stop: (generation) => call(() => lookup.client.stopCompile(generation)),
    wordCount: (file, refresh, generation) => call(() => lookup.client.wordCount(file, refresh, generation)),
    locateByFingerprint: (fingerprint) => call(() => lookup.client.locateByFingerprint(fingerprint)),
    forwardSync: (input) => {
      if (typeof input.rev !== "string") {
        throw withWorkspaceId(
          codedError2("invalid_params", "A PDF revision is required for remote SyncTeX."),
          workspaceId
        );
      }
      return call(
        () => lookup.client.forwardSync({
          rev: input.rev,
          file: input.file,
          line: input.line,
          column: input.column
        })
      );
    },
    reverseSync: (input) => {
      if (typeof input.rev !== "string") {
        throw withWorkspaceId(
          codedError2("invalid_params", "A PDF revision is required for remote SyncTeX."),
          workspaceId
        );
      }
      return call(
        () => lookup.client.reverseSync({
          rev: input.rev,
          page: input.page,
          x: input.x,
          y: input.y
        })
      );
    },
    readPdfChunk: (rev, offset, length) => call(() => lookup.client.readPdfChunk(rev, offset, length)),
    async resolveTargetFile(raw) {
      ensureCurrent();
      const file = validateRemoteTargetFile(raw);
      ensureCurrent();
      return file;
    },
    async workspacePath(file, generation, rev) {
      const state = await callAnchored(() => latestState(() => lookup.client.getState()));
      const selection = state.selection;
      if (!selection) {
        throw withWorkspaceId(
          codedError2("invalid_response", "The remote project state is missing workspace selection."),
          workspaceId
        );
      }
      if (selection.directory === null) throw withWorkspaceId(selectionRequiredError(), workspaceId);
      if (rev !== void 0 && state.pdf?.rev !== rev)
        throw codedError2("stale_revision", "The PDF revision has changed.");
      if (generation !== void 0 && selection.generation !== generation) {
        throw withWorkspaceId(staleSelectionError(), workspaceId);
      }
      ensureCurrent();
      return joinWorkspacePath(selection.directory, file);
    }
  };
}
async function getLocalBackend(orca, ws) {
  const key = localKey(ws.root);
  let session = sessions.get(ws.root);
  if (!session) {
    let opening = sessionOpens.get(ws.root);
    if (!opening) {
      const owners = /* @__PURE__ */ new Set();
      const ready = (async () => {
        try {
          const created = await WorkspaceSession.open({ root: ws.root, stateDir: stateDir() });
          if (!owners.size || activeOrca !== orca) {
            await created.close();
            throw codedError2("cancelled", "Workspace closed during startup.");
          }
          sessions.set(ws.root, created);
          sessionWorkspaceIds.set(created, /* @__PURE__ */ new Set());
          created.on("state", (state) => {
            const root = created.rootReal;
            for (const id of sessionWorkspaceIds.get(created) ?? []) {
              const current = bindings.get(id);
              if (!current || current.kind !== "local" || current.key !== localKey(root)) continue;
              const observation = observeSelection(id, "local", localKey(root), state.selection);
              if (observation === "stale" || observation === "ignored") continue;
              let pluginState;
              try {
                pluginState = toPluginState(state, id);
                panelStates.set(id, pluginState);
              } catch {
                panelStates.delete(id);
                continue;
              }
              post("texpane.stateChanged", { workspaceId: id, state: pluginState });
            }
          });
          return created;
        } finally {
          if (sessionOpens.get(ws.root) === opening) sessionOpens.delete(ws.root);
        }
      })();
      opening = { ready, owners };
      sessionOpens.set(ws.root, opening);
    }
    opening.owners.add(ws.workspaceId);
    session = await opening.ready;
    if (!opening.owners.has(ws.workspaceId)) throw codedError2("cancelled", "Workspace closed during startup.");
  }
  const binding = bindWorkspace(ws.workspaceId, "local", key);
  observeSelection(ws.workspaceId, "local", key, session.getSelection());
  const generation = bindings.get(ws.workspaceId)?.generation ?? binding;
  const ensureCurrent = () => {
    const current = bindings.get(ws.workspaceId);
    if (!current || current.kind !== "local" || current.key !== key) {
      throw codedError2("cancelled", "The workspace binding changed. Try again.");
    }
    if (current.generation !== generation) throw staleSelectionError();
  };
  const ensureAnchored = () => {
    const current = bindings.get(ws.workspaceId);
    if (!current || current.kind !== "local" || current.key !== key) {
      throw codedError2("cancelled", "The workspace binding changed. Try again.");
    }
  };
  let ids = sessionWorkspaceIds.get(session);
  if (!ids) {
    ids = /* @__PURE__ */ new Set();
    sessionWorkspaceIds.set(session, ids);
  }
  ids.add(ws.workspaceId);
  return localBackend(ws, session, generation, ensureCurrent, ensureAnchored);
}
async function resolveBackend(orca, requested) {
  const connections = remoteConnections;
  if (requested != null && connections) {
    const used = await connections.use(requested);
    if (used) {
      if (used.status === "active") return remoteBackend(used.lookup);
      throw remoteRequestError(used.code, requested);
    }
  }
  let resolved;
  try {
    resolved = await resolveWorkspace(orca, requested);
  } catch (err) {
    if (err instanceof WorkspaceResolutionError && err.code === "workspace_unlisted" && requested == null && err.workspaceId && connections) {
      const used = await connections.use(err.workspaceId);
      if (used) {
        if (used.status === "active") return remoteBackend(used.lookup);
        throw remoteRequestError(used.code, err.workspaceId);
      }
    }
    throw err;
  }
  if (resolved.kind === "local") {
    connections?.forgetWorkspace(resolved.workspaceId);
    return getLocalBackend(orca, resolved);
  }
  if (connections) {
    const used = await connections.use(resolved.workspaceId);
    if (used) {
      if (used.status === "active") return remoteBackend(used.lookup);
      throw remoteRequestError(used.code, resolved.workspaceId);
    }
  }
  throw remoteRequestError("remote_not_connected", resolved.workspaceId);
}
function pluginSelectionFor(workspaceId, selection) {
  const binding = bindings.get(workspaceId);
  if (!binding || binding.exposedGeneration === null) {
    throw codedError2("invalid_response", "The project selection has not been observed yet.");
  }
  const key = selectionKeyOf(selection);
  if (key !== null && binding.selectionKey !== key) throw staleSelectionError();
  return toPluginSelection(selection, binding.exposedGeneration);
}
function toPluginState(state, workspaceId) {
  const { logTail: _logTail, ...compile } = state.compile;
  return {
    trusted: state.trusted,
    config: { ...state.config },
    ...state.fallbackFiles?.length && !state.selection?.projects.length ? { hasFallbackFiles: true } : {},
    ...state.wordSourceRevision !== void 0 ? { wordSourceRevision: state.wordSourceRevision } : {},
    mainFiles: state.mainFiles.slice(0, 50).map((candidate) => ({ ...candidate })),
    mainFile: state.mainFile,
    outline: state.outline.slice(0, 400).map((item) => ({ ...item })),
    compile: {
      ...compile,
      diagnostics: state.compile.diagnostics.slice(0, 120).map((diagnostic) => ({ ...diagnostic })),
      lastSuccess: state.compile.lastSuccess ? { ...state.compile.lastSuccess } : null
    },
    pdf: state.pdf ? { ...state.pdf } : null,
    selection: pluginSelectionFor(workspaceId, state.selection)
  };
}
function readPreview(value, rev) {
  if (!value || !rev || value.rev !== rev || rev.length > 64 || !value.viewport?.anchor) return;
  const { split } = value;
  const {
    zoom,
    zoomMode,
    scrollLeft,
    anchor: { page, fraction }
  } = value.viewport;
  if (![split, zoom, scrollLeft, page, fraction].every(Number.isFinite) || split < 22 || split > 78 || zoom < 0.2 || zoom > 5 || !Number.isSafeInteger(page) || page < 1 || page > 1e6 || Math.abs(fraction) > 10 || Math.abs(scrollLeft) > 1e7 || zoomMode !== "fit" && zoomMode !== "custom")
    return;
  return { rev, split, viewport: { zoom, zoomMode, scrollLeft, anchor: { page, fraction } } };
}
function prunePending(workspaceId) {
  const list = pendingGotos.get(workspaceId) ?? [];
  const cutoff = Date.now() - PENDING_GOTO_TTL_MS;
  const fresh = list.filter((entry) => entry.at >= cutoff);
  if (fresh.length === 0) pendingGotos.delete(workspaceId);
  else pendingGotos.set(workspaceId, fresh);
  return fresh;
}
function enqueuePending(workspaceId, target) {
  const list = prunePending(workspaceId).filter((entry) => entry.target.file !== target.file);
  list.push({ target, at: Date.now() });
  pendingGotos.set(workspaceId, list.slice(-MAX_PENDING_GOTOS));
}
function takePendingForPath(workspaceId, filePath, jumpId) {
  if (filePath === null) return null;
  const list = prunePending(workspaceId);
  let index = list.findIndex((entry2) => entry2.target.file === filePath);
  if (index < 0) index = list.findIndex((entry2) => entry2.target.file === null);
  if (index < 0 || jumpId !== void 0 && list[index]?.target.jumpId !== jumpId) return null;
  const [entry] = list.splice(index, 1);
  if (list.length === 0) pendingGotos.delete(workspaceId);
  else pendingGotos.set(workspaceId, list);
  return entry?.target ?? null;
}
function manualOpenMessage(file) {
  return `Orca did not open "${file}" in the TeXPane editor. Open that file in the workspace manually to follow the jump.`;
}
async function resolveLocalTargetFile(session, raw) {
  if (raw === null || raw === void 0) return null;
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 1024) {
    throw codedError2("invalid_params", "Invalid file path.");
  }
  let resolved;
  try {
    resolved = await resolveAllowedProjectPath(session.rootReal, raw);
  } catch (err) {
    const code = err instanceof PathError ? err.code : "invalid_path";
    throw codedError2(code, `Cannot access the project file: ${errorText(err)}`);
  }
  if (!resolved.rel.toLowerCase().endsWith(".tex")) {
    throw codedError2("not_allowed", "The custom editor can only open editable .tex source files.");
  }
  return resolved.rel;
}
async function identifyByFingerprint(session, fingerprint) {
  const matches = [];
  const seen = /* @__PURE__ */ new Set();
  for (const file of session.findTexCandidates(fingerprint.hash)) {
    if (!file.toLowerCase().endsWith(".tex") || seen.has(file)) continue;
    seen.add(file);
    try {
      const fc = await session.readFile(file);
      const normalized = normalizeEditorText(fc.content);
      if (candidateMatchesFingerprint(normalized, fingerprint)) matches.push(file);
    } catch {
    }
  }
  return matches;
}
function normalizeTarget(input) {
  const line = Number.isInteger(input?.line) && input.line > 0 ? input.line : 1;
  const column = typeof input?.column === "number" && Number.isFinite(input.column) ? Math.max(0, Math.trunc(input.column)) : null;
  return { file: input?.file ?? null, line, column };
}
function checkSyncRevision(session, rev) {
  if (rev !== void 0 && session.getPdfInfo()?.rev !== rev) {
    throw codedError2("stale_revision", "The PDF has been updated; locate again.");
  }
}
function editorInitUnavailable(err, requested, fallbackWorkspaceId) {
  const failure = err;
  const code = failure?.code ?? "workspace_unavailable";
  const workspaceId = failure?.workspaceId ?? fallbackWorkspaceId ?? requested ?? null;
  return {
    path: null,
    match: "unavailable",
    ...workspaceId && remoteConnections?.isConnected(workspaceId) ? { remoteConnected: true } : {},
    ambiguous: [],
    mainFile: null,
    workspace: null,
    workspaceId,
    local: false,
    pendingGoto: null,
    selection: null,
    error: errorText(err),
    code
  };
}
function activate(orca) {
  stopObservingWorkspaces();
  activeOrca = orca;
  remoteConnections?.closeAll(true);
  for (const [workspaceId, binding] of bindings) {
    if (binding.kind !== "remote") continue;
    bindings.delete(workspaceId);
    pendingGotos.delete(workspaceId);
    lastEditorPath.delete(workspaceId);
    editorLocations.delete(workspaceId);
  }
  let lastCount;
  const showConnections = () => {
    const count = connections.activeCount();
    if (count === lastCount) return;
    lastCount = count;
    void orca.host.call("statusBar.update", {
      id: "texpane-ssh",
      visible: count > 0,
      text: `TeXPane SSH \xB7 ${count}`
    }).catch(() => {
      if (lastCount === count) lastCount = void 0;
    });
  };
  const connections = new RemoteConnectionManager(
    orca,
    {
      onConnectionChanged: (workspaceId, connected, connectionId) => {
        if (remoteConnections !== connections) return;
        showConnections();
        if (connected && connectionId !== void 0) {
          bindWorkspace(workspaceId, "remote", remoteKey(connectionId));
        } else {
          clearRemoteBinding(workspaceId);
        }
        post("texpane.remoteChanged", { workspaceId, connected });
      },
      onStateSkipped: (workspaceId, connectionId) => {
        if (bindings.get(workspaceId)?.key === remoteKey(connectionId)) panelStates.delete(workspaceId);
      },
      onState: (workspaceId, connectionId, state) => {
        const key = remoteKey(connectionId);
        const binding = bindings.get(workspaceId);
        if (!binding || binding.kind !== "remote" || binding.key !== key) return;
        const observation = observeSelection(workspaceId, "remote", key, state.selection);
        if (observation === "stale" || observation === "ignored") return;
        let pluginState;
        try {
          pluginState = toPluginState(state, workspaceId);
          panelStates.set(workspaceId, pluginState);
        } catch {
          panelStates.delete(workspaceId);
          return;
        }
        post("texpane.stateChanged", { workspaceId, state: pluginState });
      }
    },
    {
      managed: {
        cli: createOrcaCliRunner({ executable: resolveOrcaCliExecutable() }),
        assets: getManagedAssets
      }
    }
  );
  remoteConnections = connections;
  showConnections();
  const tracing = false;
  let focusAt = 0;
  let focusSequence = 0;
  workspaceSubscriptions.push(
    orca.events.on("workspace.changed", ({ context }) => {
      const id = context?.workspaceId;
      if (!id || id === focusedId) return;
      focusedId = id;
      if (tracing) {
        focusAt = performance.now();
        console.log(`[texpane.focus] event=${++focusSequence} at=${Date.now()}`);
      }
      connections.noteFocus(id, true);
    }),
    orca.events.on("workspace.removed", ({ workspaceId, workspaceListId }) => {
      const id = workspaceListId ?? workspaceId;
      if (!id) return;
      if (id === focusedId) focusedId = null;
      connections.forgetWorkspace(id);
      bindings.delete(id);
      clearWorkspaceCaches(id);
      detachLocalWorkspace(id);
    })
  );
  orca.panels.handle(
    "texpane.remoteStatus",
    async (input, context) => {
      const panelId = requireRemotePanel(context);
      const requested = requestedWorkspaceId(input);
      const started = tracing ? performance.now() : 0;
      const sequence = focusSequence;
      const sinceEvent = focusAt ? Math.round(started - focusAt) : null;
      let resolvedAt = started;
      let local;
      let focus;
      const status2 = await connections.status(panelId, requested, (id, row) => {
        focus = id;
        local = row;
        if (tracing) resolvedAt = performance.now();
      });
      const validatedAt = tracing ? performance.now() : 0;
      const trace = (source) => {
        if (!tracing) return;
        console.log(
          "[texpane.focus]",
          JSON.stringify({
            event: sequence,
            sinceEvent,
            target: status2.target,
            source,
            inventory: Math.round(resolvedAt - started),
            validation: Math.round(validatedAt - resolvedAt),
            state: Math.round(performance.now() - validatedAt)
          })
        );
      };
      if (input?.includeLocalState !== true || requested != null || !focus || status2.target === "none") {
        trace("status");
        return status2;
      }
      const snapshot = { ...status2, focusedWorkspaceId: focus };
      if (status2.target === "remote" && bindings.get(focus)?.kind === "local") {
        bindings.delete(focus);
        clearWorkspaceCaches(focus);
        detachLocalWorkspace(focus);
      }
      if (status2.target === "remote" && status2.phase === "connected") {
        const lookup = connections.lookup(focus);
        if (lookup) {
          try {
            const backend = remoteBackend(lookup);
            const streamed = panelStates.get(focus);
            if (streamed) {
              backend.ensureCurrent();
              trace("stream");
              return { ...snapshot, remoteState: withLocation(backend, streamed) };
            }
            const remoteState = await panelState(backend);
            backend.ensureCurrent();
            trace("fetch");
            return { ...snapshot, remoteState };
          } catch {
          }
        }
        trace("fallback");
        return snapshot;
      }
      if (!local || status2.target !== "local") {
        trace("status");
        return snapshot;
      }
      try {
        const workspace = await canonicalizeLocalWorkspace(local);
        const backend = await getLocalBackend(orca, workspace);
        backend.ensureCurrent();
        let state = panelStates.get(focus);
        const cached = !!state;
        if (!state) {
          state = toPluginState(await backend.getState(), focus);
          backend.ensureCurrent();
          panelStates.set(focus, state);
        }
        trace(cached ? "cache" : "session");
        return { ...snapshot, localState: withLocation(backend, state) };
      } catch {
        trace("fallback");
        return snapshot;
      }
    }
  );
  orca.panels.handle(
    "texpane.remoteDisconnect",
    async (input, context) => {
      const panelId = requireRemotePanel(context);
      return connections.disconnect(panelId, {
        requested: requestedWorkspaceId(input),
        targetToken: input?.targetToken
      });
    }
  );
  orca.panels.handle(
    "texpane.managedDiscover",
    async (input, context) => {
      const panelId = requireRemotePanel(context);
      return connections.managedDiscover(
        panelId,
        { targetToken: input?.targetToken, choiceToken: input?.choiceToken },
        context?.signal
      );
    }
  );
  orca.panels.handle(
    "texpane.managedConnect",
    async (input, context) => {
      const panelId = requireRemotePanel(context);
      return connections.managedConnect(panelId, input, context?.signal);
    }
  );
  orca.panels.handle(
    "texpane.listMainFiles",
    async (input, context) => {
      requireRemotePanel(context);
      const workspaceId = requestedWorkspaceId(input);
      if (!workspaceId) throw codedError2("invalid_params", "A workspace identifier is required.");
      const exposedGeneration = parseGeneration(input?.generation);
      const offset = input.offset;
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw codedError2("invalid_params", "Invalid main file offset.");
      }
      const backend = await resolveBackend(orca, null);
      if (backend.workspaceId !== workspaceId) throw staleSelectionError();
      const generation = translateSelectionGeneration(backend, exposedGeneration, true);
      backend.ensureCurrent();
      const state = await backend.getState();
      backend.ensureCurrent();
      if (state.selection?.generation !== generation) throw staleSelectionError();
      const focused = await orca.host.call("workspace.readContext");
      backend.ensureCurrent();
      if (focused?.workspaceId !== workspaceId) throw staleSelectionError();
      return mainFilesPage(state, offset);
    }
  );
  orca.panels.handle(
    "texpane.selectProject",
    async (input, context) => {
      requireRemotePanel(context);
      const workspaceId = requestedWorkspaceId(input);
      if (!workspaceId) throw codedError2("invalid_params", "A workspace identifier is required.");
      if (!isSelectionDirectory(input?.directory)) {
        throw codedError2("invalid_params", "Invalid project directory.");
      }
      const exposedGeneration = parseGeneration(input?.generation);
      const backend = await resolveBackend(orca, null);
      if (backend.workspaceId !== workspaceId) {
        throw codedError2("stale_selection", "The focused workspace changed. Refresh and try again.");
      }
      const generation = translateSelectionGeneration(backend, exposedGeneration, true);
      const before = bindings.get(backend.workspaceId)?.selectionKey ?? null;
      const main = input.main;
      if (main !== void 0) {
        if (typeof main !== "string" || main.includes("/") || !isSafeRelativePath(main) || !main.toLowerCase().endsWith(".tex"))
          throw codedError2("invalid_params", "Invalid main file.");
        const prior = await backend.getState();
        backend.ensureCurrent();
        const file = input.directory === "." ? main : `${input.directory}/${main}`;
        if (prior.selection?.generation !== generation || prior.selection.projects.length || !prior.fallbackFiles?.includes(file))
          throw staleSelectionError();
      }
      let state = await backend.selectProject(input.directory, generation);
      if (main !== void 0) {
        const selected = state.selection;
        if (!selected || selected.directory !== input.directory || !state.sourceFiles.includes(main))
          throw staleSelectionError();
        const exposed = pluginSelectionFor(workspaceId, selected).generation;
        const current = await resolveBackend(orca, null);
        if (current.workspaceId !== workspaceId) throw staleSelectionError();
        const expected = translateSelectionGeneration(current, exposed);
        state = await current.updateConfig({ main }, expected);
        current.ensureCurrent();
        assertStateGeneration(state, expected);
      }
      const result = toPluginState(state, backend.workspaceId);
      const after = bindings.get(backend.workspaceId)?.selectionKey ?? null;
      if (after !== null && before !== after) {
        post("texpane.stateChanged", { workspaceId: backend.workspaceId, state: result });
      }
      return result;
    }
  );
  async function panelState(backend) {
    return withLocation(backend, toPluginState(await backend.getState(), backend.workspaceId));
  }
  function withLocation(backend, state) {
    const result = { ...state, workspaceId: backend.workspaceId };
    const stored = editorLocations.get(backend.workspaceId);
    if (!stored || stored.binding !== backend.binding) return result;
    return { ...result, editorLocation: { file: stored.file, line: stored.line } };
  }
  orca.panels.handle("texpane.getState", async (input) => {
    return panelState(await resolveBackend(orca, requestedWorkspaceId(input)));
  });
  orca.panels.handle("texpane.wordCount", async (input) => {
    const requested = requestedWorkspaceId(input);
    if (!requested || !["project", "file", "selection"].includes(input.scope)) {
      throw codedError2("invalid_params", "Select a valid workspace and word count scope.");
    }
    const exposedGeneration = parseGeneration(input?.generation);
    const backend = await resolveBackend(orca, requested);
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    await backend.verifyGeneration(generation);
    const active = editorLocations.get(backend.workspaceId);
    const current = active && active.binding === backend.binding ? active : void 0;
    if (input.scope !== "project" && !current) {
      throw codedError2("unbound_document", "Open a recognized source file in TeXPane first.");
    }
    if (input.scope === "selection") {
      if (current?.selectionId && !current.selection) {
        await requestSelection(backend.workspaceId, current);
        backend.ensureCurrent();
        if (editorLocations.get(backend.workspaceId) !== current)
          throw codedError2("no_selection", "The selection changed.");
      }
      if (!current?.selection) {
        if (current?.selectionTooLarge) {
          throw codedError2(
            "selection_too_large",
            "The selection is too large to count. Select a smaller range or count the current file."
          );
        }
        throw codedError2("no_selection", "Select some text in the source editor first.");
      }
      return { stats: current.selection, sections: [], notices: [] };
    }
    const report = await backend.wordCount(
      input.scope === "file" ? current?.file : void 0,
      input.refresh === true,
      generation
    );
    backend.ensureCurrent();
    return report;
  });
  orca.panels.handle("texpane.refresh", async (input) => {
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const state = await backend.refresh();
    return toPluginState(state, backend.workspaceId);
  });
  orca.panels.handle("texpane.updateConfig", async (patch) => {
    const exposedGeneration = parseGeneration(patch?.generation);
    const backend = await resolveBackend(orca, requestedWorkspaceId(patch));
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    const { workspaceId: _ignored, generation: _generation, ...configPatch } = patch ?? {};
    const state = await backend.updateConfig(configPatch, generation);
    assertStateGeneration(state, generation);
    backend.ensureCurrent();
    return toPluginState(state, backend.workspaceId);
  });
  orca.panels.handle("texpane.compile", async (input) => {
    const origin = compileOrigin(input);
    const exposedGeneration = parseGeneration(input?.generation);
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    const state = await backend.compile(origin, generation);
    assertStateGeneration(state, generation);
    backend.ensureCurrent();
    return toPluginState(state, backend.workspaceId);
  });
  orca.panels.handle("texpane.stop", async (input) => {
    compileOrigin(input);
    const exposedGeneration = parseGeneration(input?.generation);
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    const state = await backend.stop(generation);
    assertStateGeneration(state, generation);
    backend.ensureCurrent();
    return toPluginState(state, backend.workspaceId);
  });
  orca.panels.handle("texpane.reveal", async (input) => {
    const exposedGeneration = parseGeneration(input?.generation);
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const generation = translateSelectionGeneration(backend, exposedGeneration);
    await backend.verifyGeneration(generation);
    const file = await backend.resolveTargetFile(input?.file ?? null);
    const target = normalizeTarget({
      file,
      line: input?.line,
      column: input?.column ?? null
    });
    backend.ensureCurrent();
    const current = lastEditorPath.get(backend.workspaceId) ?? null;
    let openPath = null;
    if (file && current !== file) {
      openPath = await backend.workspacePath(file, generation);
      backend.ensureCurrent();
    }
    enqueuePending(backend.workspaceId, target);
    let opened = false;
    let openError;
    if (file && openPath !== null) {
      try {
        await orca.host.call("editor.open", { workspaceId: backend.workspaceId, path: openPath });
        opened = true;
      } catch {
        opened = false;
        openError = manualOpenMessage(file);
      }
      backend.ensureCurrent();
    }
    post("texpane.goto", { workspaceId: backend.workspaceId, generation: exposedGeneration, target });
    return openError ? { ok: true, opened, workspaceId: backend.workspaceId, error: openError } : { ok: true, opened, workspaceId: backend.workspaceId };
  });
  orca.panels.handle("texpane.editorConnection", (input) => {
    const id = requestedWorkspaceId(input);
    if (!id) throw codedError2("invalid_params", "A workspace identifier is required.");
    const connected = connections.isConnected(id);
    const binding = bindings.get(id);
    return { connected, generation: connected && binding?.kind === "remote" ? binding.exposedGeneration : null };
  });
  orca.panels.handle("texpane.editorInit", async (input) => {
    const requested = requestedWorkspaceId(input);
    let backend;
    try {
      backend = await resolveBackend(orca, requested);
    } catch (err) {
      return editorInitUnavailable(err, requested);
    }
    const fingerprint = input?.fingerprint;
    if (!isValidFingerprint(fingerprint)) {
      throw codedError2("invalid_params", "The document fingerprint is invalid or exceeds the length limit.");
    }
    let state = null;
    let selection = null;
    let matches;
    try {
      state = await backend.getState();
      if (!state.selection) {
        throw codedError2("invalid_response", "The project state is missing workspace selection.");
      }
      selection = pluginSelectionFor(backend.workspaceId, state.selection);
      if (selection.directory === null) {
        editorLocations.delete(backend.workspaceId);
        lastEditorPath.set(backend.workspaceId, null);
        return {
          path: null,
          match: "none",
          ambiguous: [],
          mainFile: state.mainFile,
          workspace: backend.name,
          workspaceId: backend.workspaceId,
          local: backend.kind === "local",
          pendingGoto: null,
          selection,
          code: "no_project",
          error: "Select a project in the TeXPane sidebar."
        };
      }
      matches = await backend.locateByFingerprint(fingerprint);
      if (input.expectedPath !== void 0) {
        const directory = selection.directory;
        matches = matches.filter((file) => joinWorkspacePath(directory, file) === input.expectedPath);
        if (!matches.length) {
          return {
            path: null,
            match: "none",
            ambiguous: [],
            mainFile: state.mainFile,
            workspace: backend.name,
            workspaceId: backend.workspaceId,
            local: backend.kind === "local",
            pendingGoto: null,
            selection,
            code: "document_mismatch"
          };
        }
      }
      backend.ensureCurrent();
    } catch (err) {
      const code = err?.code;
      if (code === "candidate_limit") {
        editorLocations.delete(backend.workspaceId);
        lastEditorPath.set(backend.workspaceId, null);
        return {
          path: null,
          match: "ambiguous",
          ambiguous: [],
          mainFile: state?.mainFile ?? null,
          workspace: backend.name,
          workspaceId: backend.workspaceId,
          local: backend.kind === "local",
          pendingGoto: null,
          selection,
          code: "ambiguous_document",
          error: "Too many remote files share this content hash; resolve the document manually."
        };
      }
      if (code === "stale_selection" || code === "cancelled") {
        editorLocations.delete(backend.workspaceId);
        lastEditorPath.set(backend.workspaceId, null);
        return {
          path: null,
          match: "none",
          ambiguous: [],
          mainFile: state?.mainFile ?? null,
          workspace: backend.name,
          workspaceId: backend.workspaceId,
          local: backend.kind === "local",
          pendingGoto: null,
          selection,
          code,
          error: "The selected project changed. Refresh and try again."
        };
      }
      if (backend.kind === "remote" && code !== "invalid_params") {
        return {
          ...editorInitUnavailable(err, requested, backend.workspaceId),
          failedStep: selection ? "document" : "project"
        };
      }
      throw err;
    }
    const workspaceId = backend.workspaceId;
    const currentState = state;
    editorLocations.delete(workspaceId);
    if (matches.length > 1) {
      lastEditorPath.set(workspaceId, null);
      return {
        path: null,
        match: "ambiguous",
        ambiguous: matches.slice(0, 20),
        mainFile: currentState.mainFile,
        workspace: backend.name,
        workspaceId,
        local: backend.kind === "local",
        pendingGoto: null,
        selection,
        code: "ambiguous_document",
        error: `${matches.length} .tex files have identical content, so the edited file cannot be identified safely.`
      };
    }
    const filePath = matches[0] ?? null;
    lastEditorPath.set(workspaceId, filePath);
    const pending = filePath ? takePendingForPath(workspaceId, filePath) : null;
    if (pending?.preview && pending.preview.rev !== currentState.pdf?.rev) delete pending.preview;
    return {
      path: filePath,
      match: filePath ? "unique" : "none",
      ambiguous: [],
      mainFile: currentState.mainFile,
      workspace: backend.name,
      workspaceId,
      local: backend.kind === "local",
      pendingGoto: pending,
      selection
    };
  });
  orca.panels.handle("texpane.consumeGoto", async (input) => {
    const exposedGeneration = parseGeneration(input?.generation);
    let backend;
    try {
      backend = await resolveBackend(orca, requestedWorkspaceId(input));
    } catch {
      return null;
    }
    try {
      const generation = translateSelectionGeneration(backend, exposedGeneration);
      await backend.verifyGeneration(generation);
    } catch {
      return null;
    }
    let filePath;
    if (typeof input?.path === "string") {
      try {
        filePath = await backend.resolveTargetFile(input.path);
      } catch {
        return null;
      }
    } else {
      filePath = lastEditorPath.get(backend.workspaceId) ?? null;
    }
    try {
      backend.ensureCurrent();
    } catch {
      return null;
    }
    if (filePath !== null) return takePendingForPath(backend.workspaceId, filePath, input.jumpId);
    if (input.jumpId !== void 0) return null;
    const list = prunePending(backend.workspaceId);
    if (list.length === 0) return null;
    const entry = list.shift();
    if (list.length === 0) pendingGotos.delete(backend.workspaceId);
    else pendingGotos.set(backend.workspaceId, list);
    return entry?.target ?? null;
  });
  orca.panels.handle(
    "texpane.editorLocation",
    async (input) => {
      const requested = requestedWorkspaceId(input);
      if (!requested) throw codedError2("invalid_params", "A workspace identifier is required.");
      const { line } = input;
      if (!Number.isSafeInteger(line) || line < 1) {
        throw codedError2("invalid_params", "Invalid editor location.");
      }
      const exposedGeneration = parseGeneration(input?.generation);
      const selectionId = input.selectionId;
      if (selectionId !== void 0 && (typeof selectionId !== "string" || !/^[0-9-]{1,48}$/.test(selectionId))) {
        throw codedError2("invalid_params", "Invalid selection identifier.");
      }
      if (input.selection != null) {
        const stats = readSelection(input.selection);
        const current = editorLocations.get(requested);
        if (selectionId && current?.pending && current.generation === exposedGeneration && current.selectionId === selectionId && current.file === input.file && current.line === line) {
          current.selection = stats;
          current.pending.finish();
        }
        return { ok: true };
      }
      const backend = await resolveBackend(orca, requested);
      const generation = translateSelectionGeneration(backend, exposedGeneration);
      await backend.verifyGeneration(generation);
      const file = await backend.resolveTargetFile(input.file);
      if (!file) throw codedError2("invalid_params", "A source file is required.");
      backend.ensureCurrent();
      const previous = editorLocations.get(backend.workspaceId);
      const sameBinding2 = previous?.binding === backend.binding && previous.generation === exposedGeneration;
      const selectionTooLarge = input.selectionTooLarge === true;
      const sameSelection = sameBinding2 && previous.selectionId === selectionId && previous.selectionTooLarge === selectionTooLarge;
      if (sameSelection && previous.file === file && previous.line === line) return { ok: true };
      previous?.pending?.finish();
      const location = { file, line, generation: exposedGeneration };
      editorLocations.set(backend.workspaceId, {
        binding: backend.binding,
        ...location,
        selectionId,
        selectionTooLarge
      });
      post("texpane.editorLocation", {
        workspaceId: backend.workspaceId,
        ...location,
        ...sameSelection && !selectionId ? { selectionChanged: false } : {}
      });
      return { ok: true };
    }
  );
  orca.panels.handle("texpane.forwardSync", async (input) => {
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const file = await backend.resolveTargetFile(input?.file ?? null);
    if (!file) throw codedError2("invalid_params", "A .tex file is required to locate.");
    const line = input?.line;
    if (!Number.isInteger(line) || line < 1) {
      throw codedError2("invalid_params", "Invalid line number.");
    }
    const column = typeof input?.column === "number" && Number.isFinite(input.column) ? Math.trunc(input.column) : 0;
    const hit = await backend.forwardSync({
      rev: typeof input?.rev === "string" ? input.rev : void 0,
      file,
      line,
      column
    });
    backend.ensureCurrent();
    return hit;
  });
  let nextJumpId = Date.now();
  const latestJump = /* @__PURE__ */ new Map();
  orca.panels.handle(
    "texpane.reverseSync",
    async (input, context) => {
      const requested = requestedWorkspaceId(input) ?? null;
      const page = input?.page;
      const x = input?.x;
      const y = input?.y;
      if (!Number.isInteger(page) || page < 1) {
        throw codedError2("invalid_params", "Invalid page number.");
      }
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
        throw codedError2("invalid_params", "Invalid PDF coordinates.");
      }
      const jumpId = ++nextJumpId;
      latestJump.set(requested, jumpId);
      try {
        const backend = await resolveBackend(orca, requested);
        const generation = input.generation === void 0 ? void 0 : translateSelectionGeneration(backend, parseGeneration(input.generation));
        const checkJump = () => {
          if (context?.signal?.aborted || latestJump.get(requested) !== jumpId) {
            throw codedError2("cancelled", "The source jump was superseded.");
          }
          backend.ensureCurrent();
        };
        checkJump();
        const hit = await backend.reverseSync({
          rev: typeof input?.rev === "string" ? input.rev : void 0,
          page,
          x,
          y
        });
        checkJump();
        if (!hit) return { target: null, opened: false, workspaceId: backend.workspaceId };
        const file = await backend.resolveTargetFile(hit.file);
        checkJump();
        if (!file) return { target: null, opened: false, workspaceId: backend.workspaceId };
        const target = normalizeTarget({ file, line: hit.line, column: hit.column });
        if (input.sourceFile === file) {
          takePendingForPath(backend.workspaceId, file);
          return { target, opened: false, workspaceId: backend.workspaceId };
        }
        const preview = readPreview(input.preview, input.rev);
        if (input.generation !== void 0) target.jumpId = jumpId;
        if (preview) target.preview = preview;
        const current = input.sourceFile ?? lastEditorPath.get(backend.workspaceId) ?? null;
        let opened = false;
        let openError;
        const openPath = current !== file ? await backend.workspacePath(file, generation, input.rev) : null;
        checkJump();
        enqueuePending(backend.workspaceId, target);
        if (openPath !== null) {
          try {
            await orca.host.call("editor.open", { workspaceId: backend.workspaceId, path: openPath });
            opened = true;
          } catch (err) {
            const code = err?.code;
            if (code === "cancelled" || code === "stale_selection" || code === "no_project") {
              if (target.jumpId) takePendingForPath(backend.workspaceId, file, target.jumpId);
              throw err;
            }
            openError = manualOpenMessage(file);
          }
          if (target.jumpId && (context?.signal?.aborted || latestJump.get(requested) !== jumpId)) {
            takePendingForPath(backend.workspaceId, file, target.jumpId);
          }
          checkJump();
        }
        const exposed = exposedGenerationOf(backend);
        if (exposed !== null && prunePending(backend.workspaceId).some((entry) => entry.target === target)) {
          post("texpane.goto", { workspaceId: backend.workspaceId, generation: exposed, target });
        }
        return openError ? { target, opened, workspaceId: backend.workspaceId, error: openError } : { target, opened, workspaceId: backend.workspaceId };
      } finally {
        if (latestJump.get(requested) === jumpId) latestJump.delete(requested);
      }
    }
  );
  orca.panels.handle("texpane.pdfChunk", async (input) => {
    const backend = await resolveBackend(orca, requestedWorkspaceId(input));
    const rev = typeof input?.rev === "string" ? input.rev : "";
    if (!/^[a-z0-9][a-z0-9-]{3,63}$/.test(rev)) {
      throw codedError2("invalid_params", "Invalid PDF revision identifier.");
    }
    const offset = input?.offset;
    const length = input?.length;
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw codedError2("invalid_params", "Invalid PDF chunk offset.");
    }
    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_PDF_CHUNK_BYTES) {
      throw codedError2("invalid_params", `PDF chunk length must be between 1 and ${MAX_PDF_CHUNK_BYTES} bytes.`);
    }
    const result = await backend.readPdfChunk(rev, offset, length);
    backend.ensureCurrent();
    return result;
  });
}
async function deactivate() {
  stopObservingWorkspaces();
  const connections = remoteConnections;
  const closing = connections?.closeAll(true);
  remoteConnections = null;
  activeOrca = null;
  await closing;
  await Promise.allSettled([...sessionOpens.values()].map((entry) => entry.ready));
  const active = [...sessions.values()];
  sessions.clear();
  sessionOpens.clear();
  sessionWorkspaceIds.clear();
  panelStates.clear();
  pendingGotos.clear();
  lastEditorPath.clear();
  editorLocations.clear();
  bindings.clear();
  workspaceGenerationSeq.clear();
  await Promise.all(
    active.map(async (session) => {
      try {
        await session.close();
      } catch {
      }
    })
  );
}
export {
  deactivate,
  activate as default
};
/*! Bundled license information:

chokidar/esm/index.js:
  (*! chokidar - MIT License (c) 2012 Paul Miller (paulmillr.com) *)
*/
