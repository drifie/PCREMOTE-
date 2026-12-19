/**
 * POST /api/claude/permissions/:id { decision, always? }. On success (or when the PC says the question is gone) the
 * question leaves the permissions cache at once, so the composer comes back without waiting for the event.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '@/shared/api';
import { claudeKeys } from '../keys';
import type { PendingPermission, PermissionResolution, SessionSummary } from '../types';
import { answerBody, isGone, type Decision } from './model';

export interface AnswerVars {
  permission: PendingPermission;
  decision: Decision;
}

export function useAnswerPermission() {
  const api = useApi();
  const qc = useQueryClient();

  const drop = (p: PendingPermission) => {
    qc.setQueryData<PendingPermission[]>(claudeKeys.permissions, (old) => old?.filter((x) => x.id !== p.id));
    const left = qc.getQueryData<PendingPermission[]>(claudeKeys.permissions)?.some((x) => x.sessionId === p.sessionId);
    // Claude carries on after an allow and after a deny; the PC's status event confirms it.
    if (!left) {
      qc.setQueryData<SessionSummary>(claudeKeys.session(p.sessionId), (old) => (old && old.status === 'waiting_approval' ? { ...old, status: 'running' } : old));
    }
  };

  return useMutation({
    mutationFn: ({ permission, decision }: AnswerVars) =>
      api.post<PermissionResolution>(`/api/claude/permissions/${encodeURIComponent(permission.id)}`, answerBody(decision)),
    onSuccess: (_r, { permission }) => {
      drop(permission);
      qc.invalidateQueries({ queryKey: claudeKeys.sessions });
    },
    onError: (err, { permission }) => {
      if (!isGone(err)) return;
      drop(permission);
      qc.invalidateQueries({ queryKey: claudeKeys.permissions });
      qc.invalidateQueries({ queryKey: claudeKeys.session(permission.sessionId) });
    },
  });
}
