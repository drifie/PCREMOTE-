import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { ModuleContext, SectionModule } from '../../shared/types.ts';
import { DriveGate } from '../files/index.ts';
import { resolveKnownFolders, type KnownFoldersResult } from '../files/known-folders.ts';
import { createPowerShellHost, type PowerShellHost, type PowerShellRunner } from '../files/powershell.ts';
import { installErrorHandler, isDriveNotResponding } from './errors.ts';
import { resolveMediaFolders } from './folders.ts';
import { MediaLibrary } from './library.ts';
import { probeMedia } from './probe.ts';
import { HlsCache } from './hls-cache.ts';
import { HlsTranscoder, type HlsTranscoderOptions } from './hls-transcoder.ts';
import { PlaybackService } from './playback.ts';
import { PlaybackProber } from './playback-probe.ts';
import { registerPlaybackRoutes } from './playback-routes.ts';
import { createRunner, type MediaRunner, type SpawnFn } from './process.ts';
import { registerMediaRoutes } from './routes.ts';
import { normalizeRoots, type ScanOptions, type ScanResult } from './scanner.ts';
import type { SourceFs } from './source-file.ts';
import { ThumbnailService } from './thumbnails.ts';
import { emptyIndex, type MediaIndexData } from './types.ts';

/**
 * media section — routes are mounted under /api/media.
 *   Wave C · Gallery: GET /items, GET /items/:id, GET /folders, GET /status, POST /refresh,
 *                     GET /items/:id/thumb?size=256|512, GET /items/:id/original (Range).
 *   Wave D · Video playback: GET /items/:id/play (native → file with Range, else → HLS; ?info=true → JSON),
 *                     GET /items/:id/hls/:version/index.m3u8, GET /items/:id/hls/:version/seg-NNNNN.ts.
 *                     HLS is made on the fly by ffmpeg (NVDEC + NVENC first, CPU fallbacks reported),
 *                     cached in <dataDir>/media-hls, and an ffmpeg nobody asks anything of is killed.
 *   Live events: media.index.progress (while new files are probed), media.index.updated (refresh done).
 *
 * The index (store "media.index") is rebuilt in the background shortly after start, then periodically,
 * and on demand. Capture dates come from ffprobe; thumbnails from ffmpeg (videos: `-hwaccel cuda`,
 * CPU fallback logged, at most 2 ffmpeg at once), cached in <dataDir>/media-thumbs.
 *
 * Files are streamed with files' sendFileWithRange, and every fs call on the media folders (scan,
 * source checks, streaming) goes through one DriveGate with ONE slot per drive, so a dead network
 * drive can't hang requests and holds at most one of libuv's 4 threadpool threads for this section
 * (the Files section has its own gates). Cached thumbnails (data dir) use a separate gate, so a hung
 * call on a media folder never blocks serving them.
 *
 * With the default config (config.json doesn't set mediaFolders) the real Pictures / Videos folders
 * are looked up first (often redirected into OneDrive) — see folders.ts.
 *
 * Every process goes through one MediaRunner (no shell, hidden window, timeouts). Tests inject a
 * fake `runner` (or `spawn`) so no real ffmpeg / ffprobe is started, and use temp folders only.
 */

export const STORE_NAME = 'media.index';
export const THUMB_DIR = 'media-thumbs';
export const HLS_DIR = 'media-hls';

export interface MediaServices {
  library: MediaLibrary;
  /** Per-drive limits for every fs call on the media folders (1 slot per drive). */
  gate: DriveGate;
  /** Separate limits for reading cached thumbnails in the data dir. */
  thumbCacheGate: DriveGate;
  thumbs: ThumbnailService;
  /** Wave D · Video playback: probe + direct/HLS decision, and the HLS converter. */
  playback: PlaybackService;
  hlsCache: HlsCache;
  runner: MediaRunner;
  /** Refresh + thumbnail pruning; what POST /refresh and the timers call. */
  refresh: () => ReturnType<MediaLibrary['refresh']>;
}

