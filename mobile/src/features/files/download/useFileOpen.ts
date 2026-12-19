/**
 * Open / share a PC file from the file screen: download it into the cache (with progress, cancellable), then
 * "open" shows it in Quick Look (PDFs, Office files, text, pictures, video …) and "share" opens the iOS share sheet
 * (Save to Files, Save Image, AirDrop, open in another app). Files without a Quick Look preview fall back to sharing.
 */
import * as Sharing from 'expo-sharing';
import type { File } from 'expo-file-system';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform } from 'react-native';
import { haptic, toast } from '@/core/ui';
import { useApi } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { cachedCopy, downloadErrorMessage, downloadToCache, isAbortError, type CacheEntry } from './cache';

export type FileAction = 'open' | 'share';

export interface FileOpenState {
  /** Downloading now: 0..1 and which action runs when it is done. */
  downloading: { fraction: number; bytes: number; action: FileAction } | null;
  /** A complete copy of this version is on the phone. */
  cached: boolean;
  open: () => void;
  share: () => void;
  cancel: () => void;
}

async function shareFile(file: File, name: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync().catch(() => false))) {
    toast.error('Sharing isn’t available', 'This device can’t share files.');
    return;
  }
  await Sharing.shareAsync(file.uri, { dialogTitle: name });
}

export function useFileOpen(entry: CacheEntry | null): FileOpenState {
  const api = useApi();
  const { pcName } = useConnection();
  const [downloading, setDownloading] = useState<FileOpenState['downloading']>(null);
  const [version, setVersion] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const busy = useRef(false);

  // The cache is checked again when the file (its size / date) changes or a download finishes.
  // Memoised on the entry's primitives (not the object, which is new on every list refresh); `version` bumps it
  // after a download.
  const hasEntry = entry !== null;
  const name = entry?.name ?? '';
  const path = entry?.path ?? '';
  const size = entry?.size ?? null;
  const modifiedAt = entry?.modifiedAt ?? '';
  const cached = useMemo(() => {
    void version; // read so a finished download (version + 1) checks the cache again
    return hasEntry && Platform.OS !== 'web' ? cachedCopy({ name, path, size, modifiedAt }) !== null : false;
  }, [hasEntry, name, path, size, modifiedAt, version]);

  // Leaving the screen stops a download nobody will see finish.
  useEffect(() => () => controller.current?.abort(), []);

  const run = useCallback(
    async (action: FileAction) => {
      if (!entry || busy.current) return;
      const source = api.media('/api/files/download', { path: entry.path });
      if (Platform.OS === 'web') {
        // Web preview build (screenshots): let the browser handle it.
        await Linking.openURL(source.uri).catch(() => undefined);
        return;
      }
      busy.current = true;
      try {
        let file = cachedCopy(entry);
        if (!file) {
          const abort = new AbortController();
          controller.current = abort;
          setDownloading({ fraction: 0, bytes: 0, action });
          try {
            file = await downloadToCache(source, entry, {
              signal: abort.signal,
              onProgress: (fraction, bytes) => setDownloading((d) => (d ? { ...d, fraction, bytes } : d)),
            });
          } catch (error) {
            if (!isAbortError(error, abort.signal)) toast.error(`Couldn’t download ${entry.name}`, downloadErrorMessage(error, pcName));
            return;
          } finally {
            if (controller.current === abort) controller.current = null;
            setDownloading(null);
          }
          if (abort.signal.aborted) return;
          setVersion((v) => v + 1);
          haptic('success');
        }
        if (action === 'open' && (await file.canPreview().catch(() => false))) {
          await file.preview({ title: entry.name });
        } else {
          await shareFile(file, entry.name);
        }
      } catch {
        toast.error(action === 'open' ? `Couldn’t open ${entry.name}` : `Couldn’t share ${entry.name}`);
      } finally {
        busy.current = false;
      }
    },
    [api, entry, pcName],
  );

  return {
    downloading,
    cached,
    open: useCallback(() => void run('open'), [run]),
    share: useCallback(() => void run('share'), [run]),
    cancel: useCallback(() => controller.current?.abort(), []),
  };
}
