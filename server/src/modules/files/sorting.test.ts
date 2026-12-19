import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeCursor, defaultOrder, encodeCursor, makeComparator, paginate, type SortFields } from './sorting.ts';

const f = (name: string, size: number, mtimeMs: number): SortFields => ({ name, type: 'file', size, mtimeMs });
const d = (name: string, mtimeMs: number): SortFields => ({ name, type: 'dir', size: null, mtimeMs });

const entries: SortFields[] = [
  f('b.txt', 10, 3000),
  d('Zeta', 1000),
  f('a10.txt', 30, 1000),
  f('a2.txt', 30, 2000),
  d('alpha', 5000),
  f('A1.txt', 5, 4000),
];

const names = (xs: readonly SortFields[]) => xs.map((x) => x.name);

test('sorting: name asc puts folders first, case-insensitive natural order', () => {
  const sorted = [...entries].sort(makeComparator('name', 'asc'));
  assert.deepEqual(names(sorted), ['alpha', 'Zeta', 'A1.txt', 'a2.txt', 'a10.txt', 'b.txt']);
});

test('sorting: name desc keeps folders first', () => {
  const sorted = [...entries].sort(makeComparator('name', 'desc'));
  assert.deepEqual(names(sorted), ['Zeta', 'alpha', 'b.txt', 'a10.txt', 'a2.txt', 'A1.txt']);
});

test('sorting: date and size, ties broken by name', () => {
  assert.deepEqual(names([...entries].sort(makeComparator('date', 'desc'))), ['alpha', 'Zeta', 'A1.txt', 'b.txt', 'a2.txt', 'a10.txt']);
  assert.deepEqual(names([...entries].sort(makeComparator('size', 'desc'))), ['alpha', 'Zeta', 'a2.txt', 'a10.txt', 'b.txt', 'A1.txt']);
  assert.deepEqual(names([...entries].sort(makeComparator('size', 'asc'))), ['alpha', 'Zeta', 'A1.txt', 'b.txt', 'a2.txt', 'a10.txt']);
});

test('sorting: names equal ignoring case still have a total order', () => {
  const cmp = makeComparator('name', 'asc');
  assert.notEqual(cmp(f('Readme', 1, 1), f('readme', 1, 1)), 0);
});

test('sorting: default order', () => {
  assert.equal(defaultOrder('name'), 'asc');
  assert.equal(defaultOrder('date'), 'desc');
  assert.equal(defaultOrder('size'), 'desc');
});

test('sorting: cursor round-trip and rejection of foreign/malformed cursors', () => {
  const c = encodeCursor(f('ä ö.txt', 7, 123), 'date', 'desc');
  assert.match(c, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeCursor(c, 'date', 'desc'), f('ä ö.txt', 7, 123));
  assert.equal(decodeCursor(c, 'name', 'desc'), null);
  assert.equal(decodeCursor(c, 'date', 'asc'), null);
  assert.equal(decodeCursor('not base64!', 'name', 'asc'), null);
  assert.equal(decodeCursor(Buffer.from('{"v":2}').toString('base64url'), 'name', 'asc'), null);
  assert.equal(decodeCursor(Buffer.from('[1,2]').toString('base64url'), 'name', 'asc'), null);
  assert.equal(decodeCursor(Buffer.from('nope').toString('base64url'), 'name', 'asc'), null);
  const badSize = Buffer.from(JSON.stringify({ v: 1, s: 'name', o: 'asc', n: 'x', t: 'file', z: 'big', m: 1 })).toString('base64url');
  assert.equal(decodeCursor(badSize, 'name', 'asc'), null);
  const badType = Buffer.from(JSON.stringify({ v: 1, s: 'name', o: 'asc', n: 'x', t: 'link', z: 1, m: 1 })).toString('base64url');
  assert.equal(decodeCursor(badType, 'name', 'asc'), null);
});

test('paginate: walks every item exactly once', () => {
  const seen: string[] = [];
  let after: SortFields | null = null;
  for (let i = 0; i < 10; i++) {
    const page = paginate(entries, 'name', 'asc', 4, after);
    seen.push(...names(page.items));
    if (!page.nextCursor) break;
    after = decodeCursor(page.nextCursor, 'name', 'asc');
  }
  assert.deepEqual(seen, ['alpha', 'Zeta', 'A1.txt', 'a2.txt', 'a10.txt', 'b.txt']);
});

test('paginate: nextCursor null on the last page and when everything fits', () => {
  assert.equal(paginate(entries, 'name', 'asc', 6, null).nextCursor, null);
  assert.equal(paginate([], 'name', 'asc', 6, null).nextCursor, null);
  assert.deepEqual(paginate([], 'name', 'asc', 6, null).items, []);
});

test('paginate: keyset survives inserts and deletions between pages', () => {
  const first = paginate(entries, 'name', 'asc', 3, null);
  assert.deepEqual(names(first.items), ['alpha', 'Zeta', 'A1.txt']);
  const after = decodeCursor(first.nextCursor!, 'name', 'asc');
  // "A1.txt" (the cursor item) was deleted and "a0.txt" was added before it.
  const changed = [...entries.filter((e) => e.name !== 'A1.txt'), f('a0.txt', 1, 1)];
  const second = paginate(changed, 'name', 'asc', 10, after);
  assert.deepEqual(names(second.items), ['a2.txt', 'a10.txt', 'b.txt']);
});
