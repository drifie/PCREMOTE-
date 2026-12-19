import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AsyncQueue } from './async-queue.ts';

async function collect<T>(q: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of q) out.push(x);
  return out;
}

describe('AsyncQueue', () => {
  it('delivers queued items in order, then finishes after end()', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.push(2);
    assert.equal(q.size, 2);
    q.end();
    assert.deepEqual(await collect(q), [1, 2]);
  });

  it('wakes a waiting consumer on push and on end', async () => {
    const q = new AsyncQueue<string>();
    const done = collect(q);
    await new Promise((r) => setImmediate(r));
    assert.ok(q.push('a'));
    await new Promise((r) => setImmediate(r));
    assert.ok(q.push('b'));
    q.end();
    assert.deepEqual(await done, ['a', 'b']);
  });

  it('rejects pushes after end() and end() is idempotent', () => {
    const q = new AsyncQueue<number>();
    assert.equal(q.open, true);
    q.end();
    q.end();
    assert.equal(q.open, false);
    assert.equal(q.push(1), false);
    assert.equal(q.size, 0);
  });

  it('can only be consumed once', () => {
    const q = new AsyncQueue<number>();
    q[Symbol.asyncIterator]();
    assert.throws(() => q[Symbol.asyncIterator](), /only be consumed once/);
  });

  it('return() (consumer stops early) drops the rest and ends the queue', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.push(2);
    for await (const x of q) {
      assert.equal(x, 1);
      break;
    }
    assert.equal(q.open, false);
    assert.equal(q.size, 0);
    assert.equal(q.push(3), false);
  });
});
