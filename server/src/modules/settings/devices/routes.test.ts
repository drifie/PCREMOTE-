import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestApp } from '../../../shared/testing.ts';
import settingsModule from '../index.ts';
import { PHONE_A, PHONE_B, PHONE_C, makeSettingsApp } from '../test-helpers.ts';

test('GET /devices lists paired phones with current: true for the caller, current first', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/settings/devices', headers: { 'x-test-device': PHONE_A.id } });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.nextCursor, null);
    assert.deepEqual(body.items.map((d: { id: string }) => d.id), [PHONE_A.id, PHONE_B.id, PHONE_C.id]);
    assert.deepEqual(body.items.map((d: { current: boolean }) => d.current), [true, false, false]);
    assert.deepEqual(body.items[2], { id: PHONE_C.id, name: 'iPad', pairedAt: PHONE_C.pairedAt, lastSeenAt: null, current: false });
  } finally {
    await t.cleanup();
  }
});

test('GET /devices never exposes extra fields the registry might carry (token hashes)', async () => {
  const t = await makeSettingsApp({ devices: [{ ...PHONE_A, tokenHash: 'deadbeef' } as never] });
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/settings/devices' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.includes('deadbeef'), false);
    assert.equal(res.json().items[0].current, false, 'no request.device → nothing is current');
  } finally {
    await t.cleanup();
  }
});

test('GET /devices with no phones → empty list', async () => {
  const t = await makeSettingsApp({ devices: [] });
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/settings/devices' });
    assert.deepEqual(res.json(), { items: [], nextCursor: null });
  } finally {
    await t.cleanup();
  }
});

test('GET /devices paginates with limit + cursor', async () => {
  const t = await makeSettingsApp();
  try {
    const p1 = (await t.app.inject({ method: 'GET', url: '/api/settings/devices?limit=2' })).json();
    assert.equal(p1.items.length, 2);
    assert.equal(typeof p1.nextCursor, 'string');
    const p2 = (await t.app.inject({ method: 'GET', url: `/api/settings/devices?limit=2&cursor=${p1.nextCursor}` })).json();
    assert.equal(p2.items.length, 1);
    assert.equal(p2.nextCursor, null);
    const ids = [...p1.items, ...p2.items].map((d: { id: string }) => d.id);
    assert.equal(new Set(ids).size, 3);
  } finally {
    await t.cleanup();
  }
});

test('GET /devices rejects a bad cursor or limit', async () => {
  const t = await makeSettingsApp();
  try {
    const bad = await t.app.inject({ method: 'GET', url: '/api/settings/devices?cursor=nope' });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, 'invalid_cursor');
    const lim = await t.app.inject({ method: 'GET', url: '/api/settings/devices?limit=0' });
    assert.equal(lim.statusCode, 400);
    assert.equal(lim.json().error.code, 'invalid_request');
  } finally {
    await t.cleanup();
  }
});

test('DELETE /devices/:id revokes another phone', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'DELETE', url: `/api/settings/devices/${PHONE_B.id}`, headers: { 'x-test-device': PHONE_A.id } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { id: PHONE_B.id, revoked: true, wasCurrent: false });
    assert.deepEqual(t.devices.map((d) => d.id), [PHONE_A.id, PHONE_C.id]);
    assert.ok(t.events.some((e) => e.topic === 'settings.devices.changed' && (e.data as { removedId: string }).removedId === PHONE_B.id));
  } finally {
    await t.cleanup();
  }
});

test('DELETE /devices/:id can unpair the calling phone itself', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'DELETE', url: `/api/settings/devices/${PHONE_A.id}`, headers: { 'x-test-device': PHONE_A.id } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().wasCurrent, true);
    assert.equal(t.devices.some((d) => d.id === PHONE_A.id), false);
  } finally {
    await t.cleanup();
  }
});

test('DELETE /devices/:id → 404 for an unknown phone, nothing published', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'DELETE', url: '/api/settings/devices/44444444-4444-4444-8444-444444444444' });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), { error: { code: 'not_found', message: 'Device not found' } });
    assert.equal(t.devices.length, 3);
    assert.equal(t.events.length, 0);
  } finally {
    await t.cleanup();
  }
});

test('DELETE /devices/:id rejects junk ids before touching the registry', async () => {
  const t = await makeSettingsApp();
  try {
    for (const id of ['..%2F..%2Fcore.devices', 'a%20b', 'a.b']) {
      const res = await t.app.inject({ method: 'DELETE', url: `/api/settings/devices/${id}` });
      assert.equal(res.statusCode, 400, id);
      assert.equal(res.json().error.code, 'invalid_request');
    }
    // Over-long ids are stopped even earlier by Fastify's param length limit.
    const long = await t.app.inject({ method: 'DELETE', url: `/api/settings/devices/${'x'.repeat(101)}` });
    assert.ok(long.statusCode === 400 || long.statusCode === 414, String(long.statusCode));
    assert.equal(t.devices.length, 3);
  } finally {
    await t.cleanup();
  }
});

test('POST /pairing-code returns a fresh code, no-store, and never broadcasts the code', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'POST', url: '/api/settings/pairing-code' });
    assert.equal(res.statusCode, 201);
    const body = res.json();
    assert.match(body.code, /^\d{6}$/);
    assert.ok(Date.parse(body.expiresAt) > Date.now());
    assert.equal(res.headers['cache-control'], 'no-store');
    const ev = t.events.find((e) => e.topic === 'settings.pairing_code.created');
    assert.ok(ev);
    assert.deepEqual(ev.data, { expiresAt: body.expiresAt });
    assert.equal(JSON.stringify(t.events).includes(body.code), false);
  } finally {
    await t.cleanup();
  }
});

test('POST /pairing-code accepts an empty JSON object body', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'POST', url: '/api/settings/pairing-code', payload: {} });
    assert.equal(res.statusCode, 201);
  } finally {
    await t.cleanup();
  }
});

test('POST /pairing-code works when a bodyless request still says Content-Type: application/json (iOS clients)', async () => {
  const t = await makeSettingsApp();
  try {
    for (const contentType of ['application/json', 'application/json; charset=utf-8']) {
      const res = await t.app.inject({ method: 'POST', url: '/api/settings/pairing-code', headers: { 'content-type': contentType }, payload: '' });
      assert.equal(res.statusCode, 201, contentType);
      assert.match(res.json().code, /^\d{6}$/);
    }
  } finally {
    await t.cleanup();
  }
});

test('POST /pairing-code → 500 without internals when the registry fails', async () => {
  const t = await makeSettingsApp();
  try {
    t.ctx.devices.createPairingCode = async () => {
      throw new Error('disk exploded at C:\\secret\\path');
    };
    const res = await t.app.inject({ method: 'POST', url: '/api/settings/pairing-code' });
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.json(), { error: { code: 'internal_error', message: 'Internal error' } });
  } finally {
    await t.cleanup();
  }
});

test('default export mounts with the shared makeTestApp', async () => {
  const t = await makeTestApp(settingsModule);
  try {
    assert.equal(settingsModule.name, 'settings');
    const res = await t.app.inject({ method: 'GET', url: '/api/settings/devices' });
    assert.equal(res.statusCode, 200);
    const nf = await t.app.inject({ method: 'GET', url: '/api/settings/notifications' });
    assert.equal(nf.statusCode, 200);
  } finally {
    await t.cleanup();
  }
});
