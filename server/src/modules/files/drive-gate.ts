import { ApiError } from './errors.ts';

/**
 * Keeps a dead drive from draining Node's libuv threadpool (4 threads by default).
 *
 * fs calls (stat, readdir, statfs) run on threadpool threads. On a mapped network drive whose
 * server is gone, one call can block its thread for 20 s or more, and a timeout on our side only
 * stops *waiting* — the thread stays busy. If such calls pile up, every fs call in the whole server
 * (other sections, JsonStore writes) stalls behind them.
 *
 * The gate, per drive letter (or per named bucket):
 *  - runs at most `maxPerDrive` fs calls at once (others wait for a slot);
 *  - the caller stops waiting after its `waitMs` → `503 drive_not_responding`; the call still holds
 *    its slot until it really finishes, so a dead drive can never hold more than `maxPerDrive` threads;
 *  - a call that runs past `stuckAfterMs` marks the drive stuck: queued callers are failed and new
 *    calls are refused immediately (503) until it finishes, instead of queueing work behind a hung
 *    thread. A short `waitMs` alone (e.g. the drive probe) never marks a slow-but-alive drive stuck.
 */

export const DRIVE_NOT_RESPONDING = 'drive_not_responding';

export interface DriveGateOptions {
  /** fs calls running at once on one drive (default 2). */
  maxPerDrive?: number;
  /** Default wait limit and stuck threshold of a call (default 10 s). */
  timeoutMs?: number;
}

export interface RunOptions {
  /**
   * How long the caller waits (slot + call) before getting 503 drive_not_responding. Giving up does
   * NOT mark the drive stuck: the call keeps its slot until it really ends. Default: the gate's timeoutMs.
   */
  waitMs?: number;
  /**
   * How long the call itself may run before the drive counts as stuck (queued callers are failed and
   * new calls refused until it ends). Default: the gate's timeoutMs.
   */
  stuckAfterMs?: number;
  /** Bucket the call is limited in (default: the path's drive letter, see driveOf). */
  bucket?: string;
  /**
   * At most one call with this key runs at a time. While one is still running — even after its caller
   * stopped waiting — another call with the key is refused at once (503), without marking anything stuck.
   */
  singleFlight?: string;
}

interface Waiter {
  grant: () => void;
  fail: (err: Error) => void;
}

interface DriveState {
  active: number;
  /** Calls that ran past their stuck threshold and have not finished yet. */
  stuck: number;
  waiting: Waiter[];
}

/** "C:\\x" → "C"; anything without a drive letter shares one bucket. */
export function driveOf(path: string): string {
  return /^[A-Za-z]:/.test(path) ? path[0]!.toUpperCase() : '?';
}

export function notResponding(bucket: string): ApiError {
  const what = /^[A-Z]$/.test(bucket) ? `Drive ${bucket}:` : 'A linked drive or network location';
  return new ApiError(503, DRIVE_NOT_RESPONDING, `${what} is not responding, try again in a moment`);
}

export function isNotResponding(err: unknown): boolean {
  return err instanceof ApiError && err.code === DRIVE_NOT_RESPONDING;
}

const noop = () => undefined;

export class DriveGate {
  readonly #maxPerDrive: number;
  readonly #timeoutMs: number;
  readonly #drives = new Map<string, DriveState>();
  readonly #inFlight = new Set<string>();

  constructor(opts: DriveGateOptions = {}) {
    this.#maxPerDrive = Math.max(1, opts.maxPerDrive ?? 2);
    this.#timeoutMs = opts.timeoutMs ?? 10_000;
  }

