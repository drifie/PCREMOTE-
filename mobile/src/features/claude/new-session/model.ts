/** Pure logic of the New Session sheet and its folder picker. No React — unit-tested. */
import type { SessionSummary } from '../types';

export interface RecentFolder {
  cwd: string;
  /** Last folder name — the chip label ("invoice-tool"). */
  name: string;
}

/** Last folder name of a Windows path: "D:\Projects\invoice-tool" → "invoice-tool"; "D:\" → "D:". */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Same folder? Windows paths are case-insensitive and may differ by a trailing separator. */
export function sameFolder(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (p: string) => p.trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
  return norm(a) === norm(b);
}

/** Folders of the most recent sessions, newest first, one per folder (sessions without a folder are skipped). */
export function recentFolders(sessions: readonly SessionSummary[], max = 8): RecentFolder[] {
  const sorted = [...sessions].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  const out: RecentFolder[] = [];
  for (const s of sorted) {
    if (!s.cwd || out.some((f) => sameFolder(f.cwd, s.cwd))) continue;
    out.push({ cwd: s.cwd, name: folderName(s.cwd) });
    if (out.length >= max) break;
  }
  return out;
}

/** Chips under the Folder row: the recent folders except the one already chosen. */
export function folderChips(recent: readonly RecentFolder[], chosen: string | null, max = 6): RecentFolder[] {
  return recent.filter((f) => !sameFolder(f.cwd, chosen)).slice(0, max);
}

export function canStart(cwd: string | null, prompt: string): boolean {
  return !!cwd && cwd.trim().length > 0 && prompt.trim().length > 0;
}

/** Parent of a Windows path: "D:\Projects\a" → "D:\Projects"; "D:\Projects" → "D:\"; "D:\" → null (This PC). */
export function parentFolder(path: string): string | null {
  const p = path.replace(/[\\/]+$/, '');
  if (/^[A-Za-z]:$/.test(p)) return null;
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  if (i < 0) return null;
  const parent = p.slice(0, i);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}
