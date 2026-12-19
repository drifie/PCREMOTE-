/**
 * Sending ONE picked file to the PC (POST /api/files/upload?dir&conflict=rename, multipart field "file").
 *
 * On the iPhone it goes through expo-file-system's native upload (URLSession, background session): the multipart body
 * is streamed from disk to a temp file and sent from there, so a multi-GB 4K video never sits in memory (React
 * Native's XHR + FormData builds the whole body in RAM — iOS would kill the app), there is no 30-minute XHR timeout,
 * and the transfer keeps going while the app is in the background. On web (screenshots) and in mock mode — where
 * `api.media()` gives no http(s) URL — it falls back to `api.upload` (Core's XHR client / the mock client).
 *
 * The native uploader names the multipart part after the file on disk (its last path component), and the PC saves it
 * under that name. Picker copies are named "5F3A…-…​.heic", so the file is first moved (a rename inside the app's
 * cache — no copying of gigabytes) into a staging folder under the name the user knows ("IMG_3001.HEIC").
 */
import { Directory, File, Paths, UploadType } from 'expo-file-system';
import { Platform } from 'react-native';
import { emitUnpaired, errorFromResponse } from '@/core/api';
import { ApiError, type ApiClient } from '@/shared/api';
import type { UploadResult } from '../types';

export interface PickedFile {
  /** Local file URI (image picker / document picker copy). */
  uri: string;
  /** The name to save it under on the PC. */
  name: string;
  /** MIME type. */
  type: string;
  /** Bytes, when the picker knew it (weights the overall progress). */
  size: number | null;
  media: 'image' | 'video' | 'file';
}

export interface SendOptions {
  signal?: AbortSignal;
  /** 0..1 of this file. */
  onProgress?: (fraction: number) => void;
}

export const UPLOAD_PATH = '/api/files/upload';

/** Where picked files wait, renamed, while they are sent (one folder per file; all of it is removed afterwards). */
export const STAGING_DIR = 'pc-uploads';

function cancelled(): ApiError {
  return new ApiError(0, 'aborted', 'Upload cancelled.');
}

function unreadable(): ApiError {
  return new ApiError(0, 'file', 'Couldn’t read the file to upload.');
}

/** The native uploader first writes the whole multipart body to a temp file in Caches — fails when the phone is full. */
function unprepared(): ApiError {
  return new ApiError(0, 'file_prepare', 'Couldn’t prepare the file for upload.');
}

/**
 * The name the staged copy gets — and so the name the PC receives (the native uploader sends the file's last path
 * component as the multipart filename). Only what can't arrive intact is replaced: path separators (the PC keeps just
 * the part after the last slash or backslash), the double quote (the filename sits unescaped inside quotes in the part
 * header), control characters, and the rest of what Windows forbids (the PC would turn those into "_" anyway).
 * "#", "%" and spaces are kept: expo-file-system percent-encodes them in the file URI and iOS decodes them back.
 */
export function uploadName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').trim();
  return safe && safe !== '.' && safe !== '..' ? safe : 'file';
}

