import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sortDeviceViews, toDeviceView } from './device-view.ts';

test('toDeviceView keeps only public fields and marks the current phone', () => {
  const raw = { id: 'a', name: 'iPhone', pairedAt: '2026-01-01T00:00:00.000Z', tokenHash: 'secret' } as never;
  const v = toDeviceView(raw, 'a');
  assert.deepEqual(v, { id: 'a', name: 'iPhone', pairedAt: '2026-01-01T00:00:00.000Z', lastSeenAt: null, current: true });
  assert.equal('tokenHash' in v, false);
  assert.equal(toDeviceView(raw, 'b').current, false);
  assert.equal(toDeviceView(raw, undefined).current, false);
});

test('sortDeviceViews: current first, then most recently seen, then id', () => {
  const v = (id: string, seen: string | null, current = false) => ({ id, name: id, pairedAt: '2026-01-01T00:00:00.000Z', lastSeenAt: seen, current });
  const sorted = sortDeviceViews([
    v('old', '2026-02-01T00:00:00.000Z'),
    v('never', null),
    v('me', '2026-01-15T00:00:00.000Z', true),
    v('new', '2026-03-01T00:00:00.000Z'),
    v('b-tie', null),
  ]);
  assert.deepEqual(sorted.map((x) => x.id), ['me', 'new', 'old', 'b-tie', 'never']);
});
