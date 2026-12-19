import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process';
import type { Readable } from 'node:stream';
import { systemClock, type Clock } from '../clock.ts';
import { SHUTDOWN_MESSAGE } from '../supervised.ts';

/** Restart delays after a crash, in order; the last one repeats. Reset after the server ran stably. */
export const DEFAULT_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];
/** A run this long counts as stable: the next crash restarts after the first (shortest) delay again. */
export const STABLE_AFTER_MS = 5 * 60_000;
/** The server force-exits 10 s after a shutdown request; give it a little longer before killing it. */
export const STOP_GRACE_MS = 15_000;

/** The slice of a ChildProcess the supervisor uses (tests pass a fake). */
export interface ChildLike {
  readonly pid?: number;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly connected: boolean;
  send?(message: unknown): boolean;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'exit', fn: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
}

export type SpawnFn = (command: string, args: readonly string[], opts: SpawnOptions) => ChildLike;

export interface TimeoutTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: TimeoutTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface LogSink {
  write(chunk: string | Uint8Array): void;
}

export interface SupervisorOptions {
  /** node.exe */
  command: string;
  /** e.g. [".../src/main.ts"] */
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Receives the server's stdout/stderr and the supervisor's own JSON lines. */
  log: LogSink;
  spawn?: SpawnFn;
  backoffMs?: readonly number[];
  stableAfterMs?: number;
  stopGraceMs?: number;
  clock?: Clock;
  timers?: TimeoutTimers;
}

export type SupervisorState = 'idle' | 'running' | 'waiting_restart' | 'stopping' | 'stopped';

export interface SupervisorStatus {
  state: SupervisorState;
  pid: number;
  childPid: number | null;
  /** How many times the server was restarted after a crash. */
  restarts: number;
  startedAt: string | null;
  childStartedAt: string | null;
  lastExit: { code: number | null; signal: string | null; at: string } | null;
  nextRestartAt: string | null;
  /**
   * Set by runSupervisor (the pipe's status): true when started with --watch-parent, i.e. by the auto-start task.
   * `npm run autostart:uninstall` only ever ends a supervisor that has this set.
   */
  watchParent?: boolean;
}

/**
 * Runs the PC program as a hidden child process and restarts it when it crashes (non-zero exit, killed, failed to
 * start), with increasing delays so a crash loop doesn't spin. A clean exit (code 0 — a requested shutdown) ends
 * supervision. The child's output goes to the log (the hidden process has no console). stop() asks the child to shut
 * down gracefully over IPC (Windows has no SIGTERM: child.kill() would be a hard kill) and kills it after a grace period.
 */
export class Supervisor {
  #o: Required<Omit<SupervisorOptions, 'spawn' | 'timers' | 'clock'>> & { spawn: SpawnFn; timers: TimeoutTimers; clock: Clock };
  #state: SupervisorState = 'idle';
  #child: ChildLike | null = null;
  #childStartedAt: number | null = null;
  #startedAt: number | null = null;
  #attempt = 0;
  #restarts = 0;
  #lastExit: SupervisorStatus['lastExit'] = null;
  #restartTimer: unknown = null;
  #nextRestartAt: number | null = null;
  #killTimer: unknown = null;
  #resolveDone!: (code: number) => void;
  /** Resolves with the supervisor's own exit code once supervision has ended (clean child exit or stop()). */
  readonly done: Promise<number>;

