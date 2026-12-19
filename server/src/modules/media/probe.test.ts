import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseProbeOutput, probeArgs, probeMedia } from './probe.ts';
import { fakeRunner, missingExecutable, probeJson } from './test-helpers.ts';

const NOW = Date.UTC(2026, 11, 18);

describe('probeArgs', () => {
  it('passes the path through the file: protocol as the last argument, never a shell string', () => {
    const args = probeArgs('C:\\Users\\Nitin Kumar\\Pictures\\-i concat x.mp4', 'video');
    assert.equal(args.at(-1), 'file:C:\\Users\\Nitin Kumar\\Pictures\\-i concat x.mp4');
    assert.ok(args.includes('-show_format') && args.includes('-show_streams'));
    assert.ok(!args.includes('-show_frames'));
  });
  it('reads the first frame of photos (EXIF lives in frame tags)', () => {
    const args = probeArgs('C:\\p\\a.jpg', 'photo');
    assert.ok(args.includes('-show_frames'));
    assert.equal(args[args.indexOf('-read_intervals') + 1], '%+#1');
    assert.ok(args.includes('-show_stream_groups'), 'HEIC tile grids are stream groups');
    assert.ok(!probeArgs('C:\\p\\a.mp4', 'video').includes('-show_stream_groups'));
    assert.ok(!probeArgs('C:\\p\\a.jpg', 'photo', { streamGroups: false }).includes('-show_stream_groups'));
  });
  it("reads photos with '%' in the path literally (no image2 sequence pattern → no other file's date)", () => {
    for (const path of ['C:\\p\\lit%d.jpg', 'C:\\p\\a%03d.png', 'C:\\100%%\\b.webp', 'C:\\p\\c%d.JPEG']) {
      const args = probeArgs(path, 'photo');
      assert.equal(args.at(-1), `file:${path}`);
      assert.deepEqual(args.slice(-5, -1), ['-f', 'image2', '-pattern_type', 'none'], path);
    }
    for (const [path, type] of [['C:\\p\\a.jpg', 'photo'], ['C:\\p\\a%d.heic', 'photo'], ['C:\\p\\a%d.gif', 'photo'], ['C:\\p\\a%d.mp4', 'video']] as const) {
      const args = probeArgs(path, type);
      assert.ok(!args.includes('-pattern_type') && !args.includes('-f'), path);
    }
  });
});

