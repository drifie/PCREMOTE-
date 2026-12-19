import type { SessionMessage, SessionStatus, SessionSummary } from '../sessions/types.ts';

/**
 * Types of the live session manager (Wave B · New session).
 * Formerly imported from the Claude Agent SDK; kept local so the server does not depend on it.
 */

export interface PermissionUpdate {
  type?: string;
  rules?: Array<{ toolName: string; ruleContent?: string }>;
  behavior?: 'allow' | 'deny' | 'ask';
  destination?: string;
  [key: string]: unknown;
}

export interface PermissionResult {
  behavior: 'allow' | 'deny';
  updatedInput?: Record<string, unknown>;
  updatedPermissions?: PermissionUpdate[];
  message?: string;
  decisionClassification?: string;
  toolUseID?: string;
  [key: string]: unknown;
}

export type UserContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };

export interface SDKUserMessage {
  type: 'user';
  message: { role: 'user'; content: string | UserContentBlock[] };
  parent_tool_use_id?: string | null;
  uuid?: string;
  session_id?: string;
  [key: string]: unknown;
}

export interface SDKMessage {
  type: 'assistant' | 'user' | 'system' | 'result' | string;
  subtype?: string;
  uuid?: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  message?: { role?: string; content?: unknown };
  result?: string;
  is_error?: boolean;
  errors?: string[];
  duration_ms?: number;
  total_cost_usd?: number;
  error?: unknown;
  [key: string]: unknown;
}

export interface QueryOptions {
  cwd?: string;
  resume?: string;
  abortController?: AbortController;
  settingSources?: string[];
  systemPrompt?: unknown;
  canUseTool?: (
    toolName: string,
    input: Record<string, unknown>,
    options: {
      signal: AbortSignal;
      suggestions?: PermissionUpdate[];
      toolUseID?: string;
      title?: string;
      decisionReason?: string;
      blockedPath?: string;
      requestId?: string;
    },
  ) => Promise<PermissionResult>;
  [key: string]: unknown;
}

/** What the manager needs from the SDK's `Query` object. */
export interface QueryHandle extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  close(): void;
}

/** The SDK's `query()` — injected so tests use a fake and never start a real Claude session. */
export type QueryFn = (params: {
  prompt: AsyncIterable<SDKUserMessage>;
  options: QueryOptions;
}) => QueryHandle | Promise<QueryHandle>;

/** One tool-permission question from a live session (input of the PermissionBroker). */
export interface PermissionRequest {
  sessionId: string;
  cwd: string;
  toolName: string;
  input: Record<string, unknown>;
  /** The SDK's "always allow" suggestions (Wave C returns them when the phone says `always`). */
  suggestions?: PermissionUpdate[];
  toolUseID?: string;
  /** Ready-made prompt sentence from Claude Code, e.g. "Claude wants to read foo.txt". */
  title?: string;
  decisionReason?: string;
  blockedPath?: string;
  /** Aborted when the session stops or the SDK cancels the question. */
  signal: AbortSignal;
}

/** Decides tool permissions for live sessions. Wave B: deny everything; Wave C: ask the phone. */
export interface PermissionBroker {
  decide(request: PermissionRequest): Promise<PermissionResult>;
  /** The session was stopped or closed: answer its open questions with a deny and forget them. */
  cancelSession?(sessionId: string): void;
}

/** An image content block for the SDK (attachments from the phone). */
export interface ImageBlock {
  type: 'image';
  source: { type: 'base64'; media_type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'; data: string };
}

/** A user message to push into a session: text and/or images. */
export interface UserInput {
  text: string;
  images?: ImageBlock[];
}

/** Body of POST /sessions (after validation). */
export interface StartSessionInput {
  cwd: string;
  prompt: string;
  promptId?: string;
  attachmentIds?: string[];
}

/** Event payloads published on the bus. */
export interface SessionStatusEvent {
  id: string;
  status: SessionStatus;
}

export interface SessionMessageEvent {
  sessionId: string;
  message: SessionMessage;
}

export interface SessionFinishedEvent {
  id: string;
  /**
   * Identifies the turn that ended: the SDK result message's uuid (a fresh id for a turn that ended
   * without a result, e.g. a crash). Unique per turn, so listeners de-duplicate on (id, turnId).
   */
  turnId: string;
  /** Final assistant text, or the error text when the turn failed. */
  result: string;
  durationMs: number;
  costUsd?: number;
  isError: boolean;
  /** The turn ended because the owner pressed stop (POST /sessions/:id/stop). */
  stopped?: boolean;
}

export type SessionStartedEvent = SessionSummary & { startedAt: string; promptId?: string };

export const TOPICS = {
  started: 'claude.session.started',
  status: 'claude.session.status',
  message: 'claude.message',
  finished: 'claude.session.finished',
} as const;
