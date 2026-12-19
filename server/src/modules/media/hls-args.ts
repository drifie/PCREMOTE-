import { join } from 'node:path';
import { segmentName, SEGMENT_SEC } from './hls-playlist.ts';
import type { PlaybackInfo } from './playback-probe.ts';
import { nvdecDecodes } from './thumbnails.ts';

/**
 * How one HLS conversion runs. GPU first:
 *   1. NVDEC decode + NVENC encode — for codecs NVDEC decodes. Frames stay on the GPU (scale_cuda)
 *      unless the video is rotated (autorotate needs CPU frames, so they are copied back for that).
 *   2. CPU decode + NVENC encode — codecs NVDEC can't decode, or plan 1 failed for this file.
 *   3. CPU decode + libx264 — no usable NVENC.
 * Each failure moves to the next plan (hls-transcoder.ts); the plan used is reported to the phone.
 */
export interface TranscodePlan {
  /** Who decodes the source. */
  decoder: 'cuda' | 'cpu';
  /** Decoded frames stay in GPU memory (scale_cuda) instead of being copied to the CPU. */
  gpuFrames: boolean;
  /** Who encodes H.264: NVENC on the GPU or libx264 on the CPU. */
  encoder: 'nvenc' | 'cpu';
}

/** The plans to try for a video, best first. */
export function planChain(info: Pick<PlaybackInfo, 'video'>, opts: { nvenc: boolean }): TranscodePlan[] {
  const v = info.video;
  if (!v) return [{ decoder: 'cpu', gpuFrames: false, encoder: 'cpu' }]; // sound only: AAC on the CPU
  const plans: TranscodePlan[] = [];
  if (opts.nvenc) {
    if (nvdecDecodes(v.codec)) plans.push({ decoder: 'cuda', gpuFrames: v.rotation === 0, encoder: 'nvenc' });
    plans.push({ decoder: 'cpu', gpuFrames: false, encoder: 'nvenc' });
  }
  plans.push({ decoder: 'cpu', gpuFrames: false, encoder: 'cpu' });
  return plans;
}

/** "gpu" when the GPU did the heavy lifting (NVENC encode), else "cpu". */
export function planDevice(plan: TranscodePlan): 'gpu' | 'cpu' {
  return plan.encoder === 'nvenc' ? 'gpu' : 'cpu';
}

/** Longest side of the converted video (bandwidth over Tailscale; the phone screen is smaller anyway). */
export const MAX_LONG_SIDE = 1920;

/**
 * Scale so the longer side is at most MAX_LONG_SIDE, keeping the aspect ratio. Both sides come out
 * even (4:2:0 encoders refuse odd sizes): the bounded side is rounded down to even, the other is -2.
 */
export function scaleSize(): string {
  const m = MAX_LONG_SIDE;
  const bounded = (side: 'iw' | 'ih') => `trunc(min(${side},${m})/2)*2`;
  return `w='if(gte(iw,ih),${bounded('iw')},-2)':h='if(gte(iw,ih),-2,${bounded('ih')})'`;
}

/**
 * GOP length in frames: longer than any segment at any real frame rate (41 s at 240 fps), so the
 * only keyframes are the forced ones at the segment boundaries. A natural keyframe in the last
 * segment would make ffmpeg split off an extra segment the playlist doesn't list.
 */
export const GOP_FRAMES = 9999;

/**
 * `-force_key_frames` expression: a keyframe every `seg` seconds of this run, up to the start of
 * the video's last listed segment (that one takes the short tail too, see hls-playlist.ts).
 */
export function keyframeExpr(seg: number, startSegment: number, segmentCount?: number): string {
  const every = `gte(t,n_forced*${seg})`;
  if (segmentCount === undefined) return `expr:${every}`;
  // Run-relative time of the last boundary, plus half a segment of slack for frame timing.
  const limit = Math.max(0, segmentCount - 1 - startSegment) * seg + seg / 2;
  return `expr:if(lt(t,${limit}),${every},0)`;
}

export interface TranscodeArgsOptions {
  input: string;
  /** Cache folder of this video version (in the data dir). */
  dir: string;
  /** First segment this run makes; ffmpeg seeks to startSegment × segmentSec. */
  startSegment: number;
  /** Segments in the video's playlist: no keyframe is forced past the start of the last one. */
  segmentCount?: number;
  plan: TranscodePlan;
  /** The source has a video stream (false → sound-only HLS). */
  hasVideo: boolean;
  segmentSec?: number;
}

