/**
 * Windows path helpers for display and navigation (the server returns normalized absolute paths:
 * "D:\\Projects\\invoice-tool", drive roots "D:\\", network shares "\\\\nas\\share\\x").
 */

/** Case-insensitive identity of a path (Windows), without a trailing backslash except for drive roots. */
export function pathKey(path: string): string {
  return trimSlash(path).toLowerCase();
}

function trimSlash(path: string): string {
  if (/^[A-Za-z]:\\?$/.test(path)) return `${path.slice(0, 2)}\\`;
  return path.length > 1 && path.endsWith('\\') ? path.slice(0, -1) : path;
}

export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** "C:\\" or "C:" */
export function isDriveRoot(path: string): boolean {
  return /^[A-Za-z]:\\?$/.test(path);
}

/** "\\\\host\\share" (the root of a network share). */
function uncRoot(path: string): string | null {
  const m = /^\\\\[^\\]+\\[^\\]+/.exec(path);
  return m ? m[0] : null;
}

/** Display name: last segment, "C:" for a drive root, "share" for a share root. */
export function baseName(path: string): string {
  const p = trimSlash(path);
  if (isDriveRoot(p)) return p.slice(0, 2).toUpperCase();
  const i = p.lastIndexOf('\\');
  return i >= 0 ? p.slice(i + 1) : p;
}

/** Parent folder, or null at a drive / share root. */
export function parentOf(path: string): string | null {
  const p = trimSlash(path);
  if (isDriveRoot(p)) return null;
  const unc = uncRoot(p);
  if (unc && unc.length >= p.length) return null;
  const i = p.lastIndexOf('\\');
  if (i < 0) return null;
  const parent = p.slice(0, i);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}

/** The folders above `path`, nearest first: "D:\\Projects\\a" → ["D:\\Projects", "D:\\"]. */
export function ancestorsOf(path: string): string[] {
  const out: string[] = [];
  let p = parentOf(path);
  while (p !== null && out.length < 64) {
    out.push(p);
    p = parentOf(p);
  }
  return out;
}

/**
 * Large-title text for a folder name: long names end in "…" so the title's chevron stays on screen
 * (Core's tappable LargeTitle doesn't clip by itself — see sharedChangeRequests).
 */
export function fitTitle(name: string, max = 17): string {
  const chars = Array.from(name);
  return chars.length > max + 1 ? `${chars.slice(0, max).join('').trimEnd()}…` : name;
}

/**
 * Mono path caption that fits one line: the end of the path matters most (it names the folder you are in), so a
 * long path keeps its drive and the last folders and drops the middle — "D:\…\src\very-long-folder-name-here".
 * A last folder name that is longer than the line by itself keeps its end: "…folder-name-here".
 */
export function shortPath(path: string, max = 44): string {
  if (Array.from(path).length <= max) return path;
  const parts = path.split('\\').filter(Boolean);
  const head = /^[A-Za-z]:$/.test(parts[0] ?? '') ? `${parts[0]}\\…` : '…';
  let tail = '';
  for (let i = parts.length - 1; i >= 1; i--) {
    const next = `\\${parts[i]}${tail}`;
    if (Array.from(head + next).length > max) break;
    tail = next;
  }
  if (tail) return head + tail;
  const last = Array.from(parts[parts.length - 1] ?? path);
  return `…${last.slice(last.length - (max - 1)).join('')}`;
}

/**
 * Large-title text for a file name: a long name keeps its start and its extension and drops the middle —
 * "invoice-2026…signed.pdf" — so the kind of file stays visible.
 */
export function fitFileName(name: string, max = 19): string {
  const chars = Array.from(name);
  if (chars.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 6 ? Array.from(name.slice(dot)) : [];
  const keep = max - 1 - ext.length;
  const front = Math.ceil(keep * 0.6);
  const back = keep - front;
  const body = chars.slice(0, chars.length - ext.length);
  return `${body.slice(0, front).join('').trimEnd()}…${body.slice(body.length - back).join('')}${ext.join('')}`;
}
