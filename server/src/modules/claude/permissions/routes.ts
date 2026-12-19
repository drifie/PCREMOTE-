import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.ts';
import { DENY_MESSAGE_MAX, type PhonePermissionBroker } from './phone-broker.ts';
import type { PermissionAnswer } from './types.ts';

/** GET /permissions, POST /permissions/:id — approve / deny from the phone (Wave C). */

const UUID = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
const SESSION_ID = '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$';

export function registerPermissionRoutes(app: FastifyInstance, broker: PhonePermissionBroker): void {
  app.get<{ Querystring: { sessionId?: string } }>(
    '/permissions',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { sessionId: { type: 'string', pattern: SESSION_ID } },
        },
      },
    },
    async (request) => ({ items: broker.list(request.query.sessionId), nextCursor: null }),
  );

  app.post<{ Params: { id: string }; Body: PermissionAnswer }>(
    '/permissions/:id',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', pattern: UUID } },
        },
        body: {
          type: 'object',
          required: ['decision'],
          additionalProperties: false,
          properties: {
            decision: { type: 'string', enum: ['allow', 'deny'] },
            message: { type: 'string', maxLength: DENY_MESSAGE_MAX },
            always: { type: 'boolean' },
          },
        },
      },
    },
    async (request) => {
      const resolved = broker.answer(request.params.id, request.body);
      if (!resolved) {
        throw new ApiError(404, 'permission_not_found', 'This approval request is no longer waiting (answered, stopped or expired)');
      }
      return resolved;
    },
  );
}
