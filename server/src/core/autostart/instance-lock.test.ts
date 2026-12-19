import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { acquireInstanceLock, querySupervisor } from './instance-lock.ts';

// Named pipes are local IPC only (no network). A unique name per test keeps runs independent.
const pipe = () => `\\\\.\\pipe\\pc-remote-test-${randomUUID()}`;

test('instance lock: first holder wins, second gets null, release frees it', { skip: process.platform !== 'win32' }, async () => {
  const p = pipe();
  const a = await acquireInstanceLock(p, () => ({ who: 'a' }));
  assert.ok(a);
  assert.equal(await acquireInstanceLock(p, () => ({ who: 'b' })), null);
  await a.release();
  await a.release(); // idempotent
  const c = await acquireInstanceLock(p, () => ({ who: 'c' }));
  assert.ok(c);
  await c.release();
});

test('querySupervisor: reads the holder’s live status; null when nobody holds the pipe', { skip: process.platform !== 'win32' }, async () => {
  const p = pipe();
  assert.equal(await querySupervisor(p, 500), null);
  let n = 0;
  const lock = await acquireInstanceLock(p, () => ({ state: 'running', n: ++n }));
  try {
    assert.deepEqual(await querySupervisor(p), { state: 'running', n: 1 });
    assert.deepEqual(await querySupervisor(p), { state: 'running', n: 2 });
  } finally {
    await lock!.release();
  }
  assert.equal(await querySupervisor(p, 500), null);
});

test('status that cannot be serialized answers null instead of crashing the supervisor', { skip: process.platform !== 'win32' }, async () => {
  const p = pipe();
  const lock = await acquireInstanceLock(p, () => {
    throw new Error('boom');
  });
  try {
    assert.equal(await querySupervisor(p), null);
  } finally {
    await lock!.release();
  }
});

test('stop command: calls onStop, then answers the status after it; other commands never stop', { skip: process.platform !== 'win32' }, async () => {
  const p = pipe();
  let state = 'running';
  let stops = 0;
  const lock = await acquireInstanceLock(
    p,
    () => ({ state }),
    () => {
      stops++;
      state = 'stopping';
    },
  );
  try {
    assert.deepEqual(await querySupervisor(p, 2_000, 'status'), { state: 'running' });
    assert.equal(stops, 0);
    assert.deepEqual(await querySupervisor(p, 2_000, 'stop'), { state: 'stopping' });
    assert.equal(stops, 1);
    assert.deepEqual(await querySupervisor(p, 2_000, 'bogus' as 'status'), { state: 'stopping' });
    assert.equal(stops, 1);
  } finally {
    await lock!.release();
  }
});

test('stop command without an onStop handler is answered like status', { skip: process.platform !== 'win32' }, async () => {
  const p = pipe();
  const lock = await acquireInstanceLock(p, () => ({ state: 'running' }));
  try {
    assert.deepEqual(await querySupervisor(p, 2_000, 'stop'), { state: 'running' });
  } finally {
    await lock!.release();
  }
});
