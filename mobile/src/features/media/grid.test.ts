import { createMockClient } from '@/shared/mock';
import {
  baseName,
  buildRows,
  countLabel,
  coverSource,
  dayLabel,
  durationLabel,
  GAP,
  gapBefore,
  keepFirstPage,
  mergeFirstPage,
  originalSource,
  rowLayouts,
  SECTION_GAP,
  thumbSizeFor,
  thumbSource,
  thumbVersion,
  tileLabel,
  tileSize,
} from './grid';
import type { MediaItem } from './types';

const NOW = new Date(2026, 11, 18, 15, 0, 0).getTime(); // Fri 18 Dec 2026, 15:00 local
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString();

function item(id: string, takenAt: string, extra: Partial<MediaItem> = {}): MediaItem {
  return {
    id,
    name: `${id}.jpg`,
    path: `C:\\P\\${id}.jpg`,
    folder: 'C:\\P',
    type: 'photo',
    ext: 'jpg',
    size: 1,
    takenAt,
    dateSource: 'capture',
    modifiedAt: takenAt,
    width: null,
    height: null,
    durationSec: null,
    thumbUrl: `/api/media/items/${id}/thumb?v=ver-${id}`,
    originalUrl: `/api/media/items/${id}/original`,
    playUrl: null,
    ...extra,
  };
}

describe('dayLabel', () => {
  test('today, yesterday, weekday within the week, then dates (year when not this year)', () => {
    expect(dayLabel(new Date(2026, 11, 18, 0, 5).getTime(), NOW)).toBe('Today');
    expect(dayLabel(new Date(2026, 11, 17, 23, 59).getTime(), NOW)).toBe('Yesterday');
    expect(dayLabel(new Date(2026, 11, 14, 9).getTime(), NOW)).toBe('Monday');
    expect(dayLabel(new Date(2026, 11, 12, 9).getTime(), NOW)).toBe('Saturday');
    expect(dayLabel(new Date(2026, 11, 11, 9).getTime(), NOW)).toBe('11 Dec');
    expect(dayLabel(new Date(2025, 6, 4, 9).getTime(), NOW)).toBe('4 Jul 2025');
    expect(dayLabel(Number.NaN, NOW)).toBe('Unknown date');
  });
});

describe('buildRows', () => {
  test('3 per row, a new row (with label) at each new day, labels only on a day’s first row', () => {
    const items = [
      item('a', at(2026, 11, 18, 14)),
      item('b', at(2026, 11, 18, 13)),
      item('c', at(2026, 11, 18, 12)),
      item('d', at(2026, 11, 18, 11)),
      item('e', at(2026, 11, 17, 10)),
      item('f', at(2026, 11, 17, 9)),
    ];
    const rows = buildRows(items, NOW);
    expect(rows.map((r) => r.items.map((i) => i.id).join(''))).toEqual(['abc', 'd', 'ef']);
    // design: the top (today) block has no visible label; VoiceOver still hears the day
    expect(rows.map((r) => r.label)).toEqual([null, null, 'Yesterday']);
    expect(rows.map((r) => r.day)).toEqual(['Today', null, 'Yesterday']);
    expect(rows.map((r) => r.sectionStart)).toEqual([true, false, true]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(3);
  });

  test('the first block keeps its label when it is not today', () => {
    const rows = buildRows([item('a', at(2026, 11, 17)), item('b', at(2026, 11, 14))], NOW);
    expect(rows.map((r) => r.label)).toEqual(['Yesterday', 'Monday']);
    expect(rows.map((r) => r.day)).toEqual(['Yesterday', 'Monday']);
  });

  test('drops duplicate ids (pages overlapping after a re-index) and falls back to modifiedAt', () => {
    const rows = buildRows([item('a', at(2026, 11, 18)), item('a', at(2026, 11, 18)), item('b', 'garbage', { modifiedAt: at(2026, 11, 18) })], NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].items.map((i) => i.id)).toEqual(['a', 'b']);
  });

  test('empty in, empty out', () => {
    expect(buildRows([], NOW)).toEqual([]);
  });
});

test('gaps and row layouts: 2pt inside a day, 12pt band between days, none on top', () => {
  const rows = buildRows([item('a', at(2026, 11, 18)), item('b', at(2026, 11, 18)), item('c', at(2026, 11, 18)), item('d', at(2026, 11, 18)), item('e', at(2026, 11, 17))], NOW);
  expect([0, 1, 2].map((i) => gapBefore(rows, i))).toEqual([0, GAP, SECTION_GAP]);
  expect(rowLayouts(rows, 100)).toEqual([
    { length: 100, offset: 0 },
    { length: 102, offset: 100 },
    { length: 112, offset: 202 },
  ]);
});

