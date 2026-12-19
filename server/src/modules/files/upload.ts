import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import {
  link as fsLink,
  lstat as fsLstat,
  readdir as fsReaddir,
  realpath as fsRealpath,
  rename as fsRename,
  stat as fsStat,
  statfs as fsStatfs,
  unlink as fsUnlink,
} from 'node:fs/promises';
import { Transform, type Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FileEntry } from './browser.ts';
import { DriveGate, driveOf, notResponding } from './drive-gate.ts';
import { ApiError, fsError } from './errors.ts';
import { numberedName, sanitizeFileName } from './filename.ts';
import { childPath, extensionOf, validateWindowsPath, type RealpathFn } from './paths.ts';
import { findProtectedFolder } from './protected.ts';
import { isUploadTempName, UPLOAD_TEMP_PREFIX, UPLOAD_TEMP_SUFFIX } from './upload-temp.ts';

export { isUploadTempName } from './upload-temp.ts';

/**
 * Files · Upload — saves one incoming file stream into a folder.
 *
 * The data goes to a temp file in the TARGET folder (".pcr-upload-<uuid>.part", same volume, so the
 * final step is a cheap rename / link and a half-written file never appears under the real name),
 * then it is moved to the sanitized name according to the conflict mode:
 *  - rename (default): "photo.jpg" → "photo (1).jpg", "photo (2).jpg", … — never replaces anything,
 *  - fail: 409 already_exists when the name is taken,
 *  - overwrite: replaces an existing FILE (never a folder).
 * "Never replaces" is atomic: the temp file is hard-linked to the final name (fails with EEXIST if
 * taken) and then removed. Volumes without hard links (FAT32 / exFAT USB sticks, some network shares)
 * fall back to check-then-rename.
 * On any failure the temp file is deleted. An upload that sends no data for `idleTimeoutMs` (phone in
 * the background, half-open connection) is stopped with 408 upload_stalled; a target drive that stops
 * writing for that long gives 503 drive_not_responding. Temp files left by a
 * crash are deleted when a later upload goes into the same folder (older than 24 h), and the File
 * browser never lists them.
 */

export type ConflictMode = 'rename' | 'overwrite' | 'fail';

/** One saved file — the same shape as a folder listing row, plus how it got its name. */
export interface UploadedFile extends FileEntry {
  type: 'file';
  size: number;
  /** The name the phone sent (before sanitizing / numbering). */
  originalName: string;
  /** The saved name differs from the sanitized original (numbered because the name was taken). */
  renamed: boolean;
  /** An existing file was replaced (conflict=overwrite). */
  overwritten: boolean;
}

