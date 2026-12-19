import { readdir, stat } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { ApiError } from '../errors.ts';
import { readRecordsForward } from './jsonl.ts';
import { normalizeRecord, recordTimestamp, withdrawnIds } from './normalize.ts';
import { pickLastMessage, pickTitle, pickUpdatedAt, scanHead, scanTailFor, type HeadInfo, type TailInfo } from './summary.ts';
import type {
  ListQuery,
  LiveSessionState,
  MessagesQuery,
  Page,
  SessionMessage,
  SessionOverlay,
  SessionSource,
  SessionSummary,
} from './types.ts';

export type { ListQuery, MessagesQuery } from './types.ts';

/**
 * Read-only index of Claude Code's saved sessions in `<projectsDir>/<encoded-folder>/<sessionId>.jsonl`.
 * Per-file summaries are cached by mtime+size; full message lists are cached for a few recently
 * opened sessions and extended incrementally as the transcript grows. A live session manager
 * (Wave B) can overlay its state via setOverlay().
 */

/** Session ids are file names: UUIDs in practice. Anything else is ignored / rejected. */
export const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface SessionIndexOptions {
  projectsDir: string;
  log?: Pick<FastifyBaseLogger, 'warn' | 'debug'>;
  /** Directory re-scans are throttled to at most one per this many ms (default 1500). */
  minRescanMs?: number;
  /** How many sessions' full message lists stay cached (default 4). */
  messageCacheSize?: number;
  /** Clock for the rescan throttle (tests). */
  now?: () => number;
}

interface FileEntry {
  id: string;
  file: string;
  folder: string;
  mtimeMs: number;
  size: number;
  head: HeadInfo;
  tail: TailInfo;
  /** null when the transcript has no conversation (metadata only) — hidden from the list. */
  summary: SessionSummary | null;
}

interface MessageCacheEntry {
  mtimeMs: number;
  size: number;
  offset: number;
  messages: SessionMessage[];
  ids: Set<string>;
  lastAt: string | null;
}

const STAT_CONCURRENCY = 16;
const SCAN_CONCURRENCY = 4;
/** Lookups of unknown ids re-scan at most this often. */
const FORCED_RESCAN_MIN_MS = 250;

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function errCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

/** Last folder of a cwd ("C:\\Users\\me\\app" → "app"), or null for roots / empty. */
export function projectName(cwd: string | null): string | null {
  if (!cwd) return null;
  const base = win32.basename(cwd.replace(/[\\/]+$/, ''));
  return base && !/^[A-Za-z]:$/.test(base) ? base : null;
}

/** Newest first; ties broken by id so pagination is stable. */
export function compareSummaries(a: SessionSummary, b: SessionSummary): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function encodeSessionCursor(s: Pick<SessionSummary, 'updatedAt' | 'id'>): string {
  return Buffer.from(JSON.stringify([s.updatedAt, s.id]), 'utf8').toString('base64url');
}

export function decodeSessionCursor(cursor: string): { updatedAt: string; id: string } {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string') {
      return { updatedAt: v[0], id: v[1] };
    }
  } catch {
    // fall through
  }
  throw new ApiError(400, 'invalid_cursor', 'Invalid cursor');
}

/**
 * History (transcript) merged with the live messages the transcript does not have. Live and
 * transcript ids are the same SDK uuids, so a message never shows twice (history wins).
 *
 * Live-only messages keep their place in the conversation: one goes after the last message that
 * came before it in the live buffer and is also in the history (its anchor) and before the next
 * one, so e.g. the error of a failed turn stays between that turn and the next. History-only
 * messages in that gap (turns typed in the desktop terminal, tool output) are ordered by time.
 * Messages Claude Code has not written yet (the newest ones) therefore come last. Never mutates
 * its inputs (the history array is a cache entry).
 */
