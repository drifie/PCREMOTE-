import { rm, stat } from 'node:fs/promises';
import { ApiError } from '../errors.ts';
import type { FfmpegRunner } from './ffmpeg-runner.ts';
import { FFMPEG_DEMUXER, type ImageKind } from './sniff.ts';

/**
 * Converts an uploaded image to a JPEG Claude can read: longest side ≤ 2000 px (never upscaled),
 * base64 ≤ 5 MB, metadata (EXIF/GPS) stripped. HEIC/AVIF (HEVC/AV1 stills) are decoded on the GPU
 * (-hwaccel cuda) first and on the CPU when that fails; the device used is reported.
 * JPEG/PNG/GIF/WebP have no useful GPU decode path in ffmpeg and are decoded on the CPU.
 *
 * HEIF files hold several pictures: iPhone photos store the real image as a grid of 512×512
 * HEVC tiles (ffmpeg ≥ 7.1 exposes it as a "Tile Grid" stream group whose tiles are dependent
 * streams) next to a small thumbnail. ffprobe finds the primary picture (the default group or
 * stream) and ffmpeg decodes exactly that — never a single tile or the thumbnail.
 */

export const MAX_SIDE_PX = 2_000;
/**
 * The API's 5 MB image limit applies to the base64 string (4/3 of the bytes): 3 750 000 raw
 * bytes are 5 000 000 base64 characters, under 5 MiB with a margin.
 */
export const MAX_OUTPUT_BYTES = 3_750_000;
export const CONVERT_TIMEOUT_MS = 30_000;
export const PROBE_TIMEOUT_MS = 10_000;

/** Tries in order until the JPEG fits in MAX_OUTPUT_BYTES. */
const ATTEMPTS: { maxSide: number; q: number }[] = [
  { maxSide: MAX_SIDE_PX, q: 3 },
  { maxSide: 1_600, q: 6 },
  { maxSide: 1_200, q: 10 },
];

const GPU_KINDS: ReadonlySet<ImageKind> = new Set<ImageKind>(['heic', 'avif']);
/** ISO-BMFF containers that can hold several pictures (tiles, thumbnails, aux images). */
const MULTI_PICTURE_KINDS: ReadonlySet<ImageKind> = new Set<ImageKind>(['heic', 'avif']);

export type DecodeDevice = 'gpu' | 'cpu';

/**
 * Which picture ffmpeg decodes: a tile-grid stream group (assembled by ffmpeg), one stream, or
 * 'auto' (ffmpeg's own pick — used when probing failed). Omitted: the first video stream.
 */
export type ImageSource = { group: number } | { stream: number } | 'auto';

export interface ConvertResult {
  bytes: number;
  device: DecodeDevice;
}

export interface ConvertOptions {
  /** Aborting (shutdown) kills the running ffmpeg and rejects with 503 shutting_down. */
  signal?: AbortSignal;
}

export interface ImageConverter {
  toJpeg(input: string, kind: ImageKind, output: string, opts?: ConvertOptions): Promise<ConvertResult>;
}

export interface FfmpegConverterOptions {
  run: FfmpegRunner;
  /** ffprobe, to find the primary picture of HEIC/AVIF files. Without it ffmpeg picks by itself. */
  probe?: FfmpegRunner;
  timeoutMs?: number;
  maxBytes?: number;
  log?: { warn(obj: object, msg: string): void; debug?(obj: object, msg: string): void };
}

const shuttingDown = () => new ApiError(503, 'shutting_down', 'The PC program is shutting down');

export function ffprobeArgs(input: string, kind: ImageKind): string[] {
  return [
    '-hide_banner',
    '-v',
    'error',
    '-protocol_whitelist',
    'file',
    '-f',
    FFMPEG_DEMUXER[kind],
    '-show_entries',
    'stream=index,codec_type,width,height:stream_disposition=default,dependent:stream_group=index,type:stream_group_disposition=default',
    '-of',
    'json',
    input,
  ];
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const flag = (v: unknown, name: string): boolean => isRec(v) && isRec(v.disposition) && v.disposition[name] === 1;

/**
 * The primary picture from ffprobe's JSON: the default tile grid, else the default stream, else
 * any tile grid, else the largest independent video stream. null when nothing usable is listed.
 */
export function pickImageSource(probe: unknown): { group: number } | { stream: number } | null {
  if (!isRec(probe)) return null;
  const groups = (Array.isArray(probe.stream_groups) ? probe.stream_groups : []).filter(
    (g): g is Rec => isRec(g) && g.type === 'Tile Grid' && num(g.index) !== null,
  );
  const streams = (Array.isArray(probe.streams) ? probe.streams : []).filter(
    (s): s is Rec => isRec(s) && s.codec_type === 'video' && num(s.index) !== null && !flag(s, 'dependent'),
  );
  const defaultGroup = groups.find((g) => flag(g, 'default'));
  if (defaultGroup) return { group: num(defaultGroup.index) as number };
  const defaultStream = streams.find((s) => flag(s, 'default'));
  if (defaultStream) return { stream: num(defaultStream.index) as number };
  if (groups.length) return { group: num(groups[0].index) as number };
  const area = (s: Rec) => (num(s.width) ?? 0) * (num(s.height) ?? 0);
  const largest = streams.reduce<Rec | null>((best, s) => (!best || area(s) > area(best) ? s : best), null);
  return largest ? { stream: num(largest.index) as number } : null;
}

export function ffmpegArgs(
  input: string,
  kind: ImageKind,
  output: string,
  o: { maxSide: number; q: number; gpu: boolean; source?: ImageSource },
): string[] {
  const side = Math.max(1, Math.floor(o.maxSide));
  const vf = `scale=w='min(${side},iw)':h='min(${side},ih)':force_original_aspect_ratio=decrease,format=yuvj420p`;
  let pick: string[];
  if (o.source === 'auto') pick = ['-vf', vf];
  else if (o.source && 'group' in o.source) {
    // A tile grid is assembled by a filter graph ffmpeg builds for the group; -vf cannot follow it.
    pick = ['-filter_complex', `[0:g:${o.source.group}]${vf}[img]`, '-map', '[img]'];
  } else pick = ['-map', o.source ? `0:${o.source.stream}` : '0:v:0', '-vf', vf];
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-y',
    ...(o.gpu ? ['-hwaccel', 'cuda'] : []),
    '-protocol_whitelist',
    'file',
    '-f',
    FFMPEG_DEMUXER[kind],
    '-i',
    input,
    ...pick,
    '-frames:v',
    '1',
    '-map_metadata',
    '-1',
    '-c:v',
    'mjpeg',
    '-q:v',
    String(o.q),
    '-f',
    'image2',
    '-update',
    '1',
    output,
  ];
}

