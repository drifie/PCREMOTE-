/**
 * Provides useApi(): the HTTP client for the paired PC, the mock client in mock mode, or an "unpaired" client.
 * createPairingClient(baseUrl) is for the pairing flow (no token yet; mocks in mock mode).
 */
import { useMemo, type ReactNode } from 'react';
import { ApiContext, type ApiClient } from '@/shared/api';
import { createMockClient, type MockHandlers } from '@/shared/mock';
import { isMockMode } from './config';
import { createHttpClient, createUnpairedClient } from './http';
import { mockMedia } from './mock-media';
import { usePcSession } from './session';

/** Every section's mocks (loaded lazily so importing @/core/api from a mocks.ts can't form an import cycle). */
function allMocks(): MockHandlers {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('@/shared/mock-registry') as { allMocks: MockHandlers }).allMocks;
}

/** Mock-mode client: all mocks, short latency so loading states flash like the real thing, bundled sample media. */
export function createMockAppClient(handlers: MockHandlers = allMocks(), latencyMs = 120): ApiClient {
  return { ...createMockClient(handlers, { latencyMs }), media: mockMedia };
}

/** Client for /api/health and /api/pair on a PC we're not paired with yet. */
export function createPairingClient(baseUrl: string): ApiClient {
  return isMockMode() ? createMockAppClient() : createHttpClient({ baseUrl, token: null });
}

export function ApiProvider({ children, client: override }: { children: ReactNode; client?: ApiClient }) {
  const { pc } = usePcSession();
  const baseUrl = pc?.baseUrl;
  const token = pc?.token;
  const client = useMemo<ApiClient>(() => {
    if (override) return override;
    if (isMockMode()) return createMockAppClient();
    if (baseUrl && token) return createHttpClient({ baseUrl, token });
    return createUnpairedClient();
  }, [override, baseUrl, token]);
  return <ApiContext.Provider value={client}>{children}</ApiContext.Provider>;
}
