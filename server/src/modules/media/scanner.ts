import { lstat as fsLstat, readdir as fsReaddir, stat as fsStat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { checkWindowsPath, DriveGate, isPathInside } from '../files/index.ts';
import { isDriveNotResponding } from './errors.ts';
import { mediaTypeOf } from './extensions.ts';
import type { MediaType } from './types.ts';

/** A media file found on disk. */
export interface ScannedFile {
  path: string;
  name: string;
  folder: string;
  root: string;
  type: MediaType;
  ext: string;
  size: number;
  mtimeMs: number;
}

export interface ScanResult {
  files: ScannedFile[];
  /** The file limit was hit; the rest was not scanned. */
  truncated: boolean;
  /** Configured roots that could not be read (missing drive, no access, drive not responding…). */
  unavailableRoots: string[];
  /** Folders / files skipped because they could not be read. */
  skipped: number;
  /** Sub-folders whose listing failed this time (locked, permission glitch…): their old items should be kept. */
  unreadableDirs?: string[];
  /** Media files whose lstat failed this time: their old items should be kept. */
  unreadableFiles?: string[];
  /**
   * Roots not fully scanned because the file limit was hit: the root being walked when it was hit and
   * every root after it. Their old items that were not found this time should be kept, not removed.
   */
  incompleteRoots?: string[];
}

interface DirentLike {
  name: string;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}
interface StatLike {
  size: number;
  mtimeMs: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

/** File-system calls the scanner makes (tests can inject fakes). */
export interface ScanFs {
  readdir(path: string): Promise<DirentLike[]>;
  lstat(path: string): Promise<StatLike>;
  stat(path: string): Promise<StatLike>;
}

export const nodeScanFs: ScanFs = {
  readdir: (p) => fsReaddir(p, { withFileTypes: true }),
  lstat: (p) => fsLstat(p),
  stat: (p) => fsStat(p),
};

export interface ScanOptions {
  fs?: ScanFs;
  /** Stop after this many media files (default 200 000). */
  maxFiles?: number;
  /** Do not descend deeper than this below a root (default 32). */
  maxDepth?: number;
  signal?: AbortSignal;
  /**
   * Per-drive fs limits (files' DriveGate). Every readdir / lstat / stat goes through it, so a mapped
   * network drive or sleeping disk that stops answering can hold at most the gate's per-drive slots of
   * Node's threadpool, and the scan gives up on that root instead of hanging. Default: a new gate.
   */
  gate?: DriveGate;
  /** How long one fs call may take before its drive counts as not responding (default 20 s). */
  fsTimeoutMs?: number;
}

/** Folders never worth scanning. */
const SKIP_DIRS = new Set(['$recycle.bin', 'system volume information', 'node_modules', '.git']);
/** lstat calls queued at once (the gate runs at most its per-drive limit of them). */
const STAT_BATCH = 16;

/** The root's drive stopped answering: abandon the root (its old items are kept). */
class RootNotResponding extends Error {}

/**
 * Validates the configured media folders: absolute Windows paths only (files' validator),
 * duplicates removed, and folders inside another configured folder dropped (the outer one covers them).
 */
export function normalizeRoots(raw: unknown): { roots: string[]; rejected: string[] } {
  const list = Array.isArray(raw) ? raw : [];
  const rejected: string[] = [];
  const valid: string[] = [];
  for (const r of list) {
    const c = checkWindowsPath(r);
    if (!c.ok) {
      rejected.push(String(r));
      continue;
    }
    if (!valid.some((v) => v.toLowerCase() === c.path.toLowerCase())) valid.push(c.path);
  }
  const roots = valid.filter((r) => !valid.some((o) => o !== r && isPathInside(r, o)));
  return { roots, rejected };
}

function childOf(dir: string, name: string): string {
  return dir.endsWith('\\') ? dir + name : `${dir}\\${name}`;
}

/**
 * Walks every root recursively for photos and videos. Symlinks and junctions are never followed
 * (no loops, no escaping the media folders); hidden dot-folders and system folders are skipped;
 * unreadable entries are skipped, not fatal.
 */
export async function scanRoots(roots: readonly string[], opts: ScanOptions = {}): Promise<ScanResult> {
  const rawFs = opts.fs ?? nodeScanFs;
  const gate = opts.gate ?? new DriveGate({ maxPerDrive: 1 });
  const timeoutMs = opts.fsTimeoutMs ?? 20_000;
  const maxFiles = opts.maxFiles ?? 200_000;
  const maxDepth = opts.maxDepth ?? 32;
  const files: ScannedFile[] = [];
  const unavailableRoots: string[] = [];
  const unreadableDirs: string[] = [];
  const unreadableFiles: string[] = [];
  let truncated = false;

  // Every fs call is limited per drive and timed out by the gate; "not responding" abandons the root.
  const gated = async <T>(path: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await gate.run(path, fn, timeoutMs);
    } catch (err) {
      if (isDriveNotResponding(err)) throw new RootNotResponding();
      throw err;
    }
  };
  const fs: ScanFs = {
    readdir: (p) => gated(p, () => rawFs.readdir(p)),
    lstat: (p) => gated(p, () => rawFs.lstat(p)),
    stat: (p) => gated(p, () => rawFs.stat(p)),
  };

  const incompleteRoots: string[] = [];
  for (const root of roots) {
    if (truncated) {
      incompleteRoots.push(root); // never reached
      continue;
    }
    if (opts.signal?.aborted) break;
    const filesBefore = files.length;
    const dirsBefore = unreadableDirs.length;
    const filesSkippedBefore = unreadableFiles.length;
    try {
      truncated = await scanRoot(root);
      if (truncated) incompleteRoots.push(root);
    } catch (err) {
      if (!(err instanceof RootNotResponding)) throw err;
      // Drop this root's partial results: the caller keeps everything it knew about the root.
      files.length = filesBefore;
      unreadableDirs.length = dirsBefore;
      unreadableFiles.length = filesSkippedBefore;
      unavailableRoots.push(root);
    }
  }
  return {
    files,
    truncated,
    unavailableRoots,
    skipped: unreadableDirs.length + unreadableFiles.length,
    unreadableDirs,
    unreadableFiles,
    incompleteRoots,
  };

  /** Walks one root; true when the file limit was hit. Throws RootNotResponding. */
  async function scanRoot(root: string): Promise<boolean> {
    try {
      const s = await fs.lstat(root);
      if (!s.isDirectory() || s.isSymbolicLink()) {
        // A configured folder that is itself a junction is resolved once, deliberately.
        const t = await fs.stat(root);
        if (!t.isDirectory()) throw new Error('not a directory');
      }
    } catch (err) {
      if (err instanceof RootNotResponding) throw err;
      unavailableRoots.push(root);
      return false;
    }

    const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
    while (stack.length > 0) {
      if (opts.signal?.aborted) break;
      const { dir, depth } = stack.pop()!;
      let entries: DirentLike[];
      try {
        entries = await fs.readdir(dir);
      } catch (err) {
        if (err instanceof RootNotResponding) throw err;
        if (dir === root) unavailableRoots.push(root);
        else unreadableDirs.push(dir);
        continue;
      }

      const candidates: Array<{ path: string; name: string; ext: string; type: MediaType; viaLink: boolean }> = [];
      for (const e of entries) {
        const name = e.name;
        const path = childOf(dir, name);
        if (e.isDirectory() && !e.isSymbolicLink()) {
          if (name.startsWith('.') || SKIP_DIRS.has(name.toLowerCase())) continue;
          if (depth + 1 <= maxDepth) stack.push({ dir: path, depth: depth + 1 });
          continue;
        }
        const ext = win32.extname(name).slice(1).toLowerCase();
        const type = mediaTypeOf(ext);
        if (!type || name.startsWith('.')) continue;
        // Reparse points (e.g. OneDrive placeholders) can be reported as links: lstat decides below.
        if (e.isFile() || e.isSymbolicLink()) candidates.push({ path, name, ext, type, viaLink: e.isSymbolicLink() });
      }

      for (let i = 0; i < candidates.length; i += STAT_BATCH) {
        if (opts.signal?.aborted) break;
        const batch = candidates.slice(i, i + STAT_BATCH);
        let hung = false;
        const stats = await Promise.all(
          batch.map((c) =>
            fs.lstat(c.path).then(
              (s) => s,
              (err: unknown) => {
                if (err instanceof RootNotResponding) hung = true;
                return null;
              },
            ),
          ),
        );
        if (hung) throw new RootNotResponding();
        for (let j = 0; j < batch.length; j++) {
          const c = batch[j]!;
          const s = stats[j];
          if (!s) {
            unreadableFiles.push(c.path);
            continue;
          }
          if (s.isSymbolicLink() || !s.isFile()) continue;
          if (files.length >= maxFiles) return true;
          files.push({
            path: c.path,
            name: c.name,
            folder: dir,
            root,
            type: c.type,
            ext: c.ext,
            size: s.size,
            mtimeMs: Math.trunc(s.mtimeMs),
          });
        }
      }
    }
    return false;
  }
}
