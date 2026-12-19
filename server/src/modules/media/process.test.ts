import assert from 'node:assert/strict';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { createRunner, ProcessStartError, RunnerStoppedError, type SpawnFn } from './process.ts';

interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  exitCode: number | null;
  signalCode: string | null;
  killed: string[];
  kill(sig?: string): boolean;
  finish(code: number | null): void;
}

function makeChild(): FakeChild {
  const c = new EventEmitter() as FakeChild;
  c.stdout = new PassThrough();
  c.stderr = new PassThrough();
  c.exitCode = null;
  c.signalCode = null;
  c.killed = [];
  c.kill = (sig = 'SIGTERM') => {
    c.killed.push(sig);
    c.signalCode = sig;
    setImmediate(() => c.emit('close', null));
    return true;
  };
  c.finish = (code) => {
    c.exitCode = code;
    c.stdout.end();
    c.stderr.end();
    setImmediate(() => c.emit('close', code));
  };
  return c;
}

function fakeSpawn() {
  const calls: Array<{ command: string; args: readonly string[]; options: SpawnOptions; child: FakeChild }> = [];
  const spawn: SpawnFn = (command, args, options) => {
    const child = makeChild();
    calls.push({ command, args, options, child });
    return child as unknown as ChildProcess;
  };
  return { spawn, calls };
}

describe('createRunner', () => {
  it('spawns without a shell, hidden, stdin ignored, and collects output', async () => {
    const f = fakeSpawn();
    const runner = createRunner(f.spawn);
    const p = runner.run('ffprobe', ['-v', 'error', 'file:C:\\a b.jpg'], { timeoutMs: 1000 });
    const { child, options, args } = f.calls[0]!;
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    assert.deepEqual(args, ['-v', 'error', 'file:C:\\a b.jpg']);
    assert.equal(runner.active, 1);
    child.stdout.write('{"ok":');
    child.stdout.write('true}');
    child.stderr.write('warn');
    child.finish(0);
    const r = await p;
    assert.deepEqual(r, { exitCode: 0, stdout: '{"ok":true}', stderr: 'warn', timedOut: false });
    assert.equal(runner.active, 0);
  });

  it('caps output', async () => {
    const f = fakeSpawn();
    const runner = createRunner(f.spawn);
    const p = runner.run('x', [], { timeoutMs: 1000, maxOutputBytes: 4 });
    f.calls[0]!.child.stdout.write('123456789');
    f.calls[0]!.child.finish(1);
    const r = await p;
    assert.equal(r.stdout, '1234');
    assert.equal(r.exitCode, 1);
  });

  it('kills the child on timeout', async () => {
    const f = fakeSpawn();
    const runner = createRunner(f.spawn);
    const r = await runner.run('ffmpeg', [], { timeoutMs: 10 });
    assert.equal(r.timedOut, true);
    assert.equal(r.exitCode, null);
    assert.deepEqual(f.calls[0]!.child.killed, ['SIGKILL']);
  });

  it('rejects with ProcessStartError when the program is missing', async () => {
    const f = fakeSpawn();
    const runner = createRunner(f.spawn);
    const p = runner.run('ffmpeg', [], { timeoutMs: 1000 });
    f.calls[0]!.child.emit('error', Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' }));
    await assert.rejects(p, (err: unknown) => err instanceof ProcessStartError && err.code === 'ENOENT');
    assert.equal(runner.active, 0);
  });

  it('rejects when spawn throws synchronously', async () => {
    const runner = createRunner(() => {
      throw Object.assign(new Error('bad'), { code: 'EINVAL' });
    });
    await assert.rejects(runner.run('x', [], { timeoutMs: 10 }), ProcessStartError);
  });

  it('kills the child when its signal aborts and resolves with exitCode null', async () => {
    const f = fakeSpawn();
    const runner = createRunner(f.spawn);
    const ac = new AbortController();
    const p = runner.run('ffmpeg', [], { timeoutMs: 60_000, signal: ac.signal });
    assert.equal(runner.active, 1);
    ac.abort();
    assert.deepEqual(f.calls[0]!.child.killed, ['SIGKILL']);
    const r = await p;
    assert.equal(r.exitCode, null);
    assert.equal(r.timedOut, false);
    assert.equal(runner.active, 0);
  });

  it('an already-aborted signal starts nothing', async () => {
    const f = fakeSpawn();
    const runner = createRunner(f.spawn);
    const ac = new AbortController();
    ac.abort();
    const r = await runner.run('ffmpeg', [], { timeoutMs: 1000, signal: ac.signal });
    assert.equal(r.exitCode, null);
    assert.equal(f.calls.length, 0);
  });

  it('a signal aborted after the child exited does nothing', async () => {
    const f = fakeSpawn();
    const runner = createRunner(f.spawn);
    const ac = new AbortController();
    const p = runner.run('ffmpeg', [], { timeoutMs: 1000, signal: ac.signal });
    f.calls[0]!.child.finish(0);
    assert.equal((await p).exitCode, 0);
    ac.abort();
    assert.deepEqual(f.calls[0]!.child.killed, []);
  });

  it('stop() kills running children and refuses new runs', async () => {
    const f = fakeSpawn();
    const runner = createRunner(f.spawn);
    const p = runner.run('ffmpeg', [], { timeoutMs: 60_000 });
    runner.stop();
    assert.deepEqual(f.calls[0]!.child.killed, ['SIGKILL']);
    const r = await p;
    assert.equal(r.exitCode, null);
    await assert.rejects(runner.run('ffmpeg', [], { timeoutMs: 10 }), RunnerStoppedError);
    assert.equal(f.calls.length, 1);
  });
});
