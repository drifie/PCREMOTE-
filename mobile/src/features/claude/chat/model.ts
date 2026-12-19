/**
 * Pure logic of the chat view: message pages ↔ the inverted list, live-event cache patches, tool-row wording,
 * the header's status line, and the small Markdown subset Claude's replies use. No React — all unit-tested.
 */
import type { InfiniteData } from '@tanstack/react-query';
import type { DotTone, IconName } from '@/core/ui';
import { ApiError, type Paginated } from '@/shared/api';
import { photoCount } from '../attachments/model';
import type { PendingPermission, SessionMessage, SessionStatus } from '../types';

export type MessagePages = InfiniteData<Paginated<SessionMessage>>;

/** A message typed on this phone that the PC hasn't confirmed yet (or that failed to send). */
export interface PendingMessage {
  localId: string;
  text: string;
  at: string;
  state: 'sending' | 'failed';
  error?: string;
  /**
   * Failed only because the phone stopped waiting (client timeout): the PC may well have taken it — a resume can take
   * up to a minute. The PC's echo still settles such a bubble, and a retry checks the transcript first.
   */
  timedOut?: boolean;
  /** Photos sent with it: local URIs (for the bubble) + the PC's attachment ids (for a retry). */
  images?: PendingImage[];
}

export interface PendingImage {
  uri: string;
  id: string;
  /** Kept so a refused message can put its photos back in the strip (and upload them again if they expired). */
  name?: string;
  type?: string;
  bytes?: number;
}

/**
 * The PC refused the message itself (400: too many / too large photos, an expired photo, bad text): sending the same
 * thing again can't work, so the bubble goes and its text and photos return to the composer. Network trouble, 409s
 * and 5xx stay as a "Not sent · Tap to try again" bubble.
 */
export function isRefused(err: unknown): err is ApiError {
  return err instanceof ApiError && (err.status === 400 || err.status === 413);
}

/** The refused message's text back in the composer, before anything typed since. */
export function restoredDraft(sent: string, current: string): string {
  if (!sent.trim()) return current;
  return current.trim() ? `${sent}\n${current}` : sent;
}

/** One row of the chat list. */
export type ChatItem =
  | { kind: 'message'; key: string; message: SessionMessage }
  | { kind: 'pending'; key: string; pending: PendingMessage };

/**
 * Pages come newest page first, each page oldest → newest. The inverted list wants newest first overall,
 * de-duplicated by id (a live message can also arrive in a refetched page).
 */
export function newestFirst(data: MessagePages | undefined): SessionMessage[] {
  const out: SessionMessage[] = [];
  const seen = new Set<string>();
  for (const page of data?.pages ?? []) {
    for (let i = page.items.length - 1; i >= 0; i--) {
      const m = page.items[i];
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(m);
    }
  }
  return out;
}

/**
 * Row wrappers are cached per message / pending object: the same message gives the SAME ChatItem every time, so the
 * memoised MessageRow skips re-rendering (and re-parsing Markdown) for every visible row on each live event.
 */
const messageRows = new WeakMap<SessionMessage, ChatItem>();
const pendingRows = new WeakMap<PendingMessage, ChatItem>();

function messageRow(m: SessionMessage): ChatItem {
  let row = messageRows.get(m);
  if (!row) messageRows.set(m, (row = { kind: 'message', key: m.id, message: m }));
  return row;
}

function pendingRow(p: PendingMessage): ChatItem {
  let row = pendingRows.get(p);
  if (!row) pendingRows.set(p, (row = { kind: 'pending', key: p.localId, pending: p }));
  return row;
}

/** Rows for the inverted list: unsent messages at the very bottom (newest), then the conversation. */
export function chatItems(messages: readonly SessionMessage[], pending: readonly PendingMessage[]): ChatItem[] {
  const rows: ChatItem[] = [];
  for (let i = pending.length - 1; i >= 0; i--) rows.push(pendingRow(pending[i]));
  for (const m of messages) rows.push(messageRow(m));
  return rows;
}

export function hasMessage(data: MessagePages | undefined, id: string): boolean {
  return !!data?.pages.some((p) => p.items.some((m) => m.id === id));
}

/**
 * A live message → appended to the newest page. Returns the same object when it is already there (no re-render),
 * and undefined when nothing is loaded yet (the first fetch will include it).
 */
export function appendMessage(data: MessagePages | undefined, m: SessionMessage): MessagePages | undefined {
  if (!data || data.pages.length === 0) return data;
  if (hasMessage(data, m.id)) return data;
  const [first, ...rest] = data.pages;
  return { ...data, pages: [{ ...first, items: [...first.items, m] }, ...rest] };
}

