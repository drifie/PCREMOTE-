import { win32 } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import type { EventBus } from '../../shared/bus.ts';
import type { JsonStore } from '../../shared/store.ts';
import { checkWindowsPath, isPathInside } from '../files/index.ts';
import { compareNewestFirst, decodeCursor, encodeCursor, type CursorPos } from './cursor.ts';
import { MediaError } from './errors.ts';
import { mediaTypeOf } from './extensions.ts';
import { Limiter } from './limiter.ts';
import { mediaId } from './media-id.ts';
import type { ProbeInfo, ProbeOutcome } from './probe.ts';
import { scanRoots, type ScanOptions, type ScanResult, type ScannedFile } from './scanner.ts';
import type { MediaFolder, MediaIndexData, MediaRecord, MediaTypeFilter, RefreshResult } from './types.ts';

export const DEFAULT_PAGE_LIMIT = 100;
export const MAX_PAGE_LIMIT = 500;

export interface ListQuery {
  type?: MediaTypeFilter;
  folder?: string;
  /** With `folder`: also include items in its sub-folders. */
  recursive?: boolean;
  cursor?: string;
  limit?: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface LibraryStatus {
  refreshing: boolean;
  refreshedAt: string | null;
  count: number;
  photoCount: number;
  videoCount: number;
  roots: Array<{ path: string; available: boolean }>;
  truncated: boolean;
  lastError: string | null;
}

export interface MediaLibraryOptions {
  roots: readonly string[];
  store: JsonStore<MediaIndexData>;
  /** Probes one file (ffprobe). */
  probe: (file: ScannedFile) => Promise<ProbeOutcome>;
  bus: EventBus;
  log: FastifyBaseLogger;
  scan?: (roots: readonly string[], opts: ScanOptions) => Promise<ScanResult>;
  scanOptions?: Omit<ScanOptions, 'signal'>;
  /** ffprobe processes at once (default 3). */
  probeConcurrency?: number;
  /** Wall clock (ms). */
  now?: () => number;
  /** Runs after every successful refresh (e.g. prune stale thumbnails). Errors are logged, not thrown. */
  onRefreshed?: (library: MediaLibrary, result: RefreshResult) => Promise<void> | void;
  /**
   * While probing, the in-memory index and the store are updated at most this often (ms, default 15 s;
   * 0 = after every probe), so the gallery fills while a big library is probed and a stopped run
   * resumes where it was (records still `probed: false` are probed again).
   */
  checkpointMs?: number;
  /** A refresh that runs longer than this is abandoned (504) so `refreshing` always clears (default 3 h). */
  refreshTimeoutMs?: number;
}

const posOf = (r: MediaRecord): CursorPos => ({ t: Date.parse(r.takenAt), id: r.id });
const stopped = () => new MediaError(503, 'stopped', 'Media index is stopped');
const isNullableNumber = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));

/** Needs (another) ffprobe run: never probed, or a video stored before the codec was recorded. */
function needsProbe(r: MediaRecord): boolean {
  return !r.probed || (r.type === 'video' && r.codec === undefined);
}

