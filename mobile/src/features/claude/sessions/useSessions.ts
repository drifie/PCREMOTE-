/**
 * Sessions data: GET /api/claude/sessions (infinite, cursor pages) + GET /api/claude/permissions,
 * kept live by claude.session.* / claude.message / claude.permission.* events.
 */
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { useApi, type Paginated } from '@/shared/api';
import { useBusEvent, type BusEvent } from '@/shared/events';
import { claudeKeys, SESSIONS_PAGE } from '../keys';
import type { PendingPermission, PermissionResolution, SessionMessage, SessionStatus, SessionSummary } from '../types';
import type { ReconnectMeta } from '@/core/connection';
import { flatten, mergeFirstSessionsPage, patchMessage, patchStatus, permissionsBySession, upsertStarted, type SessionPages } from './model';

export function useSessionsQuery() {
  const api = useApi();
  const qc = useQueryClient();
  return useInfiniteQuery({
    queryKey: claudeKeys.sessions,
    // After a reconnect (every return to the foreground): fetch only the first page and merge it in — the list keeps
    // the rows scrolled to instead of being refetched page by page or cut back to 30 rows.
    meta: {
      refreshFirstPage: async () => {
        const fresh = await api.get<Paginated<SessionSummary>>('/api/claude/sessions', { query: { limit: SESSIONS_PAGE } });
        const query = qc.getQueryCache().find({ queryKey: claudeKeys.sessions, exact: true });
        if (query && query.state.fetchStatus !== 'idle') {
          // A page loading right now would overwrite the merge when it lands: let React Query refetch the list instead.
          await qc.invalidateQueries({ queryKey: claudeKeys.sessions, exact: true }, { cancelRefetch: false });
          return;
        }
        qc.setQueryData<SessionPages>(claudeKeys.sessions, (old) => (old ? mergeFirstSessionsPage(old, fresh) : old));
      },
    } satisfies ReconnectMeta,
    queryFn: ({ pageParam, signal }) =>
      api.get<Paginated<SessionSummary>>('/api/claude/sessions', { query: { limit: SESSIONS_PAGE, cursor: pageParam ?? undefined }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function usePermissionsQuery() {
  const api = useApi();
  return useQuery({
    queryKey: claudeKeys.permissions,
    queryFn: ({ signal }) => api.get<Paginated<PendingPermission>>('/api/claude/permissions', { signal }).then((r) => r.items),
  });
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** Keeps the sessions + permissions caches in step with the live bus. */
export function useSessionEvents() {
  const qc = useQueryClient();

  /**
   * Refetch the list, but join a refetch that is already running instead of cancelling it: a resumed session that
   * isn't loaded streams many events, and cancelling on every one would keep the list from ever finishing.
   */
  const refetchList = useCallback(() => qc.invalidateQueries({ queryKey: claudeKeys.sessions }, { cancelRefetch: false }), [qc]);

  const patch = useCallback(
    (fn: (data: SessionPages | undefined) => SessionPages | null) => {
      const next = fn(qc.getQueryData<SessionPages>(claudeKeys.sessions));
      if (next) qc.setQueryData(claudeKeys.sessions, next);
      else refetchList();
    },
    [qc, refetchList],
  );

  useBusEvent('claude.session', (e: BusEvent) => {
    const d = e.data;
    if (!isObject(d) || typeof d.id !== 'string') return;
    if (e.topic === 'claude.session.started') {
      if (typeof d.project === 'string' && typeof d.updatedAt === 'string' && typeof d.status === 'string') {
        patch((data) => upsertStarted(data, d as unknown as SessionSummary));
      } else refetchList();
    } else if (e.topic === 'claude.session.status') {
      if (typeof d.status !== 'string') return;
      patch((data) => patchStatus(data, d.id as string, d.status as SessionStatus, e.at));
      if (d.status !== 'waiting_approval') {
        // An answered/stopped question may have been missed while we were away.
        qc.invalidateQueries({ queryKey: claudeKeys.permissions });
      }
    } else if (e.topic === 'claude.session.finished') {
      // The final status arrives as a status event too; refetch so the summary matches the transcript.
      qc.invalidateQueries({ queryKey: claudeKeys.sessions });
    }
  });

  useBusEvent('claude.message', (e: BusEvent) => {
    const d = e.data;
    if (!isObject(d) || typeof d.sessionId !== 'string' || !isObject(d.message)) return;
    const m = d.message as unknown as SessionMessage;
    if (typeof m.role !== 'string' || typeof m.text !== 'string' || typeof m.at !== 'string') return;
    patch((data) => patchMessage(data, d.sessionId as string, m));
  });

  useBusEvent('claude.permission', (e: BusEvent) => {
    const d = e.data;
    if (!isObject(d) || typeof d.id !== 'string') return;
    if (e.topic === 'claude.permission.requested' && typeof d.sessionId === 'string') {
      const p = d as unknown as PendingPermission;
      qc.setQueryData<PendingPermission[]>(claudeKeys.permissions, (old) => (old ? [...old.filter((x) => x.id !== p.id), p] : [p]));
    } else if (e.topic === 'claude.permission.resolved') {
      const r = d as unknown as PermissionResolution;
      qc.setQueryData<PendingPermission[]>(claudeKeys.permissions, (old) => old?.filter((x) => x.id !== r.id));
    }
  });
}

/** Everything the Sessions screen needs, plus a combined pull-to-refresh. */
export function useSessions() {
  const sessions = useSessionsQuery();
  const permissions = usePermissionsQuery();
  useSessionEvents();
  const [refreshing, setRefreshing] = useState(false);

  const list = useMemo(() => flatten(sessions.data), [sessions.data]);
  const perms = useMemo(() => permissionsBySession(permissions.data), [permissions.data]);

  const { refetch: refetchSessions } = sessions;
  const { refetch: refetchPerms } = permissions;
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([refetchSessions(), refetchPerms()]);
    } finally {
      setRefreshing(false);
    }
  }, [refetchSessions, refetchPerms]);

  return { sessions, permissions, list, perms, refresh, refreshing };
}
