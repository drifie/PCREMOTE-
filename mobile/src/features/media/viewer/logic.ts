/**
 * Pure viewer logic (tested): title-capsule captions ("LAPTOP · 4K HEVC"), player clock labels, scrubber maths,
 * swipe-to-dismiss thresholds, the swipe list, the stream source and download file names.
 */
import type { ApiClient } from '@/shared/api';
import { formatClock } from '@/core/ui/format';
import { thumbSource, thumbVersion } from '../grid';
import type { MediaFilter, MediaItem, PlaybackDescriptor } from '../types';

/** "4K", "1440p", "1080p", "720p", "480p" from pixel dimensions (either orientation); null when unknown. */
export function qualityLabel(width: number | null | undefined, height: number | null | undefined): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (long >= 3800 || short >= 2100) return '4K';
  if (short >= 1400) return '1440p';
  if (short >= 1000) return '1080p';
  if (short >= 700) return '720p';
  return `${short}p`;
}

const CODECS: Record<string, string> = {
  hevc: 'HEVC',
  h265: 'HEVC',
  h264: 'H.264',
  avc: 'H.264',
  av1: 'AV1',
  vp9: 'VP9',
  vp8: 'VP8',
  mpeg4: 'MPEG-4',
  mpeg2video: 'MPEG-2',
  prores: 'ProRes',
  wmv3: 'WMV',
};

/** ffprobe codec name → what people know it as ("hevc" → "HEVC", "h264" → "H.264"). */
export function codecLabel(codec: string | null | undefined): string | null {
  if (!codec) return null;
  const c = codec.toLowerCase();
  return CODECS[c] ?? c.toUpperCase();
}

/** Megapixels for a photo ("12 MP"), null when the size is unknown. */
export function megapixels(width: number | null, height: number | null): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const mp = (width * height) / 1_000_000;
  return `${mp >= 10 ? Math.round(mp) : Math.round(mp * 10) / 10} MP`;
}

/**
 * Second line of the title capsule: "LAPTOP · 4K HEVC" (video, once the PC said the codec; "4K MOV" before),
 * "LAPTOP · 12 MP HEIC" (photo). Parts that are unknown are left out.
 */
export function captionFor(item: MediaItem, pcName: string | null, play?: PlaybackDescriptor | null): string {
  const ext = item.ext ? item.ext.toUpperCase() : null;
  let detail: string | null;
  if (item.type === 'video') {
    const q = qualityLabel(play?.video?.width ?? item.width, play?.video?.height ?? item.height);
    const codec = codecLabel(play?.video?.codec) ?? ext;
    detail = [q, codec].filter(Boolean).join(' ') || null;
  } else {
    detail = [megapixels(item.width, item.height), ext].filter(Boolean).join(' ') || null;
  }
  return [pcName, detail].filter(Boolean).join(' · ');
}

/** Clock text for a position ("0:12"); NaN / negative → "0:00". */
export function clock(seconds: number): string {
  return formatClock(Number.isFinite(seconds) ? Math.max(0, seconds) : 0);
}

/** Remaining time as the design writes it: "−0:30" (true minus sign). */
export function remainingLabel(current: number, duration: number): string {
  const left = Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - (Number.isFinite(current) ? current : 0)) : 0;
  // Rounded up like iOS: 0:12.25 of 0:42 shows "−0:30", and it only reads "−0:00" at the very end.
  return `−${formatClock(Math.ceil(left - 1e-6))}`;
}

/** 0..1 progress for the scrubber. */
export function progressOf(current: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(current)) return 0;
  return Math.min(1, Math.max(0, current / duration));
}

/** Scrubber touch → seconds: x within a track `width` wide, clamped to [0, duration]. */
export function timeAtX(x: number, width: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0 || width <= 0) return 0;
  return Math.min(1, Math.max(0, x / width)) * duration;
}

/** Skip back / forward, never past the ends. */
export function skipTo(current: number, by: number, duration: number): number {
  const target = (Number.isFinite(current) ? current : 0) + by;
  const max = Number.isFinite(duration) && duration > 0 ? duration : Math.max(0, target);
  return Math.min(max, Math.max(0, target));
}

/** Swipe down to close: far enough, or flicked fast enough downwards. */
export function shouldDismiss(dy: number, vy: number): boolean {
  return dy > 120 || (dy > 40 && vy > 0.9);
}

/** Height of the video transport pill before it has been measured (scrubber + times + buttons + padding). */
export const TRANSPORT_ESTIMATE = 112;
/** Extra room kept clear above the transport, so a press on its top edge never starts swipe-to-close. */
export const CONTROLS_GUARD = 12;

/**
 * Where swipe-to-close may start. While a video's controls are showing, the band from the top of the transport pill
 * down to the screen edge is cut out of the dismiss pan (negative bottom hit slop): a drag that starts on the
 * scrubber or a transport button stays with the control even when the finger drifts down. `undefined` = full screen.
 * `controlsTop` is the measured top edge of the transport (pt from the top of the page), null before layout.
 */
