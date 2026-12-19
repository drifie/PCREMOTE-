/**
 * The one upload in flight (app-wide): what the floating progress capsule shows, and the AbortController that stops
 * it. It lives outside React so browsing to another folder (or back to This PC) never interrupts an upload.
 */
import { useSyncExternalStore } from 'react';
import type { ApiClient } from '@/shared/api';
import { nounFor, type UploadNoun } from './labels';
import { runUpload, type PickedFile, type UploadOutcome } from './run';

export type UploadPhase = 'uploading' | 'done';

export interface UploadState {
  id: number;
  /** Target folder on the PC. */
  dir: string;
  count: number;
  noun: UploadNoun;
  /** 0..1 over all bytes. */
  fraction: number;
  /** Files finished (saved or refused). */
  finished: number;
  phase: UploadPhase;
  /** Demo capsule for mock-mode screenshots: never finishes. */
  demo?: boolean;
}

/** How long "Uploaded 3 photos ✓" stays before the capsule goes away. */
export const DONE_LINGER_MS = 2200;

let state: UploadState | null = null;
let controller: AbortController | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;
const listeners = new Set<() => void>();

function set(next: UploadState | null) {
  state = next;
  for (const l of [...listeners]) l();
}

function patch(id: number, p: Partial<UploadState>) {
  if (state && state.id === id) set({ ...state, ...p });
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getUpload(): UploadState | null {
  return state;
}

export function useUpload(): UploadState | null {
  return useSyncExternalStore(subscribe, getUpload, getUpload);
}

/** An upload is being sent now (a finished one that is still showing its checkmark doesn't count). */
export function isUploading(): boolean {
  return state?.phase === 'uploading';
}

function clearHide() {
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = null;
}

/**
 * Starts sending `files` into `dir`. Resolves with what happened (never rejects); the caller reports it.
 * Only one upload at a time: while one runs this resolves null without starting anything.
 */
export async function startUpload(api: ApiClient, files: readonly PickedFile[], dir: string, noun?: UploadNoun): Promise<UploadOutcome | null> {
  if (isUploading() || !files.length) return null;
  clearHide();
  const id = ++seq;
  const abort = new AbortController();
  controller = abort;
  set({ id, dir, count: files.length, noun: noun ?? nounFor(files.map((f) => f.media)), fraction: 0, finished: 0, phase: 'uploading' });
  const outcome = await runUpload(api, files, dir, {
    signal: abort.signal,
    onProgress: (fraction, finished) => patch(id, { fraction, finished }),
  });
  if (controller === abort) controller = null;
  if (state?.id !== id) return outcome;
  if (outcome.saved.length && !outcome.cancelled && !outcome.stoppedBy && !outcome.failures.length) {
    // Everything arrived: the capsule says so briefly, then goes.
    patch(id, { fraction: 1, finished: files.length, phase: 'done' });
    hideTimer = setTimeout(() => {
      hideTimer = null;
      if (state?.id === id) set(null);
    }, DONE_LINGER_MS);
  } else {
    // Partial / failed / cancelled: a toast explains it; the capsule goes now.
    set(null);
  }
  return outcome;
}

/** Stops the upload in flight. Files already saved stay on the PC. */
export function cancelUpload(): void {
  if (state?.demo) {
    set(null);
    return;
  }
  controller?.abort();
}

/** Mock mode only (screenshots): the design's capsule "Uploading 3 photos · 62%", standing still. */
export function showDemoUpload(dir = 'D:\\Projects'): void {
  if (isUploading()) return;
  clearHide();
  set({ id: ++seq, dir, count: 3, noun: 'photo', fraction: 0.62, finished: 1, phase: 'uploading', demo: true });
}

/** Tests only. */
export function resetUploads(): void {
  controller?.abort();
  controller = null;
  clearHide();
  set(null);
}
