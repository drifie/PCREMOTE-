/**
 * PC section payloads — mirror server/src/modules/pc (status/types.ts, actions/types.ts, clipboard/*).
 * Keep in sync with the server; the server tests show real payloads.
 */

export interface PcStatus {
  hostname: string;
  os: string;
  uptimeSec: number;
  cpu: { model: string; cores: number; usagePercent: number };
  memory: { totalBytes: number; usedBytes: number };
  disks: { mount: string; totalBytes: number; freeBytes: number }[];
  gpu: { name: string; utilPercent: number | null; memUsedMB: number | null; memTotalMB: number | null; tempC: number | null } | null;
  battery: { percent: number; charging: boolean; pluggedIn: boolean } | null;
  /** When the snapshot was taken (ISO). */
  at: string;
}

/** GET /api/pc/actions item — the phone never sees the command itself. */
export interface PcAction {
  id: string;
  name: string;
  confirm: boolean;
  background: boolean;
  builtIn: boolean;
  /** Restart PC / Shutdown PC: the phone asks for the power password (0561) and sends it with the run request. */
  requiresPassword?: boolean;
}

export interface ForegroundRunResult {
  actionId: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  truncated: boolean;
}

export interface BackgroundRunResult {
  actionId: string;
  started: true;
  pid: number;
}

export type RunActionResult = ForegroundRunResult | BackgroundRunResult;

/** `pc.action.started` (background actions only). */
export interface ActionStartedEvent {
  actionId: string;
  name: string;
  pid: number;
  background: true;
}

/** `pc.action.finished` (foreground + background). */
export interface ActionFinishedEvent {
  actionId: string;
  name: string;
  background: boolean;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  error?: string;
}

/** GET /api/pc/clipboard. */
export interface ClipboardText {
  text: string;
  truncated: boolean;
}

export function isBackgroundResult(r: RunActionResult): r is BackgroundRunResult {
  return (r as BackgroundRunResult).started === true;
}
