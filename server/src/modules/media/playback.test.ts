import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { makeTestApp } from '../../shared/testing.ts';
import { createMediaModule, HLS_DIR, type MediaModuleDeps, type MediaServices } from './index.ts';
import { hlsKey } from './hls-cache.ts';
import {
  AAC,
  AC3,
  FAKE_TS,
  H264,
  HEVC_MKV,
  hlsCall,
  isHlsCall,
  streamsJson,
  untilAborted,
  writeSegments,
} from './hls-test-helpers.ts';
import { mediaId } from './media-id.ts';
import type { PlaybackDescriptor } from './playback.ts';
import { THUMB_CACHE_IMMUTABLE } from './routes.ts';
import { fakeRunner, missingExecutable, probeJson, tempMedia, type FakeHandler, type FakeRunner, type RunnerCall } from './test-helpers.ts';

type App = Awaited<ReturnType<typeof makeTestApp>>;

const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Playback probes (every stream) by file name; the gallery's index probe answers as usual. */
const PLAYBACK_PROBES: Record<string, string> = {
  'clip.mp4': streamsJson([H264, AAC], { format_name: MP4, duration: '12.5' }),
  'movie.mkv': streamsJson([HEVC_MKV, AC3], { format_name: 'matroska,webm', duration: '60' }),
  'android.mp4': streamsJson([{ ...HEVC_MKV, codec_tag_string: 'hev1' }, AAC], { format_name: MP4, duration: '30' }),
  'nolength.avi': streamsJson([{ codec_type: 'video', codec_name: 'mpeg4' }], { format_name: 'avi' }),
  'song.mkv': streamsJson([AC3], { format_name: 'matroska,webm', duration: '12.4' }),
};

const nameOf = (call: RunnerCall) => call.args.at(-1)!.replace(/^file:/, '').split('\\').at(-1)!;
const isIndexProbe = (call: RunnerCall) => call.command === 'ffprobe' && call.args.includes('-select_streams');
const isPlaybackProbe = (call: RunnerCall) => call.command === 'ffprobe' && !call.args.includes('-select_streams');

function handler(ffmpeg: FakeHandler): FakeHandler {
  return async (call) => {
    if (isIndexProbe(call)) {
      const name = nameOf(call);
      return { stdout: name.endsWith('.jpg') ? probeJson({ width: 400, height: 300 }) : probeJson({ codec: 'h264', duration: '12' }) };
    }
    if (isPlaybackProbe(call)) {
      const out = PLAYBACK_PROBES[nameOf(call)];
      return out ? { stdout: out } : { exitCode: 1, stderr: 'Invalid data found when processing input' };
    }
    if (isHlsCall(call)) return ffmpeg(call);
    return {};
  };
}

/** ffmpeg that converts everything from the start segment to the end (60 s → 10 segments). */
const convertAll: FakeHandler = async (call) => {
  const h = hlsCall(call);
  await writeSegments(h.dir, h.start, 10);
  return {};
};

