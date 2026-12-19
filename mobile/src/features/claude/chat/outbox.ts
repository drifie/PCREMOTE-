/**
 * Messages on their way to the PC, and unsent drafts — per session, OUTSIDE the chat screen.
 * A send can take up to 75 s (a resume starts Claude). If the owner leaves the chat meanwhile and the send then fails,
 * the "Not sent · Tap to try again" bubble must still be there when the chat is opened again (and a typed draft must
 * survive a swipe back). Module-level, in memory only, for this run of the app.
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { PendingMessage } from './model';

const EMPTY: PendingMessage[] = [];
const pendingBy = new Map<string, PendingMessage[]>();
const drafts = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPending(sessionId: string): PendingMessage[] {
  return pendingBy.get(sessionId) ?? EMPTY;
}

export function updatePending(sessionId: string, fn: (cur: PendingMessage[]) => PendingMessage[]): void {
  const cur = getPending(sessionId);
  const next = fn(cur);
  if (next === cur) return;
  if (next.length) pendingBy.set(sessionId, next);
  else pendingBy.delete(sessionId);
  for (const l of [...listeners]) l();
}

/** `[pending, setPending]` for one session — setPending takes an updater, like useState's. */
export function usePending(sessionId: string): [PendingMessage[], (fn: (cur: PendingMessage[]) => PendingMessage[]) => void] {
  const read = useCallback(() => getPending(sessionId), [sessionId]);
  const pending = useSyncExternalStore(subscribe, read, read);
  const set = useCallback((fn: (cur: PendingMessage[]) => PendingMessage[]) => updatePending(sessionId, fn), [sessionId]);
  return [pending, set];
}

export function getDraft(sessionId: string): string {
  return drafts.get(sessionId) ?? '';
}

export function saveDraft(sessionId: string, text: string): void {
  if (text) drafts.set(sessionId, text);
  else drafts.delete(sessionId);
}

/** Tests: forget everything. */
export function resetOutbox(): void {
  pendingBy.clear();
  drafts.clear();
  for (const l of [...listeners]) l();
}
