/**
 * Windows command-line quoting (the rules CommandLineToArgvW / the MSVC runtime / Node use to split argv).
 * Only needed where Windows forces one command string on us (Task Scheduler arguments, WScript.Shell.Run).
 */

export class UnsafeArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeArgumentError';
  }
}

/** Characters that can never be passed safely in a command string: NUL and line breaks. */
const NEVER = /[\0\r\n]/;

/**
 * Quotes one argument so it survives command-line splitting unchanged: wraps it in quotes when it contains
 * whitespace or quotes (or is empty), escapes embedded quotes and doubles backslashes that precede a quote.
 */
export function quoteWindowsArg(arg: string): string {
  if (NEVER.test(arg)) throw new UnsafeArgumentError('argument contains a NUL or line break');
  if (arg.length > 0 && !/[\s"]/.test(arg)) return arg;
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes++;
      continue;
    }
    out += ch === '"' ? `${'\\'.repeat(backslashes * 2 + 1)}"` : `${'\\'.repeat(backslashes)}${ch}`;
    backslashes = 0;
  }
  return `${out}${'\\'.repeat(backslashes * 2)}"`;
}

/**
 * `program arg1 arg2 …` as one string. The program path follows simpler rules (no escapes, quotes only delimit),
 * so it must not contain a quote — no Windows path can.
 */
export function buildCommandLine(program: string, args: readonly string[]): string {
  if (NEVER.test(program) || program.includes('"') || !program) throw new UnsafeArgumentError('invalid program path');
  const prog = /\s/.test(program) ? `"${program}"` : program;
  return [prog, ...args.map(quoteWindowsArg)].join(' ');
}

/**
 * Task Scheduler and WScript.Shell.Run expand `%NAME%` inside command strings, so a value containing `%`
 * could turn into something else at run time. Refuse it (with the offending value named) instead.
 */
export function assertNoEnvExpansion(label: string, value: string): void {
  if (value.includes('%')) {
    throw new UnsafeArgumentError(`${label} contains "%", which Windows would expand as an environment variable: ${value}`);
  }
  if (NEVER.test(value)) throw new UnsafeArgumentError(`${label} contains a NUL or line break`);
}
