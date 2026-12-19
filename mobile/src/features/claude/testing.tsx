/**
 * Claude tests only: renderWithApp that also tears its react-query client down after each test.
 * Mutations keep a 5-minute gc timer after their screen unmounts; without `clear()` those timers keep the jest
 * worker alive ("A worker process has failed to exit gracefully … Active timers").
 */
import type { QueryClient } from '@tanstack/react-query';
import { cleanup } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { renderWithApp, type RenderWithAppOptions } from '@/shared/testing';

const clients = new Set<QueryClient>();

export async function renderClaude(ui: ReactElement, opts?: RenderWithAppOptions) {
  const t = await renderWithApp(ui, opts);
  clients.add(t.queryClient);
  return t;
}

afterEach(async () => {
  await cleanup(); // unmount first (that is what schedules the gc timers) …
  for (const c of clients) c.clear(); // … then drop the caches, which clears those timers
  clients.clear();
});
