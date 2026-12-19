import type { Notification, NotificationCategory } from '../../../shared/types.ts';

const LABELS: Record<NotificationCategory, string> = {
  pc_online: '"PC is on"',
  claude_finished: '"Claude finished"',
  claude_approval: '"Claude needs approval"',
};

const URLS: Record<NotificationCategory, string> = {
  pc_online: 'pcremote://pc',
  claude_finished: 'pcremote://claude',
  claude_approval: 'pcremote://claude',
};

/** The notification POST /notifications/test sends for a category. */
export function buildTestNotification(category: NotificationCategory, hostname: string): Notification {
  const host = hostname.trim().slice(0, 60) || 'Your PC';
  return {
    category,
    title: 'Test notification',
    body: `${LABELS[category]} notifications from ${host} reach this iPhone.`,
    url: URLS[category],
    group: 'pcremote-test',
  };
}

/**
 * Lets one test through per `intervalMs` **per key** (the category), so a double tap can't spam the phone,
 * while walking down the list and testing each category in turn still works.
 */
export class Cooldown {
  #intervalMs: number;
  #now: () => number;
  #last = new Map<string, number>();

  /** Defaults to a monotonic clock, so a Windows clock change can't stretch the wait. */
  constructor(intervalMs: number, now: () => number = () => performance.now()) {
    this.#intervalMs = intervalMs;
    this.#now = now;
  }

  /**
   * 0 = allowed (and the window for `key` starts now); otherwise seconds to wait.
   * If an injected wall clock jumped backwards past the key's last take, its window restarts at `now`,
   * so the wait never exceeds one interval and the key reopens one real interval later (not after the jump).
   */
  take(key = ''): number {
    const now = this.#now();
    let last = this.#last.get(key);
    if (last !== undefined && last > now) {
      last = now;
      this.#last.set(key, now);
    }
    const wait = last === undefined ? 0 : last + this.#intervalMs - now;
    if (wait > 0) return Math.ceil(wait / 1000);
    this.#last.set(key, now);
    return 0;
  }
}