export function dismissHitSlop(o: { video: boolean; chrome: boolean; screenHeight: number; bottomInset: number; controlsTop: number | null }): { bottom: number } | undefined {
  if (!o.video || !o.chrome || o.screenHeight <= 0) return undefined;
  const fromBottom = o.controlsTop !== null && o.controlsTop > 0 && o.controlsTop < o.screenHeight ? o.screenHeight - o.controlsTop : o.bottomInset + 16 + TRANSPORT_ESTIMATE;
  return { bottom: -Math.round(fromBottom + CONTROLS_GUARD) };
}

/** Route params → the gallery list the viewer swipes through. */
export function viewerFilter(type: string | undefined): MediaFilter {
  return type === 'photo' || type === 'video' ? type : 'all';
}

/**
 * The pages the viewer swipes through: the gallery's loaded list when it contains the opened item (deduplicated),
 * else just the item (deep link into an item that isn't on a loaded page). `fromList` says which one it is.
 */
export function viewerPages(list: readonly MediaItem[] | undefined, item: MediaItem | undefined): { pages: MediaItem[]; index: number; fromList: boolean } {
  if (!item) return { pages: [], index: 0, fromList: false };
  if (list && list.length) {
    const seen = new Set<string>();
    const pages = list.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
    const index = pages.findIndex((i) => i.id === item.id);
    if (index >= 0) return { pages, index, fromList: true };
  }
  return { pages: [item], index: 0, fromList: false };
}

/** Load the next gallery page when this close to the end of the loaded list. */
export const PREFETCH_EDGE = 3;
/** Opened item not on a loaded page (deep link / it dropped out): look this many pages further, then stop. */
export const MAX_LOOKUP_PAGES = 2;

/**
 * Should the viewer load the next gallery page? Swiping through the list: when near its end. Item not in the list:
 * only a couple of pages to find it — never walk a 10k-item library one page after another just to open one item.
 */
export function shouldPrefetch(fromList: boolean, remaining: number, lookups: number): boolean {
  return fromList ? remaining <= PREFETCH_EDGE : lookups < MAX_LOOKUP_PAGES;
}

/** The file-version part of an item (from its thumbUrl), "" when unknown — keys the play descriptor. */
export function itemVersion(item: Pick<MediaItem, 'thumbUrl'>): string {
  return thumbVersion(item.thumbUrl) ?? '';
}

/**
 * The still shown for a video before (and behind) the picture: its 512 thumbnail. Mock mode has no real video, so it
 * uses the bundled 16:9 video poster (mock media() maps `?poster` to it) — the real server never sees that query.
 */
export function posterSource(api: ApiClient, item: Pick<MediaItem, 'id' | 'thumbUrl'>, simulated: boolean) {
  if (simulated) return api.media(`/api/media/items/${encodeURIComponent(item.id)}/thumb`, { size: 512, poster: 1 });
  return thumbSource(api, item, 512);
}

/** expo-video source for a descriptor: URL + auth headers, HLS flagged so AVPlayer reads it as a playlist. */
export function streamSource(api: ApiClient, play: PlaybackDescriptor): { uri: string; headers: Record<string, string>; contentType: 'hls' | 'auto' } {
  const src = api.media(play.url);
  return { uri: src.uri, headers: src.headers, contentType: play.mode === 'hls' ? 'hls' : 'auto' };
}

/** While the PC prepares the stream: "Preparing video…", or for HLS "Converting on LAPTOP · GPU". */
export function preparingLabel(play: PlaybackDescriptor | null | undefined, pcName: string | null): string {
  if (play?.mode === 'hls') return `Converting on ${pcName ?? 'your PC'}${play.device ? ` · ${play.device.toUpperCase()}` : ''}`;
  return 'Preparing video…';
}

const MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  webm: 'video/webm',
  wmv: 'video/x-ms-wmv',
};

/** MIME type for the share sheet (so iOS offers "Save Image" / "Save Video"). */
export function mimeFor(item: Pick<MediaItem, 'ext' | 'type'>): string {
  return MIME[item.ext.toLowerCase()] ?? (item.type === 'video' ? 'video/*' : 'image/*');
}

/** iOS UTI for the share sheet. */
export function utiFor(item: Pick<MediaItem, 'ext' | 'type'>): string {
  const ext = item.ext.toLowerCase();
  if (ext === 'mov') return 'com.apple.quicktime-movie';
  if (ext === 'mp4' || ext === 'm4v') return 'public.mpeg-4';
  if (ext === 'jpg' || ext === 'jpeg') return 'public.jpeg';
  if (ext === 'png') return 'public.png';
  if (ext === 'heic') return 'public.heic';
  return item.type === 'video' ? 'public.movie' : 'public.image';
}

/** A file name that is safe on iOS: no path separators or control characters, never empty. */
export function safeFileName(name: string, fallback = 'media'): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned.slice(0, 120) || fallback;
}

/** "14:05" (24-hour, local) for an ISO time; "" when unknown. */
export function timeOfDay(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
