import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_NOTIFICATION_PREFS, STORES, type Notification } from '../../../shared/types.ts';
import { makeSettingsApp } from '../test-helpers.ts';

const KEY = 'AbCdEfGhIjKlMnOpQrSt12';
const storeFile = (dataDir: string, name: string) => join(dataDir, `${name}.json`);
const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'));

// ---------- /notifications ----------

test('GET /notifications → defaults when nothing is stored', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/settings/notifications' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), DEFAULT_NOTIFICATION_PREFS);
  } finally {
    await t.cleanup();
  }
});

test('PUT /notifications saves to the shared store (read by Core) and publishes the change', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/notifications', payload: { categories: { claude_finished: false } } });
    assert.equal(res.statusCode, 200);
    const expected = { enabled: true, categories: { pc_online: true, claude_finished: false, claude_approval: true } };
    assert.deepEqual(res.json(), expected);
    assert.deepEqual(await readJson(storeFile(t.dataDir, STORES.notificationPrefs)), expected);

    const res2 = await t.app.inject({ method: 'PUT', url: '/api/settings/notifications', payload: { enabled: false } });
    assert.deepEqual(res2.json(), { ...expected, enabled: false });
    assert.deepEqual((await t.app.inject({ method: 'GET', url: '/api/settings/notifications' })).json(), { ...expected, enabled: false });

    const evs = t.events.filter((e) => e.topic === 'settings.notifications.changed');
    assert.equal(evs.length, 2);
    assert.deepEqual(evs[1].data, { ...expected, enabled: false });
  } finally {
    await t.cleanup();
  }
});

test('PUT /notifications rejects bad bodies with 400 and changes nothing', async () => {
  const t = await makeSettingsApp();
  try {
    const bodies = [{}, { enabled: 'false' }, { enabled: 0 }, { categories: { nope: true } }, { categories: { pc_online: 'no' } }, { enabled: true, x: 1 }, []];
    for (const payload of bodies) {
      const res = await t.app.inject({ method: 'PUT', url: '/api/settings/notifications', payload });
      assert.equal(res.statusCode, 400, JSON.stringify(payload));
      assert.equal(res.json().error.code, 'invalid_request');
    }
    const bad = await t.app.inject({ method: 'PUT', url: '/api/settings/notifications', headers: { 'content-type': 'application/json' }, payload: '{nope' });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, 'invalid_json');
    // An empty body with a JSON content type is still a 400 on routes that need a body.
    const empty = await t.app.inject({ method: 'PUT', url: '/api/settings/notifications', headers: { 'content-type': 'application/json' }, payload: '' });
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.json().error.code, 'invalid_request');
    const proto = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/notifications',
      headers: { 'content-type': 'application/json' },
      payload: '{"categories":{"__proto__":{"polluted":true}}}',
    });
    assert.equal(proto.statusCode, 400);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(t.events.length, 0);
    assert.deepEqual((await t.app.inject({ method: 'GET', url: '/api/settings/notifications' })).json(), DEFAULT_NOTIFICATION_PREFS);
  } finally {
    await t.cleanup();
  }
});

test('PUT /notifications rejects huge bodies', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/notifications', payload: { enabled: true, pad: 'x'.repeat(20_000) } });
    assert.equal(res.statusCode, 413);
    assert.equal(res.json().error.code, 'payload_too_large');
  } finally {
    await t.cleanup();
  }
});

test('a corrupt prefs file reads as defaults and is repaired by PUT', async () => {
  const t = await makeSettingsApp();
  try {
    const file = storeFile(t.dataDir, STORES.notificationPrefs);
    await writeFile(file, '{{{');
    assert.deepEqual((await t.app.inject({ method: 'GET', url: '/api/settings/notifications' })).json(), DEFAULT_NOTIFICATION_PREFS);
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/notifications', payload: { enabled: false } });
    assert.equal(res.statusCode, 200);
    assert.equal((await readJson(file)).enabled, false);
  } finally {
    await t.cleanup();
  }
});

// ---------- /bark ----------

test('GET /bark with nothing set anywhere', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/settings/bark' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual(res.json(), {
      server: '',
      deviceKey: '',
      deviceKeySet: false,
      configured: false,
      ready: false,
      source: { server: 'none', deviceKey: 'none' },
    });
  } finally {
    await t.cleanup();
  }
});

