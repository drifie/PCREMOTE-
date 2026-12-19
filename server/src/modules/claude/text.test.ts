import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collapseWhitespace, preview, toIso, truncate } from './text.ts';

describe('text helpers', () => {
  it('truncate keeps short strings and cuts long ones with an ellipsis', () => {
    assert.equal(truncate('hello', 5), 'hello');
    assert.equal(truncate('hello!', 5), 'hell…');
    assert.equal(truncate('x', 0), '');
  });

  it('truncate counts code points and never splits a surrogate pair', () => {
    assert.equal(truncate('😀😀😀', 3), '😀😀😀');
    const cut = truncate('😀😀😀😀', 3);
    assert.equal(cut, '😀😀…');
    assert.ok(!/[\ud800-\udbff]$/.test(cut.slice(0, -1)));
  });

  it('collapseWhitespace and preview make one bounded line', () => {
    assert.equal(collapseWhitespace('  a \n\t b  '), 'a b');
    assert.equal(preview(`a\n${'b '.repeat(10_000)}`, 10), 'a b b b b…');
  });

  it('toIso accepts valid dates only', () => {
    assert.equal(toIso('2026-01-01T00:00:00Z'), '2026-01-01T00:00:00.000Z');
    assert.equal(toIso(0), '1970-01-01T00:00:00.000Z');
    assert.equal(toIso('nope'), undefined);
    assert.equal(toIso(undefined), undefined);
    assert.equal(toIso({}), undefined);
  });
});
