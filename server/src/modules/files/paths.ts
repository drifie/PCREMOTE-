import { lstat as fsLstat, realpath as fsRealpath } from 'node:fs/promises';
import { win32 } from 'node:path';
import { ApiError } from './errors.ts';

/**
 * Path validation for everything in the Files section (and Download / Upload / Media later).
 *
 * Only plain, absolute Windows paths with a drive letter are accepted ("C:\\Users\\me", "D:/media").
 * Rejected: relative paths, drive-relative paths ("C:foo", "C:"), UNC shares ("\\\\server\\share"),
 * the device / NT namespaces ("\\\\?\\", "\\\\.\\", "\\??\\"), alternate data streams ("C:\\a.txt:x"),
 * characters Windows does not allow in names, exact device names ("CON", "nul", "COM1"),
 * and names ending in a dot or space (Windows silently strips those, which makes paths ambiguous).
 * Names that only start with a device name ("aux.txt", "con.log") are real files on Windows 11 and are allowed.
 *
 * The result is normalized: backslashes, "." / ".." resolved, duplicate separators collapsed,
 * upper-case drive letter, no trailing separator except on a drive root ("C:\\").
 */

/** Longest path Windows supports (extended-length). */
export const MAX_PATH_LENGTH = 32_767;

export type PathCheck = { ok: true; path: string } | { ok: false; reason: string };

const CONTROL_CHARS = /[\u0000-\u001f]/;
const INVALID_CHARS = /[<>"|?*]/;
const DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/;
const RESERVED_BASE = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$|clock\$)$/i;

/**
 * True for names that are exactly a device name ("CON", "nul", "COM1", "LPT¹"), ignoring case and
 * trailing spaces / dots ("CON ", "nul."). Windows 11 treats names with an extension ("aux.txt",
 * "con.log") as normal files, so those are NOT reserved here — they must stay listable and reachable.
 */
export function isReservedName(name: string): boolean {
  return RESERVED_BASE.test(name.replace(/[. ]+$/, ''));
}

/**
 * Conservative variant for names we are about to CREATE (upload sanitizing): also rejects a device
 * name followed by an extension ("nul.txt", "COM1.log", "con .txt"), which older Windows versions
 * and some tools still treat as the device.
 */
export function isReservedNameStrict(name: string): boolean {
  const base = name.split('.')[0]!.trimEnd();
  return RESERVED_BASE.test(base) || isReservedName(name);
}

/** Checks and normalizes a path without throwing. */
export function checkWindowsPath(raw: unknown): PathCheck {
  if (typeof raw !== 'string' || raw.length === 0) return { ok: false, reason: 'path is required' };
  if (raw.length > MAX_PATH_LENGTH) return { ok: false, reason: 'path is too long' };
  if (CONTROL_CHARS.test(raw)) return { ok: false, reason: 'path contains control characters' };

  const twoSeps = /^[\\/]{2}/.test(raw);
  if (twoSeps && /^[\\/]{2}[?.][\\/]/.test(raw)) return { ok: false, reason: 'device paths are not allowed' };
  if (twoSeps) return { ok: false, reason: 'network (UNC) paths are not allowed' };
  if (/^[\\/]\?\?[\\/]/.test(raw)) return { ok: false, reason: 'device paths are not allowed' };
  if (!DRIVE_ABSOLUTE.test(raw)) {
    return { ok: false, reason: 'path must be absolute and start with a drive letter, e.g. C:\\' };
  }
  if (raw.indexOf(':', 2) !== -1) return { ok: false, reason: 'path contains ":" (alternate data streams are not allowed)' };
  if (INVALID_CHARS.test(raw)) return { ok: false, reason: 'path contains characters Windows does not allow' };

  let normalized = win32.normalize(raw);
  // normalize() keeps the root separator; strip a trailing one everywhere else.
  while (normalized.length > 3 && normalized.endsWith('\\')) normalized = normalized.slice(0, -1);
  normalized = normalized[0]!.toUpperCase() + normalized.slice(1);
  if (!/^[A-Z]:\\/.test(normalized)) return { ok: false, reason: 'path must be absolute' };

  const segments = normalized.slice(3).split('\\').filter((s) => s.length > 0);
  for (const seg of segments) {
    if (seg.endsWith('.') || seg.endsWith(' ')) {
      return { ok: false, reason: 'names ending in a dot or space are not allowed' };
    }
    if (isReservedName(seg)) return { ok: false, reason: `"${seg}" is a reserved Windows device name` };
  }
  if (normalized.length > MAX_PATH_LENGTH) return { ok: false, reason: 'path is too long' };
  return { ok: true, path: normalized };
}

