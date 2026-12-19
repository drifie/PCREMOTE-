/**
 * Pure gallery logic (tested): day labels, grouping items into 3-column rows per day, row offsets for
 * getItemLayout, thumbnail size + URL, accessibility text.
 */
import type { InfiniteData } from '@tanstack/react-query';
import type { ApiClient, MediaSource, Paginated } from '@/shared/api';
import { formatClock } from '@/core/ui/format';
import type { MediaItem } from './types';

export const COLUMNS = 3;
/** Gap between tiles (design: 2pt). */
export const GAP = 2;
/** Canvas band between two days. */
export const SECTION_GAP = 12;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = 86_400_000;

function itemTime(item: MediaItem): number {
  const t = Date.parse(item.takenAt);
  return Number.isFinite(t) ? t : Date.parse(item.modifiedAt);
}

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Local calendar day key, e.g. "2026-12-18" (NaN-safe: "unknown"). */
export function dayKey(t: number): string {
  if (!Number.isFinite(t)) return 'unknown';
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** "Today", "Yesterday", "Monday" (last week), "12 Dec", "12 Dec 2025". */
export function dayLabel(t: number, now: number = Date.now()): string {
  if (!Number.isFinite(t)) return 'Unknown date';
  const today = startOfDay(now);
  if (t >= today) return 'Today';
  if (t >= today - DAY) return 'Yesterday';
  const d = new Date(t);
  if (t >= today - 6 * DAY) return WEEKDAYS[d.getDay()];
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === new Date(now).getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

export interface GridRow {
  key: string;
  items: MediaItem[];
  /**
   * Glass day label drawn on the first tile of the day's first row (null on later rows, and on the very first
   * row when it is today — the design leaves the top block clean and labels only the older days).
   */
  label: string | null;
  /** Day name spoken by VoiceOver on the day's first tile (kept even where the visible label is hidden). */
  day: string | null;
  /** First row of a day (gets the section gap above it, unless it is the very first row). */
  sectionStart: boolean;
}

/** Items (newest first, possibly across pages) → rows of `columns`, a new row at each new day. Drops duplicate ids. */
export function buildRows(items: readonly MediaItem[], now: number = Date.now(), columns: number = COLUMNS): GridRow[] {
  const rows: GridRow[] = [];
  const seen = new Set<string>();
  let currentDay: string | null = null;
  let row: GridRow | null = null;
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const t = itemTime(item);
    const day = dayKey(t);
    if (day !== currentDay) {
      currentDay = day;
      const name = dayLabel(t, now);
      const hidden = rows.length === 0 && day === dayKey(now);
      row = { key: `${day}:${item.id}`, items: [item], label: hidden ? null : name, day: name, sectionStart: true };
      rows.push(row);
    } else if (!row || row.items.length >= columns) {
      row = { key: `${day}:${item.id}`, items: [item], label: null, day: null, sectionStart: false };
      rows.push(row);
    } else {
      row.items.push(item);
    }
  }
  return rows;
}

/** Space above row `index` (0 for the first row, the section gap at a new day, else the tile gap). */
export function gapBefore(rows: readonly GridRow[], index: number): number {
  if (index === 0) return 0;
  return rows[index].sectionStart ? SECTION_GAP : GAP;
}

/** FlatList getItemLayout data: each row is `gapBefore + tile` tall. */
export function rowLayouts(rows: readonly GridRow[], tile: number): { length: number; offset: number }[] {
  const out: { length: number; offset: number }[] = [];
  let offset = 0;
  for (let i = 0; i < rows.length; i++) {
    const length = gapBefore(rows, i) + tile;
    out.push({ length, offset });
    offset += length;
  }
  return out;
}

/** Square tile edge for a container width: 3 columns, 2pt gaps, edge to edge. */
export function tileSize(width: number, columns: number = COLUMNS): number {
  return Math.max(1, (width - GAP * (columns - 1)) / columns);
}

/** Server thumbnail size (256 | 512) for a tile: 512 once 256 px would be visibly soft (iPhone @3x → 512). */
export function thumbSizeFor(tilePt: number, pixelRatio: number): 256 | 512 {
  return tilePt * pixelRatio > 256 * 1.25 ? 512 : 256;
}

/** The file-version cache key from an item's thumbUrl ("…/thumb?v=abc" → "abc"). */
export function thumbVersion(thumbUrl: string | null | undefined): string | undefined {
  const m = /[?&]v=([^&#]+)/.exec(thumbUrl ?? '');
  return m ? decodeURIComponent(m[1]) : undefined;
}

/** Thumbnail URL + auth headers for expo-image. */
export function thumbSource(api: ApiClient, item: Pick<MediaItem, 'id' | 'thumbUrl'>, size: 256 | 512): MediaSource {
  return api.media(`/api/media/items/${encodeURIComponent(item.id)}/thumb`, { size, v: thumbVersion(item.thumbUrl) });
}

/**
 * The full-size original for the viewer. Versioned like the thumbnail: a media id is a hash of the PATH, so a photo
 * re-saved on the PC keeps its id and URL — without `v` expo-image's disk cache would keep showing the old picture.
 * The server's /original route ignores the query; it only keys the cache.
 */
export function originalSource(api: ApiClient, item: Pick<MediaItem, 'id' | 'thumbUrl'>): MediaSource {
  return api.media(`/api/media/items/${encodeURIComponent(item.id)}/original`, { v: thumbVersion(item.thumbUrl) });
}

/** Thumbnail for a folder cover (only the id is known). */
export function coverSource(api: ApiClient, coverId: string): MediaSource {
  return api.media(`/api/media/items/${encodeURIComponent(coverId)}/thumb`, { size: 256 });
}

/** "0:42" for videos with a known length, null otherwise. */
export function durationLabel(item: Pick<MediaItem, 'type' | 'durationSec'>): string | null {
  if (item.type !== 'video' || item.durationSec === null || !Number.isFinite(item.durationSec)) return null;
  return formatClock(item.durationSec);
}

/** VoiceOver text for a tile: "Video, 0:42, city-sunset.mov" / "Photo, IMG_2041.HEIC". */
export function tileLabel(item: MediaItem): string {
  const kind = item.type === 'video' ? 'Video' : 'Photo';
  const dur = durationLabel(item);
  return [kind, dur, item.name].filter(Boolean).join(', ');
}

/** "128 photos · 12 videos" (zero parts left out; "Empty" when both are zero). */
export function countLabel(photos: number, videos: number): string {
  const parts: string[] = [];
  if (photos > 0) parts.push(`${photos.toLocaleString('en-US')} ${photos === 1 ? 'photo' : 'photos'}`);
  if (videos > 0) parts.push(`${videos.toLocaleString('en-US')} ${videos === 1 ? 'video' : 'videos'}`);
  return parts.length ? parts.join(' · ') : 'Empty';
}

/** Last segment of a Windows path ("C:\\Users\\PC\\Pictures" → "Pictures"). */
export function baseName(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

type Pages = InfiniteData<Paginated<MediaItem>, string | null>;

/** Server order (newest first: takenAt descending, then id ascending): does `a` come after `b`? */
function comesAfter(a: MediaItem, b: MediaItem): boolean {
  const ta = Date.parse(a.takenAt);
  const tb = Date.parse(b.takenAt);
  if (ta !== tb) return ta < tb;
  return a.id > b.id;
}

/** Only the first page (and its param) of an infinite list. */
export function keepFirstPage(data: Pages): Pages {
  return { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) };
}

/**
 * Swap in a freshly fetched first page and keep the deeper pages. Items the fresh page pushed out (they now sit
 * after its last item) stay at the end of page 1, so nothing goes missing before page 2's cursor; overlaps are
 * dropped later by buildRows. A fresh page without a next cursor is the whole library.
 */
export function mergeFirstPage(old: Pages, fresh: Paginated<MediaItem>): Pages {
  if (!fresh.nextCursor || old.pages.length === 0) return { pages: [fresh], pageParams: [old.pageParams[0] ?? null] };
  const last = fresh.items[fresh.items.length - 1];
  const ids = new Set(fresh.items.map((i) => i.id));
  const pushedOut = last ? old.pages[0].items.filter((i) => !ids.has(i.id) && comesAfter(i, last)) : [];
  return {
    pages: [{ ...old.pages[0], items: [...fresh.items, ...pushedOut] }, ...old.pages.slice(1)],
    pageParams: old.pageParams,
  };
}
