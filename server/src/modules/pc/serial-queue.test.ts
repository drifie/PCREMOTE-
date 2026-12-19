import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cached } from './cache.ts';
import { QueueFullError, SerialQueue } from './serial-queue.ts';

test('SerialQueue: runs one at a time in order, failures do not block', async () => {
  const q = new SerialQueue();
  let active = 0;
  let maxActive = 0;
  const order: number[] = [];
  const task = (n: number, fail = false) => async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    order.push(n);
    active--;
    if (fail) throw new Error('x');
    return n;
  };
  const results = await Promise.allSettled([q.run(task(1)), q.run(task(2, true)), q.run(task(3))]);
  assert.deepEqual(order, [1, 2, 3]);
  assert.equal(maxActive, 1);
  assert.equal(results[1]!.status, 'rejected');
  assert.deepEqual(results[2], { status: 'fulfilled', value: 3 });
  assert.equal(q.pending, 0);
});

test('SerialQueue: rejects beyond maxPending', async () => {
  const q = new SerialQueue(2);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const a = q.run(() => gate);
  const b = q.run(async () => 'b');
  await assert.rejects(q.run(async () => 'c'), QueueFullError);
  release();
  await a;
  assert.equal(await b, 'b');
  assert.equal(await q.run(async () => 'd'), 'd');
});

test('cached: single flight, ttl, failures not cached', async () => {
  let t = 0;
  let calls = 0;
  let fail = false;
  const get = cached(
    async () => {
      calls++;
      if (fail) throw new Error('x');
      return calls;
    },
    1000,
    () => t,
  );
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(a, 1);
  assert.equal(b, 1);
  t = 999;
  assert.equal(await get(), 1);
  t = 1000;
  fail = true;
  await assert.rejects(get());
  fail = false;
  assert.equal(await get(), 3);
});
