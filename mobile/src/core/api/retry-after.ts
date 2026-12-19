/**
 * Retry-After on API errors. The server sends `Retry-After: <seconds>` with 429 pairing_locked
 * (server/src/core/routes.ts); the HTTP client attaches it to the ApiError as `retryAfterSec`,
 * the mocks do the same, and screens read it with retryAfterSec(error) for a countdown.
 */
import { ApiError } from '@/shared/api';

export type ApiErrorWithRetry = ApiError & { retryAfterSec?: number };

/** Seconds from a Retry-After header value (delta-seconds or HTTP-date); null when absent or unparseable. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (value == null) return null;
  const v = value.trim();
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v);
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/** Attach retryAfterSec to an ApiError (no-op for null). Returns the same error. */
export function withRetryAfter<E extends ApiError>(error: E, sec: number | null | undefined): E & { retryAfterSec?: number } {
  if (sec != null && Number.isFinite(sec) && sec >= 0) Object.assign(error, { retryAfterSec: sec });
  return error;
}

/** The Retry-After seconds carried by an error from useApi(), or null. */
export function retryAfterSec(error: unknown): number | null {
  if (!(error instanceof ApiError)) return null;
  const s = (error as ApiErrorWithRetry).retryAfterSec;
  return typeof s === 'number' && Number.isFinite(s) ? s : null;
}