  /** True while a call on this path's drive (or on `bucket`) is past its stuck threshold and still running. */
  isStuck(path: string, bucket: string = driveOf(path)): boolean {
    return (this.#drives.get(bucket)?.stuck ?? 0) > 0;
  }

  /** Calls running on this path's drive (or on `bucket`) right now (tests). */
  active(path: string, bucket: string = driveOf(path)): number {
    return this.#drives.get(bucket)?.active ?? 0;
  }

  /** True while a call with this singleFlight key is running. */
  inFlight(key: string): boolean {
    return this.#inFlight.has(key);
  }

  /**
   * Runs the fs call `fn` for `path` under its drive's limits. Rejects with 503 drive_not_responding
   * when the drive is stuck, or when the caller's wait limit passes. A number for `opts` sets both the
   * wait limit and the stuck threshold.
   */
  async run<T>(path: string, fn: () => Promise<T>, opts: number | RunOptions = {}): Promise<T> {
    const o: RunOptions = typeof opts === 'number' ? { waitMs: opts, stuckAfterMs: opts } : opts;
    const waitMs = o.waitMs ?? this.#timeoutMs;
    const stuckAfterMs = o.stuckAfterMs ?? this.#timeoutMs;
    const bucket = o.bucket ?? driveOf(path);
    const key = o.singleFlight;
    const state = this.#state(bucket);
    if (state.stuck > 0) throw notResponding(bucket);
    if (key !== undefined && this.#inFlight.has(key)) throw notResponding(bucket);
    const origin = Date.now();
    // #acquire takes a free slot synchronously; only a queued call starts later than `origin`.
    const immediate = state.active < this.#maxPerDrive;

    if (key !== undefined) this.#inFlight.add(key);
    let op: Promise<T>;
    try {
      await this.#acquire(bucket, state, waitMs);
    } catch (err) {
      if (key !== undefined) this.#inFlight.delete(key);
      throw err;
    }
    const opStart = immediate ? origin : Date.now();
    try {
      op = fn();
    } catch (err) {
      if (key !== undefined) this.#inFlight.delete(key);
      this.#release(state);
      throw err;
    }

    let markedStuck = false;
    let stuckTimer: NodeJS.Timeout | undefined;
    let waitTimer: NodeJS.Timeout | undefined;
    // The slot (and the singleFlight key) is given back only when the real call finishes — even
    // after the caller stopped waiting.
    void op.then(noop, noop).then(() => {
      clearTimeout(stuckTimer);
      if (markedStuck) state.stuck--;
      if (key !== undefined) this.#inFlight.delete(key);
      this.#release(state);
    });

    const now = Date.now();
    const stuckIn = Math.max(0, opStart + stuckAfterMs - now);
    const giveUpIn = Math.max(0, origin + waitMs - now);
    const stuck = new Promise<never>((_, reject) => {
      stuckTimer = setTimeout(() => {
        markedStuck = true;
        state.stuck++;
        // Nobody else should queue behind a hung thread.
        for (const w of state.waiting.splice(0)) w.fail(notResponding(bucket));
        reject(notResponding(bucket));
      }, stuckIn);
      stuckTimer.unref();
    });
    const racers: Array<Promise<T>> = [op, stuck];
    // A caller that would still be waiting when the call counts as stuck is answered by the stuck timer.
    if (giveUpIn < stuckIn) {
      racers.push(
        new Promise<never>((_, reject) => {
          waitTimer = setTimeout(() => reject(notResponding(bucket)), giveUpIn);
          waitTimer.unref();
        }),
      );
    }
    return Promise.race(racers).finally(() => clearTimeout(waitTimer));
  }

  #state(drive: string): DriveState {
    let s = this.#drives.get(drive);
    if (!s) {
      s = { active: 0, stuck: 0, waiting: [] };
      this.#drives.set(drive, s);
    }
    return s;
  }

  #acquire(bucket: string, state: DriveState, waitMs: number): Promise<void> {
    if (state.active < this.#maxPerDrive) {
      state.active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          clearTimeout(timer);
          resolve();
        },
        fail: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        const i = state.waiting.indexOf(waiter);
        if (i >= 0) state.waiting.splice(i, 1);
        reject(notResponding(bucket));
      }, waitMs);
      timer.unref();
      state.waiting.push(waiter);
    });
  }

  #release(state: DriveState): void {
    const next = state.stuck > 0 ? undefined : state.waiting.shift();
    if (next) next.grant(); // the slot passes straight to the next waiter
    else state.active--;
  }
}
