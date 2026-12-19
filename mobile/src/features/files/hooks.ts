/** Data hooks of the Files section: roots, folder listings (paged), "N items" counts, live refresh. */
import { useInfiniteQuery, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useApi } from '@/shared/api';
import { useBusEvent } from '@/shared/events';
import { COUNT_CONCURRENCY, COUNT_STALE_MS, filesKeys, LIST_PAGE, LIST_STALE_MS, ROOTS_STALE_MS } from './keys';
import { createLimiter } from './limiter';
import { pathKey } from './paths';
import { cancelFolderRefreshes, scheduleFolderRefresh } from './refresh';
import type { FileEntry, ListPrefs, ListResult, RootsResult, StatResult } from './types';

/** "This PC": drives + Desktop / Documents / Downloads / Pictures / Videos. */
export function useRoots() {
  const api = useApi();
  return useQuery({
    queryKey: filesKeys.roots,
    queryFn: ({ signal }) => api.get<RootsResult>('/api/files/roots', { signal }),
    staleTime: ROOTS_STALE_MS,
  });
}

/**
 * One folder, page by page (keyset cursor), in the chosen sort.
 *
 * Only the screen on top fetches (`enabled`): sort / hidden-files prefs are shared by every folder in the stack and
 * are part of the key, and the native stack never freezes the screens underneath — without this, changing the sort
 * five folders deep would rescan all five folders on the PC. A screen under the open one picks up its new key when it
 * is focused again. Meanwhile the rows of the previous key stay on screen (`isPlaceholderData`) instead of a
 * skeleton; their cursor belongs to the old sort, so callers must not page while `isPlaceholderData` is true.
 */
export function useFolder(path: string, prefs: ListPrefs, enabled = true) {
  const api = useApi();
  const query = useInfiniteQuery({
    queryKey: filesKeys.list(path, prefs),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api.get<ListResult>('/api/files/list', {
        signal,
        query: {
          path,
          sort: prefs.sort,
          order: prefs.order,
          showHidden: prefs.showHidden ? true : undefined,
          cursor: pageParam ?? undefined,
          limit: LIST_PAGE,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: LIST_STALE_MS,
    enabled,
    // The previous sort's rows of this same folder (never another folder's rows).
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === pathKey(path) ? previous : undefined),
  });
  const items = useMemo<FileEntry[]>(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const first = query.data?.pages[0];
  return { ...query, items, total: first?.total ?? null, folderPath: first?.path ?? path };
}

const countLimiter = createLimiter(COUNT_CONCURRENCY);

/**
 * How many entries a folder has ("24 items"): a one-row listing whose `total` counts the whole folder.
 * Each count is a folder scan on the PC, so rows only ask while `enabled` (on screen, screen focused). A count that
 * is still waiting or loading when its row leaves the screen is cancelled — it is asked again if the row comes back.
 */
export function useFolderCount(path: string, showHidden: boolean, enabled = true) {
  const api = useApi();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: filesKeys.count(path, showHidden),
    queryFn: ({ signal }) =>
      countLimiter(
        () =>
          api
            .get<ListResult>('/api/files/list', { signal, query: { path, limit: 1, showHidden: showHidden ? true : undefined } })
            .then((r) => r.total),
        signal,
      ),
    staleTime: COUNT_STALE_MS,
    // A folder we may not open just shows "Folder" — no retries, no error UI.
    retry: false,
    enabled,
  });
  const fetching = query.fetchStatus === 'fetching';
  useEffect(() => {
    if (!enabled && fetching) void qc.cancelQueries({ queryKey: filesKeys.count(path, showHidden), exact: true });
  }, [enabled, fetching, qc, path, showHidden]);
  return query;
}

/** File details (name, size, dates) for the file screen. */
export function useStat(path: string) {
  const api = useApi();
  return useQuery({
    queryKey: filesKeys.stat(path),
    queryFn: ({ signal }) => api.get<StatResult>('/api/files/stat', { signal, query: { path } }),
  });
}

/**
 * `files.uploaded` → the folder that got the file (and the count shown under it in its parent) refreshes — once per
 * burst: the PC sends one event per saved file, and each refresh is a folder scan on the PC (see refresh.ts).
 * Mounted once, by the Files stack layout — one subscription however many folders are open.
 */
export function useFilesLiveUpdates() {
  const qc = useQueryClient();
  useEffect(() => cancelFolderRefreshes, []);
  useBusEvent('files.uploaded', (event) => {
    const dir = (event.data as { dir?: unknown } | null)?.dir;
    if (typeof dir !== 'string' || !dir) return;
    scheduleFolderRefresh(qc, dir);
  });
}

/**
 * Coming back to a screen (e.g. back from a subfolder) refetches its query if it went stale while hidden
 * (older than `staleMs`, or invalidated by a live event). The first focus is skipped — the query is loading
 * then anyway. Staleness is read from the cache at focus time, so re-renders never re-run the focus effect.
 */
export function useRefreshOnFocus(queryKey: QueryKey, staleMs: number) {
  const qc = useQueryClient();
  const first = useRef(true);
  const latest = useRef({ queryKey, staleMs });
  useEffect(() => {
    latest.current = { queryKey, staleMs };
  });
  useFocusEffect(
    useCallback(() => {
      if (first.current) {
        first.current = false;
        return;
      }
      const { queryKey: key, staleMs: ms } = latest.current;
      const state = qc.getQueryState(key);
      if (!state || state.fetchStatus === 'fetching') return;
      if (state.isInvalidated || state.status === 'error' || Date.now() - state.dataUpdatedAt > ms) {
        void qc.refetchQueries({ queryKey: key, exact: true });
      }
    }, [qc]),
  );
}
