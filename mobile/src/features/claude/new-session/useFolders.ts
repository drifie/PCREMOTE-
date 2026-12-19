/**
 * Folder picker data over the Files API: GET /api/files/roots ("This PC": places + drives) and
 * GET /api/files/list?path= (only sub-folders are shown; files are skipped,
 * and paging stops at the first page that reaches the files). Shapes: server/src/modules/files/browser.ts.
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useApi } from '@/shared/api';
import { claudeKeys } from '../keys';

export interface FolderEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  hidden: boolean;
}

export interface FolderList {
  path: string;
  parent: string | null;
  items: FolderEntry[];
  nextCursor: string | null;
  total: number;
}

export interface Roots {
  drives: { name: string; path: string; totalBytes: number | null; freeBytes: number | null }[];
  shortcuts: { id: string; name: string; path: string }[];
}

const PAGE = 200;

export function useRoots(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: claudeKeys.folderRoots,
    queryFn: ({ signal }) => api.get<Roots>('/api/files/roots', { signal }),
    enabled,
  });
}

export function useFolderList(path: string | null) {
  const api = useApi();
  const query = useInfiniteQuery({
    queryKey: claudeKeys.folder(path ?? ''),
    queryFn: ({ pageParam, signal }) =>
      api.get<FolderList>('/api/files/list', { query: { path: path!, sort: 'name', order: 'asc', limit: PAGE, cursor: pageParam ?? undefined }, signal }),
    initialPageParam: null as string | null,
    // The server lists folders before files (server/src/modules/files/sorting.ts), so once a page holds a file
    // there are no more folders to show: stop paging instead of fetching thousands of files nobody sees.
    getNextPageParam: (last) => (last.items.some((e) => e.type === 'file') ? undefined : (last.nextCursor ?? undefined)),
    enabled: !!path,
  });
  const folders = useMemo(
    () => (query.data?.pages ?? []).flatMap((p) => p.items).filter((e) => e.type === 'dir'),
    [query.data],
  );
  return { ...query, folders, parent: query.data?.pages[0]?.parent ?? null };
}
