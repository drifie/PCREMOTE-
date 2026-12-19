/** Shapes shared by the media section (index records, API items, folder summaries). */

export type MediaType = 'photo' | 'video';
export type MediaTypeFilter = MediaType | 'all';

/** Where `takenAt` came from: a capture-date tag read by ffprobe, or the file's modified time. */
export type DateSource = 'capture' | 'modified';

/** Which decoder made a thumbnail: the NVIDIA GPU (`-hwaccel cuda`) or the CPU. */
export type DecodeDevice = 'cuda' | 'cpu';

/** One indexed file, as kept in memory and in the `media.index` store. */
export interface MediaRecord {
  /** Stable hash of the (case-insensitive) path — see media-id.ts. */
  id: string;
  /** Absolute, normalized Windows path. */
  path: string;
  name: string;
  /** Folder that directly contains the file. */
  folder: string;
  /** The configured media folder the file was found under. */
  root: string;
  type: MediaType;
  /** Lower-case extension without the dot. */
  ext: string;
  size: number;
  mtimeMs: number;
  /** ISO-8601 UTC. Capture date when known, else the modified time. */
  takenAt: string;
  dateSource: DateSource;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  /**
   * ffprobe's codec_name of the first video stream ("h264", "hevc", "prores" …); null when unknown
   * (probe failed / not run). Absent in records stored before it existed — videos are re-probed for it.
   * Decides whether a video can be decoded by NVDEC (CUDA) at all.
   */
  codec?: string | null;
  /** True once ffprobe ran for this size+mtime (success or a per-file failure); false when ffprobe was unavailable. */
  probed: boolean;
}

/** The persisted index (store `media.index`). */
export interface MediaIndexData {
  version: 1;
  refreshedAt: string | null;
  items: MediaRecord[];
}

/** An item as the phone sees it. */
export interface MediaItem {
  id: string;
  name: string;
  path: string;
  folder: string;
  type: MediaType;
  ext: string;
  size: number;
  takenAt: string;
  dateSource: DateSource;
  modifiedAt: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  thumbUrl: string;
  originalUrl: string;
  /** Videos: GET it to play (native file as-is, else a redirect to HLS); `?info=true` describes how. null for photos. */
  playUrl: string | null;
}

/** A folder that directly contains media. */
export interface MediaFolder {
  path: string;
  name: string;
  root: string;
  count: number;
  photoCount: number;
  videoCount: number;
  /** takenAt of the newest item in the folder. */
  latestAt: string;
  /** Id of the newest item (use its thumbnail as the folder cover). */
  coverId: string;
}

export interface RefreshResult {
  count: number;
  added: number;
  removed: number;
  changed: number;
  /** Files probed with ffprobe during this refresh. */
  probed: number;
  /** The scan hit the file limit; some files are not indexed. */
  truncated: boolean;
  /** Configured folders that could not be read (their previous items are kept). */
  unavailableRoots: string[];
  /** Sub-folders / files that could not be read this time (their previous items are kept). */
  unreadable: number;
  refreshedAt: string;
  durationMs: number;
}

export function emptyIndex(): MediaIndexData {
  return { version: 1, refreshedAt: null, items: [] };
}
