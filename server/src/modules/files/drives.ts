import { statfs as fsStatfs } from 'node:fs/promises';
import { DriveGate, isNotResponding } from './drive-gate.ts';

export interface DriveInfo {
  /** "C:" */
  name: string;
  /** "C:\\" */
  path: string;
  totalBytes: number | null;
  freeBytes: number | null;
}

/** The part of fs.statfs the probe needs (injectable for tests). */
export type StatfsFn = (path: string) => Promise<{ bsize: number; blocks: number; bavail: number }>;

export interface ProbeDrivesOptions {
  statfs?: StatfsFn;
  /** A drive that doesn't answer in time (sleeping network share, empty card reader) is left out. Default 1.5 s. */
  timeoutMs?: number;
  /** Drive letters to try (default A–Z). */
  letters?: string;
  /**
   * Shared with the file browser. A letter whose previous statfs is still running is not probed
   * again until that call finishes, so repeated /roots calls can't pile up hung calls on the
   * threadpool. The probe only stops *waiting* after timeoutMs: a slow drive is not marked stuck
   * (the gate's own stuck threshold applies). Without one, each call uses a fresh gate.
   */
  gate?: DriveGate;
  /**
   * Last good answer per letter (keep one map across calls). A drive that is slow right now but not
   * stuck — USB disk spinning up, C: busy at logon — is shown with its last known sizes instead of
   * disappearing.
   */
  lastKnown?: Map<string, DriveInfo>;
}

function finite(n: number): number | null {
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Drives that exist and answer right now, in letter order. Never throws. */
export async function probeDrives(opts: ProbeDrivesOptions = {}): Promise<DriveInfo[]> {
  const statfs = opts.statfs ?? (fsStatfs as StatfsFn);
  const timeoutMs = opts.timeoutMs ?? 1500;
  const gate = opts.gate ?? new DriveGate();
  const letters = (opts.letters ?? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ').toUpperCase().split('');
  const results = await Promise.all(
    letters.map(async (letter): Promise<DriveInfo | null> => {
      const path = `${letter}:\\`;
      try {
        // Rejects at once while the drive is stuck or an earlier statfs on this letter still runs,
        // and stops waiting after timeoutMs (the call itself goes on; the drive is not marked stuck).
        const s = await gate.run(path, () => statfs(path), { waitMs: timeoutMs, singleFlight: `statfs:${letter}` });
        const info: DriveInfo = {
          name: `${letter}:`,
          path,
          totalBytes: finite(s.blocks * s.bsize),
          freeBytes: finite(s.bavail * s.bsize),
        };
        opts.lastKnown?.set(letter, info);
        return info;
      } catch (err) {
        // Slow but not stuck → last known answer; stuck or a real error (no such drive) → left out.
        if (isNotResponding(err) && !gate.isStuck(path)) return opts.lastKnown?.get(letter) ?? null;
        if (!isNotResponding(err)) opts.lastKnown?.delete(letter);
        return null;
      }
    }),
  );
  return results.filter((d): d is DriveInfo => d !== null);
}
