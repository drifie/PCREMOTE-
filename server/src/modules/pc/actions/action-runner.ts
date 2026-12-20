import type { ChildProcess } from 'node:child_process';
import type { FastifyBaseLogger } from 'fastify';
import type { EventBus } from '../../../shared/bus.ts';
import { ApiError } from '../errors.ts';
import { ProcessStartError, baseSpawnOptions, type ProcessRunner, type SpawnFn } from '../process/run-process.ts';
import type { KillTree } from '../process/kill-tree.ts';
import type { ActionCatalog } from './catalog.ts';
import { buildInvocation } from './invocation.ts';
import { DEFAULT_OEM_CODE_PAGE, decodeOutput } from './output-decoding.ts';
import { OUTPUT_CAP_BYTES, type BackgroundRunResult, type CatalogAction, type ForegroundRunResult, type PublicAction, type RunActionResult } from './types.ts';

export interface ActionRunnerDeps {
  catalog: ActionCatalog;
  /** Runs foreground actions to completion. */
  runner: ProcessRunner;
  /** Starts background actions. */
  spawn: SpawnFn;
  killTree: KillTree;
  bus: EventBus;
  log?: FastifyBaseLogger;
  /** Monotonic ms clock. */
  now?: () => number;
  /** Windows OEM code page used for output that is not valid UTF-8 (default 437). */
  oemCodePage?: number;
}

const notFound = () => new ApiError(404, 'not_found', 'Action not found');

function startFailed(action: CatalogAction, err: ProcessStartError): ApiError {
  return new ApiError(500, 'action_start_failed', `Could not start "${action.name}" (${err.code ?? 'error'})`);
}

/**
 * Runs catalog actions. An action can't run twice at the same time (a double tap gets 409).
 * Foreground: wait, cap output at 64 KB per stream, kill the tree on timeout; output is decoded as
 * UTF-8, or the OEM code page when it is not valid UTF-8 (classic console programs).
 * Background: start and return the pid; the process is killed on shutdown.
 * Publishes `pc.action.started` (background) and `pc.action.finished`.
 */
export class ActionRunner {
  readonly #d: ActionRunnerDeps;
  readonly #now: () => number;
  readonly #oemCodePage: number;
  /** Foreground ids currently running. */
  readonly #running = new Set<string>();
  /** Background children by action id. */
  readonly #background = new Map<string, ChildProcess>();
  #stopped = false;

  constructor(deps: ActionRunnerDeps) {
    this.#d = deps;
    this.#now = deps.now ?? (() => performance.now());
    this.#oemCodePage = deps.oemCodePage ?? DEFAULT_OEM_CODE_PAGE;
  }

  list(): PublicAction[] {
    return this.#d.catalog.publicList();
  }

  isRunning(id: string): boolean {
    return this.#running.has(id) || this.#background.has(id);
  }

  async run(id: string, password?: string): Promise<RunActionResult> {
    if (this.#stopped) throw new ApiError(503, 'shutting_down', 'The PC program is shutting down');
    const action = this.#d.catalog.get(id);
    if (!action) throw notFound();
    if (action.password && password !== action.password) {
      throw new ApiError(403, 'bad_password', 'Incorrect password');
    }
    if (this.isRunning(action.id)) throw new ApiError(409, 'action_running', `"${action.name}" is already running`);
    return action.background ? this.#runBackground(action) : this.#runForeground(action);
  }

  async #runForeground(action: CatalogAction): Promise<ForegroundRunResult> {
    this.#running.add(action.id);
    const inv = buildInvocation(action.command, action.args);
    const started = this.#now();
    try {
      const r = await this.#d.runner.run({
        command: inv.command,
        args: inv.args,
        ...(action.cwd ? { cwd: action.cwd } : {}),
        ...(inv.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        timeoutMs: Math.round(action.timeoutSec * 1000),
        maxOutputBytes: OUTPUT_CAP_BYTES,
      });
      const result: ForegroundRunResult = {
        actionId: action.id,
        exitCode: r.exitCode,
        stdout: decodeOutput(r.stdout, { truncated: r.stdoutTruncated, oemCodePage: this.#oemCodePage }),
        stderr: decodeOutput(r.stderr, { truncated: r.stderrTruncated, oemCodePage: this.#oemCodePage }),
        durationMs: r.durationMs,
        timedOut: r.timedOut,
        truncated: r.stdoutTruncated || r.stderrTruncated,
      };
      this.#publishFinished(action, { exitCode: r.exitCode, durationMs: r.durationMs, timedOut: r.timedOut });
      return result;
    } catch (err) {
      const durationMs = Math.max(0, Math.round(this.#now() - started));
      this.#publishFinished(action, { exitCode: null, durationMs, timedOut: false, error: 'start_failed' });
      if (err instanceof ProcessStartError) {
        this.#d.log?.warn({ actionId: action.id, err: err.message }, 'pc: action failed to start');
        throw startFailed(action, err);
      }
      throw err;
    } finally {
      this.#running.delete(action.id);
    }
  }

  async #runBackground(action: CatalogAction): Promise<BackgroundRunResult> {
    const inv = buildInvocation(action.command, action.args);
    const started = this.#now();
    let child: ChildProcess;
    try {
      child = this.#d.spawn(
        inv.command,
        inv.args,
        baseSpawnOptions({
          ...(action.cwd ? { cwd: action.cwd } : {}),
          stdio: 'ignore',
          ...(inv.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        }),
      );
    } catch (err) {
      throw startFailed(action, new ProcessStartError(action.command, err as NodeJS.ErrnoException));
    }
    // Reserve the id right away so a double tap can't start it twice while we wait for 'spawn'.
    this.#background.set(action.id, child);

    const pid = await new Promise<number>((resolve, reject) => {
      const onSpawn = () => {
        child.off('error', onError);
        resolve(child.pid as number);
      };
      const onError = (err: NodeJS.ErrnoException) => {
        child.off('spawn', onSpawn);
        reject(new ProcessStartError(action.command, err));
      };
      child.once('spawn', onSpawn);
      child.once('error', onError);
    }).catch((err: ProcessStartError) => {
      this.#background.delete(action.id);
      this.#publishFinished(action, { exitCode: null, durationMs: 0, timedOut: false, error: 'start_failed' });
      this.#d.log?.warn({ actionId: action.id, err: err.message }, 'pc: background action failed to start');
      throw startFailed(action, err);
    });

    child.on('error', (err) => this.#d.log?.warn({ actionId: action.id, err: err.message }, 'pc: background action error'));
    child.once('exit', (code) => {
      if (this.#background.get(action.id) === child) this.#background.delete(action.id);
      const durationMs = Math.max(0, Math.round(this.#now() - started));
      this.#publishFinished(action, { exitCode: code, durationMs, timedOut: false });
    });

    this.#d.bus.publish('pc.action.started', { actionId: action.id, name: action.name, pid, background: true });
    return { actionId: action.id, started: true, pid };
  }

  #publishFinished(
    action: CatalogAction,
    data: { exitCode: number | null; durationMs: number; timedOut: boolean; error?: string },
  ): void {
    this.#d.bus.publish('pc.action.finished', { actionId: action.id, name: action.name, background: action.background, ...data });
  }

  /** Kill every background action still running. */
  stop(): void {
    this.#stopped = true;
    for (const child of this.#background.values()) this.#d.killTree(child);
    this.#background.clear();
  }
}
