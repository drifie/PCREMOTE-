import Fastify, { type FastifyInstance } from 'fastify';
import { makeTestContext, type TestContext } from '../../shared/testing.ts';
import type { AppConfig } from '../../shared/config.ts';
import type { Device, SectionModule } from '../../shared/types.ts';
import { createSettingsModule, type SettingsModuleDeps } from './index.ts';

/** Test-only. No network, no real notifications (makeTestContext's notifier just records). */

export const PHONE_A: Device = { id: '11111111-1111-4111-8111-111111111111', name: 'iPhone A', pairedAt: '2026-12-01T10:00:00.000Z', lastSeenAt: '2026-12-10T10:00:00.000Z' };
export const PHONE_B: Device = { id: '22222222-2222-4222-8222-222222222222', name: 'iPhone B', pairedAt: '2026-12-02T10:00:00.000Z', lastSeenAt: '2026-12-15T10:00:00.000Z' };
export const PHONE_C: Device = { id: '33333333-3333-4333-8333-333333333333', name: 'iPad', pairedAt: '2026-12-03T10:00:00.000Z' };

export interface SettingsTestApp extends TestContext {
  app: FastifyInstance;
  /** Mutable fake clock (ms) used by the test-notification cooldown. */
  clock: { now: number };
}

/**
 * Mounts the settings module under /api/settings like Core does, with a stand-in for Core's auth hook:
 * the `x-test-device` header picks which paired phone (by id) is `request.device`.
 */
export async function makeSettingsApp(
  opts: { config?: Partial<AppConfig>; deps?: SettingsModuleDeps; devices?: Device[] } = {},
): Promise<SettingsTestApp> {
  const t = await makeTestContext(opts.config ?? {});
  t.devices.push(...(opts.devices ?? [PHONE_A, PHONE_B, PHONE_C]).map((d) => ({ ...d })));
  const clock = { now: 1_000_000 };
  const mod: SectionModule = createSettingsModule({
    hostname: () => 'LOQ-TEST',
    now: () => clock.now,
    ...opts.deps,
  });
  const app = Fastify({ logger: false });
  app.addHook('onRequest', async (request) => {
    const id = request.headers['x-test-device'];
    if (typeof id === 'string') request.device = t.devices.find((d) => d.id === id);
  });
  await app.register(async (scope) => mod.register(scope, t.ctx), { prefix: '/api/settings' });
  await app.ready();
  return {
    ...t,
    app,
    clock,
    cleanup: async () => {
      await mod.stop?.();
      await app.close();
      await t.cleanup();
    },
  };
}