/** True when `folder` (inside `root`) is one of `dirs` (lower-case) or inside one of them. */
function underAny(folder: string, root: string, dirs: ReadonlySet<string>): boolean {
  if (dirs.size === 0) return false;
  let cur = folder;
  for (let i = 0; i < 64 && isPathInside(cur, root); i++) {
    if (dirs.has(cur.toLowerCase())) return true;
    const parent = win32.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

/**
 * The gallery index: scans the media folders, probes new / changed files for their capture date,
 * keeps the result in memory (sorted newest first) and in the `media.index` store.
 * Unchanged files (same size + mtime) are never probed twice.
 */
export class MediaLibrary {
  readonly roots: readonly string[];
  #opts: MediaLibraryOptions;
  #now: () => number;
  #items: MediaRecord[] = [];
  /** takenAt in ms, parallel to #items. */
  #times: number[] = [];
  #byId = new Map<string, MediaRecord>();
  #folders: MediaFolder[] = [];
  #refreshedAt: string | null = null;
  #loaded: Promise<void> | null = null;
  #refreshing: Promise<RefreshResult> | null = null;
  /** Aborted by stop(): every run's own AbortController follows it. */
  #abort = new AbortController();
  #unavailable = new Set<string>();
  #truncated = false;
  #lastError: string | null = null;
  #warnedProbeUnavailable = false;

  constructor(opts: MediaLibraryOptions) {
    this.#opts = opts;
    this.roots = opts.roots;
    this.#now = opts.now ?? Date.now;
  }

  /** Loads the stored index once (items outside the current roots are dropped). */
  load(): Promise<void> {
    this.#loaded ??= this.#load();
    return this.#loaded;
  }

  /** Never rejects: an unreadable or broken store means starting empty (the next refresh rebuilds it). */
  async #load(): Promise<void> {
    try {
      const data = await this.#opts.store.read();
      if (!data || data.version !== 1 || !Array.isArray(data.items)) return;
      const valid = data.items.filter((r) => this.#isValidRecord(r));
      this.#setItems(valid);
      this.#refreshedAt = typeof data.refreshedAt === 'string' ? data.refreshedAt : null;
    } catch (err) {
      this.#setItems([]);
      this.#opts.log.warn({ err: (err as Error)?.message }, 'media: stored index unreadable, starting empty');
    }
  }

  /** Defends against a stale or hand-edited store: only well-formed records under a current root. */
  #isValidRecord(r: MediaRecord): boolean {
    if (!r || typeof r !== 'object') return false;
    if (typeof r.path !== 'string' || typeof r.root !== 'string' || typeof r.folder !== 'string') return false;
    if (typeof r.name !== 'string' || typeof r.id !== 'string' || typeof r.ext !== 'string') return false;
    if (typeof r.takenAt !== 'string' || typeof r.probed !== 'boolean') return false;
    if (r.dateSource !== 'capture' && r.dateSource !== 'modified') return false;
    if (!isNullableNumber(r.width) || !isNullableNumber(r.height) || !isNullableNumber(r.durationSec)) return false;
    if (r.codec !== undefined && r.codec !== null && typeof r.codec !== 'string') return false;
    const c = checkWindowsPath(r.path);
    if (!c.ok || c.path !== r.path) return false;
    if (!this.roots.some((root) => root.toLowerCase() === r.root.toLowerCase())) return false;
    if (!isPathInside(r.path, r.root) || r.id !== mediaId(r.path)) return false;
    // The folder is the file's own parent, and the name its own name.
    if (win32.dirname(r.path).toLowerCase() !== r.folder.toLowerCase() || win32.basename(r.path) !== r.name) return false;
    if (mediaTypeOf(r.ext) !== r.type || !Number.isFinite(Date.parse(r.takenAt))) return false;
    return Number.isFinite(r.size) && Number.isFinite(r.mtimeMs);
  }

  get refreshing(): boolean {
    return this.#refreshing !== null;
  }

  /**
   * Re-scans the media folders. Concurrent calls share one run. A run that passes `refreshTimeoutMs`
   * is abandoned (rejects 504 refresh_timeout, stops writing) so `refreshing` can never stay stuck.
   */
  refresh(): Promise<RefreshResult> {
    if (this.#abort.signal.aborted) return Promise.reject(stopped());
    if (this.#refreshing) return this.#refreshing;
    const run = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    let onStop: () => void = () => undefined;
    const timeoutMs = this.#opts.refreshTimeoutMs ?? 3 * 60 * 60_000;
    // Settles the shared promise on stop() or at the deadline even if the run itself is still stuck.
    const deadline = new Promise<never>((_, reject) => {
      onStop = () => {
        run.abort();
        reject(stopped());
      };
      this.#abort.signal.addEventListener('abort', onStop, { once: true });
      timer = setTimeout(() => {
        run.abort();
        this.#lastError = 'Refresh timed out';
        this.#opts.log.warn({ timeoutMs }, 'media: index refresh took too long, abandoned (progress so far is kept)');
        reject(new MediaError(504, 'refresh_timeout', 'Refreshing the media index took too long'));
      }, timeoutMs);
      timer.unref();
    });
    deadline.catch(() => undefined);
    const work = this.#refresh(run.signal);
    work.catch(() => undefined); // when the deadline / stop wins, the abandoned run's own rejection is expected
    this.#refreshing = Promise.race([work, deadline]).finally(() => {
      clearTimeout(timer);
      this.#abort.signal.removeEventListener('abort', onStop);
      this.#refreshing = null;
    });
    return this.#refreshing;
  }

  async #refresh(signal: AbortSignal): Promise<RefreshResult> {
    const started = this.#now();
    try {
      await this.load();
      const scan = this.#opts.scan ?? scanRoots;
      const result = await scan(this.roots, { ...this.#opts.scanOptions, signal });
      if (signal.aborted) throw stopped();

      const previous = this.#byId;
      const unavailable = new Set(result.unavailableRoots.map((r) => r.toLowerCase()));
      const unreadableDirs = new Set((result.unreadableDirs ?? []).map((d) => d.toLowerCase()));
      const unreadableFiles = new Set((result.unreadableFiles ?? []).map((f) => f.toLowerCase()));
      // Roots the file limit cut short: an old item simply not reached this time is not "removed".
      const incomplete = new Set((result.incompleteRoots ?? []).map((r) => r.toLowerCase()));
      const scannedIds = incomplete.size > 0 ? new Set(result.files.map((f) => mediaId(f.path))) : null;
      const next = new Map<string, MediaRecord>();
      // Keep what we knew about places that can't be read right now (unplugged / sleeping drive, a folder
      // locked by antivirus or sync for a moment…) — otherwise their items and thumbnails would be deleted.
      let unreadable = 0;
      let notReached = 0;
      for (const r of previous.values()) {
        if (unavailable.has(r.root.toLowerCase())) {
          next.set(r.id, r);
        } else if (unreadableFiles.has(r.path.toLowerCase()) || underAny(r.folder, r.root, unreadableDirs)) {
          next.set(r.id, r);
          unreadable++;
        } else if (scannedIds && incomplete.has(r.root.toLowerCase()) && !scannedIds.has(r.id)) {
          next.set(r.id, r);
          notReached++;
        }
      }

      // 1) Publish the scan right away: new / changed files appear with their modified time until probed.
      const toProbe: Array<{ f: ScannedFile; id: string; prev: MediaRecord | undefined }> = [];
      let changed = 0;
      for (const f of result.files) {
        const id = mediaId(f.path);
        if (next.has(id)) continue;
        const prev = previous.get(id);
        const same = prev !== undefined && prev.size === f.size && prev.mtimeMs === f.mtimeMs;
        const kept = same ? (prev.folder === f.folder && prev.root === f.root ? prev : { ...prev, folder: f.folder, root: f.root }) : null;
        if (kept && !needsProbe(kept)) {
          next.set(id, kept);
          continue;
        }
        if (prev && !same) changed++;
        next.set(id, kept ?? this.#record(f, id, null, false));
        toProbe.push({ f, id, prev: kept ?? undefined });
      }
      let added = 0;
      for (const id of next.keys()) if (!previous.has(id)) added++;
      let removed = 0;
      for (const id of previous.keys()) if (!next.has(id)) removed++;

      this.#setItems([...next.values()]);
      this.#unavailable = new Set(result.unavailableRoots);
      this.#truncated = result.truncated;
      if (result.unavailableRoots.length > 0) {
        this.#opts.log.warn({ roots: result.unavailableRoots }, 'media: some media folders could not be read');
      }
      if (unreadable > 0) this.#opts.log.info({ kept: unreadable }, 'media: kept items of folders / files that could not be read');
      if (result.truncated) {
        this.#opts.log.warn(
          { count: next.size, kept: notReached, roots: result.incompleteRoots ?? [] },
          'media: file limit reached, index truncated (items of the folders not reached are kept)',
        );
      }

      // 2) Probe in the background, checkpointing (in memory + store) every few seconds.
      const checkpointMs = this.#opts.checkpointMs ?? 15_000;
      let lastCheckpoint = this.#now();
      let writing: Promise<void> | null = null;
      let probedCount = 0;
      const checkpoint = (): Promise<void> => {
        if (signal.aborted) return Promise.resolve();
        this.#setItems([...next.values()]);
        lastCheckpoint = this.#now();
        this.#opts.bus.publish('media.index.progress', { probed: probedCount, total: toProbe.length, count: next.size });
        return this.#opts.store.write({ version: 1, refreshedAt: this.#refreshedAt, items: this.#items }).catch((err: unknown) => {
          this.#opts.log.warn({ err: (err as Error)?.message }, 'media: could not save index progress');
        });
      };
      let dirty = false;
      const maybeCheckpoint = (): void => {
        if (signal.aborted) return;
        if (writing) {
          dirty = true; // picked up when the running write ends
          return;
        }
        if (this.#now() - lastCheckpoint < checkpointMs) return;
        dirty = false;
        writing = checkpoint().finally(() => {
          writing = null;
          if (dirty) maybeCheckpoint();
        });
      };
      if (toProbe.length > 0) await checkpoint();

      const limiter = new Limiter(this.#opts.probeConcurrency ?? 3);
      let probeUnavailable = false;
      const tasks = toProbe.map(({ f, id, prev }) =>
        limiter.run(async () => {
          if (probeUnavailable || signal.aborted) return;
          const outcome = await this.#opts.probe(f);
          if (signal.aborted) return;
          if (!outcome.ok && outcome.unavailable) {
            probeUnavailable = true;
            return;
          }
          probedCount++;
          if (outcome.ok) next.set(id, this.#record(f, id, outcome.info, true));
          // A failed re-probe (only the codec was missing) keeps the dates we already had.
          else if (prev?.probed) next.set(id, { ...prev, codec: null });
          else next.set(id, this.#record(f, id, null, true));
          maybeCheckpoint();
        }),
      );
      await Promise.all(tasks);
      dirty = false; // the final write below covers everything
      while (writing) await writing;
      if (signal.aborted) throw stopped();
      if (probeUnavailable && !this.#warnedProbeUnavailable) {
        this.#warnedProbeUnavailable = true;
        this.#opts.log.warn('media: ffprobe could not be started — using file modified times for capture dates');
      }

      // 3) Final state.
      this.#setItems([...next.values()]);
      this.#refreshedAt = new Date(this.#now()).toISOString();
      this.#lastError = null;
      await this.#opts.store.write({ version: 1, refreshedAt: this.#refreshedAt, items: this.#items });
      if (signal.aborted) throw stopped();

      const summary: RefreshResult = {
        count: this.#items.length,
        added,
        removed,
        changed,
        probed: probedCount,
        truncated: result.truncated,
        unavailableRoots: result.unavailableRoots,
        unreadable,
        refreshedAt: this.#refreshedAt,
        durationMs: Math.max(0, Math.round(this.#now() - started)),
      };
      this.#opts.bus.publish('media.index.updated', summary);
      try {
        await this.#opts.onRefreshed?.(this, summary);
      } catch (err) {
        this.#opts.log.warn({ err: (err as Error).message }, 'media: post-refresh step failed');
      }
      return summary;
    } catch (err) {
      if (!(err instanceof MediaError)) {
        this.#lastError = 'Refresh failed';
        this.#opts.log.error({ err }, 'media: index refresh failed');
      }
      throw err;
    }
  }

  #record(f: ScannedFile, id: string, info: ProbeInfo | null, probed: boolean): MediaRecord {
    const captured = info?.capturedAt ?? null;
    return {
      id,
      path: f.path,
      name: f.name,
      folder: f.folder,
      root: f.root,
      type: f.type,
      ext: f.ext,
      size: f.size,
      mtimeMs: f.mtimeMs,
      takenAt: (captured ?? new Date(f.mtimeMs)).toISOString(),
      dateSource: captured ? 'capture' : 'modified',
      width: info?.width ?? null,
      height: info?.height ?? null,
      durationSec: info?.durationSec ?? null,
      codec: info ? (info.codec ?? null) : null,
      probed,
    };
  }

  #setItems(items: MediaRecord[]): void {
    // Parse each date once (Date.parse inside the comparator is slow for big libraries).
    const decorated = items.map((r) => ({ r, pos: posOf(r) }));
    decorated.sort((a, b) => compareNewestFirst(a.pos, b.pos));
    this.#items = decorated.map((d) => d.r);
    this.#times = decorated.map((d) => d.pos.t);
    items = this.#items;
    this.#byId = new Map(items.map((r) => [r.id, r]));
    const folders = new Map<string, MediaFolder>();
    for (const r of items) {
      const key = r.folder.toLowerCase();
      let f = folders.get(key);
      if (!f) {
        // items are newest first, so the first one seen is the folder's newest.
        f = {
          path: r.folder,
          name: r.folder.length <= 3 ? r.folder.slice(0, 2) : win32.basename(r.folder),
          root: r.root,
          count: 0,
          photoCount: 0,
          videoCount: 0,
          latestAt: r.takenAt,
          coverId: r.id,
        };
        folders.set(key, f);
      }
      f.count++;
      if (r.type === 'photo') f.photoCount++;
      else f.videoCount++;
    }
    this.#folders = [...folders.values()];
  }

  get(id: string): MediaRecord | undefined {
    return this.#byId.get(id);
  }

  /** True when `root` is one of the configured media folders. */
  isRoot(root: string): boolean {
    return this.roots.some((r) => r.toLowerCase() === root.toLowerCase());
  }

  /** Folders that directly contain media, newest first. */
  folders(): MediaFolder[] {
    return [...this.#folders];
  }

  /** One page of records, newest first. Throws 400 / 404 MediaErrors for bad cursors / folders. */
  list(q: ListQuery = {}): Page<MediaRecord> {
    const limit = Math.min(Math.max(1, Math.trunc(q.limit ?? DEFAULT_PAGE_LIMIT)), MAX_PAGE_LIMIT);
    const type = q.type ?? 'all';
    let folderFilter: ((r: MediaRecord) => boolean) | null = null;
    if (q.folder !== undefined) {
      const c = checkWindowsPath(q.folder);
      if (!c.ok) throw new MediaError(400, 'invalid_path', `Invalid folder: ${c.reason}`);
      const folder = c.path;
      if (!this.roots.some((r) => isPathInside(folder, r))) {
        throw new MediaError(404, 'not_found', 'Folder is not in the gallery');
      }
      const key = folder.toLowerCase();
      folderFilter = q.recursive ? (r) => isPathInside(r.folder, folder) : (r) => r.folder.toLowerCase() === key;
    }

    let start = 0;
    if (q.cursor !== undefined) {
      const pos = decodeCursor(q.cursor);
      if (!pos) throw new MediaError(400, 'invalid_cursor', 'Invalid cursor');
      // First index strictly after `pos` in newest-first order.
      let lo = 0;
      let hi = this.#items.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (compareNewestFirst({ t: this.#times[mid]!, id: this.#items[mid]!.id }, pos) <= 0) lo = mid + 1;
        else hi = mid;
      }
      start = lo;
    }

    const items: MediaRecord[] = [];
    let nextCursor: string | null = null;
    for (let i = start; i < this.#items.length; i++) {
      const r = this.#items[i]!;
      if (type !== 'all' && r.type !== type) continue;
      if (folderFilter && !folderFilter(r)) continue;
      if (items.length === limit) {
        const last = items[items.length - 1]!;
        nextCursor = encodeCursor({ t: Date.parse(last.takenAt), id: last.id });
        break;
      }
      items.push(r);
    }
    return { items, nextCursor };
  }

  status(): LibraryStatus {
    let photoCount = 0;
    for (const r of this.#items) if (r.type === 'photo') photoCount++;
    return {
      refreshing: this.refreshing,
      refreshedAt: this.#refreshedAt,
      count: this.#items.length,
      photoCount,
      videoCount: this.#items.length - photoCount,
      roots: this.roots.map((path) => ({ path, available: !this.#unavailable.has(path) })),
      truncated: this.#truncated,
      lastError: this.#lastError,
    };
  }

  /** Every id with its file version (for pruning stale thumbnails). */
  versions(): Map<string, MediaRecord> {
    return new Map(this.#byId);
  }

  /** Cancels a running refresh; no further refreshes. */
  stop(): void {
    this.#abort.abort();
  }
}
