import type { PlaybackInfo } from './playback-probe.ts';

/**
 * Can the iPhone play this file as it is?
 *
 * AVPlayer plays MP4 / MOV / M4V holding H.264 (8-bit 4:2:0) or HEVC (8/10-bit 4:2:0, tagged
 * `hvc1` — the same stream tagged `hev1` is refused) with AAC sound (or none). Those are streamed
 * byte-for-byte with Range; everything else is converted to HLS by ffmpeg.
 */

export type PlaybackMode = 'direct' | 'hls';

/** Why a mode was picked (returned to the phone, also handy in logs). */
export type PlaybackReason =
  | 'native'
  /** ffprobe could not read the file / is missing — a native container is still tried as-is. */
  | 'probe_failed'
  | 'container_not_supported'
  | 'video_codec_not_supported'
  | 'video_format_not_supported'
  | 'hevc_tag_not_supported'
  | 'audio_codec_not_supported';

export interface PlaybackDecision {
  mode: PlaybackMode;
  reason: PlaybackReason;
}

/** Extensions whose container AVPlayer opens. */
export const NATIVE_CONTAINERS: ReadonlySet<string> = new Set(['mp4', 'mov', 'm4v']);

/** Pixel formats AVPlayer decodes per codec (null pix_fmt = unknown = accepted). */
const NATIVE_PIX_FMTS: Readonly<Record<string, ReadonlySet<string>>> = {
  h264: new Set(['yuv420p', 'yuvj420p']),
  hevc: new Set(['yuv420p', 'yuvj420p', 'yuv420p10le']),
};

/** HEVC tags AVPlayer accepts. */
const NATIVE_HEVC_TAGS: ReadonlySet<string> = new Set(['hvc1']);

export const NATIVE_AUDIO_CODECS: ReadonlySet<string> = new Set(['aac']);

/** True when ffprobe's format_name is the ISO-BMFF / QuickTime family (a ".mp4" that is really MKV isn't). */
function isMp4Family(formatName: string | null): boolean {
  if (formatName === null) return true;
  return formatName.split(',').some((n) => n === 'mov' || n === 'mp4' || n === 'm4a');
}

export function decidePlayback(ext: string, info: PlaybackInfo | null): PlaybackDecision {
  if (!NATIVE_CONTAINERS.has(ext.toLowerCase())) return { mode: 'hls', reason: 'container_not_supported' };
  if (!info) return { mode: 'direct', reason: 'probe_failed' };
  if (!isMp4Family(info.formatName)) return { mode: 'hls', reason: 'container_not_supported' };

  const v = info.video;
  if (v) {
    const fmts = NATIVE_PIX_FMTS[v.codec];
    if (!fmts) return { mode: 'hls', reason: 'video_codec_not_supported' };
    if (v.pixFmt !== null && !fmts.has(v.pixFmt)) return { mode: 'hls', reason: 'video_format_not_supported' };
    if (v.codec === 'hevc' && v.tag !== null && !NATIVE_HEVC_TAGS.has(v.tag)) {
      return { mode: 'hls', reason: 'hevc_tag_not_supported' };
    }
  }
  const a = info.audio;
  if (a && !NATIVE_AUDIO_CODECS.has(a.codec)) return { mode: 'hls', reason: 'audio_codec_not_supported' };
  return { mode: 'direct', reason: 'native' };
}
