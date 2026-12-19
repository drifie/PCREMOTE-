/** Row wording, as in the design: "24 items" · "2.4 MB · Yesterday" · "182 GB free of 512 GB". */
import { formatBytes, formatRelative } from '@/core/ui';
import type { DriveInfo, FileEntry } from './types';

function startOfToday(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** File dates: "14:05" today, then "Yesterday", "Mon", "12 Dec", "12 Dec 2025". */
export function fileDate(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  if (t >= startOfToday(now) && t <= now + 60_000) {
    const d = new Date(t);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return formatRelative(t, now);
}

export function itemCount(n: number): string {
  if (n === 0) return 'Empty';
  return n === 1 ? '1 item' : `${n.toLocaleString('en-US')} items`;
}

/** Subtitle of a file row. */
export function fileSubtitle(entry: FileEntry, now: number = Date.now()): string {
  return [entry.size !== null ? formatBytes(entry.size) : null, fileDate(entry.modifiedAt, now)].filter(Boolean).join(' · ');
}

export function driveSubtitle(drive: DriveInfo): string {
  if (drive.freeBytes !== null && drive.totalBytes !== null) return `${formatBytes(drive.freeBytes)} free of ${formatBytes(drive.totalBytes)}`;
  if (drive.freeBytes !== null) return `${formatBytes(drive.freeBytes)} free`;
  return 'Drive';
}

