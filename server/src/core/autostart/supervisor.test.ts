import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fakeClock } from '../test-helpers.ts';
import { DEFAULT_BACKOFF_MS, STABLE_AFTER_MS, Supervisor, type ChildLike, type SpawnFn, type TimeoutTimers } from './supervisor.ts';

/** A fake server process: no real process is ever started. */
class FakeChild extends EventEmitter implements ChildLike {
  pid: number | undefined;
  stdout = new PassThrough();
  stderr = new PassThrough();
  connected = true;
  sent: unknown[] = [];
  kills: (string | undefined)[] = [];
  acceptSend = true;
  constructor(pid: number | undefined) {
    super();
    this.pid = pid;
  }
  send(m: unknown) {
    this.sent.push(m);
    return this.acceptSend;
  }
  kill(signal?: NodeJS.Signals) {
    this.kills.push(signal);
    return true;
  }
  exit(code: number | null, signal: NodeJS.Signals | null = null) {
    this.connected = false;
    this.emit('exit', code, signal);
  }
}

function fakeTimeouts() {
  const pending: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const timers: TimeoutTimers = {
    setTimeout(fn, ms) {
      const t = { fn, ms, cleared: false };
      pending.push(t);
      return t;
    },
    clearTimeout(h) {
      (h as { cleared: boolean }).cleared = true;
    },
  };
  /** Fires the most recent live timer. */
  const fireLast = () => {
    const t = [...pending].reverse().find((x) => !x.cleared);
    assert.ok(t, 'no live timer');
    t.cleared = true;
    t.fn();
    return t.ms;
  };
  const live = () => pending.filter((t) => !t.cleared);
  return { timers, pending, fireLast, live };
}

function setup(opts: { spawnThrows?: boolean } = {}) {
  const children: FakeChild[] = [];
  const spawnCalls: { command: string; args: readonly string[]; opts: Record<string, unknown> }[] = [];
  const spawn: SpawnFn = (command, args, o) => {
    spawnCalls.push({ command, args, opts: o as Record<string, unknown> });
    if (opts.spawnThrows) throw new Error('EINVAL');
    const c = new FakeChild(1000 + children.length);
    children.push(c);
    return c;
  };
  const logged: string[] = [];
  const clock = fakeClock();
  const t = fakeTimeouts();
  const sup = new Supervisor({
    command: 'C:\\node.exe',
    args: ['C:\\server\\src\\main.ts'],
    cwd: 'C:\\server',
    env: { PCR_SUPERVISED: '1' },
    log: { write: (c) => logged.push(typeof c === 'string' ? c : Buffer.from(c).toString('utf8')) },
    spawn,
    clock,
    timers: t.timers,
  });
  const json = () =>
    logged
      .join('')
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as { level: number; msg: string; name: string });
  return { sup, children, spawnCalls, logged, json, clock, t };
}

const tick = () => new Promise((r) => setImmediate(r));

test('supervisor: starts the server hidden, no shell, with an IPC channel; output goes to the log', async () => {
  const s = setup();
  s.sup.start();
  s.sup.start(); // idempotent
  assert.equal(s.spawnCalls.length, 1);
  const call = s.spawnCalls[0];
  assert.equal(call.command, 'C:\\node.exe');
  assert.deepEqual(call.args, ['C:\\server\\src\\main.ts']);
  assert.equal(call.opts.windowsHide, true);
  assert.equal(call.opts.shell, false);
  assert.deepEqual(call.opts.stdio, ['ignore', 'pipe', 'pipe', 'ipc']);
  assert.equal(call.opts.cwd, 'C:\\server');
  assert.equal(s.sup.state, 'running');

  s.children[0].stdout.write('{"level":30,"msg":"PC Remote is listening"}\n');
  s.children[0].stderr.write('a warning\n');
  await tick();
  assert.ok(s.logged.includes('{"level":30,"msg":"PC Remote is listening"}\n'));
  assert.ok(s.logged.includes('a warning\n'));
  assert.ok(s.json().some((l) => l.name === 'supervisor' && l.msg === 'server started'));
  const st = s.sup.status();
  assert.equal(st.childPid, 1000);
  assert.equal(st.restarts, 0);
  assert.equal(st.pid, process.pid);
});

