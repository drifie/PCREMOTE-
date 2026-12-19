import { win32 } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { defaultConfig } from '../../shared/config.ts';
import type { KnownFolder, KnownFoldersResult } from '../files/known-folders.ts';

/**
 * Which folders the gallery scans.
 *
 * `defaultConfig()` uses `~\Pictures` and `~\Videos`, but Windows often redirects them (OneDrive
 * backup moves them to `~\OneDrive\Pictures` / `~\OneDrive\Videos`, leaving the old folders missing
 * or empty). When config.json did not set `mediaFolders`, the real locations are read from the
 * user's shell folders (files' resolveKnownFolders: read-only HKCU "User Shell Folders" lookup, then
 * `<home>\<Name>`). A folder that can't be resolved keeps its default path (shown as unavailable).
 *
 * Note: OneDrive "Files On-Demand" placeholders are scanned like normal files, and ffprobe / ffmpeg
 * reading a cloud-only one makes OneDrive download it.
 */

const key = (p: string) => win32.normalize(p).replace(/\\+$/, '').toLowerCase();

/** True when `folders` is exactly the default list (config.json didn't set mediaFolders). */
export function isDefaultMediaFolders(folders: unknown, dataDir: string): boolean {
  const defaults = defaultConfig(dataDir).mediaFolders;
  if (!Array.isArray(folders) || folders.length !== defaults.length) return false;
  return folders.every((f, i) => typeof f === 'string' && key(f) === key(defaults[i]!));
}

export interface ResolveMediaFoldersOptions {
  configured: unknown;
  dataDir: string;
  /** Looks up the user's Known Folders (files' resolveKnownFolders). Only called for the default config. */
  knownFolders: () => Promise<KnownFoldersResult>;
  log: FastifyBaseLogger;
}

/**
 * The configured folders as they are, or — for the default config — the user's real Pictures and
 * Videos folders. Never throws: a failed lookup keeps the defaults.
 */
export async function resolveMediaFolders(opts: ResolveMediaFoldersOptions): Promise<unknown> {
  if (!isDefaultMediaFolders(opts.configured, opts.dataDir)) return opts.configured;
  const [pictures, videos] = defaultConfig(opts.dataDir).mediaFolders as [string, string];
  let found: KnownFolder[] = [];
  try {
    found = (await opts.knownFolders()).folders;
  } catch (err) {
    opts.log.warn({ err: (err as Error)?.message }, 'media: could not look up the Pictures / Videos folders, using the defaults');
  }
  const pick = (id: KnownFolder['id'], fallback: string) => found.find((f) => f.id === id)?.path ?? fallback;
  const roots = [pick('pictures', pictures), pick('videos', videos)];
  if (roots[0] !== pictures || roots[1] !== videos) {
    opts.log.info({ roots }, 'media: using the redirected Pictures / Videos folders');
  }
  return roots;
}
