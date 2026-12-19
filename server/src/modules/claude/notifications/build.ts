import type { Notification } from '../../../shared/types.ts';
import { SESSION_ID_RE } from '../sessions/session-index.ts';
import { preview } from '../text.ts';

/**
 * Pure mapping from the section's bus events to phone notifications (Wave D · Claude notifications).
 * Bus payloads are typed `unknown`, so every field is checked here: a malformed event yields null
 * (no notification) instead of a broken or misleading one.
 */

export const APPROVAL_TITLE = 'Claude needs approval';
export const FINISHED_TITLE = 'Claude finished';

/** Length limits of the visible text (the lock screen shows ~2 lines anyway). */
export const MAX_TOOL_CHARS = 60;
export const MAX_PROJECT_CHARS = 60;
export const MAX_RESULT_CHARS = 180;
/** Longest turn id accepted for de-duplication (SDK uuids are 36). */
export const MAX_TURN_ID_CHARS = 128;

/** Ids of approval requests (randomUUID in the broker) — kept loose but bounded and URL-safe. */
const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** C0/C1 control characters (except whitespace, collapsed later) and Unicode bidi controls. */
const UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** Fallback bodies when Claude produced no result text. */
export const EMPTY_RESULT_BODY = 'Done';
export const EMPTY_ERROR_BODY = 'Claude stopped with an error';

/** Tap target of every Claude notification: opens the session's chat on the phone. */
export function sessionUrl(sessionId: string): string {
  return `pcremote://claude/session/${encodeURIComponent(sessionId)}`;
}

/** True for ids the session list / chat routes accept (also keeps the tap URL well-formed). */
export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_RE.test(value);
}

/**
 * Text that is safe to show on a lock screen: control characters and bidi overrides removed
 * (they could fake or hide parts of the line), whitespace collapsed, cut to `max` characters.
 */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // Bound the work on huge strings before the regex pass; preview() bounds it again.
  const head = value.length > max * 8 ? value.slice(0, max * 8) : value;
  const stripped = head.replace(UNSAFE_CHARS, '');
  return preview(stripped, max);
}

function record(data: unknown): Record<string, unknown> | null {
  return data !== null && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
}

/** A `claude.permission.requested` payload, reduced to what the notification needs. */
export interface ApprovalEvent {
  requestId: string;
  sessionId: string;
  notification: Notification;
}

/**
 * `claude.permission.requested` → `claude_approval` "Claude needs approval", body "<tool> in <project>".
 * Returns null for malformed payloads.
 */
export function approvalNotification(data: unknown): ApprovalEvent | null {
  const d = record(data);
  if (!d) return null;
  const requestId = d.id;
  const sessionId = d.sessionId;
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId) || !isSessionId(sessionId)) return null;
  const tool = cleanText(d.toolName, MAX_TOOL_CHARS) || 'A tool';
  const project = cleanText(d.project, MAX_PROJECT_CHARS);
  return {
    requestId,
    sessionId,
    notification: {
      category: 'claude_approval',
      title: APPROVAL_TITLE,
      body: project ? `${tool} in ${project}` : tool,
      url: sessionUrl(sessionId),
      group: sessionId,
    },
  };
}

/** A `claude.session.finished` payload, reduced to what the notification needs. */
export interface FinishedEvent {
  sessionId: string;
  /** Id of the turn that ended (SessionFinishedEvent.turnId); null when the payload has none. */
  turnId: string | null;
  /** The owner pressed stop on the phone — no notification for something they just did. */
  stopped: boolean;
  notification: Notification;
}

/**
 * `claude.session.finished` → `claude_finished` "Claude finished", body = short result.
 * Returns null for malformed payloads.
 */
export function finishedNotification(data: unknown): FinishedEvent | null {
  const d = record(data);
  if (!d) return null;
  const sessionId = d.id;
  if (!isSessionId(sessionId)) return null;
  const isError = d.isError === true;
  const body = cleanText(d.result, MAX_RESULT_CHARS) || (isError ? EMPTY_ERROR_BODY : EMPTY_RESULT_BODY);
  const turnId = typeof d.turnId === 'string' && d.turnId.length > 0 && d.turnId.length <= MAX_TURN_ID_CHARS ? d.turnId : null;
  return {
    sessionId,
    turnId,
    stopped: d.stopped === true,
    notification: {
      category: 'claude_finished',
      title: FINISHED_TITLE,
      body,
      url: sessionUrl(sessionId),
      group: sessionId,
    },
  };
}
