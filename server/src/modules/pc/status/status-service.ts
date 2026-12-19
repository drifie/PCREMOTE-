import { cached } from '../cache.ts';
import type { ProcessRunner } from '../process/run-process.ts';
import { probeBattery } from './battery.ts';
import { CpuUsageSampler } from './cpu-usage.ts';
import { probeDisks } from './disks.ts';
import { probeGpu } from './gpu.ts';
import { probeHost, type HostInfo } from './host.ts';
import { probeMemory } from './memory.ts';
import type { BatteryStatus, CpuStatus, DiskStatus, GpuStatus, MemoryStatus, PcStatus } from './types.ts';

/** Each probe is independent; tests replace any of them. */
export interface StatusProbes {
  host(): HostInfo;
  cpu(): CpuStatus;
  memory(): MemoryStatus;
  disks(): Promise<DiskStatus[]>;
  gpu(): Promise<GpuStatus | null>;
  battery(): Promise<BatteryStatus | null>;
}

export interface StatusServiceOptions {
  /** Whole snapshot is reused for this long (default 2 s). */
  ttlMs?: number;
  /** Battery changes slowly and costs a PowerShell start — cached longer (default 15 s). */
  batteryTtlMs?: number;
  /** Disk sizes change slowly (default 10 s). */
  disksTtlMs?: number;
  now?: () => number;
  nvidiaSmiPath?: string;
}

/** The real probes: os module, fs.statfs, nvidia-smi and PowerShell (all read-only). */
export function defaultProbes(runner: ProcessRunner, opts: StatusServiceOptions = {}): StatusProbes {
  const now = opts.now ?? Date.now;
  const sampler = new CpuUsageSampler();
  return {
    host: () => probeHost(),
    cpu: () => sampler.status(),
    memory: () => probeMemory(),
    disks: cached(() => probeDisks(), opts.disksTtlMs ?? 10_000, now),
    gpu: () => probeGpu(runner, opts.nvidiaSmiPath ? { nvidiaSmiPath: opts.nvidiaSmiPath } : {}),
    battery: cached(() => probeBattery(runner), opts.batteryTtlMs ?? 15_000, now),
  };
}

async function soft<T>(fn: () => T | Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

/** GET /status data: every probe fails soft, the snapshot is cached ~2 s and concurrent callers share one probe run. */
export class StatusService {
  readonly #probes: StatusProbes;
  readonly #now: () => number;
  readonly #get: () => Promise<PcStatus>;

  constructor(probes: StatusProbes, opts: StatusServiceOptions = {}) {
    this.#probes = probes;
    this.#now = opts.now ?? Date.now;
    this.#get = cached(() => this.#collect(), opts.ttlMs ?? 2000, this.#now);
  }

  get(): Promise<PcStatus> {
    return this.#get();
  }

  async #collect(): Promise<PcStatus> {
    const p = this.#probes;
    const [host, cpu, memory, disks, gpu, battery] = await Promise.all([
      soft(() => p.host(), { hostname: 'unknown', os: 'unknown', uptimeSec: 0 }),
      soft(() => p.cpu(), { model: 'Unknown CPU', cores: 0, usagePercent: 0 }),
      soft(() => p.memory(), { totalBytes: 0, usedBytes: 0 }),
      soft(() => p.disks(), [] as DiskStatus[]),
      soft(() => p.gpu(), null),
      soft(() => p.battery(), null),
    ]);
    return { ...host, cpu, memory, disks, gpu, battery, at: new Date(this.#now()).toISOString() };
  }
}
