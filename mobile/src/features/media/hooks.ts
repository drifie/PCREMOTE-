/**
 * Media data hooks: paged items (infinite scroll), folders, index status, rescan, and the live index events.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type Query, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReconnectMeta } from '@/core/connection';
import { useApi, type ApiClient, type Paginated } from '@/shared/api';
import { useBusEvent } from '@/shared/events';
import { keepFirstPage, mergeFirstPage } from './grid';
import { mediaKeys, PAGE_LIMIT } from './keys';
import type { IndexProgress, MediaFilter, MediaFolder, MediaItem, MediaStatus, RefreshStarted } from './types';

/** Newest-first items for the selected type + folder, page by page (`?cursor=`). */
export function useMediaItems(filter: MediaFilter, folder: string | null) {
  const api = useApi();
  const qc = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: mediaKeys.items(filter, folder),
    // After a reconnect (every return to the app): one request merged in at the top, not every page scrolled through.
    meta: { refreshFirstPage: () => refreshFirstPage(qc, api, mediaKeys.items(filter, folder)) } satisfies ReconnectMeta,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api.get<Paginated<MediaItem>>('/api/media/items', {
        query: { type: filter, folder: folder ?? undefined, cursor: pageParam ?? undefined, limit: PAGE_LIMIT },
        signal,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const { refetch } = query;
  /**
   * Pull-to-refresh: one request, whatever the scroll depth. Several pages loaded → fetch only the first page and
   * merge it in (refetch() would re-download every page one after another); otherwise a plain refetch.
   * Rejects when that one request fails.
   */
  const refreshTop = useCallback(async () => {
    const key = mediaKeys.items(filter, folder);
    if ((qc.getQueryData<ItemPages>(key)?.pages.length ?? 0) > 1) return refreshFirstPage(qc, api, key);
    const r = await refetch();
    if (r.isError) throw r.error;
  }, [qc, api, filter, folder, refetch]);
  return { ...query, items, refreshTop };
}

export function useMediaFolders(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: mediaKeys.folders,
    queryFn: ({ signal }) => api.get<Paginated<MediaFolder>>('/api/media/folders', { signal }).then((r) => r.items),
    enabled,
  });
}

/** Index status; polls every 5 s while the PC is re-indexing (in case a live event is missed). */
export function useMediaStatus() {
  const api = useApi();
  return useQuery({
    queryKey: mediaKeys.status,
    queryFn: ({ signal }) => api.get<MediaStatus>('/api/media/status', { signal }),
    refetchInterval: (q) => (q.state.data?.refreshing ? 5000 : false),
  });
}

/** POST /api/media/refresh — rescan the PC's media folders in the background (202). */
export function useRescan() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<RefreshStarted>('/api/media/refresh'),
    onSuccess: () => {
      qc.setQueryData<MediaStatus>(mediaKeys.status, (s) => (s ? { ...s, refreshing: true } : s));
    },
  });
}

type ItemPages = InfiniteData<Paginated<MediaItem>, string | null>;
type ItemsKey = ReturnType<typeof mediaKeys.items>;

/** Longest wait for an in-flight page fetch before falling back to a full refetch (offline-paused fetches). */
const BUSY_WAIT_MS = 15_000;

/** Resolves true once the query has no fetch in flight (or was removed), false after `ms`. */
function whenIdle(qc: QueryClient, query: Query, ms: number): Promise<boolean> {
  if (query.state.fetchStatus === 'idle') return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (idle: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(idle);
    };
    const timer = setTimeout(() => done(false), ms);
    const unsubscribe = qc.getQueryCache().subscribe((e) => {
      if (e.query === query && (e.type === 'removed' || query.state.fetchStatus === 'idle')) done(true);
    });
  });
}

/**
 * Fetch only the first page of an items list (outside React Query) and merge it in, keeping the deeper pages
 * (the server's cursors are keyset positions, so they stay valid; new items appear at the top). Rejects when that
 * request fails. A fetch already in flight for the list (fetchNextPage while scrolling) built its result from the
 * pages it captured when it started and would overwrite the merge when it lands, so the merge waits for it.
 */
