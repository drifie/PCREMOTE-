import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MediaError } from './errors.ts';
import { parsePlaybackProbe, playbackProbeArgs, PlaybackProber, probePlayback } from './playback-probe.ts';
import { AAC, H264, streamsJson } from './hls-test-helpers.ts';
import { fakeRunner, missingExecutable } from './test-helpers.ts';

const h264 = H264;
const aac = AAC;

describe('playbackProbeArgs', () => {
  it('reads every stream and the format, path behind file:', () => {
    const a = playbackProbeArgs('C:\\V\\-i evil.mkv');
    assert.equal(a.at(-1), 'file:C:\\V\\-i evil.mkv');
    assert.ok(a.includes('-show_streams') && a.includes('-show_format'));
    assert.ok(!a.includes('-select_streams'));
  });
});

describe('parsePlaybackProbe', () => {
  it('reads container, duration, first video and audio stream', () => {
    const info = parsePlaybackProbe(streamsJson([h264, aac]));
    assert.deepEqual(info, {
      formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
      durationSec: 12.5,
      video: { codec: 'h264', tag: 'avc1', pixFmt: 'yuv420p', width: 1920, height: 1080, rotation: 0 },
      audio: { codec: 'aac', channels: 2 },
    });
  });

  it('skips attached cover pictures and finds audio after other streams', () => {
    const cover = { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } };
    const sub = { codec_type: 'subtitle', codec_name: 'subrip' };
    const info = parsePlaybackProbe(
      streamsJson([cover, sub, { ...h264, codec_name: 'HEVC', codec_tag_string: '[0][0][0][0]' }, { codec_type: 'audio', codec_name: 'ac3' }], {
        format_name: 'matroska,webm',
      }),
    )!;
    assert.equal(info.video!.codec, 'hevc');
    assert.equal(info.video!.tag, null);
    assert.equal(info.audio!.codec, 'ac3');
    assert.equal(info.audio!.channels, null);
    assert.equal(info.durationSec, null);
    assert.equal(info.formatName, 'matroska,webm');
  });

  it('reads the rotation from side data or the legacy rotate tag, normalized', () => {
    const side = parsePlaybackProbe(streamsJson([{ ...h264, side_data_list: [{ rotation: -90 }] }]))!;
    assert.equal(side.video!.rotation, -90);
    const tag = parsePlaybackProbe(streamsJson([{ ...h264, tags: { rotate: '270' } }]))!;
    assert.equal(tag.video!.rotation, -90);
    const half = parsePlaybackProbe(streamsJson([{ ...h264, tags: { rotate: '180' } }]))!;
    assert.equal(half.video!.rotation, 180);
  });

  it('audio-only and empty files', () => {
    const info = parsePlaybackProbe(streamsJson([aac]))!;
    assert.equal(info.video, null);
    assert.equal(info.audio!.codec, 'aac');
    const empty = parsePlaybackProbe('{}')!;
    assert.deepEqual(empty, { formatName: null, durationSec: null, video: null, audio: null });
  });

  it('rejects junk', () => {
    assert.equal(parsePlaybackProbe('not json'), null);
    assert.equal(parsePlaybackProbe('null'), null);
    const odd = parsePlaybackProbe(JSON.stringify({ streams: [null, 5, { codec_type: 'video' }], format: { duration: '-3' } }))!;
    assert.equal(odd.video, null); // no codec name
    assert.equal(odd.durationSec, null);
  });
});

describe('probePlayback', () => {
  it('ok / exit code / timeout / bad output / ffprobe missing', async () => {
    const good = await probePlayback(fakeRunner(() => ({ stdout: streamsJson([h264]) })), 'ffprobe', 'C:\\a.mp4');
    assert.equal(good.ok, true);
    const failed = await probePlayback(fakeRunner(() => ({ exitCode: 1 })), 'ffprobe', 'C:\\a.mp4');
    assert.deepEqual(failed, { ok: false, unavailable: false, reason: 'exit 1' });
    const slow = await probePlayback(fakeRunner(() => ({ exitCode: null, timedOut: true })), 'ffprobe', 'C:\\a.mp4');
    assert.deepEqual(slow, { ok: false, unavailable: false, reason: 'timeout' });
    const junk = await probePlayback(fakeRunner(() => ({ stdout: '<html>' })), 'ffprobe', 'C:\\a.mp4');
    assert.deepEqual(junk, { ok: false, unavailable: false, reason: 'unreadable output' });
    const missing = await probePlayback(fakeRunner(missingExecutable), 'ffprobe', 'C:\\a.mp4');
    assert.equal(missing.ok, false);
    assert.equal(!missing.ok && missing.unavailable, true);
  });

  it('passes a timeout to the runner', async () => {
    const r = fakeRunner(() => ({ stdout: '{}' }));
    await probePlayback(r, 'ffprobe', 'C:\\a.mp4', { timeoutMs: 1234 });
    assert.equal(r.calls[0]!.opts.timeoutMs, 1234);
  });
});

