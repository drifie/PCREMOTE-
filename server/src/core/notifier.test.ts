import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../shared/store.ts';
import { DEFAULT_NOTIFICATION_PREFS, STORES, type BarkSettings, type Notification, type NotificationPrefs } from '../shared/types.ts';
import { barkPushUrl, buildBarkPayload, createBarkNotifier, type BarkNotifierOptions } from './notifier.ts';
import { tempDir } from './test-helpers.ts';

interface Call {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

type Responder = (call: Call, n: number) => Promise<Response> | Response;

const ok = () => Response.json({ code: 200, message: 'success' });

function recordingFetch(responder: Responder = ok) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const call = { url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> };
    calls.push(call);
    return responder(call, calls.length);
  };
  return { calls, fetch };
}

const finished: Notification = { category: 'claude_finished', title: 'Claude finished', body: 'Done', url: 'pcremote://claude/session/s1', group: 's1' };

async function setup(
  opts: {
    config?: Partial<BarkNotifierOptions['config']>;
    bark?: BarkSettings;
    prefs?: unknown;
    responder?: Responder;
    timeoutMs?: number;
  } = {},
) {
  const tmp = await tempDir();
  const store = <T>(name: string, fallback: () => T) => openStore<T>(tmp.dir, name, fallback);
  if (opts.bark) await store(STORES.bark, () => opts.bark).write(opts.bark);
  if (opts.prefs !== undefined) await store(STORES.notificationPrefs, () => opts.prefs).write(opts.prefs);
  const f = recordingFetch(opts.responder);
  const notifier = createBarkNotifier({
    config: { barkServer: 'https://bark.example.test', barkDeviceKey: 'cfgkey', ...opts.config },
    store,
    fetch: f.fetch,
    retryDelayMs: 0,
    timeoutMs: opts.timeoutMs,
  });
  return { notifier, calls: f.calls, cleanup: tmp.cleanup };
}

test('sends to {server}/push with the Bark JSON body', async () => {
  const s = await setup();
  try {
    assert.deepEqual(await s.notifier.notify(finished), { sent: true });
    assert.equal(s.calls.length, 1);
    const [c] = s.calls;
    assert.equal(c.url, 'https://bark.example.test/push');
    assert.equal(c.init.method, 'POST');
    assert.match(String((c.init.headers as Record<string, string>)['content-type']), /application\/json/);
    assert.ok(c.init.signal instanceof AbortSignal, 'has a timeout signal');
    assert.deepEqual(c.body, {
      device_key: 'cfgkey',
      title: 'Claude finished',
      body: 'Done',
      url: 'pcremote://claude/session/s1',
      group: 's1',
    });
  } finally {
    await s.cleanup();
  }
});

test('approval requests are time-sensitive; group defaults to the category; no url when absent', async () => {
  const s = await setup();
  try {
    await s.notifier.notify({ category: 'claude_approval', title: 'Claude needs approval', body: 'Bash in app' });
    assert.deepEqual(s.calls[0].body, {
      device_key: 'cfgkey',
      title: 'Claude needs approval',
      body: 'Bash in app',
      group: 'claude_approval',
      level: 'timeSensitive',
    });
  } finally {
    await s.cleanup();
  }
});

test('settings.bark overrides config; empty fields fall back per field', async () => {
  const both = await setup({ bark: { server: 'https://own.bark.test/', deviceKey: 'storekey' } });
  const keyOnly = await setup({ bark: { server: '  ', deviceKey: 'storekey' } });
  try {
    await both.notifier.notify(finished);
    assert.equal(both.calls[0].url, 'https://own.bark.test/push');
    assert.equal(both.calls[0].body.device_key, 'storekey');
    await keyOnly.notifier.notify(finished);
    assert.equal(keyOnly.calls[0].url, 'https://bark.example.test/push');
    assert.equal(keyOnly.calls[0].body.device_key, 'storekey');
  } finally {
    await both.cleanup();
    await keyOnly.cleanup();
  }
});

