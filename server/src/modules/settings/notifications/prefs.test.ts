import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_NOTIFICATION_PREFS } from '../../../shared/types.ts';
import { ApiError } from '../errors.ts';
import { applyPrefsPatch, defaultPrefs, normalizePrefs, parsePrefsPatch } from './prefs.ts';

test('defaultPrefs is a copy: mutating it never touches the shared default', () => {
  const p = defaultPrefs();
  p.enabled = false;
  p.categories.pc_online = false;
  assert.equal(DEFAULT_NOTIFICATION_PREFS.enabled, true);
  assert.equal(DEFAULT_NOTIFICATION_PREFS.categories.pc_online, true);
});

test('normalizePrefs fills gaps from defaults and drops junk', () => {
  assert.deepEqual(normalizePrefs(undefined), DEFAULT_NOTIFICATION_PREFS);
  assert.deepEqual(normalizePrefs('nope'), DEFAULT_NOTIFICATION_PREFS);
  assert.deepEqual(normalizePrefs({ enabled: 'false', categories: { pc_online: false, claude_finished: 1, bogus: true } }), {
    enabled: true,
    categories: { pc_online: false, claude_finished: true, claude_approval: true },
  });
});

test('parsePrefsPatch accepts a full object or any subset', () => {
  assert.deepEqual(parsePrefsPatch({ enabled: false }), { enabled: false });
  assert.deepEqual(parsePrefsPatch({ categories: { claude_approval: false } }), { categories: { claude_approval: false } });
  const full = { enabled: true, categories: { pc_online: false, claude_finished: true, claude_approval: false } };
  assert.deepEqual(parsePrefsPatch(full), full);
});

test('parsePrefsPatch rejects wrong types without coercing, unknown fields and empty changes', () => {
  const bad: unknown[] = [
    null,
    [],
    'x',
    {},
    { categories: {} },
    { enabled: 'false' },
    { enabled: 0 },
    { enabled: null },
    { categories: [] },
    { categories: { pc_online: 'yes' } },
    { categories: { not_a_category: true } },
    { categories: { __proto__: true } },
    { enabled: true, extra: 1 },
  ];
  for (const b of bad) {
    assert.throws(() => parsePrefsPatch(b), (e: unknown) => e instanceof ApiError && e.statusCode === 400 && e.code === 'invalid_request', JSON.stringify(b));
  }
});

test('applyPrefsPatch changes only what was sent', () => {
  const cur = { enabled: true, categories: { pc_online: true, claude_finished: false, claude_approval: true } };
  assert.deepEqual(applyPrefsPatch(cur, { categories: { pc_online: false } }), {
    enabled: true,
    categories: { pc_online: false, claude_finished: false, claude_approval: true },
  });
  assert.deepEqual(applyPrefsPatch(cur, { enabled: false }).categories, cur.categories);
  assert.equal(cur.categories.pc_online, true, 'input not mutated');
});
