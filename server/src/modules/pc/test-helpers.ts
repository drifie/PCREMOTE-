import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ProcessRunner, RunRequest, RunResult, SpawnFn } from './process/run-process.ts';

/** Test-only helpers for the pc section. Nothing here starts a real process. */

export function result(partial: Partial<Omit<RunResult, 'stdout' | 'stderr'>> & { stdout?: string | Buffer; stderr?: string | Buffer } = {}): RunResult {
  const buf = (v: string | Buffer | undefined) => (v === undefined ? Buffer.alloc(0) : Buffer.isBuffer(v) ? v : Buffer.from(v));
  return {
    exitCode: 0,
    signal: null,
    stdoutTruncated: false,
    stderrTruncated: false,
    timedOut: false,
    durationMs: 5,
    ...partial,
    stdout: buf(partial.stdout),
    stderr: buf(partial.stderr),
  };
}

/** Records every request; answers with `handler` (default: exit 0, no output). */
export class FakeRunner implements ProcessRunner {
  readonly calls: RunRequest[] = [];
  handler: (req: RunRequest) => RunResult | Promise<RunResult>;

  constructor(handler: (req: RunRequest) => RunResult | Promise<RunResult> = () => result()) {
    this.handler = handler;
  }

  async run(req: RunRequest): Promise<RunResult> {
    this.calls.push(req);
    return this.handler(req);
  }
}

/** A ChildProcess look-alike driven by the test. */
export class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly killSignals: (string | number | undefined)[] = [];
  stdinData = '';

  constructor(pid: number | undefined = 4242) {
    super();
    this.pid = pid;
    this.stdin.on('data', (c: Buffer) => (this.stdinData += c.toString('utf8')));
  }

  kill(signal?: string | number): boolean {
    this.killSignals.push(signal);
    return true;
  }

  /** Simulate a normal end. */
  finish(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    this.emit('exit', code, signal);
    this.emit('close', code, signal);
  }

  asChild(): ChildProcess {
    return this as unknown as ChildProcess;
  }
}

export interface SpawnCall {
  command: string;
  args: readonly string[];
  options: SpawnOptions;
  child: FakeChild;
}

/** A spawn() that records calls and hands back FakeChildren (`onSpawn` can script them). */
export function fakeSpawn(onSpawn: (call: SpawnCall) => void = () => {}): { spawn: SpawnFn; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  let nextPid = 1000;
  const spawn: SpawnFn = (command, args, options) => {
    const child = new FakeChild(nextPid++);
    const call = { command, args, options, child };
    calls.push(call);
    onSpawn(call);
    return child.asChild();
  };
  return { spawn, calls };
}

/** A spawn() that throws if anything tries to start a real process. */
export const forbiddenSpawn: SpawnFn = (command) => {
  throw new Error(`test tried to spawn a real process: ${command}`);
};

export const tick = () => new Promise<void>((r) => setImmediate(r));
