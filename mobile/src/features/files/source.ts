/**
 * The download URL the image views share (folder-row thumbnail, file-screen picture and inline player).
 * expo-image's disk cache is keyed by URL and never revalidates, so a file re-saved at the same path would keep
 * showing the old picture. The file's version (size + modified time) is part of the URL: a changed file gets a new
 * cache key, an unchanged one still hits the cache between the list and the file screen.
 * The server drops the unknown `v` (Fastify's Ajv removeAdditional) — it only keys the cache.
 */
import type { ApiClient, MediaSource } from '@/shared/api';
import type { FileEntry } from './types';

export function fileVersion(entry: Pick<FileEntry, 'size' | 'modifiedAt'>): string {
  const at = Date.parse(entry.modifiedAt);
  return `${entry.size ?? 0}-${Number.isNaN(at) ? entry.modifiedAt : at}`;
}

export function fileSource(api: ApiClient, entry: Pick<FileEntry, 'path' | 'size' | 'modifiedAt'>): MediaSource {
  return api.media('/api/files/download', { path: entry.path, v: fileVersion(entry) });
}
