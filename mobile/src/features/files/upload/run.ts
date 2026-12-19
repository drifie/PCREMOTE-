/**
 * Sends picked files to a PC folder, one request per file (POST /api/files/upload?dir&conflict=rename):
 * a failure of one file never loses the others, and progress is the share of all bytes sent so far.
 */
import { ApiError, type ApiClient } from '@/shared/api';
import type { UploadedFile } from '../types';
import { sendFile, type PickedFile } from './send';

export type { PickedFile } from './send';

export interface UploadFailure {
  name: string;
  error: unknown;
}

export interface UploadOutcome {
  saved: UploadedFile[];
  /** Files the PC refused one by one (too large, name taken by a folder …) — the rest still went. */
  failures: UploadFailure[];
  /** Why the upload stopped early (PC unreachable, folder gone, no space …); null when it ran to the end. */
  stoppedBy: unknown | null;
  cancelled: boolean;
}

export interface RunOptions {
  signal?: AbortSignal;
  /** Overall 0..1 and how many files are finished (saved or refused). */
  onProgress?: (fraction: number, finished: number) => void;
  /** Each saved file, as soon as the PC confirms it. */
  onSaved?: (file: UploadedFile) => void;
}

/** Errors about one file: skip it and send the next. Anything else (network, folder, disk) stops the upload. */
const PER_FILE = new Set(['file_too_large', 'already_exists', 'is_a_directory', 'file', 'file_prepare', 'no_file']);

export function isCancel(error: unknown, signal?: AbortSignal): boolean {
  return !!signal?.aborted || (error instanceof ApiError && error.code === 'aborted');
}

/** Progress weights: the file sizes; unknown sizes count as the average known size. */
export function weightsOf(files: readonly Pick<PickedFile, 'size'>[]): number[] {
  const known = files.map((f) => f.size).filter((s): s is number => s !== null && s > 0);
  const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  return files.map((f) => (f.size !== null && f.size > 0 ? f.size : avg));
}

export async function runUpload(api: ApiClient, files: readonly PickedFile[], dir: string, opts: RunOptions = {}): Promise<UploadOutcome> {
  const { signal, onProgress, onSaved } = opts;
  const weights = weightsOf(files);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const outcome: UploadOutcome = { saved: [], failures: [], stoppedBy: null, cancelled: false };
  let before = 0;

  for (let i = 0; i < files.length; i++) {
    if (signal?.aborted) {
      outcome.cancelled = true;
      break;
    }
    const file = files[i];
    try {
      // Streams from disk on the iPhone (expo-file-system); Core's XHR upload on web / in mock mode.
      const res = await sendFile(api, file, dir, {
        signal,
        onProgress: (f) => onProgress?.((before + weights[i] * Math.max(0, Math.min(1, f))) / total, i),
      });
      for (const item of res?.items ?? []) {
        outcome.saved.push(item);
        onSaved?.(item);
      }
    } catch (error) {
      if (isCancel(error, signal)) {
        outcome.cancelled = true;
        break;
      }
      if (error instanceof ApiError && PER_FILE.has(error.code)) {
        outcome.failures.push({ name: file.name, error });
      } else {
        outcome.stoppedBy = error;
        break;
      }
    }
    before += weights[i];
    onProgress?.(before / total, i + 1);
  }
  return outcome;
}
