import { mkdir, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TranscodePlan } from './hls-args.ts';
import { segmentName } from './hls-playlist.ts';
import { fileVersion } from './thumbnails.ts';
import type { MediaRecord } from './types.ts';

/**
 * Converted HLS segments on disk: `<dataDir>/media-hls/<id>-<version>/seg-00000.ts …`.
 * The version (size + mtime hash) is part of the folder name, so an edited video never gets old
 * segments. Only ever written inside the data dir; folder names are built from validated ids /
 * versions and integers, never from anything the phone sends as text.
 */

/** "<32 hex id>-<10 hex version>". */
const KEY_RE = /^([0-9a-f]{32})-([0-9a-f]{10})$/;
export const VERSION_PATTERN = '^[0-9a-f]{10}$';
const META_FILE = 'meta.json';

/** Which plan made the segments in a folder (last run wins). */
export interface HlsMeta extends TranscodePlan {
  updatedAt: string;
}

export interface PruneOptions {
  /** Current files by id (removed / changed videos lose their segments). null = don't judge by the index. */
  current: ReadonlyMap<string, Pick<MediaRecord, 'size' | 'mtimeMs'>> | null;
  /** Keys being converted right now: never removed. */
  active: ReadonlySet<string>;
  /** Total size the cache is trimmed to, oldest-used folders first. */
  maxBytes: number;
  /** Folders unused for longer than this are removed. */
  maxAgeMs: number;
  now: number;
}

export interface PruneResult {
  removedDirs: number;
  /** Keys whose folders were removed. */
  removedKeys: string[];
  freedBytes: number;
  totalBytes: number;
}

export function hlsKey(id: string, version: string): string {
  return `${id}-${version}`;
}

export function keyOfRecord(r: Pick<MediaRecord, 'id' | 'size' | 'mtimeMs'>): string {
  return hlsKey(r.id, fileVersion(r));
}

/** Does this key still name the current version of an indexed video? (false for malformed keys) */
export function keyIsCurrent(key: string, current: ReadonlyMap<string, Pick<MediaRecord, 'size' | 'mtimeMs'>>): boolean {
  const m = KEY_RE.exec(key);
  if (!m) return false;
  const rec = current.get(m[1]!);
  return rec !== undefined && fileVersion(rec) === m[2];
}

export class HlsCache {
  readonly root: string;
  /** Last time a key was used (segments served from disk don't change any mtime). */
  #used = new Map<string, number>();

  constructor(root: string) {
    this.root = root;
  }

  dirFor(key: string): string {
    if (!KEY_RE.test(key)) throw new RangeError('invalid HLS cache key');
    return join(this.root, key);
  }

  segmentFile(key: string, index: number): string {
    return join(this.dirFor(key), segmentName(index));
  }

  /** True when the segment is complete on disk (ffmpeg writes .tmp first and renames). */
  async hasSegment(key: string, index: number): Promise<boolean> {
    try {
      const s = await stat(this.segmentFile(key, index));
      return s.isFile() && s.size > 0;
    } catch {
      return false;
    }
  }

  touch(key: string, now: number = Date.now()): void {
    this.#used.set(key, now);
  }

  async prepare(key: string): Promise<string> {
    const dir = this.dirFor(key);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  async writeMeta(key: string, plan: TranscodePlan, now: number = Date.now()): Promise<void> {
    const meta: HlsMeta = { ...plan, updatedAt: new Date(now).toISOString() };
    await writeFile(join(this.dirFor(key), META_FILE), JSON.stringify(meta)).catch(() => undefined);
  }

  async readMeta(key: string): Promise<HlsMeta | null> {
    try {
      const m = JSON.parse(await readFile(join(this.dirFor(key), META_FILE), 'utf8')) as Partial<HlsMeta>;
      if ((m.decoder !== 'cuda' && m.decoder !== 'cpu') || (m.encoder !== 'nvenc' && m.encoder !== 'cpu')) return null;
      return { decoder: m.decoder, encoder: m.encoder, gpuFrames: m.gpuFrames === true, updatedAt: String(m.updatedAt ?? '') };
    } catch {
      return null;
    }
  }

  /** Removes one key's folder (e.g. a removed video whose ffmpeg exited late). Never throws. */
  async remove(key: string): Promise<void> {
    if (!KEY_RE.test(key)) return;
    await rm(join(this.root, key), { recursive: true, force: true }).catch(() => undefined);
    this.#used.delete(key);
  }

  /**
   * Removes folders of deleted / changed videos, folders unused for `maxAgeMs`, then the oldest-used
   * folders until the cache fits `maxBytes`, plus half-written `.tmp` segments of finished runs.
   * Folders being converted are never touched. Never throws.
   */
  async prune(o: PruneOptions): Promise<PruneResult> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return { removedDirs: 0, removedKeys: [], freedBytes: 0, totalBytes: 0 };
    }
    const dirs: Array<{ key: string; bytes: number; usedAt: number }> = [];
    const removedKeys: string[] = [];
    let freedBytes = 0;
    let totalBytes = 0;
    const remove = async (key: string, bytes: number) => {
      await rm(join(this.root, key), { recursive: true, force: true }).catch(() => undefined);
      this.#used.delete(key);
      removedKeys.push(key);
      freedBytes += bytes;
    };

    for (const key of names) {
      const m = KEY_RE.exec(key);
      if (!m) continue;
      const { bytes, newest } = await this.#scan(key, !o.active.has(key));
      if (o.active.has(key)) {
        totalBytes += bytes;
        continue;
      }
      if (o.current && !keyIsCurrent(key, o.current)) {
        await remove(key, bytes);
        continue;
      }
      const usedAt = Math.max(this.#used.get(key) ?? 0, newest);
      if (o.now - usedAt > o.maxAgeMs) {
        await remove(key, bytes);
        continue;
      }
      totalBytes += bytes;
      dirs.push({ key, bytes, usedAt });
    }

    dirs.sort((a, b) => a.usedAt - b.usedAt);
    for (const d of dirs) {
      if (totalBytes <= o.maxBytes) break;
      await remove(d.key, d.bytes);
      totalBytes -= d.bytes;
    }
    return { removedDirs: removedKeys.length, removedKeys, freedBytes, totalBytes };
  }

  /** Size and newest mtime of a folder; removes leftover .tmp files when `cleanTmp`. */
  async #scan(key: string, cleanTmp: boolean): Promise<{ bytes: number; newest: number }> {
    const dir = join(this.root, key);
    let bytes = 0;
    let newest = 0;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return { bytes, newest };
    }
    for (const name of entries) {
      const full = join(dir, name);
      if (cleanTmp && name.endsWith('.tmp')) {
        await unlink(full).catch(() => undefined);
        continue;
      }
      try {
        const s = await stat(full);
        bytes += s.size;
        newest = Math.max(newest, s.mtimeMs);
      } catch {
        // vanished meanwhile
      }
    }
    return { bytes, newest };
  }
}
