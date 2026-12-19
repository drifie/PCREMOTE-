import { win32 } from 'node:path';
import { defaultDataDir } from '../../shared/config.ts';
import { acquireInstanceLock, type InstanceLock } from './instance-lock.ts';
import { autostartPaths, LOG_BASENAME, mainEntry, serverRoot, supervisorPipe } from './paths.ts';
import { RotatingLog } from './rotating-log.ts';
import { Supervisor, type SpawnFn, type SupervisorOptions } from './supervisor.ts';

export const PARENT_CHECK_MS = 5_000;

export interface SuperviseArgs {
  dataDir: string;
  /** Stop when the process that started us (the hidden launcher) is gone — that's how `schtasks /End` stops us. */
  watchParent: boolean;
  /** Start the server with `--use-env-proxy`. */
  proxied: boolean;
}

export function parseSuperviseArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): SuperviseArgs {
  const args: SuperviseArgs = { dataDir: '', watchParent: false, proxied: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--watch-parent') args.watchParent = true;
    else if (a === '--proxied') args.proxied = true;
    else if (a === '--data-dir') {
      const v = argv[++i];
      if (!v) throw new Error('--data-dir needs a folder');
      args.dataDir = v;
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!args.dataDir) args.dataDir = env.PCR_DATA_DIR ?? defaultDataDir();
  if (!win32.isAbsolute(args.dataDir)) throw new Error(`--data-dir must be an absolute path: ${args.dataDir}`);
  return args;
}

/** The server's command line and environment under the supervisor. */
export function childCommand(
  args: SuperviseArgs,
  opts: { nodePath: string; root: string; env: NodeJS.ProcessEnv },
): Pick<SupervisorOptions, 'command' | 'args' | 'cwd' | 'env'> {
  return {
    command: opts.nodePath,
    args: [...(args.proxied ? ['--use-env-proxy'] : []), mainEntry(opts.root)],
    cwd: opts.root,
    env: { ...opts.env, PCR_DATA_DIR: args.dataDir, PCR_SUPERVISED: '1' },
  };
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface ProcessHooks {
  on(event: 'SIGINT' | 'SIGTERM' | 'SIGBREAK' | 'SIGHUP', fn: () => void): unknown;
  on(event: 'uncaughtException' | 'unhandledRejection', fn: (err: unknown) => void): unknown;
}

export interface RunSupervisorOptions {
  argv: readonly string[];
  env?: NodeJS.ProcessEnv;
  nodePath?: string;
  root?: string;
  spawn?: SpawnFn;
  proc?: ProcessHooks;
  ppid?: number;
  isAlive?: (pid: number) => boolean;
  parentCheckMs?: number;
  /** Supervisor tuning (tests). */
  supervisor?: Partial<SupervisorOptions>;
  /** Defaults to the rotating log in `<dataDir>/logs`. */
  log?: { write(chunk: string | Uint8Array): void; close?(): void };
  pipe?: string;
  stderr?: (line: string) => void;
}

/**
 * `node src/core/cli/supervise.ts --data-dir <dir> [--watch-parent] [--proxied]` — what the auto-start task runs.
 * One supervisor per data dir (named-pipe lock); a second one exits 0 at once so Task Scheduler doesn't retry.
 * Resolves with the process exit code.
 */
export async function runSupervisor(opts: RunSupervisorOptions): Promise<number> {
  const env = opts.env ?? process.env;
  const stderr = opts.stderr ?? ((l: string) => process.stderr.write(`${l}\n`));
  let args: SuperviseArgs;
  try {
    args = parseSuperviseArgs(opts.argv, env);
  } catch (err) {
    stderr(`supervise: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const paths = autostartPaths(args.dataDir);
  const log = opts.log ?? new RotatingLog({ dir: paths.logDir, baseName: LOG_BASENAME });
  const line = (level: number, msg: string, extra: Record<string, unknown> = {}) =>
    log.write(`${JSON.stringify({ level, time: Date.now(), name: 'supervisor', pid: process.pid, ...extra, msg })}\n`);

  const sup = new Supervisor({
    ...childCommand(args, { nodePath: opts.nodePath ?? process.execPath, root: opts.root ?? serverRoot(), env }),
    log,
    spawn: opts.spawn,
    ...opts.supervisor,
  });

  let lock: InstanceLock | null;
  try {
    lock = await acquireInstanceLock(
      opts.pipe ?? supervisorPipe(args.dataDir),
      () => ({ ...sup.status(), watchParent: args.watchParent }),
      // `npm run autostart:uninstall` (same Windows user only: pipe DACL): the server gets a clean shutdown request.
      () => void sup.stop('stop requested on the supervisor pipe'),
    );
  } catch (err) {
    line(50, 'could not take the single-instance lock', { err: String(err) });
    log.close?.();
    return 1;
  }
  if (!lock) {
    line(30, 'another PC Remote supervisor is already running for this data folder; exiting');
    log.close?.();
    return 0;
  }

  const proc = opts.proc ?? process;
  const stopOn = (reason: string) => () => void sup.stop(reason);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) proc.on(sig, stopOn(sig));
  proc.on('unhandledRejection', (err) => line(50, 'supervisor: unhandled rejection', { err: String(err) }));
  let crashed = false;
  proc.on('uncaughtException', (err) => {
    line(60, 'supervisor crashed; stopping the server', { err: err instanceof Error ? (err.stack ?? err.message) : String(err) });
    crashed = true;
    void sup.stop('supervisor crashed');
  });

  // Checked by PID only (Node can't cheaply verify a process's identity). If Windows hands the launcher's PID to another
  // process before the next check, this keeps running: `npm run autostart:uninstall` covers that by sending `stop` on the
  // pipe (graceful: the server gets its shutdown request). Only if that is not obeyed does it end this process, and then
  // Windows ends the server with it (it is in our kill-on-close job object) without a clean shutdown.
  let parentTimer: NodeJS.Timeout | null = null;
  if (args.watchParent) {
    const ppid = opts.ppid ?? process.ppid;
    const alive = opts.isAlive ?? isProcessAlive;
    parentTimer = setInterval(() => {
      if (!alive(ppid)) void sup.stop('the auto-start task was ended');
    }, opts.parentCheckMs ?? PARENT_CHECK_MS);
  }

  sup.start();
  const code = await sup.done;
  if (parentTimer) clearInterval(parentTimer);
  await lock.release();
  log.close?.();
  return crashed ? 1 : code;
}
