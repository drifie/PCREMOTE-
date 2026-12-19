import { realpath as fsRealpath } from 'node:fs/promises';
import { win32 } from 'node:path';
import { checkWindowsPath, isPathInside, type RealpathFn } from './paths.ts';

/**
 * Folders uploads must never write into, because a file placed there would make the PC program
 * (or Windows) run something the phone sent:
 *  - the data dir — config.json defines the quick actions; the phone may run them, never create them,
 *  - the PC program's own folder (server/: code, node_modules, package.json),
 *  - the per-user and all-users Startup folders (anything there runs at logon).
 * Checked both by path and after following junctions / symlinks, in both directions.
 */

/** server/ — three levels up from src/modules/files. */
export const APP_ROOT = win32.resolve(import.meta.dirname, '..', '..', '..');

export function defaultProtectedFolders(dataDir: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const folders = [dataDir, APP_ROOT];
  if (env.APPDATA) folders.push(win32.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'));
  if (env.ProgramData) {
    folders.push(win32.join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'StartUp'));
  }
  return folders;
}

function normalizeReal(p: string): string | null {
  const stripped = /^\\\\\?\\[A-Za-z]:\\/.test(p) ? p.slice(4) : p;
  const r = checkWindowsPath(stripped);
  return r.ok ? r.path : null;
}

async function real(p: string, realpath: RealpathFn): Promise<string | null> {
  try {
    return normalizeReal(await realpath(p));
  } catch {
    return null;
  }
}

/**
 * The protected folder `dir` lies in (by path or by its resolved location), or null.
 * `dir` must be a validated, existing folder. A folder that can't be resolved is compared by path only.
 */
export async function findProtectedFolder(
  dir: string,
  folders: readonly string[],
  realpath: RealpathFn = fsRealpath,
): Promise<string | null> {
  const realDir = await real(dir, realpath);
  for (const raw of folders) {
    const checked = checkWindowsPath(raw);
    if (!checked.ok) continue;
    const folder = checked.path;
    if (isPathInside(dir, folder)) return folder;
    const realFolder = await real(folder, realpath);
    if (realDir !== null && isPathInside(realDir, folder)) return folder;
    if (realFolder !== null && (isPathInside(dir, realFolder) || (realDir !== null && isPathInside(realDir, realFolder)))) {
      return folder;
    }
  }
  return null;
}
