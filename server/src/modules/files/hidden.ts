import type { FastifyBaseLogger } from 'fastify';
import { pathKey } from './paths.ts';
import type { PowerShellRunner } from './powershell.ts';

/**
 * Which entries of a folder have the Windows "hidden" attribute. Node's fs does not expose file
 * attributes, so the default reader asks PowerShell once per folder and caches the answer.
 */
export interface HiddenReader {
  /**
   * Lower-cased names of the hidden entries in `dir`. Never throws — when the attributes could not
   * be read it returns HIDDEN_UNKNOWN (an empty set: everything shows as not hidden), which is not
   * cached. `dirMtimeMs` invalidates the cache when the folder changed.
   */
  read(dir: string, dirMtimeMs?: number): Promise<ReadonlySet<string>>;
  clear(): void;
}

/** Lists hidden entry names of $env:PCR_DIR, one per line. Constant script; the path comes via env. */
export const HIDDEN_SCRIPT =
  'Get-ChildItem -LiteralPath $env:PCR_DIR -Force -Attributes Hidden -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }';

export function parseHiddenOutput(stdout: string): Set<string> {
  const names = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    const name = line.replace(/^\uFEFF/, '');
    if (name.trim().length > 0) names.add(name.toLowerCase());
  }
  return names;
}

export interface PowerShellHiddenReaderOptions {
  run: PowerShellRunner;
  log?: FastifyBaseLogger;
  /** Cache lifetime (default 30 s). Attribute changes don't touch the folder's mtime. */
  ttlMs?: number;
  /** Folders kept in the cache (default 64). */
  maxEntries?: number;
  /** PowerShell processes at once (default 2). */
  maxConcurrent?: number;
  timeoutMs?: number;
  now?: () => number;
}

interface CacheEntry {
  names: ReadonlySet<string>;
  mtimeMs: number | undefined;
  at: number;
}

const EMPTY: ReadonlySet<string> = new Set();

/**
 * Returned (by identity) when the hidden attributes could not be read. Empty, so callers that don't
 * care can treat it like "nothing hidden"; callers that cache results should not cache it.
 */
export const HIDDEN_UNKNOWN: ReadonlySet<string> = new Set();

export function createPowerShellHiddenReader(opts: PowerShellHiddenReaderOptions): HiddenReader {
  const ttlMs = opts.ttlMs ?? 30_000;
  const maxEntries = opts.maxEntries ?? 64;
  const maxConcurrent = opts.maxConcurrent ?? 2;
  const now = opts.now ?? Date.now;
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<ReadonlySet<string>>>();
  const waiting: Array<() => void> = [];
  let active = 0;

  async function acquire(): Promise<void> {
    if (active < maxConcurrent) {
      active++;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  }

  function release(): void {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }

  async function probe(dir: string): Promise<ReadonlySet<string>> {
    await acquire();
    try {
      const out = await opts.run(HIDDEN_SCRIPT, { env: { PCR_DIR: dir }, timeoutMs: opts.timeoutMs ?? 10_000 });
      return parseHiddenOutput(out);
    } catch (err) {
      opts.log?.warn({ err: (err as Error).message, dir }, 'files: could not read hidden attributes');
      return HIDDEN_UNKNOWN;
    } finally {
      release();
    }
  }

  return {
    async read(dir, dirMtimeMs) {
      const key = pathKey(dir);
      const hit = cache.get(key);
      if (hit && now() - hit.at < ttlMs && hit.mtimeMs === dirMtimeMs) return hit.names;
      const pending = inFlight.get(key);
      if (pending) return pending;
      const p = probe(dir).then((names) => {
        // A failed / timed-out probe is not an answer: the next listing asks again.
        if (names === HIDDEN_UNKNOWN) return names;
        cache.delete(key);
        cache.set(key, { names, mtimeMs: dirMtimeMs, at: now() });
        while (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
        return names;
      });
      inFlight.set(key, p);
      try {
        return await p;
      } finally {
        inFlight.delete(key);
      }
    },
    clear() {
      cache.clear();
    },
  };
}

/** A reader that reports nothing as hidden (non-Windows / tests). */
export const noHiddenReader: HiddenReader = {
  read: async () => EMPTY,
  clear() {},
};
