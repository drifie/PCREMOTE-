import type { FastifyBaseLogger } from 'fastify';
import { MediaError } from './errors.ts';
import {
  CUDA_DECODE_FALLBACK_RE,
  NVENC_UNAVAILABLE_RE,
  planChain,
  transcodeArgs,
  type TranscodePlan,
} from './hls-args.ts';
import { keyIsCurrent, type HlsCache } from './hls-cache.ts';
import { SEGMENT_SEC } from './hls-playlist.ts';
import type { PlaybackInfo } from './playback-probe.ts';
import { ProcessStartError, RunnerStoppedError, type MediaRunner } from './process.ts';
import type { MediaRecord } from './types.ts';

/** One video version to convert. */
export interface TranscodeSource {
  /** Cache key "<id>-<version>" (hls-cache.ts). */
  key: string;
  /** Absolute path of the (already confinement-checked) source file. */
  path: string;
  info: Pick<PlaybackInfo, 'video' | 'audio'>;
  durationSec: number;
  /** Shortest last segment listed (hls-playlist.ts minTailFor): the playlist and the runs agree on it. */
  minTailSec: number;
  segmentCount: number;
}

export interface SegmentResult {
  file: string;
  /** Plan of the run that made this video's segments (null when unknown, e.g. made before a restart). */
  plan: TranscodePlan | null;
}

export interface HlsTranscoderOptions {
  cache: HlsCache;
  runner: MediaRunner;
  ffmpegPath: string;
  log: FastifyBaseLogger;
  segmentSec?: number;
  /** ffmpeg conversions at once (default 2); one more evicts the least recently watched. */
  maxJobs?: number;
  /** A conversion nobody asked anything of for this long is killed (default 60 s). */
  idleMs?: number;
  /** How long a segment request waits for ffmpeg (default 45 s). */
  segmentWaitMs?: number;
  /** How often a waiting request looks for its segment (default 150 ms). */
  pollMs?: number;
  /** A request this many segments past a run's progress waits for it instead of starting a new run (default 4). */
  lookahead?: number;
  /** How long a video whose every plan failed answers 422 at once (default 30 s). */
  failureTtlMs?: number;
  /** After "no NVENC on this PC", the GPU is tried again after this long (default 10 min). */
  nvencRetryMs?: number;
  /**
   * A plan that failed for one video is skipped for that video for this long (default 10 min), then
   * tried again: a GPU failure may be passing (CUDA / NVENC out of memory while other GPU work runs).
   */
  planRetryMs?: number;
  /**
   * How long prune(current) waits for the killed conversions of removed / changed videos to exit
   * (default 10 s). A source on a drive that stopped answering can keep ffmpeg from exiting; its
   * folder is then removed once it has exited, without holding up the refresh.
   */
  staleExitWaitMs?: number;
  /** Videos whose plan state (failed plans, last plan, failures) is remembered (default 512, LRU). */
  maxTracked?: number;
  /** Cache budget (default 4 GiB) and age limit (default 7 days). */
  maxCacheBytes?: number;
  maxCacheAgeMs?: number;
  now?: () => number;
}

type AbortReason = 'replaced' | 'evicted' | 'idle' | 'stopped' | 'removed';

interface Job {
  key: string;
  start: number;
  count: number;
  plan: TranscodePlan;
  ac: AbortController;
  abortReason: AbortReason | null;
  /** Lowest segment index ≥ start not yet seen complete on disk. */
  next: number;
  lastAccess: number;
  done: boolean;
  outcome: 'ok' | 'failed' | 'aborted' | null;
  /** For failed runs: what the waiting requests get. */
  error: MediaError | null;
  /** The failure won't go away with another plan (ffmpeg missing, timeout, cache folder unusable). */
  fatal: boolean;
  ended: Promise<void>;
}

/** Most runs one segment request may start (plan fallbacks + one restart at the segment itself). */
const MAX_STARTS_PER_REQUEST = 5;

const planId = (p: TranscodePlan) => `${p.decoder}/${p.gpuFrames ? 'gpu' : 'sys'}/${p.encoder}`;

export const superseded = () =>
  new MediaError(409, 'playback_superseded', 'Playback of this video moved to another position or video');
