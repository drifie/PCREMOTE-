import { preview } from '../text.ts';
import { readRecordsBackward, readRecordsForward } from './jsonl.ts';
import { classifyRecord, recordCwd, recordTimestamp, recordTitleHint } from './normalize.ts';

/**
 * Cheap per-file summary for the session list without parsing whole transcripts:
 * - the HEAD is streamed only until the first real prompt and the cwd are found;
 * - the TAIL is read backwards (bounded) for the last message and last activity time.
 */

export const TITLE_MAX = 120;
export const LAST_MESSAGE_MAX = 200;
/** How far back from the end to look for the last message. */
export const TAIL_MAX_BYTES = 4 * 1024 * 1024;
/** One wider retry when the first tail window held no message (e.g. huge tool output at the end). */
export const TAIL_RETRY_MAX_BYTES = 16 * 1024 * 1024;

export interface HeadInfo {
  cwd: string | null;
  /** First real user prompt (already a ≤120-char preview). */
  firstPrompt: string | null;
  /** First slash-command / shell input, used when there is no real prompt. */
  firstCommand: string | null;
  /** Old-style summary record or AI title, used when there is no real prompt. */
  titleHint: string | null;
  /** Whether any conversation message was seen. */
  hasMessages: boolean;
  /**
   * Last user/assistant text seen while scanning. Only the newest text of the file when the scan
   * read the whole file (`complete === false`); otherwise it is at best the first prompt.
   */
  lastText: string | null;
  lastTimestamp: string | null;
  /**
   * True when the scan stopped early because the first prompt and the cwd were both found; such a
   * head stays valid while the append-only file grows. False means the scan read the whole file
   * without finding both, so it must be redone when the file changes.
   */
  complete: boolean;
}

export interface TailInfo {
  lastMessage: string | null;
  lastTimestamp: string | null;
  aiTitle: string | null;
}

export async function scanHead(file: string): Promise<HeadInfo> {
  const head: HeadInfo = {
    cwd: null,
    firstPrompt: null,
    firstCommand: null,
    titleHint: null,
    hasMessages: false,
    lastText: null,
    lastTimestamp: null,
    complete: false,
  };
  const fallbackAt = new Date(0).toISOString();
  const res = await readRecordsForward(file, 0, (rec, offset) => {
    head.cwd ??= recordCwd(rec) ?? null;
    head.lastTimestamp = recordTimestamp(rec) ?? head.lastTimestamp;
    const hint = recordTitleHint(rec);
    if (hint && (head.titleHint === null || hint.source === 'ai-title')) head.titleHint = hint.text;
    for (const c of classifyRecord(rec, `line@${offset}`, fallbackAt)) {
      head.hasMessages = true;
      if (c.kind === 'prompt' || c.kind === 'command' || c.kind === 'reply') head.lastText = c.message.text;
      if (c.kind === 'prompt' && head.firstPrompt === null) head.firstPrompt = preview(c.message.text, TITLE_MAX);
      if (c.kind === 'command' && head.firstCommand === null) head.firstCommand = preview(c.message.text, TITLE_MAX);
    }
    if (head.firstPrompt !== null && head.cwd !== null) return false;
  });
  head.complete = res.stopped;
  if (head.lastText !== null) head.lastText = preview(head.lastText, LAST_MESSAGE_MAX);
  return head;
}

export async function scanTail(file: string, size: number, maxBytes: number = TAIL_MAX_BYTES): Promise<TailInfo> {
  const tail: TailInfo = { lastMessage: null, lastTimestamp: null, aiTitle: null };
  const fallbackAt = new Date(0).toISOString();
  await readRecordsBackward(file, size, maxBytes, (rec, offset) => {
    tail.lastTimestamp ??= recordTimestamp(rec) ?? null;
    if (tail.aiTitle === null) {
      const hint = recordTitleHint(rec);
      if (hint?.source === 'ai-title') tail.aiTitle = hint.text;
    }
    if (tail.lastMessage === null) {
      const msgs = classifyRecord(rec, `line@${offset}`, fallbackAt);
      for (let i = msgs.length - 1; i >= 0; i--) {
        const k = msgs[i].kind;
        if (k === 'prompt' || k === 'command' || k === 'reply') {
          tail.lastMessage = preview(msgs[i].message.text, LAST_MESSAGE_MAX);
          break;
        }
      }
    }
    // The AI title is only a fallback; don't keep reading just for it.
    if (tail.lastMessage !== null && tail.lastTimestamp !== null) return false;
  });
  return tail;
}

/**
 * Tail scan for the session list: when the default window holds no message, the file is larger
 * than the window, and the head cannot stand in (it stopped early, so its lastText is stale),
 * retry once with a wider window.
 */
export async function scanTailFor(
  head: HeadInfo,
  file: string,
  size: number,
  maxBytes: number = TAIL_MAX_BYTES,
  retryMaxBytes: number = TAIL_RETRY_MAX_BYTES,
): Promise<TailInfo> {
  const tail = await scanTail(file, size, maxBytes);
  if (tail.lastMessage !== null || !head.complete || size <= maxBytes || retryMaxBytes <= maxBytes) return tail;
  const wider = await scanTail(file, size, retryMaxBytes);
  return { ...wider, aiTitle: wider.aiTitle ?? tail.aiTitle };
}

/**
 * Newest user/assistant text for the list. The head's lastText is used only when the head scan read
 * the whole file; a head that stopped early holds at best the first prompt, not the newest message.
 */
export function pickLastMessage(head: HeadInfo, tail: TailInfo | null): string {
  return tail?.lastMessage ?? (head.complete ? null : head.lastText) ?? '';
}

/**
 * Last activity time for the list. Like pickLastMessage, the head's lastTimestamp is trusted only
 * when the head scan read the whole file; a head that stopped early holds at best the first prompt's
 * time. When the tail windows held no complete line either (a final line bigger than the window),
 * fall back to the file's mtime, which is the time of the last append.
 */
export function pickUpdatedAt(head: HeadInfo, tail: TailInfo | null, mtimeMs: number): string {
  return tail?.lastTimestamp ?? (head.complete ? null : head.lastTimestamp) ?? new Date(mtimeMs).toISOString();
}

/** Title per the spec: first real prompt, else AI title / summary, else first command. */
export function pickTitle(head: HeadInfo, tail: TailInfo | null): string {
  return preview(head.firstPrompt ?? tail?.aiTitle ?? head.titleHint ?? head.firstCommand ?? 'Untitled session', TITLE_MAX);
}
