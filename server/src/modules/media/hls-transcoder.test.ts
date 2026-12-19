import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import Fastify from 'fastify';
import { MediaError } from './errors.ts';
import { HlsCache, hlsKey } from './hls-cache.ts';
import { hlsCall, isHlsCall, untilAborted, writeSegments } from './hls-test-helpers.ts';
import { HlsTranscoder, type HlsTranscoderOptions, type TranscodeSource } from './hls-transcoder.ts';
import { mediaId } from './media-id.ts';
import { fileVersion } from './thumbnails.ts';
import { fakeRunner, missingExecutable, tempMedia, type FakeHandler, type FakeRunner } from './test-helpers.ts';

const log = Fastify({ logger: false }).log;
const KEY_A = hlsKey(mediaId('C:\\V\\a.mkv'), '0123456789');
const KEY_B = hlsKey(mediaId('C:\\V\\b.mkv'), '0123456789');
const COUNT = 10;
/** A gallery record and the cache key of its current version. */
const REC_A = { size: 100, mtimeMs: 1_700_000_000_000 };
const idOf = (key: string) => key.slice(0, 32);

function source(key = KEY_A, over: Partial<TranscodeSource> = {}): TranscodeSource {
  return {
    key,
    path: key === KEY_A ? 'C:\\V\\a.mkv' : 'C:\\V\\b.mkv',
    info: {
      video: { codec: 'hevc', tag: null, pixFmt: 'yuv420p10le', width: 3840, height: 2160, rotation: 0 },
      audio: { codec: 'ac3', channels: 6 },
    },
    durationSec: 60,
    minTailSec: 0.5,
    segmentCount: COUNT,
    ...over,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errCode = (code: string, status: number) => (e: unknown) => e instanceof MediaError && e.code === code && e.statusCode === status;

/** ffmpeg that converts the rest of the video at once. */
const convertAll: FakeHandler = async (call) => {
  const h = hlsCall(call);
  await writeSegments(h.dir, h.start, COUNT);
  return {};
};

describe('HlsTranscoder', () => {
  let tmp: Awaited<ReturnType<typeof tempMedia>>;
  let cache: HlsCache;
  let runner: FakeRunner;
  let t: HlsTranscoder;
  let now: number | null;

  const make = (handler: FakeHandler, opts: Partial<HlsTranscoderOptions> = {}) => {
    runner = fakeRunner(handler);
    t = new HlsTranscoder({
      cache,
      runner,
      ffmpegPath: 'ffmpeg',
      log,
      pollMs: 5,
      segmentWaitMs: 3000,
      now: () => now ?? Date.now(),
      ...opts,
    });
    return t;
  };
  const runs = () => runner.calls.filter(isHlsCall).map(hlsCall);

  beforeEach(async () => {
    tmp = await tempMedia();
    cache = new HlsCache(join(tmp.dir, 'media-hls'));
    now = null;
  });
  afterEach(async () => {
    t?.stop();
    // A fake ffmpeg may still be writing the rest of a video after the request it served returned.
    for (let i = 0; i < 400 && runner?.active; i++) await sleep(5);
    await sleep(5);
    await tmp.cleanup();
  });

  it('converts on the GPU first, then serves the segment from the cache', async () => {
    make(convertAll);
    const r = await t.segment(source(), 0);
    assert.equal(r.file, cache.segmentFile(KEY_A, 0));
    assert.deepEqual(r.plan, { decoder: 'cuda', gpuFrames: true, encoder: 'nvenc' });
    const [run] = runs();
    assert.deepEqual([run!.start, run!.decoder, run!.encoder], [0, 'cuda', 'nvenc']);
    assert.equal(run!.dir, cache.dirFor(KEY_A));
    assert.ok(run!.signal, 'runs are killable');
    const args = runner.calls.find(isHlsCall)!.args;
    assert.equal(args[args.indexOf('-force_key_frames') + 1], 'expr:if(lt(t,57),gte(t,n_forced*6),0)'); // knows the last segment
    const again = await t.segment(source(), 5);
    assert.equal(again.file, cache.segmentFile(KEY_A, 5));
    assert.equal(runs().length, 1);
    assert.deepEqual(await cache.readMeta(KEY_A).then((m) => m && m.encoder), 'nvenc');
  });

  it('a request a little ahead of a running conversion waits for it instead of starting another', async () => {
    make(async (call) => {
      const h = hlsCall(call);
      for (let i = h.start; i < COUNT; i++) {
        await writeSegments(h.dir, i, i + 1);
        await sleep(10);
      }
      return {};
    });
    const [a, b] = await Promise.all([t.segment(source(), 0), t.segment(source(), 3)]);
    assert.equal(a.file, cache.segmentFile(KEY_A, 0));
    assert.equal(b.file, cache.segmentFile(KEY_A, 3));
    assert.equal(runs().length, 1);
  });

  it('a seek far ahead replaces the run; requests left behind get 409 playback_superseded', async () => {
    const order: string[] = [];
    make(async (call) => {
      const h = hlsCall(call);
      order.push(`start ${h.start}`);
      if (h.start === 0) {
        await writeSegments(h.dir, 0, 1);
        await untilAborted(h.signal);
        await sleep(20); // the killed ffmpeg takes a moment to exit
        order.push('exit 0');
        return { exitCode: null };
      }
      await writeSegments(h.dir, h.start, COUNT);
      return {};
    });
    await t.segment(source(), 0);
    const behind = assert.rejects(t.segment(source(), 3), errCode('playback_superseded', 409)); // waits for run@0
    await sleep(20);
    const seek = await t.segment(source(), 8);
    assert.equal(seek.file, cache.segmentFile(KEY_A, 8));
    await behind;
    assert.deepEqual(runs().map((r) => r.start), [0, 8]);
    assert.equal(runs()[0]!.signal!.aborted, true);
    // The new run only started after the old ffmpeg exited (same folder).
    assert.deepEqual(order, ['start 0', 'exit 0', 'start 8']);
  });

  it('falls back GPU → CPU decode + NVENC → CPU when runs fail, and reports the plan used', async () => {
    make(async (call) => {
      const h = hlsCall(call);
      if (h.decoder === 'cuda') return { exitCode: 1, stderr: 'Impossible to convert between the formats' };
      return convertAll(call);
    });
    const r = await t.segment(source(), 2);
    assert.deepEqual(r.plan, { decoder: 'cpu', gpuFrames: false, encoder: 'nvenc' });
    assert.deepEqual(runs().map((x) => `${x.decoder}/${x.encoder}`), ['cuda/nvenc', 'cpu/nvenc']);
    assert.equal(t.nvencAvailable, true);
    // Later runs for this video skip the failed plan.
    assert.deepEqual(t.plansFor(source())[0], { decoder: 'cpu', gpuFrames: false, encoder: 'nvenc' });
    assert.deepEqual(t.plansFor(source(KEY_B))[0], { decoder: 'cuda', gpuFrames: true, encoder: 'nvenc' });
  });

  it('"no NVENC on this PC" skips the NVENC plans for a while', async () => {
    now = 1_000_000;
    make(
      async (call) => {
        const h = hlsCall(call);
        if (h.encoder === 'nvenc') return { exitCode: 1, stderr: '[h264_nvenc @ 0] Cannot load nvcuda.dll' };
        return convertAll(call);
      },
      { nvencRetryMs: 60_000 },
    );
    const r = await t.segment(source(), 0);
    assert.deepEqual(r.plan, { decoder: 'cpu', gpuFrames: false, encoder: 'cpu' });
    assert.deepEqual(runs().map((x) => x.encoder), ['nvenc', 'cpu']);
    assert.equal(t.nvencAvailable, false);
    assert.deepEqual(t.plansFor(source(KEY_B)), [{ decoder: 'cpu', gpuFrames: false, encoder: 'cpu' }]);
    now += 60_001;
    assert.equal(t.nvencAvailable, true);
  });

  it('when every plan fails: 422 transcode_failed, remembered for a while', async () => {
    now = 5_000;
    let fail = true;
    make(async (call) => (fail ? { exitCode: 1, stderr: 'Invalid data found when processing input' } : convertAll(call)), {
      failureTtlMs: 1000,
    });
    await assert.rejects(t.segment(source(), 0), errCode('transcode_failed', 422));
    assert.equal(runs().length, 3); // GPU, CPU decode + NVENC, CPU
    await assert.rejects(t.segment(source(), 1), errCode('transcode_failed', 422));
    assert.equal(runs().length, 3); // answered at once, no new ffmpeg
    fail = false;
    now += 1001;
    const r = await t.segment(source(), 1);
    assert.deepEqual(r.plan, { decoder: 'cuda', gpuFrames: true, encoder: 'nvenc' }); // the whole chain again
  });

  it('ffmpeg missing → 503 ffmpeg_unavailable (no plan is blamed)', async () => {
    make(missingExecutable);
    await assert.rejects(t.segment(source(), 0), errCode('ffmpeg_unavailable', 503));
    assert.equal(t.plansFor(source()).length, 3);
  });

  it('a run that times out → 504 transcode_timeout', async () => {
    make(() => ({ exitCode: null, timedOut: true }));
    await assert.rejects(t.segment(source(), 0), errCode('transcode_timeout', 504));
    assert.equal(runs().length, 1);
  });

  it('waiting too long for a segment → 504 transcode_timeout', async () => {
    make((call) => untilAborted(hlsCall(call).signal), { segmentWaitMs: 50 });
    await assert.rejects(t.segment(source(), 0), errCode('transcode_timeout', 504));
  });

  it('a run that ends without the segment is restarted there once; then 404 segment_unavailable', async () => {
    make(
      async (call) => {
        const h = hlsCall(call);
        if (h.start === 0) {
          await writeSegments(h.dir, 0, 1);
          await sleep(20);
          await writeSegments(h.dir, 1, 8); // ffmpeg folded the tail into segment 7
          return {};
        }
        if (h.start === 8) await writeSegments(h.dir, 8, 9);
        return {};
      },
      { lookahead: 20 },
    );
    await t.segment(source(), 0);
    const r = await t.segment(source(), 8); // run@0 is still going and covers it, but never makes it
    assert.equal(r.file, cache.segmentFile(KEY_A, 8));
    assert.deepEqual(runs().map((x) => x.start), [0, 8]);
    await assert.rejects(t.segment(source(), 9), errCode('segment_unavailable', 404));
    assert.deepEqual(runs().map((x) => x.start), [0, 8, 9]);
  });

  it('segments outside the video → 404', async () => {
    make(convertAll);
    for (const i of [-1, COUNT, 1.5, Number.NaN]) await assert.rejects(t.segment(source(), i), errCode('not_found', 404));
    assert.equal(runs().length, 0);
  });

  it('kills a conversion nobody asks anything of', async () => {
    make(
      async (call) => {
        const h = hlsCall(call);
        await writeSegments(h.dir, h.start, h.start + 1);
        return untilAborted(h.signal);
      },
      { idleMs: 100 },
    );
    await t.segment(source(), 0);
    assert.equal(t.active, 1);
    await sleep(450);
    assert.equal(runs()[0]!.signal!.aborted, true);
    assert.equal(t.active, 0);
  });

  it('touch() (the playlist being read) keeps a conversion alive', async () => {
    make(
      async (call) => {
        const h = hlsCall(call);
        await writeSegments(h.dir, h.start, h.start + 1);
        return untilAborted(h.signal);
      },
      { idleMs: 300 },
    );
    await t.segment(source(), 0);
    for (let i = 0; i < 6; i++) {
      await sleep(100);
      t.touch(KEY_A);
    }
    assert.equal(runs()[0]!.signal!.aborted, false);
  });

  it('at most maxJobs videos convert at once: the least recently used one is stopped', async () => {
    make(
      async (call) => {
        const h = hlsCall(call);
        await writeSegments(h.dir, h.start, h.start + 1);
        return untilAborted(h.signal);
      },
      { maxJobs: 1 },
    );
    await t.segment(source(KEY_A), 0);
    const waitingA = assert.rejects(t.segment(source(KEY_A), 2), errCode('playback_superseded', 409));
    await sleep(20);
    await t.segment(source(KEY_B), 0);
    await waitingA;
    assert.equal(t.active, 1);
    assert.deepEqual([...t.activeKeys()], [KEY_B]);
    assert.equal(runs()[0]!.signal!.aborted, true);
  });

  it('a request whose phone hung up stops waiting; the conversion goes on', async () => {
    make(async (call) => untilAborted(hlsCall(call).signal));
    const ac = new AbortController();
    const p = assert.rejects(t.segment(source(), 0, ac.signal), errCode('cancelled', 503));
    await sleep(20);
    ac.abort();
    await p;
    assert.equal(t.active, 1);
  });

  it('prewarm starts a run without waiting, but not when the segment is cached or being made', async () => {
    make(async (call) => {
      const h = hlsCall(call);
      await writeSegments(h.dir, h.start, h.start + 2);
      return untilAborted(h.signal);
    });
    await t.prewarm(source(), 4);
    await t.prewarm(source(), 5); // covered by the run at 4
    await sleep(30);
    assert.deepEqual(runs().map((x) => x.start), [4]);
    await t.prewarm(source(), 4); // cached now
    assert.equal(runs().length, 1);
  });

  it('stop() kills conversions and refuses new work with 503 stopped', async () => {
    make(async (call) => untilAborted(hlsCall(call).signal));
    const waiting = assert.rejects(t.segment(source(), 0), errCode('stopped', 503));
    await sleep(20);
    t.stop();
    await waiting;
    assert.equal(runs()[0]!.signal!.aborted, true);
    await assert.rejects(t.segment(source(), 1), errCode('stopped', 503));
    await t.prewarm(source(), 1);
    assert.equal(runs().length, 1);
  });

  it('planFor falls back to the stored plan after a restart', async () => {
    make(convertAll);
    await t.segment(source(), 0);
    t.stop();
    make(convertAll);
    assert.deepEqual(await t.planFor(KEY_A), { decoder: 'cuda', gpuFrames: true, encoder: 'nvenc' });
    assert.equal(await t.planFor(KEY_B), null);
  });

  it('prune keeps the folder being converted (by age / size, and while still indexed)', async () => {
    make(
      async (call) => {
        const h = hlsCall(call);
        await writeSegments(h.dir, h.start, h.start + 1);
        return untilAborted(h.signal);
      },
      { maxCacheBytes: 0 },
    );
    const key = hlsKey(mediaId('C:\\V\\a.mkv'), fileVersion(REC_A));
    await t.segment(source(key), 0);
    await t.prune(); // over budget, but the conversion is running
    await t.prune(new Map([[idOf(key), REC_A]])); // still in the gallery
    assert.equal(await cache.hasSegment(key, 0), true);
    assert.equal(t.active, 1);
    t.stop();
    await sleep(10);
    await t.prune();
    assert.equal(await cache.hasSegment(key, 0), false);
  });

  it('prune with the index stops conversions of removed / changed videos and deletes their segments', async () => {
    const stillThere = hlsKey(mediaId('C:\\V\\c.mkv'), fileVersion(REC_A));
    let waited = false;
    make(async (call) => {
      const h = hlsCall(call);
      await writeSegments(h.dir, h.start, h.start + 1);
      await untilAborted(h.signal);
      await sleep(20); // the killed ffmpeg takes a moment to exit
      await writeSegments(h.dir, h.start + 1, h.start + 2); // …and may still write
      waited = true;
      return { exitCode: null };
    });
    await t.segment(source(KEY_A), 0);
    const removed = assert.rejects(t.segment(source(KEY_A), 3), errCode('video_changed', 409)); // waits for the run
    await t.segment(source(stillThere), 0);
    await sleep(20);
    assert.equal(t.active, 2);
    await t.prune(new Map([[idOf(stillThere), REC_A]])); // a.mkv is gone from the gallery
    assert.equal(waited, true, 'the folder goes only after its ffmpeg exited');
    await removed;
    assert.deepEqual([...t.activeKeys()], [stillThere]);
    assert.equal(await cache.hasSegment(KEY_A, 0), false);
    assert.equal(await cache.hasSegment(KEY_A, 1), false);
    assert.equal(await cache.hasSegment(stillThere, 0), true);
  });

  it('prune does not wait for ever on a killed ffmpeg that hangs; its folder goes once it exits', async () => {
    const stillThere = hlsKey(mediaId('C:\\V\\c.mkv'), fileVersion(REC_A));
    let release!: () => void;
    const hung = new Promise<void>((r) => {
      release = r;
    });
    let exited = false;
    make(
      async (call) => {
        const h = hlsCall(call);
        await writeSegments(h.dir, h.start, h.start + 1);
        await untilAborted(h.signal);
        if (h.dir.includes(KEY_A)) {
          await hung; // source drive stopped answering: TerminateProcess blocks on pending I/O
          exited = true;
        }
        return { exitCode: null };
      },
      { staleExitWaitMs: 50, maxCacheBytes: 0 },
    );
    await t.segment(source(KEY_A), 0);
    await t.segment(source(stillThere), 0);
    const began = Date.now();
    await t.prune(new Map([[idOf(stillThere), REC_A]])); // a.mkv is gone; its ffmpeg won't exit
    assert.ok(Date.now() - began < 2000, 'prune gave up waiting');
    assert.equal(exited, false);
    assert.deepEqual([...t.activeKeys()], [stillThere]);
    assert.equal(await cache.hasSegment(KEY_A, 0), true, 'the folder of a still-running ffmpeg is left alone');
    assert.equal(await cache.hasSegment(stillThere, 0), true, 'converting: kept despite the size budget');

    release();
    for (let i = 0; i < 200 && (await cache.hasSegment(KEY_A, 0)); i++) await sleep(5);
    assert.equal(exited, true);
    assert.equal(await cache.hasSegment(KEY_A, 0), false, 'removed once its ffmpeg exited');
    assert.equal(await cache.hasSegment(stillThere, 0), true);
  });

  it('a failed plan is retried for the video after planRetryMs', async () => {
    now = 1_000_000;
    let gpuBroken = true;
    make(
      async (call) => {
        const h = hlsCall(call);
        if (h.decoder === 'cuda' && gpuBroken) return { exitCode: 1, stderr: 'CUDA_ERROR_OUT_OF_MEMORY: out of memory' };
        return convertAll(call);
      },
      { planRetryMs: 60_000 },
    );
    await t.segment(source(), 0);
    assert.deepEqual(t.plansFor(source())[0], { decoder: 'cpu', gpuFrames: false, encoder: 'nvenc' });
    gpuBroken = false;
    now += 60_000;
    assert.deepEqual(t.plansFor(source())[0], { decoder: 'cuda', gpuFrames: true, encoder: 'nvenc' });
  });

  it('per-video plan state is bounded and forgotten when its segments are pruned', async () => {
    make(async (call) => (hlsCall(call).decoder === 'cuda' ? { exitCode: 1, stderr: 'boom' } : convertAll(call)), {
      maxTracked: 2,
    });
    const keys = ['a', 'b', 'c'].map((n) => hlsKey(mediaId(`C:\\V\\${n}.mkv`), '0123456789'));
    for (const key of keys) await t.segment(source(key), 0);
    assert.equal(t.tracked, 2);
    for (let i = 0; i < 200 && runner.active; i++) await sleep(5);
    await t.prune(new Map()); // every video left the gallery
    assert.equal(t.tracked, 0);
  });
});
