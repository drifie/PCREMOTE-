import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { killProcessTree, type KillTree } from './kill-tree.ts';

/** The subset of child_process.spawn the pc section uses (injectable for tests). */
export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface RunRequest {
  command: string;
  args: readonly string[];
  cwd?: string;
  /** Extra environment variables, merged over process.env. This is how data reaches scripts — never via the command line. */
  env?: Record<string, string>;
  /** Written to stdin, then stdin is closed. Without it stdin is closed immediately. */
  input?: string | Buffer;
  /** Kill the process tree after this long. */
  timeoutMs: number;
  /** Bytes kept per stream (stdout / stderr); the rest is dropped and flagged as truncated. */
  maxOutputBytes: number;
  /** Pass args to Windows verbatim (only for the cmd.exe batch-file wrapper). */
  windowsVerbatimArguments?: boolean;
}

export interface RunResult {
  /** null when killed (timeout) or ended by a signal. */
  exitCode: number | null;
  signal: string | null;
  stdout: Buffer;
  stderr: Buffer;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

/** Runs one program to completion. Never uses a shell. */
export interface ProcessRunner {
  run(req: RunRequest): Promise<RunResult>;
}

/** A ProcessRunner that tracks its children so they can all be killed on shutdown. */
export interface ManagedProcessRunner extends ProcessRunner {
  /** Children still running. */
  readonly active: number;
  /** Kill every running child (process tree). */
  killAll(): void;
}

/** The program could not be started at all (missing executable, bad cwd, ...). */
export class ProcessStartError extends Error {
  readonly code: string | undefined;

  constructor(command: string, cause: NodeJS.ErrnoException) {
    super(`Could not start ${command}: ${cause.code ?? cause.message}`);
    this.name = 'ProcessStartError';
    this.code = cause.code;
  }
}

export interface ProcessRunnerDeps {
  spawn?: SpawnFn;
  killTree?: KillTree;
  /** Monotonic ms clock. */
  now?: () => number;
  /** After a kill, how long to wait for 'close' before giving up on the pipes (grandchildren can hold them open). */
  killGraceMs?: number;
}

/** Spawn options every child of the pc section uses: no shell, no console window. */
export function baseSpawnOptions(extra: SpawnOptions = {}): SpawnOptions {
  return { ...extra, shell: false, windowsHide: true };
}

/** Collects up to `max` bytes from a stream, remembering whether anything was dropped. */
class CappedBuffer {
  readonly #max: number;
  readonly #chunks: Buffer[] = [];
  #size = 0;
  truncated = false;

  constructor(max: number) {
    this.#max = Math.max(0, max);
  }

  push(chunk: Buffer | string): void {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    const room = this.#max - this.#size;
    if (room <= 0) {
      if (buf.length > 0) this.truncated = true;
      return;
    }
    const part = buf.length > room ? buf.subarray(0, room) : buf;
    if (part.length < buf.length) this.truncated = true;
    this.#chunks.push(part);
    this.#size += part.length;
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.#chunks, this.#size);
  }
}

export function createProcessRunner(deps: ProcessRunnerDeps = {}): ManagedProcessRunner {
  const spawn = deps.spawn ?? (nodeSpawn as SpawnFn);
  const now = deps.now ?? (() => performance.now());
  const killGraceMs = deps.killGraceMs ?? 2000;
  const children = new Set<ChildProcess>();
  const killTree: KillTree = deps.killTree ?? ((child) => killProcessTree(child, spawn));

  function run(req: RunRequest): Promise<RunResult> {
    return new Promise<RunResult>((resolve, reject) => {
      const started = now();
      let child: ChildProcess;
      try {
        child = spawn(
          req.command,
          req.args,
          baseSpawnOptions({
            ...(req.cwd ? { cwd: req.cwd } : {}),
            env: req.env ? { ...process.env, ...req.env } : process.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            ...(req.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
          }),
        );
      } catch (err) {
        reject(new ProcessStartError(req.command, err as NodeJS.ErrnoException));
        return;
      }
      children.add(child);

      const stdout = new CappedBuffer(req.maxOutputBytes);
      const stderr = new CappedBuffer(req.maxOutputBytes);
      let timedOut = false;
      let settled = false;
      let graceTimer: NodeJS.Timeout | undefined;

      const finish = (exitCode: number | null, signal: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(graceTimer);
        children.delete(child);
        resolve({
          exitCode: timedOut ? null : exitCode,
          signal,
          stdout: stdout.toBuffer(),
          stderr: stderr.toBuffer(),
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
          timedOut,
          durationMs: Math.max(0, Math.round(now() - started)),
        });
      };

      const timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        killTree(child);
        // If a grandchild keeps the pipes open, 'close' may never come: stop waiting after a grace period.
        graceTimer = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish(null, 'SIGKILL');
        }, killGraceMs);
      }, Math.max(1, req.timeoutMs));

      child.stdout?.on('data', (c: Buffer) => stdout.push(c));
      child.stderr?.on('data', (c: Buffer) => stderr.push(c));
      child.stdout?.on('error', () => {});
      child.stderr?.on('error', () => {});

      child.once('error', (err: NodeJS.ErrnoException) => {
        if (settled) return;
        if (child.pid === undefined) {
          // Never started (ENOENT, EINVAL, bad cwd...).
          settled = true;
          clearTimeout(timer);
          clearTimeout(graceTimer);
          children.delete(child);
          reject(new ProcessStartError(req.command, err));
        }
      });
      child.once('close', (code: number | null, signal: NodeJS.Signals | null) => finish(code, signal));

      const stdin = child.stdin;
      if (stdin) {
        stdin.on('error', () => {}); // EPIPE when the program exits without reading its input
        if (req.input !== undefined) stdin.end(req.input);
        else stdin.end();
      }
    });
  }

  return {
    run,
    get active() {
      return children.size;
    },
    killAll() {
      for (const child of [...children]) killTree(child);
    },
  };
}
