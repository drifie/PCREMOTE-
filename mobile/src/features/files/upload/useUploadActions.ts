/**
 * "Upload photos" / "Upload files" from the folder's "…" menu: pick → send into the open folder with the floating
 * progress capsule → refresh the folder → report problems in a toast.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { Platform } from 'react-native';
import { useAnnounce } from '@/core/lock';
import { errorMessage, haptic, toast } from '@/core/ui';
import { useApi } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { baseName } from '../paths';
import { refreshFolder } from '../refresh';
import { countOf, nounFor, type UploadNoun } from './labels';
import { pickFiles, pickPhotos } from './pick';
import { uploadReport } from './report';
import { discardPicked } from './send';
import { isUploading, startUpload } from './store';

export type UploadSource = 'photos' | 'files';

/** iOS can't present the picker while the menu's modal is still closing. */
export const MENU_CLOSE_MS = Platform.OS === 'ios' ? 350 : 0;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function useUploadActions(dir: string) {
  const api = useApi();
  const qc = useQueryClient();
  const { pcName } = useConnection();
  // Not read aloud under the Face ID lock (folder names are private); held until the app is unlocked.
  const announce = useAnnounce();

  const begin = useCallback(
    async (source: UploadSource) => {
      if (isUploading()) {
        toast.info('An upload is already running', 'Wait for it to finish, or tap it to stop.');
        return;
      }
      if (MENU_CLOSE_MS) await wait(MENU_CLOSE_MS);
      let files;
      try {
        files = source === 'photos' ? await pickPhotos() : await pickFiles();
      } catch (e) {
        toast.error(source === 'photos' ? 'Couldn’t open your photos' : 'Couldn’t open Files', errorMessage(e));
        return;
      }
      if (!files?.length) return;
      haptic('light');
      const noun: UploadNoun = source === 'files' ? 'file' : nounFor(files.map((f) => f.media));
      let outcome;
      try {
        outcome = await startUpload(api, files, dir, noun);
      } finally {
        // The picker's copies in the app cache (a 4K video can be gigabytes) — sent or not, they're not needed now.
        discardPicked(files);
      }
      if (!outcome) return;
      if (outcome.saved.length) {
        // Now, once (live `files.uploaded` refreshes are coalesced; this one also covers the live connection being down).
        refreshFolder(qc, dir);
      }
      const folder = baseName(dir);
      const report = uploadReport(outcome, files.length, noun, folder, pcName);
      if (report) {
        // A stop the user asked for needs no buzz; a problem does.
        if (report.tone === 'error') haptic('error');
        toast.show(report);
      } else {
        haptic('success');
        announce(`Uploaded ${countOf(files.length, noun)} to ${folder}`);
      }
    },
    [api, qc, dir, pcName, announce],
  );

  return {
    uploadPhotos: useCallback(() => void begin('photos'), [begin]),
    uploadFiles: useCallback(() => void begin('files'), [begin]),
  };
}
