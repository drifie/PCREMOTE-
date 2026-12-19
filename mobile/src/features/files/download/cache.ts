/**
 * Files from the PC, downloaded into this iPhone's cache (expo-file-system) so Quick Look and the share sheet can use
 * them. One cache folder per file version (path + size + modified date): a file changed on the PC downloads again,
 * the same version opens instantly. iOS may clear the cache when space runs low — then it simply downloads again.
 */
import { Directory, File, Paths } from 'expo-file-system';
import type { MediaSource } from '@/shared/api';
import { pathKey } from '../paths';
import type { FileEntry } from '../types';

export type CacheEntry = Pick<FileEntry, 'name' | 'path' | 'size' | 'modifiedAt'>;

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** Cache folder name of one file version. */
export function cacheKey(entry: CacheEntry): string {
  const id = `${pathKey(entry.path)}|${entry.size ?? ''}|${entry.modifiedAt}`;
  return `${hash(id)}${hash(`${id}#`)}`;
}

/** The file's own name, made safe for a local file URI (characters URIs treat specially become "_"). */
export function localName(name: string): string {
  const safe = name.replace(/[#%?\\/:*"<>|\u0000-\u001f]/g, '_').trim();
  return safe && safe !== '.' && safe !== '..' ? safe : 'file';
}

function folderOf(entry: CacheEntry): Directory {
  return new Directory(Paths.cache, 'pc-files', cacheKey(entry));
}

export function cacheFileOf(entry: CacheEntry): File {
  return new File(folderOf(entry), localName(entry.name));
}

/** The complete cached copy of this version, or null. */
export function cachedCopy(entry: CacheEntry): File | null {
  try {
    const file = cacheFileOf(entry);
    if (!file.exists) return null;
    if (entry.size !== null && file.size !== entry.size) return null;
    return file;
  } catch {
    return null;
  }
}

export interface DownloadProgressOptions {
  /** 0..1 (stays 0 when the size is unknown). */
  onProgress?: (fraction: number, bytes: number) => void;
  signal?: AbortSignal;
}

/** Downloads the file (auth headers from `source`) into the cache. A failed / cancelled download leaves nothing behind. */
export async function downloadToCache(source: MediaSource, entry: CacheEntry, opts: DownloadProgressOptions = {}): Promise<File> {
  const folder = folderOf(entry);
  folder.create({ intermediates: true, idempotent: true });
  const target = new File(folder, localName(entry.name));
  try {
    return await File.downloadFileAsync(source.uri, target, {
      headers: source.headers,
      idempotent: true,
      signal: opts.signal,
      onProgress: ({ bytesWritten, totalBytes }) => {
        const total = totalBytes > 0 ? totalBytes : (entry.size ?? 0);
        opts.onProgress?.(total > 0 ? Math.min(1, bytesWritten / total) : 0, bytesWritten);
      },
    });
  } catch (error) {
    try {
      if (target.exists) target.delete();
    } catch {
      // nothing to clean up
    }
    throw error;
  }
}

/** HTTP status inside expo-file-system's "UnableToDownload" message, if any. */
export function downloadStatus(error: unknown): number | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const m = /\b(?:status(?:\s*code)?|code|HTTP)\D{0,6}([1-5]\d\d)\b/i.exec(message);
  return m ? Number(m[1]) : null;
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  const e = error as { name?: string; code?: string } | null;
  return e?.name === 'AbortError' || e?.code === 'ERR_CANCELED' || e?.code === 'aborted';
}

/** Why a download failed, in words. */
export function downloadErrorMessage(error: unknown, pcName?: string | null): string {
  const pc = pcName || 'your PC';
  switch (downloadStatus(error)) {
    case 401:
      return 'This phone is no longer paired. Pair it again to continue.';
    case 403:
      return 'Windows doesn’t allow reading this file.';
    case 404:
      return 'It may have been moved or deleted on the PC.';
    case 408:
    case 503:
      return `The drive on ${pc} isn’t responding. Try again.`;
    case null:
      return `Can’t reach ${pc}. Make sure it’s on and Tailscale is connected.`;
    default:
      return `Something went wrong on ${pc}. Try again.`;
  }
}
