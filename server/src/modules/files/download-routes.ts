import type { FastifyInstance } from 'fastify';
import type { DriveGate } from './drive-gate.ts';
import { sendFileWithRange } from './download.ts';
import { MAX_PATH_LENGTH } from './paths.ts';

const downloadSchema = {
  querystring: {
    type: 'object',
    required: ['path'],
    additionalProperties: false,
    properties: {
      path: { type: 'string', minLength: 1, maxLength: MAX_PATH_LENGTH },
      /** true → Content-Disposition: inline (preview in the app); default attachment. */
      inline: { type: 'boolean', default: false },
    },
  },
} as const;

/**
 * GET /download?path&inline   → the file, streamed; Range → 206, bad range → 416 (HEAD supported).
 */
export function registerDownloadRoutes(app: FastifyInstance, gate: DriveGate): void {
  app.get<{ Querystring: { path: string; inline?: boolean } }>(
    '/download',
    { schema: downloadSchema },
    async (request, reply) =>
      sendFileWithRange(reply, request.query.path, {
        disposition: request.query.inline ? 'inline' : 'attachment',
        gate,
      }),
  );
}
