import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ApiError } from '../errors.ts';
import { spawnFfmpegRunner, type FfmpegRunner, type RunResult } from './ffmpeg-runner.ts';
import { ffmpegArgs, FfmpegImageConverter, MAX_OUTPUT_BYTES, MAX_SIDE_PX, pickImageSource } from './image-convert.ts';
import { jpegSize, sniffImage } from './sniff.ts';
import { fakeJpeg, hevcPictureFromMp4, singleHeic, tiledHeic, type HevcPicture } from './test-helpers.ts';

let dir: string;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pcr-convert-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A fake ffmpeg: records args and, per call, writes `sizes[i]` bytes to the output or fails. */
function fakeRunner(plan: (args: string[], call: number) => RunResult | number): FfmpegRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const run = (async (args: string[]) => {
    calls.push(args);
    const r = plan(args, calls.length - 1);
    if (typeof r === 'number') {
      await writeFile(args[args.length - 1], fakeJpeg(100, 100, r));
      return { code: 0, stderr: '', timedOut: false };
    }
    return r;
  }) as unknown as FfmpegRunner & { calls: string[][] };
  run.calls = calls;
  return run;
}

const FAIL: RunResult = { code: 1, stderr: 'Invalid data found', timedOut: false };

async function expectApiError(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => err instanceof ApiError && err.statusCode === status && err.code === code);
}

describe('ffmpegArgs', () => {
  it('forces the demuxer, file-only protocols, one frame, ≤ max side without upscaling, no metadata', () => {
    const args = ffmpegArgs('C:\\Users\\Nitin Kumar\\in.upload', 'png', 'C:\\Users\\Nitin Kumar\\out.jpg', { maxSide: 2000, q: 3, gpu: false });
    const at = (flag: string) => args[args.indexOf(flag) + 1];
    assert.equal(at('-f'), 'png_pipe');
    assert.equal(at('-protocol_whitelist'), 'file');
    assert.equal(at('-i'), 'C:\\Users\\Nitin Kumar\\in.upload', 'paths with spaces stay one argument');
    assert.equal(at('-frames:v'), '1');
    assert.match(at('-vf'), /min\(2000,iw\).*min\(2000,ih\).*force_original_aspect_ratio=decrease/);
    assert.equal(at('-map_metadata'), '-1');
    assert.equal(args.at(-1), 'C:\\Users\\Nitin Kumar\\out.jpg');
    assert.ok(!args.includes('-hwaccel'));
    assert.ok(args.indexOf('-protocol_whitelist') < args.indexOf('-i'), 'input options come before -i');

    const gpu = ffmpegArgs('in', 'heic', 'out', { maxSide: 1600, q: 6, gpu: true });
    assert.equal(gpu[gpu.indexOf('-hwaccel') + 1], 'cuda');
    assert.ok(gpu.indexOf('-hwaccel') < gpu.indexOf('-i'));
    assert.equal(gpu[gpu.indexOf('-f') + 1], 'mov');
  });
});

describe('ffmpegArgs picture selection (HEIF holds tiles + thumbnails)', () => {
  const at = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
  it('a tile grid is decoded as one picture through its stream group, scaled in the same graph', () => {
    const args = ffmpegArgs('in', 'heic', 'out', { maxSide: 2000, q: 3, gpu: true, source: { group: 0 } });
    assert.match(at(args, '-filter_complex'), /^\[0:g:0\]scale=w='min\(2000,iw\)'.*\[img\]$/);
    assert.equal(at(args, '-map'), '[img]');
    assert.ok(!args.includes('-vf'), '-vf cannot follow the tile-grid graph');
    assert.ok(args.indexOf('-i') < args.indexOf('-filter_complex'));
  });

  it('one stream by index; auto lets ffmpeg choose; default is the first video stream', () => {
    const one = ffmpegArgs('in', 'heic', 'out', { maxSide: 2000, q: 3, gpu: false, source: { stream: 3 } });
    assert.equal(at(one, '-map'), '0:3');
    assert.match(at(one, '-vf'), /min\(2000,iw\)/);
    const auto = ffmpegArgs('in', 'avif', 'out', { maxSide: 2000, q: 3, gpu: false, source: 'auto' });
    assert.ok(!auto.includes('-map'));
    assert.ok(auto.includes('-vf'));
    assert.equal(at(ffmpegArgs('in', 'png', 'out', { maxSide: 2000, q: 3, gpu: false }), '-map'), '0:v:0');
  });
});

