import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CUDA_DECODE_FALLBACK_RE,
  GOP_FRAMES,
  keyframeExpr,
  NVENC_UNAVAILABLE_RE,
  planChain,
  planDevice,
  scaleSize,
  segmentPath,
  segmentTemplate,
  transcodeArgs,
  type TranscodePlan,
} from './hls-args.ts';
import type { PlaybackVideoStream } from './playback-probe.ts';

const video = (over: Partial<PlaybackVideoStream> = {}): { video: PlaybackVideoStream } => ({
  video: { codec: 'hevc', tag: null, pixFmt: 'yuv420p10le', width: 3840, height: 2160, rotation: 0, ...over },
});
const GPU: TranscodePlan = { decoder: 'cuda', gpuFrames: true, encoder: 'nvenc' };
const HYBRID: TranscodePlan = { decoder: 'cpu', gpuFrames: false, encoder: 'nvenc' };
const CPU: TranscodePlan = { decoder: 'cpu', gpuFrames: false, encoder: 'cpu' };
const after = (a: string[], flag: string) => a[a.indexOf(flag) + 1];

describe('planChain', () => {
  it('GPU first for codecs NVDEC decodes, then CPU decode + NVENC, then CPU', () => {
    assert.deepEqual(planChain(video(), { nvenc: true }), [GPU, HYBRID, CPU]);
  });
  it('rotated videos keep NVDEC but copy frames to the CPU (autorotate)', () => {
    assert.deepEqual(planChain(video({ rotation: 90 }), { nvenc: true })[0], { decoder: 'cuda', gpuFrames: false, encoder: 'nvenc' });
  });
  it('codecs NVDEC cannot decode start with CPU decode + NVENC', () => {
    assert.deepEqual(planChain(video({ codec: 'prores' }), { nvenc: true }), [HYBRID, CPU]);
    assert.deepEqual(planChain(video({ codec: 'wmv3' }), { nvenc: true }), [HYBRID, CPU]);
  });
  it('without NVENC only the CPU plan is left; sound-only files are CPU work', () => {
    assert.deepEqual(planChain(video(), { nvenc: false }), [CPU]);
    assert.deepEqual(planChain({ video: null }, { nvenc: true }), [CPU]);
  });
  it('planDevice reports where the encoding ran', () => {
    assert.equal(planDevice(GPU), 'gpu');
    assert.equal(planDevice(HYBRID), 'gpu');
    assert.equal(planDevice(CPU), 'cpu');
  });
});

