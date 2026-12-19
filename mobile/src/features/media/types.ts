/**
 * Media section — API shapes, mirrored from server/src/modules/media/types.ts + library.ts (read-only copies).
 */

export type MediaType = 'photo' | 'video';
/** What the gallery's segmented pill selects (server `type` query: all | photo | video). */
export type MediaFilter = 'all' | MediaType;

/** An item as the phone sees it (GET /api/media/items, /api/media/items/:id). */
export interface MediaItem {
  id: string;
  name: string;
  path: string;
  folder: string;
  type: MediaType;
  ext: string;
  size: number;
  /** ISO-8601. Capture date when known, else the modified time. */
  takenAt: string;
  dateSource: 'capture' | 'modified';
  modifiedAt: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  /** "/api/media/items/<id>/thumb?v=<file version>" — the version is a cache key. */
  thumbUrl: string;
  originalUrl: string;
  /** Videos only: "/api/media/items/<id>/play". */
  playUrl: string | null;
}

/** GET /api/media/folders → { items: MediaFolder[], nextCursor: null } (newest first). */
export interface MediaFolder {
  path: string;
  name: string;
  root: string;
  count: number;
  photoCount: number;
  videoCount: number;
  latestAt: string;
  /** Newest item's id — its thumbnail is the folder cover. */
  coverId: string;
}

/** GET /api/media/status */
export interface MediaStatus {
  refreshing: boolean;
  refreshedAt: string | null;
  count: number;
  photoCount: number;
  videoCount: number;
  roots: { path: string; available: boolean }[];
  truncated: boolean;
  lastError: string | null;
}

/** Live event `media.index.progress` (while new files are probed). */
export interface IndexProgress {
  probed: number;
  total: number;
  count: number;
}

/** POST /api/media/refresh → 202 */
export interface RefreshStarted {
  status: 'started' | 'already_running';
}

/**
 * GET /api/media/items/:id/play?info=true — how the PC will stream a video (server/src/modules/media/playback.ts).
 * `direct`: the file itself (Range). `hls`: the PC converts it (ffmpeg, GPU or CPU); `url` is the VOD playlist.
 */
export interface PlaybackDescriptor {
  id: string;
  mode: 'direct' | 'hls';
  reason: string;
  /** API path to hand to the player: the /play file (direct) or the HLS playlist. */
  url: string;
  contentType: string;
  durationSec: number | null;
  device: 'gpu' | 'cpu' | null;
  transcode: { decoder: 'cuda' | 'cpu'; encoder: 'nvenc' | 'cpu'; segmentSec: number; segmentCount: number } | null;
  video: { codec: string; width: number | null; height: number | null } | null;
  audio: { codec: string } | null;
}
