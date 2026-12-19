/**
 * POST /api/claude/sessions → the new session, seeded into the caches so the chat and the list show it at once.
 * The PC answers only once Claude Code has started (up to 60 s): the request waits CLAUDE_START_TIMEOUT_MS. If the
 * phone still gives up first, the session may be starting on the PC anyway → the Sessions list is refreshed.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, useApi } from '@/shared/api';
import { claudeKeys } from '../keys';
import { upsertStarted, type SessionPages } from '../sessions/model';
import { CLAUDE_START_TIMEOUT_MS } from '../timeouts';
import type { SessionSummary, StartedSession, StartSessionBody } from '../types';

/** The phone stopped waiting, but the PC may still be starting the session: don't let the owner start it twice. */
export function isStartTimeout(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'timeout';
}

export function startTimeoutMessage(pcName?: string | null): string {
  return `Still starting on ${pcName || 'the PC'} — check Sessions before starting it again.`;
}

export function useStartSession() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: StartSessionBody) => api.post<StartedSession>('/api/claude/sessions', body, { timeoutMs: CLAUDE_START_TIMEOUT_MS }),
    onError: (err) => {
      if (isStartTimeout(err)) qc.invalidateQueries({ queryKey: claudeKeys.sessions });
    },
    onSuccess: (s) => {
      const row: SessionSummary = { id: s.id, cwd: s.cwd, project: s.project, title: s.title, lastMessage: s.lastMessage, updatedAt: s.updatedAt, status: s.status };
      qc.setQueryData(claudeKeys.session(s.id), row);
      const list = upsertStarted(qc.getQueryData<SessionPages>(claudeKeys.sessions), row);
      if (list) qc.setQueryData(claudeKeys.sessions, list);
      // The saved prompt's "last used" changed on the PC.
      if (s.promptId) qc.invalidateQueries({ queryKey: claudeKeys.prompts });
    },
  });
}
