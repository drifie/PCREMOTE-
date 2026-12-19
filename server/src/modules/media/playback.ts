import { MediaError } from './errors.ts';
import { planDevice, type TranscodePlan } from './hls-args.ts';
import { hlsKey } from './hls-cache.ts';
import {
  MAX_HLS_DURATION_SEC,
  minTailFor,
  PLAYLIST_CONTENT_TYPE,
  PLAYLIST_NAME,
  SEGMENT_SEC,
  segmentCount,
} from './hls-playlist.ts';
import type { HlsTranscoder, TranscodeSource } from './hls-transcoder.ts';
import { decidePlayback, type PlaybackDecision, type PlaybackMode, type PlaybackReason } from './playback-decision.ts';
import type { PlaybackInfo, PlaybackProber } from './playback-probe.ts';
import { contentTypeOf } from './extensions.ts';
import { fileVersion } from './thumbnails.ts';
import type { MediaRecord } from './types.ts';

/** A video ready to be played: how (direct / HLS) and what the phone needs to know. */
export interface PreparedVideo {
  record: MediaRecord;
  /** File version (size + mtime hash) — part of the HLS URLs. */
  version: string;
  key: string;
  decision: PlaybackDecision;
  /** null when ffprobe could not read the file (a native container is then streamed as-is). */
  info: PlaybackInfo | null;
}

/** GET /items/:id/play?info=true — what the phone plays and how the PC makes it. */
export interface PlaybackDescriptor {
  id: string;
  mode: PlaybackMode;
  reason: PlaybackReason;
  /** What to hand to AVPlayer: the file itself (direct) or the HLS playlist. */
  url: string;
  contentType: string;
  durationSec: number | null;
  /** Where the conversion runs: "gpu" (NVENC) or "cpu"; null when the file is streamed as-is. */
  device: 'gpu' | 'cpu' | null;
  transcode: {
    decoder: 'cuda' | 'cpu';
    encoder: 'nvenc' | 'cpu';
    segmentSec: number;
    segmentCount: number;
  } | null;
  video: { codec: string; width: number | null; height: number | null } | null;
  audio: { codec: string } | null;
}

export interface PlaybackServiceOptions {
  prober: PlaybackProber;
  transcoder: HlsTranscoder;
  segmentSec?: number;
}

export class PlaybackService {
  readonly prober: PlaybackProber;
  readonly transcoder: HlsTranscoder;
  readonly segmentSec: number;

  constructor(o: PlaybackServiceOptions) {
    this.prober = o.prober;
    this.transcoder = o.transcoder;
    this.segmentSec = o.segmentSec ?? SEGMENT_SEC;
  }

  /** Probes (cached per file version) and decides direct vs HLS. `record` must be freshly resolved. */
  async prepare(record: MediaRecord): Promise<PreparedVideo> {
    if (record.type !== 'video') throw new MediaError(400, 'not_a_video', 'This item is not a video');
    const version = fileVersion(record);
    const key = hlsKey(record.id, version);
    const outcome = await this.prober.probe(key, record.path);
    const info = outcome.ok ? outcome.info : null;
    const decision = decidePlayback(record.ext, info);
    if (!outcome.ok && decision.mode === 'hls') throw probeError(outcome.unavailable);
    return { record, version, key, decision, info };
  }

  /** The conversion source of a prepared video (also for native files: the phone may ask for HLS). */
  hlsSource(v: PreparedVideo): TranscodeSource {
    if (!v.info) throw probeError(false);
    const durationSec = v.info.durationSec ?? v.record.durationSec;
    if (durationSec === null || !(durationSec > 0)) {
      throw new MediaError(422, 'unknown_duration', 'The length of this video is unknown, it cannot be converted');
    }
    if (durationSec > MAX_HLS_DURATION_SEC) {
      throw new MediaError(422, 'video_too_long', 'This video is too long to convert');
    }
    // Sound-only: ffmpeg writes the short tail as its own segment, so the playlist lists it.
    const minTailSec = minTailFor(v.info.video !== null);
    return {
      key: v.key,
      path: v.record.path,
      info: v.info,
      durationSec,
      minTailSec,
      segmentCount: segmentCount(durationSec, this.segmentSec, minTailSec),
    };
  }

  describe(v: PreparedVideo, urls: { play: string; playlist: string }, plan: TranscodePlan | null): PlaybackDescriptor {
    const info = v.info;
    const base = {
      id: v.record.id,
      mode: v.decision.mode,
      reason: v.decision.reason,
      durationSec: info?.durationSec ?? v.record.durationSec,
      video: info?.video ? { codec: info.video.codec, width: info.video.width, height: info.video.height } : null,
      audio: info?.audio ? { codec: info.audio.codec } : null,
    };
    if (v.decision.mode === 'direct') {
      return { ...base, url: urls.play, contentType: contentTypeOf(v.record.ext), device: null, transcode: null };
    }
    const src = this.hlsSource(v);
    const used = plan ?? this.transcoder.plansFor(src)[0] ?? null;
    return {
      ...base,
      durationSec: src.durationSec,
      url: urls.playlist,
      contentType: PLAYLIST_CONTENT_TYPE,
      device: used ? planDevice(used) : null,
      transcode: used
        ? { decoder: used.decoder, encoder: used.encoder, segmentSec: this.segmentSec, segmentCount: src.segmentCount }
        : null,
    };
  }
}

/** URLs of one video under the section's base path ("/api/media"). */
export function playbackUrls(base: string, id: string, version: string): { play: string; playlist: string; hlsDir: string } {
  const hlsDir = `${base}/items/${id}/hls/${version}`;
  return { play: `${base}/items/${id}/play`, playlist: `${hlsDir}/${PLAYLIST_NAME}`, hlsDir };
}

function probeError(unavailable: boolean): MediaError {
  return unavailable
    ? new MediaError(503, 'ffprobe_unavailable', 'ffprobe is not available on the PC')
    : new MediaError(422, 'video_unreadable', 'This video file could not be read');
}
