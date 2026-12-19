import assert from 'node:assert/strict';
import { test } from 'node:test';
import { truncateUtf8, utf8Length } from './utf8.ts';

test('truncateUtf8: fits → unchanged', () => {
  assert.deepEqual(truncateUtf8('abc', 3), { text: 'abc', truncated: false });
  assert.deepEqual(truncateUtf8('', 0), { text: '', truncated: false });
});

test('truncateUtf8: never splits multi-byte characters or surrogate pairs', () => {
  assert.deepEqual(truncateUtf8('aé', 2), { text: 'a', truncated: true }); // é = 2 bytes
  assert.deepEqual(truncateUtf8('a✓b', 3), { text: 'a', truncated: true }); // ✓ = 3 bytes
  assert.deepEqual(truncateUtf8('😀😀', 5), { text: '😀', truncated: true }); // 4 bytes each
  for (const max of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    const r = truncateUtf8('héllo ✓ 😀 x', max);
    assert.ok(utf8Length(r.text) <= max);
    assert.ok(!r.text.includes('\uFFFD'));
  }
});

test('truncateUtf8: large input stays exact', () => {
  const big = 'é'.repeat(600_000); // 1.2 MB
  const r = truncateUtf8(big, 1024 * 1024);
  assert.equal(r.truncated, true);
  assert.equal(utf8Length(r.text), 1024 * 1024);
});
