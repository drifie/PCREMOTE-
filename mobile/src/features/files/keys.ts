import type { ListPrefs } from './types';
import { pathKey } from './paths';

/**
 * react-query keys of the Files section. Everything starts with 'files' so one invalidate refreshes the section.
 * Paths are keyed case-insensitively (Windows), so "D:\Projects" and "d:\projects" share a cache entry.
 */
export const filesKeys = {
  all: ['files'] as const,
  roots: ['files', 'roots'] as const,
  /** Every listing of one folder (all sorts). */
  folder: (path: string) => ['files', 'list', pathKey(path)] as const,
  list: (path: string, prefs: ListPrefs) => ['files', 'list', pathKey(path), prefs.sort, prefs.order, prefs.showHidden] as const,
  /** "24 items" under a folder row. */
  count: (path: string, showHidden: boolean) => ['files', 'count', pathKey(path), showHidden] as const,
  countsOf: (path: string) => ['files', 'count', pathKey(path)] as const,
  stat: (path: string) => ['files', 'stat', pathKey(path)] as const,
};

/** Rows per page (server default 200, max 1000). */
export const LIST_PAGE = 200;
/** Folder listings are fresh for this long (the server keeps a 5 s snapshot too). */
export const LIST_STALE_MS = 10_000;
/** Drives and known folders rarely change. */
export const ROOTS_STALE_MS = 30_000;
/** Item counts under folder rows change rarely — don't re-ask while scrolling back and forth. */
export const COUNT_STALE_MS = 60_000;
/**
 * At most this many "N items" lookups in flight at once. Each one is a full folder scan on the PC plus a PowerShell
 * hidden-file probe (the server runs at most 2 probes at a time), so more would only queue behind the folder you open next.
 */
export const COUNT_CONCURRENCY = 2;
/** Only the first this-many folders of a listing get an "N items" count; the rest just say "Folder". */
export const COUNT_MAX_FOLDERS = 30;
/** Rows assumed on screen before the list reports what is visible (matches the list's initialNumToRender). */
export const FIRST_SCREEN_ROWS = 14;
/** While searching, load at most this many rows of a huge folder to filter them. */
export const SEARCH_MAX_ROWS = 5_000;
/**
 * Image files up to this size get a thumbnail. The server has no file thumbnails, so a row loads the whole file —
 * keep it to typical phone-photo sizes (and rows only load it once they have been on screen).
 */
export const THUMB_MAX_BYTES = 4_000_000;
