import { lstat as fsLstat, realpath as fsRealpath } from 'node:fs/promises';
import { DriveGate, isRealPathInside } from '../files/index.ts';
import { DRIVE_NOT_RESPONDING, isDriveNotResponding, MediaError, notFound } from './errors.ts';
import type { MediaLibrary } from './library.ts';
import type { MediaRecord } from './types.ts';

export interface SourceStat {
  size: number;
  mtimeMs: number;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface SourceFs {
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<SourceStat>;
}

export const nodeSourceFs: SourceFs = { realpath: (p) => fsRealpath(p), lstat: (p) => fsLstat(p) };

export interface ResolvedSource {
  /**
   * The indexed record, with size / mtime taken from the file *now*. When the file changed since the
   * last scan (`stale`), its codec is unknown (null) until the next refresh probes it again.
   */
  record: MediaRecord;
  /** The file on disk differs (size / mtime) from the index. */
  stale: boolean;
}

function driveNotResponding(err: unknown): MediaError {
  return new MediaError(503, DRIVE_NOT_RESPONDING, (err as Error)?.message || 'The drive is not responding, try again in a moment');
}

/**
 * Looks up an item by id and re-checks it right before it is read: still under a configured media
 * folder after following junctions / symlinks (a folder swapped for a junction since the scan is
 * refused), and still a plain file. Anything else is a plain 404 — never a hint about other paths.
 * The phone only ever sends ids, never paths.
 *
 * The fs calls go through the drive gate: a drive that stopped answering → 503 drive_not_responding
 * instead of a request (and a threadpool thread) hanging.
 */
export async function resolveSource(
  library: MediaLibrary,
  id: string,
  fs: SourceFs = nodeSourceFs,
  gate: DriveGate = new DriveGate({ maxPerDrive: 1 }),
): Promise<ResolvedSource> {
  const record = library.get(id);
  if (!record || !library.isRoot(record.root)) throw notFound();

  let hung: unknown = null;
  const gated = <T>(path: string, fn: () => Promise<T>): Promise<T> =>
    gate.run(path, fn).catch((err: unknown) => {
      if (isDriveNotResponding(err)) hung = err;
      throw err;
    });
  // isRealPathInside never throws (unresolvable → false); a hung drive is told apart via `hung`.
  const inside = await isRealPathInside(
    record.path,
    record.root,
    (p) => gated(p, () => fs.realpath(p)),
    (p) => gated(p, () => fs.lstat(p)),
  );
  if (hung) throw driveNotResponding(hung);
  if (!inside) throw notFound();

  let st: SourceStat | null;
  try {
    st = await gated(record.path, () => fs.lstat(record.path));
  } catch (err) {
    if (isDriveNotResponding(err)) throw driveNotResponding(err);
    st = null;
  }
  if (!st || !st.isFile() || st.isSymbolicLink()) throw notFound('The file is no longer on the PC');

  const size = st.size;
  const mtimeMs = Math.trunc(st.mtimeMs);
  if (size === record.size && mtimeMs === record.mtimeMs) return { record, stale: false };
  return { record: { ...record, size, mtimeMs, codec: null }, stale: true };
}
