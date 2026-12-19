import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { MOCK_PHOTOS } from '@/core/api/mock-media';
import type { MediaFolder, MediaItem, MediaStatus, PlaybackDescriptor } from './types';

/**
 * Media — mock handlers for /api/media/* (shapes from server/src/modules/media/routes.ts + library.ts).
 * The first two days reproduce the approved design (v2-03-files-media.jpg): fjord, city-sunset.mov 0:42, coffee,
 * pug, green hills, café, coast, street-walk.mp4 2:15, Yosemite · Yesterday: mountains, barn + bike, controller …
 * Mock mode maps each item's thumbnail to a bundled photo by a hash of "/api/media/items/<id>" (core mock-media.ts),
 * so ids are picked to land on the photo each tile should show.
 */

const PICTURES = 'C:\\Users\\PC\\Pictures';
const VIDEOS = 'C:\\Users\\PC\\Videos';
const FOLDERS = { camera: `${PICTURES}\\Camera Roll`, trips: `${PICTURES}\\Trips\\Norway 2026`, shots: `${PICTURES}\\Screenshots`, captures: `${VIDEOS}\\Captures` } as const;
type FolderKey = keyof typeof FOLDERS;

interface Spec {
  photo: string;
  name?: string;
  folder?: FolderKey;
  /** Seconds → a video. */
  video?: number;
  w?: number;
  h?: number;
}

/** Day 0 (today) and day 1 (yesterday) exactly as in the design, top-left to bottom-right. */
const DESIGN_DAYS: Spec[][] = [
  [
    { photo: 'p1015', name: 'IMG_2041.HEIC', folder: 'trips' },
    { photo: 'p1067', name: 'city-sunset.mov', folder: 'captures', video: 42, w: 3840, h: 2160 },
    { photo: 'p1060', name: 'IMG_2039.HEIC' },
    { photo: 'p1025', name: 'IMG_2038.HEIC' },
    { photo: 'p1018', name: 'IMG_2036.HEIC', folder: 'trips' },
    { photo: 'p42', name: 'IMG_2035.HEIC' },
    { photo: 'p1050', name: 'IMG_2033.HEIC', folder: 'trips' },
    { photo: 'p57', name: 'street-walk.mp4', folder: 'captures', video: 135, w: 1920, h: 1080 },
    { photo: 'p1043', name: 'IMG_2031.HEIC', folder: 'trips' },
  ],
  [
    { photo: 'p29', name: 'IMG_2027.HEIC', folder: 'trips' },
    { photo: 'p76', name: 'IMG_2026.HEIC' },
    { photo: 'p96', name: 'controller.mp4', folder: 'captures', video: 18, w: 1920, h: 1080 },
    { photo: 'p1016', name: 'IMG_2024.HEIC', folder: 'trips' },
    { photo: 'p1035', name: 'waterfall.mov', folder: 'trips', video: 27, w: 3840, h: 2160 },
    { photo: 'p1074', name: 'IMG_2021.HEIC' },
    { photo: 'p48', name: 'Screenshot 2026-12-17 101544.png', folder: 'shots', w: 2560, h: 1600 },
    { photo: 'p1060', name: 'IMG_2019.HEIC' },
    { photo: 'p42', name: 'IMG_2018.HEIC' },
  ],
];

/** Older days: (days ago, how many). Enough items for two pages (infinite scroll). */
const OLDER_DAYS: [number, number][] = [
  [3, 6],
  [5, 7],
  [9, 12],
  [16, 9],
  [24, 14],
  [38, 11],
  [52, 16],
  [75, 13],
  [110, 18],
  [160, 15],
  [240, 12],
  [400, 10],
];

function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** A 32-hex id whose mock thumbnail is `photo` (same hash as core/api/mock-media.ts). */
function idFor(photo: string, used: Set<string>, seed: number): string {
  const want = MOCK_PHOTOS.indexOf(photo);
  for (let n = seed; ; n++) {
    const id = (n * 2654435761 + 0x5eed).toString(16).padStart(32, '0').slice(-32);
    if (used.has(id)) continue;
    if (want < 0 || fnv(`/api/media/items/${id}`) % MOCK_PHOTOS.length === want) {
      used.add(id);
      return id;
    }
  }
}

