/**
 * Shapes of the /api/claude endpoints, mirrored from the server (server/src/modules/claude/{sessions,permissions,prompts}/types.ts).
 * Read-only copies: the server is the source of truth.
 */

export type SessionStatus = 'running' | 'waiting_approval' | 'idle' | 'done' | 'error' | 'stopped';

/** One row of GET /api/claude/sessions (history overlaid with live state). */
export interface SessionSummary {
  id: string;
  cwd: string | null;
  /** Short project name: the last folder of cwd ("invoice-tool"). */
  project: string;
  /** First real user prompt, ≤120 chars. */
  title: string;
  /** Last user/assistant text, ≤200 chars. */
  lastMessage: string;
  /** ISO-8601 UTC. */
  updatedAt: string;
  status: SessionStatus;
}

export type MessageRole = 'user' | 'assistant' | 'tool' | 'system';

export interface SessionMessage {
  id: string;
  role: MessageRole;
  text: string;
  toolName?: string;
  toolInput?: string;
  at: string;
}

/** A tool-permission question waiting for the phone (GET /api/claude/permissions, claude.permission.requested). */
export interface PendingPermission {
  id: string;
  sessionId: string;
  cwd: string;
  project: string;
  toolName: string;
  /** "Claude wants to run npm test". */
  summary: string;
  /** One-line tool input ("npm test", a file path…). */
  toolInput: string;
  input: unknown;
  reason?: string;
  blockedPath?: string;
  canAlways: boolean;
  createdAt: string;
}

/** Payload of claude.permission.resolved. */
export interface PermissionResolution {
  id: string;
  sessionId: string;
  toolName: string;
  decision: 'allow' | 'deny';
  always: boolean;
  by: string;
  resolvedAt: string;
}

/** A saved prompt (GET /api/claude/prompts). */
export interface Prompt {
  id: string;
  title: string;
  text: string;
  /** Folder the prompt is meant to run in (absolute Windows path). */
  cwd?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

/** Body of POST /api/claude/prompts and PUT /api/claude/prompts/:id (cwd null/"" clears the folder). */
export interface PromptInput {
  title: string;
  text: string;
  cwd?: string | null;
}

/** Server limits (prompts/types.ts). */
export const PROMPT_TITLE_MAX = 120;
export const PROMPT_TEXT_MAX = 50_000;

/** 202 body of POST /api/claude/sessions/:id/messages (server: live/session-manager.ts SendResult). */
export interface SendResult {
  /** Usually the same id; a resumed session may come back under the id Claude gave it. */
  sessionId: string;
  /** Id of the user message (same id as in the message list / the claude.message event). */
  messageId: string;
  /** True when the session was not live and had to be resumed. */
  resumed: boolean;
  status: SessionStatus;
}

/** Body of POST /api/claude/sessions (server: live/types.ts StartSessionInput). */
export interface StartSessionBody {
  cwd: string;
  prompt: string;
  promptId?: string;
  attachmentIds?: string[];
}

/** 201 body of POST /api/claude/sessions and the claude.session.started payload. */
export type StartedSession = SessionSummary & { startedAt: string; promptId?: string };

/** claude.session.finished payload. */
export interface SessionFinished {
  id: string;
  turnId: string;
  result: string;
  durationMs: number;
  costUsd?: number;
  isError: boolean;
  stopped?: boolean;
}
