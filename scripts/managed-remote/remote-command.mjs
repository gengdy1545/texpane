import { createHash } from 'node:crypto';

/**
 * Bundle-safe production helpers for the managed remote launch.
 *
 * This module uses only in-memory values and node:crypto so the plugin can bundle it into
 * worker.mjs without file-system access, module-relative path lookups or external tooling at
 * runtime. The trusted launcher source and server payload bytes are embedded at build time and
 * passed in memory.
 */

export const DEFAULT_STARTUP_TIMEOUT_SECONDS = 15;
export const MAX_STARTUP_TIMEOUT_SECONDS = 120;
export const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;
export const REMOTE_LAUNCHER_PROGRAM = 'texpane-remote';

const SHA256_RE = /^[0-9a-f]{64}$/;
const MAX_PATH_LENGTH = 4096;

export class ManagedRemoteError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ManagedRemoteError';
    this.code = code;
  }
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function toPayloadBuffer(serverJs) {
  if (Buffer.isBuffer(serverJs)) return serverJs;
  if (serverJs instanceof Uint8Array) return Buffer.from(serverJs);
  throw new ManagedRemoteError('invalid_arguments', 'Server payload must be a Buffer or Uint8Array.');
}

function hasControlBreak(value) {
  return value.includes('\n') || value.includes('\r');
}

function validateProjectPath(project) {
  if (typeof project !== 'string' || project.length === 0) {
    throw new ManagedRemoteError('invalid_arguments', 'Project path is required.');
  }
  if (project.length > MAX_PATH_LENGTH || project.includes('\0') || hasControlBreak(project)) {
    throw new ManagedRemoteError('invalid_arguments', 'Project path is invalid.');
  }
  if (!project.startsWith('/')) {
    throw new ManagedRemoteError('invalid_arguments', 'Project path must be absolute.');
  }
  return project;
}

function validateNodePath(nodePath) {
  if (typeof nodePath !== 'string') {
    throw new ManagedRemoteError('invalid_arguments', 'Node path must be a string.');
  }
  if (nodePath.length === 0) return nodePath;
  if (nodePath.length > MAX_PATH_LENGTH || nodePath.includes('\0') || hasControlBreak(nodePath)) {
    throw new ManagedRemoteError('invalid_arguments', 'Node path is invalid.');
  }
  if (!nodePath.startsWith('/')) {
    throw new ManagedRemoteError('invalid_arguments', 'Node path must be absolute.');
  }
  return nodePath;
}

function validatePayload(sha256, length) {
  if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
    throw new ManagedRemoteError('invalid_arguments', 'Payload SHA-256 must be 64 lowercase hex characters.');
  }
  if (!Number.isInteger(length) || length < 1 || length > MAX_PAYLOAD_BYTES) {
    throw new ManagedRemoteError('invalid_arguments', 'Payload length is out of range.');
  }
}

function validateStartupTimeout(seconds) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_STARTUP_TIMEOUT_SECONDS) {
    throw new ManagedRemoteError(
      'invalid_arguments',
      `Startup timeout must be an integer from 1 to ${MAX_STARTUP_TIMEOUT_SECONDS} seconds.`
    );
  }
  return seconds;
}

export function shellQuote(value) {
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new ManagedRemoteError('invalid_arguments', 'Shell arguments must be strings without NUL bytes.');
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function encodeLaunchHeader({ sha256, length }) {
  validatePayload(sha256, length);
  const lengthHex = length.toString(16).padStart(16, '0');
  if (lengthHex.length !== 16) {
    throw new ManagedRemoteError('invalid_arguments', 'Payload length does not fit the launch header.');
  }
  const header = Buffer.from(`${lengthHex}\n${sha256}\n`, 'ascii');
  if (header.length !== 82) {
    throw new ManagedRemoteError('invalid_arguments', 'Launch header has an unexpected size.');
  }
  return header;
}

export function encodeLaunchInput(payload, options = {}) {
  const bytes = toPayloadBuffer(payload);
  if (bytes.length === 0) {
    throw new ManagedRemoteError('invalid_arguments', 'Payload must be non-empty.');
  }
  if (bytes.length > MAX_PAYLOAD_BYTES) {
    throw new ManagedRemoteError('invalid_arguments', 'Payload is too large.');
  }
  const sha256 = options.sha256 ?? sha256Hex(bytes);
  const length = options.length ?? bytes.length;
  if (length !== bytes.length) {
    throw new ManagedRemoteError('invalid_arguments', 'Payload length does not match the payload bytes.');
  }
  validatePayload(sha256, length);
  if (sha256 !== sha256Hex(bytes)) {
    throw new ManagedRemoteError('invalid_arguments', 'Payload SHA-256 does not match the payload bytes.');
  }
  return Buffer.concat([encodeLaunchHeader({ sha256, length }), bytes]);
}

export function buildRemoteCommand(options = {}) {
  const {
    launcherSource,
    project,
    payloadSha256,
    payloadLength,
    nodePath = '',
    startupTimeoutSeconds = DEFAULT_STARTUP_TIMEOUT_SECONDS
  } = options;
  if (typeof launcherSource !== 'string' || launcherSource.trim().length === 0) {
    throw new ManagedRemoteError('invalid_arguments', 'Launcher source is required.');
  }
  if (launcherSource.includes('\0')) {
    throw new ManagedRemoteError('invalid_arguments', 'Launcher source must not contain NUL bytes.');
  }
  validateProjectPath(project);
  validatePayload(payloadSha256, payloadLength);
  validateNodePath(nodePath);
  validateStartupTimeout(startupTimeoutSeconds);
  return [
    'sh',
    '-c',
    shellQuote(launcherSource),
    REMOTE_LAUNCHER_PROGRAM,
    shellQuote(project),
    shellQuote(payloadSha256),
    shellQuote(String(payloadLength)),
    shellQuote(nodePath),
    shellQuote(String(startupTimeoutSeconds))
  ].join(' ');
}

/**
 * Production launch plan constructor. Consumes the trusted in-memory launcher source and server
 * JavaScript bytes plus the expected digest embedded at build time. Returns `{ command, stdin }`
 * for ManagedSshLaunchSpec.launch; the framed stdin stream stays open for the session lifetime.
 */
export function createManagedRemoteLaunchPlan(options = {}) {
  const {
    launcherSource,
    serverJs,
    expectedSha256,
    project,
    nodePath = '',
    startupTimeoutSeconds = DEFAULT_STARTUP_TIMEOUT_SECONDS
  } = options ?? {};
  if (typeof launcherSource !== 'string' || launcherSource.trim().length === 0) {
    throw new ManagedRemoteError('invalid_arguments', 'Launcher source is required.');
  }
  if (launcherSource.includes('\0')) {
    throw new ManagedRemoteError('invalid_arguments', 'Launcher source must not contain NUL bytes.');
  }
  if (typeof expectedSha256 !== 'string' || !SHA256_RE.test(expectedSha256)) {
    throw new ManagedRemoteError(
      'invalid_arguments',
      'Expected server payload SHA-256 must be 64 lowercase hex characters.'
    );
  }
  const payload = toPayloadBuffer(serverJs);
  if (payload.length === 0 || payload.length > MAX_PAYLOAD_BYTES) {
    throw new ManagedRemoteError('invalid_arguments', 'Server payload is empty or too large.');
  }
  const sha256 = sha256Hex(payload);
  if (sha256 !== expectedSha256) {
    throw new ManagedRemoteError(
      'payload_hash_mismatch',
      'Server payload SHA-256 does not match the expected digest.'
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
