import type { FastifyBaseLogger } from 'fastify';
import type { JsonStore } from '../../shared/store.ts';

/**
 * A JsonStore wrapper that never lets a damaged file (bad JSON from a crash or a hand edit) break Settings:
 * reads fall back to defaults, and the next write replaces the damaged file. Values are always normalized.
 */
export class SettingsStore<T> {
  #store: JsonStore<T>;
  #normalize: (raw: unknown) => T;
  #log: Pick<FastifyBaseLogger, 'warn'>;
  #label: string;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(store: JsonStore<T>, normalize: (raw: unknown) => T, log: Pick<FastifyBaseLogger, 'warn'>, label: string) {
    this.#store = store;
    this.#normalize = normalize;
    this.#log = log;
    this.#label = label;
  }

  async read(): Promise<T> {
    try {
      return this.#normalize(await this.#store.read());
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      this.#log.warn({ store: this.#label }, 'settings: stored file is not valid JSON, using defaults');
      return this.#normalize(undefined);
    }
  }

  /**
   * Serialized read-modify-write. `fn` may throw (e.g. an ApiError) to abort without writing.
   * Serialized here (not only inside JsonStore) so the "damaged file → start from defaults" repair also happens
   * inside the queue: two updates against a corrupt file can't each write their own `fn(defaults)` and lose one.
   */
  update(fn: (current: T) => T): Promise<T> {
    const run = this.#chain.then(async () => {
      let current: T;
      try {
        current = this.#normalize(await this.#store.read());
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        this.#log.warn({ store: this.#label }, 'settings: replacing a stored file that is not valid JSON');
        current = this.#normalize(undefined);
      }
      const next = fn(current);
      await this.#store.write(next);
      return next;
    });
    this.#chain = run.catch(() => undefined);
    return run;
  }
}
