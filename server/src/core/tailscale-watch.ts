import { networkInterfaces } from 'node:os';
import type { FastifyBaseLogger } from 'fastify';
import type { EventBus } from '../shared/bus.ts';
import type { NetworkState } from './network.ts';
import { isTailscaleIPv4, type TailscaleAddress, type TailscaleProbeResult } from './tailscale.ts';

export const TAILSCALE_RECHECK_MS = 30_000;
/** A Tailscale address that was up is only declared gone after this many failed probes in a row (one hiccup ≠ down). */
export const DOWN_AFTER_FAILURES = 2;
export const NETWORK_CHANGED_TOPIC = 'core.network.changed';

export interface IntervalTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** True when `ip` is still assigned to a local network adapter (read-only `os.networkInterfaces()`). */
export function hasLocalIPv4(ip: string): boolean {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && a.address === ip) return true;
  }
  return false;
}

const realTimers: IntervalTimers = {
  setInterval: (fn, ms) => {
    const h = setInterval(fn, ms);
    h.unref();
    return h;
  },
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
};

export interface TailscaleWatcherOptions {
  probe: () => Promise<TailscaleProbeResult>;
  state: NetworkState;
  /** Adds a listener on another allowed host (listen.ts `Listening.addHost`). */
  addHost: (host: string) => Promise<string>;
  /**
   * Stops serving on a host (listen.ts `Listening.removeHost`): called for the old IP when Tailscale's IP changes, or
   * when it is declared down and the IP is no longer on any local adapter, so the stale socket doesn't leak and the
   * next appearance binds a fresh one.
   */
  removeHost: (host: string) => Promise<boolean>;
  /**
   * Whether an IP is still assigned locally (default: `os.networkInterfaces()`, read-only). Failed probes alone don't
   * prove the address is gone (`tailscale status` can time out while tailscaled is busy after resume): while the IP is
   * still on the adapter, its listener is kept and the phone stays connected.
   */
  hasLocalAddress?: (ip: string) => boolean;
  bus: EventBus;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'debug'>;
  intervalMs?: number;
  downAfterFailures?: number;
  timers?: IntervalTimers;
}

/**
 * Keeps the server reachable over Tailscale without a restart: re-checks `tailscale status` every 30 s,
 * starts listening on the Tailscale IP when it appears (or changes), stops listening on an IP that left this PC,
 * rebinds a listener that failed (listen.ts drops it, so `isListeningOn` turns false), and publishes `core.network.changed`
 * (payload: NetworkSnapshot) whenever the address the phone should use changes.
 */
export class TailscaleWatcher {
  #o: Required<Omit<TailscaleWatcherOptions, 'timers'>> & { timers: IntervalTimers };
  #handle: unknown = null;
  #running: Promise<void> | null = null;
  #stopped = false;
  #failures = 0;
  #lastBindError: string | null = null;
  /** Tailscale was declared down but its IP was still local, so its listener was kept; removed once the IP goes. */
  #keptIp: string | null = null;

  constructor(opts: TailscaleWatcherOptions) {
    this.#o = {
      ...opts,
      intervalMs: opts.intervalMs ?? TAILSCALE_RECHECK_MS,
      downAfterFailures: Math.max(1, opts.downAfterFailures ?? DOWN_AFTER_FAILURES),
      hasLocalAddress: opts.hasLocalAddress ?? hasLocalIPv4,
      timers: opts.timers ?? realTimers,
    };
  }

  start(): void {
    if (this.#stopped || this.#handle !== null || this.#o.intervalMs <= 0) return;
    this.#handle = this.#o.timers.setInterval(() => void this.check(), this.#o.intervalMs);
  }

  stop(): void {
    this.#stopped = true;
    if (this.#handle !== null) this.#o.timers.clearInterval(this.#handle);
    this.#handle = null;
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  /** One probe + bind + publish. Overlapping calls share the run in progress. Never throws. */
  check(): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    this.#running ??= this.#check().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #check(): Promise<void> {
    const { state, log } = this.#o;
    let result: TailscaleProbeResult;
    try {
      result = await this.#o.probe();
    } catch (err) {
      result = { ip: null, error: err instanceof Error ? err.message : String(err) };
    }
    if (this.#stopped) return;

    let next: TailscaleAddress | null;
    if (result.ip && isTailscaleIPv4(result.ip)) {
      this.#failures = 0;
      next = { ip: result.ip, dnsName: result.dnsName ?? null };
    } else {
      this.#failures++;
      if (state.tailscale && this.#failures < this.#o.downAfterFailures) {
        log.debug({ reason: result.error }, 'Tailscale probe failed once; keeping the last known address');
        return;
      }
      next = null;
    }

    const prev = state.tailscale;
    // The address served before: the known one, or one kept while Tailscale was reported down.
    const stale = prev?.ip ?? this.#keptIp;
    this.#keptIp = null;
    let unbound = false;
    if (stale && stale !== next?.ip && state.isListeningOn(stale)) {
      if (!next && this.#isLocal(stale)) {
        // Probes failing ≠ address gone: the listener still works, so keep it (and the phone's connections).
        this.#keptIp = stale;
      } else {
        try {
          unbound = await this.#o.removeHost(stale);
        } catch (err) {
          log.warn({ err, ip: stale }, 'could not stop listening on the old Tailscale IP');
          if (!next) this.#keptIp = stale; // retried on the next check
        }
        if (this.#stopped) return;
      }
    }

    let bound = false;
    if (next && !state.isListeningOn(next.ip)) {
      try {
        const addr = await this.#o.addHost(next.ip);
        bound = true;
        this.#lastBindError = null;
        log.info({ address: addr }, 'Tailscale is up: now reachable from the phone');
      } catch (err) {
        if (this.#stopped) return;
        const message = err instanceof Error ? err.message : String(err);
        if (/server is closed/.test(message)) {
          this.stop();
          return;
        }
        // Retried on the next check; only warn when the reason changes so a stuck bind doesn't flood the log.
        if (message !== this.#lastBindError) log.warn({ err, ip: next.ip }, 'could not listen on the Tailscale IP yet; will retry');
        this.#lastBindError = message;
      }
    }
    if (this.#stopped) return;

    const changed = state.setTailscale(next);
    if (changed && !next && this.#keptIp) {
      log.warn({ reason: result.error, ip: this.#keptIp }, 'Tailscale status is failing, but its IP is still on this PC: still listening there');
    } else if (changed && !next) log.warn({ reason: result.error, previousIp: prev?.ip }, 'Tailscale went down; the phone cannot reach this PC until it is back');
    else if (changed && prev && next) log.info({ ip: next.ip, dnsName: next.dnsName }, 'Tailscale address changed');
    if (changed || bound || unbound) this.#o.bus.publish(NETWORK_CHANGED_TOPIC, state.snapshot());
  }

  #isLocal(ip: string): boolean {
    try {
      return this.#o.hasLocalAddress(ip);
    } catch {
      return false; // can't tell → treat as gone (the listener is rebound when Tailscale is back)
    }
  }
}
