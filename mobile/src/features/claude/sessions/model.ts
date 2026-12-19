/**
 * Pure logic of the Sessions list: which rows a filter shows, the row's one-line summary, and how live events
 * patch the cached pages. No React here — all of it is unit-tested.
 */
import type { InfiniteData } from '@tanstack/react-query';
import type { Paginated } from '@/shared/api';
import { photoCount } from '../attachments/model';
import type { PendingPermission, SessionMessage, SessionStatus, SessionSummary } from '../types';

export type SessionFilter = 'all' | 'active' | 'needs';

export type SessionPages = InfiniteData<Paginated<SessionSummary>>;

const BUSY: ReadonlySet<SessionStatus> = new Set(['running', 'waiting_approval']);

/** Permissions by session id (the oldest pending question first). */
export function permissionsBySession(perms: readonly PendingPermission[] | undefined): Map<string, PendingPermission> {
  const map = new Map<string, PendingPermission>();
  for (const p of perms ?? []) if (!map.has(p.sessionId)) map.set(p.sessionId, p);
  return map;
}

export function needsYou(s: SessionSummary, perms: Map<string, PendingPermission>): boolean {
  return s.status === 'waiting_approval' || perms.has(s.id);
}

export function isActive(s: SessionSummary, perms: Map<string, PendingPermission>): boolean {
  return BUSY.has(s.status) || perms.has(s.id);
}

export function applyFilter(list: readonly SessionSummary[], filter: SessionFilter, perms: Map<string, PendingPermission>): SessionSummary[] {
  if (filter === 'active') return list.filter((s) => isActive(s, perms));
  if (filter === 'needs') return list.filter((s) => needsYou(s, perms));
  return [...list];
}

/** Sessions Claude is working on right now — the tether's "1 running" (one waiting for you isn't counted, as in the design). */
export function runningCount(list: readonly SessionSummary[]): number {
  return list.filter((s) => s.status === 'running').length;
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** "wants to run npm test" · "wants to edit invoice.ts" · "wants to use WebFetch". */
export function askPhrase(p: PendingPermission): string {
  const input = p.toolInput?.trim();
  const tool = p.toolName;
  if (input && (tool === 'Bash' || tool === 'PowerShell')) return `wants to run ${input}`;
  if (input && (tool === 'Edit' || tool === 'MultiEdit' || tool === 'Write' || tool === 'NotebookEdit')) return `wants to edit ${basename(input)}`;
  if (input && tool === 'Read') return `wants to read ${basename(input)}`;
  return `wants to use ${tool}`;
}

/** The grey one-liner under the project name. */
export function rowSummary(s: SessionSummary, perm: PendingPermission | undefined): string {
  if (perm) return `Needs you – ${askPhrase(perm)}`;
  if (s.status === 'waiting_approval') return 'Needs you – waiting for approval';
  let text = (s.lastMessage || s.title || '').replace(/\s+/g, ' ').trim();
  // A photo-only message: the PC's "[Image]" / "[2 images]" reads as words.
  const photos = photoCount(text);
  if (photos !== null) text = photos === 1 ? 'Sent a photo' : `Sent ${photos} photos`;
  if (s.status === 'running' && !text) return 'Working…';
  if (s.status === 'error') return text ? text : 'Stopped with an error';
  if (s.status === 'stopped' && !text) return 'Stopped';
  return text || 'No messages yet';
}

/** Dot tone for a row: amber when it needs you (even if the status event hasn't arrived yet). */
export function rowStatus(s: SessionSummary, perm: PendingPermission | undefined): SessionStatus {
  return perm ? 'waiting_approval' : s.status;
}

const STATUS_WORDS: Record<SessionStatus, string> = {
  running: 'Running',
  waiting_approval: 'Needs you',
  idle: 'Idle',
  done: 'Done',
  error: 'Error',
  stopped: 'Stopped',
};

export function statusWord(status: SessionStatus): string {
  return STATUS_WORDS[status] ?? status;
}

/** All rows of the loaded pages, de-duplicated (a live insert can repeat a row that a later page also has). */
/** List order (the server's): newest updatedAt first, then id. True when `a` sorts after `b`. */
function sortsAfter(a: SessionSummary, b: SessionSummary): boolean {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt;
  return a.id > b.id;
}

/**
 * Swap a freshly fetched first page into a list scrolled several pages deep (after a reconnect), keeping the deeper
 * pages so the list doesn't shrink under the owner's finger. The cursors are keyset positions, so they stay valid.
 * - sessions in the fresh page are removed from the deeper pages (a session that moved to the top isn't listed twice);
 * - sessions the fresh page pushed out (they now sort after its last row) stay at the end of page 1, so nothing goes
 *   missing before page 2's cursor; a row of the old page 1 that would sort inside the fresh page but isn't in it
 *   is gone on the PC and is dropped;
 * - a fresh page without a next cursor is the whole list.
 */
export function mergeFirstSessionsPage(old: SessionPages, fresh: Paginated<SessionSummary>): SessionPages {
  if (!fresh.nextCursor || old.pages.length === 0) return { pages: [fresh], pageParams: [old.pageParams[0] ?? null] };
  const ids = new Set(fresh.items.map((s) => s.id));
  const last = fresh.items[fresh.items.length - 1];
  const pushedOut = last ? old.pages[0].items.filter((s) => !ids.has(s.id) && sortsAfter(s, last)) : [];
  return {
    pages: [
      { ...old.pages[0], items: [...fresh.items, ...pushedOut] },
      ...old.pages.slice(1).map((p) => ({ ...p, items: p.items.filter((s) => !ids.has(s.id)) })),
    ],
    pageParams: old.pageParams,
  };
}

export function flatten(data: SessionPages | undefined): SessionSummary[] {
  const seen = new Set<string>();
  const out: SessionSummary[] = [];
  for (const p of data?.pages ?? []) {
    for (const s of p.items) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s);
    }
  }
  return out;
}