test('PUT /bark stores the real key, but GET / PUT responses and bus events only show it masked', async () => {
  const t = await makeSettingsApp();
  try {
    const put = await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload: { server: 'https://api.day.app', deviceKey: KEY } });
    assert.equal(put.statusCode, 200);
    assert.equal(put.json().deviceKey, '****St12');
    assert.equal(put.json().configured, true);
    assert.equal(put.body.includes(KEY), false);

    assert.deepEqual(await readJson(storeFile(t.dataDir, STORES.bark)), { server: 'https://api.day.app', deviceKey: KEY });

    const get = await t.app.inject({ method: 'GET', url: '/api/settings/bark' });
    assert.equal(get.body.includes(KEY), false);
    // api.day.app with a key: ready (Core sends to it directly).
    assert.deepEqual(get.json(), {
      server: 'https://api.day.app',
      deviceKey: '****St12',
      deviceKeySet: true,
      configured: true,
      ready: true,
      source: { server: 'settings', deviceKey: 'settings' },
    });

    assert.equal(JSON.stringify(t.events).includes(KEY), false);
    assert.ok(t.events.some((e) => e.topic === 'settings.bark.changed'));
  } finally {
    await t.cleanup();
  }
});

test('PUT /bark: echoing the masked key keeps the real one; "" clears to the config fallback', async () => {
  const t = await makeSettingsApp({ config: { barkServer: 'https://bark.example', barkDeviceKey: 'ConfigKey123456' } });
  try {
    await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload: { server: 'https://api.day.app', deviceKey: KEY } });
    const echo = await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload: { server: 'https://other.example', deviceKey: '****St12' } });
    assert.equal(echo.statusCode, 200);
    assert.deepEqual(await readJson(storeFile(t.dataDir, STORES.bark)), { server: 'https://other.example', deviceKey: KEY });

    const clear = await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload: { server: '', deviceKey: '' } });
    assert.deepEqual(clear.json(), {
      server: '',
      deviceKey: '',
      deviceKeySet: false,
      configured: true,
      ready: true,
      source: { server: 'config', deviceKey: 'config' },
    });
    assert.equal(clear.body.includes('ConfigKey123456'), false);
  } finally {
    await t.cleanup();
  }
});

test('GET/PUT /bark: ready === configured for a third-party, tailnet or LAN server; no proxyRequired anywhere', async () => {
  const t = await makeSettingsApp();
  try {
    const tailnet = await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload: { server: 'http://100.64.1.2:8080', deviceKey: KEY } });
    assert.equal(tailnet.json().ready, true);
    assert.equal('proxyRequired' in tailnet.json(), false);
    const lan = await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload: { server: 'http://192.168.1.20' } });
    assert.equal(lan.json().ready, true);

    const thirdParty = await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload: { server: 'https://api.day.app' } });
    assert.equal(thirdParty.statusCode, 200);
    assert.equal(thirdParty.json().configured, true);
    assert.equal(thirdParty.json().ready, true);
    assert.equal('proxyRequired' in thirdParty.json(), false);

    const get = await t.app.inject({ method: 'GET', url: '/api/settings/bark' });
    assert.equal(get.json().server, 'https://api.day.app');
    assert.equal(get.json().ready, true);
    assert.equal('proxyRequired' in get.json(), false);

    const events = t.events.filter((e) => e.topic === 'settings.bark.changed');
    assert.equal(events.length, 3);
    for (const e of events) {
      assert.equal('proxyRequired' in (e.data as object), false);
      assert.equal((e.data as { ready: boolean }).ready, true);
    }
  } finally {
    await t.cleanup();
  }
});

test('PUT /bark with only a server keeps the saved key', async () => {
  const t = await makeSettingsApp();
  try {
    await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload: { deviceKey: KEY } });
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload: { server: 'http://100.100.1.2:8080' } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(await readJson(storeFile(t.dataDir, STORES.bark)), { server: 'http://100.100.1.2:8080', deviceKey: KEY });
  } finally {
    await t.cleanup();
  }
});

