import type { FastifyInstance } from 'fastify';
import type { DeviceRegistry, ModuleContext } from '../../../shared/types.ts';
import { ApiError } from '../errors.ts';
import { paginate } from '../pagination.ts';
import { sortDeviceViews, toDeviceView } from './device-view.ts';

/**
 * Settings · Connected PC
 *   GET    /devices        paired phones, `current: true` on the one asking
 *   DELETE /devices/:id    unpair a phone (its token stops working immediately)
 *   POST   /pairing-code   new one-time 6-digit code for pairing another phone
 */

export const DEVICES_DEFAULT_LIMIT = 50;
export const DEVICES_MAX_LIMIT = 100;

/** Core uses UUIDs; this just keeps junk (path tricks, huge strings) out. */
const DEVICE_ID_PATTERN = '^[A-Za-z0-9_-]{1,100}$';

export interface DeviceRoutesDeps {
  devices: DeviceRegistry;
  bus: ModuleContext['bus'];
  log: ModuleContext['log'];
}

export function registerDeviceRoutes(app: FastifyInstance, deps: DeviceRoutesDeps): void {
  const { devices, bus, log } = deps;

  app.get<{ Querystring: { limit: number; cursor?: string } }>(
    '/devices',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: DEVICES_MAX_LIMIT, default: DEVICES_DEFAULT_LIMIT },
            cursor: { type: 'string', minLength: 1, maxLength: 200 },
          },
        },
      },
    },
    async (request) => {
      const currentId = request.device?.id;
      const views = sortDeviceViews((await devices.list()).map((d) => toDeviceView(d, currentId)));
      return paginate(views, request.query.limit, request.query.cursor);
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/devices/:id',
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: DEVICE_ID_PATTERN } } },
      },
    },
    async (request) => {
      const { id } = request.params;
      const wasCurrent = request.device?.id === id;
      const removed = await devices.revoke(id);
      if (!removed) throw new ApiError(404, 'not_found', 'Device not found');
      log.info({ deviceId: id, by: request.device?.id ?? null, wasCurrent }, 'settings: device unpaired');
      // Core already publishes core.device.revoked (and closes the phone's sockets); this one is the Settings view.
      bus.publish('settings.devices.changed', { removedId: id });
      return { id, revoked: true, wasCurrent };
    },
  );

  app.post('/pairing-code', { bodyLimit: 1024 }, async (request, reply) => {
    const { code, expiresAt } = await devices.createPairingCode();
    // The code itself is a secret: never logged, never broadcast on the bus, never cached.
    log.info({ by: request.device?.id ?? null, expiresAt }, 'settings: pairing code created');
    bus.publish('settings.pairing_code.created', { expiresAt });
    reply.header('cache-control', 'no-store');
    return reply.status(201).send({ code, expiresAt });
  });
}
