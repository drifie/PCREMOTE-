import { hostname as osHostname } from 'node:os';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { EventBus } from '../shared/bus.ts';
import type { AppConfig } from '../shared/config.ts';
import type { DeviceRegistry, ModuleContext, Notifier, SectionModule } from '../shared/types.ts';
import { installAuth } from './auth.ts';
import { systemClock, type Clock } from './clock.ts';
import { DEVICES_STORE, DeviceService, emptyDevicesFile } from './devices.ts';
import { installErrorHandling } from './errors.ts';
import coreModule from './module.ts';
import { NetworkState } from './network.ts';
import { createBarkNotifier, type BarkNotifierOptions } from './notifier.ts';
import { PAIRING_STORE, PairingService, emptyPairingFile } from './pairing.ts';
import { registerHealthRoute, registerPairRoute, registerWebSocketRoute } from './routes.ts';
import { createStoreFactory } from './stores.ts';
import { readServerVersion } from './version.ts';
import { WsHub } from './ws-hub.ts';

export interface BuildAppOptions {
  config: AppConfig;
  /** Section modules to mount under /api/<name> — main.ts passes modules/registry.ts. */
  modules: SectionModule[];
  /** Defaults to the Bark notifier. */
  notifier?: Notifier;
  /** fetch used by the default Bark notifier (tests inject a fake). */
  fetch?: BarkNotifierOptions['fetch'];
  clock?: Clock;
  bus?: EventBus;
  version?: string;
  hostname?: string;
  logger?: FastifyServerOptions['logger'];
  /** WebSocket heartbeat interval; 0 disables the timer (tests call hub.heartbeat() themselves). */
  heartbeatMs?: number;
  /** How long a closing WebSocket may take to finish the close handshake (default 5 s). */
  wsCloseGraceMs?: number;
}

/** Core's services, reachable as `app.core` (used by main, the CLI and tests). */
export interface CoreServices {
  ctx: ModuleContext;
  bus: EventBus;
  devices: DeviceService;
  pairing: PairingService;
  registry: DeviceRegistry;
  notifier: Notifier;
  hub: WsHub;
  /** Where the phone can reach this PC (Tailscale address, bound listeners). Filled in by startServer. */
  network: NetworkState;
  clock: Clock;
  hostname: string;
  version: string;
  startedAt: string;
  /** Sections whose register() threw — the rest of the server keeps working. */
  failedModules: string[];
}

declare module 'fastify' {
  interface FastifyInstance {
    core: CoreServices;
  }
}

const MODULE_NAME = /^[a-z][a-z0-9-]*$/;

function checkModules(mods: SectionModule[]): void {
  const seen = new Set<string>();
  for (const m of mods) {
    if (!m || typeof m.register !== 'function') throw new Error('section module without register()');
    if (!MODULE_NAME.test(m.name)) throw new Error(`invalid section module name "${m.name}"`);
    if (seen.has(m.name)) throw new Error(`duplicate section module "${m.name}"`);
    seen.add(m.name);
  }
}

/**
 * The whole HTTP + WebSocket API: auth hook, /api/health, /api/pair, /ws, Core's /api/core
 * routes and every section module under /api/<name>. Not listening yet — see listen.ts.
 */
export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = opts;
  const clock = opts.clock ?? systemClock;
  const bus = opts.bus ?? new EventBus();
  const version = opts.version ?? readServerVersion();
  const startedAt = new Date(clock.now()).toISOString();
  const mods = [coreModule, ...opts.modules];
  checkModules(mods);

  const app = Fastify({ logger: opts.logger ?? false, trustProxy: false });
  installErrorHandling(app);

  const store = createStoreFactory(config.dataDir);
  const devices = new DeviceService({ store: store(DEVICES_STORE, emptyDevicesFile), clock, log: app.log });
  const pairing = new PairingService({ store: store(PAIRING_STORE, emptyPairingFile), devices, clock });
  const registry: DeviceRegistry = {
    list: () => devices.list(),
    revoke: (id) => devices.revoke(id),
    createPairingCode: () => pairing.createPairingCode(),
  };
  const notifier =
    opts.notifier ??
    createBarkNotifier({ config, store, fetch: opts.fetch, log: app.log.child({ section: 'notifier' }) });
  const ctx: ModuleContext = { config, bus, notifier, devices: registry, store, log: app.log };

  const hub = new WsHub({ bus, serverVersion: version, log: app.log, heartbeatMs: opts.heartbeatMs, closeGraceMs: opts.wsCloseGraceMs });
  const offRevoke = devices.onRevoke((d) => {
    hub.closeDevice(d.id);
    bus.publish('core.device.revoked', { id: d.id });
  });

  const network = new NetworkState(config.port);
  const hostname = opts.hostname ?? osHostname();
  const failedModules: string[] = [];
  const services: CoreServices = {
    ctx,
    bus,
    devices,
    pairing,
    registry,
    notifier,
    hub,
    network,
    clock,
    hostname,
    version,
    startedAt,
    failedModules,
  };
  app.decorate('core', services);

  installAuth(app, devices);
  await registerWebSocketRoute(app, hub);
  registerHealthRoute(app, { app: 'pc-remote', version, hostname, startedAt }, network);
  registerPairRoute(app, pairing, bus);

  for (const mod of mods) {
    const modCtx: ModuleContext = { ...ctx, log: app.log.child({ section: mod.name }) };
    app.register(
      async (scope) => {
        try {
          await mod.register(scope, modCtx);
        } catch (err) {
          failedModules.push(mod.name);
          app.log.error({ err, section: mod.name }, 'section failed to register; continuing without it');
        }
      },
      { prefix: `/api/${mod.name}` },
    );
  }

  app.addHook('onReady', async () => {
    hub.start();
  });
  app.addHook('onClose', async () => {
    offRevoke();
    network.dispose();
    hub.stop();
    for (const mod of mods) {
      try {
        await mod.stop?.();
      } catch (err) {
        app.log.error({ err, section: mod.name }, 'section failed to stop');
      }
    }
  });

  return app;
}
