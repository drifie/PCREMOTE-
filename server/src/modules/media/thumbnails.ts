import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rename as fsRename, stat, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { MediaError } from './errors.ts';
import { literalInputArgs } from './extensions.ts';
import { Limiter, LimiterClosedError } from './limiter.ts';
import { ProcessStartError, RunnerStoppedError, type MediaRunner, type RunResult } from './process.ts';
import type { DecodeDevice, MediaRecord } from './types.ts';

export const THUMB_SIZES = [256, 512] as const;
export type ThumbSize = (typeof THUMB_SIZES)[number];

export interface ThumbResult {
  /** The JPEG in the cache folder. */
  file: string;
  /** Changes whenever the source file changes (size / mtime). */
  etag: string;
  /** Served from the cache without running ffmpeg. */
  cached: boolean;
  /** Decoder used when the thumbnail was made now; null for cache hits. */
  device: DecodeDevice | null;
}

export interface ThumbnailServiceOptions {
  /** Cache folder inside the data dir. */
  cacheDir: string;
  ffmpegPath: string;
  runner: MediaRunner;
  log: FastifyBaseLogger;
  /** ffmpeg processes at once (blueprint: 2). */
  maxConcurrent?: number;
  /** Queued requests beyond this get 503 busy. */
  maxPending?: number;
  timeoutMs?: number;
  /** Injectable rename (tests: simulate a file briefly locked by antivirus / the indexer). */
  rename?: (from: string, to: string) => Promise<void>;
  /** Waits between rename retries (default 20, 50, 100, 200, 400 ms). */
  renameBackoffMs?: readonly number[];
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const RETRYABLE_RENAME = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Codecs NVDEC (RTX 40 series) decodes. For anything else (ProRes, DNxHD, many AVI/MKV codecs)
 * `-hwaccel cuda` makes ffmpeg decode on the CPU *silently* — exit 0, nothing on stderr — so the
 * device can't be read from ffmpeg's output and has to be decided from the codec up front.
 */
export const NVDEC_CODECS: ReadonlySet<string> = new Set([
  'h264', 'hevc', 'av1', 'vp9', 'vp8', 'mpeg1video', 'mpeg2video', 'mpeg4', 'vc1', 'mjpeg',
]);

/** True when the GPU can decode this codec. Unknown (null / missing) → false: the CPU is used and reported. */
export function nvdecDecodes(codec: string | null | undefined): boolean {
  return typeof codec === 'string' && NVDEC_CODECS.has(codec.toLowerCase());
}

const FILE_RE = /^([0-9a-f]{32})-(\d+)-([0-9a-f]{10})\.jpg$/;
const TMP_RE = /\.tmp$/;
/**
 * ffmpeg prints these when a codec NVDEC knows can't be decoded on this GPU (e.g. H.264 4:2:2 /
 * 4:4:4) and it fell back to the CPU. Checked in addition to the codec list.
 */
const CUDA_FALLBACK_RE =
  /hwaccel initiali[sz]ation returned error|Failed setup for format cuda|Device creation failed|Cannot load (?:nv)?cuda|No device available for decoder|CUDA_ERROR_/i;

/** Short version tag of a source file: a changed size or mtime means a new thumbnail. */
export function fileVersion(r: Pick<MediaRecord, 'size' | 'mtimeMs'>): string {
  return createHash('sha256').update(`${r.size}:${r.mtimeMs}`).digest('hex').slice(0, 10);
}

/** Where in a video to grab the frame: ~1 s in (past fade-ins), earlier for very short clips. */
export function videoSeekSec(durationSec: number | null): number {
  if (durationSec === null) return 1;
  if (durationSec < 0.2) return 0;
  return Math.min(1, Math.round(durationSec * 250) / 1000);
}

/**
 * ffmpeg arguments for one thumbnail. Input and output go through the `file:` protocol so a path is
 * never read as an option or another protocol. Videos decode with `-hwaccel cuda` when `hw` is set;
 * `0:V:0` skips attached cover pictures. Photos use ffmpeg's default stream choice (HEIC tile grids);
 * a photo path containing '%' is read literally, not as an image-sequence pattern (literalInputArgs).
 */
export function thumbArgs(
  input: string,
  output: string,
  opts: { size: number; video: boolean; hw: boolean; seekSec: number },
): string[] {
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'];
  if (opts.video && opts.hw) args.push('-hwaccel', 'cuda');
  if (opts.video && opts.seekSec > 0) args.push('-ss', opts.seekSec.toFixed(3));
  if (!opts.video) args.push(...literalInputArgs(input));
  args.push('-i', `file:${input}`);
  if (opts.video) args.push('-map', '0:V:0');
  args.push(
    '-frames:v', '1', '-an', '-sn', '-dn',
    '-vf', `scale=w=${opts.size}:h=${opts.size}:force_original_aspect_ratio=decrease:out_range=full,format=yuvj420p`,
    '-c:v', 'mjpeg', '-q:v', '4', '-f', 'image2', '-update', '1',
    `file:${output}`,
  );
  return args;
}

async function nonEmpty(file: string): Promise<boolean> {
  try {
    return (await stat(file)).size > 0;
  } catch {
    return false;
  }
}

async function removeQuietly(file: string): Promise<void> {
  await unlink(file).catch(() => undefined);
}

/**
 * Makes and caches JPEG thumbnails with ffmpeg. Max `maxConcurrent` ffmpeg at once; the same
 * thumbnail requested twice at the same time is made once. Videos whose codec NVDEC decodes go to
 * the GPU first (CUDA); other / unknown codecs, CUDA failures and ffmpeg's own reported fallbacks use
 * the CPU — every CPU fallback is logged and the device actually used is returned.
 */
export class ThumbnailService {
  #opts: Required<Omit<ThumbnailServiceOptions, 'log' | 'runner'>> & Pick<ThumbnailServiceOptions, 'log' | 'runner'>;
  #limiter: Limiter;
  #inflight = new Map<string, Promise<ThumbResult>>();
  #dirReady: Promise<unknown> | null = null;