export function mergeMessages(history: readonly SessionMessage[], live: readonly SessionMessage[]): SessionMessage[] {
  if (live.length === 0) return history as SessionMessage[];
  if (history.length === 0) return [...live];
  const pos = new Map<string, number>();
  history.forEach((m, i) => pos.set(m.id, i));
  const liveIds = new Set(live.map((m) => m.id));
  /** Live-only messages to insert before history[i] (i = history.length: at the end). */
  const before = new Map<number, SessionMessage[]>();
  let anchor = -1; // history index of the last shared message seen in live order
  let run: SessionMessage[] = [];
  const place = (next: number) => {
    // Slots between the anchor and the next shared message; skip the history-only messages
    // that are older than (or as old as) the live message.
    let slot = anchor + 1;
    for (const m of run) {
      while (slot < next && !liveIds.has(history[slot].id) && history[slot].at <= m.at) slot++;
      const list = before.get(slot);
      if (list) list.push(m);
      else before.set(slot, [m]);
    }
    run = [];
  };
  for (const m of live) {
    const i = pos.get(m.id);
    if (i === undefined) {
      run.push(m);
      continue;
    }
    if (run.length) place(Math.max(i, anchor + 1));
    anchor = Math.max(anchor, i);
  }
  if (run.length) place(history.length);
  if (before.size === 0) return history as SessionMessage[];
  const out: SessionMessage[] = [];
  for (let i = 0; i <= history.length; i++) {
    const extra = before.get(i);
    if (extra) out.push(...extra);
    if (i < history.length) out.push(history[i]);
  }
  return out;
}

function laterIso(a: string, b: string): string {
  return a >= b ? a : b;
}

/** History summary with the live state overlaid (live status, newer time, last message). */
export function applyLiveSummary(h: SessionSummary, live: LiveSessionState): SessionSummary {
  // OpenCode calls a brand-new session "New session" until it generates a title; the live
  // manager already has the first prompt as its title, so let that replace the placeholder.
  const title = !h.title || h.title === 'New session' ? live.title || h.title : h.title;
  return {
    ...h,
    title,
    cwd: h.cwd ?? live.cwd,
    status: live.status,
    updatedAt: laterIso(h.updatedAt, live.updatedAt),
    lastMessage: live.lastMessage ?? h.lastMessage,
  };
}

/** Summary of a session that is only known from the live manager (not on disk yet). */
export function sessionFromLive(live: LiveSessionState): SessionSummary {
  return {
    id: live.id,
    cwd: live.cwd,
    project: projectName(live.cwd) ?? live.cwd,
    title: live.title ?? 'New session',
    lastMessage: live.lastMessage ?? '',
    updatedAt: live.updatedAt,
    status: live.status,
  };
}

export class SessionIndex implements SessionSource {
  readonly projectsDir: string;
  #log: Pick<FastifyBaseLogger, 'warn' | 'debug'> | undefined;
  #minRescanMs: number;
  #messageCacheSize: number;
  #now: () => number;

  #entries = new Map<string, FileEntry>(); // by file path
  #byId = new Map<string, FileEntry>();
  #lastRefresh = -Infinity;
  #refreshing: Promise<void> | null = null;
  #messageCache = new Map<string, MessageCacheEntry>(); // by file path, LRU order
  #loading = new Map<string, Promise<SessionMessage[]>>();
  #overlay: SessionOverlay | null = null;

  constructor(opts: SessionIndexOptions) {
    this.projectsDir = opts.projectsDir;
    this.#log = opts.log;
    this.#minRescanMs = opts.minRescanMs ?? 1500;
    this.#messageCacheSize = Math.max(1, opts.messageCacheSize ?? 4);
    this.#now = opts.now ?? Date.now;
  }

  /** Live session manager hook (Wave B). Pass null to remove. */
  setOverlay(overlay: SessionOverlay | null): void {
    this.#overlay = overlay;
  }

  /**
   * Re-scans the projects folder unless the last scan is younger than `maxAgeMs`
   * (default: the rescan throttle; 0 forces a scan). Concurrent callers share one scan.
   */
  async refresh(maxAgeMs: number = this.#minRescanMs): Promise<void> {
    if (this.#refreshing) return this.#refreshing;
    if (this.#now() - this.#lastRefresh < maxAgeMs) return;
    this.#refreshing = this.#scan().finally(() => {
      this.#lastRefresh = this.#now();
      this.#refreshing = null;
    });
    return this.#refreshing;
  }

  async list(query: ListQuery): Promise<Page<SessionSummary>> {
    const after = query.cursor ? decodeSessionCursor(query.cursor) : null;
    await this.refresh();
    let items = this.#merged();
    const q = query.q?.trim().toLowerCase();
    if (q) {
      items = items.filter((s) =>
        [s.title, s.lastMessage, s.project, s.cwd ?? '', s.id].some((f) => f.toLowerCase().includes(q)),
      );
    }
    items.sort(compareSummaries);
    if (after) {
      items = items.filter((s) => s.updatedAt < after.updatedAt || (s.updatedAt === after.updatedAt && s.id > after.id));
    }
    const page = items.slice(0, query.limit);
    const nextCursor = items.length > page.length && page.length > 0 ? encodeSessionCursor(page[page.length - 1]) : null;
    return { items: page, nextCursor };
  }

