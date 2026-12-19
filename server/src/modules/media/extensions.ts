import { win32 } from 'node:path';
import type { MediaType } from './types.ts';

/** Photo extensions the gallery indexes (lower case, no dot). */
export const PHOTO_EXTENSIONS: ReadonlySet<string> = new Set(['jpg', 'jpeg', 'png', 'heic', 'webp', 'gif']);
/** Video extensions the gallery indexes (lower case, no dot). */
export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['mp4', 'mov', 'm4v', 'mkv', 'avi', 'webm']);

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  webm: 'video/webm',
};

/** 'photo' / 'video' for a lower-case extension, null for anything else. */
export function mediaTypeOf(ext: string): MediaType | null {
  const e = ext.toLowerCase();
  if (PHOTO_EXTENSIONS.has(e)) return 'photo';
  if (VIDEO_EXTENSIONS.has(e)) return 'video';
  return null;
}

/** MIME type for a media extension; `application/octet-stream` for anything unknown. */
export function contentTypeOf(ext: string): string {
  return CONTENT_TYPES[ext.toLowerCase()] ?? 'application/octet-stream';
}

/** Photo extensions ffmpeg / ffprobe open with their image2 demuxer (gif and heic have their own). */
export const IMAGE2_EXTENSIONS: ReadonlySet<string> = new Set(['jpg', 'jpeg', 'png', 'webp']);

/**
 * Input options that make ffmpeg / ffprobe read `path` literally. Their image2 demuxer treats an input
 * name as a printf-style sequence pattern, so a photo named "a%d.jpg" would open "a1.jpg" instead
 * (another file's thumbnail / capture date). Only needed when the path contains '%'. `-pattern_type`
 * is an image2 option: passing it without `-f image2` fails ("Option pattern_type not found").
 */
export function literalInputArgs(path: string): string[] {
  if (!path.includes('%')) return [];
  const ext = win32.extname(path).slice(1).toLowerCase();
  return IMAGE2_EXTENSIONS.has(ext) ? ['-f', 'image2', '-pattern_type', 'none'] : [];
}
