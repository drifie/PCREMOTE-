import { InfiniteQueryObserver, QueryClient, QueryObserver, type InfiniteData } from '@tanstack/react-query';
import { refreshAfterReconnect } from './reconnect-refresh';

type Page = { n: number; next: number | null };

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } } });
  const calls: Record<string, number[]> = {};
  const list = (name: string, meta?: Record<string, unknown>) => ({
    queryKey: [name],
    initialPageParam: 0,
    getNextPageParam: (last: Page) => last.next,
    queryFn: async ({ pageParam }: { pageParam: number }): Promise<Page> => {
      (calls[name] ??= []).push(pageParam);
      return { n: pageParam, next: pageParam < 9 ? pageParam + 1 : null };
    },
    ...(meta ? { meta } : {}),
  });
  return { qc, calls, list };
}

const pagesOf = (qc: QueryClient, key: string) => (qc.getQueryData<InfiniteData<Page, number>>([key])?.pages ?? []).map((p) => p.n);

test('an active list WITHOUT a merge keeps all its pages (no jump under the finger) and is refetched in place', async () => {
  const { qc, calls, list } = setup();
  await qc.fetchInfiniteQuery({ ...list('files'), pages: 2 });
  const seen: number[][] = [];
  const unsub = new InfiniteQueryObserver(qc, list('files')).subscribe((r) => seen.push((r.data?.pages ?? []).map((p) => p.n)));
  calls.files = [];
  await refreshAfterReconnect(qc);
  expect(pagesOf(qc, 'files')).toEqual([0, 1]);
  expect(calls.files).toEqual([0, 1]);
  // Never shrank to one page on the way.
  expect(seen.every((pages) => pages.length === 2)).toBe(true);
  unsub();
});

test('a list off screen is trimmed to its first page and refetches one page when shown again', async () => {
  const { qc, calls, list } = setup();
  await qc.fetchInfiniteQuery({ ...list('media'), pages: 3 });
  calls.media = [];
  await refreshAfterReconnect(qc);
  expect(calls.media).toEqual([]); // not on screen: nothing fetched now
  expect(pagesOf(qc, 'media')).toEqual([0]);
  expect(qc.getQueryState(['media'])?.isInvalidated).toBe(true);
  const unsub = new InfiniteQueryObserver(qc, list('media')).subscribe(() => undefined);
  await new Promise((r) => setTimeout(r, 0));
  expect(calls.media).toEqual([0]);
  unsub();
});

test('a list on screen with its own first-page merge uses it and keeps its pages (scroll position)', async () => {
  const { qc, calls, list } = setup();
  const refreshFirstPage = jest.fn(async () => undefined);
  await qc.fetchInfiniteQuery({ ...list('chat', { refreshFirstPage }), pages: 3 });
  const unsub = new InfiniteQueryObserver(qc, list('chat', { refreshFirstPage })).subscribe(() => undefined);
  calls.chat = [];
  await refreshAfterReconnect(qc);
  expect(refreshFirstPage).toHaveBeenCalledTimes(1);
  expect(calls.chat).toEqual([]);
  expect(pagesOf(qc, 'chat')).toEqual([0, 1, 2]);
  unsub();
});

test('a failing merge keeps what is on screen (no throw)', async () => {
  const { qc, list } = setup();
  const refreshFirstPage = jest.fn(() => Promise.reject(new Error('offline')));
  await qc.fetchInfiniteQuery({ ...list('chat', { refreshFirstPage }), pages: 2 });
  const unsub = new InfiniteQueryObserver(qc, list('chat', { refreshFirstPage })).subscribe(() => undefined);
  await expect(refreshAfterReconnect(qc)).resolves.toBeUndefined();
  expect(pagesOf(qc, 'chat')).toEqual([0, 1]);
  unsub();
});

test('plain queries and single-page lists are refetched as before', async () => {
  const { qc, calls, list } = setup();
  let status = 0;
  const statusQuery = { queryKey: ['pc', 'status'], queryFn: async () => ++status };
  await qc.fetchQuery(statusQuery);
  const unsubStatus = new QueryObserver(qc, statusQuery).subscribe(() => undefined);
  await qc.fetchInfiniteQuery(list('prompts'));
  const unsubList = new InfiniteQueryObserver(qc, list('prompts')).subscribe(() => undefined);
  calls.prompts = [];
  const before = status;
  await refreshAfterReconnect(qc);
  expect(status).toBe(before + 1);
  expect(calls.prompts).toEqual([0]);
  unsubStatus();
  unsubList();
});
