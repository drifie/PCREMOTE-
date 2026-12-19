import { uptime as osUptime } from 'node:os';
import type { FastifyBaseLogger } from 'fastify';
import type { EventBus } from '../shared/bus.ts';
import type { Notification, Notifier, NotifyResult } from '../shared/types.ts';
import { readBootEventTime } from './boot-event.ts';
import type { Clock } from './clock.ts';

/** Bus topic published once per Windows boot, when the PC program first comes up. Payload: PcOnlineEvent. */
export const PC_ONLINE_TOPIC = 'core.pc_online';
/** Core's small state file (`<dataDir>/core.state.json`). Other Core state may live next to `pcOnline`. */
export const CORE_STATE_STORE = 'core.state';
/**
 * Boot time is now − os.uptime() (or the newest Kernel-Boot event, see boot-event.ts), so it jitters by the uptime's
 * precision and moves when the wall clock is corrected. Two computed boot times this close together are the same boot.
 */
export const BOOT_MATCH_TOLERANCE_MS = 60_000;
/** A boot that started more than this after the last "PC is on" was handled is a new boot (fast reboot case). */
export const BOOT_AFTER_HANDLED_SLACK_MS = 5_000;
/**
 * Right after Windows logon the network (Wi-Fi, proxy, Tailscale) is often not up yet. Push failures that prove
 * nothing reached Bark are retried after these delays (≈ 18.5 min in total), then given up for this run.
 */
export const PC_ONLINE_RETRY_DELAYS_MS: readonly number[] = [30_000, 60_000, 120_000, 300_000, 600_000];
/** stop() waits at most this long for the run to finish (a push in flight and its state write). Below the 10 s force-exit. */
export const PC_ONLINE_STOP_GRACE_MS = 2_000;

/**
 * Which boot a record is about. Both sources are kept, because the boot event is not always readable (wevtutil can
 * fail or time out under load at logon): comparing only the combined time would flip between the two on a Fast
 * Startup power-on and announce the same boot again on every flip.
 */
export interface BootIdentity {
  /** ISO time the boot started: the later of `uptimeBootAt` and `eventBootAt` (what the phone is told). */
  bootAt: string;
  /** ISO now − uptime. Absent in records written before the two sources were kept apart. */
  uptimeBootAt?: string;
  /** ISO time of the newest Kernel-Boot event of this boot, or null when it could not be read on that run. */
  eventBootAt?: string | null;
}

/** What `core.state` remembers about the last boot that was announced. */
export interface PcOnlineRecord extends BootIdentity {
  /** ISO time it was handled (pushed, or skipped because the owner muted it). */
  handledAt: string;
  /** False when the owner had notifications or this category switched off. */
  sent: boolean;
}

/** The last boot `core.pc_online` was published for (kept apart from the push, which may still be retried). */
export interface PcOnlinePublishedRecord extends BootIdentity {
  /** ISO time the event was published. */
  handledAt: string;
}

/** The boot this run sees. */
export interface BootProbe {
  /** now − uptime, ms since the epoch. */
  uptimeMs: number;
  /** The newest boot event when it belongs to this uptime (see bootEventOfThisUptime), else null. */
  eventMs: number | null;
}

export interface CoreStateFile {
  pcOnline?: PcOnlineRecord;
  pcOnlinePublished?: PcOnlinePublishedRecord;
  [key: string]: unknown;
}

export const emptyCoreState = (): CoreStateFile => ({});

/** Payload of `core.pc_online`. */
export interface PcOnlineEvent {
  hostname: string;
  bootAt: string;
}

export type PcOnlineStatus =
  /** Pushed this run. */
  | 'notified'
  /** This boot was already handled by an earlier run of the PC program. */
  | 'already_notified'
  /** Owner has notifications / the pc_online category switched off; recorded, not retried. */
  | 'muted'
  /** Not sent (not configured, Bark refused, retries used up…); a later run in this boot tries again. */
  | 'failed'
  | 'stopped';

export interface PcOnlineOutcome {
  status: PcOnlineStatus;
  /** Null only when the boot time could not be determined. */
  bootAt: string | null;
  /** notify() calls made by this run. */
  attempts: number;
  reason?: string;
}

