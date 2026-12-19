/**
 * Settings — mock handlers for /api/settings/* (shapes from server/src/modules/settings/**).
 * Sample data matches the design (v2-04-pc-settings.jpg): 2 paired phones, notifications "All on",
 * delivery "Bark · On this PC" (a self-hosted Bark server on the PC).
 * createSettingsMocks() gives fresh state (tests); settingsMocks is the app-wide instance (mock mode).
 */
import { ApiError } from '@/shared/api';
import { getMockEvents } from '@/core/connection/mock-events';
import type { MockHandlers } from '@/shared/mock';
import type { NotificationCategory, NotificationPrefs, PairedDevice } from './api';
import type { BarkView } from './bark-api';
import { barkKeyProblem, barkServerProblem } from './bark-format';

/** The phone mock mode runs as (= Core's MOCK_PC.deviceId). */
export const MOCK_CURRENT_DEVICE_ID = 'dev-iphone';
export const MOCK_PAIRING_CODE = '482913';
const CODE_TTL_MS = 5 * 60_000;
/** Like the PC (TEST_NOTIFICATION_COOLDOWN_MS): one test per category every 3 s, else 429. */
export const MOCK_TEST_COOLDOWN_MS = 3_000;

export function sampleDevices(now: number = Date.now()): PairedDevice[] {
  return [
    { id: MOCK_CURRENT_DEVICE_ID, name: 'iPhone', pairedAt: '2026-12-01T09:30:00.000Z', lastSeenAt: new Date(now).toISOString(), current: true },
    { id: 'dev-work', name: 'Work iPhone', pairedAt: '2026-12-04T18:12:00.000Z', lastSeenAt: new Date(now - 2 * 3_600_000).toISOString(), current: false },
  ];
}

export function samplePrefs(): NotificationPrefs {
  return { enabled: true, categories: { pc_online: true, claude_finished: true, claude_approval: true } };
}

/** The stored Bark settings (the real key — the mock, like the PC, only ever returns it masked). */
export interface MockBark {
  server: string;
  deviceKey: string;
}

export const MOCK_BARK_KEY = 'AbCdEfGhIjKlMnOpQrSt12';

export function sampleBark(): MockBark {
  return { server: 'http://localhost:8080', deviceKey: MOCK_BARK_KEY };
}

function maskKey(key: string): string {
  if (!key) return '';
  return key.length >= 12 ? `****${key.slice(-4)}` : '****';
}

/**
 * The PC's view of stored Bark settings. Mock PC has nothing in config.json; any valid server works (a self-hosted one
 * or the public api.day.app), so ready = configured.
 */
export function barkViewOf(b: MockBark): BarkView {
  const configured = !!b.server && !barkServerProblem(b.server) && !!b.deviceKey;
  return {
    server: b.server,
    deviceKey: maskKey(b.deviceKey),
    deviceKeySet: !!b.deviceKey,
    configured,
    ready: configured,
    source: { server: b.server ? 'settings' : 'none', deviceKey: b.deviceKey ? 'settings' : 'none' },
  };
}

export interface SettingsMockOptions {
  devices?: PairedDevice[];
  prefs?: NotificationPrefs;
  bark?: MockBark;
  /** 0 turns the test cooldown off. */
  testCooldownMs?: number;
  now?: () => number;
  /** Publish what the PC publishes for each write (settings.devices.changed, settings.notifications.changed …). */
  emit?: (topic: string, data: unknown) => void;
}

export function createSettingsMocks(opts: SettingsMockOptions = {}): MockHandlers {
  let devices = opts.devices ?? sampleDevices();
  let prefs = opts.prefs ?? samplePrefs();
  let bark = opts.bark ?? sampleBark();
  const cooldownMs = opts.testCooldownMs ?? MOCK_TEST_COOLDOWN_MS;
  const now = opts.now ?? Date.now;
  const lastTest = new Map<string, number>();
  const emit = opts.emit ?? (() => undefined);
  return {
    'GET /api/settings/devices': () => ({ items: devices, nextCursor: null }),

    'DELETE /api/settings/devices/:id': (req) => {
      const d = devices.find((x) => x.id === req.params.id);
      if (!d) throw new ApiError(404, 'not_found', 'Device not found');
      devices = devices.filter((x) => x.id !== d.id);
      emit('settings.devices.changed', { removedId: d.id });
      return { id: d.id, revoked: true, wasCurrent: d.current };
    },

    'POST /api/settings/pairing-code': () => {
      const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
      emit('settings.pairing_code.created', { expiresAt });
      return { code: MOCK_PAIRING_CODE, expiresAt };
    },

    'GET /api/settings/notifications': () => prefs,

    'PUT /api/settings/notifications': (req) => {
      const patch = (req.body ?? {}) as Partial<NotificationPrefs>;
      prefs = {
        enabled: typeof patch.enabled === 'boolean' ? patch.enabled : prefs.enabled,
        categories: { ...prefs.categories, ...(patch.categories ?? {}) },
      };
      emit('settings.notifications.changed', prefs);
      return prefs;
    },

    'GET /api/settings/bark': () => barkViewOf(bark),

    'PUT /api/settings/bark': (req) => {
      const body = (req.body ?? {}) as { server?: unknown; deviceKey?: unknown };
      const next = { ...bark };
      if (typeof body.server === 'string') {
        const problem = barkServerProblem(body.server);
        if (problem) throw new ApiError(400, 'invalid_request', problem);
        next.server = body.server.trim();
      }
      if (typeof body.deviceKey === 'string') {
        const k = body.deviceKey.trim();
        if (k !== maskKey(bark.deviceKey) || !bark.deviceKey) {
          if (k.startsWith('****')) throw new ApiError(400, 'invalid_request', '"deviceKey" looks masked; send the full Bark key');
          const problem = barkKeyProblem(k);
          if (problem) throw new ApiError(400, 'invalid_request', problem);
          next.deviceKey = k;
        }
      }
      bark = next;
      emit('settings.bark.changed', barkViewOf(bark));
      return barkViewOf(bark);
    },

    'POST /api/settings/notifications/test': (req) => {
      const category = (req.body as { category?: NotificationCategory } | undefined)?.category;
      if (!category || !(category in prefs.categories)) throw new ApiError(400, 'invalid_request', 'body/category must be one of the categories');
      const last = lastTest.get(category);
      const wait = last === undefined ? 0 : last + cooldownMs - now();
      if (wait > 0) throw new ApiError(429, 'too_many_requests', `Wait ${Math.ceil(wait / 1000)} s before sending another test notification`);
      lastTest.set(category, now());
      const view = barkViewOf(bark);
      if (!prefs.enabled) return { sent: false, reason: 'disabled' };
      if (!prefs.categories[category]) return { sent: false, reason: 'muted_by_settings' };
      if (!view.configured) return { sent: false, reason: 'not_configured' };
      return { sent: true };
    },
  };
}

export const settingsMocks: MockHandlers = createSettingsMocks({ emit: (topic, data) => getMockEvents().emit(topic, data) });
