/**
 * Notification deep links (Bark taps) → app destinations. Pure, no React / native imports.
 *
 * Accepted (the server builds these — server/src/core/pc-online.ts, modules/claude/notifications/build.ts):
 *   pcremote://claude                    → Claude tab (sessions)
 *   pcremote://claude/session/<id>       → chat /session/<id>   (id: the server's SESSION_ID_RE)
 *   pcremote://pc                        → PC tab
 *   pcremote://files                     → Files tab ("This PC")
 *   pcremote://files?path=<Windows path> → that folder (absolute drive path, checked like the server does)
 * Also the same paths as pcremote:///claude/… (empty host), the Expo Go form exp://host:port/--/claude/…, and a bare
 * "/claude/…" path. Matching is strict: anything else is rejected and never forwarded to the router. Only the
 * `path` query value of a files link is passed on; other query params and #fragments are dropped.
 */

export type DeepLinkTarget =
  | { kind: 'tab'; tab: 'claude' | 'pc' | 'files' }
  | { kind: 'session'; id: string }
  | { kind: 'folder'; path: string };

export type DeepLinkResult =
  /** A known destination. */
  | { kind: 'open'; target: DeepLinkTarget }
  /** The app's root (plain launch, pcremote://) — nothing to open. */
  | { kind: 'root' }
  /** A URL for another app or tool (dev client launcher, http…) — ignore silently. */
  | { kind: 'foreign' }
  /** Our scheme, but not a link we know or a malformed / unsafe one — ignore and tell the user. */
  | { kind: 'rejected'; reason: string };

export const APP_SCHEME = 'pcremote';
/** Same rule as the server's session ids (modules/claude/sessions/session-index.ts). */
export const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/** Longest URL we look at (a folder path of ~2000 characters still fits). */
export const MAX_LINK_LENGTH = 8192;
/** Longest folder path accepted from a link. */
export const MAX_FOLDER_PATH = 4096;

const EXPO_GO_SCHEMES = new Set(['exp', 'exps']);
const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/;
// Raw URLs never contain whitespace or control characters (they arrive percent-encoded).
const RAW_FORBIDDEN = /[\u0000- \u007f-\u009f]/;
const DECODED_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const WINDOWS_INVALID = /[<>"|?*]/;
const DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/;

const reject = (reason: string): DeepLinkResult => ({ kind: 'rejected', reason });
const open = (target: DeepLinkTarget): DeepLinkResult => ({ kind: 'open', target });

/** decodeURIComponent that returns null instead of throwing on malformed escapes. */
function decode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/**
 * A folder path from a link, checked the way the server checks paths (server/src/modules/files/paths.ts) plus no
 * ".." segments at all — a link may only name a folder, never walk out of one. Returns null when unsafe.
 */
export function checkFolderPath(p: string): string | null {
  if (p.length === 0 || p.length > MAX_FOLDER_PATH) return null;
  if (DECODED_CONTROL.test(p)) return null;
  if (!DRIVE_ABSOLUTE.test(p)) return null; // relative, UNC (\\server), device (\\?\) paths
  if (p.indexOf(':', 2) !== -1) return null; // alternate data streams
  if (WINDOWS_INVALID.test(p)) return null;
  const segments = p.slice(3).split(/[\\/]/);
  if (segments.some((s) => s === '..' || s === '.')) return null;
  return p;
}

/** The part of the URL after the scheme that is "ours", as path + query — or a non-'open' result. */
function splitAppPart(raw: string): { path: string; query: string } | DeepLinkResult {
  let rest: string;
  if (raw.startsWith('/')) {
    rest = raw;
  } else {
    const m = SCHEME_RE.exec(raw);
    if (!m) return reject('not a URL');
    const scheme = m[1].toLowerCase();
    rest = m[2];
    if (EXPO_GO_SCHEMES.has(scheme)) {
      // Expo Go: exp://192.168.1.5:8081/--/claude/session/abc — only what follows "/--/" is ours.
      const at = rest.indexOf('/--/');
      if (at === -1) return { kind: 'root' };
      rest = rest.slice(at + 3);
    } else if (scheme === APP_SCHEME) {
      if (!rest.startsWith('//')) return reject('missing //');
      rest = rest.slice(2);
      // The host is the first path segment (pcremote://claude/…); user info or a port is never ours.
      const authority = rest.split(/[/?#]/, 1)[0];
      if (authority.includes('@') || authority.includes(':')) return reject('unexpected user info or port');
    } else {
      return { kind: 'foreign' };
    }
  }
  const hash = rest.indexOf('#');
  if (hash !== -1) rest = rest.slice(0, hash);
  const q = rest.indexOf('?');
  return q === -1 ? { path: rest, query: '' } : { path: rest.slice(0, q), query: rest.slice(q + 1) };
}

function parseQuery(query: string): Map<string, string> | null {
  const out = new Map<string, string>();
  if (!query) return out;
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    // '+' stays a plus: Windows names may contain it, and links are built with encodeURIComponent.
    const key = decode(eq === -1 ? pair : pair.slice(0, eq));
    const value = decode(eq === -1 ? '' : pair.slice(eq + 1));
    if (key === null || value === null) return null;
    if (out.has(key)) return null; // ambiguous: ?path=A&path=B
    out.set(key, value);
  }
  return out;
}

/** Maps a system URL (or path) from a notification tap to a destination. Never throws. */
export function parseDeepLink(raw: unknown): DeepLinkResult {
  if (typeof raw !== 'string') return reject('not a string');
  if (raw.length === 0) return { kind: 'root' };
  if (raw.length > MAX_LINK_LENGTH) return reject('too long');
  if (RAW_FORBIDDEN.test(raw)) return reject('unencoded characters');

  const part = splitAppPart(raw);
  if ('kind' in part) return part;

  const rawSegments = part.path.split('/').filter((s) => s.length > 0);
  const segments: string[] = [];
  for (const s of rawSegments) {
    const d = decode(s);
    if (d === null || d.length === 0 || DECODED_CONTROL.test(d) || d.includes('/') || d.includes('\\')) return reject('bad path segment');
    segments.push(d);
  }
  const query = parseQuery(part.query);
  if (!query) return reject('bad query');

  if (segments.length === 0) return { kind: 'root' };
  const [head, ...tail] = segments;
  switch (head.toLowerCase()) {
    case 'claude': {
      if (tail.length === 0) return open({ kind: 'tab', tab: 'claude' });
      if (tail.length === 2 && tail[0].toLowerCase() === 'session') {
        return SESSION_ID_RE.test(tail[1]) ? open({ kind: 'session', id: tail[1] }) : reject('bad session id');
      }
      return reject('unknown claude link');
    }
    case 'pc':
      return tail.length === 0 ? open({ kind: 'tab', tab: 'pc' }) : reject('unknown pc link');
    case 'files': {
      if (tail.length !== 0) return reject('unknown files link');
      const path = query.get('path');
      if (path === undefined || path === '') return open({ kind: 'tab', tab: 'files' });
      const folder = checkFolderPath(path);
      return folder ? open({ kind: 'folder', path: folder }) : reject('bad folder path');
    }
    default:
      return reject('unknown link');
  }
}

/** The app route a destination opens (also the de-duplication key). */
export function hrefOf(target: DeepLinkTarget): string {
  switch (target.kind) {
    case 'tab':
      return `/${target.tab}`;
    case 'session':
      return `/session/${target.id}`;
    case 'folder':
      return `/files?path=${encodeURIComponent(target.path)}`;
  }
}
