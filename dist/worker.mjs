// plugin/src/worker.ts
import os from "node:os";
import { realpath as realpath2 } from "node:fs/promises";
import path8 from "node:path";

// packages/core/src/types.ts
var ENGINES = ["pdflatex", "xelatex", "lualatex"];
var COMPILE_MODES = ["on-save", "auto", "manual"];

// packages/core/src/paths.ts
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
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
  return p.split(path.sep).join("/");
}
function isForbiddenSegment(segment) {
  if (!segment) return true;
  if (segment.startsWith(".")) return true;
  if (FORBIDDEN_SEGMENTS.has(segment.toLowerCase())) return true;
  return false;
}
function hasGitMarker(absDir) {
  try {
    fsSync.lstatSync(path.join(absDir, ".git"));
    return true;
  } catch {
    return false;
  }
}
function isNestedRepositoryPath(rootReal, rel) {
  const segments = rel.split("/").filter((s) => s.length > 0);
  let current = rootReal;
  for (let i = 0; i < segments.length - 1; i++) {
    current = path.join(current, segments[i] ?? "");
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
  const rel = path.relative(rootReal, candidateAbs);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}
function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}
function projectIdFor(rootReal) {
  return sha256Hex(rootReal).slice(0, 16);
}
async function pathExists(p) {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}
async function canonicalRoot(root) {
  try {
    return await fs.realpath(root);
  } catch {
    return path.resolve(root);
  }
}
async function canonicalizePath(input) {
  let current = path.resolve(input);
  const tail = [];
  for (; ; ) {
    try {
      return path.join(await fs.realpath(current), ...tail);
    } catch (error) {
      if (error.code !== "ENOENT" || path.dirname(current) === current) throw error;
      const entry = await fs.lstat(current).catch((err) => {
        if (err.code !== "ENOENT") throw err;
        return null;
      });
      if (entry) throw error;
      tail.unshift(path.basename(current));
      current = path.dirname(current);
    }
  }
}
async function resolveAllowedProjectPath(root, relInput, options = {}) {
  const {
    mustExist = true,
    forWrite = false,
    extensions = ALLOWED_SOURCE_EXTENSIONS,
    allowAnyExtension = false
  } = options;
  const rootReal = await canonicalRoot(root);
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
  const candidate = path.resolve(rootReal, ...rel.split("/"));
  if (!isInsideRoot(rootReal, candidate)) {
    throw new PathError("outside_project", "path escapes the project root");
  }
  if (mustExist) {
    let stat4;
    try {
      stat4 = await fs.lstat(candidate);
    } catch {
      throw new PathError("not_found", "file not found");
    }
    if (stat4.isSymbolicLink() && forWrite) {
      throw new PathError("symlink", "writing through symbolic links is not allowed");
    }
    if (stat4.isDirectory()) {
      throw new PathError("not_allowed", "path is a directory");
    }
    let real;
    try {
      real = await fs.realpath(candidate);
    } catch {
      throw new PathError("not_found", "file not found");
    }
    if (!isInsideRoot(rootReal, real)) {
      throw new PathError("outside_project", "symbolic link escapes the project root");
    }
    const realRel2 = toPosix(path.relative(rootReal, real));
    if (isForbiddenRelativePath(realRel2) || isNestedRepositoryPath(rootReal, realRel2)) {
      throw new PathError("forbidden_path", "path is not accessible");
    }
    if (!allowAnyExtension && !hasAllowedExtension(realRel2, extensions)) {
      throw new PathError("not_allowed", "file type is not allowed");
    }
    return { abs: real, rel: realRel2, requestedRel: rel };
  }
  let ancestor = path.dirname(candidate);
  while (!await pathExists(ancestor)) {
    const next = path.dirname(ancestor);
    if (next === ancestor) break;
    ancestor = next;
  }
  let ancestorReal;
  try {
    ancestorReal = await fs.realpath(ancestor);
  } catch {
    throw new PathError("outside_project", "parent directory cannot be resolved");
  }
  if (ancestorReal !== rootReal && !isInsideRoot(rootReal, ancestorReal)) {
    throw new PathError("outside_project", "parent directory escapes the project root");
  }
  const ancestorRel = toPosix(path.relative(rootReal, ancestorReal));
  if (ancestorRel && (isForbiddenRelativePath(ancestorRel) || isNestedRepositoryPath(rootReal, ancestorRel))) {
    throw new PathError("forbidden_path", "path is not accessible");
  }
  const existing = await pathExists(candidate);
  if (existing) {
    const stat4 = await fs.lstat(candidate);
    if (stat4.isSymbolicLink() && forWrite) {
      throw new PathError("symlink", "writing through symbolic links is not allowed");
    }
    const real = await fs.realpath(candidate);
    if (!isInsideRoot(rootReal, real)) {
      throw new PathError("outside_project", "symbolic link escapes the project root");
    }
    const realRel2 = toPosix(path.relative(rootReal, real));
    if (isForbiddenRelativePath(realRel2) || isNestedRepositoryPath(rootReal, realRel2)) {
      throw new PathError("forbidden_path", "path is not accessible");
    }
    if (!allowAnyExtension && !hasAllowedExtension(realRel2, extensions)) {
      throw new PathError("not_allowed", "file type is not allowed");
    }
    return { abs: real, rel: realRel2, requestedRel: rel };
  }
  const abs = path.join(ancestorReal, path.relative(ancestor, candidate));
  if (!isInsideRoot(rootReal, abs)) {
    throw new PathError("outside_project", "path escapes the project root");
  }
  const realRel = toPosix(path.relative(rootReal, abs));
  if (isForbiddenRelativePath(realRel)) {
    throw new PathError("forbidden_path", "path is not accessible");
  }
  return { abs, rel: realRel, requestedRel: rel };
}
async function resolveToolReportedPath(root, reported, options = {}) {
  if (typeof reported !== "string" || reported.length === 0 || reported.includes("\0")) return null;
  const extensions = options.extensions ?? ALLOWED_SOURCE_EXTENSIONS;
  try {
    const rootReal = await canonicalRoot(root);
    const absInput = path.isAbsolute(reported) ? path.normalize(reported) : path.resolve(rootReal, reported);
    const real = await canonicalizePath(absInput);
    if (!isInsideRoot(rootReal, real)) return null;
    const rel = toPosix(path.relative(rootReal, real));
    if (isForbiddenRelativePath(rel) || isNestedRepositoryPath(rootReal, rel)) return null;
    if (!hasAllowedExtension(rel, extensions)) return null;
    return { abs: real, rel, requestedRel: rel };
  } catch {
    return null;
  }
}
async function walkProjectFiles(rootRealInput) {
  const rootReal = await canonicalRoot(rootRealInput);
  const files = [];
  const dirs = [];
  const maxFiles = 5e3;
  const maxDepth = 24;
  async function visit(relDir, depth) {
    if (depth > maxDepth) return;
    const absDir = relDir ? path.join(rootReal, ...relDir.split("/")) : rootReal;
    let entries;
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (isForbiddenSegment(entry.name)) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (isForbiddenRelativePath(rel)) continue;
      const abs = path.join(absDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (hasGitMarker(abs)) continue;
        dirs.push(rel);
        await visit(rel, depth + 1);
      } else if (entry.isFile()) {
        if (!hasAllowedExtension(rel)) continue;
        if (SECRET_BASENAME_RE.test(entry.name)) continue;
        try {
          const real = await fs.realpath(abs);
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
var ConflictError = class extends ProjectError {
  currentContent;
  currentHash;
  constructor(currentContent, currentHash) {
    super("conflict", "The file changed on disk. Resolve the conflict before saving.", {
      currentContent,
      currentHash
    });
    this.name = "ConflictError";
    this.currentContent = currentContent;
    this.currentHash = currentHash;
  }
};

// packages/core/src/config-store.ts
import fs2 from "node:fs/promises";
import path2 from "node:path";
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
  return path2.join(stateDir2, "projects", projectIdFor(rootReal), "config.json");
}
var FileProjectConfigStore = class {
  stateDir;
  constructor(stateDir2) {
    this.stateDir = stateDir2;
  }
  async load(rootReal) {
    try {
      const raw = await fs2.readFile(configFilePath(this.stateDir, rootReal), "utf8");
      return sanitizeStoredConfig(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  async save(rootReal, config) {
    const file = configFilePath(this.stateDir, rootReal);
    await fs2.mkdir(path2.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs2.writeFile(tmp, `${JSON.stringify(config, null, 2)}
`, { encoding: "utf8", mode: 384 });
    await fs2.rename(tmp, file);
  }
};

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
  let score = 0;
  const hasDocumentClass = /\\documentclass\b/.test(content);
  if (!hasDocumentClass) return -1;
  score += 50;
  if (/\\begin\s*\{document\}/.test(content)) score += 30;
  const base = (rel.split("/").pop() ?? "").toLowerCase();
  if (base === "main.tex") score += 40;
  else if (base === "paper.tex" || base === "article.tex" || base === "thesis.tex") score += 25;
  if (!rel.includes("/")) score += 10;
  const includes = (content.match(/\\(?:input|include)\s*\{/g) ?? []).length;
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
import fs3 from "node:fs/promises";
import path3 from "node:path";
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
async function findExecutable(name, envPath = process.env.PATH ?? "") {
  if (!/^[A-Za-z0-9._+-]+$/.test(name)) return null;
  const dirs = envPath.split(path3.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path3.join(dir, name);
    try {
      const stat4 = await fs3.stat(candidate);
      if (!stat4.isFile()) continue;
      await fs3.access(candidate, fs3.constants.X_OK);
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
  const base = path3.basename(mainFileAbs).replace(/\.tex$/i, "");
  const pdfPath = path3.join(buildDir, `${base}.pdf`);
  const synctexPath = path3.join(buildDir, `${base}.synctex.gz`);
  const args = buildLatexmkArgs({ engine, mainFile: mainFileAbs, buildDir });
  let stdout = "";
  let stderr = "";
  let stopped = false;
  let exitCode = null;
  let spawnError = null;
  await fs3.mkdir(buildDir, { recursive: true });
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
    const stat4 = await fs3.stat(pdfPath);
    pdfExists = stat4.isFile() && stat4.size > 0;
  } catch {
    pdfExists = false;
  }
  const combined = `${stdout}
${stderr}`;
  let logText;
  try {
    const logFile = path3.join(buildDir, `${base}.log`);
    const fileLog = await fs3.readFile(logFile, "utf8");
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
import { execFile as execFile2 } from "node:child_process";
import fs4 from "node:fs/promises";
import path4 from "node:path";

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
        return this.handleInclude(cmdStart, nameEnd, end);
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
  handleInclude(start, nameEnd, end) {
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
    this.pushEvent({ kind: "include", path: raw, start, end: after });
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
function resolveInclude(file, raw, allowed) {
  try {
    const name = normalizeRelativePath(raw.trim());
    const tex = name.toLowerCase().endsWith(".tex") ? name : name + ".tex";
    if (allowed.has(tex)) return tex;
    const nested = path4.posix.join(path4.posix.dirname(file), tex);
    return allowed.has(nested) ? nested : null;
  } catch {
    return null;
  }
}
async function texcountReference(text) {
  const executable = await findExecutable(process.platform === "win32" ? "texcount.exe" : "texcount");
  if (!executable || !path4.isAbsolute(executable)) return;
  const source = text.replace(/%[ \t]*TC[ \t]*:[^\r\n]*/gi, "%");
  return new Promise((resolve3) => {
    const child = execFile2(
      executable,
      ["-utf8", "-template={1}", "-"],
      {
        cwd: path4.dirname(executable),
        timeout: 3500,
        maxBuffer: 4096,
        windowsHide: true,
        encoding: "utf8"
      },
      (err, stdout) => {
        const value = stdout.trim();
        resolve3(!err && /^\d+$/.test(value) ? Number(value) : void 0);
      }
    );
    child.stdin?.on("error", () => resolve3(void 0));
    child.stdin?.end(source);
  });
}
async function readBibliography(state, session) {
  if (!state.mainFile || !state.pdf || state.pdf.stale || state.compile.running || state.pdf.mainFile !== state.mainFile || state.pdf.engine !== state.config.engine)
    return null;
  const name = path4.parse(state.mainFile).name + ".bbl";
  const target = path4.join(session.buildDirFor(state.mainFile, state.config.engine), name);
  try {
    if (await fs4.realpath(target) !== target) return null;
    const stat4 = await fs4.lstat(target);
    if (!stat4.isFile() || stat4.size > 2 * 1024 * 1024) return null;
    const text = await fs4.readFile(target, "utf8");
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
  reference;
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
    const reference = [];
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
      let offset = 0;
      let cache = this.parsed.get(rel);
      if (refresh || cache?.hash !== source.hash) {
        cache = { hash: source.hash, events: parseWordEvents(source.content) };
        if (this.parsed.size >= MAX_FILES) this.parsed.clear();
        this.parsed.set(rel, cache);
      }
      active.add(rel);
      for (const event of cache.events) {
        if (event.kind === "include") {
          if (state.trusted) reference.push(source.content.slice(offset, event.start));
          offset = event.end;
          if (file) continue;
          const child = resolveInclude(rel, event.path, allowed);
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
      if (state.trusted) reference.push(source.content.slice(offset));
      active.delete(rel);
    };
    await visit(root);
    if (!file && bibliography && !report.stats.words.references.en && !report.stats.words.references.zh) {
      const bib = await readBibliography(state, this.session);
      if (bib) addStats(report.stats, bib);
      else notices.add("External references need an up-to-date BibTeX build.");
    }
    if (state.trusted && bytes <= 2 * 1024 * 1024 && this.session.getState().trusted) {
      const text = reference.join("\n");
      const hash = sha256Hex(text);
      if (refresh || this.reference?.hash !== hash) {
        this.reference = { hash, result: texcountReference(text) };
      }
      const value = await this.reference.result;
      if (value !== void 0) report.texcount = value;
    }
    report.notices = [...notices].slice(0, 5);
    return report;
  }
};

// packages/core/package.json
var version = "0.1.0";

// packages/core/src/project-session.ts
import crypto3 from "node:crypto";
import { EventEmitter as EventEmitter2 } from "node:events";
import fsSync2 from "node:fs";
import fs6 from "node:fs/promises";
import path7 from "node:path";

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
      this._stat = (path9) => statMethod(path9, { bigint: true });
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
          const { path: path9, depth } = par;
          const slice = fil.splice(0, batch).map((dirent) => this._formatEntry(dirent, path9));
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
  async _exploreDir(path9, depth) {
    let files;
    try {
      files = await readdir(path9, this._rdOptions);
    } catch (error) {
      this._onError(error);
    }
    return { files, depth, path: path9 };
  }
  async _formatEntry(dirent, path9) {
    let entry;
    const basename3 = this._isDirent ? dirent.name : dirent;
    try {
      const fullPath = presolve(pjoin(path9, basename3));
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
function createFsWatchInstance(path9, options, listener, errHandler, emitRaw) {
  const handleEvent = (rawEvent, evPath) => {
    listener(path9);
    emitRaw(rawEvent, evPath, { watchedPath: path9 });
    if (evPath && path9 !== evPath) {
      fsWatchBroadcast(sysPath.resolve(path9, evPath), KEY_LISTENERS, sysPath.join(path9, evPath));
    }
  };
  try {
    return fs_watch(path9, {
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
var setFsWatchListener = (path9, fullPath, options, handlers) => {
  const { listener, errHandler, rawEmitter } = handlers;
  let cont = FsWatchInstances.get(fullPath);
  let watcher;
  if (!options.persistent) {
    watcher = createFsWatchInstance(path9, options, listener, errHandler, rawEmitter);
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
      path9,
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
          const fd = await open(path9, "r");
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
var setFsWatchFileListener = (path9, fullPath, options, handlers) => {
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
          foreach(cont.listeners, (listener2) => listener2(path9, curr));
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
  _watchWithNodeFs(path9, listener) {
    const opts = this.fsw.options;
    const directory = sysPath.dirname(path9);
    const basename3 = sysPath.basename(path9);
    const parent = this.fsw._getWatchedDir(directory);
    parent.add(basename3);
    const absolutePath = sysPath.resolve(path9);
    const options = {
      persistent: opts.persistent
    };
    if (!listener)
      listener = EMPTY_FN;
    let closer;
    if (opts.usePolling) {
      const enableBin = opts.interval !== opts.binaryInterval;
      options.interval = enableBin && isBinaryPath(basename3) ? opts.binaryInterval : opts.interval;
      closer = setFsWatchFileListener(path9, absolutePath, options, {
        listener,
        rawEmitter: this.fsw._emitRaw
      });
    } else {
      closer = setFsWatchListener(path9, absolutePath, options, {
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
    const listener = async (path9, newStats) => {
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
            this.fsw._closeFile(path9);
            prevStats = newStats2;
            const closer2 = this._watchWithNodeFs(file, listener);
            if (closer2)
              this.fsw._addPathCloser(path9, closer2);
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
  async _handleSymlink(entry, directory, path9, item) {
    if (this.fsw.closed) {
      return;
    }
    const full = entry.fullPath;
    const dir = this.fsw._getWatchedDir(directory);
    if (!this.fsw.options.followSymlinks) {
      this.fsw._incrReadyCount();
      let linkPath;
      try {
        linkPath = await fsrealpath(path9);
      } catch (e) {
        this.fsw._emitReady();
        return true;
      }
      if (this.fsw.closed)
        return;
      if (dir.has(item)) {
        if (this.fsw._symlinkPaths.get(full) !== linkPath) {
          this.fsw._symlinkPaths.set(full, linkPath);
          this.fsw._emit(EV.CHANGE, path9, entry.stats);
        }
      } else {
        dir.add(item);
        this.fsw._symlinkPaths.set(full, linkPath);
        this.fsw._emit(EV.ADD, path9, entry.stats);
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
      let path9 = sysPath.join(directory, item);
      current.add(item);
      if (entry.stats.isSymbolicLink() && await this._handleSymlink(entry, directory, path9, item)) {
        return;
      }
      if (this.fsw.closed) {
        stream = void 0;
        return;
      }
      if (item === target || !target && !previous.has(item)) {
        this.fsw._incrReadyCount();
        path9 = sysPath.join(dir, sysPath.relative(dir, path9));
        this._addToNodeFs(path9, initialAdd, wh, depth + 1);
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
  async _addToNodeFs(path9, initialAdd, priorWh, depth, target) {
    const ready = this.fsw._emitReady;
    if (this.fsw._isIgnored(path9) || this.fsw.closed) {
      ready();
      return false;
    }
    const wh = this.fsw._getWatchHelpers(path9);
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
        const absPath = sysPath.resolve(path9);
        const targetPath = follow ? await fsrealpath(path9) : path9;
        if (this.fsw.closed)
          return;
        closer = await this._handleDir(wh.watchPath, stats, initialAdd, depth, target, wh, targetPath);
        if (this.fsw.closed)
          return;
        if (absPath !== targetPath && targetPath !== void 0) {
          this.fsw._symlinkPaths.set(absPath, targetPath);
        }
      } else if (stats.isSymbolicLink()) {
        const targetPath = follow ? await fsrealpath(path9) : path9;
        if (this.fsw.closed)
          return;
        const parent = sysPath.dirname(wh.watchPath);
        this.fsw._getWatchedDir(parent).add(wh.watchPath);
        this.fsw._emit(EV.ADD, wh.watchPath, stats);
        closer = await this._handleDir(parent, stats, initialAdd, depth, path9, wh, targetPath);
        if (this.fsw.closed)
          return;
        if (targetPath !== void 0) {
          this.fsw._symlinkPaths.set(sysPath.resolve(path9), targetPath);
        }
      } else {
        closer = this._handleFile(wh.watchPath, stats, initialAdd);
      }
      ready();
      if (closer)
        this.fsw._addPathCloser(path9, closer);
      return false;
    } catch (error) {
      if (this.fsw._handleError(error)) {
        ready();
        return path9;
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
function normalizePath(path9) {
  if (typeof path9 !== "string")
    throw new Error("string expected");
  path9 = sysPath2.normalize(path9);
  path9 = path9.replace(/\\/g, "/");
  let prepend = false;
  if (path9.startsWith("//"))
    prepend = true;
  const DOUBLE_SLASH_RE2 = /\/\//;
  while (path9.match(DOUBLE_SLASH_RE2))
    path9 = path9.replace(DOUBLE_SLASH_RE2, "/");
  if (prepend)
    path9 = "/" + path9;
  return path9;
}
function matchPatterns(patterns, testString, stats) {
  const path9 = normalizePath(testString);
  for (let index = 0; index < patterns.length; index++) {
    const pattern = patterns[index];
    if (pattern(path9, stats)) {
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
var normalizePathToUnix = (path9) => toUnix(sysPath2.normalize(toUnix(path9)));
var normalizeIgnored = (cwd = "") => (path9) => {
  if (typeof path9 === "string") {
    return normalizePathToUnix(sysPath2.isAbsolute(path9) ? path9 : sysPath2.join(cwd, path9));
  } else {
    return path9;
  }
};
var getAbsolutePath = (path9, cwd) => {
  if (sysPath2.isAbsolute(path9)) {
    return path9;
  }
  return sysPath2.join(cwd, path9);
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
  constructor(path9, follow, fsw) {
    this.fsw = fsw;
    const watchPath = path9;
    this.path = path9 = path9.replace(REPLACER_RE, "");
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
      paths = paths.map((path9) => {
        const absPath = getAbsolutePath(path9, cwd);
        return absPath;
      });
    }
    paths.forEach((path9) => {
      this._removeIgnoredPath(path9);
    });
    this._userIgnored = void 0;
    if (!this._readyCount)
      this._readyCount = 0;
    this._readyCount += paths.length;
    Promise.all(paths.map(async (path9) => {
      const res = await this._nodeFsHandler._addToNodeFs(path9, !_internal, void 0, 0, _origAdd);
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
    paths.forEach((path9) => {
      if (!sysPath2.isAbsolute(path9) && !this._closers.has(path9)) {
        if (cwd)
          path9 = sysPath2.join(cwd, path9);
        path9 = sysPath2.resolve(path9);
      }
      this._closePath(path9);
      this._addIgnoredPath(path9);
      if (this._watched.has(path9)) {
        this._addIgnoredPath({
          path: path9,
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
  async _emit(event, path9, stats) {
    if (this.closed)
      return;
    const opts = this.options;
    if (isWindows)
      path9 = sysPath2.normalize(path9);
    if (opts.cwd)
      path9 = sysPath2.relative(opts.cwd, path9);
    const args = [path9];
    if (stats != null)
      args.push(stats);
    const awf = opts.awaitWriteFinish;
    let pw;
    if (awf && (pw = this._pendingWrites.get(path9))) {
      pw.lastChange = /* @__PURE__ */ new Date();
      return this;
    }
    if (opts.atomic) {
      if (event === EVENTS.UNLINK) {
        this._pendingUnlinks.set(path9, [event, ...args]);
        setTimeout(() => {
          this._pendingUnlinks.forEach((entry, path10) => {
            this.emit(...entry);
            this.emit(EVENTS.ALL, ...entry);
            this._pendingUnlinks.delete(path10);
          });
        }, typeof opts.atomic === "number" ? opts.atomic : 100);
        return this;
      }
      if (event === EVENTS.ADD && this._pendingUnlinks.has(path9)) {
        event = EVENTS.CHANGE;
        this._pendingUnlinks.delete(path9);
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
      this._awaitWriteFinish(path9, awf.stabilityThreshold, event, awfEmit);
      return this;
    }
    if (event === EVENTS.CHANGE) {
      const isThrottled = !this._throttle(EVENTS.CHANGE, path9, 50);
      if (isThrottled)
        return this;
    }
    if (opts.alwaysStat && stats === void 0 && (event === EVENTS.ADD || event === EVENTS.ADD_DIR || event === EVENTS.CHANGE)) {
      const fullPath = opts.cwd ? sysPath2.join(opts.cwd, path9) : path9;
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
  _throttle(actionType, path9, timeout) {
    if (!this._throttled.has(actionType)) {
      this._throttled.set(actionType, /* @__PURE__ */ new Map());
    }
    const action = this._throttled.get(actionType);
    if (!action)
      throw new Error("invalid throttle");
    const actionPath = action.get(path9);
    if (actionPath) {
      actionPath.count++;
      return false;
    }
    let timeoutObject;
    const clear = () => {
      const item = action.get(path9);
      const count = item ? item.count : 0;
      action.delete(path9);
      clearTimeout(timeoutObject);
      if (item)
        clearTimeout(item.timeoutObject);
      return count;
    };
    timeoutObject = setTimeout(clear, timeout);
    const thr = { timeoutObject, clear, count: 0 };
    action.set(path9, thr);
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
  _awaitWriteFinish(path9, threshold, event, awfEmit) {
    const awf = this.options.awaitWriteFinish;
    if (typeof awf !== "object")
      return;
    const pollInterval = awf.pollInterval;
    let timeoutHandler;
    let fullPath = path9;
    if (this.options.cwd && !sysPath2.isAbsolute(path9)) {
      fullPath = sysPath2.join(this.options.cwd, path9);
    }
    const now = /* @__PURE__ */ new Date();
    const writes = this._pendingWrites;
    function awaitWriteFinishFn(prevStat) {
      statcb(fullPath, (err, curStat) => {
        if (err || !writes.has(path9)) {
          if (err && err.code !== "ENOENT")
            awfEmit(err);
          return;
        }
        const now2 = Number(/* @__PURE__ */ new Date());
        if (prevStat && curStat.size !== prevStat.size) {
          writes.get(path9).lastChange = now2;
        }
        const pw = writes.get(path9);
        const df = now2 - pw.lastChange;
        if (df >= threshold) {
          writes.delete(path9);
          awfEmit(void 0, curStat);
        } else {
          timeoutHandler = setTimeout(awaitWriteFinishFn, pollInterval, curStat);
        }
      });
    }
    if (!writes.has(path9)) {
      writes.set(path9, {
        lastChange: now,
        cancelWait: () => {
          writes.delete(path9);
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
  _isIgnored(path9, stats) {
    if (this.options.atomic && DOT_RE.test(path9))
      return true;
    if (!this._userIgnored) {
      const { cwd } = this.options;
      const ign = this.options.ignored;
      const ignored = (ign || []).map(normalizeIgnored(cwd));
      const ignoredPaths = [...this._ignoredPaths];
      const list = [...ignoredPaths.map(normalizeIgnored(cwd)), ...ignored];
      this._userIgnored = anymatch(list, void 0);
    }
    return this._userIgnored(path9, stats);
  }
  _isntIgnored(path9, stat4) {
    return !this._isIgnored(path9, stat4);
  }
  /**
   * Provides a set of common helpers and properties relating to symlink handling.
   * @param path file or directory pattern being watched
   */
  _getWatchHelpers(path9) {
    return new WatchHelper(path9, this.options.followSymlinks, this);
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
    const path9 = sysPath2.join(directory, item);
    const fullPath = sysPath2.resolve(path9);
    isDirectory = isDirectory != null ? isDirectory : this._watched.has(path9) || this._watched.has(fullPath);
    if (!this._throttle("remove", path9, 100))
      return;
    if (!isDirectory && this._watched.size === 1) {
      this.add(directory, item, true);
    }
    const wp = this._getWatchedDir(path9);
    const nestedDirectoryChildren = wp.getChildren();
    nestedDirectoryChildren.forEach((nested) => this._remove(path9, nested));
    const parent = this._getWatchedDir(directory);
    const wasTracked = parent.has(item);
    parent.remove(item);
    if (this._symlinkPaths.has(fullPath)) {
      this._symlinkPaths.delete(fullPath);
    }
    let relPath = path9;
    if (this.options.cwd)
      relPath = sysPath2.relative(this.options.cwd, path9);
    if (this.options.awaitWriteFinish && this._pendingWrites.has(relPath)) {
      const event = this._pendingWrites.get(relPath).cancelWait();
      if (event === EVENTS.ADD)
        return;
    }
    this._watched.delete(path9);
    this._watched.delete(fullPath);
    const eventName = isDirectory ? EVENTS.UNLINK_DIR : EVENTS.UNLINK;
    if (wasTracked && !this._isIgnored(path9))
      this._emit(eventName, path9);
    this._closePath(path9);
  }
  /**
   * Closes all watchers for a path
   */
  _closePath(path9) {
    this._closeFile(path9);
    const dir = sysPath2.dirname(path9);
    this._getWatchedDir(dir).remove(sysPath2.basename(path9));
  }
  /**
   * Closes only file-specific watchers
   */
  _closeFile(path9) {
    const closers = this._closers.get(path9);
    if (!closers)
      return;
    closers.forEach((closer) => closer());
    this._closers.delete(path9);
  }
  _addPathCloser(path9, closer) {
    if (!closer)
      return;
    let list = this._closers.get(path9);
    if (!list) {
      list = [];
      this._closers.set(path9, list);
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
import path5 from "node:path";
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
  const dir = path5.posix.dirname(sourceRel);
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
  beginReset() {
    this.resetting = true;
  }
  endReset() {
    this.resetting = false;
  }
  reset(entries, keepDirty = []) {
    this.entries = new Map(entries);
    this.texByHash.clear();
    for (const [rel, meta] of this.entries) this.addReverse(rel, meta);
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
    this.removeReverse(rel);
    this.entries.set(rel, meta);
    this.addReverse(rel, meta);
  }
  deleteEntry(rel) {
    this.removeReverse(rel);
    this.entries.delete(rel);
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
  const resolveInclude2 = (currentFile, rawTarget) => {
    const key = `${currentFile}\0${rawTarget}`;
    if (resolvedCache.has(key)) return resolvedCache.get(key) ?? null;
    const raw = rawTarget.trim();
    let result = null;
    if (raw && raw.length <= 512) {
      const dir = path5.posix.dirname(currentFile);
      const baseDir = dir === "." ? "" : dir;
      const tries = [raw, `${raw}.tex`];
      for (const attempt of tries) {
        try {
          const joined = baseDir ? `${baseDir}/${attempt}` : attempt;
          const rel = normalizeRelativePath(joined);
          if (!rel.toLowerCase().endsWith(".tex")) continue;
          if (index.get(rel)) {
            result = rel;
            break;
          }
        } catch {
          continue;
        }
      }
    }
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
        const included = resolveInclude2(fileRel, event.target);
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
import fs5 from "node:fs/promises";
import path6 from "node:path";
var MAX_REVISION_RANGE_BYTES = 384 * 1024;
var REVISION_RE = /^[a-z0-9][a-z0-9-]{3,63}$/;
var RevisionStore = class {
  constructor(projectStateDir) {
    this.projectStateDir = projectStateDir;
    this.revisionDir = path6.join(projectStateDir, "revisions");
  }
  revisionDir;
  revisionCounter = 0;
  revisionPath(rev, ext) {
    return path6.join(this.revisionDir, `${rev}${ext}`);
  }
  lastSuccessMetaPath() {
    return path6.join(this.projectStateDir, "last-success.json");
  }
  async restoreLastSuccess() {
    try {
      const raw = await fs5.readFile(this.lastSuccessMetaPath(), "utf8");
      const meta = JSON.parse(raw);
      if (typeof meta.rev === "string" && REVISION_RE.test(meta.rev) && typeof meta.mainFile === "string" && (meta.engine === "pdflatex" || meta.engine === "xelatex" || meta.engine === "lualatex") && typeof meta.builtAt === "number") {
        const pdf = this.revisionPath(meta.rev, ".pdf");
        const stat4 = await fs5.stat(pdf);
        if (!stat4.isFile() || stat4.size === 0) return null;
        let hasSynctex = false;
        try {
          await fs5.access(this.revisionPath(meta.rev, ".synctex.gz"));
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
    await fs5.mkdir(path6.dirname(file), { recursive: true });
    await fs5.writeFile(tmp, `${JSON.stringify(meta, null, 2)}
`, "utf8");
    await fs5.rename(tmp, file);
  }
  async pruneRevisions(protectedRev, keep = 6) {
    try {
      const entries = await fs5.readdir(this.revisionDir);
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
          await fs5.rm(path6.join(this.revisionDir, name), { force: true });
        }
      }
    } catch {
    }
  }
  async storeRevision(pdfSrc, synctexSrc, mainFile, engine) {
    await fs5.mkdir(this.revisionDir, { recursive: true });
    this.revisionCounter++;
    const rev = `${Date.now().toString(36)}-${crypto2.randomBytes(4).toString("hex")}-${this.revisionCounter.toString(36)}`;
    const pdfDest = this.revisionPath(rev, ".pdf");
    const synctexDest = this.revisionPath(rev, ".synctex.gz");
    await fs5.copyFile(pdfSrc, pdfDest);
    let hasSynctex = false;
    try {
      await fs5.copyFile(synctexSrc, synctexDest);
      hasSynctex = true;
    } catch {
      await fs5.rm(synctexDest, { force: true }).catch(() => void 0);
    }
    if (hasSynctex && !await fileExists(synctexDest)) hasSynctex = false;
    const meta = { rev, mainFile, engine, builtAt: Date.now(), hasSynctex };
    await fs5.writeFile(this.revisionPath(rev, ".json"), `${JSON.stringify(meta, null, 2)}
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
      const meta = JSON.parse(await fs5.readFile(file, "utf8"));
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
      handle = await fs5.open(file, "r");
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
    const stat4 = await fs5.stat(p);
    return stat4.isFile();
  } catch {
    return false;
  }
}

// packages/core/src/project-session.ts
var MAX_EDITABLE_BYTES = 5 * 1024 * 1024;
var DEFAULT_DEBOUNCE_MS = 400;
var AUTOMATIC_COMPILES = /* @__PURE__ */ new Set(["external", "save", "config"]);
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
  saveChain = Promise.resolve();
  configChain = Promise.resolve();
  refreshChain = Promise.resolve();
  idleWaiters = [];
  revisions;
  index = new ProjectIndex();
  changeCounter = 0;
  changeVersions = /* @__PURE__ */ new Map();
  pendingChanges = /* @__PURE__ */ new Map();
  inFlightSaves = /* @__PURE__ */ new Map();
  constructor(options) {
    this.rootReal = options.root;
    this.projectName = path7.basename(options.root);
    this.stateDir = path7.resolve(options.stateDir);
    this.projectStateDir = path7.join(options.stateDir, "projects", projectIdFor(options.root));
    this.revisions = new RevisionStore(this.projectStateDir);
    this.revisionDir = this.revisions.revisionDir;
    this.serverVersion = options.serverVersion ?? version;
    this.configStore = options.configStore ?? new FileProjectConfigStore(this.stateDir);
    this.externalDebounceMs = options.externalDebounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.watchEnabledOption = options.watch !== false;
  }
  static async open(options) {
    let root;
    try {
      root = await fs6.realpath(options.root);
      if (!(await fs6.stat(root)).isDirectory()) throw new Error("not a directory");
    } catch {
      throw new ProjectError("not_found", "Project directory does not exist or cannot be accessed.");
    }
    const stateDir2 = await canonicalizePath(options.stateDir);
    for (const candidate of [stateDir2, path7.resolve(options.stateDir)]) {
      if (candidate === root || isInsideRoot(root, candidate)) {
        throw new ProjectError(
          "not_allowed",
          "The state directory must not be inside the project source directory."
        );
      }
    }
    const session = new _ProjectSession({ ...options, root, stateDir: stateDir2 });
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
    await fs6.mkdir(this.revisionDir, { recursive: true });
    await this.restoreLastSuccess();
    await this.refreshDerived();
    this.compile.mainFile = this.mainFile;
    this.compile.engine = this.config.engine;
    this.syncPdfState();
    if (this.watchEnabledOption) await this.startWatcher();
    this.initialized = true;
  }
  get projectBuildRoot() {
    return path7.join(this.projectStateDir, "build");
  }
  buildDirFor(mainFile, engine) {
    const key = sha256Hex(`${engine}|${mainFile}`).slice(0, 10);
    return path7.join(this.projectBuildRoot, key);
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
    this.index.beginReset();
    try {
      const { files } = await walkProjectFiles(this.rootReal);
      const entries = /* @__PURE__ */ new Map();
      const readVersions = /* @__PURE__ */ new Map();
      const scanFile = async (rel) => {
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
          this.updateDirty(rel);
        }
      }
      const keepDirty = /* @__PURE__ */ new Set();
      for (const rel of this.pendingChanges.keys()) keepDirty.add(rel);
      for (const rel of this.inFlightSaves.keys()) keepDirty.add(rel);
      this.index.reset(entries, keepDirty);
      for (const rel of [...this.changeVersions.keys()]) {
        if (!entries.has(rel) && !this.pendingChanges.has(rel)) this.changeVersions.delete(rel);
      }
    } finally {
      this.index.endReset();
    }
    if (this.pendingChanges.size > 0) {
      await this.processPendingChanges();
    } else {
      this.applyDerivedFromIndex();
    }
  }
  /**
   * Reads one allowed source path into bounded metadata. Returns null when the path no longer
   * exists or is not an allowed regular file inside the project root.
   */
  async readPathMetadata(rel) {
    if (!rel || isForbiddenRelativePath(rel) || isNestedRepositoryPath(this.rootReal, rel)) return null;
    const abs = path7.join(this.rootReal, ...rel.split("/"));
    let lstat3;
    try {
      lstat3 = await fs6.lstat(abs);
    } catch {
      return null;
    }
    if (lstat3.isSymbolicLink() || !lstat3.isFile()) return null;
    let real;
    try {
      real = await fs6.realpath(abs);
    } catch {
      return null;
    }
    if (!isInsideRoot(this.rootReal, real)) return null;
    const realRel = toPosix(path7.relative(this.rootReal, real));
    if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(this.rootReal, realRel)) return null;
    if (lstat3.size > MAX_EDITABLE_BYTES) return emptyFileMetadata();
    let buf;
    try {
      buf = await fs6.readFile(real);
    } catch {
      return emptyFileMetadata();
    }
    if (buf.length > MAX_EDITABLE_BYTES) return emptyFileMetadata();
    return buildFileMetadata(rel, buf, this.rootReal);
  }
  updateDirty(rel) {
    if (this.pendingChanges.has(rel) || (this.inFlightSaves.get(rel) ?? 0) > 0) {
      this.index.markDirty(rel);
    } else {
      this.index.clearDirty(rel);
    }
  }
  noteSourceChange(rel, buffer) {
    const version2 = ++this.changeCounter;
    this.changeVersions.set(rel, version2);
    this.pendingChanges.set(rel, buffer ? { version: version2, buffer } : { version: version2 });
    this.updateDirty(rel);
  }
  beginInFlightSave(rel) {
    this.inFlightSaves.set(rel, (this.inFlightSaves.get(rel) ?? 0) + 1);
    this.updateDirty(rel);
  }
  endInFlightSave(rel) {
    const remaining = (this.inFlightSaves.get(rel) ?? 0) - 1;
    if (remaining > 0) this.inFlightSaves.set(rel, remaining);
    else this.inFlightSaves.delete(rel);
    this.updateDirty(rel);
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
        if (metadata === null) this.index.deleteEntry(rel);
        else this.index.setEntry(rel, metadata);
        this.pendingChanges.delete(rel);
        this.updateDirty(rel);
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
      if (meta.mainScore !== null && meta.mainScore >= 0) {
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
    if (this.config.main && this.sourceFiles.includes(this.config.main)) {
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
    }
  }
  /** Returns allowed .tex paths whose CRLF-normalized UTF-8 source hash matches. */
  findTexCandidates(normalizedSha256) {
    return this.index.findTexCandidates(normalizedSha256);
  }
  // --------------------------------------------------------------- reading
  async readFile(relInput) {
    const resolved = await this.resolveProjectPath(relInput, { extensions: ALLOWED_SOURCE_EXTENSIONS });
    let buf;
    let stat4;
    try {
      buf = await fs6.readFile(resolved.abs);
      stat4 = await fs6.stat(resolved.abs);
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
      return await resolveAllowedProjectPath(this.rootReal, relInput, options);
    } catch (err) {
      if (err instanceof PathError) throw new ProjectError(err.code, err.message);
      throw err;
    }
  }
  // --------------------------------------------------------------- writing
  /**
   * Saves an edited source file. When `expectedHash` is supplied and the on-disk file has changed
   * (e.g. an agent edited it concurrently), a ConflictError carrying the disk content is raised
   * instead of silently overwriting newer work.
   */
  saveFile(relInput, content, expectedHash) {
    const save = this.saveChain.then(() => this.persistFile(relInput, content, expectedHash));
    this.saveChain = save.then(
      () => void 0,
      () => void 0
    );
    return save;
  }
  async persistFile(relInput, content, expectedHash) {
    if (this.closed) throw new ProjectError("bad_request", "Project session is closed.");
    if (typeof content !== "string") throw new ProjectError("bad_request", "content must be a string");
    const buffer = Buffer.from(content, "utf8");
    if (buffer.length > MAX_EDITABLE_BYTES) throw new ProjectError("too_large", "File is too large to save.");
    const resolved = await this.resolveProjectPath(relInput, {
      mustExist: true,
      forWrite: true,
      extensions: ALLOWED_SOURCE_EXTENSIONS
    });
    this.beginInFlightSave(resolved.rel);
    try {
      let diskBuf;
      let stat4;
      try {
        diskBuf = await fs6.readFile(resolved.abs);
        stat4 = await fs6.stat(resolved.abs);
      } catch {
        throw new ProjectError("not_found", "File not found.");
      }
      const diskHash = sha256Hex(diskBuf);
      if (typeof expectedHash === "string" && expectedHash.length > 0 && expectedHash !== diskHash) {
        throw new ConflictError(diskBuf.toString("utf8"), diskHash);
      }
      const hash = sha256Hex(buffer);
      if (hash === diskHash) {
        const current = await this.readFile(resolved.rel);
        return current;
      }
      const dir = path7.dirname(resolved.abs);
      const tmp = path7.join(
        dir,
        `.${path7.basename(resolved.abs)}.texpane-${process.pid}-${crypto3.randomBytes(4).toString("hex")}.tmp`
      );
      try {
        await fs6.writeFile(tmp, buffer, { mode: stat4.mode & 511 });
        await fs6.chmod(tmp, stat4.mode & 511);
        await fs6.rename(tmp, resolved.abs);
      } catch (err) {
        await fs6.rm(tmp, { force: true }).catch(() => void 0);
        throw new ProjectError("bad_request", `Save failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      const now = Date.now();
      this.knownHashes.set(resolved.rel, hash);
      this.noteSourceChange(resolved.rel, buffer);
      const event = { path: resolved.rel, hash, mtimeMs: now, origin: "save", at: now };
      this.emitter.emit("file-changed", event);
      await this.refreshPending();
      this.emitState();
      if (this.config.trusted && (this.config.compileMode === "on-save" || this.config.compileMode === "auto")) {
        this.enqueueCompile("save");
      }
      const after = await fs6.stat(resolved.abs);
      return { path: resolved.rel, content, hash, mtimeMs: after.mtimeMs, size: buffer.length };
    } finally {
      this.endInFlightSave(resolved.rel);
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
    const normalized = { ...patch };
    if (typeof patch.main === "string") {
      const resolved = await this.resolveProjectPath(patch.main, {
        mustExist: true,
        extensions: [".tex"]
      });
      normalized.main = resolved.rel;
    }
    let next;
    try {
      next = applyConfigPatch(this.config, normalized);
    } catch (err) {
      if (err instanceof PathError) throw new ProjectError(err.code, err.message);
      if (err instanceof ProjectError) throw err;
      throw new ProjectError("bad_request", err instanceof Error ? err.message : String(err));
    }
    const previous = this.config;
    await this.configStore.save(this.rootReal, next);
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
    const ignored = (candidate) => {
      const rel = toPosix(path7.relative(this.rootReal, candidate));
      if (!rel || rel === "" || rel.startsWith("..")) return false;
      const segments = rel.split("/");
      if (segments.some((s) => s.startsWith(".") || s === "node_modules")) return true;
      if (segments.some((s) => isForbiddenSegment(s))) return true;
      if (isNestedRepositoryPath(this.rootReal, rel)) return true;
      const base = segments[segments.length - 1] ?? "";
      if (isBuildArtifactName(base)) return true;
      let isDir;
      try {
        const stat4 = fsSync2.lstatSync(candidate);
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
    if (!absPath.startsWith(this.rootReal + path7.sep)) return;
    const rel = toPosix(path7.relative(this.rootReal, absPath));
    if (!rel || isForbiddenRelativePath(rel) || isNestedRepositoryPath(this.rootReal, rel)) return;
    if (isBuildArtifactName(path7.posix.basename(rel))) return;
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
      stat4 = await fs6.lstat(absPath);
      if (!stat4.isFile() || stat4.size > MAX_EDITABLE_BYTES) return;
      const real = await fs6.realpath(absPath);
      const canonicalRel = toPosix(path7.relative(this.rootReal, real));
      if (!isInsideRoot(this.rootReal, real) || isForbiddenRelativePath(canonicalRel) || isNestedRepositoryPath(this.rootReal, canonicalRel))
        return;
      buf = await fs6.readFile(real);
    } catch {
      return;
    }
    if (this.closed || buf.length > MAX_EDITABLE_BYTES) return;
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
    if (kind === "unlink") {
      this.initialAssets.delete(rel);
      this.knownAssetHashes.delete(rel);
      if (this.referencedAssets.has(rel)) this.scheduleExternalCompile();
      return;
    }
    if (!this.referencedAssets.has(rel)) return;
    let buf;
    try {
      const lstat3 = await fs6.lstat(absPath);
      if (lstat3.isSymbolicLink() || !lstat3.isFile()) return;
      const real = await fs6.realpath(absPath);
      if (!isInsideRoot(this.rootReal, real)) return;
      const realRel = toPosix(path7.relative(this.rootReal, real));
      if (isForbiddenRelativePath(realRel) || isNestedRepositoryPath(this.rootReal, realRel)) return;
      if (lstat3.size > 128 * 1024 * 1024) return;
      const before = this.initialAssets.get(rel);
      if (before && before.ino === lstat3.ino && before.size === lstat3.size && before.mtimeMs === lstat3.mtimeMs && before.ctimeMs === lstat3.ctimeMs)
        return;
      this.initialAssets.delete(rel);
      buf = await fs6.readFile(real);
    } catch {
      return;
    }
    if (this.closed) return;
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
    this.clearExternalCompileTimer();
    this.externalCompileTimer = setTimeout(() => {
      this.externalCompileTimer = null;
      if (this.closed) return;
      if (!this.config.trusted || this.config.compileMode === "manual") return;
      if (this.mainFile) this.enqueueCompile("external");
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
    if (!this.config.trusted) {
      throw new ProjectError(
        "untrusted",
        "Project is not trusted; enable compilation in the configuration first."
      );
    }
    if (!this.mainFile) {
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
    const mainFileAbs = path7.join(this.rootReal, ...mainFile.split("/"));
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
        const latexmkPath = await findExecutable("latexmk");
        if (!latexmkPath) {
          throw new Error("latexmk was not found; check the TeX Live installation and PATH.");
        }
        result = await runLatexmkCompile({
          projectRoot: this.rootReal,
          mainFileAbs,
          engine,
          buildDir,
          latexmkPath,
          signal: abort.signal,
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
    if (!success)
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
      mustExist: true,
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
      const resolved = await resolveToolReportedPath(this.rootReal, hit.input, { extensions: [".tex"] });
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
    const buildDir = this.mainFile ? this.buildDirFor(this.mainFile, this.config.engine) : path7.join(this.projectBuildRoot, "unresolved");
    let command;
    if (this.mainFile) {
      const mainAbs = path7.join(this.rootReal, ...this.mainFile.split("/"));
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
    if (!success) return null;
    return {
      rev: success.rev,
      mainFile: success.mainFile,
      engine: success.engine,
      builtAt: success.builtAt,
      hasSynctex: success.hasSynctex,
      stale: this.compile.pdfStale || success.mainFile !== this.mainFile || success.engine !== this.config.engine,
      url: `/api/pdf/${encodeURIComponent(success.rev)}`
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
      files: this.files,
      sourceFiles: [...this.sourceFiles],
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
    await Promise.all([this.saveChain, this.configChain, this.refreshChain]);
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

// plugin/src/worker.ts
var PENDING_GOTO_TTL_MS = 6e4;
var MAX_PENDING_GOTOS = 20;
var MAX_PDF_CHUNK_BYTES = MAX_REVISION_RANGE_BYTES;
var sessions = /* @__PURE__ */ new Map();
var sessionOpens = /* @__PURE__ */ new Map();
var sessionWorkspaceIds = /* @__PURE__ */ new Map();
var pendingGotos = /* @__PURE__ */ new Map();
var lastEditorPath = /* @__PURE__ */ new Map();
var editorLocations = /* @__PURE__ */ new Map();
var counters = /* @__PURE__ */ new WeakMap();
var workspaceRoots = /* @__PURE__ */ new Map();
var activeOrca = null;
function stateDir() {
  return process.env.TEXPANE_STATE_DIR || path8.join(os.homedir(), ".texpane");
}
function codedError(code, message) {
  return Object.assign(new Error(message), { code });
}
function readSelection(input) {
  if (input == null) return;
  const integer = (n) => {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1024 * 1024) {
      throw codedError("invalid_params", "Invalid selection statistics.");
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
  throw codedError("invalid_params", "Invalid compile origin.");
}
function requestedWorkspaceId(input) {
  if (!input || typeof input !== "object") return null;
  const value = input.workspaceId;
  if (value == null) return null;
  if (typeof value === "string" && value.trim().length > 0 && value.length <= 4096) return value;
  throw codedError("invalid_params", "Invalid workspace identifier.");
}
function localWorkspaceProblem(found) {
  if (found.hostId !== null && typeof found.hostId !== "string")
    return "The workspace host could not be identified.";
  const hostId = typeof found.hostId === "string" ? found.hostId : null;
  if (hostId !== null && hostId !== "local") {
    return `This workspace lives on a remote or runtime host (${hostId}). TeXPane can only access project folders on the machine running Orca; run bin/texpane on the project host and forward its loopback port over SSH.`;
  }
  const projectPath = typeof found.path === "string" ? found.path : "";
  if (!projectPath) return "This workspace has no accessible folder path.";
  if (projectPath.startsWith("\\\\") || projectPath.startsWith("//")) {
    return `The workspace path is not a local filesystem path (${projectPath}). TeXPane cannot access remote or WSL shared paths here; use a local workspace or the standalone TeXPane launcher instead.`;
  }
  if (!path8.isAbsolute(projectPath)) {
    return `The workspace path is not absolute (${projectPath}) and cannot be opened as a local project.`;
  }
  return null;
}
async function requireWorkspace(orca, requested) {
  let workspaceId = requested ?? null;
  if (!workspaceId) {
    let context;
    try {
      context = await orca.host.call("workspace.readContext");
    } catch {
      context = null;
    }
    if (context && typeof context.workspaceId === "string") workspaceId = context.workspaceId;
  }
  if (!workspaceId) {
    throw codedError("no_workspace", "No Orca workspace is focused. Open a project workspace first.");
  }
  let list;
  try {
    list = await orca.host.call("workspace.list");
  } catch (err) {
    throw codedError("workspace_unavailable", `Could not read the workspace list: ${errorText(err)}`);
  }
  const found = Array.isArray(list?.workspaces) ? list.workspaces.find((w) => w && w.id === workspaceId) : null;
  if (!found || typeof found.path !== "string") {
    throw codedError("no_workspace", "The current workspace folder could not be found.");
  }
  const problem = localWorkspaceProblem(found);
  if (problem) throw codedError("unsupported_host", problem);
  const ws = {
    workspaceId: found.id,
    root: await realpath2(found.path),
    name: typeof found.name === "string" ? found.name : path8.basename(found.path)
  };
  bindWorkspace(ws);
  return ws;
}
function bindWorkspace(ws) {
  const previous = workspaceRoots.get(ws.workspaceId);
  if (previous === ws.root) return;
  workspaceRoots.set(ws.workspaceId, ws.root);
  pendingGotos.delete(ws.workspaceId);
  lastEditorPath.delete(ws.workspaceId);
  editorLocations.delete(ws.workspaceId);
  for (const ids of sessionWorkspaceIds.values()) ids.delete(ws.workspaceId);
}
async function getSession(orca, requested) {
  const ws = await requireWorkspace(orca, requested);
  let session = sessions.get(ws.root);
  if (!session) {
    let opening = sessionOpens.get(ws.root);
    if (!opening) {
      opening = (async () => {
        try {
          const created = await ProjectSession.open({ root: ws.root, stateDir: stateDir() });
          sessions.set(ws.root, created);
          sessionWorkspaceIds.set(created, /* @__PURE__ */ new Set());
          created.on("state", (state) => {
            const pluginState = toPluginState(state);
            for (const id of sessionWorkspaceIds.get(created) ?? []) {
              if (workspaceRoots.get(id) !== state.projectRoot) continue;
              post("texpane.stateChanged", { workspaceId: id, state: pluginState });
            }
          });
          return created;
        } finally {
          if (sessionOpens.get(ws.root) === opening) sessionOpens.delete(ws.root);
        }
      })();
      sessionOpens.set(ws.root, opening);
    }
    session = await opening;
  }
  let ids = sessionWorkspaceIds.get(session);
  if (!ids) {
    ids = /* @__PURE__ */ new Set();
    sessionWorkspaceIds.set(session, ids);
  }
  for (const [other, otherIds] of sessionWorkspaceIds) {
    if (other !== session) otherIds.delete(ws.workspaceId);
  }
  ids.add(ws.workspaceId);
  return { ws, session };
}
function toPluginState(state) {
  const { logTail: _logTail, ...compile } = state.compile;
  return {
    projectRoot: state.projectRoot,
    projectName: state.projectName,
    trusted: state.trusted,
    config: { ...state.config },
    mainFiles: state.mainFiles.slice(0, 50).map((candidate) => ({ ...candidate })),
    mainFile: state.mainFile,
    mainSource: state.mainSource,
    outline: state.outline.slice(0, 400).map((item) => ({ ...item })),
    compile: {
      ...compile,
      diagnostics: state.compile.diagnostics.slice(0, 120).map((diagnostic) => ({ ...diagnostic })),
      lastSuccess: state.compile.lastSuccess ? { ...state.compile.lastSuccess } : null
    },
    pdf: state.pdf ? { ...state.pdf } : null,
    updatedAt: state.updatedAt,
    watchEnabled: state.watchEnabled,
    serverVersion: state.serverVersion
  };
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
function takePendingForPath(workspaceId, filePath) {
  if (filePath === null) return null;
  const list = prunePending(workspaceId);
  let index = list.findIndex((entry2) => entry2.target.file === filePath);
  if (index < 0) index = list.findIndex((entry2) => entry2.target.file === null);
  if (index < 0) return null;
  const [entry] = list.splice(index, 1);
  if (list.length === 0) pendingGotos.delete(workspaceId);
  else pendingGotos.set(workspaceId, list);
  return entry?.target ?? null;
}
async function resolveTargetFile(ws, raw) {
  if (raw === null || raw === void 0) return null;
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 1024) {
    throw codedError("invalid_params", "Invalid file path.");
  }
  let resolved;
  try {
    resolved = await resolveAllowedProjectPath(ws.root, raw);
  } catch (err) {
    const code = err instanceof PathError ? err.code : "invalid_path";
    throw codedError(code, `Cannot access the project file: ${errorText(err)}`);
  }
  if (!resolved.rel.toLowerCase().endsWith(".tex")) {
    throw codedError("not_allowed", "The custom editor can only open editable .tex source files.");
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
    throw codedError("stale_revision", "The PDF has been updated; locate again.");
  }
}
function activate(orca) {
  activeOrca = orca;
  orca.panels.handle("texpane.getState", async (input) => {
    const { ws, session } = await getSession(orca, requestedWorkspaceId(input));
    const state = { ...toPluginState(session.getState()), workspaceId: ws.workspaceId };
    const stored = editorLocations.get(ws.workspaceId);
    if (!stored || stored.root !== ws.root) return state;
    return { ...state, editorLocation: { file: stored.file, line: stored.line } };
  });
  orca.panels.handle("texpane.wordCount", async (input) => {
    const requested = requestedWorkspaceId(input);
    if (!requested || !["project", "file", "selection"].includes(input.scope)) {
      throw codedError("invalid_params", "Select a valid workspace and word count scope.");
    }
    const { ws, session } = await getSession(orca, requested);
    const active = editorLocations.get(ws.workspaceId);
    if (input.scope !== "project" && active?.root !== ws.root) {
      throw codedError("unbound_document", "Open a recognized source file in TeXPane first.");
    }
    if (input.scope === "selection") {
      if (!active?.selection) {
        if (active?.selectionTooLarge) {
          throw codedError(
            "selection_too_large",
            "The selection is too large to count. Select a smaller range or count the current file."
          );
        }
        throw codedError("no_selection", "Select some text in the source editor first.");
      }
      return { stats: active.selection, sections: [], notices: [] };
    }
    let counter = counters.get(session);
    if (!counter) {
      counter = new ProjectWordCounter(session);
      counters.set(session, counter);
    }
    return counter.count(input.scope === "file" ? active?.file : void 0, input.refresh === true);
  });
  orca.panels.handle("texpane.refresh", async (input) => {
    const { session } = await getSession(orca, requestedWorkspaceId(input));
    await session.refreshDerived();
    return toPluginState(session.getState());
  });
  orca.panels.handle("texpane.updateConfig", async (patch) => {
    const { session } = await getSession(orca, requestedWorkspaceId(patch));
    const { workspaceId: _ignored, ...configPatch } = patch ?? {};
    await session.updateConfig(configPatch);
    return toPluginState(session.getState());
  });
  orca.panels.handle("texpane.compile", async (input) => {
    const origin = compileOrigin(input);
    const { session } = await getSession(orca, requestedWorkspaceId(input));
    session.enqueueCompile(origin);
    return toPluginState(session.getState());
  });
  orca.panels.handle("texpane.stop", async (input) => {
    compileOrigin(input);
    const { session } = await getSession(orca, requestedWorkspaceId(input));
    session.stopCompile();
    return toPluginState(session.getState());
  });
  orca.panels.handle("texpane.reveal", async (input) => {
    const { ws } = await getSession(orca, requestedWorkspaceId(input));
    const file = await resolveTargetFile(ws, input?.file ?? null);
    const target = normalizeTarget({
      file,
      line: input?.line,
      column: input?.column ?? null
    });
    enqueuePending(ws.workspaceId, target);
    const current = lastEditorPath.get(ws.workspaceId) ?? null;
    let opened = false;
    let openError;
    if (file && current !== file) {
      try {
        await orca.host.call("editor.open", { workspaceId: ws.workspaceId, path: file });
        opened = true;
      } catch (err) {
        opened = false;
        openError = errorText(err);
      }
    }
    post("texpane.goto", { workspaceId: ws.workspaceId, target });
    return openError ? { ok: true, opened, workspaceId: ws.workspaceId, error: openError } : { ok: true, opened, workspaceId: ws.workspaceId };
  });
  orca.panels.handle("texpane.editorInit", async (input) => {
    const requested = requestedWorkspaceId(input);
    let ws;
    let session;
    try {
      ({ ws, session } = await getSession(orca, requested));
    } catch (err) {
      const code = err?.code ?? "workspace_unavailable";
      return {
        path: null,
        match: "unavailable",
        ambiguous: [],
        mainFile: null,
        workspace: null,
        workspaceId: requested,
        local: false,
        pendingGoto: null,
        error: errorText(err),
        code
      };
    }
    const fingerprint = input?.fingerprint;
    if (!isValidFingerprint(fingerprint)) {
      throw codedError("invalid_params", "The document fingerprint is invalid or exceeds the length limit.");
    }
    const matches = await identifyByFingerprint(session, fingerprint);
    const state = session.getState();
    editorLocations.delete(ws.workspaceId);
    if (matches.length > 1) {
      lastEditorPath.set(ws.workspaceId, null);
      return {
        path: null,
        match: "ambiguous",
        ambiguous: matches.slice(0, 20),
        mainFile: state.mainFile,
        workspace: ws.name,
        workspaceId: ws.workspaceId,
        local: true,
        pendingGoto: null,
        code: "ambiguous_document",
        error: `${matches.length} .tex files have identical content, so the edited file cannot be identified safely.`
      };
    }
    const filePath = matches[0] ?? null;
    lastEditorPath.set(ws.workspaceId, filePath);
    const pending = filePath ? takePendingForPath(ws.workspaceId, filePath) : null;
    return {
      path: filePath,
      match: filePath ? "unique" : "none",
      ambiguous: [],
      mainFile: state.mainFile,
      workspace: ws.name,
      workspaceId: ws.workspaceId,
      local: true,
      pendingGoto: pending
    };
  });
  orca.panels.handle("texpane.consumeGoto", async (input) => {
    let ws;
    try {
      ({ ws } = await getSession(orca, requestedWorkspaceId(input)));
    } catch {
      return null;
    }
    let filePath;
    if (typeof input?.path === "string") {
      try {
        filePath = await resolveTargetFile(ws, input.path);
      } catch {
        return null;
      }
    } else {
      filePath = lastEditorPath.get(ws.workspaceId) ?? null;
    }
    if (filePath !== null) return takePendingForPath(ws.workspaceId, filePath);
    const list = prunePending(ws.workspaceId);
    if (list.length === 0) return null;
    const entry = list.shift();
    if (list.length === 0) pendingGotos.delete(ws.workspaceId);
    else pendingGotos.set(ws.workspaceId, list);
    return entry?.target ?? null;
  });
  orca.panels.handle(
    "texpane.editorLocation",
    async (input) => {
      const requested = requestedWorkspaceId(input);
      if (!requested) throw codedError("invalid_params", "A workspace identifier is required.");
      const { line } = input;
      if (!Number.isSafeInteger(line) || line < 1) {
        throw codedError("invalid_params", "Invalid editor location.");
      }
      const ws = await requireWorkspace(orca, requested);
      const file = await resolveTargetFile(ws, input.file);
      if (!file) throw codedError("invalid_params", "A source file is required.");
      const location = { file, line };
      editorLocations.set(ws.workspaceId, {
        root: ws.root,
        ...location,
        selection: readSelection(input.selection),
        selectionTooLarge: input.selectionTooLarge === true
      });
      post("texpane.editorLocation", { workspaceId: ws.workspaceId, ...location });
      return { ok: true };
    }
  );
  orca.panels.handle("texpane.forwardSync", async (input) => {
    const { ws, session } = await getSession(orca, requestedWorkspaceId(input));
    const file = await resolveTargetFile(ws, input?.file ?? null);
    if (!file) throw codedError("invalid_params", "A .tex file is required to locate.");
    const line = input?.line;
    if (!Number.isInteger(line) || line < 1) {
      throw codedError("invalid_params", "Invalid line number.");
    }
    const column = typeof input?.column === "number" && Number.isFinite(input.column) ? Math.trunc(input.column) : 0;
    try {
      checkSyncRevision(session, input.rev);
      const hit = await session.forwardSync(file, line, column);
      checkSyncRevision(session, input.rev);
      return hit;
    } catch (err) {
      const code = err?.code ?? "sync_failed";
      throw codedError(code, errorText(err));
    }
  });
  orca.panels.handle("texpane.reverseSync", async (input) => {
    const { ws, session } = await getSession(orca, requestedWorkspaceId(input));
    const page = input?.page;
    const x = input?.x;
    const y = input?.y;
    if (!Number.isInteger(page) || page < 1) {
      throw codedError("invalid_params", "Invalid page number.");
    }
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw codedError("invalid_params", "Invalid PDF coordinates.");
    }
    let hit;
    try {
      checkSyncRevision(session, input.rev);
      hit = await session.reverseSync(page, x, y);
    } catch (err) {
      const code = err?.code ?? "sync_failed";
      throw codedError(code, errorText(err));
    }
    if (!hit) return { target: null, opened: false, workspaceId: ws.workspaceId };
    const file = await resolveTargetFile(ws, hit.file);
    if (!file) return { target: null, opened: false, workspaceId: ws.workspaceId };
    checkSyncRevision(session, input.rev);
    const target = normalizeTarget({ file, line: hit.line, column: hit.column });
    if (input.sourceFile === file) {
      takePendingForPath(ws.workspaceId, file);
      return { target, opened: false, workspaceId: ws.workspaceId };
    }
    enqueuePending(ws.workspaceId, target);
    const current = input.sourceFile ?? lastEditorPath.get(ws.workspaceId) ?? null;
    let opened = false;
    let openError;
    if (current !== file) {
      try {
        await orca.host.call("editor.open", { workspaceId: ws.workspaceId, path: file });
        opened = true;
      } catch (err) {
        opened = false;
        openError = errorText(err);
      }
    }
    post("texpane.goto", { workspaceId: ws.workspaceId, target });
    return openError ? { target, opened, workspaceId: ws.workspaceId, error: openError } : { target, opened, workspaceId: ws.workspaceId };
  });
  orca.panels.handle("texpane.pdfChunk", async (input) => {
    const { session } = await getSession(orca, requestedWorkspaceId(input));
    const rev = typeof input?.rev === "string" ? input.rev : "";
    if (!/^[a-z0-9][a-z0-9-]{3,63}$/.test(rev)) {
      throw codedError("invalid_params", "Invalid PDF revision identifier.");
    }
    const offset = input?.offset;
    const length = input?.length;
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw codedError("invalid_params", "Invalid PDF chunk offset.");
    }
    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_PDF_CHUNK_BYTES) {
      throw codedError("invalid_params", `PDF chunk length must be between 1 and ${MAX_PDF_CHUNK_BYTES} bytes.`);
    }
    const current = session.getPdfInfo();
    if (!current) throw codedError("no_pdf", "This project has no successfully compiled PDF yet.");
    if (current.rev !== rev) {
      throw codedError("stale_revision", "The PDF revision has changed; refresh the preview.");
    }
    const range = await session.readRevisionRange(rev, offset, length);
    if (!range) throw codedError("not_found", "That PDF revision does not exist or is incomplete.");
    return {
      rev,
      offset: range.offset,
      size: range.size,
      length: range.bytes.length,
      base64: range.bytes.toString("base64")
    };
  });
}
async function deactivate() {
  activeOrca = null;
  await Promise.allSettled(sessionOpens.values());
  const active = [...sessions.values()];
  sessions.clear();
  sessionOpens.clear();
  sessionWorkspaceIds.clear();
  pendingGotos.clear();
  lastEditorPath.clear();
  editorLocations.clear();
  workspaceRoots.clear();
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
