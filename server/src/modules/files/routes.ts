import type { FastifyInstance } from 'fastify';
import { DEFAULT_LIMIT, MAX_LIMIT, type FileBrowser, type ListQuery } from './browser.ts';
import { MAX_PATH_LENGTH } from './paths.ts';

const pathParam = { type: 'string', minLength: 1, maxLength: MAX_PATH_LENGTH } as const;

const listSchema = {
  querystring: {
    type: 'object',
    required: ['path'],
    additionalProperties: false,
    properties: {
      path: pathParam,
      sort: { type: 'string', enum: ['name', 'date', 'size'], default: 'name' },
      order: { type: 'string', enum: ['asc', 'desc'] },
      showHidden: { type: 'boolean', default: false },
      cursor: { type: 'string', maxLength: 4096 },
      limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
    },
  },
} as const;

const statSchema = {
  querystring: {
    type: 'object',
    required: ['path'],
    additionalProperties: false,
    properties: { path: pathParam },
  },
} as const;

/**
 * GET /roots                     → { drives, shortcuts }
 * GET /list?path&sort&order&showHidden&cursor&limit → { path, parent, items, nextCursor, total }
 * GET /stat?path                 → one entry + parent + createdAt
 */
export function registerBrowserRoutes(app: FastifyInstance, browser: FileBrowser): void {
  app.get('/roots', async () => browser.roots());

  app.get<{ Querystring: ListQuery }>('/list', { schema: listSchema }, async (request) => browser.list(request.query));

  app.get<{ Querystring: { path: string } }>('/stat', { schema: statSchema }, async (request) =>
    browser.stat(request.query.path),
  );
}