/** Name of ffmpeg's own playlist for a run (ignored by us; the served playlist is built from the duration). */
export function jobPlaylistName(startSegment: number): string {
  return `ffmpeg-${startSegment}.m3u8`;
}

/** ffmpeg's segment template: the folder part must not contain printf patterns. */
export function segmentTemplate(dir: string): string {
  return join(dir.replaceAll('%', '%%'), 'seg-%05d.ts');
}

/**
 * ffmpeg arguments for one HLS run. The source goes through `file:` (never read as an option or a
 * protocol). Keyframes are forced (as IDR frames) every segmentSec — and only there (long GOP, no
 * scene-cut keyframes) — so segments split exactly where the playlist says; `-output_ts_offset` keeps timestamps on the video's timeline when starting mid-way.
 * Segments are written as .tmp and renamed when complete (`temp_file`), so a segment file that
 * exists is always whole.
 */
export function transcodeArgs(o: TranscodeArgsOptions): string[] {
  const seg = o.segmentSec ?? SEGMENT_SEC;
  const start = o.startSegment * seg;
  const { plan } = o;
  const args = ['-nostdin', '-hide_banner', '-nostats', '-loglevel', 'warning', '-y'];
  if (o.hasVideo && plan.decoder === 'cuda') {
    args.push('-hwaccel', 'cuda');
    if (plan.gpuFrames) args.push('-hwaccel_output_format', 'cuda');
  }
  if (start > 0) args.push('-ss', start.toFixed(3));
  args.push('-i', `file:${o.input}`);

  if (o.hasVideo) {
    args.push('-map', '0:V:0');
  } else {
    args.push('-vn');
  }
  args.push('-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1');

  if (o.hasVideo) {
    const keyframes = keyframeExpr(seg, o.startSegment, o.segmentCount);
    if (plan.gpuFrames) {
      args.push('-vf', `scale_cuda=${scaleSize()}:format=yuv420p`);
    } else {
      args.push('-vf', `scale=${scaleSize()},format=yuv420p`);
    }
    if (plan.encoder === 'nvenc') {
      args.push(
        '-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', '23',
        '-b:v', '8M', '-maxrate', '10M', '-bufsize', '16M', '-profile:v', 'high',
        '-g', String(GOP_FRAMES), '-no-scenecut', '1',
        '-forced-idr', '1', '-force_key_frames', keyframes,
      );
    } else {
      args.push(
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
        '-maxrate', '10M', '-bufsize', '16M', '-profile:v', 'high',
        '-g', String(GOP_FRAMES), '-sc_threshold', '0',
        '-force_key_frames', keyframes,
      );
    }
  }
  args.push('-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000');
  if (start > 0) args.push('-output_ts_offset', start.toFixed(3));
  args.push(
    '-f', 'hls',
    '-hls_time', String(seg),
    '-hls_list_size', '0',
    '-hls_segment_type', 'mpegts',
    '-hls_flags', 'temp_file+independent_segments',
    '-start_number', String(o.startSegment),
    '-hls_segment_filename', segmentTemplate(o.dir),
    join(o.dir, jobPlaylistName(o.startSegment)),
  );
  return args;
}

/** The file a run writes segment `index` to. */
export function segmentPath(dir: string, index: number): string {
  return join(dir, segmentName(index));
}

/**
 * ffmpeg stderr when NVENC can't be used on this PC at all (no NVIDIA GPU / driver too old / CUDA
 * missing): skip the NVENC plans for a while instead of failing every video first.
 */
export const NVENC_UNAVAILABLE_RE =
  /No NVENC capable devices found|Cannot load (?:nvcuda\.dll|nvEncodeAPI64\.dll|libnvidia-encode|libcuda)|Driver does not support the required nvenc API version|The minimum required Nvidia driver for nvenc|Could not dynamically load CUDA/i;

/** ffmpeg stderr when `-hwaccel cuda` quietly fell back to CPU decoding. */
export const CUDA_DECODE_FALLBACK_RE =
  /hwaccel initiali[sz]ation returned error|Failed setup for format cuda|No device available for decoder|Device creation failed/i;
