import type { ChildProcess } from 'node:child_process';
import { win32 } from 'node:path';
import type { SpawnFn } from './run-process.ts';

export type KillTree = (child: ChildProcess) => void;

/** Full path of a System32 tool, so a same-named program earlier on PATH can't be picked up. */
export function system32(exe: string): string {
  const root = process.env.SystemRoot ?? process.env.windir;
  return root ? win32.join(root, 'System32', exe) : exe;
}

/**
 * Kills a child and everything it started. On Windows `child.kill()` only ends the direct child,
 * so `taskkill /T /F` is used for the tree; `child.kill()` is the fallback everywhere.
 */
export function killProcessTree(child: ChildProcess, spawn: SpawnFn, platform: NodeJS.Platform = process.platform): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (platform === 'win32' && child.pid !== undefined) {
    try {
      const tk = spawn(system32('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      });
      tk.on('error', () => {});
    } catch {
      // fall through to child.kill()
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // already gone
  }
}
