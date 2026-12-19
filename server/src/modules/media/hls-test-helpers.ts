import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { segmentName } from './hls-playlist.ts';
import type { RunnerCall } from './test-helpers.ts';

/** Test-only helpers for Video playback. Nothing here starts a real process. */

/** ffprobe -show_format -show_streams JSON with the given streams. */
export function streamsJson(
  streams: Array<Record<string, unknown>>,
  format: Record<string, unknown> = { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '12.5' },
): string {
  return JSON.stringify({ streams, format });
}

export const H264 = { codec_type: 'video', codec_name: 'h264', codec_tag_string: 'avc1', pix_fmt: 'yuv420p', width: 1920, height: 1080 };
export const AAC = { codec_type: 'audio', codec_name: 'aac', codec_tag_string: 'mp4a', channels: 2 };
export const HEVC_MKV = { codec_type: 'video', codec_name: 'hevc', codec_tag_string: '[0][0][0][0]', pix_fmt: 'yuv420p10le', width: 3840, height: 2160 };
export const AC3 = { codec_type: 'audio', codec_name: 'ac3', channels: 6 };

/** What an ffmpeg HLS call (built by transcodeArgs) asked for. */
export interface HlsCall {
  start: number;
  dir: string;
  encoder: 'nvenc' | 'cpu';
  decoder: 'cuda' | 'cpu';
  signal: AbortSignal | undefined;
}

export function isHlsCall(call: RunnerCall): boolean {
  return call.args.includes('-hls_segment_filename');
}

export function hlsCall(call: RunnerCall): HlsCall {
  const a = call.args;
  const template = a[a.indexOf('-hls_segment_filename') + 1]!;
  return {
    start: Number(a[a.indexOf('-start_number') + 1]),
    dir: dirname(template).replaceAll('%%', '%'),
    encoder: a.includes('h264_nvenc') ? 'nvenc' : 'cpu',
    decoder: a.includes('-hwaccel') ? 'cuda' : 'cpu',
    signal: call.opts.signal,
  };
}

export const FAKE_TS = Buffer.from('G-fake-mpeg-ts-segment');

/** Writes segments [from, to) like ffmpeg would. */
export async function writeSegments(dir: string, from: number, to: number): Promise<void> {
  for (let i = from; i < to; i++) await writeFile(join(dir, segmentName(i)), FAKE_TS);
}

/** Resolves when the run's signal aborts (a fake ffmpeg that runs until killed). */
export function untilAborted(signal: AbortSignal | undefined): Promise<{ exitCode: null }> {
  return new Promise((resolve) => {
    if (!signal) return; // never ends
    if (signal.aborted) resolve({ exitCode: null });
    else signal.addEventListener('abort', () => resolve({ exitCode: null }), { once: true });
  });
}
