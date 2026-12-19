import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOTIFICATION_CATEGORIES } from './categories.ts';
import { Cooldown, buildTestNotification } from './test-notification.ts';

test('buildTestNotification makes a tappable notification for every category', () => {
  for (const c of NOTIFICATION_CATEGORIES) {
    const n = buildTestNotification(c, 'LOQ');
    assert.equal(n.category, c);
    assert.equal(n.title, 'Test notification');
    assert.match(n.body, /LOQ/);
    assert.match(n.url ?? '', /^pcremote:\/\//);
    assert.equal(n.group, 'pcremote-test');
  }
  assert.match(buildTestNotification('pc_online', '   ').body, /Your PC/);
  assert.ok(buildTestNotification('pc_online', 'x'.repeat(500)).body.length < 200);
});

test('Cooldown lets one through per interval and reports seconds to wait', () => {
  let now = 0;
  const c = new Cooldown(3000, () => now);
  assert.equal(c.take(), 0);
  now = 1;
  assert.equal(c.take(), 3);
  now = 2500;
  assert.equal(c.take(), 1);
  now = 3000;
  assert.equal(c.take(), 0);
  assert.ok(c.take() > 0);
});

test('Cooldown never asks for more than one interval when the clock goes backwards', () => {
  const HOUR = 60 * 60 * 1000;
  let now = 10 * HOUR;
  const c = new Cooldown(3000, () => now);
  assert.equal(c.take('pc_online'), 0);
  now -= HOUR; // clock corrected back by 1 h right after the test
  assert.equal(c.take('pc_online'), 3);
  now += 1000;
  assert.equal(c.take('pc_online'), 2); // blocked attempts don't push the window further
  now += 2000; // one real interval after the jump, not one hour
  assert.equal(c.take('pc_online'), 0);
  assert.equal(c.take('pc_online'), 3);
});

test('Cooldown default clock is monotonic and works without injection', () => {
  const c = new Cooldown(60_000);
  assert.equal(c.take('k'), 0);
  const wait = c.take('k');
  assert.ok(wait > 0 && wait <= 60, `expected 1..60 s, got ${wait}`);
});

test('Cooldown windows are per key', () => {
  let now = 0;
  const c = new Cooldown(3000, () => now);
  assert.equal(c.take('pc_online'), 0);
  assert.equal(c.take('claude_finished'), 0);
  assert.equal(c.take('claude_approval'), 0);
  now = 1000;
  assert.equal(c.take('pc_online'), 2);
  assert.equal(c.take('claude_finished'), 2);
  now = 3000;
  assert.equal(c.take('pc_online'), 0);
});
