import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DeviceService } from './devices.ts';
import { errorBody } from './errors.ts';

/** Routes reachable without a token: "METHOD <route pattern>". Everything else (incl. unknown URLs) needs one. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set(['GET /api/health', 'HEAD /api/health', 'POST /api/pair']);
export const WS_ROUTE = '/ws';

/** `Bearer <token>` → token. Undefined for anything else. */
export function bearerToken(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string') return undefined;
  const m = /^Bearer[ \t]+([^\s]+)[ \t]*$/i.exec(header);
  return m?.[1];
}

function tokenFor(request: FastifyRequest, route: string | undefined): string | undefined {
  const fromHeader = bearerToken(request.headers.authorization);
  if (fromHeader !== undefined || request.headers.authorization !== undefined) return fromHeader;
  // Browsers/RN can't set headers on a WebSocket, so /ws (and only /ws) accepts ?token=.
  if (route === WS_ROUTE) {
    const t = (request.query as Record<string, unknown> | undefined)?.token;
    if (typeof t === 'string') return t;
  }
  return undefined;
}

/** Root onRequest hook: a valid token sets `request.device`; otherwise 401 before any handler or body parsing runs. */
export function installAuth(app: FastifyInstance, devices: DeviceService): void {
  app.decorateRequest('device', undefined);
  app.addHook('onRequest', async (request, reply) => {
    const route = request.routeOptions.url;
    if (route !== undefined && PUBLIC_ROUTES.has(`${request.method} ${route}`)) return;
    const token = tokenFor(request, route);
    const device = token === undefined ? null : await devices.authenticate(token);
    if (!device) {
      reply
        .code(401)
        .header('www-authenticate', 'Bearer')
        .send(errorBody('unauthorized', token === undefined ? 'Missing token' : 'Invalid or revoked token'));
      return reply;
    }
    request.device = device;
  });
}