describe('pickImageSource (ffprobe JSON → primary picture)', () => {
  const tile = (index: number) => ({ index, codec_type: 'video', width: 512, height: 512, disposition: { default: 0, dependent: 1 } });
  const thumb = { index: 0, codec_type: 'video', width: 320, height: 240, disposition: { default: 0, dependent: 0 } };

  it('the default tile grid wins over the thumbnail and over single tiles', () => {
    const probe = {
      stream_groups: [{ index: 0, type: 'Tile Grid', disposition: { default: 1 } }],
      streams: [thumb, tile(1), tile(2)],
    };
    assert.deepEqual(pickImageSource(probe), { group: 0 });
  });

  it('a default (untiled) stream wins over the thumbnail and a non-default grid (e.g. a gain map)', () => {
    const probe = {
      stream_groups: [{ index: 0, type: 'Tile Grid', disposition: { default: 0 } }],
      streams: [thumb, { index: 1, codec_type: 'video', width: 4032, height: 3024, disposition: { default: 1, dependent: 0 } }, tile(2)],
    };
    assert.deepEqual(pickImageSource(probe), { stream: 1 });
  });

  it('without dispositions: any tile grid, else the largest independent stream; null for junk', () => {
    assert.deepEqual(pickImageSource({ stream_groups: [{ index: 2, type: 'Tile Grid' }], streams: [thumb] }), { group: 2 });
    assert.deepEqual(
      pickImageSource({ streams: [thumb, tile(1), { index: 2, codec_type: 'video', width: 1000, height: 800 }, { index: 3, codec_type: 'audio' }] }),
      { stream: 2 },
    );
    for (const junk of [null, 'x', [], {}, { streams: [{ index: 'a', codec_type: 'video' }] }, { streams: [tile(1)] }]) {
      assert.equal(pickImageSource(junk), null);
    }
  });
});

