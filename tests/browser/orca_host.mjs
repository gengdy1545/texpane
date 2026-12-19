// Simulated Orca host process for the TeXPane adapter browser test.
//
// Loads the shipped plugin worker (`plugin/dist/worker.mjs`), models the worker-side Orca
// API from tests/plugin/worker.test.ts (panels.handle/post, host.call), serves the shipped
// editor frame HTML+JS, and exposes the frame <-> worker bridge over loopback HTTP/SSE.
// The browser-side half of the simulated frame API lives in orca_frame_bridge.js.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const LIMIT_POST_BYTES = 256 * 1024;
const LIMIT_REQUEST_INPUT_BYTES = 64 * 1024;
const LIMIT_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 120000;
const NAME_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${arg}`);
    out[key] = value;
    i += 1;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
for (const required of ['worker', 'editor-dir', 'project-root', 'state-dir', 'workspace-id']) {
  if (!args[required]) throw new Error(`--${required} is required`);
}

const workerPath = path.resolve(args.worker);
const editorDir = path.resolve(args['editor-dir']);
const projectRoot = path.resolve(args['project-root']);
const stateDir = path.resolve(args['state-dir']);
const workspaceId = String(args['workspace-id']);
const workspaceHostId = args['workspace-host-id'] ? String(args['workspace-host-id']) : 'local';
const workspacePath = args['workspace-path'] ? String(args['workspace-path']) : projectRoot;
const workspaceName = args['workspace-name'] ? String(args['workspace-name']) : path.basename(projectRoot);
const workspaceKind = args['workspace-kind'] ? String(args['workspace-kind']) : 'folder';
const secondaryWorkspaceId = args['secondary-workspace-id'] ? String(args['secondary-workspace-id']) : null;
const secondaryWorkspaceHostId = args['secondary-workspace-host-id']
  ? String(args['secondary-workspace-host-id'])
  : workspaceHostId;
const secondaryWorkspacePath = args['secondary-workspace-path']
  ? String(args['secondary-workspace-path'])
  : workspacePath;
const secondaryWorkspaceName = args['secondary-workspace-name']
  ? String(args['secondary-workspace-name'])
  : workspaceName;
const secondaryWorkspaceKind = args['secondary-workspace-kind']
  ? String(args['secondary-workspace-kind'])
  : workspaceKind;
const unlistedWorkspaceId = args['unlisted-workspace-id'] ? String(args['unlisted-workspace-id']) : null;
process.env.TEXPANE_STATE_DIR = stateDir;
let refuseEditorOpen = false;
let focusedWorkspaceId = workspaceId;
let holdDocumentOpen = false;
let rpcDelay = null; // { name, ms, remaining }
const pendingDocumentOpens = [];
const inFlightRpc = [];

const handlers = new Map();
const trace = {
  handlers: [],
  rpc: [],
  posts: [],
  emitted: [],
  hostCalls: [],
  editorOpens: [],
  frameHostCalls: [],
  documents: { opens: [], changes: [], saves: [], replaces: [] },
  chunks: [],
  violations: [],
  limits: {
    maxPostBytes: 0,
    maxRequestBytes: 0,
    maxResponseBytes: 0,
    postLimitBytes: LIMIT_POST_BYTES,
    requestLimitBytes: LIMIT_REQUEST_INPUT_BYTES,
    responseLimitBytes: LIMIT_RESPONSE_BYTES
  }
};

let rpcSeq = 0;
let eventSeq = 0;
const sseClients = new Set();
const tabs = new Map();
const chunkStore = new Map(); // rev -> { size, buffers: Map<offset, Buffer> }
let deactivateWorker = null;
let activeOrca = null;
let server = null;

function now() {
  return Date.now();
}

function wireError(code, message) {
  return Object.assign(new Error(message), { code });
}

function recordViolation(kind, detail) {
  const entry = { kind, detail, at: now() };
  trace.violations.push(entry);
  console.error(`[orca-host] bridge violation ${kind}: ${JSON.stringify(detail)}`);
}

function summarizeProjectState(state) {
  if (!state || typeof state !== 'object') return state;
  const c = state.compile ?? {};
  return {
    trusted: state.trusted,
    mainFile: state.mainFile,
    config: state.config,
    compile: {
      status: c.status,
      running: c.running,
      queued: c.queued,
      errorSummary: c.errorSummary,
      diagnostics: Array.isArray(c.diagnostics) ? c.diagnostics.length : 0,
      pdfRev: c.pdfRev,
      pdfStale: c.pdfStale,
      lastSuccess: c.lastSuccess
    },
    pdf: state.pdf,
    outlineCount: Array.isArray(state.outline) ? state.outline.length : 0
  };
}

function redactManagedTokens(value) {
  const copy = { ...value };
  for (const key of ['targetToken', 'candidateToken', 'choiceToken']) {
    if (typeof copy[key] === 'string' && copy[key].length > 0) copy[key] = '[redacted]';
  }
  return copy;
}

function summarizeRpcInput(name, input) {
  // Never copy worker-scoped connection tokens or launch secrets into host traces or evidence.
  if (
    (name === 'texpane.managedDiscover' ||
      name === 'texpane.managedConnect' ||
      name === 'texpane.remoteDisconnect') &&
    input &&
    typeof input === 'object' &&
    !Array.isArray(input)
  ) {
    return redactManagedTokens(input);
  }
  let text;
  try {
    text = JSON.stringify(input);
  } catch {
    text = String(input);
  }
  if (text === undefined) text = 'null';
  if (text.length > 4000) {
    return { truncated: true, preview: text.slice(0, 4000) };
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function summarizeRpcOutput(name, output) {
  if (output === undefined) return null;
  if (
    (name === 'texpane.remoteStatus' ||
      name === 'texpane.managedConnect' ||
      name === 'texpane.remoteDisconnect') &&
    output &&
    typeof output === 'object' &&
    !Array.isArray(output)
  ) {
    return redactManagedTokens(output);
  }
  if (name === 'texpane.managedDiscover' && output && typeof output === 'object' && !Array.isArray(output)) {
    const copy = redactManagedTokens(output);
    if (Array.isArray(copy.choices)) {
      copy.choices = copy.choices.map(choice =>
        choice && typeof choice === 'object' && !Array.isArray(choice) ? redactManagedTokens(choice) : choice
      );
    }
    return copy;
  }
  if (name === 'texpane.pdfChunk') {
    const o = output ?? {};
    return {
      rev: o.rev,
      offset: o.offset,
      size: o.size,
      length: o.length,
      base64Chars: typeof o.base64 === 'string' ? o.base64.length : 0
    };
  }
  if (
    name === 'texpane.getState' ||
    name === 'texpane.refresh' ||
    name === 'texpane.updateConfig' ||
    name === 'texpane.compile' ||
    name === 'texpane.stop'
  ) {
    return summarizeProjectState(output);
  }
  let text;
  try {
    text = JSON.stringify(output);
  } catch {
    return String(output);
  }
  if (text === undefined) return null;
  if (text.length > 4000) return { truncated: true, preview: text.slice(0, 4000) };
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function broadcast(message) {
  const data = `data: ${JSON.stringify(message)}\n\n`;
  for (const client of sseClients) {
    try {
      client.res.write(data);
    } catch {
      sseClients.delete(client);
    }
  }
}

function mediaType(file) {
  const ext = path.extname(file).toLowerCase();
  switch (ext) {
    case '.html':
    case '.htm':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.png':
      return 'image/png';
    case '.svg':
      return 'image/svg+xml';
    case '.woff':
      return 'font/woff';
    case '.woff2':
      return 'font/woff2';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    default:
      return 'application/octet-stream';
  }
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 4 * LIMIT_RESPONSE_BYTES) throw wireError('too_large', 'request body too large');
    chunks.push(chunk);
  }
  if (total === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw wireError('invalid_params', 'request body is not JSON');
  }
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } });
}

// ---------------------------------------------------------------- worker host

function workspaceRows() {
  const rows = [
    {
      id: workspaceId,
      kind: workspaceKind,
      name: workspaceName,
      project: null,
      projectId: null,
      path: workspacePath,
      branch: null,
      hostId: workspaceHostId
    }
  ];
  if (secondaryWorkspaceId) {
    rows.push({
      id: secondaryWorkspaceId,
      kind: secondaryWorkspaceKind,
      name: secondaryWorkspaceName,
      project: null,
      projectId: null,
      path: secondaryWorkspacePath,
      branch: null,
      hostId: secondaryWorkspaceHostId
    });
  }
  return rows;
}

function workspaceContext() {
  if (unlistedWorkspaceId && focusedWorkspaceId === unlistedWorkspaceId) {
    return {
      workspaceId: unlistedWorkspaceId,
      branch: 'master',
      displayName: workspaceName,
      terminals: []
    };
  }
  const row = workspaceRows().find(entry => entry.id === focusedWorkspaceId) ?? workspaceRows()[0];
  return {
    workspaceId: row.id,
    branch: 'master',
    displayName: row.name,
    terminals: []
  };
}

function knownWorkspaceId(id) {
  return (
    workspaceRows().some(row => row.id === id) || (unlistedWorkspaceId !== null && id === unlistedWorkspaceId)
  );
}

async function workerHostCall(method, params) {
  trace.hostCalls.push({ method, params: params ?? null, at: now() });
  switch (method) {
    case 'statusBar.update':
      return { ok: true };
    case 'workspace.readContext':
      return workspaceContext();
    case 'workspace.list':
      return {
        workspaces: workspaceRows(),
        truncated: false
      };
    case 'editor.open': {
      const payload = params ?? {};
      if (!knownWorkspaceId(payload.workspaceId) || typeof payload.path !== 'string' || !payload.path) {
        throw wireError('invalid_params', 'invalid editor.open parameters');
      }
      const recorded = { workspaceId: payload.workspaceId, path: payload.path, at: now() };
      if (refuseEditorOpen) {
        trace.editorOpens.push({ ...recorded, refused: true });
        throw wireError('not_permitted', 'editor.open refused by the simulated host');
      }
      trace.editorOpens.push(recorded);
      broadcast({ type: 'host-event', event: 'editor.open', payload: recorded });
      return { opened: true };
    }
    default:
      throw wireError('unknown_method', `unexpected worker host call ${method}`);
  }
}

function captureChunk(output) {
  if (!output || typeof output !== 'object') return;
  const { rev, offset, size, length, base64 } = output;
  if (
    typeof rev !== 'string' ||
    !Number.isInteger(offset) ||
    !Number.isInteger(size) ||
    !Number.isInteger(length)
  ) {
    recordViolation('pdf_chunk_shape', { output: summarizeRpcOutput('texpane.pdfChunk', output) });
    return;
  }
  if (typeof base64 !== 'string') {
    recordViolation('pdf_chunk_shape', { rev, offset, size, length, base64: typeof base64 });
    return;
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length !== length) {
    recordViolation('pdf_chunk_length_mismatch', { rev, offset, declared: length, actual: bytes.length });
    return;
  }
  let entry = chunkStore.get(rev);
  if (!entry) {
    entry = { size, buffers: new Map() };
    chunkStore.set(rev, entry);
  }
  if (entry.size !== size) {
    recordViolation('pdf_chunk_size_mismatch', { rev, previous: entry.size, observed: size });
  }
  const existing = entry.buffers.get(offset);
  if (existing) {
    if (!existing.equals(bytes)) recordViolation('pdf_chunk_overlap_mismatch', { rev, offset });
    return;
  }
  entry.buffers.set(offset, bytes);
}

function assemblePdf(rev) {
  const entry = chunkStore.get(rev);
  if (!entry) return { error: 'no_chunks' };
  const offsets = [...entry.buffers.keys()].sort((a, b) => a - b);
  const parts = [];
  let cursor = 0;
  for (const offset of offsets) {
    const buf = entry.buffers.get(offset);
    if (offset > cursor) {
      return { error: 'gap', missingAt: cursor, nextOffset: offset, size: entry.size };
    }
    if (offset < cursor) {
      const overlap = cursor - offset;
      if (overlap >= buf.length) continue;
      if (!buf.subarray(0, overlap).equals(Buffer.concat(parts).subarray(offset, cursor))) {
        return { error: 'overlap_mismatch', offset, cursor, size: entry.size };
      }
      parts.push(buf.subarray(overlap));
      cursor += buf.length - overlap;
    } else {
      parts.push(buf);
      cursor += buf.length;
    }
  }
  if (cursor < entry.size) return { error: 'incomplete', coveredBytes: cursor, size: entry.size };
  const buffer = Buffer.concat(parts).subarray(0, entry.size);
  return { buffer, size: entry.size, coveredBytes: cursor };
}

function chunksSummary() {
  const byRev = {};
  for (const [rev, entry] of chunkStore.entries()) {
    const offsets = [...entry.buffers.keys()].sort((a, b) => a - b);
    const assembled = assemblePdf(rev);
    byRev[rev] = {
      size: entry.size,
      offsets,
      requests: trace.chunks.filter(c => c.rev === rev),
      coveredBytes: assembled.coveredBytes ?? 0,
      complete: Boolean(assembled.buffer),
      error: assembled.error ?? null,
      assembledBytes: assembled.buffer ? assembled.buffer.length : null
    };
  }
  return {
    byRev,
    events: trace.chunks
  };
}

async function handleRpc(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendError(res, 200, err?.code ?? 'invalid_params', String(err?.message ?? err));
    return;
  }
  const name = body.name;
  const input = body.input === undefined ? null : body.input;
  const panelId = typeof body.panelId === 'string' && body.panelId ? body.panelId : 'editor-frame';
  const requestedTimeout = body.timeoutMs;
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    recordViolation('rpc_name', { name });
    sendError(res, 200, 'invalid_params', 'invalid request name');
    return;
  }
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (requestedTimeout !== undefined) {
    if (!Number.isInteger(requestedTimeout) || requestedTimeout < 1 || requestedTimeout > MAX_TIMEOUT_MS) {
      sendError(res, 200, 'invalid_params', 'invalid timeoutMs');
      return;
    }
    timeoutMs = requestedTimeout;
  }
  let inputText;
  try {
    inputText = JSON.stringify(input);
  } catch {
    sendError(res, 200, 'invalid_params', 'input is not JSON');
    return;
  }
  if (inputText === undefined) inputText = 'null';
  const inputBytes = Buffer.byteLength(inputText, 'utf8');
  trace.limits.maxRequestBytes = Math.max(trace.limits.maxRequestBytes, inputBytes);
  if (inputBytes > LIMIT_REQUEST_INPUT_BYTES) {
    recordViolation('request_too_large', { name, inputBytes, limit: LIMIT_REQUEST_INPUT_BYTES });
    sendError(res, 200, 'too_large', 'request input exceeds 64 KiB budget');
    return;
  }

  const seq = ++rpcSeq;
  const startedAt = now();
  const handler = handlers.get(name);
  const entry = {
    seq,
    name,
    inputSummary: summarizeRpcInput(name, input),
    inputBytes,
    panelId,
    container: 'editor',
    at: startedAt
  };
  if (!handler) {
    const error = wireError('unknown_method', `no handler for ${name}`);
    trace.rpc.push({
      ...entry,
      ok: false,
      errorCode: error.code,
      errorMessage: error.message,
      outputBytes: 0,
      durationMs: now() - startedAt
    });
    sendError(res, 200, error.code, error.message);
    return;
  }

  let timer = null;
  inFlightRpc.push({
    seq,
    name,
    panelId,
    inputSummary: entry.inputSummary,
    at: startedAt
  });
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(wireError('timeout', `handler ${name} timed out`)), timeoutMs);
    });
    const handlerPromise = Promise.resolve().then(() =>
      handler(input, {
        panel:
          body.panel && typeof body.panel === 'object' && !Array.isArray(body.panel) ? body.panel : { id: panelId }
      })
    );
    const output = await Promise.race([handlerPromise, timeoutPromise]);
    if (timer) clearTimeout(timer);
    if (rpcDelay && rpcDelay.name === name && rpcDelay.remaining > 0) {
      rpcDelay.remaining -= 1;
      await new Promise(resolve => setTimeout(resolve, rpcDelay.ms));
    }
    let outputText;
    try {
      outputText = JSON.stringify(output === undefined ? null : output);
    } catch {
      throw wireError('invalid_output', 'handler output is not JSON serializable');
    }
    const outputBytes = Buffer.byteLength(outputText, 'utf8');
    trace.limits.maxResponseBytes = Math.max(trace.limits.maxResponseBytes, outputBytes);
    if (outputBytes > LIMIT_RESPONSE_BYTES) {
      recordViolation('response_too_large', { name, outputBytes, limit: LIMIT_RESPONSE_BYTES });
      trace.rpc.push({
        ...entry,
        ok: false,
        errorCode: 'too_large',
        errorMessage: 'response exceeds bridge message limit',
        outputBytes,
        durationMs: now() - startedAt
      });
      sendError(res, 200, 'too_large', 'response exceeds bridge message limit');
      return;
    }
    if (name === 'texpane.pdfChunk') {
      captureChunk(output);
      trace.chunks.push({
        rev: output?.rev,
        offset: output?.offset,
        requestedLength: input?.length,
        length: output?.length,
        size: output?.size,
        responseBytes: outputBytes,
        at: now()
      });
    }
    trace.rpc.push({
      ...entry,
      ok: true,
      outputSummary: summarizeRpcOutput(name, output),
      outputBytes,
      durationMs: now() - startedAt
    });
    sendJson(res, 200, { ok: true, output: output === undefined ? null : output });
  } catch (err) {
    if (timer) clearTimeout(timer);
    const code = typeof err?.code === 'string' ? err.code : 'handler_error';
    const message = String(err?.message ?? err);
    trace.rpc.push({
      ...entry,
      ok: false,
      errorCode: code,
      errorMessage: message,
      outputBytes: 0,
      durationMs: now() - startedAt
    });
    sendError(res, 200, code, message);
  } finally {
    const index = inFlightRpc.findIndex(entry => entry.seq === seq);
    if (index >= 0) inFlightRpc.splice(index, 1);
  }
}

// ---------------------------------------------------------------- frame host methods

async function handleFrameHostCall(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendError(res, 200, err?.code ?? 'invalid_params', String(err?.message ?? err));
    return;
  }
  const method = body.method;
  const params = body.params ?? {};
  const seq = trace.frameHostCalls.length + 1;
  trace.frameHostCalls.push({ seq, method, params, at: now() });
  try {
    if (typeof method !== 'string' || !NAME_RE.test(method)) {
      throw wireError('invalid_params', 'invalid host method');
    }
    let output;
    switch (method) {
      case 'workspace.readContext':
        output = workspaceContext();
        break;
      default:
        throw wireError('not_permitted', `host method ${method} is not available to this frame`);
    }
    sendJson(res, 200, { ok: true, output });
  } catch (err) {
    sendError(res, 200, typeof err?.code === 'string' ? err.code : 'host_error', String(err?.message ?? err));
  }
}

// ---------------------------------------------------------------- document session

function resolveTabPath(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.length > 1024) {
    throw wireError('invalid_params', 'invalid document path');
  }
  const abs = path.resolve(projectRoot, relPath);
  if (abs !== projectRoot && !abs.startsWith(projectRoot + path.sep)) {
    throw wireError('not_allowed', 'document path escapes the project root');
  }
  return { rel: path.relative(projectRoot, abs).split(path.sep).join('/'), abs };
}

function contentText(content, label) {
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object' && content.kind === 'text' && typeof content.text === 'string') {
    return content.text;
  }
  throw wireError('invalid_params', `${label} must be a text document content`);
}

function tabDocument(tab) {
  return {
    id: tab.tabId,
    path: tab.path,
    content: { kind: 'text', text: tab.hostText },
    readOnly: Boolean(tab.readOnly),
    version: tab.version
  };
}

function tabSummary(tab) {
  return {
    tabId: tab.tabId,
    path: tab.path,
    version: tab.version,
    readOnly: tab.readOnly,
    hostBytes: Buffer.byteLength(tab.hostText, 'utf8'),
    hostText: tab.hostText.length <= 4096 ? tab.hostText : tab.hostText.slice(0, 4096) + '…',
    openedAt: tab.openedAt,
    lastSavedAt: tab.lastSavedAt ?? null
  };
}

function releasePendingDocumentOpens() {
  for (const waiter of pendingDocumentOpens.splice(0, pendingDocumentOpens.length)) {
    try {
      waiter.release?.();
    } catch {
      /* ignore */
    }
  }
}

async function handleDocumentOpen(req, res) {
  const body = await readJsonBody(req);
  const tabId = typeof body.tabId === 'string' && body.tabId ? body.tabId : null;
  if (!tabId) {
    sendError(res, 200, 'invalid_params', 'tabId is required');
    return;
  }
  let waiter = null;
  if (holdDocumentOpen) {
    waiter = { tabId, path: typeof body.path === 'string' ? body.path : null, at: now() };
    pendingDocumentOpens.push(waiter);
    await new Promise(resolve => {
      waiter.release = resolve;
    });
  }
  try {
    let tab = tabs.get(tabId);
    if (!tab) {
      const { rel, abs } = resolveTabPath(body.path);
      let text;
      try {
        text = await fs.readFile(abs, 'utf8');
      } catch (err) {
        sendError(res, 200, 'not_found', `cannot read document ${rel}: ${err?.message ?? err}`);
        return;
      }
      tab = {
        tabId,
        path: rel,
        abs,
        hostText: text,
        diskText: text,
        readOnly: false,
        version: 1,
        openedAt: now(),
        lastSavedAt: null
      };
      tabs.set(tabId, tab);
      trace.documents.opens.push({
        tabId,
        path: rel,
        version: 1,
        bytes: Buffer.byteLength(text, 'utf8'),
        at: now()
      });
    }
    sendJson(res, 200, { ok: true, document: tabDocument(tab) });
  } finally {
    if (waiter) {
      const index = pendingDocumentOpens.indexOf(waiter);
      if (index >= 0) pendingDocumentOpens.splice(index, 1);
    }
  }
}

async function handleDocumentChange(req, res) {
  const body = await readJsonBody(req);
  const tab = tabs.get(body.tabId);
  if (!tab) {
    sendError(res, 200, 'not_found', 'document tab is not open');
    return;
  }
  let baseText;
  let mineText;
  try {
    baseText = contentText(body.base, 'base');
    mineText = contentText(body.value, 'value');
  } catch (err) {
    sendError(res, 200, err?.code ?? 'invalid_params', String(err?.message ?? err));
    return;
  }
  const changeAt = now();
  if (tab.hostText !== baseText) {
    trace.documents.changes.push({
      tabId: tab.tabId,
      path: tab.path,
      status: 'conflict',
      baseBytes: Buffer.byteLength(baseText, 'utf8'),
      mineBytes: Buffer.byteLength(mineText, 'utf8'),
      at: changeAt
    });
    sendJson(res, 200, {
      ok: true,
      status: 'conflict',
      base: { kind: 'text', text: baseText },
      outside: { kind: 'text', text: tab.hostText },
      version: tab.version
    });
    return;
  }
  if (tab.hostText !== mineText) {
    tab.hostText = mineText;
    tab.version += 1;
  }
  trace.documents.changes.push({
    tabId: tab.tabId,
    path: tab.path,
    status: 'accepted',
    baseBytes: Buffer.byteLength(baseText, 'utf8'),
    mineBytes: Buffer.byteLength(mineText, 'utf8'),
    version: tab.version,
    at: changeAt
  });
  sendJson(res, 200, { ok: true, status: 'accepted', document: tabDocument(tab) });
}

async function handleDocumentSave(req, res) {
  const body = await readJsonBody(req);
  const tab = tabs.get(body.tabId);
  if (!tab) {
    sendError(res, 200, 'not_found', 'document tab is not open');
    return;
  }
  try {
    let mode = 0o644;
    try {
      const stat = await fs.stat(tab.abs);
      mode = stat.mode & 0o777;
    } catch {
      /* new file */
    }
    const tmp = path.join(
      path.dirname(tab.abs),
      `.${path.basename(tab.abs)}.orca-save-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`
    );
    try {
      await fs.writeFile(tmp, tab.hostText, { encoding: 'utf8', mode });
      await fs.chmod(tmp, mode);
      await fs.rename(tmp, tab.abs);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw wireError('save_failed', `save failed: ${err?.message ?? err}`);
    }
    tab.diskText = tab.hostText;
    tab.lastSavedAt = now();
    const hash = crypto.createHash('sha256').update(Buffer.from(tab.hostText, 'utf8')).digest('hex');
    trace.documents.saves.push({
      tabId: tab.tabId,
      path: tab.path,
      bytes: Buffer.byteLength(tab.hostText, 'utf8'),
      sha256: hash,
      version: tab.version,
      at: tab.lastSavedAt
    });
    sendJson(res, 200, { ok: true, document: tabDocument(tab), bytes: trace.documents.saves.at(-1).bytes });
  } catch (err) {
    sendError(res, 200, err?.code ?? 'save_failed', String(err?.message ?? err));
  }
}

async function handleDocumentReplace(req, res) {
  const body = await readJsonBody(req);
  const tab = tabs.get(body.tabId);
  if (!tab) {
    sendError(res, 200, 'not_found', 'document tab is not open');
    return;
  }
  if (typeof body.text !== 'string') {
    sendError(res, 200, 'invalid_params', 'text is required');
    return;
  }
  tab.hostText = body.text;
  tab.version += 1;
  trace.documents.replaces.push({
    tabId: tab.tabId,
    path: tab.path,
    bytes: Buffer.byteLength(body.text, 'utf8'),
    version: tab.version,
    at: now()
  });
  const document = tabDocument(tab);
  broadcast({ type: 'document', tabId: tab.tabId, document });
  sendJson(res, 200, { ok: true, document });
}

// ---------------------------------------------------------------- panels.post implementation

function summarizePostedPayload(event, payload) {
  if (event === 'texpane.stateChanged' && payload && typeof payload === 'object') {
    return {
      workspaceId: payload.workspaceId,
      state: summarizeProjectState(payload.state)
    };
  }
  let text;
  try {
    text = JSON.stringify(payload);
  } catch {
    return String(payload);
  }
  if (text === undefined) return null;
  if (text.length > 4000) return { truncated: true, preview: text.slice(0, 4000) };
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function workerPost(event, payload) {
  let serialized;
  try {
    serialized = JSON.stringify(payload);
  } catch (err) {
    recordViolation('post_not_json', { event, message: String(err?.message ?? err) });
    throw wireError('invalid_params', 'post payload is not JSON serializable');
  }
  if (serialized === undefined) serialized = 'null';
  const bytes = Buffer.byteLength(serialized, 'utf8');
  trace.limits.maxPostBytes = Math.max(trace.limits.maxPostBytes, bytes);
  const nameOk = typeof event === 'string' && NAME_RE.test(event);
  if (!nameOk) {
    recordViolation('post_event_name', { event, bytes });
    throw wireError('invalid_params', 'invalid post event name');
  }
  if (bytes > LIMIT_POST_BYTES) {
    trace.posts.push({
      seq: ++eventSeq,
      event,
      bytes,
      accepted: false,
      at: now()
    });
    recordViolation('post_too_large', { event, bytes, limit: LIMIT_POST_BYTES });
    throw wireError('too_large', 'worker post payload exceeds 256 KiB');
  }
  const seq = ++eventSeq;
  trace.posts.push({
    seq,
    event,
    bytes,
    accepted: true,
    payloadSummary: summarizePostedPayload(event, payload),
    at: now()
  });
  broadcast({ type: 'plugin-event', event, payload });
  return Promise.resolve();
}

function buildWorkerOrca() {
  const listeners = new Map();
  return {
    events: {
      on(name, handler) {
        listeners.set(name, handler);
        return { dispose: () => listeners.delete(name) };
      },
      focus() {
        listeners.get('workspace.changed')?.({ context: workspaceContext() });
      }
    },
    host: {
      call: async (method, params) => workerHostCall(method, params)
    },
    panels: {
      handle: (name, handler) => {
        if (typeof name !== 'string' || !NAME_RE.test(name)) {
          recordViolation('handler_name', { name });
          throw wireError('invalid_params', 'invalid handler name');
        }
        if (typeof handler !== 'function') throw wireError('invalid_params', 'handler must be a function');
        handlers.set(name, handler);
        trace.handlers = [...handlers.keys()];
      },
      post: (event, payload) => workerPost(event, payload)
    },
    log: message => console.error(`[worker] ${String(message)}`)
  };
}

// ---------------------------------------------------------------- test control

async function handleControl(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendError(res, 200, err?.code ?? 'invalid_params', String(err?.message ?? err));
    return;
  }
  if (typeof body.refuseEditorOpen === 'boolean') refuseEditorOpen = body.refuseEditorOpen;
  if (typeof body.holdDocumentOpen === 'boolean') {
    holdDocumentOpen = body.holdDocumentOpen;
    if (!holdDocumentOpen) releasePendingDocumentOpens();
  }
  if (typeof body.focusedWorkspaceId === 'string') {
    if (!knownWorkspaceId(body.focusedWorkspaceId)) {
      sendError(res, 200, 'invalid_params', 'unknown focused workspace');
      return;
    }
    focusedWorkspaceId = body.focusedWorkspaceId;
    activeOrca.events.focus();
  }
  if (body.delayRpc === null) {
    rpcDelay = null;
  } else if (body.delayRpc !== undefined) {
    const { name, ms, count } = body.delayRpc && typeof body.delayRpc === 'object' ? body.delayRpc : {};
    const remaining = count === undefined ? 1 : count;
    if (
      typeof name !== 'string' ||
      !NAME_RE.test(name) ||
      typeof ms !== 'number' ||
      !Number.isFinite(ms) ||
      ms < 0 ||
      ms > 30000 ||
      !Number.isInteger(remaining) ||
      remaining < 1 ||
      remaining > 20
    ) {
      sendError(res, 200, 'invalid_params', 'invalid delayRpc');
      return;
    }
    rpcDelay = { name, ms: Math.trunc(ms), remaining };
  }
  if (body.emit !== undefined) {
    const { event, payload } = body.emit && typeof body.emit === 'object' ? body.emit : {};
    if (typeof event !== 'string' || !NAME_RE.test(event)) {
      sendError(res, 200, 'invalid_params', 'invalid emitted event');
      return;
    }
    trace.emitted.push({ event, payloadSummary: summarizePostedPayload(event, payload), at: now() });
    broadcast({ type: 'plugin-event', event, payload });
  }
  sendJson(res, 200, {
    ok: true,
    refuseEditorOpen,
    focusedWorkspaceId,
    holdDocumentOpen,
    rpcDelay: rpcDelay ? { ...rpcDelay } : null
  });
}

// ---------------------------------------------------------------- HTTP server

async function handleRequest(req, res) {
  const method = req.method ?? 'GET';
  let url;
  try {
    url = new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    sendError(res, 400, 'invalid_params', 'bad url');
    return;
  }
  const pathname = url.pathname;

  if (method === 'POST' && pathname === '/__orca/rpc') return handleRpc(req, res);
  if (method === 'POST' && pathname === '/__orca/host') return handleFrameHostCall(req, res);
  if (method === 'POST' && pathname === '/__orca/document/open') return handleDocumentOpen(req, res);
  if (method === 'POST' && pathname === '/__orca/document/change') return handleDocumentChange(req, res);
  if (method === 'POST' && pathname === '/__orca/document/save') return handleDocumentSave(req, res);
  if (method === 'POST' && pathname === '/__orca/document/replace') return handleDocumentReplace(req, res);
  if (method === 'POST' && pathname === '/__orca/control') return handleControl(req, res);

  if (method === 'GET' && pathname === '/__orca/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no'
    });
    res.write(': connected\n\n');
    const client = { res, tabId: url.searchParams.get('tabId') || null };
    sseClients.add(client);
    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        /* cleaned up on close */
      }
    }, 15000);
    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(client);
    });
    res.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(client);
    });
    return;
  }

  if (method === 'GET' && pathname === '/__orca/state') {
    sendJson(res, 200, {
      handlers: [...handlers.keys()].sort(),
      workspaceId,
      workspace: {
        id: workspaceId,
        hostId: workspaceHostId,
        path: workspacePath,
        name: workspaceName,
        kind: workspaceKind
      },
      workspaces: workspaceRows(),
      focusedWorkspaceId,
      unlistedWorkspaceId,
      refuseEditorOpen,
      holdDocumentOpen,
      pendingDocumentOpens: pendingDocumentOpens.map(waiter => ({
        tabId: waiter.tabId,
        path: waiter.path,
        at: waiter.at
      })),
      inFlightRpc: inFlightRpc.map(entry => ({ ...entry })),
      rpcDelay: rpcDelay ? { ...rpcDelay } : null,
      projectRoot,
      stateDir,
      limits: trace.limits,
      violations: trace.violations,
      rpc: trace.rpc,
      posts: trace.posts,
      emitted: trace.emitted,
      hostCalls: trace.hostCalls,
      editorOpens: trace.editorOpens,
      frameHostCalls: trace.frameHostCalls,
      documents: {
        opens: trace.documents.opens,
        changes: trace.documents.changes,
        saves: trace.documents.saves,
        replaces: trace.documents.replaces,
        tabs: [...tabs.values()].map(tabSummary)
      },
      chunks: chunksSummary()
    });
    return;
  }

  if (method === 'GET' && pathname === '/__orca/assembled-pdf') {
    const rev = url.searchParams.get('rev') || '';
    if (!/^[a-z0-9][a-z0-9-]{3,63}$/.test(rev)) {
      sendError(res, 400, 'invalid_params', 'invalid rev');
      return;
    }
    const assembled = assemblePdf(rev);
    if (!assembled.buffer) {
      sendJson(res, 409, {
        error: assembled.error,
        coveredBytes: assembled.coveredBytes ?? 0,
        size: assembled.size ?? null
      });
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/pdf',
      'cache-control': 'no-store',
      'content-length': assembled.buffer.length
    });
    res.end(assembled.buffer);
    return;
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    sendError(res, 405, 'invalid_params', 'method not allowed');
    return;
  }

  let pathnameDecoded;
  try {
    pathnameDecoded = decodeURIComponent(pathname);
  } catch {
    sendError(res, 400, 'invalid_params', 'bad path encoding');
    return;
  }
  const relPath = pathnameDecoded === '/' ? 'index.html' : pathnameDecoded.replace(/^\/+/, '');
  const base = path.resolve(editorDir);
  const target = path.resolve(base, relPath);
  if (target !== base && !target.startsWith(base + path.sep)) {
    sendError(res, 403, 'not_allowed', 'path escapes editor dir');
    return;
  }
  let data;
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error('not a file');
    data = await fs.readFile(target);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end('not found');
    return;
  }
  res.writeHead(200, {
    'content-type': mediaType(target),
    'cache-control': 'no-store',
    'content-length': data.length
  });
  res.end(method === 'HEAD' ? undefined : data);
}

// ---------------------------------------------------------------- startup

async function main() {
  if (!(await fs.stat(workerPath)).isFile()) throw new Error(`worker not found: ${workerPath}`);
  if (!(await fs.stat(editorDir)).isDirectory()) throw new Error(`editor dir not found: ${editorDir}`);
  if (!(await fs.stat(projectRoot)).isDirectory()) throw new Error(`project root not found: ${projectRoot}`);
  await fs.mkdir(stateDir, { recursive: true });

  const workerModule = await import(pathToFileURL(workerPath).href);
  const activate = workerModule.default;
  if (typeof activate !== 'function') throw new Error('worker module has no default activate export');
  if (typeof workerModule.deactivate === 'function') deactivateWorker = workerModule.deactivate;
  activeOrca = buildWorkerOrca();
  await activate(activeOrca);
  activeOrca.events.focus();

  server = http.createServer((req, res) => {
    Promise.resolve(handleRequest(req, res)).catch(err => {
      console.error('[orca-host] request failed:', err);
      if (!res.headersSent) sendError(res, 500, 'internal_error', String(err?.message ?? err));
      else
        try {
          res.end();
        } catch {
          /* ignore */
        }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('failed to bind loopback server');
  const url = `http://127.0.0.1:${address.port}`;
  process.stdout.write(
    JSON.stringify({
      ready: true,
      url,
      port: address.port,
      pid: process.pid,
      handlers: [...handlers.keys()].sort()
    }) + '\n'
  );
}

async function shutdown(signal) {
  try {
    for (const client of sseClients) {
      try {
        client.res.end();
      } catch {
        /* ignore */
      }
    }
    sseClients.clear();
    if (server) {
      server.close();
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    }
    if (deactivateWorker) await deactivateWorker();
  } catch (err) {
    console.error(`[orca-host] shutdown error (${signal}):`, err);
  } finally {
    process.exit(0);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('uncaughtException', err => {
  console.error('[orca-host] uncaught exception:', err);
});
process.on('unhandledRejection', err => {
  console.error('[orca-host] unhandled rejection:', err);
});

main().catch(err => {
  console.error('[orca-host] fatal:', err);
  process.exit(1);
});