  constructor(opts: ThumbnailServiceOptions) {
    this.#opts = {
      maxConcurrent: 2,
      maxPending: 500,
      timeoutMs: 30_000,
      rename: fsRename,
      renameBackoffMs: [20, 50, 100, 200, 400],
      ...opts,
    };
    this.#limiter = new Limiter(this.#opts.maxConcurrent);
  }

  get active(): number {
    return this.#limiter.active;
  }

  /** Thumbnails waiting for an ffmpeg slot. */
  get pending(): number {
    return this.#limiter.pending;
  }

  fileFor(record: MediaRecord, size: ThumbSize): { file: string; etag: string } {
    const version = fileVersion(record);
    const name = `${record.id}-${size}-${version}`;
    return { file: join(this.#opts.cacheDir, `${name}.jpg`), etag: `"${name}"` };
  }

  async get(record: MediaRecord, size: ThumbSize): Promise<ThumbResult> {
    const { file, etag } = this.fileFor(record, size);
    if (await nonEmpty(file)) return { file, etag, cached: true, device: null };
    let p = this.#inflight.get(file);
    if (!p) {
      if (this.#limiter.pending >= this.#opts.maxPending) {
        throw new MediaError(503, 'busy', 'Too many thumbnails queued, try again shortly');
      }
      p = this.#limiter
        .run(() => this.#make(record, size, file, etag))
        .catch((err: unknown) => {
          if (err instanceof LimiterClosedError) throw new MediaError(503, 'stopped', 'Media section is stopping');
          throw err;
        })
        .finally(() => this.#inflight.delete(file));
      this.#inflight.set(file, p);
    }
    return p;
  }

  async #make(record: MediaRecord, size: ThumbSize, file: string, etag: string): Promise<ThumbResult> {
    // Another request may have finished it while this one was queued.
    if (await nonEmpty(file)) return { file, etag, cached: true, device: null };
    this.#dirReady ??= mkdir(this.#opts.cacheDir, { recursive: true }).catch((err: unknown) => {
      this.#dirReady = null;
      throw err;
    });
    await this.#dirReady;
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      const device = record.type === 'video' ? await this.#renderVideo(record, size, tmp) : await this.#renderPhoto(record, size, tmp);
      await this.#publish(tmp, file);
      return { file, etag, cached: false, device };
    } finally {
      await removeQuietly(tmp);
    }
  }