function findIn(data: SessionPages, id: string): SessionSummary | undefined {
  for (const p of data.pages) {
    const hit = p.items.find((s) => s.id === id);
    if (hit) return hit;
  }
  return undefined;
}

/** Remove `id` everywhere, then put `row` first on page one (it's the newest activity). */
function moveToTop(data: SessionPages, row: SessionSummary): SessionPages {
  const pages = data.pages.map((p, i) => {
    const items = p.items.filter((s) => s.id !== row.id);
    return { ...p, items: i === 0 ? [row, ...items] : items };
  });
  return { ...data, pages };
}

/** Replace the row in place (no newer activity → keep its position). */
function replaceRow(data: SessionPages, row: SessionSummary): SessionPages {
  return { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((s) => (s.id === row.id ? row : s)) })) };
}

/** Newer activity moves the row to the top; otherwise it is patched where it is. */
function place(data: SessionPages, before: SessionSummary, row: SessionSummary): SessionPages {
  return row.updatedAt > before.updatedAt ? moveToTop(data, row) : replaceRow(data, row);
}

/**
 * Patch the cache for a live event. Returns the new data, or null when the event is about a session that isn't
 * loaded (the caller refetches instead).
 */
export function upsertStarted(data: SessionPages | undefined, started: SessionSummary): SessionPages | null {
  if (!data || data.pages.length === 0) return null;
  const row: SessionSummary = {
    id: started.id,
    cwd: started.cwd ?? null,
    project: started.project,
    title: started.title ?? '',
    lastMessage: started.lastMessage ?? '',
    updatedAt: started.updatedAt,
    status: started.status,
  };
  return moveToTop(data, row);
}

export function patchStatus(data: SessionPages | undefined, id: string, status: SessionStatus, at: string): SessionPages | null {
  if (!data) return null;
  const hit = findIn(data, id);
  if (!hit) return null;
  return place(data, hit, { ...hit, status, updatedAt: at > hit.updatedAt ? at : hit.updatedAt });
}

/** Same preview rule as the server: the last user/assistant text, one line, ≤200 chars. */
export function messagePreview(m: SessionMessage): string | null {
  if (m.role !== 'user' && m.role !== 'assistant') return null;
  const text = m.text.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

export function patchMessage(data: SessionPages | undefined, sessionId: string, m: SessionMessage): SessionPages | null {
  if (!data) return null;
  const hit = findIn(data, sessionId);
  if (!hit) return null;
  const preview = messagePreview(m);
  const at = m.at > hit.updatedAt ? m.at : hit.updatedAt;
  return place(data, hit, { ...hit, lastMessage: preview ?? hit.lastMessage, updatedAt: at });
}
