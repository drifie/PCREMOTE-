import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.ts';
import type { SessionSource } from './types.ts';

/** GET /sessions, GET /sessions/:id, GET /sessions/:id/messages — history (read-only). */

export const SESSIONS_DEFAULT_LIMIT = 30;
export const SESSIONS_MAX_LIMIT = 100;
export const MESSAGES_DEFAULT_LIMIT = 100;
export const MESSAGES_MAX_LIMIT = 500;

const sessionIdParam = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' } },
} as const;

const notFound = () => new ApiError(404, 'not_found', 'Session not found');

export function registerSessionRoutes(app: FastifyInstance, index: SessionSource): void {
  app.get<{ Querystring: { limit: number; cursor?: string; q?: string } }>(
    '/sessions',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: SESSIONS_MAX_LIMIT, default: SESSIONS_DEFAULT_LIMIT },
            cursor: { type: 'string', minLength: 1, maxLength: 1024 },
            q: { type: 'string', maxLength: 200 },
          },
        },
      },
    },
    async (request) => index.list(request.query),
  );

  app.get<{ Params: { id: string } }>('/sessions/:id', { schema: { params: sessionIdParam } }, async (request) => {
    const s = await index.get(request.params.id);
    if (!s) throw notFound();
    return s;
  });

  app.get<{ Params: { id: string }; Querystring: { limit: number; before?: string } }>(
    '/sessions/:id/messages',
    {
      schema: {
        params: sessionIdParam,
        querystring: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: MESSAGES_MAX_LIMIT, default: MESSAGES_DEFAULT_LIMIT },
            before: { type: 'string', minLength: 1, maxLength: 300 },
          },
        },
      },
    },
    async (request) => {
      const page = await index.messages(request.params.id, request.query);
      if (!page) throw notFound();
      return page;
    },
  );
}
