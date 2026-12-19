import { system32 } from '../process/kill-tree.ts';

/** What actually gets spawned for an action. */
export interface Invocation {
  command: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

export function isBatchFile(command: string): boolean {
  return /\.(bat|cmd)$/i.test(command.trim());
}

/** Characters cmd.exe still interprets inside double quotes (plus line breaks and NUL). */
const UNSAFE_FOR_CMD = /["%\r\n\0]/;

/** Why a batch-file action can't be run safely, or null when it can. */
export function batchArgProblem(command: string, args: readonly string[]): string | null {
  for (const part of [command, ...args]) {
    if (UNSAFE_FOR_CMD.test(part)) return 'batch file command/args may not contain " % or line breaks';
  }
  return null;
}

/**
 * Normal programs are spawned directly (no shell). Node refuses to spawn .bat/.cmd without a shell,
 * so those go through `cmd.exe /d /v:off /s /c ""file" "arg" …"` with every part quoted. Actions only
 * come from the PC's own config.json (the phone can't supply any text), and parts containing
 * characters cmd would still expand are rejected when the catalog is built.
 */
export function buildInvocation(command: string, args: readonly string[]): Invocation {
  if (!isBatchFile(command)) return { command, args: [...args], windowsVerbatimArguments: false };
  const line = [command, ...args].map((p) => `"${p}"`).join(' ');
  return {
    command: system32('cmd.exe'),
    args: ['/d', '/v:off', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true,
  };
}
