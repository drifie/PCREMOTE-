import { MediaError } from './errors.ts';
import { Limiter, LimiterClosedError } from './limiter.ts';
import { ProcessStartError, type MediaRunner } from './process.ts';

/**
 * What playback needs to know about a video: container, codecs, pixel format, rotation, length.
 * Read with ffprobe over every stream (the gallery index only keeps the first video codec).
 */
export interface PlaybackVideoStream {
  /** ffprobe codec_name, lower case ("h264", "hevc", "vp9" …). */
  codec: string;
  /** Codec tag (FourCC) in lower case, e.g. "avc1", "hvc1", "hev1"; null when the container has none. */
  tag: string | null;
  /** e.g. "yuv420p", "yuv420p10le"; null when unknown. */
  pixFmt: string | null;
  width: number | null;
  height: number | null;
  /** Display rotation in degrees (0, ±90, 180); 0 when none. */
  rotation: number;
}

export interface PlaybackAudioStream {
  codec: string;
  channels: number | null;
}

export interface PlaybackInfo {
  /** ffprobe format_name, e.g. "mov,mp4,m4a,3gp,3g2,mj2" or "matroska,webm". */
  formatName: string | null;
  durationSec: number | null;
  /** First real video stream (attached cover pictures skipped); null for audio-only files. */
  video: PlaybackVideoStream | null;
  /** First audio stream; null when the file has no sound. */
  audio: PlaybackAudioStream | null;
}

export type PlaybackProbeOutcome =
  | { ok: true; info: PlaybackInfo }
  | { ok: false; unavailable: boolean; reason: string };

export const PLAYBACK_PROBE_TIMEOUT_MS = 20_000;

/** ffprobe arguments: every stream + the container. The path goes after `file:` so it is never an option / protocol. */
export function playbackProbeArgs(path: string): string[] {
  return ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', `file:${path}`];
}

interface StreamJson {
  codec_type?: unknown;
  codec_name?: unknown;
  codec_tag_string?: unknown;
  pix_fmt?: unknown;
  width?: unknown;
  height?: unknown;
  channels?: unknown;
  disposition?: { attached_pic?: unknown };
  tags?: Record<string, unknown>;
  side_data_list?: Array<{ rotation?: unknown }>;
}

interface ProbeJson {
  format?: { format_name?: unknown; duration?: unknown };
  streams?: StreamJson[];
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

const positive = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
};

/** "[0][0][0][0]" is ffprobe's way of saying "no tag". */
function tagOf(v: unknown): string | null {
  const t = text(v);
  if (!t || t.startsWith('[')) return null;
  return t.toLowerCase();
}

function rotationOf(s: StreamJson): number {
  const fromSide = Array.isArray(s.side_data_list)
    ? s.side_data_list.map((x) => Number(x?.rotation)).find((r) => Number.isFinite(r))
    : undefined;
  const fromTag = Number(s.tags?.rotate);
  const r = fromSide ?? (Number.isFinite(fromTag) ? fromTag : 0);
  // Normalize to (-180, 180].
  const n = ((Math.round(r) % 360) + 360) % 360;
  return n > 180 ? n - 360 : n;
}

export function parsePlaybackProbe(stdout: string): PlaybackInfo | null {
  let json: ProbeJson;
  try {
    json = JSON.parse(stdout) as ProbeJson;
  } catch {
    return null;
  }
  if (!json || typeof json !== 'object') return null;
  const streams = Array.isArray(json.streams) ? json.streams.filter((s) => s && typeof s === 'object') : [];
  const v = streams.find((s) => s.codec_type === 'video' && text(s.codec_name) && Number(s.disposition?.attached_pic) !== 1);
  const a = streams.find((s) => s.codec_type === 'audio' && text(s.codec_name));
  const duration = positive(json.format?.duration);
  const formatName = text(json.format?.format_name);
  return {
    formatName: formatName?.toLowerCase() ?? null,
    durationSec: duration === null ? null : Math.round(duration * 1000) / 1000,
    video: v
      ? {
          codec: text(v.codec_name)!.toLowerCase(),
          tag: tagOf(v.codec_tag_string),
          pixFmt: text(v.pix_fmt)?.toLowerCase() ?? null,
          width: positive(v.width),
          height: positive(v.height),
          rotation: rotationOf(v),
        }
      : null,
    audio: a ? { codec: text(a.codec_name)!.toLowerCase(), channels: positive(a.channels) } : null,
  };
}

