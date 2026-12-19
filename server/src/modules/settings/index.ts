import { hostname as osHostname } from 'node:os';
import { STORES, type BarkSettings, type NotificationPrefs, type SectionModule } from '../../shared/types.ts';
import { registerDeviceRoutes } from './devices/routes.ts';
import { installErrorHandler } from './errors.ts';
import { acceptEmptyJsonBodies } from './json-body.ts';
import { emptyBark, normalizeBark } from './notifications/bark.ts';
import { defaultPrefs, normalizePrefs } from './notifications/prefs.ts';
import { registerNotificationRoutes } from './notifications/routes.ts';
import { Cooldown } from './notifications/test-notification.ts';
import { SettingsStore } from './settings-store.ts';

/**
 * settings section — routes are mounted under /api/settings.
 *   Connected PC:          GET /devices, DELETE /devices/:id, POST /pairing-code
 *   Notification settings: GET/PUT /notifications, GET/PUT /bark, POST /notifications/test
 *
 * No timers, watchers or child processes; notifications only go out through ctx.notifier.
 */
export interface SettingsModuleDeps {
  /** PC name used in the test notification (default os.hostname()). */
  hostname?: () => string;
  /** Minimum gap between two test notifications (default 3 s). */
  testCooldownMs?: number;
  /** Clock for the test-notification cooldown. */
  now?: () => number;
}

export const TEST_NOTIFICATION_COOLDOWN_MS = 3_000;

export function createSettingsModule(deps: SettingsModuleDeps = {}): SectionModule {
  return {
    name: 'settings',
    async register(app, ctx) {
      installErrorHandler(app);
      acceptEmptyJsonBodies(app);
      const log = ctx.log.child({ section: 'settings' });

      registerDeviceRoutes(app, { devices: ctx.devices, bus: ctx.bus, log });

      registerNotificationRoutes(app, {
        prefs: new SettingsStore<NotificationPrefs>(
          ctx.store(STORES.notificationPrefs, defaultPrefs),
          normalizePrefs,
          log,
          STORES.notificationPrefs,
        ),
        bark: new SettingsStore<BarkSettings>(ctx.store(STORES.bark, emptyBark), normalizeBark, log, STORES.bark),
        config: ctx.config,
        notifier: ctx.notifier,
        bus: ctx.bus,
        log,
        hostname: deps.hostname ?? osHostname,
        testCooldown: new Cooldown(deps.testCooldownMs ?? TEST_NOTIFICATION_COOLDOWN_MS, deps.now),
      });
    },
  };
}

const settingsModule: SectionModule = createSettingsModule();

export default settingsModule;