const stoppedError = () => new MediaError(503, 'stopped', 'Media section is stopping');
const removedError = () =>
  new MediaError(409, 'video_changed', 'The video was changed or removed on the PC since it was opened, open it again');

type IndexVersions = ReadonlyMap<string, Pick<MediaRecord, 'size' | 'mtimeMs'>>;

/** Map used as an LRU: `key` becomes the most recent; the oldest entries beyond `max` are dropped. */
function lruSet<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value as string);
}

/**
 * Converts videos to HLS on the fly, one ffmpeg run per video at a time.
 *
 * A segment request is answered from the cache when the segment exists; otherwise it waits for the
 * run that is about to make it, or (seek / nothing running) starts a run at that segment, replacing
 * the video's previous run. Runs nobody asks anything of for `idleMs` are killed; at most `maxJobs`
 * videos convert at once. A run that fails moves the video to the next plan (GPU → CPU decode →
 * CPU encode), every fallback logged; "no NVENC on this PC" skips the NVENC plans for a while.
 */
export class HlsTranscoder {
  #o: Required<HlsTranscoderOptions>;
  #jobs = new Map<string, Job>();
  /** Per video version: plan id → when it failed. */
  #failedPlans = new Map<string, Map<string, number>>();
  #failures = new Map<string, { at: number; error: MediaError }>();
  #lastPlan = new Map<string, TranscodePlan>();
  #nvencDownUntil = 0;
  #stopped = false;
  #sweeper: NodeJS.Timeout;
  #pruneTimer: NodeJS.Timeout | null = null;

