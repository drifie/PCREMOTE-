/** Shapes the iPhone app sees for Claude sessions. Live sessions (Wave B+) produce the same shapes. */

export type SessionStatus = 'running' | 'waiting_approval' | 'idle' | 'done' | 'error' | 'stopped';

export const SESSION_STATUSES: readonly SessionStatus[] = [
  'running',
  'waiting_approval',
  'idle',
  'done',
  'error',
  'stopped',
];

export interface SessionSummary {
  /** Claude Code session id (= the transcript file name without ".jsonl"). */
  id: string;
  /** Working folder of the session, null when the transcript never recorded one. */
  cwd: string | null;
  /** Short project name: the last folder of `cwd` (falls back to Claude's encoded folder name). */
  project: string;
  /** First real user prompt, ≤120 chars. */
  title: string;
  /** Last user/assistant text, ≤200 chars. */
  lastMessage: string;
  /** ISO-8601 UTC. */
  updatedAt: string;
  /** 'idle' for history; the live manager overlays the real state. */
  status: SessionStatus;
}

export type MessageRole = 'user' | 'assistant' | 'tool' | 'system';

export interface SessionMessage {
  id: string;
  role: MessageRole;
  text: string;
  /** Set when role is 'tool'. */
  toolName?: string;
  /** Short one-line summary of the tool input (command, file path, pattern…). */
  toolInput?: string;
  /** ISO-8601 UTC. */
  at: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ListQuery {
  limit: number;
  cursor?: string;
  q?: string;
}

export interface MessagesQuery {
  limit: number;
  /** Return messages older than this message id. */
  before?: string;
}

/**
 * Session list / history source the HTTP routes read (legacy Claude transcripts: SessionIndex;
 * default: OpenCode sessions via OpenCodeSessionSource).
 */
export interface SessionSource {
  list(query: ListQuery): Promise<Page<SessionSummary>>;
  get(id: string): Promise<SessionSummary | null>;
  locate(id: string): Promise<{ file: string; cwd: string | null } | null>;
  messages(id: string, query: MessagesQuery): Promise<Page<SessionMessage> | null>;
  setOverlay(overlay: SessionOverlay | null): void;
  clear(): void;
}

/** What the live session manager (Wave B) knows about a running/finished session. */
export interface LiveSessionState {
  id: string;
  cwd: string;
  status: SessionStatus;
  /** ISO-8601 UTC of the last activity. */
  updatedAt: string;
  title?: string;
  lastMessage?: string;
}

/**
 * Lets the live session manager overlay its state onto the history list:
 * history items get the live status, and live sessions not yet on disk are added.
 */
export interface SessionOverlay {
  get(id: string): LiveSessionState | undefined;
  list(): LiveSessionState[];
  /** Messages of the live run (Wave C · Live chat view), oldest first; merged into history by id and position. */
  messages?(id: string): readonly SessionMessage[];
}
