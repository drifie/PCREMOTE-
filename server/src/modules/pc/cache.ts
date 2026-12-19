/**
 * Memoizes an async producer for `ttlMs`. Concurrent callers share one in-flight call (single flight).
 * A rejected call is not cached.
 */
export function cached<T>(produce: () => Promise<T>, ttlMs: number, now: () => number = Date.now): () => Promise<T> {
  let value: { at: number; promise: Promise<T> } | null = null;
  return () => {
    const t = now();
    if (value && t - value.at < ttlMs) return value.promise;
    const entry = { at: t, promise: produce() };
    value = entry;
    entry.promise.catch(() => {
      if (value === entry) value = null;
    });
    return entry.promise;
  };
}
