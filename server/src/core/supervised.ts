/**
 * The server's side of the auto-start supervisor link. Windows can't deliver SIGTERM to a hidden process, so the
 * supervisor asks for a graceful shutdown over the IPC channel instead; if the supervisor itself goes away (channel
 * disconnected), the server shuts down too rather than running on unsupervised. Without a supervisor (`npm start`)
 * this is just SIGINT/SIGTERM.
 */

/** IPC message the supervisor sends: `{ type: 'pcr.shutdown' }`. */
export const SHUTDOWN_MESSAGE = 'pcr.shutdown';

type ShutdownSignal = 'SIGINT' | 'SIGTERM';

export interface ProcessLike {
  on(event: 'SIGINT' | 'SIGTERM' | 'disconnect', fn: () => void): unknown;
  on(event: 'message', fn: (message: unknown) => void): unknown;
  send?: unknown;
  channel?: { unref(): void } | null;
}

/**
 * A signal source for installShutdown(): emits SIGINT/SIGTERM for real signals, and SIGTERM once for a supervisor
 * shutdown request or a lost supervisor. A signal that arrives before anyone listens (e.g. during startup) is kept
 * and delivered as soon as a handler is registered; the same signal again while still waiting exits at once
 * (Ctrl+C twice on a startup that hangs).
 */
export class ShutdownSignals {
  #handlers = new Map<ShutdownSignal, (() => void)[]>();
  #pending: ShutdownSignal[] = [];
  #supervisorAsked = false;
  #forceExit: () => void;

  constructor(proc: ProcessLike = process, forceExit: () => void = () => process.exit(1)) {
    this.#forceExit = forceExit;
    proc.on('SIGINT', () => this.emit('SIGINT'));
    proc.on('SIGTERM', () => this.emit('SIGTERM'));
    if (typeof proc.send === 'function') {
      // The IPC channel must not keep the process alive on its own.
      proc.channel?.unref();
      proc.on('message', (m) => {
        if (isShutdownMessage(m)) this.#fromSupervisor();
      });
      proc.on('disconnect', () => this.#fromSupervisor());
    }
  }

  /** Same contract as process.once for these two signals. */
  once(signal: ShutdownSignal, fn: () => void): this {
    const i = this.#pending.indexOf(signal);
    if (i >= 0) {
      this.#pending.splice(i, 1);
      queueMicrotask(fn);
      return this;
    }
    const list = this.#handlers.get(signal) ?? [];
    list.push(fn);
    this.#handlers.set(signal, list);
    return this;
  }

  emit(signal: ShutdownSignal): void {
    const list = this.#handlers.get(signal);
    if (!list?.length) {
      if (this.#pending.includes(signal)) this.#forceExit();
      else this.#pending.push(signal);
      return;
    }
    this.#handlers.delete(signal);
    for (const fn of list) fn();
  }

  /** A shutdown request followed by the channel closing is one request, not "a second signal = force exit". */
  #fromSupervisor(): void {
    if (this.#supervisorAsked) return;
    this.#supervisorAsked = true;
    this.emit('SIGTERM');
  }
}

export function isShutdownMessage(m: unknown): boolean {
  return !!m && typeof m === 'object' && (m as { type?: unknown }).type === SHUTDOWN_MESSAGE;
}

/** True when this process was started by the auto-start supervisor (it has an IPC channel to it). */
export function isSupervised(proc: { send?: unknown; env?: NodeJS.ProcessEnv } = process): boolean {
  return typeof proc.send === 'function' && proc.env?.PCR_SUPERVISED === '1';
}
