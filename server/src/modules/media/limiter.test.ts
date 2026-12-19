import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Limiter, LimiterClosedError } from './limiter.ts';

const defer = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe('Limiter', () => {
  it('never runs more than max at once and keeps FIFO order', async () => {
    const l = new Limiter(2);
    const gates = [defer(), defer(), defer(), defer()];
    const order: number[] = [];
    let running = 0;
    let peak = 0;
    const runs = gates.map((g, i) =>
      l.run(async () => {
        order.push(i);
        running++;
        peak = Math.max(peak, running);
        await g.promise;
        running--;
        return i;
      }),
    );
    assert.equal(l.active, 2);
    assert.equal(l.pending, 2);
    for (const g of gates) g.resolve();
    assert.deepEqual(await Promise.all(runs), [0, 1, 2, 3]);
    assert.equal(peak, 2);
    assert.deepEqual(order, [0, 1, 2, 3]);
  });

  it('frees the slot when a task throws (sync or async)', async () => {
    const l = new Limiter(1);
    await assert.rejects(l.run(() => Promise.reject(new Error('boom'))), /boom/);
    await assert.rejects(
      l.run(() => {
        throw new Error('sync');
      }),
      /sync/,
    );
    assert.equal(await l.run(async () => 7), 7);
    assert.equal(l.active, 0);
  });

  it('close() rejects queued and new tasks but lets running ones finish', async () => {
    const l = new Limiter(1);
    const g = defer();
    const running = l.run(async () => {
      await g.promise;
      return 'done';
    });
    const queued = l.run(async () => 'never');
    l.close();
    await assert.rejects(queued, LimiterClosedError);
    await assert.rejects(l.run(async () => 1), LimiterClosedError);
    g.resolve();
    assert.equal(await running, 'done');
  });

  it('rejects a bad max', () => {
    assert.throws(() => new Limiter(0), RangeError);
    assert.throws(() => new Limiter(1.5), RangeError);
  });
});