/** Runs ffprobe for playback. Never throws: ffprobe missing / runner stopped → `unavailable`. */
export async function probePlayback(
  runner: MediaRunner,
  ffprobePath: string,
  path: string,
  opts: { timeoutMs?: number } = {},
): Promise<PlaybackProbeOutcome> {
  try {
    const r = await runner.run(ffprobePath, playbackProbeArgs(path), {
      timeoutMs: opts.timeoutMs ?? PLAYBACK_PROBE_TIMEOUT_MS,
      maxOutputBytes: 1024 * 1024,
    });
    if (r.timedOut) return { ok: false, unavailable: false, reason: 'timeout' };
    if (r.exitCode !== 0) return { ok: false, unavailable: false, reason: `exit ${r.exitCode}` };
    const info = parsePlaybackProbe(r.stdout);
    return info ? { ok: true, info } : { ok: false, unavailable: false, reason: 'unreadable output' };
  } catch (err) {
    const unavailable = err instanceof ProcessStartError || (err as Error)?.name === 'RunnerStoppedError';
    return { ok: false, unavailable, reason: (err as Error)?.message ?? 'failed' };
  }
}

export interface PlaybackProberOptions {
  runner: MediaRunner;
  ffprobePath: string;
  timeoutMs?: number;
  /** Results kept in memory (default 256). */
  maxEntries?: number;
  /** How long a failed probe is remembered before trying again (default 30 s). */
  failureTtlMs?: number;
  /** ffprobe runs at once (default 3); the rest wait in line. */
  maxConcurrent?: number;
  /** Probes waiting in line beyond this get 503 busy (default 64). */
  maxPending?: number;
  now?: () => number;
}

/**
 * Probes once per file version (`key` = id + version) and remembers the answer: /play, the playlist
 * and every segment request ask the same question. Concurrent asks share one ffprobe run, and at
 * most `maxConcurrent` ffprobe run at once (a phone prefetching a screen of videos queues up).
 * "ffprobe not available" is never cached (it may be installed / come back).
 */
export class PlaybackProber {
  #opts: PlaybackProberOptions;
  #cache = new Map<string, { outcome: PlaybackProbeOutcome; at: number }>();
  #inflight = new Map<string, Promise<PlaybackProbeOutcome>>();
  #limiter: Limiter;

  constructor(opts: PlaybackProberOptions) {
    this.#opts = opts;
    this.#limiter = new Limiter(opts.maxConcurrent ?? 3);
  }

  get size(): number {
    return this.#cache.size;
  }

  /** ffprobe runs going on now / waiting in line. */
  get active(): number {
    return this.#limiter.active;
  }

  get pending(): number {
    return this.#limiter.pending;
  }

  /** Refuses new probes and drops the queued ones (they answer "unavailable"). */
  stop(): void {
    this.#limiter.close();
  }

  /** Throws MediaError 503 `busy` when too many probes are already waiting. */
  probe(key: string, path: string): Promise<PlaybackProbeOutcome> {
    const now = (this.#opts.now ?? Date.now)();
    const hit = this.#cache.get(key);
    if (hit && (hit.outcome.ok || now - hit.at < (this.#opts.failureTtlMs ?? 30_000))) {
      // Refresh LRU position.
      this.#cache.delete(key);
      this.#cache.set(key, hit);
      return Promise.resolve(hit.outcome);
    }
    let p = this.#inflight.get(key);
    if (!p) {
      if (this.#limiter.pending >= (this.#opts.maxPending ?? 64)) {
        return Promise.reject(new MediaError(503, 'busy', 'Too many videos are being opened at once, try again shortly'));
      }
      p = this.#limiter
        .run(() =>
          probePlayback(this.#opts.runner, this.#opts.ffprobePath, path, {
            ...(this.#opts.timeoutMs !== undefined ? { timeoutMs: this.#opts.timeoutMs } : {}),
          }),
        )
        .catch((err: unknown): PlaybackProbeOutcome => {
          if (err instanceof LimiterClosedError) return { ok: false, unavailable: true, reason: 'stopped' };
          throw err;
        })
        .then((outcome) => {
          if (outcome.ok || !outcome.unavailable) this.#remember(key, outcome);
          return outcome;
        })
        .finally(() => this.#inflight.delete(key));
      this.#inflight.set(key, p);
    }
    return p;
  }

  #remember(key: string, outcome: PlaybackProbeOutcome): void {
    this.#cache.delete(key);
    this.#cache.set(key, { outcome, at: (this.#opts.now ?? Date.now)() });
    const max = this.#opts.maxEntries ?? 256;
    while (this.#cache.size > max) {
      const oldest = this.#cache.keys().next().value as string;
      this.#cache.delete(oldest);
    }
  }
}
