import { firstErrorLine, powershellRequest } from '../process/powershell.ts';
import { ProcessStartError, type ProcessRunner } from '../process/run-process.ts';

/** 1 MB of UTF-8 — the most text the clipboard API reads or writes. */
export const CLIPBOARD_MAX_BYTES = 1024 * 1024;

export interface ClipboardText {
  text: string;
  /** The PC clipboard held more than the limit; `text` is the start of it. */
  truncated: boolean;
}

/** Where clipboard text really lives. Tests always use a fake — never the real clipboard. */
export interface ClipboardBackend {
  readText(maxChars: number): Promise<ClipboardText>;
  writeText(text: string): Promise<void>;
}

export class ClipboardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClipboardError';
  }
}

/**
 * Reads the clipboard as text (non-text content → ""). Text crosses the process boundary as base64
 * of UTF-8, so console code pages can never mangle it. Input: PCR_MAX_CHARS (env).
 */
export const READ_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$max = [int]$env:PCR_MAX_CHARS',
  '$t = Get-Clipboard -Raw',
  "if ($null -eq $t) { $t = '' }",
  '$t = [string]$t',
  "$flag = 'F'",
  "if ($t.Length -gt $max) { $t = $t.Substring(0, $max); $flag = 'T' }",
  '[Console]::Out.Write($flag + [char]10 + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t)))',
].join('\n');

/** Sets the clipboard from base64 UTF-8 text on stdin; empty text clears it. Prints "OK". */
export const WRITE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$b64 = [Console]::In.ReadToEnd().Trim()',
  '$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))',
  'if ($t.Length -eq 0) {',
  '  Add-Type -AssemblyName System.Windows.Forms',
  '  [System.Windows.Forms.Clipboard]::Clear()',
  '} else {',
  '  Set-Clipboard -Value $t',
  '}',
  "[Console]::Out.Write('OK')",
].join('\n');

const READ_OUTPUT = /^([TF])(?:\r?\n([A-Za-z0-9+/]*={0,2}))?$/;

export function parseReadOutput(stdout: string): ClipboardText {
  const m = READ_OUTPUT.exec(stdout.trim());
  if (!m) throw new ClipboardError('unexpected clipboard output');
  return { text: Buffer.from(m[2] ?? '', 'base64').toString('utf8'), truncated: m[1] === 'T' };
}

/** Clipboard through Windows PowerShell `Get-Clipboard -Raw` / `Set-Clipboard`. */
export function createPowerShellClipboard(runner: ProcessRunner, opts: { timeoutMs?: number } = {}): ClipboardBackend {
  const timeoutMs = opts.timeoutMs ?? 10_000;

  async function run(req: Parameters<ProcessRunner['run']>[0], what: string) {
    let r;
    try {
      r = await runner.run(req);
    } catch (err) {
      if (err instanceof ProcessStartError) throw new ClipboardError(err.message);
      throw err;
    }
    if (r.timedOut) throw new ClipboardError(`clipboard ${what} timed out`);
    if (r.exitCode !== 0) throw new ClipboardError(`clipboard ${what} failed: ${firstErrorLine(r.stderr) || `exit ${r.exitCode}`}`);
    return r;
  }

  return {
    async readText(maxChars) {
      const r = await run(
        powershellRequest(READ_SCRIPT, {
          env: { PCR_MAX_CHARS: String(Math.max(0, Math.trunc(maxChars))) },
          timeoutMs,
          // base64 of ≤ maxChars UTF-16 units: ≤ 3 UTF-8 bytes each, ×4/3, plus slack.
          maxOutputBytes: Math.ceil(maxChars * 4) + 1024,
        }),
        'read',
      );
      if (r.stdoutTruncated) throw new ClipboardError('clipboard output too large');
      return parseReadOutput(r.stdout.toString('latin1'));
    },
    async writeText(text) {
      const r = await run(
        powershellRequest(WRITE_SCRIPT, {
          input: Buffer.from(text, 'utf8').toString('base64'),
          timeoutMs,
          maxOutputBytes: 64 * 1024,
        }),
        'write',
      );
      if (r.stdout.toString('utf8').trim() !== 'OK') throw new ClipboardError('clipboard write was not confirmed');
    },
  };
}
