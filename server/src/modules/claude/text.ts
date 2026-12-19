/** Small text helpers shared by the session list and the prompt library. */

/** Collapses every run of whitespace (newlines included) to one space and trims. */
export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Cuts `s` to at most `max` characters (code points), ending with "…" when cut.
 * Never splits a surrogate pair.
 */
export function truncate(s: string, max: number): string {
  if (max <= 0) return '';
  // Fast path: UTF-16 length is an upper bound on code points.
  if (s.length <= max) return s;
  const cps = Array.from(s.slice(0, max * 2));
  if (cps.length <= max && s.length <= max * 2) return s;
  return `${cps.slice(0, max - 1).join('')}…`;
}

/** One-line preview: whitespace collapsed, then truncated. Only looks at a bounded prefix of huge strings. */
export function preview(s: string, max: number): string {
  return truncate(collapseWhitespace(s.length > max * 8 ? s.slice(0, max * 8) : s), max);
}

/** Parses a timestamp into ISO-8601 UTC, or undefined when it is not a valid date. */
export function toIso(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
