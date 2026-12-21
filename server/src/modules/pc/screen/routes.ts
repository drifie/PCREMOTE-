import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.ts';
import { parseInputEvent } from './input-script.ts';
import type { InputService } from './input-service.ts';
import type { ScreenService } from './screen-service.ts';

export const SCREEN_DEFAULT_MAX_WIDTH = 1600;
export const SCREEN_MIN_WIDTH = 160;
export const SCREEN_MAX_WIDTH = 7680;
export const SCREEN_DEFAULT_QUALITY = 70;

/** GET /screen?maxWidth&quality → image/jpeg of the whole desktop. POST /input → remote mouse/keyboard. */
export function registerScreenRoutes(app: FastifyInstance, screen: ScreenService, input?: InputService): void {
  app.get<{ Querystring: { maxWidth: number; quality: number } }>(
    '/screen',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            maxWidth: { type: 'integer', minimum: SCREEN_MIN_WIDTH, maximum: SCREEN_MAX_WIDTH, default: SCREEN_DEFAULT_MAX_WIDTH },
            quality: { type: 'integer', minimum: 1, maximum: 100, default: SCREEN_DEFAULT_QUALITY },
          },
        },
      },
    },
    async (request, reply) => {
      const shot = await screen.capture({ maxWidth: request.query.maxWidth, quality: request.query.quality });
      return reply
        .type('image/jpeg')
        .header('Cache-Control', 'no-store')
        .header('X-Screen-Width', String(shot.screenWidth))
        .header('X-Screen-Height', String(shot.screenHeight))
        .header('X-Image-Width', String(shot.width))
        .header('X-Image-Height', String(shot.height))
        .send(shot.jpeg);
    },
  );

  if (input) {
    app.post<{ Body: unknown }>(
      '/input',
      {
        schema: {
          body: { type: 'object', additionalProperties: true },
        },
      },
      async (request, reply) => {
        const event = parseInputEvent(request.body);
        if (!event) {
          throw new ApiError(400, 'invalid_request', 'Invalid input event');
        }
        await input.send(event);
        return reply.code(204).send();
      },
    );
  }
}