export interface MediaModuleDeps {
  /** Runs ffmpeg / ffprobe. Tests pass a fake. */
  runner?: MediaRunner;
  /** Used to build the default runner when `runner` is not given. */
  spawn?: SpawnFn;
  /** Replace the folder walk (tests). */
  scan?: (roots: readonly string[], opts: ScanOptions) => Promise<ScanResult>;
  scanOptions?: Omit<ScanOptions, 'signal'>;
  /** Refresh in the background after start + periodically (default true). */
  autoRefresh?: boolean;
  /** Delay before the first background refresh (default 3 s). */
  initialRefreshDelayMs?: number;
  /** Background refresh period (default 30 min). */
  refreshIntervalMs?: number;
  probeTimeoutMs?: number;
  thumbTimeoutMs?: number;
  /** ffmpeg thumbnail processes at once (default 2). */
  maxThumbConcurrency?: number;
  sourceFs?: SourceFs;
  /** Per-drive fs limits (tests). Default: one new gate for the section, MEDIA_GATE_SLOTS per drive. */
  gate?: DriveGate;
  /** Looks up the user's Known Folders when config.json doesn't set mediaFolders (tests). */
  knownFolders?: () => Promise<KnownFoldersResult>;
  /** PowerShell used by the default Known Folders lookup (tests pass a fake). */
  powershell?: PowerShellRunner;
  /** Home folder for the Known Folders fallback (default os.homedir()). */
  home?: string;
  /**
   * Start a background refresh when a request finds a file that changed since the last scan
   * (default: same as autoRefresh). At most once per `staleRefreshIntervalMs` (default 60 s).
   */
  refreshOnStale?: boolean;
  staleRefreshIntervalMs?: number;
  /** Index checkpoint interval while probing (ms, see MediaLibraryOptions.checkpointMs). */
  checkpointMs?: number;
  /** Abandon a refresh after this long (ms, default 3 h). */
  refreshTimeoutMs?: number;
  now?: () => number;
  /** HLS converter tuning (tests: short idle / wait / poll times). */
  hls?: Partial<
    Pick<
      HlsTranscoderOptions,
      | 'segmentSec' | 'maxJobs' | 'idleMs' | 'segmentWaitMs' | 'pollMs' | 'lookahead'
      | 'failureTtlMs' | 'nvencRetryMs' | 'planRetryMs' | 'maxTracked' | 'maxCacheBytes' | 'maxCacheAgeMs'
    >
  >;
  /** Called once the services exist (tests). */
  onReady?: (services: MediaServices) => void;
}

/** fs calls at once per drive for the whole media section (a dead drive holds at most this many threads). */
export const MEDIA_GATE_SLOTS = 1;
/** PowerShell time limit for the Known Folders lookup at start. */
const KNOWN_FOLDERS_TIMEOUT_MS = 8000;