describe('parseProbeOutput', () => {
  it('reads EXIF DateTimeOriginal (with OffsetTimeOriginal) from frame tags', () => {
    const info = parseProbeOutput(
      probeJson({ frameTags: { 'ExifIFD/DateTimeOriginal': '2019:07:04 12:34:56', 'ExifIFD/OffsetTimeOriginal': '+05:30' } }),
      NOW,
    );
    assert.equal(info?.capturedAt?.toISOString(), '2019-07-04T07:04:56.000Z');
    assert.equal(info?.width, 640);
    assert.equal(info?.height, 360);
  });

  it('prefers Apple creationdate over creation_time', () => {
    const info = parseProbeOutput(
      probeJson({
        formatTags: { creation_time: '2023-05-01T05:00:00.000000Z', 'com.apple.quicktime.creationdate': '2023-05-01T10:20:30+0530' },
        duration: '12.3456',
      }),
      NOW,
    );
    assert.equal(info?.capturedAt?.toISOString(), '2023-05-01T04:50:30.000Z');
    assert.equal(info?.durationSec, 12.346);
  });

  it('falls back to stream creation_time and skips placeholder dates', () => {
    const info = parseProbeOutput(
      probeJson({ formatTags: { creation_time: '1970-01-01T00:00:00.000000Z' }, streamTags: { CREATION_TIME: '2022-02-02T02:02:02Z' } }),
      NOW,
    );
    assert.equal(info?.capturedAt?.toISOString(), '2022-02-02T02:02:02.000Z');
  });

  it('returns null capturedAt when no usable tag exists', () => {
    const info = parseProbeOutput(probeJson({ formatTags: { encoder: 'Lavf' } }), NOW);
    assert.equal(info?.capturedAt, null);
  });

  it('swaps width / height for rotated (portrait) videos', () => {
    const info = parseProbeOutput(probeJson({ width: 1920, height: 1080, rotation: -90 }), NOW);
    assert.deepEqual([info?.width, info?.height], [1080, 1920]);
    const flipped = parseProbeOutput(probeJson({ width: 1920, height: 1080, rotation: 180 }), NOW);
    assert.deepEqual([flipped?.width, flipped?.height], [1920, 1080]);
  });

  it('tolerates missing or junk fields', () => {
    assert.equal(parseProbeOutput('not json'), null);
    assert.equal(parseProbeOutput('null'), null);
    const info = parseProbeOutput(JSON.stringify({ streams: [{ width: 'abc', height: -1, codec_name: 7 }], format: { duration: 'N/A' }, stream_groups: 'x' }));
    assert.deepEqual(info, { capturedAt: null, width: null, height: null, durationSec: null, codec: null });
    assert.deepEqual(parseProbeOutput('{}'), { capturedAt: null, width: null, height: null, durationSec: null, codec: null });
  });

  it('reports the video codec (lower case)', () => {
    assert.equal(parseProbeOutput(probeJson({ codec: 'ProRes' }), NOW)?.codec, 'prores');
    assert.equal(parseProbeOutput(probeJson({ codec: 'hevc' }), NOW)?.codec, 'hevc');
  });

  it('HEIC tile grids: the size comes from the grid, not from the first 512x512 tile', () => {
    const info = parseProbeOutput(probeJson({ codec: 'hevc', width: 512, height: 512, tileGrid: { width: 4032, height: 3024 } }), NOW);
    assert.deepEqual([info?.width, info?.height], [4032, 3024]);
    const portrait = parseProbeOutput(
      probeJson({ codec: 'hevc', width: 512, height: 512, tileGrid: { width: 4032, height: 3024, rotation: -90 } }),
      NOW,
    );
    assert.deepEqual([portrait?.width, portrait?.height], [3024, 4032]);
    // Other group types (e.g. IAMF audio) are ignored.
    const other = JSON.stringify({ streams: [{ width: 640, height: 480 }], stream_groups: [{ type: 'IAMF Audio Element', components: [{ width: 1, height: 1 }] }] });
    assert.deepEqual([parseProbeOutput(other)?.width, parseProbeOutput(other)?.height], [640, 480]);
  });
});

describe('probeMedia', () => {
  it('runs ffprobe with a timeout and parses the result', async () => {
    const runner = fakeRunner(() => ({ stdout: probeJson({ formatTags: { creation_time: '2021-06-15T08:30:00Z' } }) }));
    const r = await probeMedia(runner, 'C:\\ff\\ffprobe.exe', 'C:\\m\\a.mp4', 'video', { timeoutMs: 1234, now: NOW });
    assert.equal(r.ok, true);
    assert.equal(r.ok && r.info.capturedAt?.toISOString(), '2021-06-15T08:30:00.000Z');
    assert.equal(runner.calls[0]!.command, 'C:\\ff\\ffprobe.exe');
    assert.equal(runner.calls[0]!.opts.timeoutMs, 1234);
  });

  it('reports per-file failures (not "unavailable") for timeouts, bad exits and junk output', async () => {
    for (const res of [{ timedOut: true, exitCode: null }, { exitCode: 1 }, { stdout: '<<<' }]) {
      const r = await probeMedia(fakeRunner(() => res), 'ffprobe', 'C:\\m\\a.mp4', 'video');
      assert.equal(r.ok, false);
      assert.equal(!r.ok && r.unavailable, false);
    }
  });

  it('retries a photo without -show_stream_groups on an ffprobe too old for it', async () => {
    const runner = fakeRunner(({ args }) =>
      args.includes('-show_stream_groups')
        ? { exitCode: 1, stderr: "Unrecognized option 'show_stream_groups'." }
        : { stdout: probeJson({ width: 10, height: 20 }) },
    );
    const r = await probeMedia(runner, 'ffprobe', 'C:\\m\\a.jpg', 'photo');
    assert.equal(r.ok && r.info.width, 10);
    assert.equal(runner.calls.length, 2);
  });

  it('reports "unavailable" when ffprobe cannot be started or the runner is stopped', async () => {
    const r = await probeMedia(fakeRunner(missingExecutable), 'ffprobe', 'C:\\m\\a.mp4', 'video');
    assert.equal(!r.ok && r.unavailable, true);
    const stopped = fakeRunner();
    stopped.stop();
    const r2 = await probeMedia(stopped, 'ffprobe', 'C:\\m\\a.mp4', 'video');
    assert.equal(!r2.ok && r2.unavailable, true);
  });
});