describe('media · video playback (HTTP)', () => {
  let m: Awaited<ReturnType<typeof tempMedia>>;
  let runner: FakeRunner;
  let services: MediaServices | undefined;
  let t: App;

  const start = async (ffmpeg: FakeHandler = convertAll, deps: MediaModuleDeps = {}, base: FakeHandler | null = null) => {
    runner = fakeRunner(base ?? handler(ffmpeg));
    t = await makeTestApp(
      createMediaModule({ runner, autoRefresh: false, onReady: (s) => (services = s), hls: { pollMs: 5, segmentWaitMs: 3000 }, ...deps }),
      { mediaFolders: [m.dir] },
    );
    const r = await t.app.inject({ method: 'POST', url: '/api/media/refresh?wait=true' });
    assert.equal(r.statusCode, 200, r.body);
    return t;
  };
  const get = (url: string, headers: Record<string, string> = {}) => t.app.inject({ method: 'GET', url, headers });
  const idOf = (name: string) => mediaId(join(m.dir, name));
  const hlsRuns = () => runner.calls.filter(isHlsCall).map(hlsCall);
  const info = async (name: string, qs = ''): Promise<PlaybackDescriptor> => {
    const r = await get(`/api/media/items/${idOf(name)}/play?info=true${qs}`);
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };

  beforeEach(async () => {
    m = await tempMedia();
    await m.file('clip.mp4', 'mp4-bytes-0123456789', new Date('2024-01-01T00:00:00Z'));
    await m.file('movie.mkv', 'mkv-bytes', new Date('2024-01-02T00:00:00Z'));
    await m.file('android.mp4', 'hev1-bytes', new Date('2024-01-03T00:00:00Z'));
    await m.file('nolength.avi', 'avi-bytes', new Date('2024-01-04T00:00:00Z'));
    await m.file('beach.jpg', 'jpeg', new Date('2024-01-05T00:00:00Z'));
    services = undefined;
  });
  afterEach(async () => {
    // A fake ffmpeg may still be writing the rest of a video after the request it served returned.
    for (let i = 0; i < 200 && runner?.active; i++) await sleep(5);
    await t?.cleanup();
    await m.cleanup();
  });

  describe('iPhone-native files', () => {
    it('GET /play streams the file itself with Range', async () => {
      await start();
      const url = `/api/media/items/${idOf('clip.mp4')}/play`;
      const r = await get(url);
      assert.equal(r.statusCode, 200);
      assert.equal(r.body, 'mp4-bytes-0123456789');
      assert.equal(r.headers['content-type'], 'video/mp4');
      assert.equal(r.headers['accept-ranges'], 'bytes');
      assert.equal(r.headers['x-playback-mode'], 'direct');
      assert.equal(r.headers['x-transcode-device'], 'none');
      assert.match(String(r.headers['content-disposition']), /^inline/);
      const part = await get(url, { range: 'bytes=4-8' });
      assert.equal(part.statusCode, 206);
      assert.equal(part.body, 'bytes');
      assert.equal(part.headers['content-range'], 'bytes 4-8/20');
      const head = await t.app.inject({ method: 'HEAD', url });
      assert.equal(head.statusCode, 200);
      assert.equal(head.body, '');
      assert.equal(hlsRuns().length, 0);
    });

    it('GET /play?info=true describes direct playback; the probe runs once', async () => {
      await start();
      const d = await info('clip.mp4');
      assert.deepEqual(d, {
        id: idOf('clip.mp4'),
        mode: 'direct',
        reason: 'native',
        durationSec: 12.5,
        video: { codec: 'h264', width: 1920, height: 1080 },
        audio: { codec: 'aac' },
        url: `/api/media/items/${idOf('clip.mp4')}/play`,
        contentType: 'video/mp4',
        device: null,
        transcode: null,
      });
      await info('clip.mp4');
      await get(d.url);
      assert.equal(runner.calls.filter(isPlaybackProbe).length, 1);
    });

    it('ffprobe missing: native containers are still streamed as-is', async () => {
      await start(convertAll, {}, async (call) => (isPlaybackProbe(call) ? missingExecutable(call) : handler(convertAll)(call)));
      const d = await info('clip.mp4');
      assert.equal(d.mode, 'direct');
      assert.equal(d.reason, 'probe_failed');
      assert.equal((await get(d.url)).statusCode, 200);
    });
  });

  describe('converted (HLS) files', () => {
    it('GET /play redirects to the playlist and starts converting on the GPU', async () => {
      await start();
      const id = idOf('movie.mkv');
      const r = await get(`/api/media/items/${id}/play`);
      assert.equal(r.statusCode, 302);
      assert.match(String(r.headers.location), new RegExp(`^/api/media/items/${id}/hls/[0-9a-f]{10}/index\\.m3u8$`));
      assert.equal(r.headers['x-playback-mode'], 'hls');
      assert.equal(r.headers['x-transcode-device'], 'gpu');
      await sleep(30);
      assert.deepEqual(hlsRuns().map((x) => [x.start, x.decoder, x.encoder]), [[0, 'cuda', 'nvenc']]);
    });

    it('GET /play?info=true waits for the first segment and reports GPU / CPU', async () => {
      await start();
      const d = await info('movie.mkv');
      const version = d.url.split('/').at(-2)!;
      assert.deepEqual(d, {
        id: idOf('movie.mkv'),
        mode: 'hls',
        reason: 'container_not_supported',
        durationSec: 60,
        video: { codec: 'hevc', width: 3840, height: 2160 },
        audio: { codec: 'ac3' },
        url: `/api/media/items/${idOf('movie.mkv')}/hls/${version}/index.m3u8`,
        contentType: 'application/vnd.apple.mpegurl',
        device: 'gpu',
        transcode: { decoder: 'cuda', encoder: 'nvenc', segmentSec: 6, segmentCount: 10 },
      });
      assert.equal(hlsRuns().length, 1);
      const segs = await readdir(join(t.dataDir, HLS_DIR, hlsKey(idOf('movie.mkv'), version)));
      assert.ok(segs.includes('seg-00000.ts'));
    });

    it('reports the CPU when NVENC is not available', async () => {
      await start(async (call) => {
        const h = hlsCall(call);
        if (h.encoder === 'nvenc') return { exitCode: 1, stderr: 'No NVENC capable devices found' };
        return convertAll(call);
      });
      const d = await info('movie.mkv');
      assert.equal(d.device, 'cpu');
      assert.deepEqual(d.transcode && [d.transcode.decoder, d.transcode.encoder], ['cpu', 'cpu']);
      const playlist = await get(d.url);
      assert.equal(playlist.headers['x-transcode-device'], 'cpu');
    });

    it('?start= starts the conversion where the phone will play', async () => {
      await start();
      await info('movie.mkv', '&start=31');
      assert.deepEqual(hlsRuns().map((x) => x.start), [5]);
      const bad = await get(`/api/media/items/${idOf('movie.mkv')}/play?start=-1`);
      assert.equal(bad.statusCode, 400);
    });

    it('serves a complete VOD playlist with absolute segment URLs', async () => {
      await start();
      const d = await info('movie.mkv');
      const r = await get(d.url);
      assert.equal(r.statusCode, 200);
      assert.equal(r.headers['content-type'], 'application/vnd.apple.mpegurl');
      assert.equal(r.headers['x-playback-mode'], 'hls');
      assert.equal(r.headers['x-transcode-device'], 'gpu');
      const lines = r.body.split('\n');
      assert.equal(lines[0], '#EXTM3U');
      assert.ok(lines.includes('#EXT-X-PLAYLIST-TYPE:VOD') && lines.includes('#EXT-X-ENDLIST'));
      const segs = lines.filter((l) => l && !l.startsWith('#'));
      assert.equal(segs.length, 10);
      const dir = d.url.slice(0, d.url.lastIndexOf('/'));
      assert.equal(segs[0], `${dir}/seg-00000.ts`);
      assert.equal(segs[9], `${dir}/seg-00009.ts`);
    });

    it('a sound-only source lists its short last segment (ffmpeg writes it, nothing holds the split back)', async () => {
      await m.file('song.mkv', 'mka-bytes', new Date('2024-01-06T00:00:00Z'));
      await start();
      const d = await info('song.mkv');
      assert.equal(d.video, null);
      assert.equal(d.transcode?.segmentCount, 3);
      const r = await get(d.url);
      assert.equal(r.statusCode, 200);
      assert.deepEqual(r.body.match(/#EXTINF:[0-9.]+/g), ['#EXTINF:6.000', '#EXTINF:6.000', '#EXTINF:0.400']);
      assert.match(r.body, /seg-00002\.ts\n#EXT-X-ENDLIST/);
    });

    it('serves segments (made now or from the cache) as immutable MPEG-TS with Range', async () => {
      await start();
      const d = await info('movie.mkv');
      const dir = d.url.slice(0, d.url.lastIndexOf('/'));
      const r = await get(`${dir}/seg-00003.ts`);
      assert.equal(r.statusCode, 200);
      assert.equal(r.rawPayload.toString(), FAKE_TS.toString());
      assert.equal(r.headers['content-type'], 'video/mp2t');
      assert.equal(r.headers['cache-control'], THUMB_CACHE_IMMUTABLE);
      assert.equal(r.headers['x-transcode-device'], 'gpu');
      assert.match(String(r.headers['content-disposition']), /^inline; filename="movie-seg-00003\.ts"/);
      const part = await get(`${dir}/seg-00003.ts`, { range: 'bytes=0-0' });
      assert.equal(part.statusCode, 206);
      assert.equal(part.body, 'G');
      assert.equal(hlsRuns().length, 1); // everything after the first request came from the cache
    });

    it('a segment that is not converted yet is made on request (seek)', async () => {
      await start(async (call) => {
        const h = hlsCall(call);
        await writeSegments(h.dir, h.start, h.start + 1);
        return untilAborted(h.signal);
      });
      const d = await info('movie.mkv');
      const dir = d.url.slice(0, d.url.lastIndexOf('/'));
      const r = await get(`${dir}/seg-00008.ts`);
      assert.equal(r.statusCode, 200);
      assert.deepEqual(hlsRuns().map((x) => x.start), [0, 8]);
      assert.equal(hlsRuns()[0]!.signal!.aborted, true); // the run at 0 was replaced
    });

    it('HEVC tagged hev1 in an MP4 is converted', async () => {
      await start();
      const d = await info('android.mp4');
      assert.equal(d.mode, 'hls');
      assert.equal(d.reason, 'hevc_tag_not_supported');
    });

    it('a video of unknown length → 422 unknown_duration', async () => {
      await start(convertAll, {}, async (call) => {
        if (isIndexProbe(call)) return { stdout: probeJson({ codec: 'mpeg4' }) }; // no duration in the index either
        return handler(convertAll)(call);
      });
      const r = await get(`/api/media/items/${idOf('nolength.avi')}/play?info=true`);
      assert.equal(r.statusCode, 422);
      assert.equal(r.json().error.code, 'unknown_duration');
    });

    it('ffprobe missing → 503 ffprobe_unavailable for files that need converting', async () => {
      await start(convertAll, {}, async (call) => (isPlaybackProbe(call) ? missingExecutable(call) : handler(convertAll)(call)));
      const r = await get(`/api/media/items/${idOf('movie.mkv')}/play`);
      assert.equal(r.statusCode, 503);
      assert.equal(r.json().error.code, 'ffprobe_unavailable');
    });

    it('ffmpeg missing → 503 ffmpeg_unavailable', async () => {
      await start(missingExecutable);
      const r = await get(`/api/media/items/${idOf('movie.mkv')}/play?info=true`);
      assert.equal(r.statusCode, 503);
      assert.deepEqual(r.json(), { error: { code: 'ffmpeg_unavailable', message: 'ffmpeg is not available on the PC' } });
    });

    it('every plan failing → 422 transcode_failed', async () => {
      await start(() => ({ exitCode: 1, stderr: 'Invalid data found when processing input' }));
      const r = await get(`/api/media/items/${idOf('movie.mkv')}/play?info=true`);
      assert.equal(r.statusCode, 422);
      assert.equal(r.json().error.code, 'transcode_failed');
    });
  });

  describe('validation and security', () => {
    it('only videos play; unknown ids 404; malformed ids 400', async () => {
      await start();
      const photo = await get(`/api/media/items/${idOf('beach.jpg')}/play`);
      assert.equal(photo.statusCode, 400);
      assert.equal(photo.json().error.code, 'not_a_video');
      const unknown = await get(`/api/media/items/${'0'.repeat(32)}/play`);
      assert.equal(unknown.statusCode, 404);
      assert.equal(unknown.json().error.code, 'not_found');
      for (const bad of ['xyz', '..%5C..%5Cwindows', 'A'.repeat(32)]) {
        const r = await get(`/api/media/items/${bad}/play`);
        assert.equal(r.statusCode, 400, bad);
      }
    });

    it('HLS URLs accept only real versions and segment names', async () => {
      await start();
      const d = await info('movie.mkv');
      const base = `/api/media/items/${idOf('movie.mkv')}/hls`;
      const version = d.url.split('/').at(-2)!;
      for (const bad of [
        `${base}/..%5C..%5C/index.m3u8`,
        `${base}/ZZZZZZZZZZ/index.m3u8`,
        `${base}/${version}/meta.json`,
        `${base}/${version}/ffmpeg-0.m3u8`,
        `${base}/${version}/seg-1.ts`,
        `${base}/${version}/seg-00001.ts.tmp`,
        `${base}/${version}/..%5Cseg-00001.ts`,
      ]) {
        const r = await get(bad);
        assert.equal(r.statusCode, 400, bad);
        assert.equal(r.json().error.code, 'invalid_request');
      }
      const past = await get(`${base}/${version}/seg-00010.ts`);
      assert.equal(past.statusCode, 404);
    });

    it('a changed video → 409 video_changed for its old HLS URLs', async () => {
      await start();
      const base = `/api/media/items/${idOf('movie.mkv')}/hls/0123456789`;
      for (const url of [`${base}/index.m3u8`, `${base}/seg-00001.ts`]) {
        const r = await get(url);
        assert.equal(r.statusCode, 409, url);
        assert.equal(r.json().error.code, 'video_changed');
      }
      assert.equal(hlsRuns().length, 0);
    });

    it('a deleted video → 404, and its cached segments are pruned on the next refresh', async () => {
      await start();
      const d = await info('movie.mkv');
      const dir = d.url.slice(0, d.url.lastIndexOf('/'));
      await rm(join(m.dir, 'movie.mkv'));
      const gone = await get(`/api/media/items/${idOf('movie.mkv')}/play`);
      assert.equal(gone.statusCode, 404);
      // still indexed: the cached segment is served without touching the source
      assert.equal((await get(`${dir}/seg-00000.ts`)).statusCode, 200);
      const refreshed = await t.app.inject({ method: 'POST', url: '/api/media/refresh?wait=true' });
      assert.equal(refreshed.statusCode, 200);
      assert.equal((await get(`${dir}/seg-00000.ts`)).statusCode, 404);
      assert.deepEqual(await readdir(join(t.dataDir, HLS_DIR)), []);
    });

    it('a video deleted while it converts: the refresh stops its ffmpeg and removes its segments', async () => {
      await start(async (call) => {
        const h = hlsCall(call);
        await writeSegments(h.dir, h.start, h.start + 1);
        return untilAborted(h.signal); // still converting when the refresh runs
      });
      await info('movie.mkv');
      const [run] = hlsRuns();
      assert.equal(services!.playback.transcoder.active, 1);
      await rm(join(m.dir, 'movie.mkv'));
      const refreshed = await t.app.inject({ method: 'POST', url: '/api/media/refresh?wait=true' });
      assert.equal(refreshed.statusCode, 200);
      assert.equal(run!.signal!.aborted, true);
      assert.equal(services!.playback.transcoder.active, 0);
      assert.deepEqual(await readdir(join(t.dataDir, HLS_DIR)), []);
    });
  });

  it('stopping the module kills running conversions', async () => {
    await start(async (call) => {
      const h = hlsCall(call);
      await writeSegments(h.dir, h.start, h.start + 1);
      return untilAborted(h.signal);
    });
    await info('movie.mkv');
    assert.equal(services!.playback.transcoder.active, 1);
    await t.cleanup();
    assert.equal(hlsRuns()[0]!.signal!.aborted, true);
    assert.equal(services!.playback.transcoder.active, 0);
    t = undefined as unknown as App;
  });
});
