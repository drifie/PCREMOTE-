import { lstat as fsLstat, readdir as fsReaddir, readlink as fsReadlink, stat as fsStat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { DriveGate, driveOf, isNotResponding } from './drive-gate.ts';
import { ApiError, fsError } from './errors.ts';
import type { DriveInfo } from './drives.ts';
import { HIDDEN_UNKNOWN, type HiddenReader } from './hidden.ts';
import type { KnownFolder, KnownFoldersResult } from './known-folders.ts';
import { baseName, checkWindowsPath, childPath, extensionOf, parentOf, pathKey, validateWindowsPath } from './paths.ts';
import { decodeCursor, defaultOrder, paginate, type SortFields, type SortKey, type SortOrder } from './sorting.ts';
import { isUploadTempName } from './upload-temp.ts';

/** One row of a folder listing, as the phone gets it. */
export interface FileEntry {
  name: string;
  /** Absolute, normalized Windows path — pass it back as `path` to list / stat / download. */
  path: string;
  type: 'dir' | 'file';
  /** Bytes; null for folders. */
  size: number | null;
  modifiedAt: string;
  /** Lower-case extension without the dot, "" for none and for folders. */
  ext: string;
  hidden: boolean;
}

export interface StatResult extends FileEntry {
  parent: string | null;
  createdAt: string;
}

export interface ListResult {
  path: string;
  parent: string | null;
  items: FileEntry[];
  nextCursor: string | null;
  /** Entries in the folder after the hidden filter (all pages). */
  total: number;
}

export interface RootsResult {
  drives: DriveInfo[];
  shortcuts: KnownFolder[];
}

export interface ListQuery {
  path: string;
  sort?: SortKey;
  order?: SortOrder;
  showHidden?: boolean;
  cursor?: string;
  limit?: number;
}

/** The parts of fs.Stats the browser reads. */
export interface StatLike {
  isDirectory(): boolean;
  size: number;
  mtimeMs: number;
  birthtimeMs: number;
}

/** lstat result: a symlink / junction reports isSymbolicLink() and describes the link, not its target. */
export interface LstatLike extends StatLike {
  isSymbolicLink(): boolean;
}

export interface FsApi {
  /** Follows links / junctions. */
  stat(path: string): Promise<StatLike>;
  /** Does not follow links / junctions, so it can't hang on where they point. */
  lstat(path: string): Promise<LstatLike>;
  /** Where a link / junction points (reads the link itself, not the target). */
  readlink(path: string): Promise<string>;
  readdir(path: string): Promise<string[]>;
}

export const nodeFs: FsApi = {
  stat: (p) => fsStat(p),
  lstat: (p) => fsLstat(p),
  readlink: (p) => fsReadlink(p),
  readdir: (p) => fsReaddir(p),
};

export interface FileBrowserOptions {
  fs?: FsApi;
  hidden: HiddenReader;
  drives: () => Promise<DriveInfo[]>;
  /** A plain array counts as complete; an incomplete result is cached only for knownFoldersRetryMs. */
  knownFolders: () => Promise<KnownFolder[] | KnownFoldersResult>;
  now?: () => number;
  /**
   * Per-drive limits for every fs call (shared with the drive probe). A dead network drive then
   * fails fast with 503 drive_not_responding instead of draining the threadpool. Default: own gate.
   */
  gate?: DriveGate;
  /**
   * How long a folder snapshot answers a FIRST-page request (no cursor) — default 5 s. Every
   * snapshot is also dropped as soon as the folder's mtime changes.
   */
  listCacheTtlMs?: number;
  /** How long a snapshot answers next-page (cursor) requests while scrolling — default 60 s. */
  pageCacheTtlMs?: number;
  /** Folders kept in the listing cache (default 16). */
  listCacheSize?: number;
  /** Rows kept in the listing cache over all folders (default 100 000); the newest snapshot is always kept. */
  listCacheMaxRows?: number;
  /** Parallel stat() calls while listing (default 8; the drive gate limits real fs calls further). */
  statConcurrency?: number;
  /**
   * How long a listing waits for the target of one symlink / junction entry (default 3 s). Links are
   * followed in a gate bucket of their target (its drive letter or network share), never the folder's
   * drive, so a link to an offline share is skipped without failing the listing or blocking the drive.
   */
  linkWaitMs?: number;
  /**
   * How long a listing waits for the hidden-attribute probe (default 3 s). The probe keeps running
   * and caches its answer; a listing that didn't get it shows everything as not hidden and is not cached.
   */
  hiddenWaitMs?: number;
  /** Drive list cache (default 10 s). */
  drivesTtlMs?: number;
  /** Known-folder cache (default 5 min). */
  knownFoldersTtlMs?: number;
  /** Known-folder cache after a failed or incomplete lookup, e.g. a drive was not responding (default 10 s). */
  knownFoldersRetryMs?: number;
}

export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 1000;

interface Row extends FileEntry {
  mtimeMs: number;
}

interface ListingCacheEntry {
  mtimeMs: number;
  at: number;
  rows: Row[];
}

interface PendingListing {
  mtimeMs: number;
  promise: Promise<Row[]>;
}

const TIMED_OUT = Symbol('timeout');

/** Resolves with TIMED_OUT if `p` doesn't settle within `ms` (`p` keeps running). */
function waitAtMost<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
    timer.unref();
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function iso(ms: number): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function toRow(path: string, name: string, st: StatLike, hidden: boolean): Row {
  const dir = st.isDirectory();
  return {
    name,
    path,
    type: dir ? 'dir' : 'file',
    size: dir ? null : st.size,
    modifiedAt: iso(st.mtimeMs),
    ext: dir ? '' : extensionOf(name),
    hidden,
    mtimeMs: st.mtimeMs,
  };
}

/**
 * Gate bucket for following a link: where it points — "link:C" for a drive letter, "link:\\\\host\\share" (lower-case)
 * for a network share — so a hanging target never blocks or marks stuck the drive the link lives on.
 */
export function linkBucket(linkPath: string, target: string): string {
  let t = target.replaceAll('/', '\\');
  let prefixed = false;
  if (/^(\\\\[?.]|\\\?\?)\\UNC\\/i.test(t)) {
    t = `\\\\${t.slice(8)}`; // "\\?\UNC\host\share" → "\\host\share"
  } else if (/^(\\\\[?.]|\\\?\?)\\/.test(t)) {
    t = t.slice(4); // "\\?\C:\x" → "C:\x"
    prefixed = true;
  }
  const unc = /^\\\\([^\\]+)\\([^\\]+)/.exec(t);
  if (unc) return `link:\\\\${unc[1]}\\${unc[2]}`.toLowerCase();
  if (/^[A-Za-z]:/.test(t)) return `link:${driveOf(t)}`;
  // "\\?\Volume{guid}\…" and other device targets: one bucket per device.
  if (prefixed) return `link:${t.split('\\')[0]!.toLowerCase()}`;
  // Relative target: resolved against the link's folder.
  return `link:${driveOf(win32.resolve(win32.dirname(linkPath), t))}`;
}

function publicEntry(r: Row): FileEntry {
  return { name: r.name, path: r.path, type: r.type, size: r.size, modifiedAt: r.modifiedAt, ext: r.ext, hidden: r.hidden };
}

/** Runs `fn` over `items` with at most `limit` in flight. */
async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Read-only browsing of the PC's folders. */
export class FileBrowser {
  readonly #fs: FsApi;
  readonly #hidden: HiddenReader;
  readonly #drives: () => Promise<DriveInfo[]>;
  readonly #knownFolders: () => Promise<KnownFolder[] | KnownFoldersResult>;
  readonly #now: () => number;
  readonly #gate: DriveGate;
  readonly #listTtl: number;
  readonly #pageTtl: number;
  readonly #listSize: number;
  readonly #listMaxRows: number;
  readonly #statConcurrency: number;
  readonly #linkWaitMs: number;
  readonly #hiddenWaitMs: number;
  readonly #drivesTtl: number;
  readonly #knownTtl: number;
  readonly #knownRetry: number;
  readonly #listings = new Map<string, ListingCacheEntry>();
  #cachedRows = 0;
  readonly #pending = new Map<string, PendingListing>();
  #drivesCache: { at: number; value: Promise<DriveInfo[]> } | null = null;
  #knownCache: { at: number; ttl: number; value: Promise<KnownFolder[]> } | null = null;

  constructor(opts: FileBrowserOptions) {
    this.#fs = opts.fs ?? nodeFs;
    this.#hidden = opts.hidden;
    this.#drives = opts.drives;
    this.#knownFolders = opts.knownFolders;
    this.#now = opts.now ?? Date.now;
    this.#gate = opts.gate ?? new DriveGate();
    this.#listTtl = opts.listCacheTtlMs ?? 5_000;
    this.#pageTtl = Math.max(opts.pageCacheTtlMs ?? 60_000, this.#listTtl);
    this.#listSize = opts.listCacheSize ?? 16;
    this.#listMaxRows = opts.listCacheMaxRows ?? 100_000;
    this.#statConcurrency = opts.statConcurrency ?? 8;
    this.#linkWaitMs = opts.linkWaitMs ?? 3_000;
    this.#hiddenWaitMs = opts.hiddenWaitMs ?? 3_000;
    this.#drivesTtl = opts.drivesTtlMs ?? 10_000;
    this.#knownTtl = opts.knownFoldersTtlMs ?? 5 * 60_000;
    this.#knownRetry = Math.min(opts.knownFoldersRetryMs ?? 10_000, this.#knownTtl);
  }

  /** Existing drives + Desktop/Documents/Downloads/Pictures/Videos. */
  async roots(): Promise<RootsResult> {
    const now = this.#now();
    if (!this.#drivesCache || now - this.#drivesCache.at >= this.#drivesTtl) {
      const value = this.#drives().catch(() => [] as DriveInfo[]);
      this.#drivesCache = { at: now, value };
    }
    if (!this.#knownCache || now - this.#knownCache.at >= this.#knownCache.ttl) {
      const entry = { at: now, ttl: this.#knownTtl, value: Promise.resolve<KnownFolder[]>([]) };
      // A lookup that failed or hit a drive that wasn't responding is retried soon, not in 5 minutes.
      entry.value = this.#knownFolders().then(
        (r) => {
          if (Array.isArray(r)) return r;
          if (!r.complete) entry.ttl = this.#knownRetry;
          return r.folders;
        },
        () => {
          entry.ttl = this.#knownRetry;
          return [] as KnownFolder[];
        },
      );
      this.#knownCache = entry;
    }
    const [drives, shortcuts] = await Promise.all([this.#drivesCache.value, this.#knownCache.value]);
    return { drives, shortcuts };
  }

  async list(q: ListQuery): Promise<ListResult> {
    const dir = validateWindowsPath(q.path);
    const sort = q.sort ?? 'name';
    const order = q.order ?? defaultOrder(sort);
    const limit = Math.min(Math.max(1, Math.trunc(q.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
    let after: SortFields | null = null;
    if (q.cursor !== undefined && q.cursor !== '') {
      after = decodeCursor(q.cursor, sort, order);
      if (!after) throw new ApiError(400, 'invalid_cursor', 'Invalid cursor for this sort');
    }

    let st: StatLike;
    try {
      st = await this.#statOf(dir);
    } catch (err) {
      throw fsError(err, dir);
    }
    if (!st.isDirectory()) throw new ApiError(400, 'not_a_directory', `Not a folder: ${dir}`);

    const rows = await this.#rows(dir, st.mtimeMs, after !== null);
    const visible = q.showHidden ? rows : rows.filter((r) => !r.hidden);
    const page = paginate(visible, sort, order, limit, after);
    return {
      path: dir,
      parent: parentOf(dir),
      items: page.items.map(publicEntry),
      nextCursor: page.nextCursor,
      total: visible.length,
    };
  }

  async stat(rawPath: string): Promise<StatResult> {
    const path = validateWindowsPath(rawPath);
    let st: StatLike;
    try {
      st = await this.#statOf(path);
    } catch (err) {
      throw fsError(err, path);
    }
    const parent = parentOf(path);
    const name = baseName(path);
    let hidden = false;
    if (parent) {
      let parentMtime: number | undefined;
      try {
        parentMtime = (await this.#statOf(parent)).mtimeMs;
      } catch {
        parentMtime = undefined;
      }
      const names = await waitAtMost(
        this.#hidden.read(parent, parentMtime).catch(() => HIDDEN_UNKNOWN),
        this.#hiddenWaitMs,
      );
      hidden = names !== TIMED_OUT && names.has(name.toLowerCase());
    }
    const row = toRow(path, name, st, hidden);
    return { ...publicEntry(row), parent, createdAt: iso(st.birthtimeMs) };
  }

  /** Drops every cache (tests, shutdown). */
  clear(): void {
    this.#listings.clear();
    this.#cachedRows = 0;
    this.#pending.clear();
    this.#drivesCache = null;
    this.#knownCache = null;
    this.#hidden.clear();
  }

  #statOf(path: string): Promise<StatLike> {
    return this.#gate.run(path, () => this.#fs.stat(path));
  }

  /** Rows of `dir`: a cached snapshot, the scan already running for it, or a new scan. */
  #rows(dir: string, mtimeMs: number, nextPage: boolean): Promise<Row[]> {
    const key = pathKey(dir);
    const ttl = nextPage ? this.#pageTtl : this.#listTtl;
    const hit = this.#listings.get(key);
    if (hit && hit.mtimeMs === mtimeMs && this.#now() - hit.at < ttl) return Promise.resolve(hit.rows);

    const pending = this.#pending.get(key);
    if (pending && pending.mtimeMs === mtimeMs) return pending.promise;

    const promise = this.#scan(dir, key, mtimeMs).finally(() => {
      if (this.#pending.get(key)?.promise === promise) this.#pending.delete(key);
    });
    this.#pending.set(key, { mtimeMs, promise });
    return promise;
  }

  async #scan(dir: string, key: string, mtimeMs: number): Promise<Row[]> {
    const at = this.#now();
    // Asked in parallel with readdir; a failing or slow reader just means "nothing is hidden".
    const hiddenP = this.#hidden.read(dir, mtimeMs).catch(() => HIDDEN_UNKNOWN);
    let names: string[];
    try {
      names = await this.#gate.run(dir, () => this.#fs.readdir(dir));
    } catch (err) {
      throw fsError(err, dir);
    }
    const got = await waitAtMost(hiddenP, this.#hiddenWaitMs);
    const hidden = got === TIMED_OUT ? HIDDEN_UNKNOWN : got;

    const rows = await mapPool(names, this.#statConcurrency, async (name): Promise<Row | null> => {
      const path = childPath(dir, name);
      // Names the API could not take back as a path (e.g. "nul", "name.") are left out.
      const checked = checkWindowsPath(path);
      if (!checked.ok || checked.path !== path) return null;
      // A half-written upload (or one left by a crash) is never shown, not even with showHidden.
      if (isUploadTempName(name)) return null;
      const isHidden = hidden.has(name.toLowerCase());
      let entry: LstatLike;
      try {
        // lstat doesn't follow links/junctions, so it only touches this folder's drive. Locked
        // system files and entries we may not read are skipped instead of failing the whole listing.
        entry = await this.#gate.run(path, () => this.#fs.lstat(path));
      } catch (err) {
        if (isNotResponding(err)) throw err; // the drive died mid-listing: fail, don't return a partial list
        return null;
      }
      if (!entry.isSymbolicLink()) return toRow(path, name, entry, isHidden);
      const target = await this.#followLink(path);
      return target ? toRow(path, name, target, isHidden) : null;
    });
    const result = rows.filter((r): r is Row => r !== null);
    // Without the hidden flags the snapshot is incomplete — serve it once, don't cache it.
    if (hidden !== HIDDEN_UNKNOWN) this.#remember(key, { mtimeMs, at, rows: result });
    return result;
  }

  /**
   * stat of a symlink / junction entry, run in the bucket of its target with a short wait. Broken
   * links, unreadable links and targets that don't answer (offline share) → null: the entry is skipped,
   * the listing goes on, and the folder's own drive is never marked stuck by the target.
   */
  async #followLink(path: string): Promise<StatLike | null> {
    let target: string;
    try {
      target = await this.#gate.run(path, () => this.#fs.readlink(path));
    } catch (err) {
      if (isNotResponding(err)) throw err; // reading the link itself only touches this folder's drive
      return null;
    }
    try {
      return await this.#gate.run(path, () => this.#fs.stat(path), {
        bucket: linkBucket(path, target),
        waitMs: this.#linkWaitMs,
      });
    } catch {
      return null;
    }
  }

  #remember(key: string, entry: ListingCacheEntry): void {
    const drop = (k: string) => {
      const old = this.#listings.get(k);
      if (!old) return;
      this.#cachedRows -= old.rows.length;
      this.#listings.delete(k);
    };
    drop(key);
    const now = this.#now();
    for (const [k, e] of this.#listings) if (now - e.at >= this.#pageTtl) drop(k);
    this.#listings.set(key, entry);
    this.#cachedRows += entry.rows.length;
    // Oldest first; the snapshot just added (last in the map) always stays.
    while (this.#listings.size > 1 && (this.#listings.size > this.#listSize || this.#cachedRows > this.#listMaxRows)) {
      drop(this.#listings.keys().next().value!);
    }
  }
}
