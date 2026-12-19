import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventBus } from './bus.ts';
import { makeTestApp, makeTestContext } from './testing.ts';
import type { SectionModule } from './types.ts';

test('store: missing file returns fallback, update persists', async () => {
  const t = await makeTestContext();
  try {
    const s = t.ctx.store('demo.items', () => [] as number[]);
    assert.deepEqual(await s.read(), []);
    await s.update((v) => [...v, 1]);
    assert.deepEqual(await t.ctx.store('demo.items', () => [] as number[]).read(), [1]);
  } finally {
    await t.cleanup();
  }
});

test('store: concurrent updates are serialized', async () => {
  const t = await makeTestContext();
  try {
    const s = t.ctx.store('demo.counter', () => ({ n: 0 }));
    await Promise.all(Array.from({ length: 25 }, () => s.update((v) => ({ n: v.n + 1 }))));
    assert.equal((await s.read()).n, 25);
  } finally {
    await t.cleanup();
  }
});

test('store: rejects unsafe names', async () => {
  const t = await makeTestContext();
  try {
    assert.throws(() => t.ctx.store('../evil', () => 0));
  } finally {
    await t.cleanup();
  }
});

test('bus: prefix matching, wildcard, unsubscribe, throwing listener isolated', () => {
  const bus = new EventBus();
  const got: string[] = [];
  const off = bus.subscribe('claude', (e) => got.push(e.topic));
  bus.subscribe('*', () => {
    throw new Error('boom');
  });
  const origError = console.error;
  console.error = () => {};
  try {
    bus.publish('claude.message', 1);
    bus.publish('claudex.other', 2);
    bus.publish('claude', 3);
    off();
    bus.publish('claude.message', 4);
  } finally {
    console.error = origError;
  }
  assert.deepEqual(got, ['claude.message', 'claude']);
});

test('makeTestApp mounts a section under /api/<name>', async () => {
  const mod: SectionModule = {
    name: 'demo',
    async register(app) {
      app.get('/ping', async () => ({ ok: true }));
    },
  };
  const t = await makeTestApp(mod);
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/demo/ping' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true });
  } finally {
    await t.cleanup();
  }
});