export interface UploadFs {
  /** Exclusive-create write stream ("wx"). */
  createWriteStream(path: string): Writable & { bytesWritten: number };
  link(existing: string, newPath: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  lstat(path: string): Promise<{ isDirectory(): boolean; isSymbolicLink(): boolean; isFile(): boolean; mtimeMs: number }>;
  stat(path: string): Promise<{ isDirectory(): boolean; size: number; mtimeMs: number }>;
  readdir(path: string): Promise<string[]>;
  /** Free space for the current user, in bytes. */
  freeBytes(path: string): Promise<number>;
  realpath: RealpathFn;
}

export const nodeUploadFs: UploadFs = {
  createWriteStream: (p) => createWriteStream(p, { flags: 'wx' }),
  link: (a, b) => fsLink(a, b),
  rename: (a, b) => fsRename(a, b),
  unlink: (p) => fsUnlink(p),
  lstat: (p) => fsLstat(p),
  stat: (p) => fsStat(p),
  readdir: (p) => fsReaddir(p),
  freeBytes: async (p) => {
    const s = await fsStatfs(p);
    return s.bavail * s.bsize;
  },
  realpath: (p) => fsRealpath(p),
};

export interface UploaderOptions {
  fs?: UploadFs;
  gate?: DriveGate;
  /** Folders uploads may never go into (see protected.ts). */
  protectedFolders: readonly string[];
  /** Largest single file (bytes). */
  maxFileBytes: number;
  /** How many numbered names "rename" tries before giving up (default 1000). */
  maxRenameAttempts?: number;
  /** Retries of an overwrite rename that Windows refuses briefly (antivirus / indexer), default 5. */
  renameRetries?: number;
  /** Pause between those retries (ms, grows linearly), default 25. */
  renameRetryDelayMs?: number;
  /** An upload that sends no data for this long is stopped with 408 upload_stalled (default 60 s). */
  idleTimeoutMs?: number;
  /** Temp files older than this are deleted when an upload goes into their folder (default 24 h). */
  staleTempMs?: number;
  /** Clock (tests). */
  now?: () => number;
}

export interface SaveRequest {
  /** Validated, existing target folder (from prepareDir). */
  dir: string;
  /** File name as sent by the phone. */
  filename: string | undefined;
  stream: Readable;
  conflict: ConflictMode;
  /** True when the multipart parser cut the file off at the size limit. */
  truncated?: () => boolean;
}

const errCode = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * link() errors that mean "this volume can't hard-link", not "the name is taken" / "denied".
 * EISDIR: CreateHardLinkW on FAT32 / exFAT fails with ERROR_INVALID_FUNCTION, which libuv maps to
 * EISDIR. (A folder already at the target name gives EEXIST, and the fallback checks with lstat.)
 */
const NO_HARDLINKS = new Set(['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV', 'EINVAL', 'EOPNOTSUPP', 'EISDIR']);
/** A folder is swept for stale temp files at most once per this period. */
const SWEEP_EVERY_MS = 60 * 60 * 1000;

/** Code of the 408 sent when the phone stops sending data mid-upload. */
export const UPLOAD_STALLED = 'upload_stalled';

export function isUploadStalled(err: unknown): boolean {
  return err instanceof ApiError && err.code === UPLOAD_STALLED;
}

/**
 * Pass-through that fails with 408 upload_stalled when no chunk arrives for `ms`. Time spent waiting
 * for our own disk (`out` still has data queued) does not count — only a silent sender does — as
 * long as the disk makes progress: data queued while `out.bytesWritten` did not move for a whole
 * period means the drive stopped answering (USB disk pulled, network drive gone) → 503
 * drive_not_responding. That error also rejects `failed`: a write hung inside the OS never lets
 * the write stream close, so the pipeline would never settle on its own.
 */
function idleWatchdog(ms: number, out: Writable & { bytesWritten: number }, dir: string): { t: Transform; failed: Promise<never> } {
  let timer: NodeJS.Timeout | undefined;
  let fail: (err: ApiError) => void = () => undefined;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  const t = new Transform({
    transform(chunk, _enc, cb) {
      timer?.refresh();
      cb(null, chunk);
    },
    destroy(err, cb) {
      clearTimeout(timer);
      cb(err);
    },
  });
  let lastWritten = out.bytesWritten;
  const fire = () => {
    if (out.writableLength > 0 || t.readableLength > 0) {
      if (out.bytesWritten > lastWritten) {
        lastWritten = out.bytesWritten;
        timer?.refresh();
        return;
      }
      const err = notResponding(driveOf(dir));
      fail(err);
      t.destroy(err);
      return;
    }
    t.destroy(new ApiError(408, UPLOAD_STALLED, `No data received for ${Math.round(ms / 1000)} s; the upload was stopped`));
  };
  timer = setTimeout(fire, ms);
  timer.unref();
  t.once('end', () => clearTimeout(timer));
  return { t, failed };
}

/** fs error → ApiError, with the upload-specific cases (disk full, name taken). */
export function uploadFsError(err: unknown, subject: string): ApiError {
  const code = errCode(err);
  if (code === 'ENOSPC') return new ApiError(507, 'insufficient_storage', `Not enough free space for ${subject}`);
  if (code === 'EEXIST') return new ApiError(409, 'already_exists', `Already exists: ${subject}`);
  if (code === 'EISDIR') return new ApiError(409, 'is_a_directory', `A folder has that name: ${subject}`);
  if (code === 'EROFS') return new ApiError(403, 'access_denied', `Read-only drive: ${subject}`);
  return fsError(err, subject);
}

/** Node fs errors carry an errno code ("ENOSPC", "EPERM", …); parser / stream errors don't. */
function isFsError(err: unknown): boolean {
  const code = errCode(err);
  return typeof code === 'string' && /^E[A-Z]+$/.test(code);
}

/**
 * ApiError → as is; fs error → ApiError; anything else (a multipart parser error from the incoming
 * stream, e.g. "Unexpected end of form" or a premature close) is rethrown unchanged for the route.
 */
function toUploadError(err: unknown, subject: string): unknown {
  if (err instanceof ApiError) return err;
  return isFsError(err) ? uploadFsError(err, subject) : err;
}

export class Uploader {
  readonly #fs: UploadFs;
  readonly #gate: DriveGate;
  readonly #protected: readonly string[];
  readonly #maxFileBytes: number;
  readonly #maxRenameAttempts: number;
  readonly #renameRetries: number;
  readonly #renameRetryDelayMs: number;
  readonly #idleTimeoutMs: number;
  readonly #staleTempMs: number;
  readonly #now: () => number;
  /** Folder key → when it was last swept for stale temp files. */
  readonly #swept = new Map<string, number>();

