/**
 * The app's react-query client. Retries only what can succeed on retry (network blips, 5xx), never 4xx.
 * focusManager follows AppState (polling with refetchInterval stops in the background). refetchOnWindowFocus is OFF:
 * returning to the foreground reconnects the live socket, and its reconnect refetches every active query once
 * (ConnectionProvider) — focus refetch on top of that fetched everything twice.
 */
import { focusManager, QueryClient } from '@tanstack/react-query';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { ApiError } from '@/shared/api';

export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (error instanceof ApiError) {
    if (error.code === 'unpaired' || error.code === 'aborted') return false;
    return error.status === 0 || error.status >= 500 || error.status === 429;
  }
  return true;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetry,
        retryDelay: (n) => Math.min(1000 * 2 ** n, 8000),
        staleTime: 5_000,
        refetchOnWindowFocus: false,
        networkMode: 'always',
      },
      mutations: { retry: false, networkMode: 'always' },
    },
  });
}

let wired = false;
/** Wire react-query focus to AppState (native only; the web uses visibilitychange). Idempotent. */
export function wireQueryFocus(): void {
  if (wired || Platform.OS === 'web') return;
  wired = true;
  focusManager.setEventListener((setFocused) => {
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => setFocused(s === 'active'));
    return () => sub.remove();
  });
}