  constructor(opts: SupervisorOptions) {
    this.#o = {
      ...opts,
      spawn: opts.spawn ?? ((cmd, args, o) => nodeSpawn(cmd, args, o)),
      backoffMs: opts.backoffMs?.length ? opts.backoffMs : DEFAULT_BACKOFF_MS,
      stableAfterMs: opts.stableAfterMs ?? STABLE_AFTER_MS,
      stopGraceMs: opts.stopGraceMs ?? STOP_GRACE_MS,
      clock: opts.clock ?? systemClock,
      timers: opts.timers ?? realTimers,
    };
    this.done = new Promise((r) => (this.#resolveDone = r));
  }

  get state(): SupervisorState {
    return this.#state;
  }

  status(): SupervisorStatus {
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    return {
      state: this.#state,
      pid: process.pid,
      childPid: this.#child?.pid ?? null,
      restarts: this.#restarts,
      startedAt: iso(this.#startedAt),
      childStartedAt: iso(this.#childStartedAt),
      lastExit: this.#lastExit ? { ...this.#lastExit } : null,
      nextRestartAt: iso(this.#nextRestartAt),
    };
  }

  start(): void {
    if (this.#state !== 'idle') return;
    this.#startedAt = this.#o.clock.now();
    this.#line(30, 'supervisor started', { command: this.#o.command, args: this.#o.args });
    this.#spawn();
  }

  /** Graceful stop: no more restarts, child asked to shut down, killed after the grace period. */
  stop(reason = 'stop requested'): Promise<number> {
    if (this.#state === 'stopped' || this.#state === 'stopping') return this.done;
    const wasIdle = this.#state === 'idle';
    this.#state = 'stopping';
    this.#clearRestart();
    this.#line(30, `stopping: ${reason}`);
    const child = this.#child;
    if (!child || wasIdle) {
      this.#finish(0);
      return this.done;
    }
    let asked = false;
    if (child.connected && typeof child.send === 'function') {
      try {
        asked = child.send({ type: SHUTDOWN_MESSAGE });
      } catch {
        asked = false;
      }
    }
    if (!asked) this.#kill(child);
    this.#killTimer = this.#o.timers.setTimeout(() => {
      this.#line(40, 'server did not stop in time, killing it');
      this.#kill(child);
    }, this.#o.stopGraceMs);
    return this.done;
  }

  #spawn(): void {
    this.#nextRestartAt = null;
    let child: ChildLike;
    try {
      child = this.#o.spawn(this.#o.command, this.#o.args, {
        cwd: this.#o.cwd,
        env: this.#o.env,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      this.#line(50, 'could not start the server', { err: errText(err) });
      this.#afterExit(null, null);
      return;
    }
    this.#child = child;
    this.#childStartedAt = this.#o.clock.now();
    this.#state = 'running';
    this.#line(30, 'server started', { childPid: child.pid ?? null });
    let ended = false;
    const end = (code: number | null, signal: NodeJS.Signals | null) => {
      if (ended) return;
      ended = true;
      if (this.#child === child) this.#child = null;
      this.#afterExit(code, signal);
    };
    child.stdout?.on('data', (d: Buffer) => this.#o.log.write(d));
    child.stderr?.on('data', (d: Buffer) => this.#o.log.write(d));
    child.on('error', (err) => {
      this.#line(50, 'server process error', { err: errText(err) });
      // A spawn failure (ENOENT…) emits 'error' without 'exit'.
      if (child.pid === undefined) end(null, null);
    });
    child.on('exit', (code, signal) => end(code, signal));
  }

  #afterExit(code: number | null, signal: NodeJS.Signals | null): void {
    const now = this.#o.clock.now();
    const ranMs = this.#childStartedAt === null ? 0 : now - this.#childStartedAt;
    this.#childStartedAt = null;
    this.#lastExit = { code, signal, at: new Date(now).toISOString() };
    if (this.#killTimer !== null) {
      this.#o.timers.clearTimeout(this.#killTimer);
      this.#killTimer = null;
    }
    if (this.#state === 'stopping') {
      this.#line(30, 'server stopped', { code, signal });
      this.#finish(0);
      return;
    }
    if (code === 0) {
      this.#line(30, 'server exited cleanly; not restarting', { code });
      this.#finish(0);
      return;
    }
    if (ranMs >= this.#o.stableAfterMs) this.#attempt = 0;
    const delays = this.#o.backoffMs;
    const delay = delays[Math.min(this.#attempt, delays.length - 1)];
    this.#attempt++;
    this.#state = 'waiting_restart';
    this.#nextRestartAt = now + delay;
    this.#line(50, `server crashed; restarting in ${Math.round(delay / 1000)} s`, { code, signal, ranMs });
    this.#restartTimer = this.#o.timers.setTimeout(() => {
      this.#restartTimer = null;
      if (this.#state !== 'waiting_restart') return;
      this.#restarts++;
      this.#spawn();
    }, delay);
  }

  #kill(child: ChildLike): void {
    try {
      child.kill();
    } catch {
      // already gone
    }
  }

  #clearRestart(): void {
    if (this.#restartTimer !== null) this.#o.timers.clearTimeout(this.#restartTimer);
    this.#restartTimer = null;
    this.#nextRestartAt = null;
  }

  #finish(code: number): void {
    this.#state = 'stopped';
    this.#clearRestart();
    this.#line(30, 'supervisor finished');
    this.#resolveDone(code);
  }

  /** A pino-compatible JSON line, so the log file has one format. */
  #line(level: number, msg: string, extra: Record<string, unknown> = {}): void {
    this.#o.log.write(`${JSON.stringify({ level, time: this.#o.clock.now(), name: 'supervisor', pid: process.pid, ...extra, msg })}\n`);
  }
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
