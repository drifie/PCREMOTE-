import { powershellRequest } from '../process/powershell.ts';
import type { ProcessRunner } from '../process/run-process.ts';
import type { BatteryStatus } from './types.ts';

/** Read-only WMI query; prints compact JSON (nothing when there is no battery). */
export const BATTERY_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$b = @(Get-CimInstance -ClassName Win32_Battery | Select-Object EstimatedChargeRemaining, BatteryStatus)',
  'if ($b.Count -gt 0) { [Console]::Out.Write(($b[0] | ConvertTo-Json -Compress)) }',
].join('\n');

// Win32_Battery.BatteryStatus: 1 discharging, 2 on AC, 3 fully charged, 4 low, 5 critical,
// 6 charging, 7 charging+high, 8 charging+low, 9 charging+critical, 10 undefined, 11 partially charged.
const CHARGING = new Set([6, 7, 8, 9]);
const ON_AC = new Set([2, 3, 6, 7, 8, 9]);

export function parseBattery(stdout: string): BatteryStatus | null {
  const text = stdout.trim();
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (!first || typeof first !== 'object') return null;
  const { EstimatedChargeRemaining: pct, BatteryStatus: status } = first as Record<string, unknown>;
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return null;
  const percent = Math.min(100, Math.max(0, Math.round(pct)));
  const s = typeof status === 'number' ? status : 0;
  const pluggedIn = ON_AC.has(s);
  const charging = CHARGING.has(s) || (s === 2 && percent < 100);
  return { percent, charging, pluggedIn };
}

/** Battery via PowerShell/WMI. Desktop PC, error or timeout → null. */
export async function probeBattery(runner: ProcessRunner, opts: { timeoutMs?: number } = {}): Promise<BatteryStatus | null> {
  try {
    const r = await runner.run(powershellRequest(BATTERY_SCRIPT, { timeoutMs: opts.timeoutMs ?? 8000, maxOutputBytes: 16 * 1024 }));
    if (r.exitCode !== 0) return null;
    return parseBattery(r.stdout.toString('utf8'));
  } catch {
    return null;
  }
}