describe('transcodeArgs', () => {
  const dir = 'C:\\Users\\Nitin Kumar\\AppData\\Local\\PCRemote\\media-hls\\k';

  it('full GPU pipeline from the start', () => {
    const a = transcodeArgs({ input: 'C:\\V\\a b.mkv', dir, startSegment: 0, plan: GPU, hasVideo: true });
    assert.equal(after(a, '-hwaccel'), 'cuda');
    assert.equal(after(a, '-hwaccel_output_format'), 'cuda');
    assert.ok(a.indexOf('-hwaccel') < a.indexOf('-i'));
    assert.equal(after(a, '-i'), 'file:C:\\V\\a b.mkv');
    assert.ok(!a.includes('-ss') && !a.includes('-output_ts_offset'));
    assert.match(after(a, '-vf')!, /^scale_cuda=.*:format=yuv420p$/);
    assert.equal(after(a, '-c:v'), 'h264_nvenc');
    assert.equal(after(a, '-forced-idr'), '1');
    assert.equal(after(a, '-force_key_frames'), 'expr:gte(t,n_forced*6)');
    assert.equal(after(a, '-c:a'), 'aac');
    assert.equal(after(a, '-f'), 'hls');
    assert.equal(after(a, '-hls_time'), '6');
    assert.equal(after(a, '-hls_flags'), 'temp_file+independent_segments');
    assert.equal(after(a, '-start_number'), '0');
    assert.equal(after(a, '-hls_segment_filename'), `${dir}\\seg-%05d.ts`);
    assert.equal(a.at(-1), `${dir}\\ffmpeg-0.m3u8`);
    assert.ok(a.includes('-nostdin'));
    assert.ok(a.includes('0:a:0?'));
    assert.equal(after(a, '-map'), '0:V:0');
  });

  it('starting mid-way seeks the input and offsets the timestamps', () => {
    const a = transcodeArgs({ input: 'C:\\V\\a.avi', dir, startSegment: 7, plan: HYBRID, hasVideo: true, segmentSec: 4 });
    assert.equal(after(a, '-ss'), '28.000');
    assert.ok(a.indexOf('-ss') < a.indexOf('-i'));
    assert.equal(after(a, '-output_ts_offset'), '28.000');
    assert.equal(after(a, '-start_number'), '7');
    assert.equal(after(a, '-hls_time'), '4');
    assert.equal(after(a, '-force_key_frames'), 'expr:gte(t,n_forced*4)');
    assert.ok(!a.includes('-hwaccel'));
    assert.match(after(a, '-vf')!, /^scale=.*,format=yuv420p$/);
    assert.equal(after(a, '-c:v'), 'h264_nvenc');
  });

  it('CPU plan uses libx264; NVDEC with CPU frames has no output format', () => {
    const cpu = transcodeArgs({ input: 'C:\\V\\a.avi', dir, startSegment: 1, plan: CPU, hasVideo: true });
    assert.equal(after(cpu, '-c:v'), 'libx264');
    assert.ok(!cpu.includes('-forced-idr') && !cpu.includes('-hwaccel'));
    const dl = transcodeArgs({ input: 'C:\\V\\a.mkv', dir, startSegment: 0, plan: { decoder: 'cuda', gpuFrames: false, encoder: 'nvenc' }, hasVideo: true });
    assert.equal(after(dl, '-hwaccel'), 'cuda');
    assert.ok(!dl.includes('-hwaccel_output_format'));
  });

  it('sound-only files: no video options', () => {
    const a = transcodeArgs({ input: 'C:\\V\\a.mkv', dir, startSegment: 0, plan: GPU, hasVideo: false });
    assert.ok(a.includes('-vn'));
    assert.ok(!a.includes('-c:v') && !a.includes('-vf') && !a.includes('-hwaccel') && !a.includes('0:V:0'));
  });

  it('a source path that looks like an option or protocol stays a file path', () => {
    const a = transcodeArgs({ input: '-y', dir, startSegment: 0, plan: CPU, hasVideo: true });
    assert.equal(after(a, '-i'), 'file:-y');
    const b = transcodeArgs({ input: 'http://evil/x', dir, startSegment: 0, plan: CPU, hasVideo: true });
    assert.equal(after(b, '-i'), 'file:http://evil/x');
  });

  it('both output sides are even, also for odd-sized sources (4:2:0 encoders refuse odd sizes)', () => {
    // Evaluate the scale expressions like ffmpeg does (-2 = keep the aspect ratio, rounded to even).
    const size = (iw: number, ih: number): [number, number] => {
      const m = /^w='(.*)':h='(.*)'$/.exec(scaleSize())!;
      const ev = (e: string) =>
        Function('iw', 'ih', 'gte', 'min', 'trunc', 'if_', `return ${e.replaceAll('if(', 'if_(')};`)(
          iw, ih, (a: number, b: number) => a >= b, Math.min, Math.trunc, (c: boolean, a: number, b: number) => (c ? a : b),
        ) as number;
      let w = ev(m[1]!);
      let h = ev(m[2]!);
      if (w === -2) w = Math.round((h * iw) / ih / 2) * 2;
      if (h === -2) h = Math.round((w * ih) / iw / 2) * 2;
      return [w, h];
    };
    assert.deepEqual(size(1279, 720), [1278, 720]);
    assert.deepEqual(size(720, 1279), [720, 1278]);
    assert.deepEqual(size(3840, 2160), [1920, 1080]);
    assert.deepEqual(size(1921, 1081), [1920, 1080]);
    const a = transcodeArgs({ input: 'C:\\V\\a.mkv', dir, startSegment: 0, plan: GPU, hasVideo: true });
    assert.ok(after(a, '-vf')!.includes(`trunc(min(iw,1920)/2)*2`));
  });

  it('keyframes only at the listed boundaries: none past the start of the last segment, no natural ones', () => {
    // 12.4 s at 6 s → 2 listed segments: no keyframe at 12 s (it would split off an unlisted 0.4 s segment).
    assert.equal(keyframeExpr(6, 0, 2), 'expr:if(lt(t,9),gte(t,n_forced*6),0)');
    assert.equal(keyframeExpr(6, 1, 2), 'expr:if(lt(t,3),gte(t,n_forced*6),0)'); // run of the last segment
    assert.equal(keyframeExpr(6, 3, 10), 'expr:if(lt(t,39),gte(t,n_forced*6),0)');
    assert.equal(keyframeExpr(4, 0), 'expr:gte(t,n_forced*4)');
    const nv = transcodeArgs({ input: 'C:\\V\\a.mkv', dir, startSegment: 0, segmentCount: 2, plan: GPU, hasVideo: true });
    assert.equal(after(nv, '-force_key_frames'), 'expr:if(lt(t,9),gte(t,n_forced*6),0)');
    assert.equal(after(nv, '-g'), String(GOP_FRAMES));
    assert.equal(after(nv, '-no-scenecut'), '1');
    const cpu = transcodeArgs({ input: 'C:\\V\\a.mkv', dir, startSegment: 0, segmentCount: 2, plan: CPU, hasVideo: true });
    assert.equal(after(cpu, '-g'), String(GOP_FRAMES));
    assert.equal(after(cpu, '-sc_threshold'), '0');
    assert.ok(!cpu.includes('-no-scenecut'));
  });

  it("'%' in the cache folder is escaped in the segment template", () => {
    assert.equal(segmentTemplate('C:\\data\\100%\\k'), 'C:\\data\\100%%\\k\\seg-%05d.ts');
    assert.equal(segmentPath('C:\\data\\100%\\k', 3), 'C:\\data\\100%\\k\\seg-00003.ts');
  });
});

describe('stderr patterns', () => {
  it('recognize "no NVENC" and CUDA decode fallbacks', () => {
    assert.match('[h264_nvenc @ 0x1] Cannot load nvcuda.dll', NVENC_UNAVAILABLE_RE);
    assert.match('No NVENC capable devices found', NVENC_UNAVAILABLE_RE);
    assert.match('Driver does not support the required nvenc API version. Required: 13.0 Found: 12.1', NVENC_UNAVAILABLE_RE);
    assert.doesNotMatch('Invalid data found when processing input', NVENC_UNAVAILABLE_RE);
    assert.match('[hevc @ 0x] hwaccel initialisation returned error.', CUDA_DECODE_FALLBACK_RE);
    assert.doesNotMatch('frame=  10', CUDA_DECODE_FALLBACK_RE);
  });
});
