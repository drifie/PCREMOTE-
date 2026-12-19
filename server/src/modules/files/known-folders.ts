import { stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { checkWindowsPath } from './paths.ts';
import type { PowerShellRunner } from './powershell.ts';

export type KnownFolderId = 'desktop' | 'documents' | 'downloads' | 'pictures' | 'videos';

export interface KnownFolder {
  id: KnownFolderId;
  name: string;
  path: string;
}

interface FolderSpec {
  id: KnownFolderId;
  name: string;
  /** Value name under HKCU\...\Explorer\User Shell Folders. */
  registryName: string;
}

export const KNOWN_FOLDERS: readonly FolderSpec[] = [
  { id: 'desktop', name: 'Desktop', registryName: 'Desktop' },
  { id: 'documents', name: 'Documents', registryName: 'Personal' },
  { id: 'downloads', name: 'Downloads', registryName: '{374DE290-123F-4565-9164-B4154D2E3C78}' },
  { id: 'pictures', name: 'Pictures', registryName: 'My Pictures' },
  { id: 'videos', name: 'Videos', registryName: 'My Video' },
];

/**
 * READ-ONLY: reads the user's shell folder locations (they are often redirected, e.g. into OneDrive)
 * and prints them as one JSON object. Constant script without double quotes.
 */
export const KNOWN_FOLDERS_SCRIPT = [
  "$p = Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -ErrorAction SilentlyContinue",
  '$o = [ordered]@{}',
  `foreach ($n in @(${KNOWN_FOLDERS.map((f) => `'${f.registryName}'`).join(', ')})) { $v = $p.$n; if ($v) { $o[$n] = [Environment]::ExpandEnvironmentVariables([string]$v) } }`,
  '$o | ConvertTo-Json -Compress',
].join('; ');

/** Parses the script's JSON output; anything malformed → {}. */
export function parseKnownFoldersOutput(stdout: string): Record<string, string> {
  try {
    const v = JSON.parse(stdout.trim().replace(/^\uFEFF/, '')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(v)) if (typeof val === 'string') out[k] = val;
    return out;
  } catch {
    return {};
  }
}

export interface ResolveKnownFoldersOptions {
  /** Omit to skip the registry and use `<home>\<Name>` only. */
  run?: PowerShellRunner;
  home: string;
  /**
   * false = not a folder / doesn't exist. Throwing means "can't tell right now" (e.g. the drive is
   * not responding): that shortcut is left out and the result is marked incomplete.
   */
  isDirectory?: (path: string) => Promise<boolean>;
  log?: FastifyBaseLogger;
}

export interface KnownFoldersResult {
  folders: KnownFolder[];
  /** false when some folder couldn't be checked right now — don't cache this result for long. */
  complete: boolean;
}

async function defaultIsDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Desktop / Documents / Downloads / Pictures / Videos, using the registry location when set
 * (OneDrive redirection) and `<home>\<Name>` otherwise. Only folders that exist are returned.
 */
export async function resolveKnownFolders(opts: ResolveKnownFoldersOptions): Promise<KnownFoldersResult> {
  const isDirectory = opts.isDirectory ?? defaultIsDirectory;
  let fromRegistry: Record<string, string> = {};
  if (opts.run) {
    try {
      fromRegistry = parseKnownFoldersOutput(await opts.run(KNOWN_FOLDERS_SCRIPT, { timeoutMs: 10_000 }));
    } catch (err) {
      opts.log?.warn({ err: (err as Error).message }, 'files: could not read known folder locations');
    }
  }

  const out: KnownFolder[] = [];
  let complete = true;
  for (const spec of KNOWN_FOLDERS) {
    const candidates = [fromRegistry[spec.registryName], win32.join(opts.home, spec.name)];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const checked = checkWindowsPath(candidate);
      if (!checked.ok) continue;
      let isDir: boolean;
      try {
        isDir = await isDirectory(checked.path);
      } catch {
        // Unknown right now: skip this shortcut — don't fall back to another location, which
        // would show the wrong folder — and let the caller retry soon.
        complete = false;
        break;
      }
      if (isDir) {
        out.push({ id: spec.id, name: spec.name, path: checked.path });
        break;
      }
    }
  }
  return { folders: out, complete };
}
