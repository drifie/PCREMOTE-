/** Pure display logic for the PC dashboard (unit-tested). */
import type { IconName } from '@/core/ui';
import { formatDuration } from '@/core/ui/format';
import type { ForegroundRunResult, PcAction, PcStatus } from './types';

const GIB = 1024 ** 3;

/**
 * Windows-style sizes: Task Manager and Explorer count in binary units but label them "GB",
 * so the phone shows the same number the owner sees on the PC. "9.8 GB", "312 GB", "1.4 TB".
 */
export function formatWindowsBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 * GIB) {
    const tb = bytes / (1024 * GIB);
    return `${tb < 10 ? Math.round(tb * 10) / 10 : Math.round(tb)} TB`;
  }
  const gb = bytes / GIB;
  if (gb >= 1) return `${gb < 100 ? Math.round(gb * 10) / 10 : Math.round(gb)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${Math.round(Math.min(100, Math.max(0, value)))}%`;
}

/** The system drive (C:\) if present, else the first drive. */
export function systemDisk(disks: PcStatus['disks']): PcStatus['disks'][number] | null {
  if (!disks.length) return null;
  return disks.find((d) => /^c:/i.test(d.mount)) ?? disks[0];
}

export interface StatTile {
  key: 'cpu' | 'gpu' | 'ram' | 'disk';
  label: string;
  value: string;
  /** VoiceOver: "CPU, 23 percent". */
  accessibilityLabel: string;
}

function spoken(value: string): string {
  return value === '—' ? 'not available' : value.replace('%', ' percent');
}

/** The 4-column grid: CPU · GPU · RAM · Disk free. */
export function statTiles(status: PcStatus): StatTile[] {
  const disk = systemDisk(status.disks);
  const tiles: Omit<StatTile, 'accessibilityLabel'>[] = [
    { key: 'cpu', label: 'CPU', value: formatPercent(status.cpu?.usagePercent) },
    { key: 'gpu', label: 'GPU', value: formatPercent(status.gpu?.utilPercent ?? null) },
    { key: 'ram', label: 'RAM', value: status.memory && status.memory.totalBytes > 0 ? formatWindowsBytes(status.memory.usedBytes) : '—' },
    { key: 'disk', label: 'Disk free', value: disk ? formatWindowsBytes(disk.freeBytes) : '—' },
  ];
  return tiles.map((t) => ({
    ...t,
    accessibilityLabel: `${t.key === 'ram' ? 'RAM used' : t.label}, ${spoken(t.value)}${t.key === 'disk' && disk ? ` on ${disk.mount.replace(/\\$/, '')}` : ''}`,
  }));
}

/** Tether pill detail: "up 3h 12m". */
export function uptimeDetail(status: PcStatus | undefined): string | null {
  if (!status || !Number.isFinite(status.uptimeSec) || status.uptimeSec <= 0) return null;
  return `up ${formatDuration(status.uptimeSec)}`;
}

/** Built-in actions (Lock) first, then the PC's config order. */
export function sortActions(actions: PcAction[]): PcAction[] {
  return [...actions.filter((a) => a.builtIn), ...actions.filter((a) => !a.builtIn)];
}

/** Pill text: the built-in "Lock PC" is just "Lock" (design); everything else as named on the PC. */
export function actionLabel(action: Pick<PcAction, 'id' | 'name' | 'builtIn'>): string {
  if (action.builtIn && action.id === 'lock') return 'Lock';
  return action.name;
}

const ICON_RULES: [RegExp, IconName][] = [
  [/\block|unlock/i, 'lock.fill'],
  [/v\.?s\.? ?code|\bcode\b|editor|ide\b/i, 'chevron.left.forwardslash.chevron.right'],
  [/backup|restore|snapshot/i, 'clock.arrow.circlepath'],
  [/sleep|hibernate/i, 'moon'],
  [/shut ?down|restart|reboot|\bpower(?: ?off)?\b|log ?off/i, 'power'],
  [/sync|pull|update/i, 'arrow.triangle.2.circlepath'],
  [/display|monitor|screen/i, 'display'],
  [/terminal|shell|script|cmd|powershell/i, 'terminal'],
  [/server|start|run|launch|serve|dev\b/i, 'play.circle'],
];

/** A monochrome SF Symbol that fits the action's id/name (bolt when nothing matches). */
export function actionIcon(action: Pick<PcAction, 'id' | 'name'>): IconName {
  const text = `${action.id} ${action.name}`;
  for (const [re, icon] of ICON_RULES) if (re.test(text)) return icon;
  return 'bolt';
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${Math.round(ms / 100) / 10} s`;
  return formatDuration(ms / 1000);
}

export type ResultTone = 'success' | 'error';

/** One line about a finished foreground run: "Exit code 0 · 1.2 s", "Timed out after 60 s". */
export function describeResult(r: Pick<ForegroundRunResult, 'exitCode' | 'durationMs' | 'timedOut'>): { tone: ResultTone; text: string } {
  const took = formatMs(r.durationMs);
  if (r.timedOut) return { tone: 'error', text: `Timed out after ${took}` };
  if (r.exitCode === null) return { tone: 'error', text: `Stopped · ${took}` };
  return { tone: r.exitCode === 0 ? 'success' : 'error', text: `Exit code ${r.exitCode} · ${took}` };
}

export function hasOutput(r: Pick<ForegroundRunResult, 'stdout' | 'stderr'>): boolean {
  return r.stdout.trim().length > 0 || r.stderr.trim().length > 0;
}
