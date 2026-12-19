import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { EventBus, type BusEvent } from './bus.ts';
import { defaultConfig, type AppConfig } from './config.ts';
import { openStore } from './store.ts';
import type { Device, DeviceRegistry, ModuleContext, Notification, SectionModule } from './types.ts';

export interface TestContext {
  ctx: ModuleContext;
  /** Every notification the module tried to send. */
  sent: Notification[];
  /** Every bus event published. */
  events: BusEvent[];
  /** Fake paired phones (Settings tests can mutate this). */
  devices: Device[];
  dataDir: string;
  cleanup(): Promise<void>;
}

/** A ModuleContext with a temp data dir, a recording notifier and a fake device registry. No network, no real notifications. */
export async function makeTestContext(overrides: Partial<AppConfig> = {}): Promise<TestContext> {
  const dataDir = await mkdtemp(join(tmpdir(), 'pcr-test-'));
  const config: AppConfig = { ...defaultConfig(dataDir), ...overrides, dataDir };
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.subscribe('*', (e) => events.push(e));
  const sent: Notification[] = [];
  const devices: Device[] = [];
  const registry: DeviceRegistry = {
    list: async () => [...devices],
    revoke: async (id) => {
      const i = devices.findIndex((d) => d.id === id);
      if (i < 0) return false;
      devices.splice(i, 1);
      return true;
    },
    createPairingCode: async () => ({ code: '123456', expiresAt: new Date(Date.now() + 300_000).toISOString() }),
  };
  const ctx: ModuleContext = {
    config,
    bus,
    notifier: { notify: async (n) => (sent.push(n), { sent: true }) },
    devices: registry,
    store: (name, fallback) => openStore(dataDir, name, fallback),
    log: Fastify({ logger: false }).log,
  };
  return { ctx, sent, events, devices, dataDir, cleanup: () => rm(dataDir, { recursive: true, force: true }) };
}

/** Mounts one section under /api/<name> (no auth) for app.inject() tests. */
export async function makeTestApp(
  mod: SectionModule,
  overrides: Partial<AppConfig> = {},
): Promise<TestContext & { app: FastifyInstance }> {
  const t = await makeTestContext(overrides);
  const app = Fastify({ logger: false });
  await app.register(async (scope) => mod.register(scope, t.ctx), { prefix: `/api/${mod.name}` });
  await app.ready();
  return {
    ...t,
    app,
    cleanup: async () => {
      await mod.stop?.();
      await app.close();
      await t.cleanup();
    },
  };
}
