import { ApiError } from '../errors.ts';
import { preview, toIso, truncate } from '../text.ts';
import { MAX_MESSAGE_TEXT, classifyRecord } from './normalize.ts';
import type { OpenCodeClient, OpenCodeLogger } from '../live/opencode-client.ts';
import { isOpenCodeNotFound } from '../live/opencode-client.ts';
import {
  applyLiveSummary,
  compareSummaries,
  decodeSessionCursor,
  encodeSessionCursor,
  mergeMessages,
  projectName,
  sessionFromLive,
  SESSION_ID_RE,
} from './session-index.ts';
import type {
  ListQuery,
  MessagesQuery,
  Page,
  SessionMessage,
  SessionOverlay,
  SessionSource,
  SessionSummary,
} from './types.ts';

/**
 * OpenCode-backed session history: lists ALL sessions OpenCode knows (not only ones this
 * program started), overlays the live SessionManager state, and converts OpenCode's raw
 * message records into the phone's normalized SessionMessage shapes (reusing the same
 * classifier as live stream messages so ids and text line up).
 */

export interface OpenCodeSessionSourceOptions {
  client: OpenCodeClient;
  log?: OpenCodeLogger;
}

type Rec = Record<string, unknown>;

interface RawSessionInfo extends Rec {
  id: string;
  title?: unknown;
  time?: unknown;
  location?: unknown;
}

function isObj(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isoOr(value: unknown, fallback: string): string {
  return toIso(value) ?? fallback;
}

/** Normalized phone messages for one raw OpenCode message record (oldest → newest order kept). */
export function openCodeMessages(raw: unknown, fallbackAt: string): SessionMessage[] {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id) return [];
  const id = raw.id;
  const at = isoOr(isObj(raw.time) ? raw.time.created : undefined, fallbackAt);
  switch (raw.type) {
    case 'user': {
      const text = typeof raw.text === 'string' ? raw.text : '';
      const files = Array.isArray(raw.files) ? raw.files : [];
      const content: unknown[] = [];
      for (let i = 0; i < files.length; i++) {
        content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '' } });
      }
      content.push({ type: 'text', text });
      return classifyRecord({ type: 'user', uuid: id, timestamp: at, message: { role: 'user', content } }, id, at).map(
        (c) => c.message,
      );
    }
    case 'assistant': {
      const blocks: unknown[] = [];
      if (Array.isArray(raw.content)) {
        for (const c of raw.content) {
          if (!isObj(c)) continue;
          if (c.type === 'text' && typeof c.text === 'string') {
            if (c.text.trim()) blocks.push({ type: 'text', text: c.text });
          } else if (c.type === 'tool' && typeof c.name === 'string') {
            const state = isObj(c.state) ? c.state : undefined;
            const input = state ? (state.input ?? {}) : {};
            blocks.push({ type: 'tool_use', id: typeof c.id === 'string' ? c.id : '', name: c.name, input });
          }
        }
      }
      if (blocks.length) {
        return classifyRecord(
          { type: 'assistant', uuid: id, timestamp: at, message: { role: 'assistant', content: blocks } },
          id,
          at,
        ).map((c) => c.message);
      }
      // A failed assistant turn: show its structured error like a system note.
      const errMsg = isObj(raw.error) && typeof raw.error.message === 'string' ? raw.error.message.trim() : '';
      if (errMsg) return [{ id, role: 'system', text: truncate(errMsg, MAX_MESSAGE_TEXT), at }];
      return [];
    }
    case 'compaction': {
      if (raw.status === 'completed' || raw.status === undefined) {
        return classifyRecord({ type: 'system', subtype: 'compact_boundary', uuid: id, timestamp: at }, id, at).map(
          (c) => c.message,
        );
      }
      return [];
    }
    default:
      return [];
  }
}

export class OpenCodeSessionSource implements SessionSource {
  #client: OpenCodeClient;
  #log: OpenCodeLogger | undefined;
  #overlay: SessionOverlay | null = null;

  constructor(opts: OpenCodeSessionSourceOptions) {
    this.#client = opts.client;
    this.#log = opts.log;
  }

  setOverlay(overlay: SessionOverlay | null): void {
    this.#overlay = overlay;
  }

  clear(): void {
    // No filesystem caches to drop.
  }

