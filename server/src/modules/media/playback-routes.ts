import { win32 } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { DriveGate, sendFileWithRange } from '../files/index.ts';
import { MediaError, notFound } from './errors.ts';
import { planDevice, type TranscodePlan } from './hls-args.ts';
import { hlsKey, VERSION_PATTERN, type HlsCache } from './hls-cache.ts';
import {
  buildPlaylist,
  MAX_HLS_DURATION_SEC,
  parseSegmentName,
  PLAYLIST_CONTENT_TYPE,
  SEGMENT_CONTENT_TYPE,
  SEGMENT_NAME_PATTERN,
  segmentAt,
  segmentName,
} from './hls-playlist.ts';
import type { MediaLibrary } from './library.ts';
import { MEDIA_ID_PATTERN } from './media-id.ts';
import { playbackUrls, type PlaybackService, type PreparedVideo } from './playback.ts';
import { contentTypeOf } from './extensions.ts';
import { THUMB_CACHE_IMMUTABLE } from './routes.ts';
import { resolveSource, type SourceFs } from './source-file.ts';
import { fileVersion } from './thumbnails.ts';
import type { MediaRecord } from './types.ts';

/**
 * Media · Video playback (Wave D)
 *   GET /items/:id/play[?start=<sec>]   iPhone-native file → the file itself (Range); anything else →
 *                                       302 to its HLS playlist (conversion starts right away).
 *   GET /items/:id/play?info=true       JSON PlaybackDescriptor: mode, url, device (gpu/cpu) … — for
 *                                       HLS it waits for the first segment so errors / the device are real.
 *   GET /items/:id/hls/:version/index.m3u8          VOD playlist (whole video, seekable at once).
 *   GET /items/:id/hls/:version/seg-00000.ts        one segment (from the cache, or made by ffmpeg now).
 * Every response says how it is played: `X-Playback-Mode: direct|hls`, `X-Transcode-Device: gpu|cpu|none` ("unknown" if no plan is left).
 */

export interface PlaybackRouteDeps {
  library: MediaLibrary;
  playback: PlaybackService;
  cache: HlsCache;
  sourceFs?: SourceFs;
  /** Per-drive limits for media-folder files (shared with the gallery). */
  gate?: DriveGate;
  /** Limits for reading cached segments in the data dir (kept apart from the media folders). */
  cacheGate?: DriveGate;
  onStale?: () => void;
}

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: MEDIA_ID_PATTERN } },
} as const;

const hlsParams = {
  type: 'object',
  required: ['id', 'version'],
  properties: {
    id: { type: 'string', pattern: MEDIA_ID_PATTERN },
    version: { type: 'string', pattern: VERSION_PATTERN },
  },
} as const;

const videoChanged = () =>
  new MediaError(409, 'video_changed', 'The video changed on the PC since it was opened, open it again');

function deviceHeader(plan: TranscodePlan | null): string {
  return plan ? planDevice(plan) : 'unknown';
}

