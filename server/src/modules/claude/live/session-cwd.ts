import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { ApiError } from '../errors.ts';
import { normalizeCwd } from '../prompts/validate.ts';

/** An offline network drive or a sleeping disk can block stat() for a long time. */
export const CWD_STAT_TIMEOUT_MS = 5_000;

/**
 * At most this many stat() calls may be stuck (timed out, still running) at once. fs.stat runs
 * on libuv's threadpool (4 threads by default) and cannot be cancelled: a stuck call holds a
 * thread until Windows gives up (often 20-60 s), and with every thread held all fs work of the
 * whole server (stores, file browser, media) stalls. Keeping this below the pool size leaves
 * threads free for the rest.
 */
export const MAX_STUCK_STATS = 2;

interface InflightStat {
  drive: string;
  promise: Promise<Stats>;
  /** Timed out for some caller and still running. */
  stuck: boolean;
}

/** stat() calls still running, by lower-cased folder (Windows paths are case-insensitive). */
const inflight = new Map<string, InflightStat>();
/** Per drive ('Z:'): number of stuck stat() calls on it. */
const stuckDrives = new Map<string, number>();
let stuckTotal = 0;

const notResponding = () => new ApiError(400, 'cwd_not_accessible', 'Folder did not respond');

function markStuck(entry: InflightStat): void {
  if (entry.stuck) return;
  entry.stuck = true;
  stuckTotal++;
  stuckDrives.set(entry.drive, (stuckDrives.get(entry.drive) ?? 0) + 1);
}

function unmarkStuck(entry: InflightStat): void {
  if (!entry.stuck) return;
  entry.stuck = false;
  stuckTotal--;
  const n = (stuckDrives.get(entry.drive) ?? 1) - 1;
  if (n > 0) stuckDrives.set(entry.drive, n);
  else stuckDrives.delete(entry.drive);
}

/**
 * Starts one stat() per folder: a second request for a folder whose stat is still running shares
 * it instead of blocking another threadpool thread. A drive with a stuck stat (offline network
 * drive, sleeping disk) is not touched again until that stat ends: new requests fail right away.
 */
function sharedStat(cwd: string, statFn: typeof stat): InflightStat {
  const key = cwd.toLowerCase();
  const existing = inflight.get(key);
  if (existing) {
    if (existing.stuck) throw notResponding();
    return existing;
  }
  const drive = cwd.slice(0, 2).toUpperCase();
  if (stuckDrives.has(drive) || stuckTotal >= MAX_STUCK_STATS) throw notResponding();
  let promise: Promise<Stats>;
  try {
    promise = Promise.resolve(statFn(cwd) as Promise<Stats>);
  } catch (err) {
    promise = Promise.reject(err);
  }
  const entry: InflightStat = { drive, promise, stuck: false };
  inflight.set(key, entry);
  const settle = () => {
    if (inflight.get(key) === entry) inflight.delete(key);
    unmarkStuck(entry);
  };
  promise.then(settle, settle);
  return entry;
}

/** Test-only: number of stat() calls still running and of stuck ones. */
export function cwdStatState(): { inflight: number; stuck: number } {
  return { inflight: inflight.size, stuck: stuckTotal };
}

/**
 * Validates the working folder of a new session: an absolute drive path (no UNC, device or
 * relative paths — same rules as saved prompts) that exists and is a directory.
 * Returns the normalized path. Read-only: never creates anything. A folder that does not
 * answer within `timeoutMs` is reported as not accessible instead of hanging the request.
 */
export async function resolveSessionCwd(
  value: unknown,
  statFn: typeof stat = stat,
  timeoutMs: number = CWD_STAT_TIMEOUT_MS,
): Promise<string> {
  const cwd = normalizeCwd(value);
  if (cwd === undefined) throw new ApiError(400, 'invalid_cwd', 'Folder is required');
  let isDir: boolean;
  let timer: NodeJS.Timeout | undefined;
  try {
    const entry = sharedStat(cwd, statFn);
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        markStuck(entry);
        reject(notResponding());
      }, timeoutMs);
    });
    isDir = (await Promise.race([entry.promise, timedOut])).isDirectory();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new ApiError(400, 'cwd_not_found', 'Folder does not exist');
    if (code === 'EACCES' || code === 'EPERM') throw new ApiError(400, 'cwd_not_accessible', 'Folder cannot be opened');
    throw new ApiError(400, 'cwd_not_found', 'Folder cannot be read');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!isDir) throw new ApiError(400, 'cwd_not_directory', 'Path is not a folder');
  return cwd;
}