test('supervisor: crash → restart with growing delays (capped), counted in status', () => {
  const s = setup();
  s.sup.start();
  const delays: number[] = [];
  for (let i = 0; i < DEFAULT_BACKOFF_MS.length + 2; i++) {
    s.children.at(-1)!.exit(1);
    assert.equal(s.sup.state, 'waiting_restart');
    assert.ok(s.sup.status().nextRestartAt);
    delays.push(s.t.fireLast());
    assert.equal(s.sup.state, 'running');
  }
  assert.deepEqual(delays, [...DEFAULT_BACKOFF_MS, 60_000, 60_000]);
  assert.equal(s.children.length, DEFAULT_BACKOFF_MS.length + 3);
  assert.equal(s.sup.status().restarts, DEFAULT_BACKOFF_MS.length + 2);
  assert.ok(s.json().some((l) => l.level === 50 && /crashed; restarting in 1 s/.test(l.msg)));
});

test('supervisor: a long stable run resets the backoff to the shortest delay', () => {
  const s = setup();
  s.sup.start();
  s.children[0].exit(1);
  assert.equal(s.t.fireLast(), 1_000);
  s.children[1].exit(1);
  assert.equal(s.t.fireLast(), 2_000);
  s.clock.advance(STABLE_AFTER_MS);
  s.children[2].exit(1);
  assert.equal(s.t.fireLast(), 1_000);
});

test('supervisor: killed by a signal counts as a crash', () => {
  const s = setup();
  s.sup.start();
  s.children[0].exit(null, 'SIGKILL');
  assert.equal(s.sup.state, 'waiting_restart');
  assert.deepEqual({ code: s.sup.status().lastExit!.code, signal: s.sup.status().lastExit!.signal }, { code: null, signal: 'SIGKILL' });
});

test('supervisor: clean exit (0) ends supervision without a restart', async () => {
  const s = setup();
  s.sup.start();
  s.children[0].exit(0);
  assert.equal(await s.sup.done, 0);
  assert.equal(s.sup.state, 'stopped');
  assert.equal(s.t.live().length, 0);
  assert.equal(s.children.length, 1);
});

test('supervisor: spawn failure (throws, or error without exit) is retried like a crash', () => {
  const thrown = setup({ spawnThrows: true });
  thrown.sup.start();
  assert.equal(thrown.sup.state, 'waiting_restart');
  assert.ok(thrown.json().some((l) => /could not start the server/.test(l.msg)));

  const s = setup();
  s.sup.start();
  const c = s.children[0];
  c.pid = undefined;
  c.emit('error', new Error('spawn ENOENT'));
  assert.equal(s.sup.state, 'waiting_restart');
  c.emit('exit', -2, null); // a late exit for the same child is ignored
  assert.equal(s.t.live().length, 1);
});

test('supervisor: stop() asks the server to shut down over IPC, waits for it, no restart afterwards', async () => {
  const s = setup();
  s.sup.start();
  const done = s.sup.stop('test');
  assert.deepEqual(s.children[0].sent, [{ type: 'pcr.shutdown' }]);
  assert.deepEqual(s.children[0].kills, [], 'graceful first: no hard kill');
  assert.equal(s.sup.state, 'stopping');
  assert.equal(s.sup.stop(), done, 'second stop joins the first');
  s.children[0].exit(0);
  assert.equal(await done, 0);
  assert.equal(s.children.length, 1);
  assert.equal(s.t.live().length, 0, 'grace timer cleared');
});

test('supervisor: stop() → a server that ignores the request is killed after the grace period', async () => {
  const s = setup();
  s.sup.start();
  const done = s.sup.stop();
  assert.equal(s.t.fireLast(), 15_000);
  assert.deepEqual(s.children[0].kills, [undefined]);
  s.children[0].exit(1); // a non-zero exit while stopping is not a crash to restart
  assert.equal(await done, 0);
  assert.equal(s.children.length, 1);
});

test('supervisor: stop() without IPC (send refused / disconnected) kills at once', async () => {
  const s = setup();
  s.sup.start();
  s.children[0].acceptSend = false;
  const done = s.sup.stop();
  assert.deepEqual(s.children[0].kills, [undefined]);
  s.children[0].exit(1);
  await done;

  const d = setup();
  d.sup.start();
  d.children[0].connected = false;
  const done2 = d.sup.stop();
  assert.deepEqual(d.children[0].sent, []);
  assert.deepEqual(d.children[0].kills, [undefined]);
  d.children[0].exit(1);
  await done2;
});

test('supervisor: stop() while waiting to restart cancels the restart; stop() before start finishes at once', async () => {
  const s = setup();
  s.sup.start();
  s.children[0].exit(1);
  assert.equal(s.t.live().length, 1);
  assert.equal(await s.sup.stop(), 0);
  assert.equal(s.t.live().length, 0);
  assert.equal(s.children.length, 1);

  const idle = setup();
  assert.equal(await idle.sup.stop(), 0);
  assert.equal(idle.spawnCalls.length, 0);
  idle.sup.start();
  assert.equal(idle.spawnCalls.length, 0, 'a stopped supervisor never starts');
});
