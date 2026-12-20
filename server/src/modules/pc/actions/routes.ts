import type { FastifyInstance } from 'fastify';
import type { ActionRunner } from './action-runner.ts';
import { ACTION_ID_PATTERN } from './catalog.ts';

/** GET /actions (names only), POST /actions/:id/run. Actions are defined on the PC; the phone can't create or edit them. */
export function registerActionRoutes(app: FastifyInstance, actions: ActionRunner): void {
  app.get('/actions', async () => ({ items: actions.list(), nextCursor: null }));

  app.post<{ Params: { id: string } }>(
    '/actions/:id/run',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', pattern: ACTION_ID_PATTERN } },
        },
      },
    },
    async (request) => {
      const body = request.body as { password?: unknown } | undefined;
      const password = typeof body?.password === 'string' ? body.password : undefined;
      return actions.run(request.params.id, password);
    },
  );
}
