import fastifyWebsocket from '@fastify/websocket';
import type { Socket } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { EventBus } from '../shared/bus.ts';
import { WS_ROUTE } from './auth.ts';
import { MAX_DEVICE_NAME_LENGTH } from './devices.ts';
import type { NetworkState } from './network.ts';
import { errorBody } from './errors.ts';
import type { PairingService } from './pairing.ts';
import type { HubSocket, WsHub } from './ws-hub.ts';

export interface HealthInfo {
  app: 'pc-remote';
  version: string;
  hostname: string;
  startedAt: string;
}

/**
 * GET /api/health — public, nothing secret. `tailscale` is the cached address from the Tailscale watcher
 * ({ ip, dnsName } or null): this public route never starts a process, so it can't be used to load the PC.
 */
export function registerHealthRoute(app: FastifyInstance, info: HealthInfo, network: Pick<NetworkState, 'tailscale'>): void {
  app.get('/api/health', async () => ({ ...info, tailscale: network.tailscale }));
}

interface PairBody {
  code: string;
  deviceName: string;
}

/** POST /api/pair { code, deviceName } → { token, device }. Public. */
export function registerPairRoute(app: FastifyInstance, pairing: PairingService, bus: EventBus): void {
  app.post<{ Body: PairBody }>(
    '/api/pair',
    {
      bodyLimit: 4 * 1024,
      schema: {
        body: {
          type: 'object',
          required: ['code', 'deviceName'],
          additionalProperties: false,
          properties: {
            code: { type: 'string', pattern: '^[0-9]{6}$' },
            deviceName: { type: 'string', minLength: 1, maxLength: MAX_DEVICE_NAME_LENGTH },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await pairing.redeem(request.body.code, request.body.deviceName);
      if (result.ok) {
        request.log.info({ deviceId: result.device.id, deviceName: result.device.name }, 'phone paired');
        bus.publish('core.device.paired', { device: result.device });
        return { token: result.token, device: result.device };
      }
      if (result.reason === 'invalid_name') {
        return reply.code(400).send(errorBody('invalid_request', 'deviceName must contain visible characters'));
      }
      if (result.reason === 'locked') {
        request.log.warn({ lockedUntil: result.lockedUntil }, 'pairing locked after too many wrong codes');
        return reply
          .code(429)
          .header('retry-after', String(result.retryAfterSec))
          .send(errorBody('pairing_locked', `Too many wrong codes. Pairing is locked until ${result.lockedUntil}`));
      }
      request.log.warn('wrong pairing code');
      return reply.code(401).send(errorBody('invalid_code', 'Pairing code is wrong or expired'));
    },
  );
}

/** GET /ws?token= — authenticated by the root auth hook before the upgrade happens. */
export async function registerWebSocketRoute(app: FastifyInstance, hub: WsHub): Promise<void> {
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });
  // A refused upgrade (401 etc.) is answered over the raw socket, which Node no longer reads or tracks.
  // Finish it properly so it doesn't linger forever (and block server.close()).
  app.addHook('onResponse', async (request, reply) => {
    if (!request.raw.headers.upgrade || reply.statusCode < 400) return;
    const socket = request.raw.socket as Socket | undefined;
    if (!socket || socket.destroyed) return;
    socket.end();
    socket.resume();
    setTimeout(() => socket.destroy(), 2_000).unref();
  });
  app.get(WS_ROUTE, { websocket: true }, (socket, request) => {
    const device = request.device;
    if (!device) {
      // Can't happen behind the auth hook; fail closed anyway.
      socket.close(1008, 'unauthorized');
      return;
    }
    hub.attach(socket as unknown as HubSocket, device);
  });
}
