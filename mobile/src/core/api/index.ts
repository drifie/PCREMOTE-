/** Core API layer — import from '@/core/api'. Sections normally only need useApi() from '@/shared/api'. */
export { isMockMode } from './config';
export { DEFAULT_PORT, normalizeBaseUrl, wsUrlFor, hostOf } from './address';
export { createHttpClient, createUnpairedClient, buildQuery, errorFromResponse, DEFAULT_TIMEOUT_MS, type HttpClientOptions } from './http';
export { PcStore, type PcRecord, type PcStoreLike } from './store';
export { onUnpaired, emitUnpaired } from './unpaired';
export { retryAfterSec, parseRetryAfter, withRetryAfter, type ApiErrorWithRetry } from './retry-after';
export { mockMedia, MOCK_PHOTOS } from './mock-media';
export { PcSessionProvider, usePcSession, useOptionalPcSession, MOCK_PC, type PcSession, type PcSessionStatus } from './session';
export { ApiProvider, createPairingClient, createMockAppClient } from './ApiProvider';
export { createQueryClient, wireQueryFocus, shouldRetry } from './query';
