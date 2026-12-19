import { isReservedNameStrict } from './paths.ts';

/**
 * File-name sanitizing for uploads: whatever name the phone sends becomes ONE safe Windows name
 * that stays inside the target folder.
 *
 *  - only the last path segment is kept ("../../x.txt", "C:\\a\\x.txt", "a/b/x.txt" → "x.txt"),
 *  - control characters and invisible bidi / BOM characters are removed (a right-to-left override can
 *    disguise "photo\u202Egpj.exe" as "photoexe.jpg"),
 *  - characters Windows does not allow (<>:"/\|?*) become "_",
 *  - leading / trailing spaces and trailing dots are stripped (Windows drops them silently),
 *  - device names ("CON", "nul.txt", "COM1.log") get a "_" prefix,
 *  - at most 255 UTF-16 units (NTFS limit), keeping the extension and never splitting a surrogate pair,
 *  - nothing left → the fallback name ("upload").
 */

/** Longest file name NTFS accepts (UTF-16 code units). */
export const MAX_NAME_LENGTH = 255;
/** Extensions longer than this are treated as part of the name when truncating / numbering. */
const MAX_EXT_LENGTH = 16;

const CONTROL = /[\u0000-\u001f\u007f]/g;
const INVISIBLE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const INVALID = /[<>:"/\\|?*]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function trimName(s: string): string {
  return s.replace(/^\s+/, '').replace(/[\s.]+$/, '');
}

/** Splits "photo.jpg" → ["photo", ".jpg"]; ".gitignore" and "README" have no extension. */
export function splitExtension(name: string): [base: string, ext: string] {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || name.length - dot > MAX_EXT_LENGTH + 1) return [name, ''];
  return [name.slice(0, dot), name.slice(dot)];
}

/** First `max` UTF-16 units of `s` without cutting a surrogate pair in half. */
function takeUnits(s: string, max: number): string {
  if (s.length <= max) return s;
  let cut = Math.max(0, max);
  const code = s.charCodeAt(cut - 1);
  if (cut > 0 && code >= 0xd800 && code <= 0xdbff) cut--;
  return s.slice(0, cut);
}

/** Shortens `name` to `max` units, keeping its extension. */
export function truncateName(name: string, max: number = MAX_NAME_LENGTH): string {
  if (name.length <= max) return name;
  const [base, ext] = splitExtension(name);
  if (ext.length > 0 && ext.length < max) {
    const shortBase = trimName(takeUnits(base, max - ext.length));
    if (shortBase.length > 0) return shortBase + ext;
  }
  return trimName(takeUnits(name, max));
}

export function sanitizeFileName(raw: string | undefined | null, fallback = 'upload'): string {
  let s = typeof raw === 'string' ? raw : '';
  s = s.replace(LONE_SURROGATE, '').normalize('NFC');
  s = s.replace(CONTROL, '').replace(INVISIBLE, '');
  // keep the last path segment only (both separators — the phone may send either)
  const lastSep = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  if (lastSep >= 0) s = s.slice(lastSep + 1);
  s = s.replace(INVALID, '_');
  s = trimName(s);
  if (s.length === 0 || /^\.+$/.test(s)) s = fallback;
  if (isReservedNameStrict(s)) s = `_${s}`;
  s = truncateName(s);
  return s.length > 0 ? s : fallback;
}

/** "photo.jpg", 2 → "photo (2).jpg" — still at most 255 units (the base is shortened if needed). */
export function numberedName(name: string, n: number): string {
  const [base, ext] = splitExtension(name);
  const suffix = ` (${n})`;
  const room = MAX_NAME_LENGTH - suffix.length - ext.length;
  const shortBase = trimName(takeUnits(base, room));
  return `${shortBase.length > 0 ? shortBase : 'upload'}${suffix}${ext}`;
}
