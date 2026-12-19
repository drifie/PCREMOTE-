import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { installShutdown } from './server.ts';
import { isShutdownMessage, isSupervised, SHUTDOWN_MESSAGE, ShutdownSignals } from './supervised.ts';

/** A fake `process` with (or without) an IPC channel. */
function fakeProc(withIpc: boolean) {
  const p = new EventEmitter() as EventEmitter & { send?: () => boolean; channel?: { unref(): void } };
  let unrefs = 0;
  if (withIpc) {
    p.send = () => true;
    p.channel = { unref: () => void unrefs++ };
  }
  return { p, unrefs: () => unrefs };
}

const flush = () => new Promise((r) => setImmediate(r));

test('without a supervisor: plain SIGINT/SIGTERM pass through; IPC events are not listened to', () => {
  const { p } = fakeProc(false);
  const s = new ShutdownSignals(p, () => assert.fail('no force exit'));
  const got: string[] = [];
  s.once('SIGINT', () => got.push('INT'));
  s.once('SIGTERM', () => got.push('TERM'));
  p.emit('SIGTERM');
  p.emit('SIGINT');
  assert.deepEqual(got, ['TERM', 'INT']);
  assert.equal(p.listenerCount('message'), 0);
  assert.equal(p.listenerCount('disconnect'), 0);
});

test('supervised: shutdown message → SIGTERM once; the channel closing right after is the same request', () => {
  const { p, unrefs } = fakeProc(true);
  const s = new ShutdownSignals(p, () => assert.fail('no force exit'));
  assert.equal(unrefs(), 1, 'IPC channel does not keep the server alive by itself');
  let n = 0;
  const handler = () => {
    n++;
    s.once('SIGTERM', handler);
  };
  s.once('SIGTERM', handler);
  p.emit('message', { type: 'something-else' });
  p.emit('message', 'pcr.shutdown');
  assert.equal(n, 0, 'only the exact message shape counts');
  p.emit('message', { type: SHUTDOWN_MESSAGE });
  p.emit('disconnect');
  p.emit('message', { type: SHUTDOWN_MESSAGE });
  assert.equal(n, 1);
});

test('supervised: supervisor vanished (channel disconnected) → graceful shutdown', () => {
  const { p } = fakeProc(true);
  const s = new ShutdownSignals(p);
  let n = 0;
  s.once('SIGTERM', () => n++);
  p.emit('disconnect');
  assert.equal(n, 1);
});

test('a request before installShutdown is kept and delivered when the handler registers', async () => {
  const { p } = fakeProc(true);
  const s = new ShutdownSignals(p, () => assert.fail('no force exit'));
  p.emit('message', { type: SHUTDOWN_MESSAGE }); // while the server is still starting
  let n = 0;
  s.once('SIGTERM', () => n++);
  assert.equal(n, 0, 'delivered asynchronously');
  await flush();
  assert.equal(n, 1);
});

test('the same signal twice before anyone listens (startup hangs, Ctrl+C twice) → force exit', () => {
  const { p } = fakeProc(false);
  let forced = 0;
  new ShutdownSignals(p, () => void forced++);
  p.emit('SIGINT');
  assert.equal(forced, 0);
  p.emit('SIGINT');
  assert.equal(forced, 1);
});

test('end to end with installShutdown: supervisor request → stop() → exit(0)', async () => {
  const { p } = fakeProc(true);
  const signals = new ShutdownSignals(p);
  const exits: number[] = [];
  let stops = 0;
  installShutdown(async () => void stops++, { log: { info() {}, error() {} }, exit: (c) => exits.push(c), proc: signals });
  p.emit('message', { type: SHUTDOWN_MESSAGE });
  p.emit('disconnect');
  await flush();
  assert.equal(stops, 1);
  assert.deepEqual(exits, [0]);
});

test('isShutdownMessage / isSupervised', () => {
  assert.equal(isShutdownMessage({ type: SHUTDOWN_MESSAGE }), true);
  for (const m of [null, undefined, 'pcr.shutdown', { type: 'x' }, []]) assert.equal(isShutdownMessage(m), false);
  assert.equal(isSupervised({ send: () => true, env: { PCR_SUPERVISED: '1' } }), true);
  assert.equal(isSupervised({ env: { PCR_SUPERVISED: '1' } }), false);
  assert.equal(isSupervised({ send: () => true, env: {} }), false);
});
