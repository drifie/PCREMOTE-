/** react-query keys of the Claude section. Everything starts with 'claude' so one invalidate refreshes the section. */
export const claudeKeys = {
  all: ['claude'] as const,
  sessions: ['claude', 'sessions'] as const,
  /** One session (GET /api/claude/sessions/:id) — the chat header. */
  session: (id: string) => ['claude', 'session', id] as const,
  /** A session's messages (infinite, newest page first). */
  messages: (id: string) => ['claude', 'messages', id] as const,
  permissions: ['claude', 'permissions'] as const,
  prompts: ['claude', 'prompts'] as const,
  promptList: (q: string) => ['claude', 'prompts', 'list', q] as const,
  prompt: (id: string) => ['claude', 'prompts', 'item', id] as const,
  /** Folder picker of the New Session sheet (GET /api/files/roots, /api/files/list?path=). */
  folderRoots: ['claude', 'folders', 'roots'] as const,
  folder: (path: string) => ['claude', 'folders', 'list', path] as const,
};

/** Page sizes (server defaults: sessions 30, prompts 100). */
export const SESSIONS_PAGE = 30;
export const PROMPTS_PAGE = 100;
/** Chat history page (server default 100, max 500). */
export const MESSAGES_PAGE = 50;
