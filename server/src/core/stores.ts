import { openStore, type JsonStore } from '../shared/store.ts';

export type StoreFactory = <T>(name: string, fallback: () => T) => JsonStore<T>;

/**
 * ctx.store() for the running server. One JsonStore instance per name, so every caller in this
 * process shares the same write queue (two separate instances of the same file could lose updates).
 * The fallback of the first caller wins — callers of one store must agree on its default anyway.
 */
export function createStoreFactory(dataDir: string): StoreFactory {
  const cache = new Map<string, JsonStore<unknown>>();
  return <T>(name: string, fallback: () => T): JsonStore<T> => {
    let store = cache.get(name);
    if (!store) {
      store = openStore<unknown>(dataDir, name, fallback);
      cache.set(name, store);
    }
    return store as JsonStore<T>;
  };
}