  /** One session (history merged with live state), or null. */
  async get(id: string): Promise<SessionSummary | null> {
    if (!SESSION_ID_RE.test(id)) return null;
    const entry = await this.#find(id);
    const live = this.#overlay?.get(id);
    if (entry?.summary) return live ? applyLiveSummary(entry.summary, live) : entry.summary;
    return live ? sessionFromLive(live) : null;
  }

  /** Where a saved session lives on disk (Wave C resumes it in its original cwd). */
  async locate(id: string): Promise<{ file: string; cwd: string | null } | null> {
    if (!SESSION_ID_RE.test(id)) return null;
    const entry = await this.#find(id);
    return entry ? { file: entry.file, cwd: entry.head.cwd } : null;
  }

  /**
   * Normalized messages, oldest→newest, paginated from the end: without `before` the newest
   * `limit` messages; with `before` the `limit` messages just older than that id.
   * Returns null when the session has no transcript.
   */
  async messages(id: string, query: MessagesQuery): Promise<Page<SessionMessage> | null> {
    if (!SESSION_ID_RE.test(id)) return null;
    const entry = await this.#find(id);
    const live = this.#overlay?.messages?.(id) ?? [];
    let history: SessionMessage[] | null = null;
    if (entry) {
      try {
        history = await this.#loadMessages(entry.file);
      } catch (err) {
        if (errCode(err) !== 'ENOENT') throw err;
      }
    }
    if (history === null && live.length === 0 && !this.#overlay?.get(id)) return null;
    const all = mergeMessages(history ?? [], live);
    let end = all.length;
    if (query.before !== undefined) {
      end = all.findIndex((m) => m.id === query.before);
      if (end < 0) throw new ApiError(400, 'invalid_cursor', 'Unknown message id in "before"');
    }
    const start = Math.max(0, end - query.limit);
    const items = all.slice(start, end);
    return { items, nextCursor: start > 0 && items.length > 0 ? items[0].id : null };
  }

  /** Drops every cache (used on shutdown). */
  clear(): void {
    this.#entries.clear();
    this.#byId.clear();
    this.#messageCache.clear();
    this.#lastRefresh = -Infinity;
  }

  // ---- internals ----

  async #find(id: string): Promise<FileEntry | undefined> {
    await this.refresh();
    let entry = this.#byId.get(id);
    if (!entry) {
      // Maybe created since the last (throttled) scan; still rate-limited so unknown ids can't force a scan per request.
      await this.refresh(Math.min(FORCED_RESCAN_MIN_MS, this.#minRescanMs));
      entry = this.#byId.get(id);
    }
    return entry;
  }

  #merged(): SessionSummary[] {
    const out = new Map<string, SessionSummary>();
    for (const [id, e] of this.#byId) if (e.summary) out.set(id, e.summary);
    for (const live of this.#overlay?.list() ?? []) {
      const h = out.get(live.id);
      out.set(live.id, h ? applyLiveSummary(h, live) : sessionFromLive(live));
    }
    return [...out.values()];
  }

  async #discover(): Promise<{ id: string; file: string; folder: string }[]> {
    let dirs;
    try {
      dirs = await readdir(this.projectsDir, { withFileTypes: true });
    } catch (err) {
      if (errCode(err) !== 'ENOENT' && errCode(err) !== 'ENOTDIR') {
        this.#log?.warn({ err, dir: this.projectsDir }, 'claude: cannot read the Claude projects folder');
      }
      return [];
    }
    const found: { id: string; file: string; folder: string }[] = [];
    await mapLimit(
      dirs.filter((d) => d.isDirectory()),
      STAT_CONCURRENCY,
      async (d) => {
        const dir = join(this.projectsDir, d.name);
        try {
          for (const f of await readdir(dir, { withFileTypes: true })) {
            if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
            const id = f.name.slice(0, -'.jsonl'.length);
            if (SESSION_ID_RE.test(id)) found.push({ id, file: join(dir, f.name), folder: d.name });
          }
        } catch (err) {
          this.#log?.debug({ err, dir }, 'claude: skipping unreadable project folder');
        }
      },
    );
    return found;
  }

  async #scan(): Promise<void> {
    const found = await this.#discover();
    const stats = new Map<string, { mtimeMs: number; size: number }>();
    await mapLimit(found, STAT_CONCURRENCY, async (f) => {
      try {
        const st = await stat(f.file);
        stats.set(f.file, { mtimeMs: st.mtimeMs, size: st.size });
      } catch (err) {
        this.#log?.debug({ err, file: f.file }, 'claude: cannot stat transcript');
      }
    });

    const next = new Map<string, FileEntry>();
    const changed: { id: string; file: string; folder: string; mtimeMs: number; size: number }[] = [];
    for (const f of found) {
      const st = stats.get(f.file);
      if (!st) continue;
      const cached = this.#entries.get(f.file);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) next.set(f.file, cached);
      else changed.push({ ...f, ...st });
    }

    await mapLimit(changed, SCAN_CONCURRENCY, async (f) => {
      try {
        const cached = this.#entries.get(f.file);
        // Transcripts are append-only: a found prompt/cwd stays valid while the file only grows.
        const head = cached && cached.head.complete && f.size > cached.size ? cached.head : await scanHead(f.file);
        const tail = await scanTailFor(head, f.file, f.size);
        next.set(f.file, { ...f, head, tail, summary: this.#summarize(f, head, tail) });
      } catch (err) {
        this.#log?.debug({ err, file: f.file }, 'claude: cannot read transcript');
      }
    });

    const byId = new Map<string, FileEntry>();
    for (const e of next.values()) {
      if (!e.summary) continue;
      const other = byId.get(e.id);
      if (!other || (other.summary && compareSummaries(e.summary, other.summary) < 0)) byId.set(e.id, e);
    }
    this.#entries = next;
    this.#byId = byId;
    for (const file of this.#messageCache.keys()) if (!next.has(file)) this.#messageCache.delete(file);
  }

  #summarize(f: { id: string; folder: string; mtimeMs: number }, head: HeadInfo, tail: TailInfo): SessionSummary | null {
    if (!head.hasMessages && tail.lastMessage === null) return null;
    return {
      id: f.id,
      cwd: head.cwd,
      project: projectName(head.cwd) ?? f.folder,
      title: pickTitle(head, tail),
      lastMessage: pickLastMessage(head, tail),
      updatedAt: pickUpdatedAt(head, tail, f.mtimeMs),
      status: 'idle',
    };
  }

  #loadMessages(file: string): Promise<SessionMessage[]> {
    const inflight = this.#loading.get(file);
    if (inflight) return inflight;
    const p = this.#loadMessagesNow(file).finally(() => this.#loading.delete(file));
    this.#loading.set(file, p);
    return p;
  }

  async #loadMessagesNow(file: string): Promise<SessionMessage[]> {
    const st = await stat(file);
    let e = this.#messageCache.get(file);
    if (e && e.mtimeMs === st.mtimeMs && e.size === st.size) {
      this.#touch(file, e);
      return e.messages;
    }
    // Grown → read only the new lines; shrunk or rewritten in place → rebuild.
    if (!e || st.size <= e.size) {
      e = { mtimeMs: 0, size: 0, offset: 0, messages: [], ids: new Set(), lastAt: null };
    }
    const entry = e;
    const fallbackAt = new Date(st.mtimeMs).toISOString();
    const res = await readRecordsForward(file, entry.offset, (rec, offset) => {
      const withdrawn = withdrawnIds(rec);
      if (withdrawn.length) this.#withdraw(entry, withdrawn);
      entry.lastAt = recordTimestamp(rec) ?? entry.lastAt;
      for (const m of normalizeRecord(rec, `line@${offset}`, entry.lastAt ?? fallbackAt)) {
        if (entry.ids.has(m.id)) continue;
        entry.ids.add(m.id);
        entry.messages.push(m);
      }
    });
    entry.offset = res.endOffset;
    entry.mtimeMs = st.mtimeMs;
    entry.size = st.size;
    this.#touch(file, entry);
    return entry.messages;
  }

  #withdraw(entry: MessageCacheEntry, uuids: string[]): void {
    const drop = new Set(uuids);
    const baseOf = (id: string) => {
      const i = id.indexOf('#');
      return i < 0 ? id : id.slice(0, i);
    };
    entry.messages = entry.messages.filter((m) => !drop.has(baseOf(m.id)));
  }

  #touch(file: string, e: MessageCacheEntry): void {
    this.#messageCache.delete(file);
    this.#messageCache.set(file, e);
    while (this.#messageCache.size > this.#messageCacheSize) {
      const oldest = this.#messageCache.keys().next().value;
      if (oldest === undefined) break;
      this.#messageCache.delete(oldest);
    }
  }
}