export interface TimeoutTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: TimeoutTimers = {
  setTimeout: (fn, ms) => {
    const h = setTimeout(fn, ms);
    h.unref();
    return h;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

interface StateStore {
  read(): Promise<CoreStateFile>;
  update(fn: (current: CoreStateFile) => CoreStateFile): Promise<CoreStateFile>;
  write(value: CoreStateFile): Promise<void>;
}

export interface PcOnlineOptions {
  store: StateStore;
  notifier: Notifier;
  bus: EventBus;
  hostname: string;
  clock: Clock;
  /** Seconds since Windows booted. Default `os.uptime()` (read-only). */
  uptimeSec?: () => number;
  /**
   * Time of the newest Windows boot event (catches Fast Startup boots, which don't reset the uptime), or null.
   * Default: wevtutil, read-only (boot-event.ts). Must not reject; `signal` aborts when stop() is called.
   */
  bootEventTimeMs?: (signal: AbortSignal) => Promise<number | null>;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'debug'>;
  retryDelaysMs?: readonly number[];
  stopGraceMs?: number;
  timers?: TimeoutTimers;
}

/** Boot start in ms since the epoch, or null when the uptime is unusable. */
export function bootTimeMs(nowMs: number, uptimeSec: number): number | null {
  if (!Number.isFinite(nowMs) || !Number.isFinite(uptimeSec) || uptimeSec < 0) return null;
  return Math.round(nowMs - uptimeSec * 1000);
}

/**
 * This power-on's start: the later of now − uptime and the newest boot event (a Fast Startup boot keeps the uptime
 * counting, but logs a new event). An event in the future is ignored.
 */
export function resolveBootMs(nowMs: number, uptimeSec: number, eventMs: number | null): number | null {
  const fromUptime = bootTimeMs(nowMs, uptimeSec);
  if (fromUptime === null) return null;
  if (eventMs === null || !Number.isFinite(eventMs) || eventMs > nowMs) return fromUptime;
  return Math.max(fromUptime, Math.round(eventMs));
}

/**
 * The boot event, rounded, when it can belong to the boot the uptime describes: not in the future and not older than
 * that boot (an older one is from an earlier boot, e.g. the newest event rolled out of the log). Otherwise null.
 */
export function bootEventOfThisUptime(nowMs: number, uptimeBootMs: number, eventMs: number | null): number | null {
  if (eventMs === null || !Number.isFinite(eventMs) || eventMs > nowMs) return null;
  return eventMs >= uptimeBootMs - BOOT_MATCH_TOLERANCE_MS ? Math.round(eventMs) : null;
}

const isoMs = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN);
const near = (a: number, b: number): boolean => Math.abs(a - b) <= BOOT_MATCH_TOLERANCE_MS;

/**
 * True when `boot` is the boot `record` describes:
 * - this boot did not start after the record was written (a reboot right after the last one has near-identical times);
 * - the uptime boots match within the tolerance (a full boot resets the uptime);
 * - the boot events match too, when both runs could read one (a Fast Startup power-on keeps the uptime but logs a new
 *   event). A run that could not read the event is judged by the uptime alone, so the event read failing on one
 *   restart and working on the next never turns the same power-on into a "new" boot.
 * Records without `uptimeBootAt` (older format) are compared by their combined `bootAt`, as before.
 */
export function isSameBoot(record: unknown, boot: BootProbe): boolean {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  const r = record as Partial<PcOnlinePublishedRecord>;
  const recordedBoot = isoMs(r.bootAt);
  const handled = isoMs(r.handledAt);
  if (!Number.isFinite(recordedBoot) || !Number.isFinite(handled)) return false;
  const bootMs = boot.eventMs === null ? boot.uptimeMs : Math.max(boot.uptimeMs, boot.eventMs);
  if (bootMs > handled + BOOT_AFTER_HANDLED_SLACK_MS) return false;
  if (r.uptimeBootAt === undefined) return near(bootMs, recordedBoot);
  const recordedUptime = isoMs(r.uptimeBootAt);
  if (!Number.isFinite(recordedUptime) || !near(boot.uptimeMs, recordedUptime)) return false;
  const recordedEvent = isoMs(r.eventBootAt);
  if (boot.eventMs === null || !Number.isFinite(recordedEvent)) return true;
  return near(boot.eventMs, recordedEvent);
}

/** The record fields that identify `boot`. */
export function bootIdentity(boot: BootProbe): Required<BootIdentity> {
  const bootMs = boot.eventMs === null ? boot.uptimeMs : Math.max(boot.uptimeMs, boot.eventMs);
  return {
    bootAt: new Date(bootMs).toISOString(),
    uptimeBootAt: new Date(boot.uptimeMs).toISOString(),
    eventBootAt: boot.eventMs === null ? null : new Date(boot.eventMs).toISOString(),
  };
}

/** Connect-phase failures: the push never reached Bark (or the proxy), so trying again can't duplicate it. */
const RETRYABLE_NETWORK = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET']);

export type ResultKind = 'sent' | 'muted' | 'retry' | 'give_up';

/** How the announcer treats a notify() result. */
export function classifyResult(result: NotifyResult): ResultKind {
  if (result.sent) return 'sent';
  const reason = result.reason ?? '';
  if (reason === 'disabled' || reason === 'muted_by_settings') return 'muted';
  const net = /^network_error: (.+)$/.exec(reason);
  if (net) return RETRYABLE_NETWORK.has(net[1]) ? 'retry' : 'give_up';
  // Bark or a proxy in front of it said "not now": the push was not accepted.
  if (/^bark_http_(5\d\d|429)\b/.test(reason)) return 'retry';
  return 'give_up';
}

export function pcOnlineNotification(hostname: string): Notification {
  return { category: 'pc_online', title: 'PC is on', body: `${hostname} is online`, url: 'pcremote://pc' };
}

/**
 * Core · "PC is on" notification. After the server is listening, sends "PC is on — <hostname> is online" to the phone
 * once per Windows boot (not on every server restart) and publishes `core.pc_online`. The last handled boot is kept in
 * store `core.state`. Never throws.
 */
export class PcOnlineAnnouncer {
  #o: PcOnlineOptions & {
    uptimeSec: () => number;
    bootEventTimeMs: (signal: AbortSignal) => Promise<number | null>;
    retryDelaysMs: readonly number[];
    stopGraceMs: number;
    timers: TimeoutTimers;
  };
  #run: Promise<PcOnlineOutcome> | null = null;
  #stopped = false;
  #stopping: Promise<void> | null = null;
  #timer: unknown = null;
  #wake: ((fired: boolean) => void) | null = null;
  #abort = new AbortController();

