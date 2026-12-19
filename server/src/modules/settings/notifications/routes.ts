import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../../../shared/config.ts';
import type { BarkSettings, ModuleContext, NotificationCategory, NotificationPrefs, NotifyResult } from '../../../shared/types.ts';
import { ApiError } from '../errors.ts';
import type { SettingsStore } from '../settings-store.ts';
import { applyBarkPatch, parseBarkPatch, toBarkView } from './bark.ts';
import { NOTIFICATION_CATEGORIES } from './categories.ts';
import { applyPrefsPatch, parsePrefsPatch } from './prefs.ts';
import { buildTestNotification, type Cooldown } from './test-notification.ts';

/**
 * Settings · Notification settings
 *   GET  /notifications        NotificationPrefs (master switch + per category)
 *   PUT  /notifications        change any subset of the switches → the new prefs
 *   GET  /bark                 Bark server + masked device key
 *   PUT  /bark                 change server and/or key ("" clears → Core falls back to config.json)
 *   POST /notifications/test   { category } → the notifier's { sent, reason? }
 */

export interface NotificationRoutesDeps {
  prefs: SettingsStore<NotificationPrefs>;
  bark: SettingsStore<BarkSettings>;
  config: Pick<AppConfig, 'barkServer' | 'barkDeviceKey'>;
  notifier: ModuleContext['notifier'];
  bus: ModuleContext['bus'];
  log: ModuleContext['log'];
  hostname: () => string;
  testCooldown: Cooldown;
}

const BODY_LIMIT = 16 * 1024;
// Bodies are validated strictly in prefs.ts / bark.ts: the schema only says "object" so Fastify's
// type coercion can't turn "false" into false behind our back.
const objectBody = { type: 'object' } as const;

export function registerNotificationRoutes(app: FastifyInstance, deps: NotificationRoutesDeps): void {
  const { prefs, bark, config, notifier, bus, log } = deps;

  app.get('/notifications', async () => prefs.read());

  app.put('/notifications', { bodyLimit: BODY_LIMIT, schema: { body: objectBody } }, async (request) => {
    const patch = parsePrefsPatch(request.body);
    const next = await prefs.update((current) => applyPrefsPatch(current, patch));
    bus.publish('settings.notifications.changed', next);
    return next;
  });

  app.get('/bark', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return toBarkView(await bark.read(), config);
  });

  app.put('/bark', { bodyLimit: BODY_LIMIT, schema: { body: objectBody } }, async (request, reply) => {
    const patch = parseBarkPatch(request.body);
    const next = await bark.update((current) => applyBarkPatch(current, patch));
    const view = toBarkView(next, config);
    // Never log or publish the key itself — only the masked view.
    log.info({ server: view.server, deviceKeySet: view.deviceKeySet }, 'settings: bark settings changed');
    bus.publish('settings.bark.changed', view);
    reply.header('cache-control', 'no-store');
    return view;
  });

  app.post<{ Body: { category: NotificationCategory } }>(
    '/notifications/test',
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        body: {
          type: 'object',
          required: ['category'],
          additionalProperties: false,
          properties: { category: { type: 'string', enum: [...NOTIFICATION_CATEGORIES] } },
        },
      },
    },
    async (request, reply) => {
      const retryAfterSec = deps.testCooldown.take(request.body.category);
      if (retryAfterSec > 0) {
        reply.header('retry-after', String(retryAfterSec));
        throw new ApiError(429, 'too_many_requests', `Wait ${retryAfterSec} s before sending another test notification`);
      }
      const n = buildTestNotification(request.body.category, deps.hostname());
      let result: NotifyResult;
      try {
        const r = await notifier.notify(n);
        result = { sent: r.sent === true, ...(r.reason ? { reason: String(r.reason) } : {}) };
      } catch (err) {
        // The Notifier contract says it never throws; if it does anyway, report it instead of a 500.
        log.warn({ err }, 'settings: notifier threw on a test notification');
        result = { sent: false, reason: 'notifier_error' };
      }
      log.info({ category: n.category, sent: result.sent, reason: result.reason }, 'settings: test notification');
      return result;
    },
  );
}
