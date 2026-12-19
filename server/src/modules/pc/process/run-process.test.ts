import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeChild, fakeSpawn, tick } from '../test-helpers.ts';
import { ProcessStartError, createProcessRunner, type SpawnFn } from './run-process.ts';

test('runner: spawns without a shell, hidden, with merged env, cwd and stdin input', async () => {
  const { spawn, calls } = fakeSpawn((c) => {
    setImmediate(() => {
      c.child.stdout.write('out');
      c.child.stderr.write('err');
      c.child.finish(0);
    });
  });
  const runner = createProcessRunner({ spawn, killTree: () => {} });
  const r = await runner.run({
    command: 'tool.exe',
    args: ['a b', '"q"'],
    cwd: 'C:\\work dir',
    env: { PCR_X: '1' },
    input: 'hello',
    timeoutMs: 5000,
    maxOutputBytes: 1024,
  });
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.command, 'tool.exe');
  assert.deepEqual(call.args, ['a b', '"q"']);
  assert.equal(call.options.shell, false);
  assert.equal(call.options.windowsHide, true);
  assert.equal(call.options.cwd, 'C:\\work dir');
  assert.equal((call.options.env as NodeJS.ProcessEnv).PCR_X, '1');
  assert.equal((call.options.env as NodeJS.ProcessEnv).PATH ?? (call.options.env as NodeJS.ProcessEnv).Path, process.env.PATH ?? process.env.Path);
  assert.equal(call.options.windowsVerbatimArguments, undefined);
  assert.equal(call.child.stdinData, 'hello');
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout.toString(), 'out');
  assert.equal(r.stderr.toString(), 'err');
  assert.equal(r.timedOut, false);
  assert.equal(runner.active, 0);
});

test('runner: caps each stream and flags truncation', async () => {
  const { spawn } = fakeSpawn((c) => {
    setImmediate(() => {
      c.child.stdout.write('12345');
      c.child.stdout.write('67890');
      c.child.stderr.write('abc');
      c.child.finish(1);
    });
  });
  const r = await createProcessRunner({ spawn, killTree: () => {} }).run({ command: 'x', args: [], timeoutMs: 5000, maxOutputBytes: 7 });
  assert.equal(r.stdout.toString(), '1234567');
  assert.equal(r.stdoutTruncated, true);
  assert.equal(r.stderr.toString(), 'abc');
  assert.equal(r.stderrTruncated, false);
  assert.equal(r.exitCode, 1);
});

test('runner: timeout kills the tree and reports timedOut with exitCode null', async () => {
  const killed: FakeChild[] = [];
  const { spawn } = fakeSpawn();
  const runner = createProcessRunner({
    spawn,
    killTree: (child) => {
      const fc = child as unknown as FakeChild;
      killed.push(fc);
      setImmediate(() => fc.finish(1));
    },
  });
  const r = await runner.run({ command: 'slow', args: [], timeoutMs: 10, maxOutputBytes: 100 });
  assert.equal(killed.length, 1);
  assert.equal(r.timedOut, true);
  assert.equal(r.exitCode, null);
});

test('runner: gives up waiting for close after the kill grace period', async () => {
  const { spawn } = fakeSpawn();
  const runner = createProcessRunner({ spawn, killTree: () => {}, killGraceMs: 10 });
  const r = await runner.run({ command: 'stuck', args: [], timeoutMs: 5, maxOutputBytes: 100 });
  assert.equal(r.timedOut, true);
  assert.equal(r.exitCode, null);
  assert.equal(runner.active, 0);
});

test('runner: a program that cannot start rejects with ProcessStartError', async () => {
  const { spawn } = fakeSpawn((c) => {
    c.child.pid = undefined;
    setImmediate(() => c.child.emit('error', Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' })));
  });
  const runner = createProcessRunner({ spawn, killTree: () => {} });
  await assert.rejects(runner.run({ command: 'missing.exe', args: [], timeoutMs: 5000, maxOutputBytes: 10 }), (err: unknown) => {
    assert.ok(err instanceof ProcessStartError);
    assert.equal(err.code, 'ENOENT');
    return true;
  });
  assert.equal(runner.active, 0);
});

test('runner: a synchronous spawn throw becomes ProcessStartError', async () => {
  const spawn: SpawnFn = () => {
    throw Object.assign(new Error('bad'), { code: 'EINVAL' });
  };
  await assert.rejects(
    createProcessRunner({ spawn }).run({ command: 'x.bat', args: [], timeoutMs: 100, maxOutputBytes: 10 }),
    ProcessStartError,
  );
});

test('runner: passes windowsVerbatimArguments only when asked', async () => {
  const { spawn, calls } = fakeSpawn((c) => setImmediate(() => c.child.finish(0)));
  await createProcessRunner({ spawn }).run({ command: 'cmd.exe', args: ['/c'], windowsVerbatimArguments: true, timeoutMs: 1000, maxOutputBytes: 10 });
  assert.equal(calls[0]!.options.windowsVerbatimArguments, true);
});

test('runner: killAll kills every running child', async () => {
  const { spawn, calls } = fakeSpawn();
  const killed: unknown[] = [];
  const runner = createProcessRunner({
    spawn,
    killTree: (child) => {
      killed.push(child);
      (child as unknown as FakeChild).finish(null, 'SIGKILL');
    },
  });
  const p1 = runner.run({ command: 'a', args: [], timeoutMs: 60_000, maxOutputBytes: 10 });
  const p2 = runner.run({ command: 'b', args: [], timeoutMs: 60_000, maxOutputBytes: 10 });
  await tick();
  assert.equal(runner.active, 2);
  runner.killAll();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(killed.length, 2);
  assert.equal(calls.length, 2);
  assert.equal(r1.signal, 'SIGKILL');
  assert.equal(r2.exitCode, null);
  assert.equal(runner.active, 0);
});

// A real child process — only Node itself, nothing touching the system.
test('runner (real node child): stdin round trip and exit code', async () => {
  const runner = createProcessRunner();
  const r = await runner.run({
    command: process.execPath,
    args: ['-e', "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{process.stdout.write(d.toUpperCase()+process.env.PCR_T);process.exit(3)})"],
    env: { PCR_T: '!' },
    input: 'héllo',
    timeoutMs: 15_000,
    maxOutputBytes: 1024,
  });
  assert.equal(r.stdout.toString('utf8'), 'HÉLLO!');
  assert.equal(r.exitCode, 3);
});

test('runner (real node child): timeout kills a hanging process', async () => {
  const runner = createProcessRunner();
  const r = await runner.run({ command: process.execPath, args: ['-e', 'setTimeout(()=>{}, 60000)'], timeoutMs: 300, maxOutputBytes: 1024 });
  assert.equal(r.timedOut, true);
  assert.equal(r.exitCode, null);
  assert.ok(r.durationMs < 10_000);
});
