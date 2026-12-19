import { statfs as fsStatfs } from 'node:fs/promises';

import type { DiskStatus } from './types.ts';

export interface StatFsLike {
  bsize: number | bigint;
  blocks: number | bigint;
  bavail: number | bigint;
}

export type StatFsFn = (path: string) => Promise<StatFsLike>;

/** C:..Z: — A:/B: (floppy) are skipped: probing them can stall. */
export const DRIVE_LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

export interface DiskProberOptions {
  statfs?: StatFsFn;
  letters?: readonly string[];
  /** Stop waiting for one drive after this long (default 2 s). The call itself can't be cancelled and keeps running. */
  timeoutMs?: number;
  /**
   * Max statfs calls running at once, process-wide, counting timed-out calls that are still running
   * (default 2) — never all 24 at once.
   */
  concurrency?: number;
  /** Letters that timed out last time are only asked again while fewer than this many timed-out calls are still running (default 1). */
  maxStuck?: number;
}

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_MAX_STUCK = 1;

class StatfsTimeout extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new StatfsTimeout('statfs timeout'));
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function toDisk(mount: string, s: StatFsLike): DiskStatus | null {
  const bsize = Number(s.bsize);
  const totalBytes = Number(s.blocks) * bsize;
  const freeBytes = Number(s.bavail) * bsize;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  return { mount, totalBytes, freeBytes: Math.max(0, Math.min(freeBytes, totalBytes)) };
}

/**
 * Size/free space of every existing drive letter. Missing drives, empty card readers,
 * disconnected network drives and slow drives are skipped — never fatal.
 *
 * Why the bookkeeping: fs.statfs runs on libuv's shared threadpool (4 threads by default) and a
 * disconnected mapped network drive can hold a thread for up to a minute. A timeout only stops
 * waiting, it can't cancel the call. So:
 *  - a letter whose earlier call is still running is never asked again until that call settles;
 *  - at most `concurrency` calls run at once, counting timed-out calls that are still running — with the
 *    defaults at most 2 pool threads are ever used, the rest of the server's fs / dns / crypto work keeps
 *    flowing. A slot held by a call that is still within its timeout is waited for (it frees up or turns
 *    stuck within `timeoutMs`); only when every slot is held by a stuck call are the remaining letters skipped.
 *    So one dead network drive takes one slot and the healthy drives keep refreshing through the other;
 *  - letters that timed out last time are asked last, and not at all while `maxStuck` calls are stuck,
 *    so a dead drive can't hide the drives after it or take the last free slot.
 * A drive that can't be asked right now reports its last known value (if it ever answered);
 * a failed call forgets that value.
 */
export class DiskProber {
  readonly #statfs: StatFsFn;
  readonly #letters: readonly string[];
  readonly #timeoutMs: number;
  readonly #concurrency: number;
  readonly #maxStuck: number;
  /** Letters whose statfs call has not settled yet. */
  readonly #pending = new Set<string>();
  /** Pending letters whose timeout already fired. */
  readonly #stuck = new Set<string>();
  /** Letters whose last call did not answer in time — asked last. */
  readonly #slow = new Set<string>();
  /** Letter → last successful answer. */
  readonly #last = new Map<string, DiskStatus>();
  /** Woken whenever a call settles or turns stuck (i.e. a slot may have changed state). */
  #waiters: (() => void)[] = [];

  constructor(opts: DiskProberOptions = {}) {
    this.#statfs = opts.statfs ?? (fsStatfs as StatFsFn);
    this.#letters = opts.letters ?? DRIVE_LETTERS;
    this.#timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#concurrency = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
    this.#maxStuck = Math.max(1, opts.maxStuck ?? DEFAULT_MAX_STUCK);
  }

  /** Number of statfs calls still running (tests / diagnostics). */
  get pendingCount(): number {
    return this.#pending.size;
  }

  async probe(): Promise<DiskStatus[]> {
    const letters = this.#letters;
    const results: (DiskStatus | null)[] = new Array(letters.length).fill(null);
    const order = letters.map((_, i) => i);
    order.sort((a, b) => Number(this.#slow.has(letters[a]!)) - Number(this.#slow.has(letters[b]!)) || a - b);
    let next = 0;
    const worker = async () => {
      while (next < order.length) {
        const i = order[next++]!;
        results[i] = await this.#probeLetter(letters[i]!);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.#concurrency, order.length) }, worker));
    return results.filter((d): d is DiskStatus => d !== null);
  }

  #notify(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  #changed(): Promise<void> {
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  async #probeLetter(letter: string): Promise<DiskStatus | null> {
    const fallback = () => this.#last.get(letter) ?? null;
    for (;;) {
      if (this.#pending.has(letter)) return fallback();
      if (this.#slow.has(letter) && this.#stuck.size >= this.#maxStuck) return fallback();
      if (this.#pending.size < this.#concurrency) break;
      // Every slot is held by a call that already timed out — may stay that way for a minute.
      if (this.#pending.size <= this.#stuck.size) return fallback();
      // A slot is held by a call still within its timeout: it settles or turns stuck within timeoutMs.
      await this.#changed();
    }
    // From the slot check above to #pending.add below everything runs in one synchronous step,
    // so #pending.size can never go above #concurrency.

    const mount = `${letter}:\\`;
    let call: Promise<DiskStatus | null>;
    try {
      call = Promise.resolve(this.#statfs(mount)).then((s) => toDisk(mount, s));
    } catch {
      this.#last.delete(letter);
      return null;
    }
    this.#pending.add(letter);
    // Registered before withTimeout's handlers, so the bookkeeping is done before the caller resumes.
    const settle = (d: DiskStatus | null) => {
      this.#pending.delete(letter);
      this.#stuck.delete(letter);
      if (d) this.#last.set(letter, d);
      else this.#last.delete(letter);
      this.#notify();
    };
    call.then(settle, () => settle(null));

    try {
      const d = await withTimeout(call, this.#timeoutMs, () => {
        if (this.#pending.has(letter)) this.#stuck.add(letter);
        this.#slow.add(letter);
        this.#notify();
      });
      this.#slow.delete(letter);
      return d;
    } catch (err) {
      if (err instanceof StatfsTimeout) return fallback();
      this.#slow.delete(letter);
      return null;
    }
  }
}

/**
 * One prober for the real fs.statfs, shared by the whole process: the libuv threadpool is
 * process-wide, so the "don't restart a hung call" bookkeeping must be too.
 */
const sharedProber = new DiskProber();

export function probeDisks(): Promise<DiskStatus[]> {
  return sharedProber.probe();
}
