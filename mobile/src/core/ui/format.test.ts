import { formatAgo, formatBytes, formatClock, formatDuration, formatRelative } from './format';

const now = new Date(2026, 11, 18, 9, 41, 0); // Thu 18 Dec 2026, 9:41

test('formatRelative — the Sessions/Files wording', () => {
  expect(formatRelative(new Date(2026, 11, 18, 9, 40, 30), now)).toBe('now');
  expect(formatRelative(new Date(2026, 11, 18, 9, 39, 0), now)).toBe('2m');
  expect(formatRelative(new Date(2026, 11, 18, 8, 30, 0), now)).toBe('1h');
  expect(formatRelative(new Date(2026, 11, 17, 22, 0, 0), now)).toBe('Yesterday');
  expect(formatRelative(new Date(2026, 11, 14, 12, 0, 0), now)).toBe('Mon');
  expect(formatRelative(new Date(2026, 11, 12, 12, 0, 0), now)).toBe('12 Dec');
  expect(formatRelative(new Date(2025, 4, 3, 12, 0, 0), now)).toBe('3 May 2025');
  expect(formatRelative(new Date(2026, 11, 18, 9, 0, 0).toISOString(), now)).toBe('41m');
  expect(formatRelative('garbage', now)).toBe('');
});

test('formatAgo', () => {
  const t = now.getTime();
  expect(formatAgo(t - 500, t)).toBe('just now');
  expect(formatAgo(t - 5000, t)).toBe('5s ago');
  expect(formatAgo(t - 3 * 60_000, t)).toBe('3m ago');
  expect(formatAgo(t - 2 * 3_600_000, t)).toBe('2h ago');
  expect(formatAgo(t - 3 * 86_400_000, t)).toBe('3d ago');
});

test('formatDuration (uptime)', () => {
  expect(formatDuration(11_520)).toBe('3h 12m');
  expect(formatDuration(45 * 60)).toBe('45m');
  expect(formatDuration(2 * 86_400 + 4 * 3600)).toBe('2d 4h');
  expect(formatDuration(12)).toBe('12s');
});

test('formatBytes', () => {
  expect(formatBytes(512)).toBe('512 B');
  expect(formatBytes(3_000)).toBe('3 KB');
  expect(formatBytes(2_400_000)).toBe('2.4 MB');
  expect(formatBytes(148_000_000)).toBe('148 MB');
  expect(formatBytes(312_000_000_000)).toBe('312 GB');
  // Rounding never shows "1000 <unit>": it carries into the next unit.
  expect(formatBytes(999_950)).toBe('1 MB');
  expect(formatBytes(999_600_000)).toBe('1 GB');
  expect(formatBytes(999_400)).toBe('999 KB');
  expect(formatBytes(9_960)).toBe('10 KB');
  expect(formatBytes(999_600_000_000_000)).toBe('1000 TB');
  expect(formatBytes(-1)).toBe('');
});

test('formatClock', () => {
  expect(formatClock(42)).toBe('0:42');
  expect(formatClock(135)).toBe('2:15');
  expect(formatClock(3725)).toBe('1:02:05');
});
