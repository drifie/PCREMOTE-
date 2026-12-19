import { availableParallelism, cpus as osCpus, type CpuInfo } from 'node:os';
import type { CpuStatus } from './types.ts';

export type ReadCpus = () => CpuInfo[];

interface Totals {
  busy: number;
  total: number;
}

function totals(list: CpuInfo[]): Totals {
  let busy = 0;
  let total = 0;
  for (const c of list) {
    const t = c.times;
    const sum = t.user + t.nice + t.sys + t.idle + t.irq;
    total += sum;
    busy += sum - t.idle;
  }
  return { busy, total };
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const clampPct = (n: number) => round1(Math.min(100, Math.max(0, n)));

/**
 * CPU usage from `os.cpus()` tick deltas. The baseline is taken at construction, so the first
 * reading already covers a real interval. Readings closer together than `minWindowMs` (per core)
 * reuse the previous value instead of reporting noise.
 */
export class CpuUsageSampler {
  readonly #read: ReadCpus;
  readonly #minWindowMs: number;
  #base: Totals;
  #last: number | null = null;

  constructor(read: ReadCpus = osCpus, minWindowMs = 200) {
    this.#read = read;
    this.#minWindowMs = minWindowMs;
    this.#base = totals(read());
  }

  /** Percent busy since the previous accepted sample (0–100). */
  sample(): number {
    const list = this.#read();
    const now = totals(list);
    const dTotal = now.total - this.#base.total;
    const dBusy = now.busy - this.#base.busy;
    const window = this.#minWindowMs * Math.max(1, list.length);
    if (dTotal >= window && dBusy >= 0) {
      this.#base = now;
      this.#last = clampPct((dBusy / dTotal) * 100);
      return this.#last;
    }
    if (dTotal < 0) this.#base = now; // counters reset (shouldn't happen) — start over
    if (this.#last !== null) return this.#last;
    // Nothing to compare yet: average since boot.
    return now.total > 0 ? clampPct((now.busy / now.total) * 100) : 0;
  }

  status(): CpuStatus {
    const list = this.#read();
    const model = (list[0]?.model ?? '').trim() || 'Unknown CPU';
    let cores = list.length;
    try {
      cores = availableParallelism();
    } catch {
      // keep list.length
    }
    return { model, cores: cores || list.length, usagePercent: this.sample() };
  }
}
