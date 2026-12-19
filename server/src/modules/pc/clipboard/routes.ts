import type { FastifyInstance } from 'fastify';
import type { ClipboardService } from './clipboard-service.ts';

/**
 * GET /clipboard → { text, truncated }; PUT /clipboard { text } → { ok, length }.
 * The body limit is larger than 1 MB because JSON escaping can grow text up to 6×;
 * the real limit (1 MB of UTF-8) is checked on the decoded text.
 */
export const CLIPBOARD_BODY_LIMIT = 8 * 1024 * 1024;

export function registerClipboardRoutes(app: FastifyInstance, clipboard: ClipboardService): void {
  app.get('/clipboard', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return clipboard.read();
  });

  app.put<{ Body: { text: string } }>(
    '/clipboard',
    {
      bodyLimit: CLIPBOARD_BODY_LIMIT,
      schema: {
        body: {
          type: 'object',
          required: ['text'],
          additionalProperties: false,
          // UTF-16 length ≤ UTF-8 length, so this never rejects valid text; bytes are checked in the service.
          properties: { text: { type: 'string', maxLength: clipboard.maxBytes } },
        },
      },
    },
    async (request) => clipboard.write(request.body.text),
  );
}
