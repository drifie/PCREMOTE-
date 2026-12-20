import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventBus, type BusEvent } from '../../../shared/bus.ts';
import { ApiError } from '../errors.ts';
import { ProcessStartError, type RunRequest } from '../process/run-process.ts';
import { FakeChild, FakeRunner, fakeSpawn, forbiddenSpawn, result, tick } from '../test-helpers.ts';
import { ActionRunner } from './action-runner.ts';
import { ActionCatalog } from './catalog.ts';
import { OUTPUT_CAP_BYTES } from './types.ts';

function setup(opts: { runner?: FakeRunner; spawn?: ReturnType<typeof fakeSpawn>['spawn']; actions?: unknown[] } = {}) {
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.subscribe('pc', (e) => events.push(e));
  const runner = opts.runner ?? new FakeRunner(() => result({ stdout: 'done', stderr: '', durationMs: 12 }));
  const killed: FakeChild[] = [];
  const actions = new ActionRunner({
    catalog: new ActionCatalog(
      opts.actions ?? [
        { id: 'hello', name: 'Hello', command: 'C:\\t\\hello.exe', args: ['-x'], cwd: 'C:\\t', timeoutSec: 2 },
        { id: 'batch', name: 'Batch', command: 'C:\\t\\b.cmd', args: ['a b'] },
        { id: 'dev', name: 'Dev', command: 'C:\\t\\dev.exe', args: [], background: true },
      ],
    ),
    runner,
    spawn: opts.spawn ?? forbiddenSpawn,
    killTree: (c) => killed.push(c as unknown as FakeChild),
    bus,
  });
  return { actions, runner, events, killed };
}

function apiError(status: number, code: string) {
  return (err: unknown) => {
    assert.ok(err instanceof ApiError, String(err));
    assert.equal(err.statusCode, status);
    assert.equal(err.code, code);
    return true;
  };
}

test('foreground: runs the configured command with timeout + 64 KB cap and returns its output', async () => {
  const { actions, runner, events } = setup();
  const r = await actions.run('hello');
  assert.deepEqual(r, { actionId: 'hello', exitCode: 0, stdout: 'done', stderr: '', durationMs: 12, timedOut: false, truncated: false });
  const call = runner.calls[0]!;
  assert.equal(call.command, 'C:\\t\\hello.exe');
  assert.deepEqual(call.args, ['-x']);
  assert.equal(call.cwd, 'C:\\t');
  assert.equal(call.timeoutMs, 2000);
  assert.equal(call.maxOutputBytes, OUTPUT_CAP_BYTES);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.topic, 'pc.action.finished');
  assert.deepEqual(events[0]!.data, { actionId: 'hello', name: 'Hello', background: false, exitCode: 0, durationMs: 12, timedOut: false });
});

test('foreground: batch files are wrapped in cmd.exe with verbatim args', async () => {
  const { actions, runner } = setup();
  await actions.run('batch');
  const call = runner.calls[0]!;
  assert.match(call.command, /cmd\.exe$/i);
  assert.equal(call.windowsVerbatimArguments, true);
  assert.equal(call.args.at(-1), '""C:\\t\\b.cmd" "a b""');
});

test('foreground: timeout and truncation are reported', async () => {
  const runner = new FakeRunner(() => result({ exitCode: null, timedOut: true, stdoutTruncated: true, stdout: 'x' }));
  const { actions, events } = setup({ runner });
  const r = await actions.run('hello');
  assert.ok('exitCode' in r);
  assert.equal(r.exitCode, null);
  assert.equal(r.timedOut, true);
  assert.equal(r.truncated, true);
  assert.equal((events[0]!.data as { timedOut: boolean }).timedOut, true);
});

test('foreground: OEM console output (non-UTF-8) is decoded, and a UTF-8 char cut by the cap is dropped', async () => {
  const runner = new FakeRunner(() =>
    result({
      // "café" as cmd.exe writes it on OEM code page 437 (é = 0x82).
      stdout: Buffer.from([0x63, 0x61, 0x66, 0x82]),
      // UTF-8 "ok €" cut at the cap in the middle of € (E2 82 AC).
      stderr: Buffer.from('ok €', 'utf8').subarray(0, 5),
      stderrTruncated: true,
    }),
  );
  const { actions } = setup({ runner });
  const r = await actions.run('hello');
  assert.ok('stdout' in r);
  assert.equal(r.stdout, 'café');
  assert.equal(r.stderr, 'ok ');
  assert.ok(!r.stdout.includes('�') && !r.stderr.includes('�'));
  assert.equal(r.truncated, true);
});

