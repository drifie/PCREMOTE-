import type { OpenCodeClient, OpenCodeEvent, OpenCodeEventStream } from './opencode-client.ts';
import { OpenCodeError } from './opencode-client.ts';

/**
 * In-memory OpenCode server for tests: records requests, answers from per-route handlers, and
 * serves a live SSE subscription that handlers (or the test) can push events into.
 */

type RouteHandler = (req: { method: string; path: string; body: unknown }) => unknown | Promise<unknown>;

interface Sub {
  queue: OpenCodeEvent[];
  wake: (() => void) | null;
  closed: boolean;
}

export class FakeOpenCodeClient {
  calls: { method: string; path: string; body: unknown }[] = [];
  closed = false;
  eventSubscriptions = 0;
  #routes = new Map<string, RouteHandler>();
  #subs = new Set<Sub>();

  /** Registers a handler for `METHOD /path` (query string included). */
  on(method: string, path: string, handler: RouteHandler): this;
  on(method: string, path: string, response: unknown): this;
  on(method: string, path: string, handler: RouteHandler | unknown): this {
    const key = `${method} ${path}`;
    if (typeof handler === 'function') this.#routes.set(key, handler as RouteHandler);
    else this.#routes.set(key, () => handler);
    return this;
  }

  async call(method: string, path: string, body?: unknown): Promise<unknown> {
    this.calls.push({ method, path, body });
    const handler = this.#routes.get(`${method} ${path}`);
    if (!handler) throw new OpenCodeError(404, 'NotFoundError', `No fake route for ${method} ${path}`);
    return handler({ method, path, body });
  }

  get(path: string): Promise<unknown> {
    return this.call('GET', path);
  }

  post(path: string, body?: unknown): Promise<unknown> {
    return this.call('POST', path, body);
  }

  del(path: string): Promise<unknown> {
    return this.call('DELETE', path);
  }

  push(ev: OpenCodeEvent): void {
    for (const sub of this.#subs) {
      if (sub.closed) continue;
      sub.queue.push(ev);
      const wake = sub.wake;
      sub.wake = null;
      wake?.();
    }
  }

  async openEvents(signal?: AbortSignal): Promise<OpenCodeEventStream> {
    if (signal?.aborted) throw new Error('Aborted');
    this.eventSubscriptions++;
    const sub: Sub = { queue: [], wake: null, closed: false };
    this.#subs.add(sub);
    const onAbort = () => close();
    signal?.addEventListener('abort', onAbort, { once: true });
    const close = (): void => {
      if (sub.closed) return;
      sub.closed = true;
      this.#subs.delete(sub);
      signal?.removeEventListener('abort', onAbort);
      const wake = sub.wake;
      sub.wake = null;
      wake?.();
    };
    async function* frames(): AsyncGenerator<OpenCodeEvent> {
      try {
        for (;;) {
          if (sub.queue.length > 0) {
            yield sub.queue.shift() as OpenCodeEvent;
            continue;
          }
          if (sub.closed) return;
          await new Promise<void>((resolve) => {
            sub.wake = resolve;
          });
        }
      } finally {
        close();
      }
    }
    return { [Symbol.asyncIterator]: () => frames(), close };
  }

  close(): void {
    this.closed = true;
    for (const sub of this.#subs) sub.closed = true;
    this.#subs.clear();
  }

  /** The fake as the real client type (for code that takes an OpenCodeClient). */
  asClient(): OpenCodeClient {
    return this as unknown as OpenCodeClient;
  }
}

/** Lets pending promise callbacks / I/O ticks run. */
export async function flush(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise<void>((r) => setImmediate(r));
}

/** Polls `cond` on every tick until it is true (or throws after `tries`). */
export async function waitFor(cond: () => boolean, what = 'condition', tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (cond()) return;
    await new Promise<void>((r) => setImmediate(r));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