  constructor(opts: PcOnlineOptions) {
    this.#o = {
      ...opts,
      uptimeSec: opts.uptimeSec ?? osUptime,
      bootEventTimeMs: opts.bootEventTimeMs ?? ((signal) => readBootEventTime({ signal })),
      retryDelaysMs: opts.retryDelaysMs ?? PC_ONLINE_RETRY_DELAYS_MS,
      stopGraceMs: opts.stopGraceMs ?? PC_ONLINE_STOP_GRACE_MS,
      timers: opts.timers ?? realTimers,
    };
  }

  /** Runs once; later calls return the same outcome. */
  start(): Promise<PcOnlineOutcome> {
    this.#run ??= this.#announce().catch((err: unknown) => {
      this.#o.log.warn({ err }, '"PC is on" check failed');
      return { status: 'failed' as const, bootAt: null, attempts: 0, reason: err instanceof Error ? err.message : String(err) };
    });
    return this.#run;
  }

  /** The outcome of start(), or null if it was never started. */
  get done(): Promise<PcOnlineOutcome> | null {
    return this.#run;
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  /**
   * Cancels a pending retry and the boot-event read, then waits (at most the grace period) for the run to end, so a
   * push already in flight and the state write after it complete before the process exits, and the next start in
   * this boot doesn't repeat it. Idempotent, never rejects.
   */
  stop(): Promise<void> {
    if (this.#stopping) return this.#stopping;
    this.#stopped = true;
    this.#abort.abort();
    if (this.#timer !== null) this.#o.timers.clearTimeout(this.#timer);
    this.#timer = null;
    this.#wake?.(false);
    this.#wake = null;
    const run = this.#run;
    this.#stopping = run
      ? new Promise<void>((resolve) => {
          const t = setTimeout(resolve, this.#o.stopGraceMs);
          t.unref();
          // start() never rejects (its catch turns errors into a 'failed' outcome).
          void run.then(() => (clearTimeout(t), resolve()));
        })
      : Promise.resolve();
    return this.#stopping;
  }

  async #announce(): Promise<PcOnlineOutcome> {
    const { log } = this.#o;
    if (this.#stopped) return { status: 'stopped', bootAt: null, attempts: 0 };

    let uptime: number;
    const nowMs = this.#o.clock.now();
    try {
      uptime = this.#o.uptimeSec();
    } catch (err) {
      log.warn({ err }, 'cannot read the PC uptime; "PC is on" not sent');
      return { status: 'failed', bootAt: null, attempts: 0, reason: 'uptime_unavailable' };
    }
    const uptimeBootMs = bootTimeMs(nowMs, uptime);
    if (uptimeBootMs === null) {
      log.warn({ uptime }, 'unusable PC uptime; "PC is on" not sent');
      return { status: 'failed', bootAt: null, attempts: 0, reason: 'uptime_unavailable' };
    }
    // Fast Startup ("Shut down" + power on) keeps the uptime counting; the boot event catches it.
    const eventMs = await this.#bootEvent();
    if (this.#stopped) return { status: 'stopped', bootAt: null, attempts: 0 };
    const boot: BootProbe = { uptimeMs: uptimeBootMs, eventMs: bootEventOfThisUptime(nowMs, uptimeBootMs, eventMs) };
    const identity = bootIdentity(boot);
    const { bootAt } = identity;

    let state: CoreStateFile | null = null;
    try {
      state = await this.#o.store.read();
    } catch (err) {
      log.warn({ err }, `${CORE_STATE_STORE} unreadable; treating this as a new boot`);
    }
    if (isSameBoot(state?.pcOnline, boot)) {
      log.debug({ bootAt }, '"PC is on" already handled for this boot');
      return { status: 'already_notified', bootAt, attempts: 0 };
    }
    if (this.#stopped) return { status: 'stopped', bootAt, attempts: 0 };

    // The bus event goes out once per boot even when the push fails and a later start in this boot retries it.
    if (isSameBoot(state?.pcOnlinePublished, boot)) {
      log.debug({ bootAt }, `${PC_ONLINE_TOPIC} already published for this boot; retrying the push only`);
    } else {
      const event: PcOnlineEvent = { hostname: this.#o.hostname, bootAt };
      this.#o.bus.publish(PC_ONLINE_TOPIC, event);
      await this.#save({ pcOnlinePublished: { ...identity, handledAt: new Date(this.#o.clock.now()).toISOString() } }, PC_ONLINE_TOPIC);
      if (this.#stopped) return { status: 'stopped', bootAt, attempts: 0 };
    }

    const notification = pcOnlineNotification(this.#o.hostname);
    for (let attempts = 1; ; attempts++) {
      const result = await this.#notify(notification);
      const kind = classifyResult(result);
      if (kind === 'sent' || kind === 'muted') {
        await this.#save({ pcOnline: { ...identity, handledAt: new Date(this.#o.clock.now()).toISOString(), sent: kind === 'sent' } }, '"PC is on"');
        if (kind === 'sent') log.info({ bootAt, attempts }, '"PC is on" sent');
        else log.debug({ bootAt, reason: result.reason }, '"PC is on" muted by the owner\'s settings');
        return { status: kind === 'sent' ? 'notified' : 'muted', bootAt, attempts, ...(result.reason ? { reason: result.reason } : {}) };
      }
      const delay = this.#o.retryDelaysMs[attempts - 1];
      if (kind === 'retry' && delay !== undefined && !this.#stopped) {
        log.info({ reason: result.reason, retryInMs: delay }, '"PC is on" not sent yet (network not ready?); will retry');
        if (!(await this.#sleep(delay))) return { status: 'stopped', bootAt, attempts, reason: result.reason };
        continue;
      }
      if (this.#stopped && kind === 'retry') return { status: 'stopped', bootAt, attempts, reason: result.reason };
      log.warn({ reason: result.reason, attempts }, '"PC is on" not sent');
      return { status: 'failed', bootAt, attempts, reason: result.reason };
    }
  }

  /** notify() is contracted never to throw; guard anyway so a broken notifier can't escape. */
  async #notify(n: Notification): Promise<NotifyResult> {
    try {
      const r = await this.#o.notifier.notify(n);
      return r && typeof r === 'object' ? r : { sent: false, reason: 'invalid_notifier_result' };
    } catch (err) {
      return { sent: false, reason: err instanceof Error ? err.message || err.name : String(err) };
    }
  }

  /** Newest boot event time, or null. A failing/aborted reader just falls back to the uptime. */
  async #bootEvent(): Promise<number | null> {
    try {
      const ms = await this.#o.bootEventTimeMs(this.#abort.signal);
      return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
    } catch (err) {
      this.#o.log.debug({ err }, 'boot event unavailable; using the uptime');
      return null;
    }
  }

  /** Merges `patch` into Core's state, keeping everything else. A corrupt state file is replaced. Never throws. */
  async #save(patch: Partial<CoreStateFile>, what: string): Promise<void> {
    const { store, log } = this.#o;
    const failed = (err: unknown) => log.warn({ err }, `could not save ${CORE_STATE_STORE}; ${what} may repeat on the next start in this boot`);
    try {
      await store.update((cur) => ({ ...(cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {}), ...patch }));
      return;
    } catch (err) {
      if (!(err instanceof SyntaxError)) return failed(err);
    }
    try {
      await store.write({ ...patch });
      log.warn(`${CORE_STATE_STORE} was corrupt and has been replaced`);
    } catch (err) {
      failed(err);
    }
  }

  /** Resolves true when the delay passed, false when stop() cut it short. */
  #sleep(ms: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.#wake = resolve;
      this.#timer = this.#o.timers.setTimeout(() => {
        this.#timer = null;
        this.#wake = null;
        resolve(!this.#stopped);
      }, ms);
    });
  }
}