test('tile size fills the width edge to edge with 2pt gaps', () => {
  expect(tileSize(402)).toBeCloseTo(132.67, 1);
  expect(tileSize(402) * 3 + GAP * 2).toBeCloseTo(402);
  expect(tileSize(0)).toBe(1);
});

test('thumbnail size: 512 on retina tiles, 256 when that is sharp enough', () => {
  expect(thumbSizeFor(132, 3)).toBe(512);
  expect(thumbSizeFor(100, 2)).toBe(256);
  expect(thumbSizeFor(200, 2)).toBe(512);
});

test('thumbnail URLs carry size + the file-version cache key, through api.media (auth headers)', () => {
  const api = createMockClient({});
  const spy = jest.spyOn(api, 'media');
  const src = thumbSource(api, { id: 'abc', thumbUrl: '/api/media/items/abc/thumb?v=12-34' }, 512);
  expect(spy).toHaveBeenCalledWith('/api/media/items/abc/thumb', { size: 512, v: '12-34' });
  expect(src.uri).toBe('mock:///api/media/items/abc/thumb?size=512&v=12-34');
  expect(coverSource(api, 'zz').uri).toBe('mock:///api/media/items/zz/thumb?size=256');
  expect(thumbVersion('/x/thumb')).toBeUndefined();
  expect(thumbVersion('/x/thumb?size=1&v=a%20b')).toBe('a b');
  expect(thumbVersion(null)).toBeUndefined();
});

test('the original URL is versioned like the thumbnail: a re-saved photo (same id, new version) gets a new URI', () => {
  const api = createMockClient({});
  const before = originalSource(api, { id: 'abc', thumbUrl: '/api/media/items/abc/thumb?v=12-34' });
  const after = originalSource(api, { id: 'abc', thumbUrl: '/api/media/items/abc/thumb?v=99-56' });
  expect(before.uri).toBe('mock:///api/media/items/abc/original?v=12-34');
  expect(after.uri).not.toBe(before.uri);
  // No version known → plain URL.
  expect(originalSource(api, { id: 'abc', thumbUrl: '' }).uri).toBe('mock:///api/media/items/abc/original');
});

test('duration + accessibility labels', () => {
  const video = item('v', at(2026, 11, 18), { type: 'video', durationSec: 42, name: 'city-sunset.mov' });
  expect(durationLabel(video)).toBe('0:42');
  expect(durationLabel({ type: 'video', durationSec: null })).toBeNull();
  expect(durationLabel({ type: 'photo', durationSec: 42 })).toBeNull();
  expect(tileLabel(video)).toBe('Video, 0:42, city-sunset.mov');
  expect(tileLabel(item('p', at(2026, 11, 18), { name: 'IMG_1.HEIC' }))).toBe('Photo, IMG_1.HEIC');
});

test('count + path labels', () => {
  expect(countLabel(1284, 12)).toBe('1,284 photos · 12 videos');
  expect(countLabel(1, 0)).toBe('1 photo');
  expect(countLabel(0, 1)).toBe('1 video');
  expect(countLabel(0, 0)).toBe('Empty');
  expect(baseName('C:\\Users\\PC\\Pictures\\')).toBe('Pictures');
  expect(baseName('D:/Media/Trips')).toBe('Trips');
});

describe('first-page refresh after a re-index', () => {
  const page = (ids: [string, number][], nextCursor: string | null) => ({ items: ids.map(([id, h]) => item(id, at(2026, 11, 18, h))), nextCursor });
  const old = {
    pages: [page([['a', 20], ['b', 19], ['c', 18]], 'c1'), page([['d', 17], ['e', 16], ['f', 15]], 'c2')],
    pageParams: [null, 'c1'],
  };

  test('new items go on top; items pushed out of page 1 stay before page 2; deeper pages and cursors are kept', () => {
    const merged = mergeFirstPage(old, page([['n', 21], ['a', 20], ['b', 19]], 'x'));
    expect(merged.pages[0].items.map((i) => i.id)).toEqual(['n', 'a', 'b', 'c']);
    expect(merged.pages[0].nextCursor).toBe('c1');
    expect(merged.pages[1]).toBe(old.pages[1]);
    expect(merged.pageParams).toEqual([null, 'c1']);
  });

  test('items removed from the top are not resurrected', () => {
    const merged = mergeFirstPage(old, page([['b', 19], ['c', 18], ['d', 17]], 'x'));
    expect(merged.pages[0].items.map((i) => i.id)).toEqual(['b', 'c', 'd']);
  });

  test('a fresh page without a next cursor is the whole library', () => {
    const merged = mergeFirstPage(old, page([['a', 20]], null));
    expect(merged.pages).toHaveLength(1);
    expect(merged.pageParams).toEqual([null]);
  });

  test('keepFirstPage trims pages and params', () => {
    expect(keepFirstPage(old)).toEqual({ pages: [old.pages[0]], pageParams: [null] });
  });
});