test('foreground: same action twice at once → 409 action_running; after it ends it can run again', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const runner = new FakeRunner(async () => (await gate, result()));
  const { actions } = setup({ runner });
  const first = actions.run('hello');
  await tick();
  assert.equal(actions.isRunning('hello'), true);
  await assert.rejects(actions.run('hello'), apiError(409, 'action_running'));
  release();
  await first;
  assert.equal(actions.isRunning('hello'), false);
  await actions.run('hello');
  assert.equal(runner.calls.length, 2);
});

test('foreground: start failure → 500 action_start_failed, published, id released', async () => {
  const runner = new FakeRunner(() => {
    throw new ProcessStartError('C:\\t\\hello.exe', Object.assign(new Error('x'), { code: 'ENOENT' }));
  });
  const { actions, events } = setup({ runner });
  await assert.rejects(actions.run('hello'), apiError(500, 'action_start_failed'));
  assert.equal(actions.isRunning('hello'), false);
  assert.equal((events[0]!.data as { error?: string }).error, 'start_failed');
});

test('unknown id → 404', async () => {
  const { actions, runner } = setup();
  await assert.rejects(actions.run('nope'), apiError(404, 'not_found'));
  await assert.rejects(actions.run('__proto__'), apiError(404, 'not_found'));
  assert.equal(runner.calls.length, 0);
});

test('lock: runs rundll32 user32.dll,LockWorkStation through the (mocked) runner', async () => {
  const seen: RunRequest[] = [];
  const runner = new FakeRunner((req) => (seen.push(req), result()));
  const { actions } = setup({ runner });
  const r = await actions.run('lock');
  assert.ok('exitCode' in r && r.exitCode === 0);
  assert.match(seen[0]!.command, /rundll32\.exe$/i);
  assert.deepEqual(seen[0]!.args, ['user32.dll,LockWorkStation']);
});

test('restart / shutdown: need password 0561, run shutdown.exe with the right flags', async () => {
  const seen: RunRequest[] = [];
  const runner = new FakeRunner((req) => (seen.push(req), result()));
  const { actions } = setup({ runner });
  await assert.rejects(actions.run('restart'), apiError(403, 'bad_password'));
  await assert.rejects(actions.run('restart', '0000'), apiError(403, 'bad_password'));
  await assert.rejects(actions.run('shutdown'), apiError(403, 'bad_password'));
  await assert.rejects(actions.run('shutdown', '1234'), apiError(403, 'bad_password'));
  assert.equal(runner.calls.length, 0);
  const r1 = await actions.run('restart', '0561');
  assert.ok('exitCode' in r1 && r1.exitCode === 0);
  assert.match(seen[0]!.command, /shutdown\.exe$/i);
  assert.deepEqual(seen[0]!.args, ['/r', '/t', '0']);
  const r2 = await actions.run('shutdown', '0561');
  assert.ok('exitCode' in r2 && r2.exitCode === 0);
  assert.match(seen[1]!.command, /shutdown\.exe$/i);
  assert.deepEqual(seen[1]!.args, ['/s', '/t', '0']);
});

test('background: spawns detached from the request, returns pid, publishes started/finished', async () => {
  const fs = fakeSpawn((c) => setImmediate(() => c.child.emit('spawn')));
  const { actions, events, killed } = setup({ spawn: fs.spawn });
  const r = await actions.run('dev');
  assert.deepEqual(r, { actionId: 'dev', started: true, pid: 1000 });
  const call = fs.calls[0]!;
  assert.equal(call.command, 'C:\\t\\dev.exe');
  assert.equal(call.options.shell, false);
  assert.equal(call.options.windowsHide, true);
  assert.equal(call.options.stdio, 'ignore');
  assert.equal(events[0]!.topic, 'pc.action.started');
  await assert.rejects(actions.run('dev'), apiError(409, 'action_running'));
  call.child.finish(0);
  assert.equal(events.at(-1)!.topic, 'pc.action.finished');
  assert.equal((events.at(-1)!.data as { exitCode: number }).exitCode, 0);
  assert.equal(actions.isRunning('dev'), false);
  assert.equal(killed.length, 0);
});

test('background: spawn error → 500 action_start_failed and id released', async () => {
  const fs = fakeSpawn((c) => {
    c.child.pid = undefined;
    setImmediate(() => c.child.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' })));
  });
  const { actions } = setup({ spawn: fs.spawn });
  await assert.rejects(actions.run('dev'), apiError(500, 'action_start_failed'));
  assert.equal(actions.isRunning('dev'), false);
});

test('stop(): kills running background actions and refuses new runs', async () => {
  const fs = fakeSpawn((c) => setImmediate(() => c.child.emit('spawn')));
  const { actions, killed } = setup({ spawn: fs.spawn });
  await actions.run('dev');
  actions.stop();
  assert.equal(killed.length, 1);
  assert.equal(killed[0], fs.calls[0]!.child);
  await assert.rejects(actions.run('hello'), apiError(503, 'shutting_down'));
});
