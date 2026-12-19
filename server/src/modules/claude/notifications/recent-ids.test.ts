import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RecentIds } from './recent-ids.ts';

describe('RecentIds', () => {
  it('add() reports duplicates', () => {
    const r = new RecentIds(3);
    assert.equal(r.add('a'), true);
    assert.equal(r.add('a'), false);
    assert.equal(r.has('a'), true);
    assert.equal(r.size, 1);
  });

  it('drops the oldest ids beyond max', () => {
    const r = new RecentIds(2);
    r.add('a');
    r.add('b');
    r.add('c');
    assert.equal(r.size, 2);
    assert.equal(r.has('a'), false);
    assert.equal(r.has('b'), true);
    assert.equal(r.has('c'), true);
    assert.equal(r.add('a'), true, 'a forgotten id counts as new again');
  });

  it('delete() and clear() forget ids', () => {
    const r = new RecentIds(5);
    r.add('a');
    r.add('b');
    assert.equal(r.delete('a'), true);
    assert.equal(r.delete('a'), false);
    assert.equal(r.add('a'), true);
    r.clear();
    assert.equal(r.size, 0);
  });

  it('stays bounded under many ids', () => {
    const r = new RecentIds(100);
    for (let i = 0; i < 10_000; i++) r.add(`id-${i}`);
    assert.equal(r.size, 100);
    assert.equal(r.has('id-9999'), true);
    assert.equal(r.has('id-9899'), false);
  });

  it('rejects a non-positive or fractional max', () => {
    for (const max of [0, -1, 1.5, Number.NaN]) assert.throws(() => new RecentIds(max), RangeError);
  });
});
