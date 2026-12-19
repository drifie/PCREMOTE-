/**
 * Save: take a fresh full-resolution capture of the PC screen, download it (auth headers) into the cache, and open
 * the iOS share sheet — "Save Image" puts it in Photos, or send it anywhere. The previous save's file is cleared at
 * the start of the next one (the share sheet may still be reading it when shareAsync resolves).
 * Tied to Screen Peek's lifetime: closing it cancels the download and no share sheet pops up over whatever is on
 * screen by then. A capture that stalls is cancelled after SAVE_TIMEOUT_MS with an error toast.
 */
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { haptic, toast } from '@/core/ui';
import { useApi } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { SAVE_MAX_WIDTH, SAVE_QUALITY } from '../keys';
import { saveErrorMessage, saveFileName } from './peek-format';

const SAVE_DIR = 'pc-screen';
/** Longest wait for the full-resolution capture + download. */
export const SAVE_TIMEOUT_MS = 30_000;

export function useSaveScreen() {
  const api = useApi();
  const { pcName } = useConnection();
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  /** The running save; aborted when Screen Peek closes. */
  const ctrl = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ctrl.current?.abort();
    };
  }, []);

  const save = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    haptic('light');
    const abort = new AbortController();
    ctrl.current = abort;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, SAVE_TIMEOUT_MS);
    // Closed while saving: say nothing, share nothing.
    const closed = () => abort.signal.aborted && !timedOut;
    try {
      if (Platform.OS === 'web' || !(await Sharing.isAvailableAsync().catch(() => false))) {
        if (!closed()) toast.info('Saving works in the iPhone app');
        return;
      }
      let file: File;
      try {
        const dir = new Directory(Paths.cache, SAVE_DIR);
        dir.create({ intermediates: true, overwrite: true });
        const { uri, headers } = api.media('/api/pc/screen', { maxWidth: SAVE_MAX_WIDTH, quality: SAVE_QUALITY, t: Date.now() });
        file = await File.downloadFileAsync(uri, new File(dir, saveFileName(pcName, new Date())), { headers, idempotent: true, signal: abort.signal });
      } catch (err) {
        if (closed()) return;
        haptic('error');
        toast.error('Couldn’t save the screen', timedOut ? `${pcName || 'Your PC'} took too long to send the screen. Try again.` : saveErrorMessage(err, pcName));
        return;
      }
      if (abort.signal.aborted) return;
      clearTimeout(timer); // the share sheet stays up as long as the owner wants
      haptic('success');
      try {
        await Sharing.shareAsync(file.uri, { mimeType: 'image/jpeg', UTI: 'public.jpeg', dialogTitle: 'Save screenshot' });
      } catch {
        if (!closed()) toast.error('Couldn’t open the share sheet');
      }
    } finally {
      clearTimeout(timer);
      if (ctrl.current === abort) ctrl.current = null;
      busy.current = false;
      if (mounted.current) setSaving(false);
    }
  }, [api, pcName]);

  return { save, saving };
}
