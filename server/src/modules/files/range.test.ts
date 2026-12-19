import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  etagFor,
  ifNoneMatchMatches,
  ifRangeMatches,
  lastModifiedFor,
  notModifiedSince,
  parseRange,
} from './range.ts';

test('parseRange: no / empty header → full', () => {
  assert.deepEqual(parseRange(undefined, 100), { kind: 'full' });
  assert.deepEqual(parseRange('', 100), { kind: 'full' });
});

test('parseRange: closed, open-ended and suffix ranges', () => {
  assert.deepEqual(parseRange('bytes=0-9', 100), { kind: 'partial', start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=10-', 100), { kind: 'partial', start: 10, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { kind: 'partial', start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=99-99', 100), { kind: 'partial', start: 99, end: 99 });
  // tolerant of case and whitespace
  assert.deepEqual(parseRange('Bytes = 5 - 6', 100), { kind: 'partial', start: 5, end: 6 });
});

test('parseRange: end past the file is clamped, suffix longer than the file = whole file', () => {
  assert.deepEqual(parseRange('bytes=50-1000', 100), { kind: 'partial', start: 50, end: 99 });
  assert.deepEqual(parseRange('bytes=-1000', 100), { kind: 'partial', start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=0-99999999999999999999999', 100), { kind: 'partial', start: 0, end: 99 });
});

test('parseRange: unsatisfiable ranges', () => {
  assert.deepEqual(parseRange('bytes=100-', 100), { kind: 'unsatisfiable' });
  assert.deepEqual(parseRange('bytes=100-200', 100), { kind: 'unsatisfiable' });
  assert.deepEqual(parseRange('bytes=-0', 100), { kind: 'unsatisfiable' });
  assert.deepEqual(parseRange('bytes=0-', 0), { kind: 'unsatisfiable' });
  assert.deepEqual(parseRange('bytes=-5', 0), { kind: 'unsatisfiable' });
  assert.deepEqual(parseRange('bytes=99999999999999999999999-', 100), { kind: 'unsatisfiable' });
});

test('parseRange: malformed / unsupported headers are ignored (full 200)', () => {
  for (const h of [
    'bytes=',
    'bytes=-',
    'bytes=a-b',
    'bytes=5-2', // end before start: invalid spec
    'bytes=0-1,5-6', // multi-range: not supported → full
    'items=0-5',
    'bytes 0-5',
    'bytes=1.5-3',
    'bytes=-1-2',
    `bytes=0-${'9'.repeat(2000)}`,
  ]) {
    assert.deepEqual(parseRange(h, 100), { kind: 'full' }, h);
  }
});

const v = { size: 1234, mtimeMs: 1_700_000_000_123.7 };

test('etag / last-modified are stable for one version and change with it', () => {
  assert.equal(etagFor(v), `"4d2-${Math.floor(v.mtimeMs).toString(16)}"`);
  assert.notEqual(etagFor(v), etagFor({ ...v, size: 1235 }));
  assert.notEqual(etagFor(v), etagFor({ ...v, mtimeMs: v.mtimeMs + 1 }));
  assert.equal(lastModifiedFor(v), new Date(1_700_000_000_123).toUTCString());
});

test('ifRangeMatches: strong etag or exact date; weak / stale / garbage → no', () => {
  assert.equal(ifRangeMatches(undefined, v), true);
  assert.equal(ifRangeMatches(' ', v), true);
  assert.equal(ifRangeMatches(etagFor(v), v), true);
  assert.equal(ifRangeMatches(`W/${etagFor(v)}`, v), false);
  assert.equal(ifRangeMatches('"other"', v), false);
  assert.equal(ifRangeMatches(lastModifiedFor(v), v), true);
  assert.equal(ifRangeMatches(new Date(1_600_000_000_000).toUTCString(), v), false);
  assert.equal(ifRangeMatches('not a date', v), false);
});

test('ifNoneMatchMatches: weak comparison, lists and *', () => {
  assert.equal(ifNoneMatchMatches(undefined, v), false);
  assert.equal(ifNoneMatchMatches(etagFor(v), v), true);
  assert.equal(ifNoneMatchMatches(`W/${etagFor(v)}`, v), true);
  assert.equal(ifNoneMatchMatches(`"a", ${etagFor(v)}`, v), true);
  assert.equal(ifNoneMatchMatches('*', v), true);
  assert.equal(ifNoneMatchMatches('"nope"', v), false);
});

test('notModifiedSince: second precision', () => {
  assert.equal(notModifiedSince(undefined, v), false);
  assert.equal(notModifiedSince(lastModifiedFor(v), v), true);
  assert.equal(notModifiedSince(new Date(1_800_000_000_000).toUTCString(), v), true);
  assert.equal(notModifiedSince(new Date(1_600_000_000_000).toUTCString(), v), false);
  assert.equal(notModifiedSince('garbage', v), false);
});