describe('FfmpegImageConverter', () => {
  it('converts a JPEG on the CPU in one run', async () => {
    const run = fakeRunner(() => 1000);
    const out = join(dir, 'a.jpg');
    const r = await new FfmpegImageConverter({ run }).toJpeg(join(dir, 'in'), 'jpeg', out);
    assert.deepEqual(r, { bytes: 1000, device: 'cpu' });
    assert.equal(run.calls.length, 1);
    assert.ok(!run.calls[0].includes('-hwaccel'));
  });

  it('decodes HEIC on the GPU first and reports it', async () => {
    const run = fakeRunner(() => 500);
    const r = await new FfmpegImageConverter({ run }).toJpeg('in', 'heic', join(dir, 'b.jpg'));
    assert.equal(r.device, 'gpu');
    assert.ok(run.calls[0].includes('-hwaccel'));
  });

  it('falls back to the CPU when the GPU decode fails, and logs it', async () => {
    const warnings: string[] = [];
    const run = fakeRunner((args) => (args.includes('-hwaccel') ? FAIL : 700));
    const r = await new FfmpegImageConverter({ run, log: { warn: (_o, m) => warnings.push(m) } }).toJpeg('in', 'heic', join(dir, 'c.jpg'));
    assert.deepEqual(r, { bytes: 700, device: 'cpu' });
    assert.equal(run.calls.length, 2);
    assert.ok(warnings.some((w) => /GPU/.test(w)));
  });

  it('shrinks further until the JPEG fits the byte limit', async () => {
    const run = fakeRunner((_a, i) => [3000, 2000, 900][i] ?? 900);
    const r = await new FfmpegImageConverter({ run, maxBytes: 1000 }).toJpeg('in', 'png', join(dir, 'd.jpg'));
    assert.equal(r.bytes, 900);
    assert.equal(run.calls.length, 3);
    const sides = run.calls.map((a) => /min\((\d+),iw\)/.exec(a[a.indexOf('-vf') + 1])?.[1]);
    assert.deepEqual(sides, [String(MAX_SIDE_PX), '1600', '1200']);
  });

  it('413 image_too_large when nothing fits, and the output is removed', async () => {
    const out = join(dir, 'e.jpg');
    await expectApiError(new FfmpegImageConverter({ run: fakeRunner(() => 5000), maxBytes: 1000 }).toJpeg('in', 'png', out), 413, 'image_too_large');
    await assert.rejects(stat(out));
  });

  it('422 invalid_image when ffmpeg cannot read it (also on timeout)', async () => {
    await expectApiError(new FfmpegImageConverter({ run: fakeRunner(() => FAIL) }).toJpeg('in', 'png', join(dir, 'f.jpg')), 422, 'invalid_image');
    const slow = fakeRunner(() => ({ code: null, stderr: '', timedOut: true }));
    await expectApiError(new FfmpegImageConverter({ run: slow }).toJpeg('in', 'jpeg', join(dir, 'g.jpg')), 422, 'invalid_image');
    const empty = fakeRunner(() => ({ code: 0, stderr: '', timedOut: false })); // exit 0 but no file
    await expectApiError(new FfmpegImageConverter({ run: empty }).toJpeg('in', 'jpeg', join(dir, 'h.jpg')), 422, 'invalid_image');
  });

  it('the JPEG cap keeps the base64 the API receives at or under 5 MB', () => {
    assert.ok(Math.ceil(MAX_OUTPUT_BYTES / 3) * 4 <= 5 * 1024 * 1024);
  });

  it('HEIC: ffprobe picks the picture, ffmpeg decodes that one', async () => {
    const run = fakeRunner(() => 500);
    const probes: string[][] = [];
    const probe: FfmpegRunner = async (args, opts) => {
      probes.push(args);
      assert.equal(opts.captureStdout, true);
      const stdout = JSON.stringify({ stream_groups: [{ index: 0, type: 'Tile Grid', disposition: { default: 1 } }], streams: [] });
      return { code: 0, stderr: '', stdout, timedOut: false };
    };
    await new FfmpegImageConverter({ run, probe }).toJpeg('in.upload', 'heic', join(dir, 'p.jpg'));
    assert.equal(probes.length, 1);
    assert.equal(probes[0][probes[0].indexOf('-f') + 1], 'mov');
    assert.equal(probes[0].at(-1), 'in.upload');
    assert.match(run.calls[0][run.calls[0].indexOf('-filter_complex') + 1], /^\[0:g:0\]/);

    // JPEG/PNG have one picture: no probe.
    await new FfmpegImageConverter({ run, probe }).toJpeg('in', 'png', join(dir, 'p2.jpg'));
    assert.equal(probes.length, 1);
  });

  it('HEIC: when ffprobe fails, ffmpeg picks the picture itself (never blindly the first stream), with a warning', async () => {
    const warnings: string[] = [];
    const run = fakeRunner(() => 500);
    const probe: FfmpegRunner = async () => ({ code: 1, stderr: 'boom', stdout: '', timedOut: false });
    await new FfmpegImageConverter({ run, probe, log: { warn: (_o, m) => warnings.push(m) } }).toJpeg('in', 'heic', join(dir, 'q.jpg'));
    assert.ok(!run.calls[0].includes('-map'));
    assert.ok(warnings.some((w) => /ffprobe/.test(w)));
  });

  it('an abort (shutdown) kills the conversion: 503 shutting_down, no GPU→CPU retry, output removed', async () => {
    const ac = new AbortController();
    const out = join(dir, 'abort.jpg');
    let calls = 0;
    const run: FfmpegRunner = (args, opts) =>
      new Promise((resolve) => {
        calls++;
        void writeFile(args.at(-1) as string, 'partial');
        opts.signal?.addEventListener('abort', () => resolve({ code: null, stderr: '', timedOut: false, aborted: true }));
      });
    const p = new FfmpegImageConverter({ run }).toJpeg('in', 'heic', out, { signal: ac.signal });
    setTimeout(() => ac.abort(), 10);
    await expectApiError(p, 503, 'shutting_down');
    assert.equal(calls, 1);
    await assert.rejects(stat(out));
    await expectApiError(new FfmpegImageConverter({ run }).toJpeg('in', 'png', out, { signal: ac.signal }), 503, 'shutting_down');
    assert.equal(calls, 1, 'nothing is started once aborted');
  });

  it('503 converter_unavailable when ffmpeg is missing', async () => {
    const missing = fakeRunner(() => ({ code: null, stderr: '', timedOut: false, error: 'spawn ffmpeg ENOENT' }));
    await expectApiError(new FfmpegImageConverter({ run: missing }).toJpeg('in', 'heic', join(dir, 'i.jpg')), 503, 'converter_unavailable');
    const real = spawnFfmpegRunner(join(dir, 'no-such-ffmpeg.exe'));
    const r = await real(['-version'], { timeoutMs: 5000 });
    assert.equal(r.code, null);
    assert.ok(r.error);
  });
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true, shell: false }).status === 0;
const hasFfprobe = spawnSync('ffprobe', ['-version'], { windowsHide: true, shell: false }).status === 0;
const hasX265 =
  hasFfmpeg && /libx265/.test(String(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { windowsHide: true, shell: false }).stdout));

describe('spawnFfmpegRunner abort (real ffmpeg)', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, () => {
  it('aborting kills a running ffmpeg at once', async () => {
    const run = spawnFfmpegRunner('ffmpeg');
    const ac = new AbortController();
    const started = Date.now();
    // Would run for 60 s: a synthetic source decoded to nowhere (no files written).
    const p = run(['-hide_banner', '-loglevel', 'error', '-nostdin', '-re', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=60', '-f', 'null', '-'], {
      timeoutMs: 60_000,
      signal: ac.signal,
    });
    setTimeout(() => ac.abort(), 300);
    const r = await p;
    assert.equal(r.aborted, true);
    assert.equal(r.code, null);
    assert.ok(Date.now() - started < 10_000, 'killed, not waited for');
    assert.deepEqual(await run(['-version'], { timeoutMs: 5000, signal: ac.signal }), { code: null, stderr: '', timedOut: false, aborted: true });
  });
});

