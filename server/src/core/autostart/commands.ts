import { access, mkdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { win32 } from 'node:path';
import { buildLauncherScript } from './launcher.ts';
import { autostartPaths, supervisorEntry, supervisorPipe, systemProgram, TASK_NAME, type AutostartPaths } from './paths.ts';
import { assertNoEnvExpansion, buildCommandLine, quoteWindowsArg, UnsafeArgumentError } from './quote.ts';
import {
  createTaskCommand,
  deleteTaskCommand,
  describeTaskResult,
  endTaskCommand,
  parseTaskStatus,
  runCommand,
  statusCommand,
  type RunFn,
  type TaskStatus,
} from './scheduler.ts';
import { PARENT_CHECK_MS } from './supervise-main.ts';
import type { SupervisorStatus } from './supervisor.ts';
import { buildTaskXml, encodeTaskXml } from './task-xml.ts';

export type AutostartCommand = 'install' | 'uninstall' | 'status';

export interface AutostartFs {
  mkdir(path: string): Promise<void>;
  writeFile(path: string, data: string | Buffer): Promise<void>;
  /** Removes one file; missing is fine. */
  removeFile(path: string): Promise<void>;
  /** Removes an empty directory; missing / not empty is fine. */
  removeEmptyDir(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

export const realFs: AutostartFs = {
  mkdir: async (p) => void (await mkdir(p, { recursive: true })),
  writeFile: (p, d) => writeFile(p, d),
  removeFile: (p) => rm(p, { force: true }),
  removeEmptyDir: async (p) => {
    try {
      await rmdir(p);
    } catch {
      // missing or not empty
    }
  },
  exists: async (p) => {
    try {
      await access(p);
      return true;
    } catch {
      return false;
    }
  },
};

export interface AutostartDeps {
  dataDir: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** node.exe that will run the PC program (process.execPath of `npm run autostart:install`). */
  nodePath: string;
  /** The server/ folder. */
  serverRoot: string;
  /** Child processes (schtasks, PowerShell). Tests inject a fake: the real one changes the system. */
  run: RunFn;
  fs: AutostartFs;
  querySupervisor: (pipe: string) => Promise<unknown | null>;
  /**
   * Sends `stop` on the supervisor pipe (graceful: the supervisor asks the server to shut down cleanly, then ends) and
   * returns its status after the request, or null when none answers. Tests inject a fake.
   */
  stopSupervisor: (pipe: string) => Promise<unknown | null>;
  /**
   * Last resort for uninstall, when an auto-started supervisor ignores the stop request: `process.kill(pid)`
   * (TerminateProcess). Windows then also ends the server at once (it is in the supervisor's kill-on-close job object):
   * no clean shutdown. Tests inject a fake.
   */
  kill: (pid: number) => void;
  /** Waits between supervisor status checks (tests: instant). */
  sleep?: (ms: number) => Promise<void>;
  /** How long uninstall waits for the supervisor to stop (after asking it to) before ending it. */
  stopWaitMs?: number;
  out: (line: string) => void;
  /** Start the server with `--use-env-proxy` (Node's fetch then honours HTTPS_PROXY / HTTP_PROXY / NO_PROXY). */
  proxied?: boolean;
  /** Machine-readable status. */
  json?: boolean;
}

export interface InstallPlan {
  userId: string;
  paths: AutostartPaths;
  supervisorPath: string;
  /** What the hidden launcher runs. */
  commandLine: string;
  launcherScript: string;
  taskXml: string;
  /** wscript.exe */
  taskCommand: string;
  taskArguments: string;
}

export class AutostartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AutostartError';
  }
}

/** `DOMAIN\user` of whoever runs the install. */
export function currentUserId(env: NodeJS.ProcessEnv): string {
  const user = env.USERNAME?.trim();
  if (!user) throw new AutostartError('USERNAME is not set; cannot tell which Windows user the task is for.');
  const domain = (env.USERDOMAIN ?? env.COMPUTERNAME ?? '').trim();
  return domain ? `${domain}\\${user}` : user;
}

/** Everything the install writes and registers, computed without touching anything (unit-tested). */
export function planInstall(deps: Pick<AutostartDeps, 'dataDir' | 'env' | 'nodePath' | 'serverRoot' | 'proxied'>): InstallPlan {
  for (const [label, p] of [
    ['node.exe path', deps.nodePath],
    ['server folder', deps.serverRoot],
    ['data folder', deps.dataDir],
  ] as const) {
    if (!win32.isAbsolute(p) || p.startsWith('\\\\')) throw new AutostartError(`${label} must be an absolute local path: ${p}`);
    assertNoEnvExpansion(label, p);
  }
  const userId = currentUserId(deps.env);
  const paths = autostartPaths(deps.dataDir);
  const supervisorPath = supervisorEntry(deps.serverRoot);
  const supervisorArgs = [supervisorPath, '--data-dir', deps.dataDir, '--watch-parent', ...(deps.proxied ? ['--proxied'] : [])];
  const commandLine = buildCommandLine(deps.nodePath, supervisorArgs);
  const launcherScript = buildLauncherScript({ commandLine, workingDirectory: deps.serverRoot });
  const taskCommand = systemProgram(deps.env, 'wscript.exe');
  // //E:jscript: the engine is fixed, not taken from the .js file association (which an editor or dev tool may own).
  const taskArguments = ['//B', '//Nologo', '//E:jscript', quoteWindowsArg(paths.launcher)].join(' ');
  assertNoEnvExpansion('task arguments', taskArguments);
  const taskXml = buildTaskXml({
    userId,
    command: taskCommand,
    arguments: taskArguments,
    workingDirectory: deps.serverRoot,
    description:
      'Starts PC Remote (the PC program for the PC Remote iPhone app) hidden at logon and restarts it if it crashes. ' +
      'Remove with: npm run autostart:uninstall',
  });
  return { userId, paths, supervisorPath, commandLine, launcherScript, taskXml, taskCommand, taskArguments };
}

function firstLine(s: string): string {
  return s.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
}

export async function installAutostart(deps: AutostartDeps): Promise<number> {
  const { out } = deps;
  if (deps.platform !== 'win32') {
    out('Auto-start uses Windows Task Scheduler and only works on Windows.');
    return 1;
  }
  let plan: InstallPlan;
  try {
    plan = planInstall(deps);
  } catch (err) {
    if (err instanceof AutostartError || err instanceof UnsafeArgumentError) {
      out(`Cannot install auto-start: ${err.message}`);
      return 1;
    }
    throw err;
  }
  for (const [label, p] of [
    ['node.exe', deps.nodePath],
    ['supervisor', plan.supervisorPath],
  ] as const) {
    if (!(await deps.fs.exists(p))) {
      out(`Cannot install auto-start: ${label} not found at ${p}`);
      return 1;
    }
  }

  await deps.fs.mkdir(plan.paths.dir);
  await deps.fs.writeFile(plan.paths.launcher, plan.launcherScript);
  await deps.fs.writeFile(plan.paths.taskXml, encodeTaskXml(plan.taskXml));

  const res = await runCommand(deps.run, createTaskCommand(deps.env, plan.paths.taskXml));
  if (res.code !== 0) {
    out(`Task Scheduler refused the task (exit ${res.code}): ${firstLine(res.stderr) || firstLine(res.stdout)}`);
    return 1;
  }
  out('');
  out(`  Auto-start installed: task "${TASK_NAME}" for ${plan.userId}.`);
  out('  PC Remote now starts hidden every time you sign in to Windows and restarts itself if it crashes.');
  out(`  Log file: ${plan.paths.logFile}`);
  if (deps.proxied) {
    out('  Proxy:    on (--use-env-proxy): notifications to Bark go through HTTPS_PROXY.');
    for (const l of await logonProxyWarning(deps)) out(l);
  }
  out('');
  out(`  Start it now without signing out:  schtasks /Run /TN "${TASK_NAME}"   (stop any \`npm start\` first: same port)`);
  out('  Check it:                          npm run autostart:status');
  out('  Remove it:                         npm run autostart:uninstall');
  out('');
  return 0;
}

/** Persistent environment the logon task inherits: the user's, then the machine's (read-only `reg query`). */
export const LOGON_ENV_KEYS = ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'] as const;
export const REG_TIMEOUT_MS = 10_000;

/**
 * With --proxied, the auto-started server only sees HTTPS_PROXY if it is in the Windows logon environment, not just
 * exported in the shell that ran the install. Checks the registry read-only and returns warning lines (empty = fine).
 * Never prints the value (it may contain proxy credentials).
 */
export async function logonProxyWarning(deps: Pick<AutostartDeps, 'env' | 'run'>): Promise<string[]> {
  let unknown = false;
  for (const key of LOGON_ENV_KEYS) {
    try {
      const res = await deps.run(systemProgram(deps.env, 'reg.exe'), ['query', key, '/v', 'HTTPS_PROXY'], {
        timeout: REG_TIMEOUT_MS,
        windowsHide: true,
      });
      if (res.code === 0 && /^\s*HTTPS_PROXY\s+REG_(?:EXPAND_)?SZ\s+\S/im.test(res.stdout)) return [];
      if (res.code !== 0 && res.code !== 1) unknown = true; // 1 = value not there
    } catch {
      unknown = true;
    }
  }
  const inShell = Boolean((deps.env.HTTPS_PROXY ?? deps.env.https_proxy)?.trim());
  return [
    '',
    unknown
      ? '  WARNING: could not check whether HTTPS_PROXY is set for Windows logon.'
      : '  WARNING: HTTPS_PROXY is not set in your Windows environment (user or system).',
    inShell
      ? '  It is set in this shell only; the auto-started PC Remote will not see it.'
      : '  It is not set in this shell either.',
    '  Without it the auto-started PC Remote sends notifications directly (proxied mode is optional). Set it for',
    '  your user (System Properties > Environment Variables), then sign out and in, if you want them to go through the proxy.',
  ];
}

async function queryTask(deps: AutostartDeps): Promise<{ ok: true; status: TaskStatus } | { ok: false; error: string }> {
  try {
    const res = await runCommand(deps.run, statusCommand(deps.env));
    if (res.code !== 0) return { ok: false, error: firstLine(res.stderr) || `PowerShell exit ${res.code}` };
    return { ok: true, status: parseTaskStatus(res.stdout) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function uninstallAutostart(deps: AutostartDeps): Promise<number> {
  const { out } = deps;
  if (deps.platform !== 'win32') {
    out('Auto-start uses Windows Task Scheduler and only works on Windows.');
    return 1;
  }
  const paths = autostartPaths(deps.dataDir);
  const task = await queryTask(deps);
  const installed = !task.ok || task.status.installed; // can't tell → try to delete anyway
  if (installed) {
    await runCommand(deps.run, endTaskCommand(deps.env)); // not running is fine
    const res = await runCommand(deps.run, deleteTaskCommand(deps.env));
    if (res.code !== 0) {
      if (!task.ok) {
        out(`Could not remove the task "${TASK_NAME}" (it may not exist): ${firstLine(res.stderr) || `exit ${res.code}`}`);
      } else {
        out(`Task Scheduler refused to remove "${TASK_NAME}" (exit ${res.code}): ${firstLine(res.stderr) || firstLine(res.stdout)}`);
        return 1;
      }
    } else {
      out(`Auto-start removed: task "${TASK_NAME}" deleted.`);
    }
  } else {
    out(`Auto-start was not installed (no task "${TASK_NAME}").`);
  }
  await stopAutostartedSupervisor(deps);
  await deps.fs.removeFile(paths.launcher);
  await deps.fs.removeFile(paths.taskXml);
  await deps.fs.removeEmptyDir(paths.dir);
  out(`Logs are kept in ${paths.logDir}`);
  return 0;
}

export const SUPERVISOR_POLL_MS = 1_000;
/**
 * How long a supervisor that didn't obey the stop request gets before it is ended: its own parent check (every
 * PARENT_CHECK_MS, it notices the ended task) plus a margin.
 */
export const SUPERVISOR_STOP_WAIT_MS = PARENT_CHECK_MS + 3_000;

function asStatus(v: unknown): SupervisorStatus | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Partial<SupervisorStatus>;
  return typeof s.state === 'string' && Number.isInteger(s.pid) && (s.pid as number) > 0 ? (s as SupervisorStatus) : null;
}

/** Still supervising (not already on its way out). */
const isActive = (s: SupervisorStatus) => s.state !== 'stopping' && s.state !== 'stopped';

/**
 * After the task is ended, an auto-started supervisor (watchParent) is asked over its pipe to stop: it sends the server
 * its clean-shutdown request (modules stopped, sockets closed, the server's own children ended properly) and ends.
 * (It would also notice its launcher is gone, but only by PID, which Windows may reuse.) Only if it is still
 * supervising after SUPERVISOR_STOP_WAIT_MS is it ended with deps.kill, which takes the server down with it, uncleanly.
 * A supervisor started by hand (`npm run supervise`) is left alone.
 */
async function stopAutostartedSupervisor(deps: AutostartDeps): Promise<void> {
  const { out } = deps;
  const pipe = supervisorPipe(deps.dataDir);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const waitMs = deps.stopWaitMs ?? SUPERVISOR_STOP_WAIT_MS;
  let st = asStatus(await deps.querySupervisor(pipe));
  if (!st) return;
  if (st.watchParent !== true) {
    out(`A PC Remote supervisor started by hand (pid ${st.pid}) is still running; it was not started by the task, so it is left alone.`);
    return;
  }
  if (st.pid === process.pid) return; // never ourselves
  if (isActive(st)) {
    const pid = st.pid;
    st = asStatus(await deps.stopSupervisor(pipe)) ?? asStatus(await deps.querySupervisor(pipe));
    if (st && st.pid !== pid) st = null; // a different supervisor answered: not the one we asked
  }
  for (let waited = 0; st && isActive(st) && waited < waitMs; waited += SUPERVISOR_POLL_MS) {
    await sleep(SUPERVISOR_POLL_MS);
    st = asStatus(await deps.querySupervisor(pipe));
  }
  if (!st || !isActive(st)) {
    out('The auto-started PC Remote has stopped (or is finishing its clean shutdown).');
    return;
  }
  if (st.pid === process.pid) return;
  try {
    deps.kill(st.pid);
    out(
      `The auto-started PC Remote did not stop when asked; ended its supervisor (pid ${st.pid}). ` +
        'Windows ended the server with it (no clean shutdown).',
    );
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') out('The auto-started PC Remote has stopped.');
    else out(`Could not end the auto-started PC Remote supervisor (pid ${st.pid}): ${err instanceof Error ? err.message : String(err)}. Sign out to stop it.`);
  }
}

export interface AutostartReport {
  task: TaskStatus | { error: string };
  supervisor: SupervisorStatus | null;
  logFile: string;
}

export async function autostartStatus(deps: AutostartDeps): Promise<number> {
  const { out } = deps;
  const paths = autostartPaths(deps.dataDir);
  const task = deps.platform === 'win32' ? await queryTask(deps) : ({ ok: false, error: 'not Windows' } as const);
  const supervisor = (await deps.querySupervisor(supervisorPipe(deps.dataDir))) as SupervisorStatus | null;
  const report: AutostartReport = { task: task.ok ? task.status : { error: task.error }, supervisor, logFile: paths.logFile };
  if (deps.json) {
    out(JSON.stringify(report, null, 2));
    return 0;
  }
  out('');
  if (!task.ok) out(`  Task:        could not be read (${task.error})`);
  else if (!task.status.installed) out(`  Task:        not installed (npm run autostart:install)`);
  else {
    const s = task.status;
    out(`  Task:        "${TASK_NAME}" installed, ${s.state.toLowerCase()} — ${describeTaskResult(s.lastTaskResult)}`);
    if (s.lastRunTime && !s.lastRunTime.startsWith('1999-')) out(`  Last start:  ${s.lastRunTime}`);
  }
  if (supervisor) {
    out(`  PC Remote:   running (supervisor pid ${supervisor.pid}, server pid ${supervisor.childPid ?? '-'}, ${supervisor.state})`);
    out(`  Restarts:    ${supervisor.restarts} since ${supervisor.startedAt ?? '?'}`);
    if (supervisor.lastExit) out(`  Last exit:   code ${supervisor.lastExit.code ?? '-'} at ${supervisor.lastExit.at}`);
  } else {
    out('  PC Remote:   no auto-started instance running');
  }
  out(`  Log file:    ${paths.logFile}`);
  out('');
  return 0;
}

/**
 * CLI flags. `npm run autostart:install --proxied` (no `--`) is taken by npm as its own config flag and never reaches
 * argv; npm then exposes it as npm_config_proxied=true, so that counts too.
 */
export function parseAutostartFlags(flags: readonly string[], env: NodeJS.ProcessEnv): { proxied: boolean; json: boolean } {
  return { proxied: flags.includes('--proxied') || env.npm_config_proxied === 'true', json: flags.includes('--json') };
}

export async function runAutostartCommand(command: string | undefined, deps: AutostartDeps): Promise<number> {
  switch (command) {
    case 'install':
      return installAutostart(deps);
    case 'uninstall':
      return uninstallAutostart(deps);
    case 'status':
      return autostartStatus(deps);
    default:
      deps.out('Usage: node src/core/cli/autostart.ts <install [--proxied] | uninstall | status [--json]>');
      deps.out('  through npm: npm run autostart:install:proxied  (or: npm run autostart:install -- --proxied)');
      return 2;
  }
}