test('PUT /bark rejects bad servers, keys, masks and unknown fields', async () => {
  const t = await makeSettingsApp();
  try {
    const bodies = [
      {},
      { server: 'api.day.app' },
      { server: 'file:///C:/Windows' },
      { server: 'https://u:p@api.day.app' },
      { server: 'https://api.day.app/?x=1' },
      { deviceKey: 'bad key' },
      { deviceKey: '****abcd' },
      { deviceKey: 42 },
      { server: 'https://api.day.app', admin: true },
    ];
    for (const payload of bodies) {
      const res = await t.app.inject({ method: 'PUT', url: '/api/settings/bark', payload });
      assert.equal(res.statusCode, 400, JSON.stringify(payload));
      assert.equal(res.json().error.code, 'invalid_request');
    }
    assert.equal(t.events.length, 0);
    await assert.rejects(readFile(storeFile(t.dataDir, STORES.bark), 'utf8'), { code: 'ENOENT' });
  } finally {
    await t.cleanup();
  }
});

// ---------- /notifications/test ----------

test('POST /notifications/test sends through ctx.notifier and returns its result', async () => {
  const t = await makeSettingsApp();
  try {
    const res = await t.app.inject({ method: 'POST', url: '/api/settings/notifications/test', payload: { category: 'claude_approval' } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { sent: true });
    assert.equal(t.sent.length, 1);
    const n: Notification = t.sent[0];
    assert.equal(n.category, 'claude_approval');
    assert.match(n.body, /LOQ-TEST/);
    assert.equal(n.url, 'pcremote://claude');
  } finally {
    await t.cleanup();
  }
});

test('POST /notifications/test passes on a not-sent reason (e.g. muted / not configured / Bark refused)', async () => {
  const t = await makeSettingsApp();
  try {
    for (const reason of ['not_configured', 'muted_by_settings', 'bark_error: bad key']) {
      t.ctx.notifier.notify = async () => ({ sent: false, reason });
      t.clock.now += 10_000;
      const res = await t.app.inject({ method: 'POST', url: '/api/settings/notifications/test', payload: { category: 'pc_online' } });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.json(), { sent: false, reason });
    }
  } finally {
    await t.cleanup();
  }
});

test('POST /notifications/test survives a notifier that throws', async () => {
  const t = await makeSettingsApp();
  try {
    t.ctx.notifier.notify = async () => {
      throw new Error('boom with C:\\internal\\detail');
    };
    const res = await t.app.inject({ method: 'POST', url: '/api/settings/notifications/test', payload: { category: 'pc_online' } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { sent: false, reason: 'notifier_error' });
  } finally {
    await t.cleanup();
  }
});

test('POST /notifications/test is rate limited (double taps do not spam the phone)', async () => {
  const t = await makeSettingsApp();
  try {
    const send = () => t.app.inject({ method: 'POST', url: '/api/settings/notifications/test', payload: { category: 'pc_online' } });
    assert.equal((await send()).statusCode, 200);
    const again = await send();
    assert.equal(again.statusCode, 429);
    assert.equal(again.json().error.code, 'too_many_requests');
    assert.equal(again.headers['retry-after'], '3');
    assert.equal(t.sent.length, 1);
    t.clock.now += 3_000;
    assert.equal((await send()).statusCode, 200);
    assert.equal(t.sent.length, 2);
  } finally {
    await t.cleanup();
  }
});

test('POST /notifications/test cooldown is per category (testing each category in turn works)', async () => {
  const t = await makeSettingsApp();
  try {
    const send = (category: string) =>
      t.app.inject({ method: 'POST', url: '/api/settings/notifications/test', payload: { category } });
    assert.equal((await send('pc_online')).statusCode, 200);
    assert.equal((await send('claude_finished')).statusCode, 200);
    assert.equal((await send('claude_approval')).statusCode, 200);
    assert.equal(t.sent.length, 3);
    const repeat = await send('claude_finished');
    assert.equal(repeat.statusCode, 429);
    assert.equal(repeat.json().error.code, 'too_many_requests');
    assert.equal(t.sent.length, 3);
  } finally {
    await t.cleanup();
  }
});

test('POST /notifications/test validates the category', async () => {
  const t = await makeSettingsApp();
  try {
    for (const payload of [{}, { category: 'nope' }, { category: 1 }]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/settings/notifications/test', payload });
      assert.equal(res.statusCode, 400, JSON.stringify(payload));
      assert.equal(res.json().error.code, 'invalid_request');
    }
    assert.equal(t.sent.length, 0);
  } finally {
    await t.cleanup();
  }
});