/**
 * Merge a freshly fetched newest page (after a reconnect) into the loaded history without refetching older pages.
 * Pages are newest first; items inside a page are oldest → newest. Loaded page-0 messages older than the fresh page
 * stay in front of it, the older pages stay as they are. If more messages arrived than one page holds (no overlap with
 * what is loaded) the history can't be joined: start again from the newest page. A fresh page without a cursor is
 * the whole transcript.
 */
export function mergeNewestPage(old: MessagePages, fresh: Paginated<SessionMessage>): MessagePages {
  const first = old.pages[0];
  if (!first || !fresh.nextCursor) return { pages: [fresh], pageParams: [old.pageParams[0] ?? null] };
  const freshIds = new Set(fresh.items.map((m) => m.id));
  const join = first.items.findIndex((m) => freshIds.has(m.id));
  if (join < 0) {
    const known = old.pages.some((p) => p.items.some((m) => freshIds.has(m.id)));
    if (!known) return { pages: [fresh], pageParams: [old.pageParams[0] ?? null] };
    // The fresh page reaches into page 1 or deeper (page 0 was short): it replaces page 0 entirely.
    return {
      pages: [{ ...first, items: fresh.items }, ...old.pages.slice(1).map((p) => ({ ...p, items: p.items.filter((m) => !freshIds.has(m.id)) }))],
      pageParams: old.pageParams,
    };
  }
  return { pages: [{ ...first, items: [...first.items.slice(0, join), ...fresh.items] }, ...old.pages.slice(1)], pageParams: old.pageParams };
}

/** To match an echoed message with the bubble we drew. The composer sends trimmed text and the server keeps it as sent; trimming both sides is only a safety margin. */
function sameText(a: string, b: string): boolean {
  return a.trim() === b.trim();
}

/** Does the PC's echo belong to this bubble? Same text, or — for a photo-only message — "[Image]" / "[N images]". */
function echoes(p: PendingMessage, echoed: SessionMessage): boolean {
  if (p.text.trim()) return sameText(p.text, echoed.text);
  const n = p.images?.length ?? 0;
  return n > 0 && photoCount(echoed.text) === n;
}

/** Can this bubble still be settled by the PC's echo? Sending, or failed only because the phone stopped waiting. */
function awaitingEcho(p: PendingMessage): boolean {
  return p.state === 'sending' || (p.state === 'failed' && !!p.timedOut);
}

/** Index of the oldest bubble (still sending, or timed out) the echoed user message settles, or -1. */
export function findEcho(pending: readonly PendingMessage[], echoed: SessionMessage): number {
  if (echoed.role !== 'user') return -1;
  return pending.findIndex((p) => awaitingEcho(p) && echoes(p, echoed));
}

/** How far the PC's clock may be off the phone's when matching a timed-out bubble against the transcript. */
const DELIVERED_SKEW_MS = 2 * 60_000;

/**
 * Before retrying a bubble that timed out: did the PC take it after all? The newest user message in the transcript
 * (newest first, as from newestFirst) with the same text, written no earlier than the bubble (minus clock skew).
 */
export function deliveredCopy(messages: readonly SessionMessage[], p: PendingMessage): SessionMessage | undefined {
  const sent = Date.parse(p.at);
  for (const m of messages) {
    const at = Date.parse(m.at);
    if (Number.isFinite(sent) && Number.isFinite(at) && at < sent - DELIVERED_SKEW_MS) return undefined;
    if (m.role === 'user' && echoes(p, m)) return m;
  }
  return undefined;
}

/**
 * The PC echoed a user message (claude.message): drop the oldest still-sending bubble with that text, so the
 * conversation never shows it twice while the POST is still on its way back.
 */
export function settleEcho(pending: readonly PendingMessage[], echoed: SessionMessage): PendingMessage[] {
  const i = findEcho(pending, echoed);
  if (i < 0) return pending as PendingMessage[];
  return [...pending.slice(0, i), ...pending.slice(i + 1)];
}

// ---------------------------------------------------------------- header status

const BUSY: ReadonlySet<SessionStatus> = new Set(['running', 'waiting_approval']);

export function isBusy(status: SessionStatus | undefined): boolean {
  return !!status && BUSY.has(status);
}

/** The effective status: a pending question means "needs you" even before the status event arrives. */
export function chatStatus(status: SessionStatus | undefined, permission: PendingPermission | undefined): SessionStatus | undefined {
  return permission ? 'waiting_approval' : status;
}

