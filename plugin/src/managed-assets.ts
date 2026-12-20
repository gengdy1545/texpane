import { createHash } from 'node:crypto';

// Build-time strings injected by scripts/package-plugin.mjs from the checked-in launcher and
// the workspace service bundle built with the same options as scripts/build.mjs.
declare const TEXPANE_MANAGED_LAUNCHER_SOURCE: string | undefined;
declare const TEXPANE_MANAGED_LAUNCHER_SHA256: string | undefined;
declare const TEXPANE_MANAGED_SERVER_SOURCE: string | undefined;
declare const TEXPANE_MANAGED_SERVER_SHA256: string | undefined;

export interface ManagedAssets {
  readonly launcherSource: string;
  readonly payload: Buffer;
  readonly sha256: string;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;

function embeddedString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Managed remote ${name} asset is missing.`);
  }
  return value;
}

function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Returns the verified managed SSH launcher source, matching workspace service bytes and
 * the server payload SHA-256. The assets are embedded at plugin build time; a missing or
 * mismatched embedded value fails closed instead of launching unverified content.
 */
export function getManagedAssets(): ManagedAssets {
  const launcherSource = embeddedString(
    typeof TEXPANE_MANAGED_LAUNCHER_SOURCE === 'string' ? TEXPANE_MANAGED_LAUNCHER_SOURCE : undefined,
    'launcher'
  );
  const launcherSha256 = embeddedString(
    typeof TEXPANE_MANAGED_LAUNCHER_SHA256 === 'string' ? TEXPANE_MANAGED_LAUNCHER_SHA256 : undefined,
    'launcher digest'
  );
  const serverSource = embeddedString(
    typeof TEXPANE_MANAGED_SERVER_SOURCE === 'string' ? TEXPANE_MANAGED_SERVER_SOURCE : undefined,
    'server'
  );
  const serverSha256 = embeddedString(
    typeof TEXPANE_MANAGED_SERVER_SHA256 === 'string' ? TEXPANE_MANAGED_SERVER_SHA256 : undefined,
    'server digest'
  );
  if (!SHA256_HEX_RE.test(launcherSha256) || !SHA256_HEX_RE.test(serverSha256)) {
    throw new Error('Managed remote asset digest is invalid.');
  }
  if (launcherSource.includes('\0') || !launcherSource.includes('texpane-remote')) {
    throw new Error('Managed remote launcher asset is invalid.');
  }
  const launcherBytes = Buffer.from(launcherSource, 'utf8');
  if (sha256Hex(launcherBytes) !== launcherSha256) {
    throw new Error('Managed remote launcher asset failed its integrity check.');
  }
  const payload = Buffer.from(serverSource, 'utf8');
  if (payload.length === 0 || payload.length > MAX_PAYLOAD_BYTES) {
    throw new Error('Managed remote server asset is invalid.');
  }
  if (sha256Hex(payload) !== serverSha256) {
    throw new Error('Managed remote server asset failed its integrity check.');
  }
  return { launcherSource, payload, sha256: serverSha256 };
}