export class FfmpegImageConverter implements ImageConverter {
  #run: FfmpegRunner;
  #probe: FfmpegRunner | undefined;
  #timeoutMs: number;
  #maxBytes: number;
  #log: FfmpegConverterOptions['log'];

  constructor(opts: FfmpegConverterOptions) {
    this.#run = opts.run;
    this.#probe = opts.probe;
    this.#timeoutMs = opts.timeoutMs ?? CONVERT_TIMEOUT_MS;
    this.#maxBytes = opts.maxBytes ?? MAX_OUTPUT_BYTES;
    this.#log = opts.log;
  }

  async toJpeg(input: string, kind: ImageKind, output: string, opts: ConvertOptions = {}): Promise<ConvertResult> {
    const { signal } = opts;
    try {
      const source = MULTI_PICTURE_KINDS.has(kind) ? await this.#source(input, kind, signal) : undefined;
      let gpu = GPU_KINDS.has(kind);
      for (const attempt of ATTEMPTS) {
        let r = await this.#once(input, kind, output, { ...attempt, gpu, source }, signal);
        if (r === 'failed' && gpu) {
          this.#log?.warn({ kind }, 'claude: GPU decode of the attachment failed, falling back to the CPU');
          gpu = false;
          r = await this.#once(input, kind, output, { ...attempt, gpu, source }, signal);
        }
        if (r === 'aborted') throw shuttingDown();
        if (r === 'unavailable') throw new ApiError(503, 'converter_unavailable', 'ffmpeg is not available on the PC');
        if (r === 'failed') throw new ApiError(422, 'invalid_image', 'The image could not be read');
        const bytes = (await stat(output)).size;
        if (bytes > 0 && bytes <= this.#maxBytes) {
          this.#log?.debug?.({ kind, device: gpu ? 'gpu' : 'cpu', bytes }, 'claude: attachment converted');
          return { bytes, device: gpu ? 'gpu' : 'cpu' };
        }
      }
      throw new ApiError(413, 'image_too_large', 'The image is too large even after compression');
    } catch (err) {
      await rm(output, { force: true });
      throw err;
    }
  }

  /** The primary picture of a HEIF/AVIF file (see pickImageSource); 'auto' when probing fails. */
  async #source(input: string, kind: ImageKind, signal: AbortSignal | undefined): Promise<ImageSource> {
    if (!this.#probe) return 'auto';
    if (signal?.aborted) throw shuttingDown();
    const r = await this.#probe(ffprobeArgs(input, kind), { timeoutMs: PROBE_TIMEOUT_MS, signal, captureStdout: true });
    if (r.aborted || signal?.aborted) throw shuttingDown();
    if (r.code === 0 && r.stdout) {
      try {
        const picked = pickImageSource(JSON.parse(r.stdout));
        if (picked) return picked;
      } catch {
        // fall through
      }
    }
    this.#log?.warn({ kind, code: r.code, error: r.error, timedOut: r.timedOut }, 'claude: ffprobe could not list the pictures of an attachment');
    return 'auto';
  }

  async #once(
    input: string,
    kind: ImageKind,
    output: string,
    o: { maxSide: number; q: number; gpu: boolean; source?: ImageSource },
    signal: AbortSignal | undefined,
  ): Promise<'ok' | 'failed' | 'unavailable' | 'aborted'> {
    if (signal?.aborted) return 'aborted';
    const r = await this.#run(ffmpegArgs(input, kind, output, o), { timeoutMs: this.#timeoutMs, signal });
    if (r.aborted || signal?.aborted) return 'aborted';
    if (r.code === 0) {
      try {
        return (await stat(output)).size > 0 ? 'ok' : 'failed';
      } catch {
        return 'failed';
      }
    }
    if (r.error) {
      this.#log?.warn({ err: r.error }, 'claude: ffmpeg could not be started');
      return 'unavailable';
    }
    if (r.timedOut) this.#log?.warn({ kind }, 'claude: ffmpeg timed out converting an attachment');
    else this.#log?.debug?.({ kind, code: r.code, stderr: r.stderr.slice(0, 500) }, 'claude: ffmpeg failed');
    return 'failed';
  }
}
