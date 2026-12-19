/**
 * A bounded set of recently seen ids (insertion order, oldest dropped first).
 * Used to never notify twice for the same approval request / finished turn while keeping memory flat
 * no matter how long the PC program runs.
 */
export class RecentIds {
  readonly max: number;
  #ids = new Set<string>();

  constructor(max: number) {
    if (!Number.isInteger(max) || max < 1) throw new RangeError('RecentIds: max must be a positive integer');
    this.max = max;
  }

  get size(): number {
    return this.#ids.size;
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  /** Adds `id`. Returns false when it was already there (a duplicate). */
  add(id: string): boolean {
    if (this.#ids.has(id)) return false;
    this.#ids.add(id);
    while (this.#ids.size > this.max) {
      const oldest = this.#ids.values().next().value as string;
      this.#ids.delete(oldest);
    }
    return true;
  }

  delete(id: string): boolean {
    return this.#ids.delete(id);
  }

  clear(): void {
    this.#ids.clear();
  }
}
