/**
 * Small display formatters shared by every section, matching the design's wording:
 * "now", "2m", "1h", "Yesterday", "Mon", "12 Dec" · "2.4 MB" · "up 3h 12m" · "5s ago".
 */

const DAY = 86_400_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function toTime(value: Date | string | number): number {
  return value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
}

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** List timestamps: "now", "2m", "1h" today; then "Yesterday", weekday for the last 5 days, "12 Dec", "12 Dec 2025". */
export function formatRelative(value: Date | string | number, now: Date | number = Date.now()): string {
  const t = toTime(value);
  const n = toTime(now);
  if (!Number.isFinite(t)) return '';
  const diff = n - t;
  if (diff < 60_000) return 'now';
  const today = startOfDay(n);
  if (t >= today) {
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
    return `${Math.floor(diff / 3_600_000)}h`;
  }
  if (t >= today - DAY) return 'Yesterday';
  const d = new Date(t);
  // Weekday for the last few days (design: "Mon"), then the date ("12 Dec").
  if (t >= today - 5 * DAY) return WEEKDAYS[d.getDay()];
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === new Date(n).getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

/** "5s ago", "3m ago", "2h ago" — for live things (screen preview, clipboard). */
export function formatAgo(value: Date | string | number, now: Date | number = Date.now()): string {
  const diff = Math.max(0, toTime(now) - toTime(value));
  if (!Number.isFinite(diff)) return '';
  if (diff < 2_000) return 'just now';
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < DAY) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / DAY)}d ago`;
}

/** Uptime in seconds → "3h 12m", "45m", "2d 4h". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

/** Bytes → "3 KB", "2.4 MB", "148 MB", "1.2 GB" (decimal units, like Finder/Explorer sizes on iOS). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1000) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  const round = (x: number) => (x < 10 ? Math.round(x * 10) / 10 : Math.round(x));
  let v = bytes / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  // Round first, then carry: 999_950 B is "1 MB", not "1000 KB".
  let rounded = round(v);
  if (rounded >= 1000 && i < units.length - 1) {
    rounded = round(v / 1000);
    i++;
  }
  return `${rounded} ${units[i]}`;
}

/** Media durations: 42 → "0:42", 135 → "2:15", 3725 → "1:02:05". */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