export function registerPlaybackRoutes(app: FastifyInstance, deps: PlaybackRouteDeps): void {
  const { library, playback, cache } = deps;
  const { transcoder } = playback;
  const base = app.prefix.replace(/\/+$/, '');
  const gate = deps.gate ?? new DriveGate({ maxPerDrive: 1 });
  const cacheGate = deps.cacheGate ?? new DriveGate();

  /** The indexed record re-checked on disk (confinement, still a file); size / mtime as they are now. */
  const resolve = async (id: string): Promise<MediaRecord> => {
    await library.load();
    const src = await resolveSource(library, id, deps.sourceFs, gate);
    if (src.stale) deps.onStale?.();
    return src.record;
  };

  /** Resolved + prepared video whose current version must be `version` (HLS URLs carry it). */
  const prepareVersion = async (id: string, version: string): Promise<PreparedVideo> => {
    const record = await resolve(id);
    if (fileVersion(record) !== version) throw videoChanged();
    return playback.prepare(record);
  };

  /** An AbortSignal that fires when the phone hangs up before the answer is sent. */
  const hangUp = (reply: FastifyReply): AbortSignal => {
    const ac = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableEnded) ac.abort();
    });
    return ac.signal;
  };

  app.get<{ Params: { id: string }; Querystring: { info: boolean; start?: number } }>(
    '/items/:id/play',
    {
      schema: {
        params: idParams,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            info: { type: 'boolean', default: false },
            /** Where the phone will start playing (seconds): HLS conversion starts there. */
            start: { type: 'number', minimum: 0, maximum: MAX_HLS_DURATION_SEC },
          },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const record = await resolve(id);
      const v = await playback.prepare(record);
      const urls = playbackUrls(base, id, v.version);
      reply.header('X-Playback-Mode', v.decision.mode);

      if (v.decision.mode === 'direct') {
        reply.header('X-Transcode-Device', 'none');
        if (request.query.info) return playback.describe(v, urls, null);
        return sendFileWithRange(reply, record.path, {
          contentType: contentTypeOf(record.ext),
          filename: record.name,
          disposition: 'inline',
          gate,
        });
      }

      const src = playback.hlsSource(v);
      const first = segmentAt(request.query.start ?? 0, src.durationSec, playback.segmentSec, src.minTailSec);
      if (request.query.info) {
        const seg = await transcoder.segment(src, first, hangUp(reply));
        const descriptor = playback.describe(v, urls, seg.plan);
        reply.header('X-Transcode-Device', descriptor.device ?? 'none');
        return descriptor;
      }
      transcoder.prewarm(src, first).catch((err: unknown) => request.log.warn({ err }, 'media: HLS prewarm failed'));
      reply.header('X-Transcode-Device', deviceHeader(await transcoder.planFor(src.key) ?? transcoder.plansFor(src)[0] ?? null));
      reply.header('Cache-Control', 'private, no-store');
      return reply.redirect(urls.playlist, 302);
    },
  );

  app.get<{ Params: { id: string; version: string } }>(
    '/items/:id/hls/:version/index.m3u8',
    { schema: { params: hlsParams } },
    async (request, reply) => {
      const { id, version } = request.params;
      const v = await prepareVersion(id, version);
      const src = playback.hlsSource(v);
      transcoder.touch(src.key);
      const { hlsDir } = playbackUrls(base, id, version);
      const plan = (await transcoder.planFor(src.key)) ?? transcoder.plansFor(src)[0] ?? null;
      return reply
        .header('Content-Type', PLAYLIST_CONTENT_TYPE)
        .header('Cache-Control', 'private, no-cache')
        .header('X-Playback-Mode', 'hls')
        .header('X-Transcode-Device', deviceHeader(plan))
        .send(buildPlaylist(src.durationSec, (i) => `${hlsDir}/${segmentName(i)}`, playback.segmentSec, src.minTailSec));
    },
  );

  app.get<{ Params: { id: string; version: string; segment: string } }>(
    '/items/:id/hls/:version/:segment',
    {
      schema: {
        params: {
          ...hlsParams,
          required: [...hlsParams.required, 'segment'],
          properties: { ...hlsParams.properties, segment: { type: 'string', pattern: SEGMENT_NAME_PATTERN } },
        },
      },
    },
    async (request, reply) => {
      const { id, version, segment } = request.params;
      const index = parseSegmentName(segment);
      if (index === null) throw notFound('No such segment');
      await library.load();
      const indexed = library.get(id);
      if (!indexed || indexed.type !== 'video') throw notFound();
      const key = hlsKey(id, version);

      let file: string;
      let plan: TranscodePlan | null;
      if (await cache.hasSegment(key, index)) {
        // Already converted: served from the data dir without touching the source.
        transcoder.touch(key);
        file = cache.segmentFile(key, index);
        plan = await transcoder.planFor(key);
      } else {
        const v = await prepareVersion(id, version);
        const src = playback.hlsSource(v);
        if (index >= src.segmentCount) throw notFound('No such segment');
        const made = await transcoder.segment(src, index, hangUp(reply));
        file = made.file;
        plan = made.plan;
      }
      const stem = win32.basename(indexed.name, win32.extname(indexed.name));
      reply.header('X-Playback-Mode', 'hls').header('X-Transcode-Device', deviceHeader(plan));
      return sendFileWithRange(reply, file, {
        contentType: SEGMENT_CONTENT_TYPE,
        filename: `${stem}-${segment}`,
        disposition: 'inline',
        // The version is in the URL: this exact segment never changes.
        cacheControl: THUMB_CACHE_IMMUTABLE,
        gate: cacheGate,
      });
    },
  );
}
