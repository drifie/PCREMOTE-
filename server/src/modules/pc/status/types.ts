export interface CpuStatus {
  model: string;
  cores: number;
  /** Whole-machine CPU use since the previous sample, 0–100 (one decimal). */
  usagePercent: number;
}

export interface MemoryStatus {
  totalBytes: number;
  usedBytes: number;
}

export interface DiskStatus {
  /** Drive root, e.g. "C:\\". */
  mount: string;
  totalBytes: number;
  /** Bytes available to the current user. */
  freeBytes: number;
}

export interface GpuStatus {
  name: string;
  utilPercent: number | null;
  memUsedMB: number | null;
  memTotalMB: number | null;
  tempC: number | null;
}

export interface BatteryStatus {
  percent: number;
  /** Battery is being charged (on AC and not full). */
  charging: boolean;
  /** On AC power (charging or full). */
  pluggedIn: boolean;
}

/** Response of GET /api/pc/status. */
export interface PcStatus {
  hostname: string;
  os: string;
  uptimeSec: number;
  cpu: CpuStatus;
  memory: MemoryStatus;
  disks: DiskStatus[];
  gpu: GpuStatus | null;
  battery: BatteryStatus | null;
  /** When this snapshot was taken (ISO). */
  at: string;
}
