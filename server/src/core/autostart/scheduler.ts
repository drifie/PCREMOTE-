import { execFile } from 'node:child_process';
import { TASK_NAME, systemProgram } from './paths.ts';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  timeout: number;
  windowsHide: true;
  env?: NodeJS.ProcessEnv;
}

/** Runs a program (no shell) and reports its exit code. Rejects only when it couldn't be started at all. */
export type RunFn = (file: string, args: readonly string[], opts: RunOptions) => Promise<RunResult>;

export const defaultRun: RunFn = (file, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { ...opts, shell: false, encoding: 'utf8', killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && typeof (err as { code?: unknown }).code !== 'number') {
          reject(err);
          return;
        }
        resolve({ code: err ? Number((err as { code?: unknown }).code) : 0, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });

export const SCHTASKS_TIMEOUT_MS = 30_000;

export interface Command {
  file: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

/** Registers (or replaces) the task from the XML definition. Run only by `npm run autostart:install`. */
export function createTaskCommand(env: NodeJS.ProcessEnv, xmlPath: string): Command {
  return { file: systemProgram(env, 'schtasks.exe'), args: ['/Create', '/TN', TASK_NAME, '/XML', xmlPath, '/F'] };
}

/** Ends the running task instance (the launcher); the supervisor notices and stops the server gracefully. */
export function endTaskCommand(env: NodeJS.ProcessEnv): Command {
  return { file: systemProgram(env, 'schtasks.exe'), args: ['/End', '/TN', TASK_NAME] };
}

export function deleteTaskCommand(env: NodeJS.ProcessEnv): Command {
  return { file: systemProgram(env, 'schtasks.exe'), args: ['/Delete', '/TN', TASK_NAME, '/F'] };
}

/**
 * Read-only query through the ScheduledTasks PowerShell module: language-independent JSON (schtasks /Query output is
 * localized). The task name is passed through the environment, never pasted into the script.
 */
export const STATUS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$t = Get-ScheduledTask -TaskPath '\\' -TaskName $env:PCR_TASK_NAME -ErrorAction SilentlyContinue",
  "if (-not $t) { '{\"installed\":false}'; exit 0 }",
  '$i = Get-ScheduledTaskInfo -InputObject $t',
  '$a = @($t.Actions)[0]',
  '$last = $null; if ($i.LastRunTime) { $last = $i.LastRunTime.ToUniversalTime().ToString(\'o\') }',
  '$next = $null; if ($i.NextRunTime) { $next = $i.NextRunTime.ToUniversalTime().ToString(\'o\') }',
  '[pscustomobject]@{',
  '  installed = $true',
  '  state = [string]$t.State',
  '  lastRunTime = $last',
  '  lastTaskResult = [int64]$i.LastTaskResult',
  '  nextRunTime = $next',
  '  execute = [string]$a.Execute',
  '  arguments = [string]$a.Arguments',
  '} | ConvertTo-Json -Compress',
].join('\n');

export function statusCommand(env: NodeJS.ProcessEnv): Command {
  return {
    file: systemProgram(env, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-Command', STATUS_SCRIPT],
    env: { ...env, PCR_TASK_NAME: TASK_NAME },
  };
}

export type TaskStatus =
  | { installed: false }
  | {
      installed: true;
      /** Ready | Running | Disabled | Queued | Unknown */
      state: string;
      lastRunTime: string | null;
      lastTaskResult: number;
      nextRunTime: string | null;
      execute: string;
      arguments: string;
    };

/** Parses the status script's JSON. Throws on anything unexpected. */
export function parseTaskStatus(stdout: string): TaskStatus {
  const line = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
  const v = JSON.parse(line) as Record<string, unknown>;
  if (!v || typeof v !== 'object') throw new Error('unexpected task status');
  if (v.installed === false) return { installed: false };
  if (v.installed !== true) throw new Error('unexpected task status');
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  const strOrNull = (x: unknown) => (typeof x === 'string' && x ? x : null);
  return {
    installed: true,
    state: str(v.state) || 'Unknown',
    lastRunTime: strOrNull(v.lastRunTime),
    lastTaskResult: typeof v.lastTaskResult === 'number' ? v.lastTaskResult : -1,
    nextRunTime: strOrNull(v.nextRunTime),
    execute: str(v.execute),
    arguments: str(v.arguments),
  };
}

/** Well-known Task Scheduler result codes, for a readable status line. */
export function describeTaskResult(code: number): string {
  const known: Record<number, string> = {
    0: 'last run finished OK',
    0x41300: 'ready to run',
    0x41301: 'running now',
    0x41303: 'has not run yet',
    0x41306: 'was ended by a user',
    0x8004131f: 'an instance was already running',
    0x800710e0: 'was refused (e.g. user not logged on)',
  };
  const unsigned = code < 0 ? code >>> 0 : code;
  return known[unsigned] ?? `last result 0x${unsigned.toString(16)}`;
}

export async function runCommand(run: RunFn, cmd: Command, timeout = SCHTASKS_TIMEOUT_MS): Promise<RunResult> {
  return run(cmd.file, cmd.args, { timeout, windowsHide: true, ...(cmd.env ? { env: cmd.env } : {}) });
}
