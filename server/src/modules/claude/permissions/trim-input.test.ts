import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { trimInput } from './trim-input.ts';

describe('trimInput', () => {
  it('keeps small inputs as they are (but as a copy)', () => {
    const input = { command: 'npm test', timeout: 5, flags: [true, null], nested: { a: 'b' } };
    const out = trimInput(input);
    assert.deepEqual(out, input);
    assert.notEqual(out, input);
  });

  it('cuts long strings, long arrays, many keys and deep nesting', () => {
    const out = trimInput(
      {
        content: 'x'.repeat(10_000),
        list: Array.from({ length: 60 }, (_, i) => i),
        deep: { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } },
      },
      { maxString: 100, maxItems: 50, maxDepth: 4 },
    ) as Record<string, unknown>;
    assert.equal((out.content as string).length, 100);
    assert.ok((out.content as string).endsWith('…'));
    const list = out.list as unknown[];
    assert.equal(list.length, 51);
    assert.equal(list[50], '… 10 more');
    assert.deepEqual(out.deep, { a: { b: { c: '{…}' } } });

    const wide = trimInput(Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k${i}`, i])), { maxItems: 50 }) as Record<string, unknown>;
    assert.equal(Object.keys(wide).length, 51);
    assert.equal(wide['…'], '… 20 more');
  });

  it('stays under the JSON size limit with many medium strings', () => {
    const input = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, 'y'.repeat(1_900)]));
    const out = trimInput(input);
    assert.ok(JSON.stringify(out).length <= 16_000);
    const huge = Array.from({ length: 50 }, () => Array.from({ length: 50 }, () => 'z'.repeat(100)));
    const out2 = trimInput(huge, { maxJson: 2_000 });
    assert.ok(JSON.stringify(out2).length <= 2_100, JSON.stringify(out2).length.toString());
  });

  it('never throws: cycles, BigInt, non-finite numbers, functions, throwing getters', () => {
    const cyclic: Record<string, unknown> = { name: 'a' };
    cyclic.self = cyclic;
    const shared = { v: 1 };
    const bad = Object.defineProperty({ ok: 1 }, 'boom', {
      enumerable: true,
      get() {
        throw new Error('nope');
      },
    });
    const out = trimInput({ cyclic, n: 10n, inf: Infinity, fn: () => 1, sym: Symbol('s'), bad, a: shared, b: shared }) as Record<string, unknown>;
    assert.deepEqual(out.cyclic, { name: 'a', self: '[Circular]' });
    assert.equal(out.n, '10');
    assert.equal(out.inf, 'Infinity');
    assert.equal('fn' in out, false);
    assert.equal('sym' in out, false);
    assert.deepEqual(out.bad, { ok: 1 });
    assert.deepEqual(out.a, { v: 1 });
    assert.deepEqual(out.b, { v: 1 }, 'shared (non-circular) references are kept');
    assert.equal(trimInput(undefined), null);
    assert.equal(trimInput('s'), 's');
  });
});
