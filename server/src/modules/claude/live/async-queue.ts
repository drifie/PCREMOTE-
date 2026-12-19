/**
 * Unbounded single-consumer async queue: the "streaming input" the Agent SDK reads user
 * messages from. push() adds an item, end() lets the consumer finish after the queued items,
 * and the iterator can be consumed exactly once.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  #items: T[] = [];
  #waiting: ((r: IteratorResult<T, undefined>) => void) | null = null;
  #ended = false;
  #iterated = false;

  /** False once end() was called. */
  get open(): boolean {
    return !this.#ended;
  }

  /** Items pushed but not yet taken by the consumer. */
  get size(): number {
    return this.#items.length;
  }

  /** Adds an item. Returns false (and drops it) when the queue has already ended. */
  push(item: T): boolean {
    if (this.#ended) return false;
    const waiting = this.#waiting;
    if (waiting) {
      this.#waiting = null;
      waiting({ value: item, done: false });
    } else {
      this.#items.push(item);
    }
    return true;
  }

  /** No more items: the consumer gets what is queued, then finishes. Idempotent. */
  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    const waiting = this.#waiting;
    if (waiting) {
      this.#waiting = null;
      waiting({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T, undefined> {
    if (this.#iterated) throw new Error('AsyncQueue can only be consumed once');
    this.#iterated = true;
    return {
      next: () => {
        if (this.#items.length > 0) return Promise.resolve({ value: this.#items.shift() as T, done: false });
        if (this.#ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => {
          this.#waiting = resolve;
        });
      },
      return: () => {
        // The consumer stopped early (e.g. the SDK closed): drop the rest.
        this.#items = [];
        this.end();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}
