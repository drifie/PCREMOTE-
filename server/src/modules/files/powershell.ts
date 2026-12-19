import { execFile, type ChildProcess } from 'node:child_process';

export interface PowerShellOptions {
  /** Data for the script, read there as `$env:NAME`. Never interpolated into the script text. */
  env?: Record<string, string>;
  /** Kill after this long (default 10 s). */
  timeoutMs?: number;
  /** Max stdout size (default 16 MB). */
  maxBuffer?: number;
}

/** Runs a constant PowerShell script and resolves with its stdout (UTF-8). */
export type PowerShellRunner = (script: string, opts?: PowerShellOptions) => Promise<string>;

/** Prepended to every script so non-ASCII file names survive the pipe. */
const PREAMBLE = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ";

export interface PowerShellHost {
  run: PowerShellRunner;
  /** Kills every PowerShell this host started that is still running. */
  stop(): void;
  /** How many are running right now (tests). */
  readonly running: number;
}

/**
 * Starts `powershell.exe -NoProfile -NonInteractive -Command <script>` without a shell, hidden,
 * with a timeout, and tracks the children so the section's stop() can kill them.
 * Scripts must be constants: they may not contain double quotes (they would need command-line
 * escaping); data goes through environment variables.
 */
export function createPowerShellHost(exe = 'powershell.exe'): PowerShellHost {
  const children = new Set<ChildProcess>();
  let stopped = false;

  const run: PowerShellRunner = (script, opts = {}) => {
    if (script.includes('"')) return Promise.reject(new Error('PowerShell scripts must not contain double quotes'));
    if (stopped) return Promise.reject(new Error('PowerShell host stopped'));
    return new Promise<string>((resolve, reject) => {
      const child = execFile(
        exe,
        ['-NoProfile', '-NonInteractive', '-Command', PREAMBLE + script],
        {
          windowsHide: true,
          shell: false,
          timeout: opts.timeoutMs ?? 10_000,
          killSignal: 'SIGKILL',
          maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
          encoding: 'utf8',
          env: { ...process.env, ...opts.env },
        },
        (err, stdout) => {
          children.delete(child);
          if (err) reject(err);
          else resolve(stdout);
        },
      );
      child.stdin?.end();
      children.add(child);
    });
  };

  return {
    run,
    stop() {
      stopped = true;
      for (const c of children) c.kill('SIGKILL');
      children.clear();
    },
    get running() {
      return children.size;
    },
  };
}
