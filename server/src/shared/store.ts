import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Tiny JSON-file store: one file per collection.
 * Writes are atomic (temp file + rename) and updates are serialized,
 * so two concurrent update() calls never lose each other's changes.
 */
export class JsonStore<T> {
  readonly file: string;
  #fallback: () => T;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(file: string, fallback: () => T) {
    this.file = file;
    this.#fallback = fallback;
  }

  async read(): Promise<T> {
    try {
      return JSON.parse(await readFile(this.file, 'utf8')) as T;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return this.#fallback();
      throw err;
    }
  }

  /** Replace the whole value. Serialized with update(). */
  write(value: T): Promise<void> {
    return this.#enqueue(() => this.#writeNow(value));
  }

  /** Read-modify-write, serialized. Returns the new value. */
  update(fn: (current: T) => T | Promise<T>): Promise<T> {
    return this.#enqueue(async () => {
      const next = await fn(await this.read());
      await this.#writeNow(next);
      return next;
    });
  }

  #enqueue<R>(task: () => Promise<R>): Promise<R> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #writeNow(value: T): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
    // Windows: rename can fail briefly if another process (antivirus, indexer) holds the file.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, this.file);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw err;
        await sleep(20 * (attempt + 1));
      }
    }
  }
}

/** Opens `<dataDir>/<name>.json`. Use section-prefixed names, e.g. "claude.prompts". */
export function openStore<T>(dataDir: string, name: string, fallback: () => T): JsonStore<T> {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new Error(`invalid store name: ${name}`);
  return new JsonStore<T>(join(dataDir, `${name}.json`), fallback);
}