  async list(query: ListQuery): Promise<Page<SessionSummary>> {
    const after = query.cursor ? decodeSessionCursor(query.cursor) : null;
    const infos = await this.#fetchAllSessions();
    let active: Rec = {};
    try {
      const res = await this.#client.get<{ data?: unknown }>('/api/session/active');
      if (isObj(res) && isObj(res.data)) active = res.data;
    } catch (err) {
      this.#log?.warn?.({ err }, 'claude: could not read OpenCode active sessions');
    }

    const out = new Map<string, SessionSummary>();
    for (const info of infos) {
      const s = this.#toSummary(info);
      out.set(s.id, active[s.id] ? { ...s, status: 'running' } : s);
    }
    for (const live of this.#overlay?.list() ?? []) {
      const h = out.get(live.id);
      out.set(live.id, h ? applyLiveSummary(h, live) : sessionFromLive(live));
    }
    let items = [...out.values()];
    const q = query.q?.trim().toLowerCase();
    if (q) {
      items = items.filter((s) =>
        [s.title, s.lastMessage, s.project, s.cwd ?? '', s.id].some((f) => f.toLowerCase().includes(q)),
      );
    }
    items.sort(compareSummaries);
    if (after) {
      items = items.filter(
        (s) => s.updatedAt < after.updatedAt || (s.updatedAt === after.updatedAt && s.id > after.id),
      );
    }
    const page = items.slice(0, query.limit);
    const nextCursor = items.length > page.length && page.length > 0 ? encodeSessionCursor(page[page.length - 1]) : null;
    return { items: page, nextCursor };
  }

  async get(id: string): Promise<SessionSummary | null> {
    if (!SESSION_ID_RE.test(id)) return null;
    let info: RawSessionInfo | null = null;
    try {
      const res = await this.#client.get<{ data?: unknown }>(`/api/session/${encodeURIComponent(id)}`);
      if (isObj(res) && isObj(res.data) && typeof res.data.id === 'string') info = res.data as RawSessionInfo;
    } catch (err) {
      if (!isOpenCodeNotFound(err)) throw err;
    }
    const live = this.#overlay?.get(id);
    if (info) {
      const s = this.#toSummary(info);
      return live ? applyLiveSummary(s, live) : s;
    }
    return live ? sessionFromLive(live) : null;
  }

  async locate(id: string): Promise<{ file: string; cwd: string | null } | null> {
    const s = await this.get(id);
    return s ? { file: '', cwd: s.cwd } : null;
  }

  async messages(id: string, query: MessagesQuery): Promise<Page<SessionMessage> | null> {
    if (!SESSION_ID_RE.test(id)) return null;
    const live = this.#overlay?.messages?.(id) ?? [];
    let history: SessionMessage[] | null = null;
    try {
      history = await this.#fetchAllMessages(id);
    } catch (err) {
      if (!isOpenCodeNotFound(err)) throw err;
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

  // ---- internals ----

  #toSummary(info: RawSessionInfo): SessionSummary {
    const loc = isObj(info.location) ? info.location : undefined;
    const cwd = loc && typeof loc.directory === 'string' && loc.directory.trim() ? loc.directory : null;
    const time = isObj(info.time) ? info.time : undefined;
    const updatedAt =
      toIso(time?.updated) ?? toIso(time?.created) ?? new Date(0).toISOString();
    const rawTitle = typeof info.title === 'string' ? info.title : '';
    const title = preview(rawTitle, 120) || 'New session';
    return {
      id: info.id,
      cwd,
      project: projectName(cwd) ?? cwd ?? 'OpenCode',
      title,
      lastMessage: '',
      updatedAt,
      status: 'idle',
    };
  }

  /** Every session OpenCode knows, following its own pagination cursors. */
  async #fetchAllSessions(): Promise<RawSessionInfo[]> {
    const out: RawSessionInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 500; page++) {
      const qs = cursor ? `limit=200&cursor=${encodeURIComponent(cursor)}` : 'limit=200&order=desc';
      const res = await this.#client.get<{ data?: unknown; cursor?: unknown }>(`/api/session?${qs}`);
      const data = isObj(res) && Array.isArray(res.data) ? res.data : [];
      for (const info of data) {
        if (isObj(info) && typeof info.id === 'string' && info.id) out.push(info as RawSessionInfo);
      }
      const cur = isObj(res) && isObj(res.cursor) ? res.cursor : undefined;
      const next = cur && typeof cur.next === 'string' ? cur.next : undefined;
      if (!next || next === cursor || data.length === 0) break;
      cursor = next;
    }
    return out;
  }

  /** All normalized messages of a session, oldest → newest (raw pages are fetched newest first). */
  async #fetchAllMessages(id: string): Promise<SessionMessage[]> {
    const rawNewestFirst: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 500; page++) {
      const qs = cursor ? `limit=200&cursor=${encodeURIComponent(cursor)}` : 'limit=200&order=desc';
      const res = await this.#client.get<{ data?: unknown; cursor?: unknown }>(
        `/api/session/${encodeURIComponent(id)}/message?${qs}`,
      );
      const data = isObj(res) && Array.isArray(res.data) ? res.data : [];
      rawNewestFirst.push(...data);
      const cur = isObj(res) && isObj(res.cursor) ? res.cursor : undefined;
      const next = cur && typeof cur.next === 'string' ? cur.next : undefined;
      if (!next || next === cursor || data.length === 0) break;
      cursor = next;
    }
    const fallbackAt = new Date().toISOString();
    const out: SessionMessage[] = [];
    for (let i = rawNewestFirst.length - 1; i >= 0; i--) {
      out.push(...openCodeMessages(rawNewestFirst[i], fallbackAt));
    }
    return out;
  }
}
