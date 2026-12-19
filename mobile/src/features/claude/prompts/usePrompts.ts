/**
 * Saved prompts data: list with server-side search (GET /api/claude/prompts?q=), one prompt, save (POST/PUT),
 * delete (optimistic), and claude.prompts.changed → refetch.
 */
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useApi, type Paginated } from '@/shared/api';
import { useBusEvent } from '@/shared/events';
import { claudeKeys, PROMPTS_PAGE } from '../keys';
import type { Prompt, PromptInput } from '../types';

type PromptPages = InfiniteData<Paginated<Prompt>>;
const LIST_PREFIX = ['claude', 'prompts', 'list'] as const;
const DELETE_KEY = ['claude', 'prompts', 'delete'] as const;

/** `value`, but only after it stopped changing for `ms` (search as you type without a request per key). */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function usePromptList(search: string) {
  const api = useApi();
  const q = search.trim();
  const query = useInfiniteQuery({
    queryKey: claudeKeys.promptList(q),
    queryFn: ({ pageParam, signal }) =>
      api.get<Paginated<Prompt>>('/api/claude/prompts', { query: { limit: PROMPTS_PAGE, cursor: pageParam ?? undefined, q: q || undefined }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  // Rows whose delete is still in flight stay hidden even if a refetch (another delete settling, a
  // claude.prompts.changed event) brings them back from the PC before their own DELETE has finished.
  const deleting = useMutationState({ filters: { mutationKey: DELETE_KEY, status: 'pending' }, select: (m) => m.state.variables as string });
  const deletingKey = deleting.join('\n');
  const items = useMemo(() => {
    const seen = new Set<string>(deletingKey ? deletingKey.split('\n') : []);
    return (query.data?.pages ?? []).flatMap((p) => p.items).filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
  }, [query.data, deletingKey]);
  return { ...query, items };
}

/** A prompt from any loaded list (instant editor while the fresh copy loads). */
function fromLists(qc: QueryClient, id: string): Prompt | undefined {
  for (const [, data] of qc.getQueriesData<PromptPages>({ queryKey: LIST_PREFIX })) {
    for (const page of data?.pages ?? []) {
      const hit = page.items.find((p) => p.id === id);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** One prompt. `enabled: false` stops (re)fetching — the editor turns it off once its prompt is being deleted. */
export function usePrompt(id: string | undefined, opts: { enabled?: boolean } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  return useQuery({
    queryKey: claudeKeys.prompt(id ?? ''),
    queryFn: ({ signal }) => api.get<Prompt>(`/api/claude/prompts/${encodeURIComponent(id!)}`, { signal }),
    enabled: !!id && opts.enabled !== false,
    initialData: () => (id ? fromLists(qc, id) : undefined),
    initialDataUpdatedAt: 0,
  });
}

/** Refetch the prompt lists when they change on the PC (or from another phone). */
export function usePromptEvents() {
  const qc = useQueryClient();
  useBusEvent('claude.prompts.changed', () => {
    qc.invalidateQueries({ queryKey: claudeKeys.prompts });
  });
}

export function useSavePrompt(id: string | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PromptInput) =>
      id ? api.put<Prompt>(`/api/claude/prompts/${encodeURIComponent(id)}`, input) : api.post<Prompt>('/api/claude/prompts', input),
    onSuccess: (saved) => {
      qc.setQueryData(claudeKeys.prompt(saved.id), saved);
      return qc.invalidateQueries({ queryKey: LIST_PREFIX });
    },
  });
}

function removeFrom(data: PromptPages | undefined, id: string): PromptPages | undefined {
  if (!data) return data;
  return { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.filter((x) => x.id !== id) })) };
}

/** Where a deleted prompt sat in one cached list — to put just that row back if the delete fails. */
interface Removed {
  key: readonly unknown[];
  page: number;
  index: number;
  item: Prompt;
}

/** `item` back at its old place in the list as it is NOW (other deletes / refetches since then are kept). */
function putBack(data: PromptPages | undefined, { page, index, item }: Removed): PromptPages | undefined {
  if (!data || data.pages.length === 0) return data;
  if (data.pages.some((p) => p.items.some((x) => x.id === item.id))) return data;
  const at = Math.min(page, data.pages.length - 1);
  return {
    ...data,
    pages: data.pages.map((p, i) => {
      if (i !== at) return p;
      const items = [...p.items];
      items.splice(Math.min(index, items.length), 0, item);
      return { ...p, items };
    }),
  };
}

/**
 * Delete with the row gone at once; put back if the PC refuses. Only the failed row is restored — never a whole
 * snapshot, which would also bring back rows that other, overlapping deletes removed meanwhile. The item query is
 * left alone (an open editor may still observe it — removing it would make that editor fetch a 404); gcTime drops
 * it once nothing watches it.
 *
 * Callers that delete several rows from one instance must take per-delete feedback from `mutateAsync`, not from
 * `mutate(id, { onSuccess, onError })` — TanStack only runs those per-call callbacks for the latest call.
 */
export function useDeletePrompt() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: DELETE_KEY,
    mutationFn: (id: string) => api.del<void>(`/api/claude/prompts/${encodeURIComponent(id)}`),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: LIST_PREFIX });
      const removed: Removed[] = [];
      for (const [key, data] of qc.getQueriesData<PromptPages>({ queryKey: LIST_PREFIX })) {
        data?.pages.forEach((p, page) => {
          const index = p.items.findIndex((x) => x.id === id);
          if (index >= 0) removed.push({ key, page, index, item: p.items[index] });
        });
      }
      qc.setQueriesData<PromptPages>({ queryKey: LIST_PREFIX }, (old) => removeFrom(old, id));
      return { removed };
    },
    onError: (_err, _id, ctx) => {
      for (const r of ctx?.removed ?? []) qc.setQueryData<PromptPages>(r.key, (cur) => putBack(cur, r));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: LIST_PREFIX }),
  });
}