  constructor(opts: UploaderOptions) {
    this.#fs = opts.fs ?? nodeUploadFs;
    this.#gate = opts.gate ?? new DriveGate();
    this.#protected = opts.protectedFolders;
    this.#maxFileBytes = opts.maxFileBytes;
    this.#maxRenameAttempts = opts.maxRenameAttempts ?? 1000;
    this.#renameRetries = opts.renameRetries ?? 5;
    this.#renameRetryDelayMs = opts.renameRetryDelayMs ?? 25;
    this.#idleTimeoutMs = opts.idleTimeoutMs ?? 60_000;
    this.#staleTempMs = opts.staleTempMs ?? 24 * 60 * 60 * 1000;
    this.#now = opts.now ?? Date.now;
  }

  get maxFileBytes(): number {
    return this.#maxFileBytes;
  }

  /** How long an upload may send nothing before it is stopped with 408 upload_stalled. */
  get idleTimeoutMs(): number {
    return this.#idleTimeoutMs;
  }

  /**
   * Validates the target folder: a valid absolute path (400 invalid_path), existing (404),
   * a folder (400 not_a_directory), not a protected folder (403 protected_folder).
   * Also deletes stale temp files a crashed upload left in that folder (best effort).
   */
  async prepareDir(rawDir: string): Promise<string> {
    const dir = validateWindowsPath(rawDir);
    let isDir: boolean;
    try {
      isDir = (await this.#gate.run(dir, () => this.#fs.stat(dir))).isDirectory();
    } catch (err) {
      throw uploadFsError(err, dir);
    }
    if (!isDir) throw new ApiError(400, 'not_a_directory', `Not a folder: ${dir}`);
    const blocked = await this.#gate.run(dir, () => findProtectedFolder(dir, this.#protected, this.#fs.realpath));
    if (blocked !== null) {
      throw new ApiError(403, 'protected_folder', 'Uploads into the PC Remote program, its data or Windows Startup folders are not allowed');
    }
    await this.sweepStaleTemps(dir);
    return dir;
  }

  /**
   * Deletes ".pcr-upload-*.part" files in `dir` not written to for `staleTempMs` (left by a crash or a
   * forced shutdown mid-upload). An upload in progress keeps its temp file's mtime fresh. Runs at most
   * once an hour per folder; never throws.
   */
  async sweepStaleTemps(dir: string): Promise<number> {
    const now = this.#now();
    const key = dir.toLowerCase();
    const last = this.#swept.get(key);
    if (last !== undefined && now - last < SWEEP_EVERY_MS) return 0;
    if (this.#swept.size >= 1000) this.#swept.clear();
    this.#swept.set(key, now);
    let names: string[];
    try {
      names = await this.#gate.run(dir, () => this.#fs.readdir(dir));
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      if (!isUploadTempName(name)) continue;
      const path = childPath(dir, name);
      try {
        const st = await this.#gate.run(path, () => this.#fs.lstat(path));
        if (!st.isFile() || now - st.mtimeMs < this.#staleTempMs) continue;
        await this.#gate.run(path, () => this.#fs.unlink(path));
        removed++;
      } catch {
        // gone already, locked, or the drive stopped answering — try again next time
      }
    }
    return removed;
  }

  /**
   * 507 insufficient_storage when `bytes` (the request's Content-Length) can't fit on the drive.
   * Unknown free space (statfs failed) is not an error — the write itself would then fail with ENOSPC.
   */
  async checkSpace(dir: string, bytes: number | undefined): Promise<void> {
    if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return;
    let free: number;
    try {
      free = await this.#gate.run(dir, () => this.#fs.freeBytes(dir));
    } catch {
      return;
    }
    if (bytes > free) {
      throw new ApiError(507, 'insufficient_storage', `Not enough free space in ${dir} (${free} bytes free, ${bytes} needed)`);
    }
  }

  /** Streams one file into `dir` and gives it its final name. */
  async save(req: SaveRequest): Promise<UploadedFile> {
    const { dir, conflict } = req;
    const originalName = typeof req.filename === 'string' ? req.filename : '';
    const name = sanitizeFileName(originalName);
    const target = childPath(dir, name);
    // Fail fast before receiving the data when the name is already taken.
    if (conflict === 'fail' && (await this.#exists(target))) {
      throw new ApiError(409, 'already_exists', `Already exists: ${target}`);
    }
    if (conflict === 'overwrite') await this.#assertNotDirectory(target);

    const temp = childPath(dir, `${UPLOAD_TEMP_PREFIX}${randomUUID()}${UPLOAD_TEMP_SUFFIX}`);
    let written = 0;
    let finalPath: string | null = null;
    let overwritten = false;
    try {
      const out = this.#fs.createWriteStream(temp);
      const watchdog = idleWatchdog(this.#idleTimeoutMs, out, dir);
      // Promise.race subscribes to both, so the one that loses never becomes an unhandled rejection.
      await Promise.race([pipeline(req.stream, watchdog.t, out), watchdog.failed]);
      written = out.bytesWritten;
      if (req.truncated?.() || written > this.#maxFileBytes) {
        throw new ApiError(413, 'file_too_large', `File is larger than the ${this.#maxFileBytes}-byte limit`);
      }

      if (conflict === 'rename') {
        for (let n = 0; n < this.#maxRenameAttempts && finalPath === null; n++) {
          const candidate = childPath(dir, n === 0 ? name : numberedName(name, n));
          if (await this.#placeNoClobber(temp, candidate)) finalPath = candidate;
        }
        if (finalPath === null) throw new ApiError(409, 'already_exists', `No free name for ${target}`);
      } else if (conflict === 'fail') {
        if (!(await this.#placeNoClobber(temp, target))) throw new ApiError(409, 'already_exists', `Already exists: ${target}`);
        finalPath = target;
      } else {
        await this.#assertNotDirectory(target);
        overwritten = await this.#exists(target);
        await this.#replace(temp, target);
        finalPath = target;
      }
    } catch (err) {
      if (finalPath === null) await this.#removeTemp(temp);
      throw toUploadError(err, target);
    }

    let mtimeMs = Date.now();
    try {
      const st = await this.#gate.run(finalPath, () => this.#fs.stat(finalPath));
      mtimeMs = st.mtimeMs;
      written = st.size;
    } catch {
      // the file was saved; a failed stat only costs the exact date
    }
    const savedName = finalPath.slice(finalPath.lastIndexOf('\\') + 1);
    return {
      name: savedName,
      path: finalPath,
      type: 'file',
      size: written,
      modifiedAt: new Date(mtimeMs).toISOString(),
      ext: extensionOf(savedName),
      hidden: false,
      originalName,
      renamed: savedName !== name,
      overwritten,
    };
  }

  async #exists(path: string): Promise<boolean> {
    try {
      await this.#gate.run(path, () => this.#fs.lstat(path));
      return true;
    } catch (err) {
      const code = errCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw uploadFsError(err, path);
    }
  }

  async #assertNotDirectory(path: string): Promise<void> {
    let st: { isDirectory(): boolean; isSymbolicLink(): boolean };
    const isADirectory = () => new ApiError(409, 'is_a_directory', `A folder has that name: ${path}`);
    try {
      st = await this.#gate.run(path, () => this.#fs.lstat(path));
    } catch (err) {
      const code = errCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') return;
      throw uploadFsError(err, path);
    }
    if (st.isDirectory()) throw isADirectory();
    // Windows lstat reports a junction / directory symlink as isSymbolicLink() with isDirectory()
    // false, and rename onto it fails with EPERM — follow the link: a link to a folder is a folder.
    // A broken link is left to rename (a file symlink is simply replaced).
    if (st.isSymbolicLink()) {
      let target: { isDirectory(): boolean } | null = null;
      try {
        target = await this.#gate.run(path, () => this.#fs.stat(path));
      } catch {
        target = null;
      }
      if (target?.isDirectory()) throw isADirectory();
    }
  }

  /** Moves temp → target only if target does not exist. False when the name is taken. */
  async #placeNoClobber(temp: string, target: string): Promise<boolean> {
    try {
      await this.#gate.run(target, () => this.#fs.link(temp, target));
    } catch (err) {
      const code = errCode(err);
      if (code === 'EEXIST') return false;
      if (!NO_HARDLINKS.has(code ?? '')) throw err;
      // No hard links on this volume: check, then rename (tiny race window, best available).
      if (await this.#exists(target)) return false;
      await this.#gate.run(target, () => this.#fs.rename(temp, target));
      return true;
    }
    await this.#removeTemp(temp);
    return true;
  }

  /** temp → target, replacing a file; retries briefly while Windows holds the target (EBUSY / EPERM). */
  async #replace(temp: string, target: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.#gate.run(target, () => this.#fs.rename(temp, target));
        return;
      } catch (err) {
        const code = errCode(err);
        if (attempt >= this.#renameRetries || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw err;
        await sleep(this.#renameRetryDelayMs * (attempt + 1));
      }
    }
  }

  async #removeTemp(temp: string): Promise<void> {
    try {
      await this.#gate.run(temp, () => this.#fs.unlink(temp));
    } catch {
      // already gone, or the drive went away — nothing more we can do
    }
  }
}
