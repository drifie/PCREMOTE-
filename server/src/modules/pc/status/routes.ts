import type { FastifyInstance } from 'fastify';
import type { StatusService } from './status-service.ts';

/** GET /status — live PC health for the phone's PC tab. */
export function registerStatusRoutes(app: FastifyInstance, status: StatusService): void {
  app.get('/status', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return status.get();
  });
}
