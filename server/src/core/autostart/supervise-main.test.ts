import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { acquireInstanceLock, querySupervisor } from './instance-lock.ts';
import { childCommand, isProcessAlive, parseSuperviseArgs, runSupervisor } from './supervise-main.ts';
import type { ChildLike, SpawnFn } from './supervisor.ts';

const DATA = 'C:\\Users\\Nitin Kumar\\AppData\\Local\\PCRemote';
const win = { skip: process.platform !== 'win32' };

class FakeChild extends EventEmitter implements ChildLike {
  pid = 4242;
  stdout = new PassThrough();
  stderr = new PassThrough();
  connected = true;
  sent: unknown[] = [];
  send(m: unknown) {
    this.sent.push(m);
    // A well-behaved server: shuts down and exits 0 when asked.
    setImmediate(() => this.emit('exit', 0, null));
    return true;
  }
  kill() {
    return true;
  }
}

function harness() {
  const children: FakeChild[] = [];
  const spawnArgs: { command: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
  const spawn: SpawnFn = (command, args, o) => {
    spawnArgs.push({ command, args, env: o.env as NodeJS.ProcessEnv });
    const c = new FakeChild();
    children.push(c);
    return c;
  };
  const logged: string[] = [];
  const proc = new EventEmitter();
  return {
    children,
    spawnArgs,
    spawn,
    proc,
    logged,
    log: { write: (c: string | Uint8Array) => void logged.push(String(c)), close: () => void logged.push('<closed>') },
    pipe: `\\\\.\\pipe\\pc-remote-test-${randomUUID()}`,
  };
}

const until = async (cond: () => boolean, ms = 2_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

test('parseSuperviseArgs: flags, defaults and refusals', () => {
  assert.deepEqual(parseSuperviseArgs(['--data-dir', DATA, '--watch-parent', '--proxied']), { dataDir: DATA, watchParent: true, proxied: true });
  assert.deepEqual(parseSuperviseArgs([], { PCR_DATA_DIR: 'D:\\pcr' }), { dataDir: 'D:\\pcr', watchParent: false, proxied: false });
  assert.throws(() => parseSuperviseArgs(['--data-dir']), /needs a folder/);
  assert.throws(() => parseSuperviseArgs(['--data-dir', 'relative']), /absolute/);
  assert.throws(() => parseSuperviseArgs(['--shell', 'x']), /unknown argument/);
});

test('childCommand: node + main.ts in the server folder; data dir and supervised flag in env; proxy only on request', () => {
  const c = childCommand({ dataDir: DATA, watchParent: true, proxied: false }, { nodePath: 'C:\\node.exe', root: 'C:\\srv', env: { PATH: 'x' } });
  assert.equal(c.command, 'C:\\node.exe');
  assert.deepEqual(c.args, ['C:\\srv\\src\\main.ts']);
  assert.equal(c.cwd, 'C:\\srv');
  assert.deepEqual(c.env, { PATH: 'x', PCR_DATA_DIR: DATA, PCR_SUPERVISED: '1' });
  const p = childCommand({ dataDir: DATA, watchParent: false, proxied: true }, { nodePath: 'C:\\node.exe', root: 'C:\\srv', env: {} });
  assert.deepEqual(p.args, ['--use-env-proxy', 'C:\\srv\\src\\main.ts']);
});

test('isProcessAlive: this process yes, nonsense pids no', () => {
  assert.equal(isProcessAlive(process.pid), true);
  assert.equal(isProcessAlive(0), false);
  assert.equal(isProcessAlive(-1), false);
  assert.equal(isProcessAlive(1.5), false);
});

test('runSupervisor: bad arguments → exit 2 without starting anything', async () => {
  const h = harness();
  const errs: string[] = [];
  assert.equal(await runSupervisor({ argv: ['--bogus'], spawn: h.spawn, log: h.log, stderr: (l) => errs.push(l) }), 2);
  assert.equal(h.spawnArgs.length, 0);
  assert.match(errs[0], /unknown argument/);
});

test('runSupervisor: starts the server, answers status on its pipe, SIGTERM stops it gracefully → exit 0', win, async () => {
  const h = harness();
  const running = runSupervisor({
    argv: ['--data-dir', DATA],
    spawn: h.spawn,
    proc: h.proc,
    log: h.log,
    pipe: h.pipe,
    nodePath: 'C:\\node.exe',
    root: 'C:\\srv',
    env: {},
  });
  await until(() => h.children.length === 1);
  assert.deepEqual(h.spawnArgs[0].args, ['C:\\srv\\src\\main.ts']);
  assert.equal(h.spawnArgs[0].env.PCR_SUPERVISED, '1');
  const st = (await querySupervisor(h.pipe)) as { state: string; childPid: number; watchParent: boolean };
  assert.equal(st.state, 'running');
  assert.equal(st.childPid, 4242);
  assert.equal(st.watchParent, false, 'started by hand: uninstall leaves it alone');

  h.proc.emit('SIGTERM');
  assert.equal(await running, 0);
  assert.deepEqual(h.children[0].sent, [{ type: 'pcr.shutdown' }]);
  assert.equal(h.logged.at(-1), '<closed>');
  assert.equal(await querySupervisor(h.pipe, 300), null, 'lock released');
});

test('runSupervisor: a second supervisor for the same data dir exits 0 at once without starting a server', win, async () => {
  const h = harness();
  const holder = await acquireInstanceLock(h.pipe, () => ({}));
  try {
    assert.equal(await runSupervisor({ argv: ['--data-dir', DATA], spawn: h.spawn, proc: h.proc, log: h.log, pipe: h.pipe }), 0);
    assert.equal(h.spawnArgs.length, 0);
    assert.ok(h.logged.some((l) => l.includes('already running')));
  } finally {
    await holder!.release();
  }
});

test('runSupervisor --watch-parent: launcher gone (task ended) → server stopped gracefully', win, async () => {
  const h = harness();
  let parentAlive = true;
  const running = runSupervisor({
    argv: ['--data-dir', DATA, '--watch-parent'],
    spawn: h.spawn,
    proc: h.proc,
    log: h.log,
    pipe: h.pipe,
    ppid: 777,
    isAlive: (pid) => (assert.equal(pid, 777), parentAlive),
    parentCheckMs: 5,
  });
  await until(() => h.children.length === 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(h.children[0].sent, [], 'parent alive: keeps running');
  assert.equal(((await querySupervisor(h.pipe)) as { watchParent: boolean }).watchParent, true, 'marked as auto-started for uninstall');
  parentAlive = false;
  assert.equal(await running, 0);
  assert.deepEqual(h.children[0].sent, [{ type: 'pcr.shutdown' }]);
  assert.ok(h.logged.some((l) => l.includes('the auto-start task was ended')));
});

test('runSupervisor: `stop` on its pipe (autostart:uninstall) → server asked to shut down cleanly → exit 0', win, async () => {
  const h = harness();
  const running = runSupervisor({ argv: ['--data-dir', DATA, '--watch-parent'], spawn: h.spawn, proc: h.proc, log: h.log, pipe: h.pipe, ppid: 777, isAlive: () => true });
  await until(() => h.children.length === 1);
  const st = (await querySupervisor(h.pipe, 2_000, 'stop')) as { state: string; watchParent: boolean };
  assert.equal(st.state, 'stopping', 'answers after the stop began');
  assert.equal(st.watchParent, true);
  assert.equal(await running, 0);
  assert.deepEqual(h.children[0].sent, [{ type: 'pcr.shutdown' }], 'graceful IPC request, not a kill');
  assert.ok(h.logged.some((l) => l.includes('stop requested on the supervisor pipe')));
  assert.equal(await querySupervisor(h.pipe, 300), null, 'lock released');
});

test('runSupervisor: its own uncaught exception stops the server and exits 1', win, async () => {
  const h = harness();
  const running = runSupervisor({ argv: ['--data-dir', DATA], spawn: h.spawn, proc: h.proc, log: h.log, pipe: h.pipe });
  await until(() => h.children.length === 1);
  h.proc.emit('uncaughtException', new Error('boom'));
  assert.equal(await running, 1);
  assert.deepEqual(h.children[0].sent, [{ type: 'pcr.shutdown' }]);
});