  constructor(opts: HlsTranscoderOptions) {
    this.#o = {
      segmentSec: SEGMENT_SEC,
      maxJobs: 2,
      idleMs: 60_000,
      segmentWaitMs: 45_000,
      pollMs: 150,
      lookahead: 4,
      failureTtlMs: 30_000,
      nvencRetryMs: 10 * 60_000,
      planRetryMs: 10 * 60_000,
      staleExitWaitMs: 10_000,
      maxTracked: 512,
      maxCacheBytes: 4 * 1024 ** 3,
      maxCacheAgeMs: 7 * 24 * 3600_000,
      now: Date.now,
      ...opts,
    };
    this.#sweeper = setInterval(() => this.#sweep(), Math.max(250, Math.min(5000, this.#o.idleMs / 2)));
    this.#sweeper.unref();
  }

  /** Conversions running now. */
  get active(): number {
    return this.#jobs.size;
  }

  /** Keys of the conversions running now. */
  activeKeys(): Set<string> {
    return new Set(this.#jobs.keys());
  }

  /** NVENC is currently considered usable. */
  get nvencAvailable(): boolean {
    return this.#o.now() >= this.#nvencDownUntil;
  }

  /** The plans this video would use next, best first (plans that failed recently skipped). */
  plansFor(src: Pick<TranscodeSource, 'key' | 'info'>): TranscodePlan[] {
    const failed = this.#failedPlans.get(src.key);
    const now = this.#o.now();
    return planChain(src.info, { nvenc: this.nvencAvailable }).filter((p) => {
      const at = failed?.get(planId(p));
      return at === undefined || now - at >= this.#o.planRetryMs;
    });
  }

  /** Video versions whose plan state is remembered (tests / diagnostics). */
  get tracked(): number {
    return new Set([...this.#failedPlans.keys(), ...this.#lastPlan.keys(), ...this.#failures.keys()]).size;
  }

  /** What made (or is making) this video's segments; null when nothing is known. */
  async planFor(key: string): Promise<TranscodePlan | null> {
    const live = this.#jobs.get(key);
    if (live) return live.plan;
    const last = this.#lastPlan.get(key);
    if (last) return last;
    const meta = await this.#o.cache.readMeta(key);
    return meta ? { decoder: meta.decoder, gpuFrames: meta.gpuFrames, encoder: meta.encoder } : null;
  }

  /** The phone is using this video (playlist fetched / segment served): keeps its run alive. */
  touch(key: string): void {
    const now = this.#o.now();
    this.#o.cache.touch(key, now);
    const job = this.#jobs.get(key);
    if (job) job.lastAccess = now;
  }

  /**
   * Makes sure segment `index` is being made (starts a run when nothing running covers it) without
   * waiting. Errors are only logged — the segment request reports them.
   */
  async prewarm(src: TranscodeSource, index: number): Promise<void> {
    if (this.#stopped) return;
    this.touch(src.key);
    if (await this.#o.cache.hasSegment(src.key, index)) return;
    const live = this.#jobs.get(src.key);
    if (live && (await this.#covers(live, index))) return;
    if (this.#recentFailure(src.key) || this.plansFor(src).length === 0) return;
    this.#start(src, index);
  }

  /** The finished segment file, waiting for / starting ffmpeg as needed. Throws MediaErrors. */
  async segment(src: TranscodeSource, index: number, signal?: AbortSignal): Promise<SegmentResult> {
    if (!Number.isInteger(index) || index < 0 || index >= src.segmentCount) {
      throw new MediaError(404, 'not_found', 'No such segment');
    }
    const { key } = src;
    const deadline = this.#o.now() + this.#o.segmentWaitMs;
    const cancelled = signal
      ? new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        })
      : null;
    let job: Job | null = null;
    let starts = 0;

    for (;;) {
      this.touch(key);
      if (await this.#o.cache.hasSegment(key, index)) {
        return { file: this.#o.cache.segmentFile(key, index), plan: await this.planFor(key) };
      }
      if (this.#stopped) throw stoppedError();
      if (signal?.aborted) throw new MediaError(503, 'cancelled', 'Request cancelled');
      if (this.#o.now() > deadline) {
        throw new MediaError(504, 'transcode_timeout', 'Converting the video is taking too long');
      }

      const live = this.#jobs.get(key);
      if (live && (await this.#covers(live, index))) {
        job = live;
      } else {
        if (job) {
          // The run this request waited on ended (or was replaced) without making the segment.
          if (job.outcome === 'aborted' || !job.done) {
            if (job.abortReason === 'stopped') throw stoppedError();
            if (job.abortReason === 'removed') throw removedError();
            if (job.abortReason === 'replaced' || job.abortReason === 'evicted') throw superseded();
          } else if (job.outcome === 'failed') {
            if (job.fatal || this.plansFor(src).length === 0) throw job.error!;
          } else if (job.outcome === 'ok' && job.start === index) {
            throw new MediaError(404, 'segment_unavailable', 'ffmpeg made no segment at this position');
          }
        }
        const failure = this.#recentFailure(key);
        if (failure) throw failure;
        if (this.plansFor(src).length === 0) throw this.#allPlansFailed(key);
        if (++starts > MAX_STARTS_PER_REQUEST) throw this.#allPlansFailed(key);
        job = this.#start(src, index);
      }
      job.lastAccess = this.#o.now();
      await this.#wait(this.#o.pollMs, job.ended, cancelled);
    }
  }

  /**
   * Trims the cache (age / size). With `current` (the freshly refreshed index) it also stops the
   * conversions of removed / changed videos and deletes their segments — never without it, so an
   * index that isn't loaded yet can't empty the cache. Never throws.
   */
  async prune(current: IndexVersions | null = null): Promise<void> {
    try {
      /** Stopped conversions still exiting: their folders are skipped now. */
      const exiting = new Set<string>();
      if (current) {
        const stale = [...this.#jobs.values()].filter((j) => !keyIsCurrent(j.key, current));
        for (const job of stale) this.#abort(job, 'removed');
        // Their ffmpeg must be gone before the folder goes (Windows keeps open files locked) — but
        // not waited on for ever: this runs inside the gallery refresh.
        if (stale.length > 0) {
          await this.#wait(this.#o.staleExitWaitMs, Promise.all(stale.map((j) => j.ended)));
        }
        for (const job of stale) {
          if (job.done) continue;
          // Still exiting: its folder is skipped now and removed once ffmpeg is gone.
          exiting.add(job.key);
          this.#o.log.warn(
            { key: job.key, waitedMs: this.#o.staleExitWaitMs },
            'media: a stopped HLS conversion has not exited yet (source drive not answering?), its segments are removed later',
          );
          void job.ended.then(() => this.#removeLate(job.key));
        }
        for (const key of [...this.#failedPlans.keys(), ...this.#lastPlan.keys(), ...this.#failures.keys()]) {
          if (!keyIsCurrent(key, current)) this.#forget(key);
        }
      }
      const active = new Set([...this.activeKeys(), ...exiting]);
      const r = await this.#o.cache.prune({
        current,
        active,
        maxBytes: this.#o.maxCacheBytes,
        maxAgeMs: this.#o.maxCacheAgeMs,
        now: this.#o.now(),
      });
      for (const key of r.removedKeys) if (!this.#jobs.has(key)) this.#forget(key);
      if (r.removedDirs > 0) {
        this.#o.log.debug(
          { removedDirs: r.removedDirs, freedBytes: r.freedBytes, totalBytes: r.totalBytes },
          'media: pruned the HLS cache',
        );
      }
    } catch (err) {
      this.#o.log.warn({ err }, 'media: pruning the HLS cache failed');
    }
  }

  /** Kills every conversion and refuses new work. */
  stop(): void {
    this.#stopped = true;
    clearInterval(this.#sweeper);
    if (this.#pruneTimer) clearTimeout(this.#pruneTimer);
    for (const job of this.#jobs.values()) this.#abort(job, 'stopped');
  }

  // ---------------------------------------------------------------------------------------------

  #forget(key: string): void {
    this.#failedPlans.delete(key);
    this.#lastPlan.delete(key);
    this.#failures.delete(key);
  }

  /** Removes the folder of a removed / changed video whose conversion exited after prune gave up waiting. */
  async #removeLate(key: string): Promise<void> {
    // Only if nothing converts into it again meanwhile (the file changed back to that version).
    if (this.#jobs.has(key)) return;
    await this.#o.cache.remove(key);
    if (!this.#jobs.has(key)) this.#forget(key);
  }

  #recentFailure(key: string): MediaError | null {
    const f = this.#failures.get(key);
    if (!f) return null;
    if (this.#o.now() - f.at < this.#o.failureTtlMs) return f.error;
    this.#failures.delete(key);
    this.#failedPlans.delete(key); // try the whole chain again after the pause
    return null;
  }

  #allPlansFailed(key: string): MediaError {
    const error = new MediaError(422, 'transcode_failed', 'Could not convert this video for the iPhone');
    lruSet(this.#failures, key, { at: this.#o.now(), error }, this.#o.maxTracked);
    return error;
  }

  /** Is `index` worth waiting for from this run? Advances the run's progress marker first. */
  async #covers(job: Job, index: number): Promise<boolean> {
    if (job.done || index < job.start) return false;
    while (job.next < job.count && (await this.#o.cache.hasSegment(job.key, job.next))) job.next++;
    return index <= job.next + this.#o.lookahead;
  }

  #start(src: TranscodeSource, index: number): Job {
    const prev = this.#jobs.get(src.key);
    if (prev) this.#abort(prev, 'replaced');
    // The replaced run must be gone before the new one writes into the same folder (on Windows its
    // half-written .tmp segment stays locked until the process has exited).
    const after = prev ? prev.ended : null;
    while (this.#jobs.size >= this.#o.maxJobs) {
      let oldest: Job | null = null;
      for (const j of this.#jobs.values()) if (!oldest || j.lastAccess < oldest.lastAccess) oldest = j;
      this.#abort(oldest!, 'evicted');
    }
    const plan = this.plansFor(src)[0]!;
    const job: Job = {
      key: src.key,
      start: index,
      count: src.segmentCount,
      plan,
      ac: new AbortController(),
      abortReason: null,
      next: index,
      lastAccess: this.#o.now(),
      done: false,
      outcome: null,
      error: null,
      fatal: false,
      ended: Promise.resolve(),
    };
    this.#jobs.set(src.key, job);
    lruSet(this.#lastPlan, src.key, plan, this.#o.maxTracked);
    job.ended = this.#run(job, src, after);
    return job;
  }

  #abort(job: Job, reason: AbortReason): void {
    if (job.done) return;
    job.abortReason ??= reason;
    if (this.#jobs.get(job.key) === job) this.#jobs.delete(job.key);
    job.ac.abort();
    if (reason !== 'stopped' && reason !== 'replaced') {
      this.#o.log.info({ key: job.key, reason }, 'media: HLS conversion stopped');
    }
  }

  async #run(job: Job, src: TranscodeSource, after: Promise<void> | null): Promise<void> {
    const { log } = this.#o;
    const { plan } = job;
    try {
      if (after) await after;
      const dir = await this.#o.cache.prepare(job.key);
      await this.#o.cache.writeMeta(job.key, plan, this.#o.now());
      if (job.ac.signal.aborted) {
        job.outcome = 'aborted';
        return;
      }
      log.info(
        { key: job.key, start: job.start, decoder: plan.decoder, encoder: plan.encoder, gpuFrames: plan.gpuFrames },
        'media: HLS conversion started',
      );
      const r = await this.#o.runner.run(
        this.#o.ffmpegPath,
        transcodeArgs({
          input: src.path,
          dir,
          startSegment: job.start,
          segmentCount: src.segmentCount,
          plan,
          hasVideo: src.info.video !== null,
          segmentSec: this.#o.segmentSec,
        }),
        {
          // Idle runs are killed long before this; it only catches a hung ffmpeg.
          timeoutMs: Math.max(30 * 60_000, Math.ceil(src.durationSec * 3000)),
          maxOutputBytes: 64 * 1024,
          signal: job.ac.signal,
        },
      );
      if (job.ac.signal.aborted) {
        job.outcome = 'aborted';
        return;
      }
      if (r.exitCode === 0 && !r.timedOut) {
        job.outcome = 'ok';
        if (plan.decoder === 'cuda' && CUDA_DECODE_FALLBACK_RE.test(r.stderr)) {
          log.warn({ key: job.key }, 'media: CUDA could not decode this video, ffmpeg decoded it on the CPU');
        }
        return;
      }
      job.outcome = 'failed';
      if (r.timedOut) {
        job.fatal = true;
        job.error = new MediaError(504, 'transcode_timeout', 'Converting the video took too long');
        log.warn({ key: job.key }, 'media: HLS conversion timed out');
        return;
      }
      if (plan.encoder === 'nvenc' && NVENC_UNAVAILABLE_RE.test(r.stderr)) {
        this.#nvencDownUntil = this.#o.now() + this.#o.nvencRetryMs;
        log.warn({ stderr: r.stderr.slice(-300) }, 'media: NVENC is not available on this PC, converting on the CPU for now');
      }
      const failed = this.#failedPlans.get(job.key) ?? new Map<string, number>();
      failed.set(planId(plan), this.#o.now());
      lruSet(this.#failedPlans, job.key, failed, this.#o.maxTracked);
      const next = this.plansFor(src)[0];
      log.warn(
        { key: job.key, exitCode: r.exitCode, plan: planId(plan), next: next ? planId(next) : null, stderr: r.stderr.slice(-500) },
        next ? 'media: HLS conversion failed, falling back' : 'media: HLS conversion failed',
      );
      job.error = next ? null : this.#allPlansFailed(job.key);
    } catch (err) {
      if (err instanceof RunnerStoppedError) {
        job.abortReason ??= 'stopped';
        job.outcome = 'aborted';
      } else if (err instanceof ProcessStartError) {
        log.error({ code: err.code }, 'media: ffmpeg could not be started');
        job.outcome = 'failed';
        job.fatal = true;
        job.error = new MediaError(503, 'ffmpeg_unavailable', 'ffmpeg is not available on the PC');
      } else {
        log.error({ err, key: job.key }, 'media: HLS conversion could not start');
        job.outcome = 'failed';
        job.fatal = true;
        job.error = new MediaError(500, 'transcode_failed', 'Could not prepare the video conversion');
      }
    } finally {
      job.done = true;
      if (this.#jobs.get(job.key) === job) this.#jobs.delete(job.key);
      this.#schedulePrune();
    }
  }

  #sweep(): void {
    const now = this.#o.now();
    for (const job of [...this.#jobs.values()]) {
      if (now - job.lastAccess > this.#o.idleMs) this.#abort(job, 'idle');
    }
  }

  #schedulePrune(): void {
    if (this.#stopped || this.#pruneTimer) return;
    this.#pruneTimer = setTimeout(() => {
      this.#pruneTimer = null;
      void this.prune();
    }, 1000);
    this.#pruneTimer.unref();
  }

  async #wait(ms: number, ...events: Array<Promise<unknown> | null>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const sleep = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    });
    try {
      await Promise.race([sleep, ...events.filter((e): e is Promise<unknown> => e !== null)]);
    } finally {
      clearTimeout(timer);
    }
  }
}
