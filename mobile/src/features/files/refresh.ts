/**
 * Refreshing a folder after files land in it: its listing, its "N items" count, and (lazily) the folder above it.
 *
 * The PC publishes one `files.uploaded` per saved file, and every refresh is a full folder scan on the PC (plus the
 * hidden-file probe). Uploading 50 photos must not cause 50 scans while the upload itself needs the disk, so live
 * events are coalesced per folder: a refresh runs once the events for that folder pause for `LIVE_REFRESH_MS`.
 * While OUR upload into a folder runs, its events are ignored altogether: files are sent one request each, and over
 * Tailscale (a DERP relay especially) one photo can take longer than the pause, so coalescing alone would still scan
 * the folder once per photo. The end of our own upload refreshes at once and drops the pending one for that folder.
 */
import type { QueryClient } from '@tanstack/react-query';
import { filesKeys } from './keys';
import { parentOf, pathKey } from './paths';
import { getUpload } from './upload/store';

export const LIVE_REFRESH_MS = 1500;

const pending = new Map<string, ReturnType<typeof setTimeout>>();

function cancelPending(dir: string) {
  const key = pathKey(dir);
  const timer = pending.get(key);
  if (timer) clearTimeout(timer);
  pending.delete(key);
}

/** Refreshes `dir` now (and forgets a live refresh still waiting for it). */
export function refreshFolder(qc: QueryClient, dir: string): void {
  cancelPending(dir);
  void qc.invalidateQueries({ queryKey: filesKeys.folder(dir) });
  void qc.invalidateQueries({ queryKey: filesKeys.countsOf(dir) });
  const parent = parentOf(dir);
  if (parent) void qc.invalidateQueries({ queryKey: filesKeys.folder(parent), refetchType: 'none' });
}

/** Our own upload is sending files into `dir` right now (it refreshes the folder itself when it ends). */
function uploadingInto(dir: string): boolean {
  const u = getUpload();
  return !!u && u.phase === 'uploading' && !u.demo && pathKey(u.dir) === pathKey(dir);
}

/** A live event for `dir`: refresh it once events for it stop coming for a moment (not while we upload into it). */
export function scheduleFolderRefresh(qc: QueryClient, dir: string, delayMs = LIVE_REFRESH_MS): void {
  if (uploadingInto(dir)) return;
  cancelPending(dir);
  pending.set(
    pathKey(dir),
    setTimeout(() => refreshFolder(qc, dir), delayMs),
  );
}

/** Drops every waiting refresh (the live subscription went away). */
export function cancelFolderRefreshes(): void {
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
}