/** Validates and normalizes a path, or throws `400 invalid_path`. */
export function validateWindowsPath(raw: unknown): string {
  const r = checkWindowsPath(raw);
  if (!r.ok) throw new ApiError(400, 'invalid_path', `Invalid path: ${r.reason}`);
  return r.path;
}

/** True when the path is a drive root such as "C:\\". Expects a normalized path. */
export function isDriveRoot(path: string): boolean {
  return /^[A-Za-z]:\\$/.test(path);
}

/** Parent folder of a normalized path, or null for a drive root. */
export function parentOf(path: string): string | null {
  if (isDriveRoot(path)) return null;
  return win32.dirname(path);
}

/** Display name: the last segment, or "C:" for a drive root. */
export function baseName(path: string): string {
  if (isDriveRoot(path)) return path.slice(0, 2);
  return win32.basename(path);
}

/** Child path of a normalized folder (no validation of `name` — it comes from readdir). */
export function childPath(dir: string, name: string): string {
  return isDriveRoot(dir) ? dir + name : `${dir}\\${name}`;
}

/** Lower-cased extension without the dot ("" for none). "photo.JPG" → "jpg", ".gitignore" → "". */
export function extensionOf(name: string): string {
  return win32.extname(name).slice(1).toLowerCase();
}

/**
 * True when `child` is `parent` or inside it. Both should be normalized (see checkWindowsPath);
 * Windows paths are compared case-insensitively.
 *
 * LEXICAL ONLY: it compares strings and does not follow junctions or symlinks, so a junction inside
 * `parent` that points elsewhere passes. To confine requests to allowed folders, use isRealPathInside.
 */
export function isPathInside(child: string, parent: string): boolean {
  const c = child.toLowerCase();
  const p = parent.toLowerCase();
  if (c === p) return true;
  const prefix = p.endsWith('\\') ? p : `${p}\\`;
  return c.startsWith(prefix);
}

/** Case-insensitive key for caches keyed by path. */
export function pathKey(path: string): string {
  return path.toLowerCase();
}

/** Resolves junctions / symlinks (injectable for tests). */
export type RealpathFn = (path: string) => Promise<string>;
/** lstat without following links; only success / error code matters (injectable for tests). */
export type LstatFn = (path: string) => Promise<unknown>;

function normalizeReal(p: string): string {
  let n = win32.normalize(p);
  if (/^\\\\\?\\[A-Za-z]:\\/.test(n)) n = n.slice(4); // "\\?\C:\x" → "C:\x"
  while (n.length > 3 && n.endsWith('\\')) n = n.slice(0, -1);
  return n;
}

const errCode = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code;
const isMissing = (err: unknown) => errCode(err) === 'ENOENT' || errCode(err) === 'ENOTDIR';

/**
 * Real (link-resolved) path of `path`. When it does not exist yet (an upload target), the nearest
 * existing ancestor is resolved and the missing segments are appended. Null when nothing resolves.
 *
 * A dangling symlink / junction also makes realpath fail with ENOENT, but it EXISTS (lstat finds
 * it) and points somewhere we can't see — possibly outside, and creating its target later would
 * move the path there. So a part only counts as "not created yet" when lstat says it is missing too;
 * otherwise the result is null (= not inside).
 */
async function realpathOrAncestor(path: string, realpath: RealpathFn, lstat: LstatFn): Promise<string | null> {
  const tail: string[] = [];
  let current = path;
  for (;;) {
    try {
      const real = normalizeReal(await realpath(current));
      return tail.length === 0 ? real : win32.join(real, ...tail.reverse());
    } catch (err) {
      if (!isMissing(err)) return null;
      try {
        await lstat(current);
        return null; // exists but can't be resolved: a dangling link / junction
      } catch (lerr) {
        if (!isMissing(lerr)) return null;
      }
      const parent = parentOf(current);
      if (parent === null) return null;
      tail.push(win32.basename(current));
      current = parent;
    }
  }
}

/**
 * Like isPathInside, but follows junctions and symlinks on both sides first (fs.realpath), so a
 * junction under an allowed folder that points outside it is NOT inside. A `child` that does not
 * exist yet is checked through its nearest existing ancestor; a dangling link / junction on the way
 * is never treated as "not created yet" (→ false). `parent` must exist. Both the lexical and the
 * resolved check must pass. Both arguments must already be validated (checkWindowsPath).
 * Never throws: anything unresolvable → false.
 */
export async function isRealPathInside(
  child: string,
  parent: string,
  realpath: RealpathFn = fsRealpath,
  lstat: LstatFn = fsLstat,
): Promise<boolean> {
  if (!isPathInside(child, parent)) return false; // cheap lexical pre-check
  const [c, p] = await Promise.all([
    realpathOrAncestor(child, realpath, lstat),
    realpath(parent).then(normalizeReal, () => null),
  ]);
  if (c === null || p === null) return false;
  return isPathInside(c, p);
}