test('nothing configured → not_configured, no request', async () => {
  for (const config of [
    { barkServer: '', barkDeviceKey: '' },
    { barkServer: 'https://bark.example.test', barkDeviceKey: '' },
    { barkServer: '', barkDeviceKey: 'k' },
  ]) {
    const s = await setup({ config });
    try {
      assert.deepEqual(await s.notifier.notify(finished), { sent: false, reason: 'not_configured' });
      assert.equal(s.calls.length, 0);
    } finally {
      await s.cleanup();
    }
  }
});

test('master switch off → disabled; category off → muted_by_settings; others still sent', async () => {
  const off = await setup({ prefs: { ...DEFAULT_NOTIFICATION_PREFS, enabled: false } });
  const prefs: NotificationPrefs = { enabled: true, categories: { ...DEFAULT_NOTIFICATION_PREFS.categories, claude_finished: false } };
  const muted = await setup({ prefs });
  try {
    assert.deepEqual(await off.notifier.notify(finished), { sent: false, reason: 'disabled' });
    assert.equal(off.calls.length, 0);
    assert.deepEqual(await muted.notifier.notify(finished), { sent: false, reason: 'muted_by_settings' });
    assert.deepEqual(await muted.notifier.notify({ category: 'pc_online', title: 'PC is on', body: 'x' }), { sent: true });
    assert.equal(muted.calls.length, 1);
  } finally {
    await off.cleanup();
    await muted.cleanup();
  }
});

test('partial / junk prefs file falls back to defaults per field', async () => {
  const s = await setup({ prefs: { categories: { claude_finished: 'nope' } } });
  try {
    assert.deepEqual(await s.notifier.notify(finished), { sent: true });
  } finally {
    await s.cleanup();
  }
});

test('one retry on a network error, then success', async () => {
  const s = await setup({
    responder: (_c, n) => {
      if (n === 1) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      return ok();
    },
  });
  try {
    assert.deepEqual(await s.notifier.notify(finished), { sent: true });
    assert.equal(s.calls.length, 2);
  } finally {
    await s.cleanup();
  }
});

test('two network errors → sent:false with the cause, exactly 2 attempts, never throws', async () => {
  const s = await setup({
    responder: () => {
      throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
    },
  });
  try {
    assert.deepEqual(await s.notifier.notify(finished), { sent: false, reason: 'network_error: ENOTFOUND' });
    assert.equal(s.calls.length, 2);
  } finally {
    await s.cleanup();
  }
});

test('failures after the request may have reached Bark are NOT retried (no duplicate push)', async () => {
  for (const cause of [{ code: 'UND_ERR_SOCKET' }, { code: 'UND_ERR_ABORTED' }, undefined]) {
    const s = await setup({
      responder: () => {
        throw new TypeError('fetch failed', { cause });
      },
    });
    try {
      const r = await s.notifier.notify(finished);
      assert.deepEqual(r, { sent: false, reason: `network_error: ${cause?.code ?? 'fetch failed'}` });
      assert.equal(s.calls.length, 1, String(cause?.code));
    } finally {
      await s.cleanup();
    }
  }
});

test('connection failures before the request was sent are retried once', async () => {
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET']) {
    const s = await setup({
      responder: (_c, n) => {
        if (n === 1) throw new TypeError('fetch failed', { cause: { code } });
        return ok();
      },
    });
    try {
      assert.deepEqual(await s.notifier.notify(finished), { sent: true }, code);
      assert.equal(s.calls.length, 2, code);
    } finally {
      await s.cleanup();
    }
  }
});

test('timeout aborts the request and is NOT retried (the push may already be delivered)', async () => {
  const s = await setup({
    timeoutMs: 20,
    responder: (c) =>
      new Promise<Response>((_resolve, reject) => {
        c.init.signal!.addEventListener('abort', () => reject(c.init.signal!.reason));
      }),
  });
  try {
    assert.deepEqual(await s.notifier.notify(finished), { sent: false, reason: 'network_error: timeout' });
    assert.equal(s.calls.length, 1);
  } finally {
    await s.cleanup();
  }
});

test('HTTP error is not retried and reports the status + Bark message', async () => {
  const s = await setup({ responder: () => Response.json({ code: 400, message: 'failed to get device token' }, { status: 400 }) });
  try {
    assert.deepEqual(await s.notifier.notify(finished), { sent: false, reason: 'bark_http_400: failed to get device token' });
    assert.equal(s.calls.length, 1);
  } finally {
    await s.cleanup();
  }
});

