import type { FastifyBaseLogger } from 'fastify';
import type { BusEvent, EventBus } from '../../../shared/bus.ts';
import type { Notification, Notifier } from '../../../shared/types.ts';
import { TOPICS } from '../live/types.ts';
import { PERMISSION_TOPICS } from '../permissions/types.ts';
import { approvalNotification, finishedNotification } from './build.ts';
import { RecentIds } from './recent-ids.ts';

/**
 * Wave D · Claude notifications. Listens on the bus and sends phone notifications through Core's
 * Notifier (which applies the owner's notification settings and talks to Bark):
 *   `claude.permission.requested` → claude_approval "Claude needs approval" — "<tool> in <project>"
 *   `claude.session.finished`     → claude_finished "Claude finished" — short result
 * Tap URL `pcremote://claude/session/<id>`, group = session id.
 *
 * No duplicates: one notification per approval request id, and one per finished turn — keyed on
 * (session id, turn id), where the turn id is the SDK result's uuid that SessionManager puts on every
 * `claude.session.finished`. Turns the owner stopped from the phone are not notified.
 */

export interface ClaudeNotificationsOptions {
  bus: EventBus;
  notifier: Notifier;
  log?: Pick<FastifyBaseLogger, 'warn' | 'debug'>;
  /** How many request ids / finished turns are remembered for de-duplication (default 1000 each). */
  maxRemembered?: number;
}

/** Notifier results that are expected (owner switched it off / no Bark key yet) — not worth a warning. */
const QUIET_REASONS: ReadonlySet<string | undefined> = new Set(['disabled', 'not_configured', 'muted_by_settings']);

export class ClaudeNotifications {
  #bus: EventBus;
  #notifier: Notifier;
  #log: ClaudeNotificationsOptions['log'];
  #approvals: RecentIds;
  /** Finished turns already notified, as `<session id>:<turn id>`. */
  #finished: RecentIds;
  #unsubscribe: (() => void) | null = null;
  #inFlight = new Set<Promise<void>>();

  constructor(opts: ClaudeNotificationsOptions) {
    this.#bus = opts.bus;
    this.#notifier = opts.notifier;
    this.#log = opts.log;
    const max = opts.maxRemembered ?? 1000;
    this.#approvals = new RecentIds(max);
    this.#finished = new RecentIds(max);
  }

  get running(): boolean {
    return this.#unsubscribe !== null;
  }

  /** Starts listening. Calling it twice does not subscribe twice. */
  start(): void {
    if (this.#unsubscribe) return;
    this.#unsubscribe = this.#bus.subscribe('claude', (e) => this.#onEvent(e));
  }

  /**
   * Stops listening and forgets what was notified. Sends already handed to the notifier keep
   * running; wait for them with idle() / settle() (the module's stop() does, bounded).
   */
  stop(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#approvals.clear();
    this.#finished.clear();
  }

  /** Resolves once every notification started so far has been handed to the notifier (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.#inFlight.size > 0) await Promise.all([...this.#inFlight]);
  }

  /**
   * Like idle(), but gives up after `maxWaitMs` (shutdown must stay bounded even if Bark hangs).
   * Resolves true when every send finished, false on timeout.
   */
  async settle(maxWaitMs: number): Promise<boolean> {
    if (this.#inFlight.size === 0) return true;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, maxWaitMs));
      timer.unref();
    });
    try {
      return await Promise.race([this.idle().then(() => true as const), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  #onEvent(e: BusEvent): void {
    switch (e.topic) {
      case PERMISSION_TOPICS.requested:
        return this.#onApprovalRequested(e.data);
      case TOPICS.finished:
        return this.#onFinished(e.data);
      default:
        return;
    }
  }

  #onApprovalRequested(data: unknown): void {
    const ev = approvalNotification(data);
    if (!ev) {
      this.#log?.warn({ topic: PERMISSION_TOPICS.requested }, 'claude: malformed approval event, no notification');
      return;
    }
    if (!this.#approvals.add(ev.requestId)) return; // already notified
    this.#send(ev.notification);
  }

  #onFinished(data: unknown): void {
    const ev = finishedNotification(data);
    if (!ev) {
      this.#log?.warn({ topic: TOPICS.finished }, 'claude: malformed finished event, no notification');
      return;
    }
    if (ev.stopped) return; // the owner pressed stop: nothing to tell them
    // Without a turn id the event cannot be matched to a turn: better notify than drop a real end.
    if (ev.turnId !== null && !this.#finished.add(`${ev.sessionId}:${ev.turnId}`)) return; // already notified
    this.#send(ev.notification);
  }

  #send(n: Notification): void {
    const p = this.#notify(n);
    this.#inFlight.add(p);
    void p.finally(() => this.#inFlight.delete(p));
  }

  async #notify(n: Notification): Promise<void> {
    try {
      const result = await this.#notifier.notify(n);
      if (!result.sent && !QUIET_REASONS.has(result.reason)) {
        this.#log?.warn({ category: n.category, reason: result.reason }, 'claude: notification not sent');
      }
    } catch (err) {
      // Core's notifier never throws, but a listener must never break the bus or crash the process.
      this.#log?.warn({ err, category: n.category }, 'claude: notification failed');
    }
  }
}
