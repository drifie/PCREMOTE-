/** A runnable action after validation (from config.json, or the built-in lock). */
export interface CatalogAction {
  id: string;
  name: string;
  command: string;
  args: string[];
  cwd?: string;
  confirm: boolean;
  background: boolean;
  timeoutSec: number;
  builtIn: boolean;
  /** Required when the action is password protected (Restart PC / Shutdown PC). Never sent to the phone. */
  password?: string;
}

/** What GET /actions shows the phone — never the command, args, cwd or password. */
export interface PublicAction {
  id: string;
  name: string;
  confirm: boolean;
  background: boolean;
  builtIn: boolean;
  requiresPassword: boolean;
}

export interface ForegroundRunResult {
  actionId: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  /** stdout or stderr was longer than the 64 KB cap. */
  truncated: boolean;
}

export interface BackgroundRunResult {
  actionId: string;
  started: true;
  pid: number;
}

export type RunActionResult = ForegroundRunResult | BackgroundRunResult;

export const DEFAULT_TIMEOUT_SEC = 60;
export const MAX_TIMEOUT_SEC = 24 * 60 * 60;
export const OUTPUT_CAP_BYTES = 64 * 1024;
