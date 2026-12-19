import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.ts';
import type { PromptLibrary } from './prompt-library.ts';
import { CWD_MAX_CHARS, TEXT_MAX_CHARS, TITLE_MAX_CHARS, type PromptInput, type PromptPatch } from './types.ts';

/** GET /prompts, GET /prompts/:id, POST /prompts, PUT /prompts/:id, DELETE /prompts/:id. */

export const PROMPTS_DEFAULT_LIMIT = 100;
export const PROMPTS_MAX_LIMIT = 500;

const UUID = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

const idParam = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: UUID } },
} as const;

// Lengths are re-checked after trimming in validate.ts; the schema rejects obviously bad input early.
const fields = {
  title: { type: 'string', minLength: 1, maxLength: TITLE_MAX_CHARS * 4 },
  text: { type: 'string', minLength: 1, maxLength: TEXT_MAX_CHARS },
  cwd: { type: ['string', 'null'], maxLength: CWD_MAX_CHARS },
} as const;

const notFound = () => new ApiError(404, 'not_found', 'Prompt not found');

function encodeOffset(n: number): string {
  return Buffer.from(JSON.stringify({ o: n }), 'utf8').toString('base64url');
}

function decodeOffset(cursor: string): number {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const o = (v as { o?: unknown } | null)?.o;
    if (typeof o === 'number' && Number.isSafeInteger(o) && o >= 0) return o;
  } catch {
    // fall through
  }
  throw new ApiError(400, 'invalid_cursor', 'Invalid cursor');
}

export function registerPromptRoutes(app: FastifyInstance, library: PromptLibrary): void {
  app.get<{ Querystring: { limit: number; cursor?: string; q?: string } }>(
    '/prompts',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: PROMPTS_MAX_LIMIT, default: PROMPTS_DEFAULT_LIMIT },
            cursor: { type: 'string', minLength: 1, maxLength: 200 },
            q: { type: 'string', maxLength: 200 },
          },
        },
      },
    },
    async (request) => {
      const { limit, cursor, q } = request.query;
      const offset = cursor ? decodeOffset(cursor) : 0;
      const all = await library.list(q);
      const items = all.slice(offset, offset + limit);
      return { items, nextCursor: offset + items.length < all.length ? encodeOffset(offset + items.length) : null };
    },
  );

  app.get<{ Params: { id: string } }>('/prompts/:id', { schema: { params: idParam } }, async (request) => {
    const p = await library.get(request.params.id);
    if (!p) throw notFound();
    return p;
  });

  app.post<{ Body: PromptInput }>(
    '/prompts',
    {
      schema: {
        body: { type: 'object', required: ['title', 'text'], additionalProperties: false, properties: fields },
      },
    },
    async (request, reply) => {
      const p = await library.create(request.body);
      return reply.status(201).send(p);
    },
  );

  app.put<{ Params: { id: string }; Body: PromptPatch }>(
    '/prompts/:id',
    {
      schema: {
        params: idParam,
        body: { type: 'object', additionalProperties: false, properties: fields },
      },
    },
    async (request) => {
      const p = await library.update(request.params.id, request.body);
      if (!p) throw notFound();
      return p;
    },
  );

  app.delete<{ Params: { id: string } }>('/prompts/:id', { schema: { params: idParam } }, async (request, reply) => {
    if (!(await library.remove(request.params.id))) throw notFound();
    return reply.status(204).send();
  });
}
