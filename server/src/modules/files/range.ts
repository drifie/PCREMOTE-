/**
 * HTTP Range / conditional-request helpers for downloads (RFC 9110 §13–14).
 * Pure functions — no I/O — so they are easy to test and reuse (Media playback).
 */

export type RangeResult =
  /** No (usable) Range header: send the whole file with 200. */
  | { kind: 'full' }
  /** One satisfiable range: send bytes start..end (inclusive) with 206. */
  | { kind: 'partial'; start: number; end: number }
  /** A valid range that lies outside the file: 416 with `Content-Range: bytes *\/size`. */
  | { kind: 'unsatisfiable' };

const FULL: RangeResult = { kind: 'full' };
const UNSATISFIABLE: RangeResult = { kind: 'unsatisfiable' };

/** Longest Range header we look at; anything longer is ignored (served as a full 200). */
const MAX_RANGE_HEADER = 1024;

/**
 * Parses a Range header for a file of `size` bytes.
 *  - "bytes=0-99", "bytes=100-" and suffix "bytes=-500" are supported.
 *  - Missing, malformed, non-"bytes" or multi-range headers are ignored → full 200 (allowed by RFC 9110;
 *    we don't do multipart/byteranges responses — iOS players only ever ask for one range).
 *  - A start beyond the end, a zero-length suffix, or any range on an empty file → unsatisfiable (416).
 *  - An end beyond the file is clamped to the last byte.
 */
export function parseRange(header: string | undefined, size: number): RangeResult {
  if (header === undefined || header.length === 0 || header.length > MAX_RANGE_HEADER) return FULL;
  const m = /^\s*bytes\s*=\s*(.*)$/i.exec(header);
  if (!m) return FULL;
  const specs = m[1]!.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  if (specs.length !== 1) return FULL;
  const spec = /^(\d*)\s*-\s*(\d*)$/.exec(specs[0]!);
  if (!spec) return FULL;
  const [, rawStart = '', rawEnd = ''] = spec;
  if (rawStart === '' && rawEnd === '') return FULL;

  if (rawStart === '') {
    // suffix range: the last N bytes
    const n = Number(rawEnd);
    if (n === 0 || size === 0) return UNSATISFIABLE;
    return { kind: 'partial', start: Math.max(0, size - n), end: size - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd === '' ? Number.POSITIVE_INFINITY : Number(rawEnd);
  if (end < start) return FULL; // invalid range-spec → the header is ignored
  if (start >= size) return UNSATISFIABLE;
  return { kind: 'partial', start, end: Math.min(end, size - 1) };
}

/** The validators of one file version. */
export interface FileVersion {
  size: number;
  mtimeMs: number;
}

/** Strong ETag from size + modification time: `"<size hex>-<mtime ms hex>"`. */
export function etagFor(v: FileVersion): string {
  return `"${v.size.toString(16)}-${Math.floor(v.mtimeMs).toString(16)}"`;
}

/** Last-Modified value (HTTP date, second precision). */
export function lastModifiedFor(v: FileVersion): string {
  return new Date(Math.floor(v.mtimeMs)).toUTCString();
}

/**
 * If-Range: true when the Range header may be honoured — no If-Range, or it names the current
 * version (strong ETag match, or the exact Last-Modified second). Weak ETags never match (RFC 9110 §13.1.5).
 */
export function ifRangeMatches(ifRange: string | undefined, v: FileVersion): boolean {
  if (ifRange === undefined || ifRange.trim() === '') return true;
  const value = ifRange.trim();
  if (value.startsWith('W/')) return false;
  if (value.startsWith('"')) return value === etagFor(v);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return false;
  return Math.floor(date / 1000) === Math.floor(v.mtimeMs / 1000);
}

/**
 * If-None-Match (weak comparison, RFC 9110 §13.1.2): true when the client already has this version
 * → answer 304 Not Modified.
 */
export function ifNoneMatchMatches(ifNoneMatch: string | undefined, v: FileVersion): boolean {
  if (ifNoneMatch === undefined) return false;
  const value = ifNoneMatch.trim();
  if (value === '*') return true;
  const current = etagFor(v);
  return value
    .split(',')
    .map((t) => t.trim().replace(/^W\//, ''))
    .some((t) => t === current);
}

/**
 * If-Modified-Since (only consulted when there is no If-None-Match): true when the file was not
 * modified after the given date → 304.
 */
export function notModifiedSince(ifModifiedSince: string | undefined, v: FileVersion): boolean {
  if (ifModifiedSince === undefined) return false;
  const date = Date.parse(ifModifiedSince);
  if (Number.isNaN(date)) return false;
  return Math.floor(v.mtimeMs / 1000) <= Math.floor(date / 1000);
}
