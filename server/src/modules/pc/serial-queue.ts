/** Thrown by SerialQueue.run() when too many tasks are already waiting. */
export class QueueFullError extends Error {
  constructor() {
    super('Too many requests waiting');
    this.name = 'QueueFullError';
  }
}

/**
 * Runs async tasks one at a time, in order. A failing task never blocks the next one.
 * `maxPending` bounds how many tasks may be queued or running at once (the rest are rejected).
 */
export class SerialQueue {
  #tail: Promise<unknown> = Promise.resolve();
  #pending = 0;
  readonly maxPending: number;

  constructor(maxPending: number = Number.POSITIVE_INFINITY) {
    this.maxPending = maxPending;
  }

  /** Tasks queued or running right now. */
  get pending(): number {
    return this.#pending;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#pending >= this.maxPending) return Promise.reject(new QueueFullError());
    this.#pending++;
    const result = this.#tail.then(task).finally(() => {
      this.#pending--;
    });
    this.#tail = result.catch(() => undefined);
    return result;
  }
}
