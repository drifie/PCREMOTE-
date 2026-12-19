import assert from 'node:assert/strict';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import Fastify from 'fastify';
import { MediaError } from './errors.ts';
import { mediaId } from './media-id.ts';
import { fileVersion, nvdecDecodes, thumbArgs, ThumbnailService, videoSeekSec, type ThumbnailServiceOptions } from './thumbnails.ts';
import { fakeRunner, missingExecutable, outputOf, tempMedia, writeThumb, type FakeHandler, type FakeRunner } from './test-helpers.ts';
import type { MediaRecord } from './types.ts';

const log = Fastify({ logger: false }).log;

function record(name: string, over: Partial<MediaRecord> = {}): MediaRecord {
  const path = `C:\\Media\\${name}`;
  const ext = name.slice(name.lastIndexOf('.') + 1);
  const video = ['mp4', 'mov', 'mkv'].includes(ext);
  return {
    id: mediaId(path),
    path,
    name,
    folder: 'C:\\Media',
    root: 'C:\\Media',
    type: video ? 'video' : 'photo',
    ext,
    size: 100,
    mtimeMs: 1000,
    takenAt: '2020-01-01T00:00:00.000Z',
    dateSource: 'modified',
    width: null,
    height: null,
    durationSec: null,
    codec: video ? 'h264' : 'mjpeg',
    probed: true,
    ...over,
  };
}

const errCode = (code: string, status: number) => (e: unknown) => e instanceof MediaError && e.code === code && e.statusCode === status;
const hasHw = (args: string[]) => args.includes('-hwaccel');
const seekOf = (args: string[]) => (args.includes('-ss') ? args[args.indexOf('-ss') + 1] : null);

describe('thumbArgs', () => {
  it('builds a GPU video command with file: paths, cover-art skipping and a seek', () => {
    const a = thumbArgs('C:\\M\\a b.mp4', 'C:\\cache\\x.jpg', { size: 256, video: true, hw: true, seekSec: 1 });
    assert.deepEqual(a.slice(a.indexOf('-hwaccel'), a.indexOf('-hwaccel') + 2), ['-hwaccel', 'cuda']);
    assert.ok(a.indexOf('-hwaccel') < a.indexOf('-i') && a.indexOf('-ss') < a.indexOf('-i'));
    assert.equal(a[a.indexOf('-i') + 1], 'file:C:\\M\\a b.mp4');
    assert.equal(a[a.indexOf('-map') + 1], '0:V:0');
    assert.equal(a.at(-1), 'file:C:\\cache\\x.jpg');
    assert.equal(seekOf(a), '1.000');
    assert.match(a[a.indexOf('-vf') + 1]!, /^scale=w=256:h=256:force_original_aspect_ratio=decrease/);
    assert.ok(a.includes('-nostdin'));
  });
  it('photos: no hwaccel, no seek, no map (HEIC grids use the default stream)', () => {
    const a = thumbArgs('C:\\M\\a.heic', 'C:\\c\\x.jpg', { size: 512, video: false, hw: true, seekSec: 3 });
    assert.ok(!hasHw(a));
    assert.equal(seekOf(a), null);
    assert.ok(!a.includes('-map'));
    assert.match(a[a.indexOf('-vf') + 1]!, /w=512:h=512/);
  });
  it("photos with '%' in the path are read literally, not as an image2 sequence pattern", () => {
    for (const name of ['lit%d.jpg', 'a%03d.JPEG', '100%%.png', 'x%1.webp']) {
      const input = `C:\\M\\${name}`;
      const a = thumbArgs(input, 'C:\\c\\x.jpg', { size: 256, video: false, hw: false, seekSec: 0 });
      const i = a.indexOf('-i');
      assert.deepEqual(a.slice(i - 4, i), ['-f', 'image2', '-pattern_type', 'none'], name);
      assert.equal(a[i + 1], `file:${input}`);
    }
    // No '%': unchanged. gif / heic have their own demuxers, and -pattern_type without -f image2 fails.
    for (const input of ['C:\\M\\plain.jpg', 'C:\\M\\a%d.gif', 'C:\\M\\a%d.heic', 'C:\\100%\\a.mp4']) {
      const a = thumbArgs(input, 'C:\\c\\x.jpg', { size: 256, video: input.endsWith('.mp4'), hw: false, seekSec: 0 });
      assert.ok(!a.includes('-pattern_type'), input);
      assert.equal(a.filter((x) => x === '-f').length, 1, `${input}: only the output's -f image2`);
    }
  });
});

