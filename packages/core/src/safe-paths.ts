export const MAX_SEGMENT_BYTES = 255;
export const MAX_RELATIVE_PATH_LENGTH = 1024;
export const MAX_RELATIVE_PATH_DEPTH = 64;

/** A single canonical, bounded path segment that can be offered in workspace lists. */
export function isSafePathSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment === '..') return false;
  if (segment.includes('/') || segment.includes('\\')) return false;
  for (let i = 0; i < segment.length; i++) {
    const code = segment.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return Buffer.byteLength(segment, 'utf8') <= MAX_SEGMENT_BYTES;
}

/** True for normalized, bounded POSIX relative paths without control characters. */
export function isSafeRelativePath(rel: string): boolean {
  if (!rel || rel.length > MAX_RELATIVE_PATH_LENGTH) return false;
  const segments = rel.split('/');
  if (segments.length > MAX_RELATIVE_PATH_DEPTH) return false;
  return segments.every(isSafePathSegment);
}
