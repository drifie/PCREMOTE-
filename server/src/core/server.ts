import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../shared/config.ts';
import type { SectionModule } from '../shared/types.ts';
import { buildApp, type BuildAppOptions } from './app.ts';
import { startListening, type Listening } from './listen.ts';
import { hostOf } from './network.ts';
import { isTailscaleIPv4, probeTailscale, type TailscaleProbeResult } from './tailscale.ts';
import { NETWORK_CHANGED_TOPIC, TailscaleWatcher, type IntervalTimers } from './tailscale-watch.ts';
import { CORE_STATE_STORE, PcOnlineAnnouncer, emptyCoreState, type CoreStateFile, type TimeoutTimers } from './pc-online.ts';

export interface StartServerOptions extends Omit<BuildAppOptions, 'config' | 'modules'> {
  config: AppConfig;
  modules: SectionModule[];
  /** This PC's Tailscale address. Injectable for tests; defaults to `tailscale status --json` (read-only). */
  tailscale?: () => Promise<TailscaleProbeResult>;
  /** How often to re-check Tailscale (default 30 s); 0 disables the watcher (tests call `watcher.check()`). */
  tailscaleRecheckMs?: number;
  /** Timers for the watcher (tests). */
  timers?: IntervalTimers;
  /** Send "PC is on" once per Windows boot after listening (default true). */
  announcePcOnline?: boolean;
  /** Seconds since Windows booted (default `os.uptime()`); tests inject a fake. */
  uptimeSec?: () => number;
  /** Time of the newest Windows boot event (default: wevtutil, read-only; catches Fast Startup boots); tests inject a fake. */
  bootEventTimeMs?: (signal: AbortSignal) => Promise<number | null>;
  /** Retry delays for "PC is on" when the network isn't ready yet (tests). */
  pcOnlineRetryDelaysMs?: readonly number[];
  /** Timers for the "PC is on" retries (tests). */
  pcOnlineTimers?: TimeoutTimers;
}

export interface RunningServer {
  app: FastifyInstance;
  listening: Listening;
  /** Re-checks Tailscale every 30 s and starts listening on its IP when it shows up. */
  watcher: TailscaleWatcher;
  /** "PC is on" once per Windows boot; `pcOnline.done` resolves with what happened. */
  pcOnline: PcOnlineAnnouncer;
  stop(): Promise<void>;
}

/**
 * buildApp + listen on 127.0.0.1 and (if available) the Tailscale IPv4. Tailscale down → localhost only + warning,
 * and the watcher keeps checking so the phone can connect as soon as Tailscale is up (no restart needed).
 */
export async function startServer(opts: StartServerOptions): Promise<RunningServer> {
  const {
    tailscale = () => probeTailscale(),
    tailscaleRecheckMs,
    timers,
    announcePcOnline = true,
    uptimeSec,
    bootEventTimeMs,
    pcOnlineRetryDelaysMs,
    pcOnlineTimers,
    ...appOpts
  } = opts;
  const app = await buildApp(appOpts);
  let ts: TailscaleProbeResult;
  try {
    ts = await tailscale();
  } catch (err) {
    ts = { ip: null, error: err instanceof Error ? err.message : String(err) };
  }
  const network = app.core.network;
  const listening = await startListening(app, {
    port: opts.config.port,
    // A Tailscale listener failed (its IP went away): tell the phones it is gone; the watcher rebinds on its next check.
    onHostLost: () => app.core.bus.publish(NETWORK_CHANGED_TOPIC, network.snapshot()),
  });
  const primary = listening.addresses[0];
  network.attach(Number(primary.slice(hostOf(primary).length + 1)), () => listening.addresses);

  if (ts.ip && isTailscaleIPv4(ts.ip)) {
    network.setTailscale({ ip: ts.ip, dnsName: ts.dnsName ?? null });
    try {
      await listening.addHost(ts.ip);
    } catch (err) {
      app.log.warn({ err, ip: ts.ip }, 'could not listen on the Tailscale IP yet; reachable on this PC only, will retry');
    }
  } else {
    app.log.warn(
      `Tailscale is not available (${ts.error ?? (ts.ip ? `refused address ${ts.ip.slice(0, 64)}` : 'no IP')}). ` +
        `Listening on 127.0.0.1 only — the phone can't reach this PC until Tailscale is up (re-checked every 30 s).`,
    );
  }

  const watcher = new TailscaleWatcher({
    probe: tailscale,
    state: network,
    addHost: (host) => listening.addHost(host),
    removeHost: (host) => listening.removeHost(host),
    bus: app.core.bus,
    log: app.log.child({ section: 'network' }),
    intervalMs: tailscaleRecheckMs,
    timers,
  });
  network.onDispose(() => watcher.stop());
  watcher.start();

  app.log.info({ addresses: listening.addresses, tailscale: network.tailscale, version: app.core.version }, 'PC Remote is listening');
  if (app.core.failedModules.length) app.log.error({ sections: app.core.failedModules }, 'some sections failed to start');

  // Listening now: tell the phone the PC is on (once per Windows boot). Runs in the background; never blocks or throws.
  const pcOnline = new PcOnlineAnnouncer({
    store: app.core.ctx.store<CoreStateFile>(CORE_STATE_STORE, emptyCoreState),
    notifier: app.core.notifier,
    bus: app.core.bus,
    hostname: app.core.hostname,
    clock: app.core.clock,
    uptimeSec,
    bootEventTimeMs,
    log: app.log.child({ section: 'pc-online' }),
    retryDelaysMs: pcOnlineRetryDelaysMs,
    timers: pcOnlineTimers,
  });
  network.onDispose(() => void pcOnline.stop());
  if (announcePcOnline) void pcOnline.start();

  return {
    app,
    listening,
    watcher,
    pcOnline,
    stop: async () => {
      watcher.stop();
      await Promise.all([pcOnline.stop(), listening.close()]);
    },
  };
}

