/**
 * Viewer data: the opened item (primed by the gallery), how a video streams (direct / HLS), and saving the
 * original to the phone (download with auth headers → iOS share sheet, which offers Save Image / Save Video).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Linking, Platform } from 'react-native';
import { useApi, type ApiClient } from '@/shared/api';
import { useBusEvent } from '@/shared/events';
import { mediaKeys } from '../keys';
import type { MediaItem, PlaybackDescriptor } from '../types';
import { itemVersion, mimeFor, safeFileName, utiFor } from './logic';

/** One item: instant from the gallery's cache, fetched on a deep link. Refreshed when the PC re-indexes. */
export function useViewerItem(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: mediaKeys.item(id), queryFn: ({ signal }) => api.get<MediaItem>(`/api/media/items/${encodeURIComponent(id)}`, { signal }), enabled: !!id, staleTime: 30_000 });
  // The file may have been edited, moved or deleted on the PC: re-check the open item.
  useBusEvent('media.index.updated', () => {
    void qc.invalidateQueries({ queryKey: mediaKeys.item(id), exact: true });
  });
  return query;
}

/**
 * GET /play?info=true: direct file or HLS playlist (+ codec / size for the caption). For HLS the PC answers once the
 * first segment is ready, so this can take a few seconds — the timeout is generous.
 */
export function usePlayDescriptor(item: MediaItem | undefined, enabled: boolean) {
  const api = useApi();
  const id = item?.id ?? '';
  return useQuery({
    queryKey: mediaKeys.play(id, item ? itemVersion(item) : ''),
    queryFn: ({ signal }) => api.get<PlaybackDescriptor>(`/api/media/items/${encodeURIComponent(id)}/play`, { query: { info: true }, signal, timeoutMs: 90_000 }),
    enabled: enabled && !!item && item.type === 'video',
    // A descriptor only changes with the file, and the file version is in the key.
    staleTime: Infinity,
  });
}

/**
 * Download dir in the cache. Emptied before each download, so a file left behind by a killed app never piles up
 * (each saved file is also deleted once the share sheet is done with it).
 */
function freshDownloadDir(): Directory {
  const dir = new Directory(Paths.cache, 'media-downloads');
  try {
    if (dir.exists) dir.delete();
  } catch {
    // A leftover we can't remove is not a reason to fail the save.
  }
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function deleteQuietly(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Cache dir: the system clears it eventually.
  }
}

/** The error a cancelled save rejects with (viewer closed, or Save tapped again). Never shown to the user. */
export class SaveCancelledError extends Error {
  constructor() {
    super('Save cancelled');
    this.name = 'AbortError';
  }
}

export function isSaveCancelled(err: unknown): boolean {
  return err instanceof SaveCancelledError || (err instanceof Error && err.name === 'AbortError');
}

export interface SaveOptions {
  /** Cancels the download; once aborted the share sheet never opens. */
  signal?: AbortSignal;
  /** Download progress 0…1, or null while the size is unknown. */
  onProgress?: (fraction: number | null) => void;
}

/**
 * Download the original with auth headers and open the share sheet. Web: open the file in a new tab.
 * The download can be cancelled (signal); the downloaded copy is deleted when the share sheet closes or it fails.
 */
export async function saveToPhone(api: ApiClient, item: MediaItem, { signal, onProgress }: SaveOptions = {}): Promise<'shared' | 'opened'> {
  const src = api.media(`/api/media/items/${encodeURIComponent(item.id)}/original`);
  if (Platform.OS === 'web') {
    await Linking.openURL(src.uri);
    return 'opened';
  }
  if (signal?.aborted) throw new SaveCancelledError();
  const target = new File(freshDownloadDir(), safeFileName(item.name, `${item.id}.${item.ext || 'bin'}`));
  try {
    const file = await File.downloadFileAsync(src.uri, target, {
      headers: src.headers,
      idempotent: true,
      signal,
      onProgress: onProgress ? ({ bytesWritten, totalBytes }) => onProgress(totalBytes > 0 ? Math.min(1, bytesWritten / totalBytes) : null) : undefined,
    });
    // Closed (or cancelled) while it downloaded: never pop a share sheet over whatever is on screen now.
    if (signal?.aborted) throw new SaveCancelledError();
    if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing isn’t available on this device.');
    if (signal?.aborted) throw new SaveCancelledError();
    // Resolves when the sheet is dismissed (after Save Image / Save Video has copied the file).
    await Sharing.shareAsync(file.uri, { mimeType: mimeFor(item), UTI: utiFor(item), dialogTitle: item.name });
    return 'shared';
  } catch (err) {
    if (signal?.aborted) throw new SaveCancelledError();
    throw err;
  } finally {
    deleteQuietly(target);
  }
}

export interface SaveRequest extends SaveOptions {
  item: MediaItem;
}

export function useSaveMedia() {
  const api = useApi();
  return useMutation({ mutationFn: ({ item, ...opts }: SaveRequest) => saveToPhone(api, item, opts) });
}
