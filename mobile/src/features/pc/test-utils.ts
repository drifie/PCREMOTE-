/**
 * PC test helper: renderWithApp + teardown of its QueryClient. react-query keeps a 5-minute gc timer for every
 * settled mutation (and refetch timers), which kept Jest workers alive after the clipboard tests ("worker failed to
 * exit gracefully"). Call `clearRenderedClients()` in afterEach.
 */
import type { QueryClient } from '@tanstack/react-query';
import { renderWithApp } from '@/shared/testing';

const clients = new Set<QueryClient>();

export async function renderPc(...args: Parameters<typeof renderWithApp>): ReturnType<typeof renderWithApp> {
  const r = await renderWithApp(...args);
  clients.add(r.queryClient);
  return r;
}

/** Clears every QueryClient rendered by renderPc (cancels gc / refetch timers). */
export function clearRenderedClients(): void {
  for (const c of clients) c.clear();
  clients.clear();
}
