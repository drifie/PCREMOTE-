/**
 * Mock-mode media(): web paths to the bundled samples in public/mock/ so screenshots show real pictures.
 *   /api/pc/screen                 → /mock/screen.jpg
 *   …/play, …/hls/…, ?poster       → /mock/video-poster.jpg
 *   anything else (thumb, original, download …) → /mock/photos/p*.jpg, picked by a stable hash so the
 *   thumbnail and the original of the same item show the same photo.
 */
import type { MediaSource, Query } from '@/shared/api';

export const MOCK_PHOTOS = ['p1015', 'p1016', 'p1018', 'p1025', 'p1035', 'p1043', 'p1050', 'p1060', 'p1067', 'p1074', 'p29', 'p42', 'p48', 'p57', 'p76', 'p96'];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Same item → same key: strip the variant suffix of media items, keep the file path of file downloads. */
function itemKey(path: string, query?: Query): string {
  const item = /^(\/api\/media\/items\/[^/]+)/.exec(path);
  if (item) return item[1];
  const p = query?.path;
  return p !== undefined && p !== null ? `${path}?${String(p)}` : path;
}

export function mockMedia(path: string, query?: Query): MediaSource {
  if (path === '/api/pc/screen') return { uri: '/mock/screen.jpg', headers: {} };
  if (/\/play$|\/hls\//.test(path) || query?.poster) return { uri: '/mock/video-poster.jpg', headers: {} };
  const name = MOCK_PHOTOS[hash(itemKey(path, query)) % MOCK_PHOTOS.length];
  return { uri: `/mock/photos/${name}.jpg`, headers: {} };
}