const STATUS_LINE: Record<SessionStatus, { text: string; tone: DotTone }> = {
  running: { text: 'Running', tone: 'green' },
  waiting_approval: { text: 'Needs you', tone: 'amber' },
  idle: { text: 'Idle', tone: 'grey' },
  done: { text: 'Done', tone: 'grey' },
  error: { text: 'Stopped with an error', tone: 'red' },
  stopped: { text: 'Stopped', tone: 'grey' },
};

/** The small coloured line under the title: "Needs you" (amber), "Running" (green), "Idle" … */
export function statusLine(status: SessionStatus | undefined): { text: string; tone: DotTone } | null {
  return status ? STATUS_LINE[status] ?? null : null;
}

// ---------------------------------------------------------------- tool rows

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function host(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url.trim());
  return m ? m[1] : url;
}

/** The server's fallback text for a call without a description: "Tool: input" or just "Tool". */
function isDefaultText(m: SessionMessage): boolean {
  const name = m.toolName ?? '';
  const t = m.text.trim();
  return !t || t === name || t === `${name}: ${m.toolInput ?? ''}`.trim();
}

export interface ToolView {
  icon: IconName;
  /** "Edited invoice.ts", "Ran the build · passed", "Searched for TODO". */
  label: string;
  /** What the expanded row shows: the full one-line input (command, path, pattern…). */
  detail: string;
  /** Caption above the detail: "Command", "File", "Search", "Input". */
  detailLabel: string;
}

/** How a tool call reads in the chat: past tense, short, with the file name rather than the whole path. */
export function toolView(m: SessionMessage): ToolView {
  const name = m.toolName ?? 'Tool';
  const input = (m.toolInput ?? '').trim();
  const described = !isDefaultText(m);
  const own = m.text.trim();
  switch (name) {
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return { icon: 'pencil', label: input ? `Edited ${basename(input)}` : 'Edited a file', detail: input, detailLabel: 'File' };
    case 'Write':
      return { icon: 'pencil', label: input ? `Wrote ${basename(input)}` : 'Wrote a file', detail: input, detailLabel: 'File' };
    case 'Read':
      return { icon: 'doc.text', label: input ? `Read ${basename(input)}` : 'Read a file', detail: input, detailLabel: 'File' };
    case 'Bash':
    case 'PowerShell':
      return { icon: 'play.circle', label: described ? own : input ? `Ran ${input}` : 'Ran a command', detail: input, detailLabel: 'Command' };
    case 'Grep':
    case 'Glob':
      return { icon: 'magnifyingglass', label: input ? `Searched for ${input}` : 'Searched the files', detail: input, detailLabel: 'Search' };
    case 'WebSearch':
      return { icon: 'magnifyingglass', label: input ? `Searched the web for “${input}”` : 'Searched the web', detail: input, detailLabel: 'Search' };
    case 'WebFetch':
      return { icon: 'link', label: input ? `Opened ${host(input)}` : 'Opened a web page', detail: input, detailLabel: 'Address' };
    case 'Task':
    case 'Agent':
      return { icon: 'sparkles', label: described ? own : input || 'Ran a helper agent', detail: input, detailLabel: 'Task' };
    case 'TodoWrite':
      return { icon: 'checkmark.circle.fill', label: 'Updated the to-do list', detail: input, detailLabel: 'To-dos' };
    default:
      return { icon: 'chevron.left.forwardslash.chevron.right', label: described ? own : `Used ${name}`, detail: input, detailLabel: 'Input' };
  }
}

// ---------------------------------------------------------------- Markdown subset

export type Inline = { kind: 'text' | 'bold' | 'code'; text: string };
export type Block =
  | { kind: 'paragraph'; inline: Inline[] }
  | { kind: 'heading'; inline: Inline[] }
  | { kind: 'bullet'; marker: string; inline: Inline[] }
  | { kind: 'code'; text: string; lang: string };

/** `code` and **bold** inside one line of text (everything else stays literal). */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ kind: 'code', text: m[1] });
    else out.push({ kind: 'bold', text: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/**
 * The Markdown Claude writes most: ``` fenced code, # headings, - / * / 1. list items, paragraphs (blank-line
 * separated; single newlines kept). Anything else is shown as plain text — never dropped.
 */
export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    const t = para.join('\n').trim();
    if (t) blocks.push({ kind: 'paragraph', inline: parseInline(t) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
      blocks.push({ kind: 'code', text: code.join('\n'), lang: fence[1] });
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', inline: parseInline(heading[1].trim()) });
      continue;
    }
    const bullet = /^\s*([-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      flush();
      const marker = /^\d/.test(bullet[1]) ? bullet[1].replace(')', '.') : '•';
      blocks.push({ kind: 'bullet', marker, inline: parseInline(bullet[2]) });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}
