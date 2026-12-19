/**
 * Bounded document fingerprint shared by the Orca custom editor frame and its worker.
 * Only length, a SHA-256 digest and two short edge excerpts ever cross the host bridge;
 * full editor buffers are never sent as part of editor initialization.
 */

export interface DocumentFingerprint {
  /** Length in UTF-16 code units after CRLF normalization. */
  length: number;
  /** Lowercase hex SHA-256 of the normalized UTF-8 text. */
  hash: string;
  /** First FINGERPRINT_EDGE code units of the normalized text. */
  head: string;
  /** Last FINGERPRINT_EDGE code units of the normalized text. */
  tail: string;
}

export const FINGERPRINT_EDGE = 512;

export function normalizeEditorText(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/** Small dependency-free SHA-256 implementation (browser + Node) for UTF-8 text. */
export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLength = bytes.length * 8;
  const paddedLength = ((bytes.length + 9 + 63) >> 6) << 6;
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h[0]!,
      b = h[1]!,
      c = h[2]!,
      d = h[3]!,
      e = h[4]!,
      f = h[5]!,
      g = h[6]!,
      hh = h[7]!;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + hh) >>> 0;
  }
  let out = '';
  for (let i = 0; i < 8; i++) out += h[i]!.toString(16).padStart(8, '0');
  return out;
}

export function computeFingerprint(text: string): DocumentFingerprint {
  const normalized = normalizeEditorText(text);
  return {
    length: normalized.length,
    hash: sha256Hex(normalized),
    head: normalized.slice(0, FINGERPRINT_EDGE),
    tail: normalized.length > FINGERPRINT_EDGE ? normalized.slice(-FINGERPRINT_EDGE) : normalized
  };
}

export function isValidFingerprint(value: unknown): value is DocumentFingerprint {
  if (!value || typeof value !== 'object') return false;
  const fp = value as Record<string, unknown>;
  if (!Number.isSafeInteger(fp.length) || (fp.length as number) < 0 || (fp.length as number) > 128 * 1024 * 1024) {
    return false;
  }
  if (typeof fp.hash !== 'string' || !/^[0-9a-f]{64}$/.test(fp.hash)) return false;
  if (typeof fp.head !== 'string' || typeof fp.tail !== 'string') return false;
  if (fp.head.length > FINGERPRINT_EDGE || fp.tail.length > FINGERPRINT_EDGE) return false;
  return true;
}

/** Checks a normalized candidate text against a bounded fingerprint. */
export function candidateMatchesFingerprint(normalized: string, fp: DocumentFingerprint): boolean {
  if (normalized.length !== fp.length) return false;
  if (fp.head && normalized.slice(0, FINGERPRINT_EDGE) !== fp.head) return false;
  if (fp.tail && normalized.slice(-FINGERPRINT_EDGE) !== fp.tail) return false;
  return sha256Hex(normalized) === fp.hash;
}
