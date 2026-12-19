// Test-only helpers for Core (not a test file itself).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { BusEvent } from '../shared/bus.ts';
import { defaultConfig, type AppConfig } from '../shared/config.ts';
import type { Notification, Notifier, SectionModule } from '../shared/types.ts';
import { buildApp, type BuildAppOptions } from './app.ts';
import type { Clock } from './clock.ts';

export interface FakeClock extends Clock {
  advance(ms: number): void;
  set(ms: number): void;
}

export function fakeClock(start = Date.parse('2026-01-01T00:00:00.000Z')): FakeClock {
  let t = start;
  return {
    now: () => t,
    advance(ms) {
      t += ms;
    },
    set(ms) {
      t = ms;
    },
  };
}

export async function tempDir(): Promise<{ dir: string; cleanup(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'pcr-core-'));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** A fetch that must never be called (proves no real network). */
export const forbiddenFetch = async (): Promise<Response> => {
  throw new Error('network access is not allowed in tests');
};

export interface CoreTestApp {
  app: FastifyInstance;
  config: AppConfig;
  clock: FakeClock;
  sent: Notification[];
  events: BusEvent[];
  cleanup(): Promise<void>;
}

/** buildApp over a temp data dir with a recording notifier, a fake clock and no heartbeat timer. */
export async function makeCoreApp(
  opts: Partial<Omit<BuildAppOptions, 'config'>> & { config?: Partial<AppConfig> } = {},
): Promise<CoreTestApp> {
  const tmp = await tempDir();
  const config: AppConfig = { ...defaultConfig(tmp.dir), ...opts.config, dataDir: tmp.dir };
  const clock = (opts.clock as FakeClock | undefined) ?? fakeClock();
  const sent: Notification[] = [];
  const notifier: Notifier = opts.notifier ?? { notify: async (n) => (sent.push(n), { sent: true }) };
  const modules: SectionModule[] = opts.modules ?? [];
  const app = await buildApp({
    version: '9.9.9-test',
    hostname: 'test-pc',
    heartbeatMs: 0,
    wsCloseGraceMs: 20,
    fetch: forbiddenFetch,
    ...opts,
    config,
    modules,
    clock,
    notifier,
  });
  const events: BusEvent[] = [];
  app.core.bus.subscribe('*', (e) => events.push(e));
  return {
    app,
    config,
    clock,
    sent,
    events,
    cleanup: async () => {
      await app.close();
      await tmp.cleanup();
    },
  };
}

/** Pairs a phone through the real HTTP flow and returns its token + device id. */
export async function pairPhone(app: FastifyInstance, deviceName = 'iPhone'): Promise<{ token: string; deviceId: string }> {
  const { code } = await app.core.registry.createPairingCode();
  const res = await app.inject({ method: 'POST', url: '/api/pair', payload: { code, deviceName } });
  if (res.statusCode !== 200) throw new Error(`pairing failed: ${res.statusCode} ${res.body}`);
  const body = res.json() as { token: string; device: { id: string } };
  return { token: body.token, deviceId: body.device.id };
}
