import { spawn } from 'node:child_process';

/**
 * Runs ffmpeg / ffprobe as a child process: args array, no shell, hidden window, hard timeout
 * (the process is killed), killed at once when the abort signal fires (shutdown), stderr
 * captured and capped, stdout captured (capped) only when asked. Never throws — failures come
 * back in the result.
 */

export interface RunResult {
  /** Exit code; null when killed or it could not start. */
  code: number | null;
  stderr: string;
  /** Only when `captureStdout` was set. */
  stdout?: string;
  timedOut: boolean;
  /** Killed because the abort signal fired. */
  aborted?: boolean;
  /** Spawn error (e.g. ffmpeg not found). */
  error?: string;
}

export interface RunOptions {
  timeoutMs: number;
  /** Aborting kills the process (SIGKILL) and resolves with `aborted: true`. */
  signal?: AbortSignal;
  /** Capture stdout (ffprobe JSON). */
  captureStdout?: boolean;
}

export type FfmpegRunner = (args: string[], opts: RunOptions) => Promise<RunResult>;

const STDERR_MAX = 8_192;
const STDOUT_MAX = 1024 * 1024;

export function spawnFfmpegRunner(ffmpegPath: string): FfmpegRunner {
  return (args, { timeoutMs, signal, captureStdout }) =>
    new Promise<RunResult>((resolve) => {
      if (signal?.aborted) {
        resolve({ code: null, stderr: '', timedOut: false, aborted: true });
        return;
      }
      let stderr = '';
      let stdout = '';
      let timedOut = false;
      let aborted = false;
      let settled = false;
      let child: ReturnType<typeof spawn>;
      const onAbort = () => {
        aborted = true;
        child.kill('SIGKILL');
      };
      const done = (r: RunResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(captureStdout ? { ...r, stdout } : r);
      };
      try {
        child = spawn(ffmpegPath, args, {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', captureStdout ? 'pipe' : 'ignore', 'pipe'],
        });
      } catch (err) {
        resolve({ code: null, stderr: '', timedOut: false, error: (err as Error).message });
        return;
      }
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        if (stderr.length < STDERR_MAX) stderr = (stderr + chunk).slice(0, STDERR_MAX);
      });
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        if (stdout.length < STDOUT_MAX) stdout = (stdout + chunk).slice(0, STDOUT_MAX);
      });
      child.on('error', (err) =>
        done({ code: null, stderr, timedOut, ...(aborted ? { aborted } : {}), error: err.message }),
      );
      child.on('close', (code) => done({ code: timedOut || aborted ? null : code, stderr, timedOut, ...(aborted ? { aborted } : {}) }));
    });
}