test('HTTP 200 with a Bark error code is a failure; non-JSON 200 counts as sent', async () => {
  const bad = await setup({ responder: () => Response.json({ code: 500, message: 'push failed' }) });
  const plain = await setup({ responder: () => new Response('ok', { status: 200 }) });
  try {
    assert.deepEqual(await bad.notifier.notify(finished), { sent: false, reason: 'bark_error: push failed' });
    assert.deepEqual(await plain.notifier.notify(finished), { sent: true });
  } finally {
    await bad.cleanup();
    await plain.cleanup();
  }
});

test('invalid server URL → invalid_bark_server, no request', async () => {
  for (const barkServer of ['ftp://bark.test', 'not a url', 'javascript:alert(1)', 'https://bark.test/?x=1']) {
    const s = await setup({ config: { barkServer } });
    try {
      assert.deepEqual(await s.notifier.notify(finished), { sent: false, reason: 'invalid_bark_server' });
      assert.equal(s.calls.length, 0);
    } finally {
      await s.cleanup();
    }
  }
});

test('invalid notification → sent:false, no request', async () => {
  const s = await setup();
  try {
    assert.deepEqual(await s.notifier.notify({ ...finished, category: 'nope' as Notification['category'] }), {
      sent: false,
      reason: 'invalid_notification',
    });
    assert.deepEqual(await s.notifier.notify(null as unknown as Notification), { sent: false, reason: 'invalid_notification' });
    assert.equal(s.calls.length, 0);
  } finally {
    await s.cleanup();
  }
});

test('never throws: broken store and a fetch throwing a non-Error', async () => {
  const brokenStore = <T>() => ({
    read: async (): Promise<T> => {
      throw new Error('EBUSY');
    },
  });
  let n = 0;
  const notifier = createBarkNotifier({
    config: { barkServer: 'https://bark.example.test', barkDeviceKey: 'k' },
    store: brokenStore,
    fetch: async () => {
      n++;
      throw 'weird';
    },
    retryDelayMs: 0,
  });
  const r = await notifier.notify(finished);
  assert.equal(r.sent, false);
  assert.equal(r.reason, 'network_error: weird');
  assert.equal(n, 1, 'an unknown failure is not retried');
});

test('barkPushUrl and payload clipping', () => {
  assert.equal(barkPushUrl('https://api.day.app'), 'https://api.day.app/push');
  assert.equal(barkPushUrl('https://h.test/bark//'), 'https://h.test/bark/push');
  assert.equal(barkPushUrl('http://100.101.102.103:8080/'), 'http://100.101.102.103:8080/push');
  assert.equal(barkPushUrl(''), null);
  const p = buildBarkPayload({ category: 'pc_online', title: 't'.repeat(500), body: 'b'.repeat(5000) }, 'k');
  assert.equal(p.title.length, 200);
  assert.equal(p.body.length, 1000);
  assert.equal(p.level, undefined);
});

test('internet Bark server (api.day.app) is sent directly: no proxy needed, no proxy_required', async () => {
  const s = await setup({ config: { barkServer: 'https://api.day.app' } });
  try {
    assert.deepEqual(await s.notifier.notify(finished), { sent: true });
    assert.equal(s.calls.length, 1);
    assert.equal(s.calls[0].url, 'https://api.day.app/push');
    assert.equal(s.calls[0].init.method, 'POST');
  } finally {
    await s.cleanup();
  }
});

test('Bark server on this PC, the LAN or the tailnet is reached directly', async () => {
  for (const server of ['http://127.0.0.1:8080', 'http://localhost:8080', 'http://100.101.102.103:8080', 'https://bark.tail1234.ts.net', 'http://192.168.1.20']) {
    const s = await setup({ config: { barkServer: server } });
    try {
      assert.deepEqual(await s.notifier.notify(finished), { sent: true }, server);
      assert.equal(s.calls.length, 1);
    } finally {
      await s.cleanup();
    }
  }
});