export function createMediaModule(deps: MediaModuleDeps = {}): SectionModule {
  const active: Array<{ services: MediaServices; timers: NodeJS.Timeout[] }> = [];
  const hosts = new Set<PowerShellHost>();

  /** files' resolveKnownFolders with a PowerShell that is always stopped afterwards; folder checks go through `gate`. */
  const lookupKnownFolders = async (gate: DriveGate, ctx: ModuleContext): Promise<KnownFoldersResult> => {
    const host: PowerShellHost | null = deps.powershell ? null : createPowerShellHost();
    if (host) hosts.add(host);
    const run: PowerShellRunner = deps.powershell ?? host!.run;
    const limited: PowerShellRunner = (script, o) =>
      run(script, { ...o, timeoutMs: Math.min(o?.timeoutMs ?? KNOWN_FOLDERS_TIMEOUT_MS, KNOWN_FOLDERS_TIMEOUT_MS) });
    try {
      return await resolveKnownFolders({
        run: limited,
        home: deps.home ?? homedir(),
        log: ctx.log,
        isDirectory: (p) =>
          gate.run(p, () => stat(p), 5000).then(
            (s) => s.isDirectory(),
            (err: unknown) => {
              if (isDriveNotResponding(err)) throw err; // "can't tell right now"
              return false;
            },
          ),
      });
    } finally {
      if (host) {
        host.stop();
        hosts.delete(host);
      }
    }
  };

  return {
    name: 'media',
    async register(app: FastifyInstance, ctx: ModuleContext) {
      const gate = deps.gate ?? new DriveGate({ maxPerDrive: MEDIA_GATE_SLOTS });
      const thumbCacheGate = new DriveGate();
      const folders = await resolveMediaFolders({
        configured: ctx.config.mediaFolders,
        dataDir: ctx.config.dataDir,
        knownFolders: deps.knownFolders ?? (() => lookupKnownFolders(gate, ctx)),
        log: ctx.log,
      });
      const { roots, rejected } = normalizeRoots(folders);
      if (rejected.length > 0) ctx.log.warn({ rejected }, 'media: ignoring invalid mediaFolders entries in config.json');
      if (roots.length === 0) ctx.log.warn('media: no media folders configured — the gallery will be empty');

      const runner = deps.runner ?? createRunner(deps.spawn);
      const thumbs = new ThumbnailService({
        cacheDir: join(ctx.config.dataDir, THUMB_DIR),
        ffmpegPath: ctx.config.ffmpegPath,
        runner,
        log: ctx.log,
        ...(deps.thumbTimeoutMs !== undefined ? { timeoutMs: deps.thumbTimeoutMs } : {}),
        ...(deps.maxThumbConcurrency !== undefined ? { maxConcurrent: deps.maxThumbConcurrency } : {}),
      });
      const hlsCache = new HlsCache(join(ctx.config.dataDir, HLS_DIR));
      const transcoder = new HlsTranscoder({
        cache: hlsCache,
        runner,
        ffmpegPath: ctx.config.ffmpegPath,
        log: ctx.log,
        ...(deps.now ? { now: deps.now } : {}),
        ...deps.hls,
      });
      const playback = new PlaybackService({
        prober: new PlaybackProber({
          runner,
          ffprobePath: ctx.config.ffprobePath,
          ...(deps.probeTimeoutMs !== undefined ? { timeoutMs: deps.probeTimeoutMs } : {}),
          ...(deps.now ? { now: deps.now } : {}),
        }),
        transcoder,
        ...(deps.hls?.segmentSec !== undefined ? { segmentSec: deps.hls.segmentSec } : {}),
      });
      const library = new MediaLibrary({
        roots,
        store: ctx.store<MediaIndexData>(STORE_NAME, emptyIndex),
        probe: (f) =>
          probeMedia(runner, ctx.config.ffprobePath, f.path, f.type, {
            ...(deps.probeTimeoutMs !== undefined ? { timeoutMs: deps.probeTimeoutMs } : {}),
          }),
        bus: ctx.bus,
        log: ctx.log,
        onRefreshed: async (lib) => {
          const versions = lib.versions();
          await Promise.all([thumbs.prune(versions), transcoder.prune(versions)]);
        },
        ...(deps.scan ? { scan: deps.scan } : {}),
        scanOptions: { gate, ...deps.scanOptions },
        ...(deps.checkpointMs !== undefined ? { checkpointMs: deps.checkpointMs } : {}),
        ...(deps.refreshTimeoutMs !== undefined ? { refreshTimeoutMs: deps.refreshTimeoutMs } : {}),
        ...(deps.now ? { now: deps.now } : {}),
      });
      const services: MediaServices = {
        library,
        gate,
        thumbCacheGate,
        thumbs,
        playback,
        hlsCache,
        runner,
        refresh: () => library.refresh(),
      };
      const timers: NodeJS.Timeout[] = [];
      active.push({ services, timers });

      const now = deps.now ?? Date.now;
      const staleEvery = deps.staleRefreshIntervalMs ?? 60_000;
      let lastStaleRefresh = -Infinity;
      const onStale = () => {
        if (library.refreshing || now() - lastStaleRefresh < staleEvery) return;
        lastStaleRefresh = now();
        ctx.log.info('media: a file changed since the last scan, refreshing the index');
        services.refresh().catch(() => undefined); // failures are logged by the library
      };

      installErrorHandler(app);
      registerMediaRoutes(app, {
        library,
        thumbs,
        refresh: services.refresh,
        log: ctx.log,
        gate,
        thumbCacheGate,
        ...((deps.refreshOnStale ?? deps.autoRefresh ?? true) ? { onStale } : {}),
        ...(deps.sourceFs ? { sourceFs: deps.sourceFs } : {}),
      });
      registerPlaybackRoutes(app, {
        library,
        playback,
        cache: hlsCache,
        gate,
        // Cached segments live in the data dir, like the thumbnails: never behind a hung media drive.
        cacheGate: thumbCacheGate,
        ...((deps.refreshOnStale ?? deps.autoRefresh ?? true) ? { onStale } : {}),
        ...(deps.sourceFs ? { sourceFs: deps.sourceFs } : {}),
      });

      if (deps.autoRefresh ?? true) {
        const background = () => {
          if (library.refreshing) return;
          library.refresh().catch(() => undefined); // failures are logged by the library
        };
        const first = setTimeout(background, deps.initialRefreshDelayMs ?? 3000);
        const every = setInterval(background, deps.refreshIntervalMs ?? 30 * 60_000);
        first.unref();
        every.unref();
        timers.push(first, every);
      }
      deps.onReady?.(services);
    },
    async stop() {
      for (const host of hosts) host.stop();
      hosts.clear();
      for (const { services, timers } of active) {
        for (const t of timers) clearTimeout(t);
        services.library.stop();
        services.thumbs.stop();
        services.playback.transcoder.stop();
        services.playback.prober.stop();
        services.runner.stop();
      }
      active.length = 0;
    },
  };
}

const mediaModule: SectionModule = createMediaModule();

export default mediaModule;
