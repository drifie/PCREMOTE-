import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';

/** The subset of child_process.spawn the media section uses (tests inject a fake). */
export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface RunOptions {
  /** Kill the child after this long. */
  timeoutMs: number;
  /** Bytes kept per stream; the rest is dropped. Default 1 MB. */
  maxOutputBytes?: number;
  /**
   * Kill the child when this aborts (e.g. an idle HLS transcode). The run then resolves normally with
   * `exitCode: null`; an already-aborted signal resolves at once without starting anything.
   */
  signal?: AbortSignal;
}

export interface RunResult {
  /** null when killed (timeout / stop) or ended by a signal. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** The program could not be started (e.g. ffmpeg not on PATH → code "ENOENT"). */
export class ProcessStartError extends Error {
  readonly code: string | undefined;

  constructor(command: string, cause: NodeJS.ErrnoException) {
    super(`Could not start ${command}: ${cause.code ?? cause.message}`);
    this.name = 'ProcessStartError';
    this.code = cause.code;
  }
}

/** The runner was stopped (module shutdown); no new children are started. */
export class RunnerStoppedError extends Error {
  constructor() {
    super('process runner stopped');
    this.name = 'RunnerStoppedError';
  }
}

/** Runs ffmpeg / ffprobe: no shell, hidden window, stdin closed, always timed out, killable on stop. */
export interface MediaRunner {
  run(command: string, args: readonly string[], opts: RunOptions): Promise<RunResult>;
  /** Children still running. */
  readonly active: number;
  /** Kill every running child and refuse new ones. */
  stop(): void;
}

function capped(max: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  return {
    push(chunk: Buffer | string) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      const room = max - size;
      if (room <= 0) return;
      const part = buf.length > room ? buf.subarray(0, room) : buf;
      chunks.push(part);
      size += part.length;
    },
    text: () => Buffer.concat(chunks, size).toString('utf8'),
  };
}

function kill(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    // ffmpeg / ffprobe start no children of their own, so killing the process is enough.
    child.kill('SIGKILL');
  } catch {
    // already gone
  }
}

export function createRunner(spawn: SpawnFn = nodeSpawn as SpawnFn): MediaRunner {
  const children = new Set<ChildProcess>();
  let stopped = false;

  function run(command: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
    if (stopped) return Promise.reject(new RunnerStoppedError());
    if (opts.signal?.aborted) return Promise.resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false });
    return new Promise<RunResult>((resolve, reject) => {
      const max = opts.maxOutputBytes ?? 1024 * 1024;
      let child: ChildProcess;
      try {
        child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (err) {
        reject(new ProcessStartError(command, err as NodeJS.ErrnoException));
        return;
      }
      children.add(child);
      const out = capped(max);
      const errOut = capped(max);
      let timedOut = false;
      let settled = false;
      const timer = setTimeout(() => {
        timedOut = true;
        kill(child);
      }, opts.timeoutMs);
      const onAbort = () => kill(child);
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        children.delete(child);
        fn();
      };
      child.stdout?.on('data', (c: Buffer) => out.push(c));
      child.stderr?.on('data', (c: Buffer) => errOut.push(c));
      child.once('error', (err: NodeJS.ErrnoException) => {
        finish(() => reject(new ProcessStartError(command, err)));
      });
      child.once('close', (code: number | null) => {
        finish(() => resolve({ exitCode: code, stdout: out.text(), stderr: errOut.text(), timedOut }));
      });
    });
  }

  return {
    run,
    get active() {
      return children.size;
    },
    stop() {
      stopped = true;
      for (const c of children) kill(c);
    },
  };
}
