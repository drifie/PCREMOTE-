import { classifyRecord, MAX_MESSAGE_TEXT, type ClassifiedMessage } from '../sessions/normalize.ts';
import { preview, truncate } from '../text.ts';
import type { SessionMessage } from '../sessions/types.ts';
import type { SDKMessage } from './types.ts';

/**
 * Turns live SDK stream messages into the same normalized messages the history list produces,
 * by shaping them like transcript records and reusing the history classifier. Ids are the SDK
 * uuids, which are also the transcript uuids, so live and history messages can be merged.
 */

type Rec = Record<string, unknown>;

/**
 * The prompt we pushed into the session, as a normalized message (classified like history).
 * `content` is the SDK user content: a string, or text/image blocks (attachments).
 */
export function promptMessages(uuid: string, content: string | readonly unknown[], at: string): ClassifiedMessage[] {
  return classifyRecord({ type: 'user', uuid, timestamp: at, message: { role: 'user', content } }, uuid, at);
}

/** Error text of a result message (empty for a successful turn). */
export function resultErrorText(msg: SDKMessage): string {
  if (msg.type !== 'result') return '';
  if (msg.subtype === 'success') return msg.is_error ? (msg.result ?? '').trim() || 'Claude reported an error' : '';
  const errors = Array.isArray(msg.errors) ? msg.errors.filter((e) => typeof e === 'string' && e.trim()) : [];
  if (errors.length) return errors.join('\n');
  switch (msg.subtype) {
    case 'error_max_turns':
      return 'Stopped: too many turns';
    case 'error_max_budget_usd':
      return 'Stopped: budget limit reached';
    default:
      return 'Claude stopped with an error';
  }
}

/**
 * Normalized messages for one SDK stream message. User echoes and tool results are skipped
 * (our own prompts are published when pushed), subagent output (parent_tool_use_id) is skipped
 * like sidechains in history, and failed turns become a system message.
 */
export function liveMessages(msg: SDKMessage, fallbackId: string, at: string): SessionMessage[] {
  const m = msg as unknown as Rec;
  const uuid = typeof m.uuid === 'string' && m.uuid ? m.uuid : fallbackId;
  switch (msg.type) {
    case 'assistant': {
      if (msg.parent_tool_use_id) return [];
      const rec = {
        type: 'assistant',
        uuid,
        timestamp: at,
        message: msg.message,
        isSidechain: false,
        ...(msg.error ? { isApiErrorMessage: true } : {}),
      };
      return classifyRecord(rec, uuid, at).map((c) => c.message);
    }
    case 'system': {
      if (msg.subtype !== 'compact_boundary') return [];
      return classifyRecord({ type: 'system', subtype: 'compact_boundary', uuid, timestamp: at }, uuid, at).map(
        (c) => c.message,
      );
    }
    case 'result': {
      const err = resultErrorText(msg);
      if (!err) return [];
      return [{ id: uuid, role: 'system', text: truncate(err.trim(), MAX_MESSAGE_TEXT), at }];
    }
    default:
      return [];
  }
}

/** The final text of a result message, bounded for events and notifications. */
export function resultText(msg: SDKMessage): string {
  if (msg.type !== 'result') return '';
  const err = resultErrorText(msg);
  if (err) return truncate(err.trim(), MAX_MESSAGE_TEXT);
  return msg.subtype === 'success' && typeof msg.result === 'string' ? truncate(msg.result.trim(), MAX_MESSAGE_TEXT) : '';
}

/** One-line preview for the session list (lastMessage). */
export function lastMessagePreview(m: SessionMessage): string | undefined {
  if (m.role !== 'user' && m.role !== 'assistant') return undefined;
  const p = preview(m.text, 200);
  return p || undefined;
}