describe('PlaybackProber', () => {
  it('probes once per key and shares concurrent probes', async () => {
    const r = fakeRunner(async () => {
      await new Promise((res) => setTimeout(res, 5));
      return { stdout: streamsJson([h264]) };
    });
    const p = new PlaybackProber({ runner: r, ffprobePath: 'ffprobe' });
    const [a, b] = await Promise.all([p.probe('k1', 'C:\\a.mp4'), p.probe('k1', 'C:\\a.mp4')]);
    assert.equal(a, b);
    await p.probe('k1', 'C:\\a.mp4');
    assert.equal(r.calls.length, 1);
    await p.probe('k2', 'C:\\a.mp4'); // a new file version probes again
    assert.equal(r.calls.length, 2);
  });

  it('remembers per-file failures only for a while; never caches "ffprobe missing"', async () => {
    let now = 0;
    let fail = true;
    const r = fakeRunner(() => (fail ? { exitCode: 1 } : { stdout: streamsJson([h264]) }));
    const p = new PlaybackProber({ runner: r, ffprobePath: 'ffprobe', failureTtlMs: 1000, now: () => now });
    assert.equal((await p.probe('k', 'C:\\a.mp4')).ok, false);
    fail = false;
    assert.equal((await p.probe('k', 'C:\\a.mp4')).ok, false); // cached failure
    now = 1001;
    assert.equal((await p.probe('k', 'C:\\a.mp4')).ok, true);
    assert.equal(r.calls.length, 2);

    const missing = fakeRunner(missingExecutable);
    const q = new PlaybackProber({ runner: missing, ffprobePath: 'ffprobe' });
    await q.probe('k', 'C:\\a.mp4');
    await q.probe('k', 'C:\\a.mp4');
    assert.equal(missing.calls.length, 2);
    assert.equal(q.size, 0);
  });

  it('runs at most maxConcurrent ffprobe at once; too long a line → 503 busy; stop() drops the line', async () => {
    const release: Array<() => void> = [];
    const r = fakeRunner(
      () => new Promise((res) => release.push(() => res({ stdout: streamsJson([h264]) }))),
    );
    const p = new PlaybackProber({ runner: r, ffprobePath: 'ffprobe', maxConcurrent: 2, maxPending: 2 });
    const asks = ['a', 'b', 'c', 'd'].map((k) => p.probe(k, `C:\\${k}.mp4`));
    await new Promise((res) => setTimeout(res, 10));
    assert.equal(r.calls.length, 2);
    assert.deepEqual([p.active, p.pending], [2, 2]);
    await assert.rejects(p.probe('e', 'C:\\e.mp4'), (e: unknown) => e instanceof MediaError && e.code === 'busy' && e.statusCode === 503);
    const shared = p.probe('d', 'C:\\d.mp4'); // already in line: shares it, no busy
    release.shift()!();
    await asks[0];
    await new Promise((res) => setTimeout(res, 10));
    assert.equal(r.calls.length, 3);
    p.stop();
    const dropped = await asks[3]!;
    assert.deepEqual(dropped, { ok: false, unavailable: true, reason: 'stopped' });
    assert.equal(await shared, dropped);
    for (const go of release.splice(0)) go();
    assert.equal((await asks[1]!).ok, true);
    assert.equal((await asks[2]!).ok, true);
    assert.equal(r.peak, 2);
  });

  it('keeps at most maxEntries results (least recently used dropped)', async () => {
    const r = fakeRunner(() => ({ stdout: streamsJson([h264]) }));
    const p = new PlaybackProber({ runner: r, ffprobePath: 'ffprobe', maxEntries: 2 });
    await p.probe('a', 'C:\\a.mp4');
    await p.probe('b', 'C:\\b.mp4');
    await p.probe('a', 'C:\\a.mp4'); // a is now the most recent
    await p.probe('c', 'C:\\c.mp4'); // drops b
    assert.equal(p.size, 2);
    await p.probe('a', 'C:\\a.mp4');
    assert.equal(r.calls.length, 3);
    await p.probe('b', 'C:\\b.mp4');
    assert.equal(r.calls.length, 4);
  });
});
