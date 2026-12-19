import { win32 } from 'node:path';
import { ApiError } from '../errors.ts';
import { collapseWhitespace } from '../text.ts';
import { CWD_MAX_CHARS, TEXT_MAX_CHARS, TITLE_MAX_CHARS } from './types.ts';

/** Validation for prompt fields. Used by the routes and by any caller of PromptLibrary. */

function codePoints(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Title on one line, trimmed, 1–120 characters. */
export function normalizeTitle(value: unknown): string {
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_title', 'Title must be text');
  const title = collapseWhitespace(value);
  const n = codePoints(title);
  if (n < 1 || n > TITLE_MAX_CHARS) {
    throw new ApiError(400, 'invalid_title', `Title must be 1–${TITLE_MAX_CHARS} characters`);
  }
  return title;
}

/** Text kept exactly as written; must not be blank; ≤50 000 characters. */
export function normalizeText(value: unknown): string {
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_text', 'Text must be text');
  if (!value.trim()) throw new ApiError(400, 'invalid_text', 'Text must not be empty');
  if (value.length > TEXT_MAX_CHARS && codePoints(value) > TEXT_MAX_CHARS) {
    throw new ApiError(400, 'invalid_text', `Text must be at most ${TEXT_MAX_CHARS} characters`);
  }
  return value;
}

/**
 * Optional working folder: an absolute drive path like "C:\\Users\\me\\app", normalized.
 * UNC (\\\\server\\share), device (\\\\?\\, \\\\.\\) and relative paths are rejected.
 * The folder is not required to exist yet — starting a session checks that.
 * Returns undefined for null/empty (= no folder).
 */
export function normalizeCwd(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_cwd', 'Folder must be text');
  const raw = value.trim();
  if (!raw) return undefined;
  if (raw.length > CWD_MAX_CHARS || CONTROL_CHARS.test(raw) || !/^[A-Za-z]:[\\/]/.test(raw)) {
    throw new ApiError(400, 'invalid_cwd', 'Folder must be an absolute path like C:\\Users\\you\\project');
  }
  let cwd = win32.normalize(raw);
  if (cwd.length > 3) cwd = cwd.replace(/[\\]+$/, '');
  if (!/^[A-Za-z]:\\/.test(cwd) || /[<>:"|?*]/.test(cwd.slice(2))) {
    throw new ApiError(400, 'invalid_cwd', 'Folder must be an absolute path like C:\\Users\\you\\project');
  }
  return cwd[0].toUpperCase() + cwd.slice(1);
}
