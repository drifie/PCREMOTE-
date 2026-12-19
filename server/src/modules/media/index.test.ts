import assert from 'node:assert/strict';
import { rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { makeTestApp } from '../../shared/testing.ts';
import { DriveGate } from '../files/index.ts';
import mediaModule, { createMediaModule, STORE_NAME, type MediaModuleDeps, type MediaServices } from './index.ts';
import { mediaId } from './media-id.ts';
import { THUMB_CACHE_IMMUTABLE, THUMB_CACHE_REVALIDATE } from './routes.ts';
import { fakeRunner, missingExecutable, probeJson, tempMedia, writeThumb, type FakeHandler, type FakeRunner } from './test-helpers.ts';
import { emptyIndex, type MediaIndexData, type MediaItem } from './types.ts';

type App = Awaited<ReturnType<typeof makeTestApp>>;

/** ffprobe answers with a capture date for videos; ffmpeg writes a fake JPEG. Nothing real runs. */
const defaultHandler: FakeHandler = async ({ command, args }) => {
  if (command === 'ffprobe') {
    return args.at(-1)!.endsWith('.mp4')
      ? { stdout: probeJson({ codec: 'h264', formatTags: { creation_time: '2021-06-15T08:30:00Z' }, duration: '12', width: 1920, height: 1080 }) }
      : { stdout: probeJson({ width: 400, height: 300 }) };
  }
  await writeThumb(args);
  return {};
};

describe('media module (HTTP)', () => {
  let m: Awaited<ReturnType<typeof tempMedia>>;
  let outside: Awaited<ReturnType<typeof tempMedia>>;
  let runner: FakeRunner;
  let services: MediaServices | undefined;
  let t: App;

  const start = async (deps: MediaModuleDeps = {}, folders?: string[], handler: FakeHandler = defaultHandler) => {
    runner = fakeRunner(handler);
    t = await makeTestApp(
      createMediaModule({ runner, autoRefresh: false, onReady: (s) => (services = s), ...deps }),
      { mediaFolders: folders ?? [m.dir] },
    );
    return t;
  };
  const refresh = async () => {
    const r = await t.app.inject({ method: 'POST', url: '/api/media/refresh?wait=true' });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  const items = async (qs = ''): Promise<{ items: MediaItem[]; nextCursor: string | null }> => {
    const r = await t.app.inject({ method: 'GET', url: `/api/media/items${qs}` });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  const idOf = (rel: string) => mediaId(join(m.dir, rel));

  beforeEach(async () => {
    m = await tempMedia();
    outside = await tempMedia();
    await m.file('beach.jpg', 'jpegbytes-0123456789', new Date('2022-03-03T00:00:00Z'));
    await m.file('trip\\clip.mp4', 'mp4bytes', new Date('2024-01-01T00:00:00Z'));
    await m.file('trip\\notes.txt', 'not media');
    await outside.file('secret.jpg', 'top secret');
    services = undefined;
  });
  afterEach(async () => {
    await t?.cleanup();
    await m.cleanup();
    await outside.cleanup();
  });

  it('default export is the media SectionModule', () => {
    assert.equal(mediaModule.name, 'media');
    assert.equal(typeof mediaModule.register, 'function');
    assert.equal(typeof mediaModule.stop, 'function');
  });

  it('POST /refresh?wait=true indexes the folders and publishes media.index.updated', async () => {
    await start();
    const res = await refresh();
    assert.equal(res.count, 2);
    assert.equal(res.added, 2);
    assert.deepEqual(res.unavailableRoots, []);
    assert.ok(t.events.some((e) => e.topic === 'media.index.updated'));
    const stored = await t.ctx.store<MediaIndexData>(STORE_NAME, emptyIndex).read();
    assert.equal(stored.items.length, 2);
    // ffprobe got the path via file:, no shell
    const probe = runner.calls.find((c) => c.command === 'ffprobe')!;
    assert.ok(probe.args.at(-1)!.startsWith('file:'));
  });

  it('GET /items lists newest first with the public item shape', async () => {
    await start();
    await refresh();
    const page = await items();
    assert.equal(page.nextCursor, null);
    assert.deepEqual(page.items.map((i) => i.name), ['beach.jpg', 'clip.mp4']); // clip's capture date is 2021
    const clip = page.items[1]!;
    assert.deepEqual(Object.keys(clip).sort(), [
      'dateSource', 'durationSec', 'ext', 'folder', 'height', 'id', 'modifiedAt', 'name', 'originalUrl', 'path', 'playUrl', 'size', 'takenAt', 'thumbUrl', 'type', 'width',
    ]);
    assert.equal(clip.id, idOf('trip\\clip.mp4'));
    assert.equal(clip.type, 'video');
    assert.equal(clip.takenAt, '2021-06-15T08:30:00.000Z');
    assert.equal(clip.dateSource, 'capture');
    assert.equal(clip.modifiedAt, '2024-01-01T00:00:00.000Z');
    assert.equal(clip.durationSec, 12);
    assert.equal(clip.folder, join(m.dir, 'trip'));
    assert.match(clip.thumbUrl, new RegExp(`^/api/media/items/${clip.id}/thumb\\?v=[0-9a-f]{10}$`));
    assert.equal(clip.originalUrl, `/api/media/items/${clip.id}/original`);
    assert.equal(clip.playUrl, `/api/media/items/${clip.id}/play`);
    const beach = page.items[0]!;
    assert.equal(beach.dateSource, 'modified');
    assert.equal(beach.playUrl, null);
    assert.equal(beach.takenAt, '2022-03-03T00:00:00.000Z');
  });

  it('GET /items filters and paginates', async () => {
    await start();
    await refresh();
    assert.deepEqual((await items('?type=video')).items.map((i) => i.name), ['clip.mp4']);
    assert.deepEqual((await items('?type=photo')).items.map((i) => i.name), ['beach.jpg']);
    const folder = encodeURIComponent(join(m.dir, 'trip'));
    assert.deepEqual((await items(`?folder=${folder}`)).items.map((i) => i.name), ['clip.mp4']);
    assert.equal((await items(`?folder=${encodeURIComponent(m.dir)}`)).items.length, 1);
    assert.equal((await items(`?folder=${encodeURIComponent(m.dir)}&recursive=true`)).items.length, 2);
    const p1 = await items('?limit=1');
    assert.equal(p1.items.length, 1);
    assert.ok(p1.nextCursor);
    const p2 = await items(`?limit=1&cursor=${p1.nextCursor}`);
    assert.deepEqual(p2.items.map((i) => i.name), ['clip.mp4']);
    assert.equal(p2.nextCursor, null);
  });

  it('GET /items validates its query', async () => {
    await start();
    await refresh();
    const bad: Array<[string, number, string]> = [
      ['?type=audio', 400, 'invalid_request'],
      ['?limit=0', 400, 'invalid_request'],
      ['?limit=501', 400, 'invalid_request'],
      ['?limit=abc', 400, 'invalid_request'],
      ['?cursor=%25%25%25', 400, 'invalid_cursor'],
      ['?folder=Pictures', 400, 'invalid_path'],
      ['?folder=%5C%5Cserver%5Cshare', 400, 'invalid_path'],
      [`?folder=${encodeURIComponent('C:\\Windows\\System32')}`, 404, 'not_found'],
      [`?folder=${encodeURIComponent(outside.dir)}`, 404, 'not_found'],
      [`?folder=${encodeURIComponent(join(m.dir, '..'))}`, 404, 'not_found'],
    ];
    for (const [qs, status, code] of bad) {
      const r = await t.app.inject({ method: 'GET', url: `/api/media/items${qs}` });
      assert.equal(r.statusCode, status, `${qs}: ${r.body}`);
      assert.equal(r.json().error.code, code, qs);
      assert.ok(!r.body.includes(' at '), 'no stack traces');
    }
  });

  it('GET /items/:id, /folders and /status', async () => {
    await start();
    await refresh();
    const one = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('beach.jpg')}` });
    assert.equal(one.statusCode, 200);
    assert.equal(one.json().name, 'beach.jpg');
    assert.equal((await t.app.inject({ method: 'GET', url: `/api/media/items/${'0'.repeat(32)}` })).statusCode, 404);
    const badId = await t.app.inject({ method: 'GET', url: '/api/media/items/..%5C..%5Cwin.ini' });
    assert.equal(badId.statusCode, 400);

    const folders = (await t.app.inject({ method: 'GET', url: '/api/media/folders' })).json();
    assert.equal(folders.nextCursor, null);
    assert.deepEqual(
      folders.items.map((f: { path: string; count: number }) => [f.path, f.count]),
      [[m.dir, 1], [join(m.dir, 'trip'), 1]],
    );

    const status = (await t.app.inject({ method: 'GET', url: '/api/media/status' })).json();
    assert.equal(status.count, 2);
    assert.equal(status.photoCount, 1);
    assert.equal(status.videoCount, 1);
    assert.equal(status.refreshing, false);
    assert.ok(status.refreshedAt);
    assert.deepEqual(status.roots, [{ path: m.dir, available: true }]);
  });

  it('POST /refresh without wait answers 202 and finishes in the background', async () => {
    await start();
    const done = new Promise<void>((resolve) => t.ctx.bus.subscribe('media.index.updated', () => resolve()));
    const a = await t.app.inject({ method: 'POST', url: '/api/media/refresh' });
    assert.equal(a.statusCode, 202);
    assert.equal(a.json().status, 'started');
    const b = await t.app.inject({ method: 'POST', url: '/api/media/refresh' });
    assert.equal(b.json().status, 'already_running');
    await done;
    assert.equal((await items()).items.length, 2);
  });

  it('thumbnails: GPU for videos, CPU for photos, then cached; 304 on a matching ETag', async () => {
    await start();
    await refresh();
    const before = runner.calls.length;
    const video = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('trip\\clip.mp4')}/thumb` });
    assert.equal(video.statusCode, 200, video.body);
    assert.equal(video.headers['content-type'], 'image/jpeg');
    assert.equal(video.headers['x-thumb-decoder'], 'cuda');
    assert.equal(video.rawPayload[0], 0xff);
    const ff = runner.calls.slice(before);
    assert.equal(ff.length, 1);
    assert.equal(ff[0]!.command, 'ffmpeg');
    assert.ok(ff[0]!.args.includes('-hwaccel'));
    assert.match(ff[0]!.args[ff[0]!.args.indexOf('-vf') + 1]!, /w=256:h=256/);

    const photo = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('beach.jpg')}/thumb?size=512` });
    assert.equal(photo.statusCode, 200);
    assert.equal(photo.headers['x-thumb-decoder'], 'cpu');

    const again = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('trip\\clip.mp4')}/thumb` });
    assert.equal(again.headers['x-thumb-decoder'], 'cached');
    const count = runner.calls.length;
    const notModified = await t.app.inject({
      method: 'GET',
      url: `/api/media/items/${idOf('trip\\clip.mp4')}/thumb`,
      headers: { 'if-none-match': String(again.headers['etag']) },
    });
    assert.equal(notModified.statusCode, 304);
    assert.equal(runner.calls.length, count);
  });

  it('thumbnails: a ProRes video is decoded on the CPU and reported as such (NVDEC cannot decode it)', async () => {
    await m.file('trip\\pro.mov', 'prores bytes', new Date('2023-01-01T00:00:00Z'));
    await start({}, undefined, async (call) => {
      if (call.command === 'ffprobe' && call.args.at(-1)!.endsWith('.mov')) return { stdout: probeJson({ codec: 'prores', duration: '4' }) };
      return defaultHandler(call);
    });
    await refresh();
    const before = runner.calls.length;
    const r = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('trip\\pro.mov')}/thumb` });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers['x-thumb-decoder'], 'cpu');
    const ff = runner.calls.slice(before);
    assert.equal(ff.length, 1);
    assert.ok(!ff[0]!.args.includes('-hwaccel'));
  });

  it('a file edited since the scan gets a fresh thumbnail (current size/mtime) and triggers a refresh', async () => {
    await start({ refreshOnStale: true, staleRefreshIntervalMs: 60_000 });
    await refresh();
    const listed = async () => (await items()).items.find((i) => i.name === 'beach.jpg')!.thumbUrl;
    const url = await listed();
    const first = await t.app.inject({ method: 'GET', url });
    assert.equal(first.headers['x-thumb-decoder'], 'cpu');
    assert.equal(first.headers['cache-control'], THUMB_CACHE_IMMUTABLE, 'the URL names the current file version');
    const path = join(m.dir, 'beach.jpg');
    await writeFile(path, 'edited photo, longer than before');
    await utimes(path, new Date('2025-05-05T00:00:00Z'), new Date('2025-05-05T00:00:00Z'));
    const updated = new Promise<void>((resolve) => t.ctx.bus.subscribe('media.index.updated', () => resolve()));
    const second = await t.app.inject({ method: 'GET', url });
    assert.equal(second.statusCode, 200, second.body);
    assert.equal(second.headers['x-thumb-decoder'], 'cpu', 'made again, not the old cached one');
    assert.notEqual(second.headers['etag'], first.headers['etag']);
    assert.equal(second.headers['cache-control'], THUMB_CACHE_REVALIDATE, 'old version in the URL: must not be cached for long');
    await updated; // the background refresh picked up the change
    const newUrl = await listed();
    assert.notEqual(newUrl, url, 'the edited file has a new thumbnail URL, so the phone cache cannot show the old one');
    const item = (await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('beach.jpg')}` })).json();
    assert.equal(item.modifiedAt, '2025-05-05T00:00:00.000Z');
    const third = await t.app.inject({ method: 'GET', url: newUrl });
    assert.equal(third.headers['x-thumb-decoder'], 'cached');
    assert.equal(third.headers['cache-control'], THUMB_CACHE_IMMUTABLE);
    const unversioned = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('beach.jpg')}/thumb` });
    assert.equal(unversioned.statusCode, 200);
    assert.equal(unversioned.headers['cache-control'], THUMB_CACHE_REVALIDATE);
  });

  it('a media drive that is not responding → 503 drive_not_responding, not a hung request', async () => {
    const gate = new DriveGate({ timeoutMs: 20 });
    await start({ gate });
    await refresh();
    // Something on that drive is hung past the gate's stuck threshold.
    void gate.run(m.dir, () => new Promise<never>(() => undefined)).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 40));
    for (const suffix of ['original', 'thumb']) {
      const r = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('beach.jpg')}/${suffix}` });
      assert.equal(r.statusCode, 503, suffix);
      assert.equal(r.json().error.code, 'drive_not_responding');
    }
  });

  it('the section holds at most ONE fs call per drive; cached thumbnails use a separate gate', async () => {
    await start();
    const { gate, thumbCacheGate } = services!;
    assert.notEqual(gate, thumbCacheGate);
    const releases: Array<() => void> = [];
    const hold = () => gate.run('Z:\\NAS\\a.jpg', () => new Promise<void>((r) => releases.push(r)));
    const a = hold();
    const b = hold();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(gate.active('Z:\\'), 1, 'a dead drive can tie up only one threadpool thread for media');
    assert.equal(releases.length, 1);
    releases[0]!();
    await a;
    await new Promise((r) => setTimeout(r, 5));
    releases[1]!();
    await b;
  });

  it('a hung call on a media folder does not block serving the thumbnail cache', async () => {
    const gate = new DriveGate({ timeoutMs: 20 });
    // While ffmpeg "runs", a scan call on the same drive as the data dir (C:) hangs past the stuck threshold.
    await start({ gate }, undefined, async (call) => {
      if (call.command === 'ffmpeg') {
        void gate.run(m.dir, () => new Promise<never>(() => undefined)).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 40));
        assert.ok(gate.isStuck(t.dataDir));
      }
      return defaultHandler(call);
    });
    await refresh();
    const r = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('beach.jpg')}/thumb` });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers['content-type'], 'image/jpeg');
  });

  it('thumbnail errors: bad size 400, unknown id 404, broken file 422, ffmpeg missing 503', async () => {
    await start({}, undefined, async (call) => {
      if (call.command === 'ffprobe') return { exitCode: 1 };
      if (call.args.some((a) => a.includes('clip.mp4'))) return { exitCode: 1, stderr: 'Invalid data' };
      return missingExecutable(call);
    });
    await refresh();
    const size = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('beach.jpg')}/thumb?size=300` });
    assert.equal(size.statusCode, 400);
    const unknown = await t.app.inject({ method: 'GET', url: `/api/media/items/${'a'.repeat(32)}/thumb` });
    assert.equal(unknown.statusCode, 404);
    const broken = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('trip\\clip.mp4')}/thumb` });
    assert.equal(broken.statusCode, 422);
    assert.equal(broken.json().error.code, 'thumbnail_failed');
    const missing = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('beach.jpg')}/thumb` });
    assert.equal(missing.statusCode, 503);
    assert.equal(missing.json().error.code, 'ffmpeg_unavailable');
  });

  it('GET /items/:id/original streams the file with Range support', async () => {
    await start();
    await refresh();
    const url = `/api/media/items/${idOf('beach.jpg')}/original`;
    const full = await t.app.inject({ method: 'GET', url });
    assert.equal(full.statusCode, 200);
    assert.equal(full.body, 'jpegbytes-0123456789');
    assert.equal(full.headers['content-type'], 'image/jpeg');
    assert.match(String(full.headers['content-disposition']), /filename="beach.jpg"/);
    const part = await t.app.inject({ method: 'GET', url, headers: { range: 'bytes=10-13' } });
    assert.equal(part.statusCode, 206);
    assert.equal(part.body, '0123');
    assert.equal(part.headers['content-range'], 'bytes 10-13/20');
    const bad = await t.app.inject({ method: 'GET', url, headers: { range: 'bytes=50-' } });
    assert.equal(bad.statusCode, 416);
    const video = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('trip\\clip.mp4')}/original` });
    assert.equal(video.headers['content-type'], 'video/mp4');
  });

  it('a file deleted since the scan → 404, and ffmpeg is not run', async () => {
    await start();
    await refresh();
    await rm(join(m.dir, 'beach.jpg'));
    const calls = runner.calls.length;
    for (const suffix of ['original', 'thumb']) {
      const r = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('beach.jpg')}/${suffix}` });
      assert.equal(r.statusCode, 404, suffix);
    }
    assert.equal(runner.calls.length, calls);
  });

  it('SECURITY: a folder swapped for a junction pointing outside the media folder is refused', async (tc) => {
    await outside.file('clip.mp4', 'outside video');
    await start();
    await refresh();
    await rename(join(m.dir, 'trip'), join(m.dir, 'trip-moved'));
    try {
      await symlink(outside.dir, join(m.dir, 'trip'), 'junction');
    } catch {
      return tc.skip('cannot create junctions here');
    }
    const calls = runner.calls.length;
    for (const suffix of ['original', 'thumb']) {
      const r = await t.app.inject({ method: 'GET', url: `/api/media/items/${idOf('trip\\clip.mp4')}/${suffix}` });
      assert.equal(r.statusCode, 404, suffix);
      assert.ok(!r.body.includes('outside video'));
    }
    assert.equal(runner.calls.length, calls);
  });

  it('SECURITY: a tampered index entry for a file outside the media folders is never served', async () => {
    await start();
    const secret = join(outside.dir, 'secret.jpg');
    const forged = {
      id: mediaId(secret),
      path: secret,
      name: 'secret.jpg',
      folder: outside.dir,
      root: m.dir, // lies about its root
      type: 'photo' as const,
      ext: 'jpg',
      size: 10,
      mtimeMs: 1,
      takenAt: '2020-01-01T00:00:00.000Z',
      dateSource: 'modified' as const,
      width: null,
      height: null,
      durationSec: null,
      probed: true,
    };
    await t.ctx.store<MediaIndexData>(STORE_NAME, emptyIndex).write({ version: 1, refreshedAt: null, items: [forged] });
    assert.equal((await items()).items.length, 0);
    const r = await t.app.inject({ method: 'GET', url: `/api/media/items/${forged.id}/original` });
    assert.equal(r.statusCode, 404);
    assert.ok(!r.body.includes('top secret'));
  });

  it('works when ffprobe is missing (modified dates) and with no media folders at all', async () => {
    await start({}, undefined, async (call) => (call.command === 'ffprobe' ? missingExecutable(call) : {}));
    const res = await refresh();
    assert.equal(res.count, 2);
    assert.ok((await items()).items.every((i) => i.dateSource === 'modified'));
    await t.cleanup();

    await start({}, []);
    assert.equal((await refresh()).count, 0);
    assert.deepEqual((await items()).items, []);
    await t.cleanup();

    await start({}, ['relative\\path', 42 as unknown as string]);
    assert.deepEqual((await t.app.inject({ method: 'GET', url: '/api/media/status' })).json().roots, []);
  });

  it('a configured folder that does not exist is reported, not fatal', async () => {
    const missing = join(m.dir, 'gone');
    await start({}, [m.dir + '\\trip', missing]);
    const res = await refresh();
    assert.equal(res.count, 1);
    assert.deepEqual(res.unavailableRoots, [missing]);
  });

  it('auto refresh runs in the background; stop() stops the runner and timers', async () => {
    await start({ autoRefresh: true, initialRefreshDelayMs: 1, refreshIntervalMs: 60_000 });
    await new Promise<void>((resolve) => {
      if (t.events.some((e) => e.topic === 'media.index.updated')) resolve();
      else t.ctx.bus.subscribe('media.index.updated', () => resolve());
    });
    assert.equal((await items()).items.length, 2);
    assert.ok(services);
    await t.cleanup();
    assert.equal(runner.stopped, true);
    await assert.rejects(services!.library.refresh(), /stopped/);
    t = undefined as unknown as App;
  });
});