interface Seed {
  id: string;
  spec: Spec;
  day: number;
  index: number;
}

let seeds: Seed[] | null = null;

/**
 * Older clips in containers AVPlayer can't open ("<day>-<index>" → extension): the PC converts them to HLS on the GPU,
 * so mock mode and the screenshots show that path too (preparing label, HLS caption).
 */
const CONVERTED_CLIPS: Record<string, 'mkv' | 'avi'> = { '9-1': 'mkv', '52-0': 'avi' };

/** Stable ids + content (built once); dates are computed per request so "Today" stays today. */
function getSeeds(): Seed[] {
  if (seeds) return seeds;
  const used = new Set<string>();
  const out: Seed[] = [];
  let n = 1;
  DESIGN_DAYS.forEach((specs, day) => specs.forEach((spec, index) => out.push({ id: idFor(spec.photo, used, (n += 37)), spec, day, index })));
  let photoCursor = 3;
  let img = 1990;
  for (const [day, count] of OLDER_DAYS) {
    for (let index = 0; index < count; index++) {
      const photo = MOCK_PHOTOS[(photoCursor += 5) % MOCK_PHOTOS.length];
      const isVideo = (day + index) % 7 === 3;
      const spec: Spec = isVideo
        ? { photo, name: `clip-${day}-${index + 1}.${CONVERTED_CLIPS[`${day}-${index}`] ?? 'mp4'}`, folder: 'captures', video: 9 + ((day * 13 + index * 29) % 300), w: 1920, h: 1080 }
        : { photo, name: `IMG_${img--}.HEIC`, folder: day % 3 === 0 ? 'trips' : 'camera' };
      out.push({ id: idFor(photo, used, (n += 37)), spec, day, index });
    }
  }
  seeds = out;
  return out;
}

const DAY_MS = 86_400_000;

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function takenAt(seed: Seed, now: number): string {
  if (seed.day === 0) {
    // Spread today's items between midnight and now, newest first.
    const start = startOfDay(now);
    const span = Math.max(60_000, now - start);
    return new Date(start + span * (1 - (seed.index + 1) / 12)).toISOString();
  }
  const dayStart = startOfDay(now - seed.day * DAY_MS);
  return new Date(dayStart + 19 * 3_600_000 - seed.index * 25 * 60_000).toISOString();
}

function toItem(seed: Seed, now: number): MediaItem {
  const { spec } = seed;
  const video = spec.video !== undefined;
  const folder = FOLDERS[spec.folder ?? 'camera'];
  const name = spec.name ?? `IMG_${seed.id.slice(0, 4)}.HEIC`;
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const at = takenAt(seed, now);
  const w = spec.w ?? 4032;
  const h = spec.h ?? 3024;
  return {
    id: seed.id,
    name,
    path: `${folder}\\${name}`,
    folder,
    type: video ? 'video' : 'photo',
    ext,
    size: video ? Math.round((spec.video ?? 10) * (w > 1920 ? 6_200_000 : 1_400_000)) : 2_100_000 + (fnv(seed.id) % 1_800_000),
    takenAt: at,
    dateSource: 'capture',
    modifiedAt: at,
    width: w,
    height: h,
    durationSec: video ? (spec.video ?? null) : null,
    thumbUrl: `/api/media/items/${seed.id}/thumb?v=${seed.id.slice(-8)}-1`,
    originalUrl: `/api/media/items/${seed.id}/original`,
    playUrl: video ? `/api/media/items/${seed.id}/play` : null,
  };
}

/** The whole mock library, newest first. */
export function mockLibrary(now: number = Date.now()): MediaItem[] {
  return getSeeds()
    .map((s) => toItem(s, now))
    .sort((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt) || (a.id < b.id ? -1 : 1));
}

function isInside(path: string, folder: string): boolean {
  const p = path.toLowerCase();
  const f = folder.toLowerCase().replace(/\\+$/, '');
  return p === f || p.startsWith(`${f}\\`);
}