/** Encodes a one-frame HEVC picture with the real ffmpeg (libx265) into a temp .mp4. */
function encodeHevc(name: string, width: number, height: number, source: string): Promise<HevcPicture> {
  const mp4 = join(dir, `${name}.mp4`);
  const gen = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `${source}${source.includes('=') ? ':' : '='}s=${width}x${height}`, '-frames:v', '1',
      '-c:v', 'libx265', '-x265-params', 'log-level=error:info=0', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', mp4],
    { windowsHide: true, shell: false, timeout: 60_000 },
  );
  assert.equal(gen.status, 0, String(gen.stderr));
  return readFile(mp4).then((buf) => hevcPictureFromMp4(buf, width, height));
}

describe('iPhone-style HEIC with the real ffmpeg + ffprobe (temp files only)', {
  skip: !(hasFfmpeg && hasFfprobe && hasX265) && 'ffmpeg/ffprobe with libx265 not on PATH',
}, () => {
  let tile: HevcPicture;
  let thumb: HevcPicture;
  before(async () => {
    tile = await encodeHevc('tile', 512, 512, 'testsrc2');
    thumb = await encodeHevc('thumb', 320, 240, 'color=c=green');
  });
  const converter = () => new FfmpegImageConverter({ run: spawnFfmpegRunner('ffmpeg'), probe: spawnFfmpegRunner('ffprobe') });

  it('a 512-px tile grid (thumbnail first) comes out as the whole picture scaled to 2000 px — not a tile or the thumbnail', async () => {
    // 4×3 tiles of 512 px cropped to 2016×1512 (how an iPhone stores 4032×3024, at half size).
    const heic = tiledHeic(tile, 4, 3, thumb, { width: 2016, height: 1512 });
    assert.equal(sniffImage(heic), 'heic');
    const input = join(dir, 'grid.upload');
    await writeFile(input, heic);
    const out = join(dir, 'grid.jpg');
    const r = await converter().toJpeg(input, 'heic', out);
    assert.deepEqual(jpegSize(await readFile(out)), { width: 2000, height: 1500 });
    assert.ok(r.device === 'gpu' || r.device === 'cpu');
  });

  it('an untiled HEIC decodes its primary picture, not the thumbnail stored before it', async () => {
    const input = join(dir, 'single.upload');
    await writeFile(input, singleHeic(tile, thumb));
    const out = join(dir, 'single.jpg');
    await converter().toJpeg(input, 'heic', out);
    assert.deepEqual(jpegSize(await readFile(out)), { width: 512, height: 512 });
  });
});

describe('FfmpegImageConverter with the real ffmpeg (temp files only)', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, () => {
  it('downscales a 3000×1000 PNG to a 2000-px JPEG without metadata', async () => {
    const input = join(dir, 'big.png');
    const gen = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=3000x1000', '-frames:v', '1', input], {
      windowsHide: true,
      shell: false,
      timeout: 30_000,
    });
    assert.equal(gen.status, 0, String(gen.stderr));
    const out = join(dir, 'big.jpg');
    const r = await new FfmpegImageConverter({ run: spawnFfmpegRunner('ffmpeg') }).toJpeg(input, 'png', out);
    assert.equal(r.device, 'cpu');
    const jpg = await readFile(out);
    assert.equal(r.bytes, jpg.length);
    const size = jpegSize(jpg);
    assert.ok(size);
    assert.equal(size.width, 2000);
    assert.ok(Math.abs(size.height - 667) <= 1, String(size.height));
  });

  it('keeps a small image at its size (no upscaling)', async () => {
    const input = join(dir, 'small.png');
    spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240', '-frames:v', '1', input], {
      windowsHide: true,
      shell: false,
      timeout: 30_000,
    });
    const out = join(dir, 'small.jpg');
    await new FfmpegImageConverter({ run: spawnFfmpegRunner('ffmpeg') }).toJpeg(input, 'png', out);
    assert.deepEqual(jpegSize(await readFile(out)), { width: 320, height: 240 });
  });

  it('a file that only looks like a PNG is rejected as invalid_image', async () => {
    const input = join(dir, 'fake.png');
    await writeFile(input, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]));
    await expectApiError(new FfmpegImageConverter({ run: spawnFfmpegRunner('ffmpeg') }).toJpeg(input, 'png', join(dir, 'fake.jpg')), 422, 'invalid_image');
  });
});