export async function refreshFirstPage(qc: QueryClient, api: ApiClient, key: ItemsKey): Promise<void> {
  const [, , type, folder] = key;
  const fresh = await api.get<Paginated<MediaItem>>('/api/media/items', { query: { type, folder: folder || undefined, limit: PAGE_LIMIT } });
  const query = qc.getQueryCache().find({ queryKey: key, exact: true });
  if (query && !(await whenIdle(qc, query, BUSY_WAIT_MS))) {
    // Still busy (e.g. paused offline): let React Query refetch the list once it can rather than lose the update.
    await qc.invalidateQueries({ queryKey: key, exact: true });
    return;
  }
  qc.setQueryData<ItemPages>(key, (old) => (old ? mergeFirstPage(old, fresh) : old));
}

/**
 * Bring the gallery up to date after the PC re-indexed, without re-downloading every page the user scrolled through:
 * - folders / status / items primed for the viewer: plain invalidate;
 * - an items list with one page: plain invalidate (one request);
 * - a list on screen with several pages: refreshFirstPage;
 * - a list not on screen: trimmed to its first page and marked stale, so it refetches one page when shown again.
 */
export async function refreshAfterIndex(qc: QueryClient, api: ApiClient): Promise<void> {
  void qc.invalidateQueries({ queryKey: mediaKeys.all, predicate: (q) => q.queryKey[1] !== 'items' });
  const jobs = qc.getQueryCache().findAll({ queryKey: ['media', 'items'] }).map(async (query) => {
    const key = query.queryKey as ItemsKey;
    const data = query.state.data as ItemPages | undefined;
    if (!data || data.pages.length <= 1) return qc.invalidateQueries({ queryKey: key, exact: true });
    if (!query.isActive()) {
      qc.setQueryData<ItemPages>(key, keepFirstPage(data));
      return qc.invalidateQueries({ queryKey: key, exact: true });
    }
    try {
      await refreshFirstPage(qc, api, key);
    } catch {
      // Keep what is on screen; pull-to-refresh or the next index update catches up.
    }
  });
  await Promise.all(jobs);
}

/**
 * Live index events: `media.index.progress` → progress for the capsule (+ status refreshing),
 * `media.index.updated` → refresh the gallery (see refreshAfterIndex) and hide the capsule.
 * `refreshing` is the status query's flag: when it drops without an `updated` event (the refresh failed or timed
 * out, seen by the 5 s status poll), the stale progress is cleared and the gallery is refreshed anyway, because the
 * server's checkpoints may already have added items.
 */
export function useMediaIndexEvents(refreshing: boolean): IndexProgress | null {
  const api = useApi();
  const qc = useQueryClient();
  const [progress, setProgress] = useState<IndexProgress | null>(null);
  // A run that ends (refreshing drops) clears the stale progress, adjusted while rendering.
  const [prevRefreshing, setPrevRefreshing] = useState(refreshing);
  if (refreshing !== prevRefreshing) {
    setPrevRefreshing(refreshing);
    if (!refreshing) setProgress(null);
  }
  const wasRefreshing = useRef(refreshing);
  /** An `updated` event already refreshed the gallery for the run that just ended. */
  const announced = useRef(false);

  useBusEvent('media.index', (e) => {
    if (e.topic === 'media.index.progress') {
      const d = e.data as Partial<IndexProgress> | null;
      if (d && typeof d.probed === 'number' && typeof d.total === 'number') {
        setProgress({ probed: d.probed, total: d.total, count: typeof d.count === 'number' ? d.count : 0 });
        qc.setQueryData<MediaStatus>(mediaKeys.status, (s) => (s && !s.refreshing ? { ...s, refreshing: true } : s));
      }
    } else if (e.topic === 'media.index.updated') {
      announced.current = true;
      setProgress(null);
      qc.setQueryData<MediaStatus>(mediaKeys.status, (s) => (s ? { ...s, refreshing: false } : s));
      void refreshAfterIndex(qc, api);
    }
  });

  useEffect(() => {
    const was = wasRefreshing.current;
    wasRefreshing.current = refreshing;
    if (refreshing) {
      announced.current = false;
      return;
    }
    if (was && !announced.current) void refreshAfterIndex(qc, api);
    announced.current = false;
  }, [refreshing, qc, api]);

  return progress;
}
