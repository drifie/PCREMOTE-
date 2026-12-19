import { mockStatus } from './mocks';
import {
  actionIcon,
  actionLabel,
  describeResult,
  formatMs,
  formatPercent,
  formatWindowsBytes,
  hasOutput,
  sortActions,
  statTiles,
  systemDisk,
  uptimeDetail,
} from './format';
import type { PcAction } from './types';

const GIB = 1024 ** 3;

describe('formatWindowsBytes (binary units labelled GB, like Task Manager / Explorer)', () => {
  test.each([
    [9.8 * GIB, '9.8 GB'],
    [312.2 * GIB, '312 GB'],
    [99.94 * GIB, '99.9 GB'],
    [1.5 * 1024 * GIB, '1.5 TB'],
    [12 * 1024 * GIB, '12 TB'],
    [512 * 1024 ** 2, '512 MB'],
    [0, '0 MB'],
  ])('%d → %s', (bytes, text) => expect(formatWindowsBytes(bytes)).toBe(text));

  test('invalid input → dash', () => {
    expect(formatWindowsBytes(NaN)).toBe('—');
    expect(formatWindowsBytes(-1)).toBe('—');
  });
});

test('formatPercent rounds and clamps; null → dash', () => {
  expect(formatPercent(23.4)).toBe('23%');
  expect(formatPercent(140)).toBe('100%');
  expect(formatPercent(-3)).toBe('0%');
  expect(formatPercent(null)).toBe('—');
  expect(formatPercent(undefined)).toBe('—');
});

test('systemDisk prefers C:, else the first drive, null when none', () => {
  const d = { mount: 'D:\\', totalBytes: 1, freeBytes: 1 };
  const c = { mount: 'c:\\', totalBytes: 2, freeBytes: 2 };
  expect(systemDisk([d, c])).toBe(c);
  expect(systemDisk([d])).toBe(d);
  expect(systemDisk([])).toBeNull();
});

describe('statTiles', () => {
  test('design values: CPU 23% · GPU 41% · RAM 9.8 GB · Disk free 312 GB', () => {
    const tiles = statTiles(mockStatus());
    expect(tiles.map((t) => [t.label, t.value])).toEqual([
      ['CPU', '23%'],
      ['GPU', '41%'],
      ['RAM', '9.8 GB'],
      ['Disk free', '312 GB'],
    ]);
    expect(tiles[0].accessibilityLabel).toBe('CPU, 23 percent');
    expect(tiles[2].accessibilityLabel).toBe('RAM used, 9.8 GB');
    expect(tiles[3].accessibilityLabel).toBe('Disk free, 312 GB on C:');
  });

  test('missing GPU, unknown memory and no disks show dashes (server soft-fails probes)', () => {
    const s = { ...mockStatus(), gpu: null, memory: { totalBytes: 0, usedBytes: 0 }, disks: [] };
    const tiles = statTiles(s);
    expect(tiles.map((t) => t.value)).toEqual(['23%', '—', '—', '—']);
    expect(tiles[1].accessibilityLabel).toBe('GPU, not available');
  });

  test('GPU present but utilisation unknown → dash', () => {
    const s = mockStatus();
    s.gpu = { ...s.gpu!, utilPercent: null };
    expect(statTiles(s)[1].value).toBe('—');
  });
});

test('uptimeDetail → "up 3h 12m" for the tether pill; nothing without a status', () => {
  expect(uptimeDetail(mockStatus())).toBe('up 3h 12m');
  expect(uptimeDetail({ ...mockStatus(), uptimeSec: 2 * 86400 + 4 * 3600 })).toBe('up 2d 4h');
  expect(uptimeDetail(undefined)).toBeNull();
  expect(uptimeDetail({ ...mockStatus(), uptimeSec: 0 })).toBeNull();
});

const A = (p: Partial<PcAction> & { id: string }): PcAction => ({ name: p.id, confirm: false, background: false, builtIn: false, ...p });

test('sortActions puts built-in Lock first, keeps config order otherwise', () => {
  const sorted = sortActions([A({ id: 'server' }), A({ id: 'backup' }), A({ id: 'lock', builtIn: true })]);
  expect(sorted.map((a) => a.id)).toEqual(['lock', 'server', 'backup']);
});

test('actionLabel shortens the built-in "Lock PC" to "Lock" only', () => {
  expect(actionLabel(A({ id: 'lock', name: 'Lock PC', builtIn: true }))).toBe('Lock');
  expect(actionLabel(A({ id: 'lockdown', name: 'Lock PC', builtIn: false }))).toBe('Lock PC');
  expect(actionLabel(A({ id: 'vscode', name: 'VS Code' }))).toBe('VS Code');
});

test.each([
  [{ id: 'lock', name: 'Lock PC' }, 'lock.fill'],
  [{ id: 'server', name: 'Server' }, 'play.circle'],
  [{ id: 'backup', name: 'Backup' }, 'clock.arrow.circlepath'],
  [{ id: 'vscode', name: 'VS Code' }, 'chevron.left.forwardslash.chevron.right'],
  [{ id: 'sleep', name: 'Sleep' }, 'moon'],
  [{ id: 'reboot', name: 'Restart' }, 'power'],
  [{ id: 'git-pull', name: 'Pull repos' }, 'arrow.triangle.2.circlepath'],
  [{ id: 'ps', name: 'PowerShell script' }, 'terminal'],
  [{ id: 'block-ads', name: 'Block ads' }, 'bolt'],
  [{ id: 'x', name: 'Something' }, 'bolt'],
])('actionIcon(%o) → %s', (a, icon) => expect(actionIcon(a)).toBe(icon));

test('formatMs', () => {
  expect(formatMs(140)).toBe('140 ms');
  expect(formatMs(4210)).toBe('4.2 s');
  expect(formatMs(125_000)).toBe('2m');
  expect(formatMs(NaN)).toBe('');
});

test('describeResult: exit code, timeout, killed', () => {
  expect(describeResult({ exitCode: 0, durationMs: 1200, timedOut: false })).toEqual({ tone: 'success', text: 'Exit code 0 · 1.2 s' });
  expect(describeResult({ exitCode: 2, durationMs: 300, timedOut: false })).toEqual({ tone: 'error', text: 'Exit code 2 · 300 ms' });
  expect(describeResult({ exitCode: null, durationMs: 60_000, timedOut: true })).toEqual({ tone: 'error', text: 'Timed out after 1m' });
  expect(describeResult({ exitCode: null, durationMs: 50, timedOut: false })).toEqual({ tone: 'error', text: 'Stopped · 50 ms' });
});

test('hasOutput ignores whitespace-only output', () => {
  expect(hasOutput({ stdout: '  \r\n', stderr: '' })).toBe(false);
  expect(hasOutput({ stdout: '', stderr: 'oops' })).toBe(true);
});
