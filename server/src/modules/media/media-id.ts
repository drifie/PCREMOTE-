import { createHash } from 'node:crypto';

/** Ids are 32 lower-case hex characters. */
export const MEDIA_ID_PATTERN = '^[0-9a-f]{32}$';
const MEDIA_ID_RE = new RegExp(MEDIA_ID_PATTERN);

/**
 * Stable id for a media file: SHA-256 of the lower-cased normalized path (Windows paths are
 * case-insensitive), first 128 bits as hex. The same file keeps its id across refreshes and restarts.
 */
export function mediaId(path: string): string {
  return createHash('sha256').update(path.toLowerCase(), 'utf8').digest('hex').slice(0, 32);
}

export function isMediaId(value: unknown): value is string {
  return typeof value === 'string' && MEDIA_ID_RE.test(value);
}
