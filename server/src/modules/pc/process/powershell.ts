import { win32 } from 'node:path';
import { system32 } from './kill-tree.ts';
import type { RunRequest } from './run-process.ts';

/** Windows PowerShell 5.1 by full path (PATH can't redirect it). */
export function powershellPath(): string {
  return system32(win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe'));
}

/**
 * A RunRequest for a constant PowerShell script. The script text is fixed in our code;
 * every piece of data goes in through `env` or `input` (stdin) — never spliced into the script.
 */
export function powershellRequest(
  script: string,
  opts: { env?: Record<string, string>; input?: string; timeoutMs: number; maxOutputBytes: number },
): RunRequest {
  return {
    command: powershellPath(),
    args: ['-NoProfile', '-NonInteractive', '-Command', script],
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.input !== undefined ? { input: opts.input } : {}),
    timeoutMs: opts.timeoutMs,
    maxOutputBytes: opts.maxOutputBytes,
  };
}

/** First non-empty line of stderr, for logs/errors (PowerShell error records are long). */
export function firstErrorLine(stderr: Buffer): string {
  const line = stderr.toString('utf8').split(/\r?\n/).find((l) => l.trim().length > 0);
  return (line ?? '').trim().slice(0, 300);
}