function parse(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function header(headers: Record<string, string> | undefined, name: string): string | null {
  const key = Object.keys(headers ?? {}).find((k) => k.toLowerCase() === name);
  return key ? (headers as Record<string, string>)[key] : null;
}

/** "file:///…/Caches/" — the app's cache folder, with exactly one trailing slash. */
function cacheRoot(): string {
  return `${Paths.cache.uri.replace(/\/+$/, '')}/`;
}

/** The picked file is a copy inside this app's cache (picker copies are; library originals never are). */
export function isInCache(uri: string): boolean {
  try {
    return uri.startsWith(cacheRoot());
  } catch {
    return false;
  }
}

/** The last path component of a file URI, decoded. */
export function uriName(uri: string): string {
  const last = uri.replace(/\/+$/, '').split('/').pop() ?? '';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** The native streaming path applies: a real iPhone talking to a real PC (an http(s) URL from `api.media`). */
export function canStream(api: ApiClient): boolean {
  if (Platform.OS === 'web' || typeof api.media !== 'function') return false;
  try {
    return /^https?:\/\//i.test(api.media(UPLOAD_PATH, { dir: 'x' }).uri);
  } catch {
    return false;
  }
}

/**
 * The file to hand to the native uploader: the picked file itself when its name on disk already is the name to save
 * under, else a staged copy named so (moved when it is our own cache copy, copied otherwise). `staged` is the folder
 * to remove once the upload is over (null when nothing was staged).
 */
async function stage(file: PickedFile, key: string): Promise<{ source: File; staged: Directory | null }> {
  const name = uploadName(file.name);
  const source = new File(file.uri);
  if (uriName(file.uri) === name) return { source, staged: null };
  const folder = new Directory(Paths.cache, STAGING_DIR, key);
  folder.create({ intermediates: true, idempotent: true });
  const target = new File(folder, name);
  if (isInCache(file.uri)) await source.move(target, { overwrite: true });
  else await source.copy(target, { overwrite: true });
  return { source: target, staged: folder };
}

function removeQuietly(dir: Directory | null) {
  if (!dir) return;
  try {
    if (dir.exists) dir.delete();
  } catch {
    // iOS clears the cache eventually anyway
  }
}

let stageSeq = 0;

async function sendNative(api: ApiClient, file: PickedFile, dir: string, opts: SendOptions): Promise<UploadResult> {
  const { signal, onProgress } = opts;
  if (signal?.aborted) throw cancelled();
  const { uri, headers } = api.media(UPLOAD_PATH, { dir, conflict: 'rename' });

  let source: File;
  let staged: Directory | null = null;
  try {
    ({ source, staged } = await stage(file, `${Date.now().toString(36)}-${++stageSeq}`));
  } catch {
    throw unreadable();
  }

  try {
    let res;
    try {
      res = await source.upload(uri, {
        uploadType: UploadType.MULTIPART,
        fieldName: 'file',
        mimeType: file.type || undefined,
        headers: { Accept: 'application/json', ...headers },
        sessionType: 'background',
        signal,
        onProgress: ({ bytesSent, totalBytes }) => {
          if (totalBytes > 0) onProgress?.(Math.max(0, Math.min(1, bytesSent / totalBytes)));
        },
      });
    } catch (error) {
      const e = error as { name?: string; message?: string } | null;
      if (signal?.aborted || e?.name === 'AbortError' || /cancel/i.test(e?.message ?? '')) throw cancelled();
      // The file vanished before it could be sent (FileSystemUploadTask.swift).
      if (/does not exist/i.test(e?.message ?? '')) throw unreadable();
      // Writing the multipart body to its temp file in Caches failed — almost always a full phone.
      if (/multipart body|cache directory/i.test(e?.message ?? '')) throw unprepared();
      throw new ApiError(0, 'network', 'Upload failed — can’t reach the PC.');
    }
    const body = parse(res.body);
    if (res.status >= 200 && res.status < 300) {
      onProgress?.(1);
      return (body && typeof body === 'object' ? body : { dir, items: [] }) as UploadResult;
    }
    if (res.status === 401) {
      const token = /^Bearer\s+(.+)$/i.exec(header(headers, 'authorization') ?? '')?.[1];
      emitUnpaired(token);
    }
    throw errorFromResponse(res.status, body, '', header(res.headers, 'retry-after'));
  } finally {
    removeQuietly(staged);
  }
}

/** Sends one file; resolves with the PC's answer, throws ApiError (code "aborted" when cancelled). */
export function sendFile(api: ApiClient, file: PickedFile, dir: string, opts: SendOptions = {}): Promise<UploadResult> {
  if (canStream(api)) return sendNative(api, file, dir, opts);
  return api.upload<UploadResult>(UPLOAD_PATH, [{ uri: file.uri, name: file.name, type: file.type }], {
    query: { dir, conflict: 'rename' },
    signal: opts.signal,
    onProgress: opts.onProgress,
  });
}

/**
 * After an upload (whatever its outcome): the picker copies of these files in the app's cache are deleted, and so is
 * the staging folder — a multi-GB video must not stay on the phone. Original library files (outside the cache) are
 * never touched.
 */
export function discardPicked(files: readonly Pick<PickedFile, 'uri'>[]): void {
  if (Platform.OS === 'web') return;
  for (const f of files) {
    if (!isInCache(f.uri)) continue;
    try {
      const copy = new File(f.uri);
      if (copy.exists) copy.delete();
    } catch {
      // already gone
    }
  }
  try {
    removeQuietly(new Directory(Paths.cache, STAGING_DIR));
  } catch {
    // nothing staged
  }
}
