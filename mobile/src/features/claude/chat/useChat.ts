/**
 * Chat data: the session (GET /api/claude/sessions/:id), its messages (GET …/messages, newest page first, older
 * pages by `before`), send (POST …/messages — resumes old sessions), stop (POST …/stop), and the live bus:
 * claude.message, claude.session.status / finished, claude.permission.*.
 */
import { hashKey, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { ReconnectMeta } from '@/core/connection';
import { toast } from '@/core/ui';
import { useApi, type Paginated } from '@/shared/api';
import { useBusEvent, type BusEvent } from '@/shared/events';
import { claudeKeys, MESSAGES_PAGE } from '../keys';
import { flatten, type SessionPages } from '../sessions/model';
import type { PendingPermission, PermissionResolution, SendResult, SessionFinished, SessionMessage, SessionStatus, SessionSummary } from '../types';
import { photoText } from '../attachments/model';
import { appendMessage, mergeNewestPage, type MessagePages } from './model';
import { CLAUDE_START_TIMEOUT_MS } from '../timeouts';

/** What one send carries: text and/or photos already uploaded (POST /api/claude/attachments ids). */
export interface SendInput {
  text: string;
  attachmentIds?: string[];
}

const path = (id: string) => `/api/claude/sessions/${encodeURIComponent(id)}`;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** The session row (header title + status). Starts from the Sessions list's copy so the header never flashes empty. */
export function useSession(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useQuery({
    queryKey: claudeKeys.session(id),
    queryFn: ({ signal }) => api.get<SessionSummary>(path(id), { signal }),
    initialData: () => flatten(qc.getQueryData<SessionPages>(claudeKeys.sessions)).find((s) => s.id === id),
    initialDataUpdatedAt: 0,
  });
}

export function useMessages(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useInfiniteQuery({
    queryKey: claudeKeys.messages(id),
    // After a reconnect: fetch only the newest page and merge it in (keeps the older history and the scroll position).
    meta: {
      refreshFirstPage: async () => {
        const key = claudeKeys.messages(id);
        const fresh = await api.get<Paginated<SessionMessage>>(`${path(id)}/messages`, { query: { limit: MESSAGES_PAGE } });
        // An older page loading right now was built from the pages it captured and would overwrite the merge;
        // the live claude.message events cover what's new meanwhile.
        if (qc.getQueryCache().find({ queryKey: key, exact: true })?.state.fetchStatus !== 'idle') return;
        qc.setQueryData<MessagePages>(key, (old) => (old ? mergeNewestPage(old, fresh) : old));
      },
    } satisfies ReconnectMeta,
    queryFn: ({ pageParam, signal }) =>
      api.get<Paginated<SessionMessage>>(`${path(id)}/messages`, { query: { limit: MESSAGES_PAGE, before: pageParam ?? undefined }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

/** Set the session's status everywhere it is cached (header now; the list refreshes itself from the same event). */
export function useSetStatus() {
  const qc = useQueryClient();
  return (id: string, status: SessionStatus) => {
    qc.setQueryData<SessionSummary>(claudeKeys.session(id), (old) => (old ? { ...old, status } : old));
  };
}

export interface ChatEventHandlers {
  /** A user message the PC echoed (to retire the bubble drawn while sending). */
  onEcho?: (m: SessionMessage) => void;
}

/** Keeps this chat's caches in step with the live bus. */
export function useChatEvents(id: string, handlers: ChatEventHandlers = {}) {
  const qc = useQueryClient();
  const setStatus = useSetStatus();
  const key = claudeKeys.messages(id);
  /**
   * Live messages that came while the messages were (re)loading. That response may have been built before the PC
   * published them, and it replaces the cache when it lands (a cancelled load reverts it) — so they are put back
   * as soon as the load settles.
   */
  const held = useRef<SessionMessage[]>([]);

  useEffect(() => {
    held.current = [];
    const hash = hashKey(claudeKeys.messages(id));
    return qc.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.query.queryHash !== hash || held.current.length === 0) return;
      const action = event.action as { type: string; manual?: boolean };
      // Our own setQueryData (manual) and the start of a load are not "settled".
      if (action.manual || event.query.state.fetchStatus === 'fetching') return;
      const data = event.query.state.data as MessagePages | undefined;
      if (!data) return; // the load failed: its retry reads them from the PC
      let next = data;
      for (const m of held.current) next = appendMessage(next, m) ?? next;
      held.current = [];
      if (next !== data) qc.setQueryData(claudeKeys.messages(id), next);
    });
  }, [id, qc]);

  useBusEvent('claude.message', (e: BusEvent) => {
    const d = e.data;
    if (!isObject(d) || d.sessionId !== id || !isObject(d.message)) return;
    const m = d.message as unknown as SessionMessage;
    if (typeof m.id !== 'string' || typeof m.role !== 'string' || typeof m.text !== 'string' || typeof m.at !== 'string') return;
    const data = qc.getQueryData<MessagePages>(key);
    if (!data || qc.isFetching({ queryKey: key }) > 0) held.current.push(m);
    const next = appendMessage(data, m);
    if (next && next !== data) qc.setQueryData(key, next);
    if (m.role === 'user') handlers.onEcho?.(m);
  });

  useBusEvent('claude.session', (e: BusEvent) => {
    const d = e.data;
    if (!isObject(d) || d.id !== id) return;
    if (e.topic === 'claude.session.status' && typeof d.status === 'string') {
      if (qc.getQueryData(claudeKeys.session(id))) setStatus(id, d.status as SessionStatus);
      else qc.invalidateQueries({ queryKey: claudeKeys.session(id) });
      // An answered / cancelled question may have been missed while we were away.
      if (d.status !== 'waiting_approval') qc.invalidateQueries({ queryKey: claudeKeys.permissions });
    } else if (e.topic === 'claude.session.finished') {
      const f = d as unknown as SessionFinished;
      qc.invalidateQueries({ queryKey: claudeKeys.session(id) });
      // A turn ended: reconcile the conversation with the PC's transcript (catches anything the live feed missed).
      qc.invalidateQueries({ queryKey: key });
      if (f.isError && !f.stopped) toast.error('Claude stopped with an error', typeof f.result === 'string' && f.result.trim() ? f.result.trim().slice(0, 200) : undefined);
    } else if (e.topic === 'claude.session.started') {
      // A resume of this session came up: refresh the header (status, title).
      qc.invalidateQueries({ queryKey: claudeKeys.session(id) });
    }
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

/** POST …/messages (long timeout: see CLAUDE_START_TIMEOUT_MS). The caller draws the bubble at once and settles it from the result. */
export function useSendMessage(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  const setStatus = useSetStatus();
  return useMutation({
    mutationFn: ({ text, attachmentIds }: SendInput) =>
      // A session that isn't live is resumed first, and the PC answers only once the resume is up (up to 60 s).
      api.post<SendResult>(`${path(id)}/messages`, attachmentIds?.length ? { ...(text.trim() ? { text } : {}), attachmentIds } : { text }, { timeoutMs: CLAUDE_START_TIMEOUT_MS }),
    onSuccess: (result, { text, attachmentIds }) => {
      setStatus(id, result.status);
      if (result.sessionId !== id) return;
      // The echo event may not have come (yet): put the message in the conversation now; the event is a no-op then.
      const data = qc.getQueryData<MessagePages>(claudeKeys.messages(id));
      // A photo-only message reads "[Image]" / "[N images]" in the PC's transcript too.
      const shown = text.trim() || photoText(attachmentIds?.length ?? 0);
      const next = appendMessage(data, { id: result.messageId, role: 'user', text: shown, at: new Date().toISOString() });
      if (next && next !== data) qc.setQueryData(claudeKeys.messages(id), next);
      qc.invalidateQueries({ queryKey: claudeKeys.sessions });
    },
  });
}

/** POST …/stop → the status the PC reports (normally "stopped"). */
export function useStopSession(id: string) {
  const api = useApi();
  const setStatus = useSetStatus();
  return useMutation({
    mutationFn: () => api.post<{ id: string; status: SessionStatus }>(`${path(id)}/stop`),
    onSuccess: (r) => setStatus(id, r.status),
  });
}
