/**
 * "Refresh after being away" — what the live socket's reconnect does (every return to the foreground, every network
 * blip). A plain invalidateQueries() would refetch every infinite list page by page from the first cursor: all the
 * gallery pages, Sessions pages and chat history the owner scrolled through, over Tailscale and often cellular.
 * Instead:
 *   - a list on screen that knows how to merge a fresh first page into what is loaded sets
 *     `meta: { refreshFirstPage: () => Promise<void> }` (media gallery, chat history, Sessions) — ONE request,
 *     scroll position kept;
 *   - a list OFF screen is trimmed to its first page and marked stale (one page when it is shown again);
 *   - a list ON screen without a merge (Files folders, Saved Prompts, folder picker — rarely deep) is never trimmed:
 *     cutting it under the owner's finger made the list jump and re-load page 2. It is refetched in place.
 * Everything else is invalidated as before.
 */
import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';

/** Query `meta` a list can set (see above). */
export interface ReconnectMeta {
  refreshFirstPage?: () => Promise<void>;
}

function isInfinite(data: unknown): data is InfiniteData<unknown, unknown> {
  const d = data as Partial<InfiniteData<unknown, unknown>> | null | undefined;
  return !!d && Array.isArray(d.pages) && Array.isArray(d.pageParams);
}

export async function refreshAfterReconnect(qc: QueryClient): Promise<void> {
  const merged = new Set<Query>();
  const jobs: Promise<unknown>[] = [];
  for (const query of qc.getQueryCache().getAll()) {
    const data = query.state.data;
    if (!isInfinite(data) || data.pages.length <= 1) continue;
    const refresh = (query.meta as ReconnectMeta | undefined)?.refreshFirstPage;
    if (query.isActive()) {
      if (typeof refresh === 'function') {
        merged.add(query);
        // A failure keeps what is on screen; pull-to-refresh or the next reconnect catches up.
        jobs.push(refresh().catch(() => undefined));
      }
      continue;
    }
    qc.setQueryData<InfiniteData<unknown, unknown>>(query.queryKey, { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) });
  }
  jobs.push(qc.invalidateQueries({ predicate: (q) => !merged.has(q) }));
  await Promise.all(jobs);
}
