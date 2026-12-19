import type { ProcessRunner } from '../process/run-process.ts';
import type { GpuStatus } from './types.ts';

export const NVIDIA_SMI_FIELDS = ['name', 'utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu'] as const;

export function nvidiaSmiArgs(): string[] {
  return [`--query-gpu=${NVIDIA_SMI_FIELDS.join(',')}`, '--format=csv,noheader,nounits'];
}

function num(field: string | undefined): number | null {
  if (field === undefined) return null;
  const s = field.trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null; // "[N/A]", "[Not Supported]", ""
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Parses the first GPU line of `nvidia-smi --query-gpu=… --format=csv,noheader,nounits`. */
export function parseNvidiaSmi(stdout: string): GpuStatus | null {
  const line = stdout.split(/\r?\n/).find((l) => l.trim().length > 0);
  if (!line) return null;
  const parts = line.split(',');
  if (parts.length < NVIDIA_SMI_FIELDS.length) return null;
  // The name could in theory contain a comma: the last 4 fields are numbers, the rest is the name.
  const numeric = parts.slice(-4);
  const name = parts.slice(0, parts.length - 4).join(',').trim();
  if (!name) return null;
  return {
    name,
    utilPercent: num(numeric[0]),
    memUsedMB: num(numeric[1]),
    memTotalMB: num(numeric[2]),
    tempC: num(numeric[3]),
  };
}

/** Reads the NVIDIA GPU via nvidia-smi. Any failure (no NVIDIA GPU, no driver, timeout) → null. */
export async function probeGpu(
  runner: ProcessRunner,
  opts: { nvidiaSmiPath?: string; timeoutMs?: number } = {},
): Promise<GpuStatus | null> {
  try {
    const r = await runner.run({
      command: opts.nvidiaSmiPath ?? 'nvidia-smi',
      args: nvidiaSmiArgs(),
      timeoutMs: opts.timeoutMs ?? 4000,
      maxOutputBytes: 16 * 1024,
    });
    if (r.exitCode !== 0) return null;
    return parseNvidiaSmi(r.stdout.toString('utf8'));
  } catch {
    return null;
  }
}
