import type { FastifyInstance } from 'fastify';

/** Body limit for JSON on routes that don't set their own (route-level `bodyLimit` still wins). */
export const JSON_BODY_LIMIT = 16 * 1024;

/**
 * Fastify's JSON parser for the settings scope, except that an empty body is accepted (as `undefined`) instead of
 * a 400. iOS HTTP clients often send `Content-Type: application/json` on every request, also bodyless ones like
 * POST /pairing-code. Everything else is Fastify's own parser: same errors (invalid_json) and the same
 * __proto__ / constructor poisoning protection. Routes that need a body still answer an empty one with 400
 * through their schema / strict body parsing.
 */
export function acceptEmptyJsonBodies(app: FastifyInstance): void {
  const parseJson = app.getDefaultJsonParser('error', 'error');
  // Encapsulated: only replaces the parser inside the settings plugin, not Core's or other sections'.
  if (app.hasContentTypeParser('application/json')) app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: JSON_BODY_LIMIT }, (request, body, done) => {
    if ((body as string).trim() === '') {
      done(null, undefined);
      return;
    }
    parseJson(request, body as string, done);
  });
}
