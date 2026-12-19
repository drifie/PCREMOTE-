/** React Query keys for the media section — everything lives under ['media', …] so one invalidate refreshes it all. */
import type { MediaFilter } from './types';

export const mediaKeys = {
  all: ['media'] as const,
  items: (filter: MediaFilter, folder: string | null) => ['media', 'items', filter, folder ?? ''] as const,
  /** One item — the gallery primes it on tap so the viewer opens instantly. */
  item: (id: string) => ['media', 'item', id] as const,
  /** How a video is streamed (direct / HLS), per file version: a changed file is a new descriptor. */
  play: (id: string, version: string) => ['media', 'play', id, version] as const,
  folders: ['media', 'folders'] as const,
  status: ['media', 'status'] as const,
};

/** Items per page (server default 100, max 500). */
export const PAGE_LIMIT = 120;
