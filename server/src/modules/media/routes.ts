import { win32 } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { DriveGate, sendFileWithRange } from '../files/index.ts';
import { notFound } from './errors.ts';
import { contentTypeOf } from './extensions.ts';
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT, type MediaLibrary } from './library.ts';
import { MEDIA_ID_PATTERN } from './media-id.ts';
import { resolveSource, type SourceFs } from './source-file.ts';
import { fileVersion, THUMB_SIZES, type ThumbSize, type ThumbnailService } from './thumbnails.ts';
import type { MediaItem, MediaRecord, MediaTypeFilter } from './types.ts';

export interface MediaRouteDeps {
  library: MediaLibrary;
  thumbs: ThumbnailService;
  /** Runs a refresh (shared with the periodic timer). */
  refresh: () => ReturnType<MediaLibrary['refresh']>;
  log: FastifyInstance['log'];
  sourceFs?: SourceFs;
  /** Per-drive fs limits for every media file the routes touch (shared with the scanner). */
  gate?: DriveGate;
  /** Limits for reading cached thumbnails (data dir) — separate, so a hung media-folder call never blocks them. */
  thumbCacheGate?: DriveGate;
  /** Called when a file differs from the index (edited / replaced since the last scan). */
  onStale?: () => void;
}

export const THUMB_CACHE_IMMUTABLE = 'private, max-age=31536000, immutable';
export const THUMB_CACHE_REVALIDATE = 'private, no-cache';

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: MEDIA_ID_PATTERN } },
} as const;

/** "/api/media" when mounted by Core; used to build item URLs. */
function basePath(app: FastifyInstance): string {
  return app.prefix.replace(/\/+$/, '');
}

export function toItem(r: MediaRecord, base: string): MediaItem {
  return {
    id: r.id,
    name: r.name,
    path: r.path,
    folder: r.folder,
    type: r.type,
    ext: r.ext,
    size: r.size,
    takenAt: r.takenAt,
    dateSource: r.dateSource,
    modifiedAt: new Date(r.mtimeMs).toISOString(),
    width: r.width,
    height: r.height,
    durationSec: r.durationSec,
    // The file version is part of the URL: an edited file gets a new URL, so the phone's long-lived
    // cache of the old thumbnail is never shown for it.
    thumbUrl: `${base}/items/${r.id}/thumb?v=${fileVersion(r)}`,
    originalUrl: `${base}/items/${r.id}/original`,
    // Wave D · Video playback: AVPlayer can open this directly (file or HLS redirect).
    playUrl: r.type === 'video' ? `${base}/items/${r.id}/play` : null,
  };
}

export function registerMediaRoutes(app: FastifyInstance, deps: MediaRouteDeps): void {
  const { library, thumbs } = deps;
  const base = basePath(app);
  const gate = deps.gate ?? new DriveGate({ maxPerDrive: 1 });
  const thumbCacheGate = deps.thumbCacheGate ?? new DriveGate();
  const resolve = async (id: string) => {
    const src = await resolveSource(library, id, deps.sourceFs, gate);
    if (src.stale) deps.onStale?.();
    return src.record;
  };

  app.get<{
    Querystring: { type?: MediaTypeFilter; folder?: string; recursive?: boolean; cursor?: string; limit?: number };
  }>(
    '/items',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['all', 'photo', 'video'], default: 'all' },
            folder: { type: 'string', minLength: 1, maxLength: 32767 },
            recursive: { type: 'boolean', default: false },
            cursor: { type: 'string', minLength: 1, maxLength: 200 },
            limit: { type: 'integer', minimum: 1, maximum: MAX_PAGE_LIMIT, default: DEFAULT_PAGE_LIMIT },
          },
        },
      },
    },
    async (request) => {
      await library.load();
      const page = library.list(request.query);
      return { items: page.items.map((r) => toItem(r, base)), nextCursor: page.nextCursor };
    },
  );

  app.get<{ Params: { id: string } }>('/items/:id', { schema: { params: idParams } }, async (request) => {
    await library.load();
    const r = library.get(request.params.id);
    if (!r) throw notFound();
    return toItem(r, base);
  });

  app.get('/folders', async () => {
    await library.load();
    return { items: library.folders(), nextCursor: null };
  });

  app.get('/status', async () => {
    await library.load();
    return library.status();
  });

  app.post<{ Querystring: { wait?: boolean } }>(
    '/refresh',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { wait: { type: 'boolean', default: false } },
        },
      },
    },
    async (request, reply) => {
      const already = library.refreshing;
      const run = deps.refresh();
      if (request.query.wait) return run;
      run.catch(() => undefined); // logged by the library; the phone hears about success via media.index.updated
      return reply.status(202).send({ status: already ? 'already_running' : 'started' });
    },
  );

  app.get<{ Params: { id: string }; Querystring: { size: ThumbSize; v?: string } }>(
    '/items/:id/thumb',
    {
      schema: {
        params: idParams,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            size: { type: 'integer', enum: [...THUMB_SIZES], default: 256 },
            /** File version from the item's thumbUrl (cache key only). */
            v: { type: 'string', maxLength: 64 },
          },
        },
      },
    },
    async (request, reply) => {
      await library.load();
      // Size / mtime from the file as it is now: an edited file never gets its old thumbnail.
      const record = await resolve(request.params.id);
      const size = request.query.size;
      const thumb = await thumbs.get(record, size);
      if (thumb.device) {
        request.log.debug({ id: record.id, device: thumb.device }, 'media: thumbnail made');
      }
      const stem = win32.basename(record.name, win32.extname(record.name));
      reply.header('X-Thumb-Decoder', thumb.device ?? 'cached');
      // files' Range helper: ETag / Last-Modified of the cached JPEG (a new source version is a new file), 304s.
      return sendFileWithRange(reply, thumb.file, {
        contentType: 'image/jpeg',
        filename: `${stem}-thumb-${size}.jpg`,
        disposition: 'inline',
        // A URL carrying the current file version always means this exact thumbnail: cache it for long.
        // Anything else (no / old version: the file changed since the phone's list) must revalidate.
        cacheControl: request.query.v === fileVersion(record) ? THUMB_CACHE_IMMUTABLE : THUMB_CACHE_REVALIDATE,
        gate: thumbCacheGate,
      });
    },
  );

  app.get<{ Params: { id: string } }>('/items/:id/original', { schema: { params: idParams } }, async (request, reply) => {
    await library.load();
    const record = await resolve(request.params.id);
    return sendFileWithRange(reply, record.path, {
      contentType: contentTypeOf(record.ext),
      filename: record.name,
      disposition: 'inline',
      gate,
    });
  });
}