export function mockFolders(now: number = Date.now()): MediaFolder[] {
  const byFolder = new Map<string, MediaFolder>();
  for (const item of mockLibrary(now)) {
    let f = byFolder.get(item.folder);
    if (!f) {
      const root = isInside(item.folder, VIDEOS) ? VIDEOS : PICTURES;
      f = { path: item.folder, name: item.folder.slice(item.folder.lastIndexOf('\\') + 1), root, count: 0, photoCount: 0, videoCount: 0, latestAt: item.takenAt, coverId: item.id };
      byFolder.set(item.folder, f);
    }
    f.count++;
    if (item.type === 'photo') f.photoCount++;
    else f.videoCount++;
  }
  return [...byFolder.values()];
}

export function mockStatus(now: number = Date.now()): MediaStatus {
  const items = mockLibrary(now);
  const photoCount = items.filter((i) => i.type === 'photo').length;
  return {
    refreshing: false,
    refreshedAt: new Date(now - 4 * 60_000).toISOString(),
    count: items.length,
    photoCount,
    videoCount: items.length - photoCount,
    roots: [
      { path: PICTURES, available: true },
      { path: VIDEOS, available: true },
    ],
    truncated: false,
    lastError: null,
  };
}

/** Codec per mock video: phone/camera clips are HEVC 4K (direct), screen captures H.264, the MKV / AVI clips are converted (HLS). */
export function mockPlayback(item: MediaItem): PlaybackDescriptor {
  const hevc = item.ext === 'mov';
  const hls = item.ext === 'avi' || item.ext === 'mkv';
  const version = item.thumbUrl.slice(item.thumbUrl.indexOf('v=') + 2);
  return {
    id: item.id,
    mode: hls ? 'hls' : 'direct',
    reason: hls ? 'container_not_supported' : 'native',
    url: hls ? `/api/media/items/${item.id}/hls/${version}/index.m3u8` : `/api/media/items/${item.id}/play`,
    contentType: hls ? 'application/vnd.apple.mpegurl' : hevc ? 'video/quicktime' : 'video/mp4',
    durationSec: item.durationSec,
    device: hls ? 'gpu' : null,
    transcode: hls ? { decoder: 'cuda', encoder: 'nvenc', segmentSec: 4, segmentCount: Math.ceil((item.durationSec ?? 4) / 4) } : null,
    video: { codec: hevc ? 'hevc' : 'h264', width: item.width, height: item.height },
    audio: { codec: 'aac' },
  };
}

export const mediaMocks: MockHandlers = {
  'GET /api/media/items': (req) => {
    const type = req.query.type ?? 'all';
    if (!['all', 'photo', 'video'].includes(type)) throw new ApiError(400, 'invalid_request', 'querystring/type must be equal to one of the allowed values');
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100));
    let items = mockLibrary();
    if (type !== 'all') items = items.filter((i) => i.type === type);
    const folder = req.query.folder;
    if (folder !== undefined) {
      if (![PICTURES, VIDEOS].some((r) => isInside(folder, r))) throw new ApiError(404, 'not_found', 'Folder is not in the gallery');
      const recursive = req.query.recursive === 'true';
      items = items.filter((i) => (recursive ? isInside(i.folder, folder) : i.folder.toLowerCase() === folder.toLowerCase()));
    }
    let start = 0;
    if (req.query.cursor !== undefined) {
      start = Number(req.query.cursor);
      if (!Number.isInteger(start) || start < 0) throw new ApiError(400, 'invalid_cursor', 'Invalid cursor');
    }
    const page = items.slice(start, start + limit);
    const next = start + limit < items.length ? String(start + limit) : null;
    return { items: page, nextCursor: next };
  },

  'GET /api/media/items/:id': (req) => {
    const item = mockLibrary().find((i) => i.id === req.params.id);
    if (!item) throw new ApiError(404, 'not_found', 'Media item not found');
    return item;
  },

  // The viewer asks with ?info=true how a video streams (direct file or HLS); mock mode always answers that.
  'GET /api/media/items/:id/play': (req) => {
    const item = mockLibrary().find((i) => i.id === req.params.id);
    if (!item) throw new ApiError(404, 'not_found', 'Media item not found');
    if (item.type !== 'video') throw new ApiError(400, 'not_a_video', 'This item is not a video');
    return mockPlayback(item);
  },

  'GET /api/media/folders': () => ({ items: mockFolders(), nextCursor: null }),

  'GET /api/media/status': () => mockStatus(),

  'POST /api/media/refresh': () => ({ status: 'started' }),
};