interface SignalSource {
  once(signal: 'SIGINT' | 'SIGTERM', fn: () => void): unknown;
}

/**
 * SIGINT/SIGTERM → stop() (modules stopped, sockets closed) → exit(0).
 * A second signal, or stop() taking longer than `forceAfterMs`, exits with 1.
 */
export function installShutdown(
  stop: () => Promise<void>,
  opts: {
    log: { info(msg: string): void; error(obj: unknown, msg?: string): void };
    exit?: (code: number) => void;
    proc?: SignalSource;
    forceAfterMs?: number;
  },
): void {
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const proc = opts.proc ?? process;
  const forceAfterMs = opts.forceAfterMs ?? 10_000;
  let stopping = false;
  const onSignal = (signal: string) => {
    if (stopping) {
      opts.log.info(`${signal} again, exiting now`);
      exit(1);
      return;
    }
    stopping = true;
    opts.log.info(`${signal} received, shutting down`);
    const timer = setTimeout(() => {
      opts.log.error({}, 'shutdown took too long, exiting');
      exit(1);
    }, forceAfterMs);
    timer.unref();
    stop().then(
      () => {
        clearTimeout(timer);
        exit(0);
      },
      (err: unknown) => {
        clearTimeout(timer);
        opts.log.error({ err }, 'shutdown failed');
        exit(1);
      },
    );
  };
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    const handler = () => {
      onSignal(sig);
      proc.once(sig, handler); // keep listening for the "second signal = force" case
    };
    proc.once(sig, handler);
  }
}

/** One clear line for a startup failure the owner can act on (no stack trace). */
export function describeStartupError(err: unknown, port: number): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'EADDRINUSE') return `Port ${port} on 127.0.0.1 is already in use. Is PC Remote already running?`;
  if (code === 'EACCES') return `Not allowed to listen on port ${port}. Pick another "port" in config.json.`;
  return `PC Remote failed to start: ${err instanceof Error ? err.message : String(err)}`;
}

interface CrashSource {
  on(event: 'unhandledRejection' | 'uncaughtException', fn: (err: unknown) => void): unknown;
}

/**
 * Keeps one bad promise in a section from taking the whole remote-control server down:
 * - unhandledRejection → logged, server keeps running (Node 24's default would crash the process).
 * - uncaughtException → logged, then the graceful stop path (modules stopped, children killed) and exit(1);
 *   a second exception, or stop() taking longer than `forceAfterMs`, exits 1 at once.
 * `getStop` returns null until the server is up (then the exception just exits 1).
 * The returned `crashed` turns true at the first uncaught exception: give installShutdown an exit that maps to 1
 * once it is set, so a SIGINT/SIGTERM arriving during a crash shutdown can't end the process with a clean 0.
 */
export function installCrashGuards(opts: {
  getStop: () => (() => Promise<void>) | null;
  log: { error(obj: unknown, msg?: string): void };
  exit?: (code: number) => void;
  proc?: CrashSource;
  forceAfterMs?: number;
}): { readonly crashed: boolean } {
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const proc = opts.proc ?? process;
  const forceAfterMs = opts.forceAfterMs ?? 10_000;
  let crashing = false;
  proc.on('unhandledRejection', (err) => {
    opts.log.error({ err }, 'unhandled promise rejection (server keeps running)');
  });
  proc.on('uncaughtException', (err) => {
    opts.log.error({ err }, 'uncaught exception, shutting down');
    if (crashing) {
      exit(1);
      return;
    }
    crashing = true;
    const stop = opts.getStop();
    if (!stop) {
      exit(1);
      return;
    }
    const timer = setTimeout(() => {
      opts.log.error({}, 'shutdown after crash took too long, exiting');
      exit(1);
    }, forceAfterMs);
    timer.unref();
    let stopping: Promise<void>;
    try {
      stopping = Promise.resolve(stop());
    } catch (e) {
      stopping = Promise.reject(e);
    }
    stopping
      .catch((e: unknown) => opts.log.error({ err: e }, 'shutdown after crash failed'))
      .finally(() => {
        clearTimeout(timer);
        exit(1);
      });
  });
  return {
    get crashed() {
      return crashing;
    },
  };
}
