/** Thrown to queued tasks when the limiter is closed (module stop). */
export class LimiterClosedError extends Error {
  constructor() {
    super('limiter closed');
    this.name = 'LimiterClosedError';
  }
}

/** Runs at most `max` tasks at once; the rest wait in FIFO order. */
export class Limiter {
  readonly max: number;
  #active = 0;
  #queue: Array<{ start: () => void; cancel: (err: Error) => void }> = [];
  #closed = false;

  constructor(max: number) {
    if (!Number.isInteger(max) || max < 1) throw new RangeError('max must be a positive integer');
    this.max = max;
  }

  get active(): number {
    return this.#active;
  }

  get pending(): number {
    return this.#queue.length;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(new LimiterClosedError());
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.#active++;
        let p: Promise<T>;
        try {
          p = task();
        } catch (err) {
          p = Promise.reject(err);
        }
        // Free the slot before the caller sees the result.
        const done = () => {
          this.#active--;
          this.#next();
        };
        p.then(
          (v) => {
            done();
            resolve(v);
          },
          (err: unknown) => {
            done();
            reject(err);
          },
        );
      };
      if (this.#active < this.max) start();
      else this.#queue.push({ start, cancel: reject });
    });
  }

  /** Rejects every queued task; running tasks finish on their own. New tasks are rejected. */
  close(): void {
    this.#closed = true;
    const queued = this.#queue.splice(0);
    for (const q of queued) q.cancel(new LimiterClosedError());
  }

  #next(): void {
    if (this.#closed) return;
    const q = this.#queue.shift();
    if (q) q.start();
  }
}
