/**
 * Parses the date formats found in ffprobe tags:
 *   "2021-06-15T08:30:00.000000Z"      (MP4/MOV creation_time, UTC)
 *   "2023-05-01T10:20:30+0530"         (com.apple.quicktime.creationdate, local + offset)
 *   "2019:07:04 12:34:56"              (EXIF DateTimeOriginal, local time, no zone)
 * A date without a zone is local PC time unless `offset` (EXIF OffsetTimeOriginal, "+05:30") is given.
 * Placeholder dates (QuickTime's 1904 / Unix 1970 zero dates, "0000:00:00") and dates in the future
 * are rejected → null, so the caller falls back to the file's modified time.
 */

const DATE_RE =
  /^(\d{4})[-:](\d{2})[-:](\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;
const OFFSET_RE = /^([+-])(\d{2})(?::?(\d{2}))?$/;

/** Earliest believable capture date: anything before is a placeholder. */
const MIN_YEAR = 1971;
/** Allowed clock skew into the future. */
const FUTURE_SLACK_MS = 2 * 24 * 3600 * 1000;

/** "+05:30" / "-0800" / "+02" → minutes east of UTC, or null. */
export function parseOffset(raw: string): number | null {
  if (raw.toUpperCase() === 'Z') return 0;
  const m = OFFSET_RE.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[2]);
  const min = Number(m[3] ?? '0');
  if (h > 14 || min > 59) return null;
  return (m[1] === '-' ? -1 : 1) * (h * 60 + min);
}

export function parseCaptureDate(raw: string, opts: { offset?: string; now?: number } = {}): Date | null {
  if (typeof raw !== 'string') return null;
  const m = DATE_RE.exec(raw.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number) as [
    number, number, number, number, number, number,
  ];
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0;
  if (y < MIN_YEAR || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;

  let zone: number | null = null;
  if (m[8]) {
    zone = parseOffset(m[8]);
    if (zone === null) return null;
  } else if (opts.offset) {
    zone = parseOffset(opts.offset);
  }

  let date: Date;
  if (zone === null) {
    date = new Date(y, mo - 1, d, h, mi, s, ms);
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  } else {
    const utc = Date.UTC(y, mo - 1, d, h, mi, s, ms);
    const check = new Date(utc);
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
    date = new Date(utc - zone * 60_000);
  }
  const t = date.getTime();
  if (!Number.isFinite(t)) return null;
  if (t > (opts.now ?? Date.now()) + FUTURE_SLACK_MS) return null;
  return date;
}