describe('nvdecDecodes', () => {
  it('knows which codecs the GPU decodes', () => {
    for (const c of ['h264', 'hevc', 'av1', 'vp9', 'vp8', 'mpeg2video', 'mpeg4', 'vc1', 'mjpeg', 'HEVC']) assert.ok(nvdecDecodes(c), c);
    for (const c of ['prores', 'dnxhd', 'msmpeg4v3', 'huffyuv', '', null, undefined]) assert.ok(!nvdecDecodes(c), String(c));
  });
});

describe('videoSeekSec / fileVersion', () => {
  it('seeks ~1 s in, earlier for short clips, 0 for tiny ones', () => {
    assert.equal(videoSeekSec(null), 1);
    assert.equal(videoSeekSec(60), 1);
    assert.equal(videoSeekSec(2), 0.5);
    assert.equal(videoSeekSec(0.1), 0);
  });
  it('changes with size or mtime', () => {
    const v = fileVersion({ size: 1, mtimeMs: 2 });
    assert.match(v, /^[0-9a-f]{10}$/);
    assert.notEqual(v, fileVersion({ size: 1, mtimeMs: 3 }));
    assert.notEqual(v, fileVersion({ size: 2, mtimeMs: 2 }));
  });
});

describe('ThumbnailService', () => {
  let tmp: Awaited<ReturnType<typeof tempMedia>>;
  let runner: FakeRunner;
  const make = (handler: FakeHandler, over: Partial<ThumbnailServiceOptions> = {}) => {
    runner = fakeRunner(handler);
    return new ThumbnailService({ cacheDir: join(tmp.dir, 'thumbs'), ffmpegPath: 'C:\\ff\\ffmpeg.exe', runner, log, ...over });
  };

  beforeEach(async () => {
    tmp = await tempMedia();
  });
  afterEach(() => tmp.cleanup());

  it('makes a photo thumbnail on the CPU, then serves it from the cache', async () => {
    const svc = make(async ({ args }) => {
      await writeThumb(args);
      return {};
    });
    const r = record('a.jpg');
    const first = await svc.get(r, 256);
    assert.equal(first.cached, false);
    assert.equal(first.device, 'cpu');
    assert.equal(runner.calls.length, 1);
    assert.equal(runner.calls[0]!.command, 'C:\\ff\\ffmpeg.exe');
    assert.ok(!hasHw(runner.calls[0]!.args));
    assert.ok(first.file.startsWith(join(tmp.dir, 'thumbs')));
    assert.match(first.etag, /^"[0-9a-f]{32}-256-[0-9a-f]{10}"$/);
    // Output goes to a temp name first, renamed when complete.
    assert.ok(outputOf(runner.calls[0]!.args).endsWith('.tmp'));

    const second = await svc.get(r, 256);
    assert.deepEqual([second.cached, second.device, second.file], [true, null, first.file]);
    assert.equal(runner.calls.length, 1);

    // Other size or changed source → new thumbnail.
    await svc.get(r, 512);
    await svc.get({ ...r, mtimeMs: 2000 }, 256);
    assert.equal(runner.calls.length, 3);
    const files = await readdir(join(tmp.dir, 'thumbs'));
    assert.equal(files.filter((f) => f.endsWith('.tmp')).length, 0);
  });

  it('decodes videos with CUDA and reports it', async () => {
    const svc = make(async ({ args }) => {
      await writeThumb(args);
      return {};
    });
    const res = await svc.get(record('v.mp4', { durationSec: 30 }), 256);
    assert.equal(res.device, 'cuda');
    assert.equal(runner.calls.length, 1);
    assert.ok(hasHw(runner.calls[0]!.args));
    assert.equal(seekOf(runner.calls[0]!.args), '1.000');
  });

  it('reports CPU when ffmpeg silently fell back from CUDA', async () => {
    const svc = make(async ({ args }) => {
      await writeThumb(args);
      return { stderr: '[h264] Hardware is lacking required capabilities\n[h264] Failed setup for format cuda: hwaccel initialisation returned error.' };
    });
    const res = await svc.get(record('v.mp4'), 256);
    assert.equal(res.device, 'cpu');
    assert.equal(runner.calls.length, 1);
  });

  it('a codec NVDEC cannot decode (ProRes) goes straight to the CPU and says so — ffmpeg would fall back silently', async () => {
    const infos: unknown[] = [];
    const quiet = { ...log, info: (o: unknown) => void infos.push(o) } as unknown as typeof log;
    const svc = make(
      async ({ args }) => {
        await writeThumb(args);
        return {}; // exit 0, empty stderr: exactly what real ffmpeg does for ProRes with -hwaccel cuda
      },
      { log: quiet },
    );
    const res = await svc.get(record('pro.mov', { codec: 'prores', durationSec: 5 }), 256);
    assert.equal(res.device, 'cpu');
    assert.equal(runner.calls.length, 1);
    assert.ok(!hasHw(runner.calls[0]!.args), 'no -hwaccel for a codec the GPU cannot decode');
    assert.deepEqual(infos, [{ id: record('pro.mov').id, ext: 'mov', codec: 'prores' }]);
  });

  it('an unknown codec (probe failed) is decoded and reported as CPU', async () => {
    const svc = make(async ({ args }) => {
      await writeThumb(args);
      return {};
    });
    for (const codec of [null, undefined]) {
      const res = await svc.get(record(`u${String(codec)}.mp4`, { codec }), 256);
      assert.equal(res.device, 'cpu');
    }
    assert.ok(runner.calls.every((c) => !hasHw(c.args)));
  });

  it('retries the final rename while antivirus holds the new file (EPERM/EBUSY), then succeeds', async () => {
    const { rename } = await import('node:fs/promises');
    let fails = 2;
    const svc = make(
      async ({ args }) => {
        await writeThumb(args);
        return {};
      },
      {
        renameBackoffMs: [1, 1, 1],
        rename: async (from, to) => {
          if (fails-- > 0) throw Object.assign(new Error('locked'), { code: fails === 1 ? 'EPERM' : 'EBUSY' });
          await rename(from, to);
        },
      },
    );
    const res = await svc.get(record('a.jpg'), 256);
    assert.equal(res.cached, false);
    assert.equal((await readdir(join(tmp.dir, 'thumbs'))).filter((f) => f.endsWith('.tmp')).length, 0);
    assert.equal((await svc.get(record('a.jpg'), 256)).cached, true);
  });

  it('a rename that keeps failing is an error unless the thumbnail exists by then', async () => {
    const writes = async ({ args }: { args: string[] }) => {
      await writeThumb(args);
      return {};
    };
    const locked = () => Promise.reject(Object.assign(new Error('locked'), { code: 'EACCES' }));
    const svc = make(writes, { renameBackoffMs: [1], rename: locked });
    await assert.rejects(svc.get(record('a.jpg'), 256), /locked/);

    // A concurrent run (another process) put the file in place while ours was locked out: success.
    const svc2 = make(writes, {
      renameBackoffMs: [1],
      rename: async (_from, to) => {
        await writeFile(to, 'jpeg');
        throw Object.assign(new Error('locked'), { code: 'EPERM' });
      },
    });
    const res = await svc2.get(record('b.jpg'), 256);
    assert.equal(res.cached, false);
    assert.equal((await readdir(join(tmp.dir, 'thumbs'))).filter((f) => f.endsWith('.tmp')).length, 0);
  });

  it('falls back to a CPU decode when the CUDA run fails', async () => {
    const svc = make(async ({ args }) => {
      if (hasHw(args)) return { exitCode: 1, stderr: 'Device creation failed: -1' };
      await writeThumb(args);
      return {};
    });
    const res = await svc.get(record('v.mkv', { durationSec: 10 }), 256);
    assert.equal(res.device, 'cpu');
    assert.deepEqual(runner.calls.map((c) => hasHw(c.args)), [true, false]);
  });

  it('retries from the start when the seek point is past the end (exit 0, no frame)', async () => {
    const svc = make(async ({ args }) => {
      if (seekOf(args) !== null) return {}; // nothing written
      await writeThumb(args);
      return {};
    });
    const res = await svc.get(record('short.mp4'), 256);
    assert.equal(res.device, 'cuda');
    assert.deepEqual(runner.calls.map((c) => seekOf(c.args)), ['1.000', null]);
  });

  it('a video with no decodable frame → 422 without pointless CPU retries', async () => {
    const svc = make(() => ({}));
    await assert.rejects(svc.get(record('empty.mp4'), 256), errCode('thumbnail_failed', 422));
    assert.equal(runner.calls.length, 2);
  });

  it('a broken file → 422 thumbnail_failed after GPU and CPU attempts', async () => {
    const svc = make(() => ({ exitCode: 1, stderr: 'Invalid data found when processing input' }));
    await assert.rejects(svc.get(record('bad.mp4'), 256), errCode('thumbnail_failed', 422));
    assert.deepEqual(runner.calls.map((c) => hasHw(c.args)), [true, false]);
    await assert.rejects(svc.get(record('bad.png'), 256), errCode('thumbnail_failed', 422));
  });

  it('timeouts → 504 and nothing is cached', async () => {
    const svc = make(() => ({ timedOut: true, exitCode: null }), { timeoutMs: 5 });
    await assert.rejects(svc.get(record('slow.mp4'), 256), errCode('thumbnail_timeout', 504));
    assert.equal(runner.calls.length, 1);
    assert.equal(runner.calls[0]!.opts.timeoutMs, 5);
    const files = await readdir(join(tmp.dir, 'thumbs')).catch(() => []);
    assert.deepEqual(files, []);
  });

  it('missing ffmpeg → 503 ffmpeg_unavailable', async () => {
    const svc = make(missingExecutable);
    await assert.rejects(svc.get(record('a.jpg'), 256), errCode('ffmpeg_unavailable', 503));
  });

  it('runs at most 2 ffmpeg at once and makes a thumbnail requested twice only once', async () => {
    const svc = make(async ({ args }) => {
      await new Promise((r) => setTimeout(r, 5));
      await writeThumb(args);
      return {};
    });
    const recs = ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'].map((n) => record(n));
    const results = await Promise.all([...recs.map((r) => svc.get(r, 256)), svc.get(recs[0]!, 256)]);
    assert.equal(runner.peak, 2);
    assert.equal(runner.calls.length, 5);
    assert.equal(results[0]!.file, results[5]!.file);
  });

  it('honours a custom concurrency and the pending cap (503 busy)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const svc = make(
      async ({ args }) => {
        await gate;
        await writeThumb(args);
        return {};
      },
      { maxConcurrent: 1, maxPending: 1 },
    );
    const a = svc.get(record('a.jpg'), 256);
    while (svc.active === 0) await new Promise((r) => setTimeout(r, 1));
    const b = svc.get(record('b.jpg'), 256);
    while (svc.pending === 0) await new Promise((r) => setTimeout(r, 1));
    await assert.rejects(svc.get(record('c.jpg'), 256), errCode('busy', 503));
    release();
    await Promise.all([a, b]);
  });

  it('stop() rejects queued work with 503 stopped', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const svc = make(
      async ({ args }) => {
        await gate;
        await writeThumb(args);
        return {};
      },
      { maxConcurrent: 1 },
    );
    const running = svc.get(record('a.jpg'), 256);
    while (runner.calls.length === 0) await new Promise((r) => setTimeout(r, 1));
    const queued = svc.get(record('b.jpg'), 256);
    svc.stop();
    await assert.rejects(queued, errCode('stopped', 503));
    release();
    await running;
  });

  it('prune() removes thumbnails of deleted / changed files and stale temp files only', async () => {
    const svc = make(async ({ args }) => {
      await writeThumb(args);
      return {};
    });
    const keep = record('keep.jpg');
    const gone = record('gone.jpg');
    const changed = record('changed.jpg');
    for (const r of [keep, gone, changed]) await svc.get(r, 256);
    await writeFile(join(tmp.dir, 'thumbs', 'leftover.jpg.123.tmp'), 'x');
    await writeFile(join(tmp.dir, 'thumbs', 'unrelated.txt'), 'x');
    const current = new Map([
      [keep.id, keep],
      [changed.id, { ...changed, mtimeMs: 9999 }],
    ]);
    const removed = await svc.prune(current);
    assert.equal(removed, 3);
    const left = (await readdir(join(tmp.dir, 'thumbs'))).sort();
    assert.deepEqual(left, [`${keep.id}-256-${fileVersion(keep)}.jpg`, 'unrelated.txt'].sort());
  });

  it('prune() on a missing cache folder is a no-op', async () => {
    const svc = make(() => ({}));
    assert.equal(await svc.prune(new Map()), 0);
  });
});
