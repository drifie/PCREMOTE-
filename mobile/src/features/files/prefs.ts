/**
 * Sort / order / show-hidden for folder listings — shared by every folder screen in the Files stack
 * (pick "Date" in one folder and the next folder opens sorted by date too), kept for the app session.
 */
import { useSyncExternalStore } from 'react';
import type { ListPrefs, SortKey } from './types';

/** Newest first (design: invoice-2026-12.pdf · Yesterday above demo-recording.mp4 · Mon) — what you just made on the PC is on top. */
export const DEFAULT_PREFS: ListPrefs = { sort: 'date', order: 'desc', showHidden: false };

let prefs: ListPrefs = DEFAULT_PREFS;
const listeners = new Set<() => void>();

function emit() {
  for (const l of [...listeners]) l();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getListPrefs(): ListPrefs {
  return prefs;
}

export function setListPrefs(next: Partial<ListPrefs>): void {
  prefs = { ...prefs, ...next };
  emit();
}

/** Name: A→Z first. Date and size: newest / largest first (like the server's defaults). */
export function defaultOrder(sort: SortKey): ListPrefs['order'] {
  return sort === 'name' ? 'asc' : 'desc';
}

/** Picking the active sort again flips its order (iOS Files behaviour); a new sort starts at its default order. */
export function chooseSort(sort: SortKey): void {
  if (prefs.sort === sort) setListPrefs({ order: prefs.order === 'asc' ? 'desc' : 'asc' });
  else setListPrefs({ sort, order: defaultOrder(sort) });
}

export function toggleHidden(): void {
  setListPrefs({ showHidden: !prefs.showHidden });
}

/** Tests only. */
export function resetListPrefs(): void {
  prefs = DEFAULT_PREFS;
  emit();
}

export function useListPrefs(): ListPrefs {
  return useSyncExternalStore(subscribe, getListPrefs, getListPrefs);
}