  /**
   * Moves the finished temp JPEG into place. On Windows antivirus / the search indexer often holds a
   * freshly written file for a moment (EPERM / EBUSY / EACCES): retried with a short backoff. If the
   * target exists afterwards (a concurrent run made it), that counts as success.
   */
  async #publish(tmp: string, file: string): Promise<void> {
    const waits = this.#opts.renameBackoffMs;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.#opts.rename(tmp, file);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? '';
        if (RETRYABLE_RENAME.has(code) && attempt < waits.length) {
          await sleep(waits[attempt]!);
          continue;
        }
        if (await nonEmpty(file)) return;
        throw err;
      }
    }
  }

  async #ffmpeg(args: string[]): Promise<RunResult> {
    try {
      return await this.#opts.runner.run(this.#opts.ffmpegPath, args, {
        timeoutMs: this.#opts.timeoutMs,
        maxOutputBytes: 64 * 1024,
      });
    } catch (err) {
      if (err instanceof RunnerStoppedError) throw new MediaError(503, 'stopped', 'Media section is stopping');
      if (err instanceof ProcessStartError) {
        this.#opts.log.error({ code: err.code }, 'media: ffmpeg could not be started');
        throw new MediaError(503, 'ffmpeg_unavailable', 'ffmpeg is not available on the PC');
      }
      throw err;
    }
  }

  #failed(record: MediaRecord, r: RunResult): MediaError {
    if (r.timedOut) return new MediaError(504, 'thumbnail_timeout', 'Making the thumbnail took too long');
    this.#opts.log.warn(
      { id: record.id, exitCode: r.exitCode, stderr: r.stderr.slice(-500) },
      'media: thumbnail failed',
    );
    return new MediaError(422, 'thumbnail_failed', 'Could not make a thumbnail for this file');
  }

  async #renderPhoto(record: MediaRecord, size: ThumbSize, out: string): Promise<DecodeDevice> {
    // Still images (JPEG/PNG/WebP/GIF/HEIC) have no NVDEC path in ffmpeg's CLI: decoded on the CPU.
    const r = await this.#ffmpeg(thumbArgs(record.path, out, { size, video: false, hw: false, seekSec: 0 }));
    if (r.exitCode === 0 && !r.timedOut && (await nonEmpty(out))) return 'cpu';
    throw this.#failed(record, r);
  }

  async #renderVideo(record: MediaRecord, size: ThumbSize, out: string): Promise<DecodeDevice> {
    const seek = videoSeekSec(record.durationSec);
    const seeks = seek > 0 ? [seek, 0] : [0];
    const gpu = nvdecDecodes(record.codec);
    if (!gpu) {
      this.#opts.log.info(
        { id: record.id, ext: record.ext, codec: record.codec ?? null },
        record.codec ? 'media: NVDEC cannot decode this codec, video thumbnail decoded on the CPU' : 'media: video codec unknown, thumbnail decoded on the CPU',
      );
    }
    let last: RunResult | null = null;
    for (const hw of gpu ? [true, false] : [false]) {
      let deviceFailed = false;
      for (const seekSec of seeks) {
        const r = await this.#ffmpeg(thumbArgs(record.path, out, { size, video: true, hw, seekSec }));
        last = r;
        if (r.timedOut) throw this.#failed(record, r);
        if (r.exitCode !== 0) {
          deviceFailed = true;
          break;
        }
        if (await nonEmpty(out)) {
          if (!hw) return 'cpu';
          if (CUDA_FALLBACK_RE.test(r.stderr)) {
            this.#opts.log.warn({ id: record.id, ext: record.ext }, 'media: CUDA could not decode this video, ffmpeg used the CPU');
            return 'cpu';
          }
          return 'cuda';
        }
        // Exit 0 but no frame: the seek point is past the end — try the start.
      }
      if (!deviceFailed) break; // decoded fine but the file has no frame at all: the CPU won't do better
      if (hw) {
        this.#opts.log.warn(
          { id: record.id, ext: record.ext, stderr: last?.stderr.slice(-300) },
          'media: CUDA thumbnail decode failed, falling back to CPU',
        );
      }
    }
    throw this.#failed(record, last!);
  }

  /** Deletes cached thumbnails of removed / changed files and leftover temp files. Never throws. */
  async prune(current: ReadonlyMap<string, Pick<MediaRecord, 'size' | 'mtimeMs'>>): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.#opts.cacheDir);
    } catch {
      return 0;
    }
    let removed = 0;
    const inflight = [...this.#inflight.keys()].map((f) => `${basename(f)}.`);
    for (const name of names) {
      const full = join(this.#opts.cacheDir, name);
      if (TMP_RE.test(name)) {
        if (inflight.some((prefix) => name.startsWith(prefix))) continue;
        await removeQuietly(full);
        removed++;
        continue;
      }
      const m = FILE_RE.exec(name);
      if (!m) continue;
      const rec = current.get(m[1]!);
      if (rec && fileVersion(rec) === m[3]) continue;
      await removeQuietly(full);
      removed++;
    }
    return removed;
  }

  /** Rejects queued work. Running ffmpeg processes are killed by the runner's stop(). */
  stop(): void {
    this.#limiter.close();
  }
}
