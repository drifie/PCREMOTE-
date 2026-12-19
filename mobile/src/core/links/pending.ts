/**
 * The one deep link waiting to be opened. Links are never opened straight away: they wait here until the app is
 * paired, unlocked and past the entry routes, then DeepLinkGate takes and opens them. The newest link wins (a newer
 * notification tap replaces an older one), stale ones expire, and the same link arriving twice in a row (initial URL
 * + 'url' event on some launches) is opened once.
 */
import type { DeepLinkTarget } from './parse';
import { hrefOf } from './parse';

export type PendingLink =
  | { kind: 'open'; target: DeepLinkTarget; href: string; at: number }
  /** A pcremote:// link that was refused — shown as a toast once the app is usable. */
  | { kind: 'rejected'; at: number };

/** A link waiting longer than this (e.g. Face ID cancelled, pairing left for later) is dropped. */
export const PENDING_TTL_MS = 10 * 60_000;
/**
 * A refused link's notice is dropped much sooner: it is about the tap that just happened, and must not pop up out of
 * nowhere minutes later (e.g. right after pairing). DeepLinkGate shows it on any screen once the lock is open.
 */
export const REJECTED_TTL_MS = 30_000;
/** The same link again within this window is a duplicate. */
export const DUPLICATE_WINDOW_MS = 2_000;

let pending: PendingLink | null = null;
let last: { href: string; at: number } | null = null;
let clock: () => number = Date.now;
const listeners = new Set<() => void>();

function emit() {
  for (const l of [...listeners]) l();
}

export function queueLink(target: DeepLinkTarget): void {
  const now = clock();
  const href = hrefOf(target);
  if (last && last.href === href && now - last.at < DUPLICATE_WINDOW_MS) return;
  last = { href, at: now };
  pending = { kind: 'open', target, href, at: now };
  emit();
}

export function queueRejected(): void {
  pending = { kind: 'rejected', at: clock() };
  emit();
}

/** The waiting link (null when none or expired). */
export function peekLink(): PendingLink | null {
  if (pending && clock() - pending.at > (pending.kind === 'rejected' ? REJECTED_TTL_MS : PENDING_TTL_MS)) pending = null;
  return pending;
}

/** Removes and returns the waiting link. */
export function takeLink(): PendingLink | null {
  const p = peekLink();
  pending = null;
  if (p) emit();
  return p;
}

export function subscribeLinks(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Snapshot for useSyncExternalStore (the object identity changes on every queue/take). */
export function getPendingSnapshot(): PendingLink | null {
  return pending;
}

/** Tests only: clear state and/or swap the clock. */
export function resetLinksForTests(now: () => number = Date.now): void {
  pending = null;
  last = null;
  clock = now;
  emit();
}
