/**
 * Content-Disposition with an RFC 5987 / RFC 6266 filename:
 *   attachment; filename="Report _2024_.pdf"; filename*=UTF-8''Report%20%E2%80%9C2024%E2%80%9D.pdf
 * `filename` is a plain-ASCII fallback for old clients; `filename*` carries the real (UTF-8) name.
 */

export type DispositionType = 'attachment' | 'inline';

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** RFC 5987 attr-char: ALPHA / DIGIT / "!#$&+-.^_`|~". encodeURIComponent leaves `'()*` alone too — encode them. */
export function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** ASCII-only, quote-safe fallback: non-printable / non-ASCII characters, `"` and `\` become "_". */
export function asciiFallback(name: string): string {
  const s = name.normalize('NFC').replace(/[^\x20-\x7e]|["\\]/gu, '_');
  return s.trim().length > 0 ? s : 'download';
}

/** Header value for sending `filename` (any Unicode, never contains CR/LF or raw quotes in the output). */
export function contentDisposition(filename: string, type: DispositionType = 'attachment'): string {
  // Lone surrogates can't be percent-encoded as UTF-8; replace them first.
  const name = filename.replace(LONE_SURROGATE, '\ufffd');
  const fallback = asciiFallback(name);
  const encoded = encodeRfc5987(name);
  return fallback === name
    ? `${type}; filename="${fallback}"`
    : `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
