import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SectionModule } from '../shared/types.ts';
import { buildApp } from './app.ts';
import { newToken } from './crypto.ts';
import { ApiError } from './errors.ts';
import { CODE_TTL_MS, MAX_FAILED_ATTEMPTS } from './pairing.ts';
import { makeCoreApp, pairPhone, tempDir } from './test-helpers.ts';
import { defaultConfig } from '../shared/config.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** A section that echoes the caller and exposes a few error paths. */
function probeModule(stopped: string[] = []): SectionModule {
  return {
    name: 'probe',
    async register(app, ctx) {
      app.get('/whoami', async (request) => ({ device: request.device, hasCtx: typeof ctx.store === 'function' }));
      app.get('/api-error', async () => {
        throw new ApiError(409, 'busy', 'Already running');
      });
      app.get('/crash', async () => {
        throw new Error('secret internal detail C:\\Users\\x');
      });
      app.post('/echo', { schema: { body: { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } } } }, async (r) => r.body);
      app.get('/devices', async () => ctx.devices.list());
    },
    async stop() {
      stopped.push('probe');
    },
  };
}

test('GET /api/health is public and reveals nothing secret', async () => {
  const t = await makeCoreApp();
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), {
      app: 'pc-remote',
      version: '9.9.9-test',
      hostname: 'test-pc',
      startedAt: '2026-01-01T00:00:00.000Z',
      tailscale: null,
    });
    const head = await t.app.inject({ method: 'HEAD', url: '/api/health' });
    assert.equal(head.statusCode, 200);
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pair: right code → { token, device }, token then works on protected routes', async () => {
  const t = await makeCoreApp({ modules: [probeModule()] });
  try {
    const { code } = await t.app.core.registry.createPairingCode();
    const res = await t.app.inject({ method: 'POST', url: '/api/pair', payload: { code, deviceName: 'iPhone' } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { token: string; device: { id: string; name: string; pairedAt: string } };
    assert.match(body.token, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(Object.keys(body.device).sort(), ['id', 'name', 'pairedAt']);
    assert.equal(body.device.name, 'iPhone');
    assert.ok(t.events.some((e) => e.topic === 'core.device.paired'));

    const who = await t.app.inject({ method: 'GET', url: '/api/probe/whoami', headers: auth(body.token) });
    assert.equal(who.statusCode, 200);
    assert.equal((who.json() as { device: { id: string } }).device.id, body.device.id);
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pair: wrong / expired code → 401 invalid_code', async () => {
  const t = await makeCoreApp();
  try {
    const { code } = await t.app.core.registry.createPairingCode();
    const wrong = code === '000000' ? '000001' : '000000';
    const res = await t.app.inject({ method: 'POST', url: '/api/pair', payload: { code: wrong, deviceName: 'x' } });
    assert.equal(res.statusCode, 401);
    assert.equal((res.json() as { error: { code: string } }).error.code, 'invalid_code');

    t.clock.advance(CODE_TTL_MS);
    const late = await t.app.inject({ method: 'POST', url: '/api/pair', payload: { code, deviceName: 'x' } });
    assert.equal(late.statusCode, 401);
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pair: validation errors → 400 in the standard error shape', async () => {
  const t = await makeCoreApp();
  try {
    for (const payload of [{}, { code: '12345', deviceName: 'x' }, { code: '123456' }, { code: '123456', deviceName: '' }]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/pair', payload });
      assert.equal(res.statusCode, 400, JSON.stringify(payload));
      const err = (res.json() as { error: { code: string; message: string } }).error;
      assert.equal(err.code, 'invalid_request');
      assert.equal(typeof err.message, 'string');
    }
    const ws = await t.app.inject({ method: 'POST', url: '/api/pair', payload: { code: '123456', deviceName: ' \n\t ' } });
    assert.equal(ws.statusCode, 400);
    const bad = await t.app.inject({ method: 'POST', url: '/api/pair', headers: { 'content-type': 'application/json' }, payload: '{nope' });
    assert.equal(bad.statusCode, 400);
    assert.equal(typeof (bad.json() as { error: { code: string } }).error.code, 'string');
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pair: 5 wrong codes → 429 pairing_locked with Retry-After', async () => {
  const t = await makeCoreApp();
  try {
    const { code } = await t.app.core.registry.createPairingCode();
    const wrong = code === '000000' ? '000001' : '000000';
    let last;
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
      last = await t.app.inject({ method: 'POST', url: '/api/pair', payload: { code: wrong, deviceName: 'x' } });
    }
    assert.equal(last!.statusCode, 429);
    assert.equal(last!.headers['retry-after'], '900');
    assert.equal((last!.json() as { error: { code: string } }).error.code, 'pairing_locked');
    const right = await t.app.inject({ method: 'POST', url: '/api/pair', payload: { code, deviceName: 'x' } });
    assert.equal(right.statusCode, 429);
  } finally {
    await t.cleanup();
  }
});

test('auth: missing, malformed, unknown token → 401 everywhere except public routes', async () => {
  const t = await makeCoreApp({ modules: [probeModule()] });
  try {
    await pairPhone(t.app);
    const cases: Record<string, string>[] = [
      {},
      { authorization: 'Bearer' },
      { authorization: 'Basic abc' },
      { authorization: `Bearer ${newToken()}` },
      { authorization: `Token ${newToken()}` },
      { authorization: 'Bearer ../../etc' },
    ];
    for (const headers of cases) {
      for (const url of ['/api/probe/whoami', '/api/core/me', '/api/does-not-exist', '/']) {
        const res = await t.app.inject({ method: 'GET', url, headers });
        assert.equal(res.statusCode, 401, `${url} ${JSON.stringify(headers)}`);
        assert.equal(res.headers['www-authenticate'], 'Bearer');
        assert.equal((res.json() as { error: { code: string } }).error.code, 'unauthorized');
      }
    }
  } finally {
    await t.cleanup();
  }
});

test('auth: ?token= is only accepted on /ws, never on HTTP routes', async () => {
  const t = await makeCoreApp({ modules: [probeModule()] });
  try {
    const { token } = await pairPhone(t.app);
    const res = await t.app.inject({ method: 'GET', url: `/api/probe/whoami?token=${token}` });
    assert.equal(res.statusCode, 401);
  } finally {
    await t.cleanup();
  }
});

test('auth: auth runs before body parsing / validation on protected routes', async () => {
  const t = await makeCoreApp({ modules: [probeModule()] });
  try {
    const res = await t.app.inject({ method: 'POST', url: '/api/probe/echo', payload: { n: 'not a number' } });
    assert.equal(res.statusCode, 401);
  } finally {
    await t.cleanup();
  }
});

test('auth: revoked token → 401 immediately; other phones keep working', async () => {
  const t = await makeCoreApp({ modules: [probeModule()] });
  try {
    const a = await pairPhone(t.app, 'A');
    const b = await pairPhone(t.app, 'B');
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/core/me', headers: auth(a.token) })).statusCode, 200);
    assert.equal(await t.app.core.ctx.devices.revoke(a.deviceId), true);
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/core/me', headers: auth(a.token) })).statusCode, 401);
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/core/me', headers: auth(b.token) })).statusCode, 200);
    assert.ok(t.events.some((e) => e.topic === 'core.device.revoked' && (e.data as { id: string }).id === a.deviceId));
  } finally {
    await t.cleanup();
  }
});

test('auth: lastSeenAt is updated on use', async () => {
  const t = await makeCoreApp();
  try {
    const { token, deviceId } = await pairPhone(t.app);
    t.clock.advance(5 * 60_000);
    await t.app.inject({ method: 'GET', url: '/api/core/me', headers: auth(token) });
    const d = (await t.app.core.registry.list()).find((x) => x.id === deviceId);
    assert.equal(d?.lastSeenAt, '2026-01-01T00:05:00.000Z');
  } finally {
    await t.cleanup();
  }
});

test('GET /api/core/me returns the calling device', async () => {
  const t = await makeCoreApp();
  try {
    const { token, deviceId } = await pairPhone(t.app, 'Phone');
    const res = await t.app.inject({ method: 'GET', url: '/api/core/me', headers: auth(token) });
    assert.equal((res.json() as { device: { id: string; name: string } }).device.id, deviceId);
  } finally {
    await t.cleanup();
  }
});

test('errors: ApiError, validation, 404 and 500 use the standard shape; 500 hides details', async () => {
  const t = await makeCoreApp({ modules: [probeModule()] });
  try {
    const { token } = await pairPhone(t.app);
    const h = auth(token);
    const apiErr = await t.app.inject({ method: 'GET', url: '/api/probe/api-error', headers: h });
    assert.equal(apiErr.statusCode, 409);
    assert.deepEqual(apiErr.json(), { error: { code: 'busy', message: 'Already running' } });

    const invalid = await t.app.inject({ method: 'POST', url: '/api/probe/echo', headers: h, payload: { n: 'x' } });
    assert.equal(invalid.statusCode, 400);
    assert.equal((invalid.json() as { error: { code: string } }).error.code, 'invalid_request');

    const missing = await t.app.inject({ method: 'GET', url: '/api/probe/nope?token=abc', headers: h });
    assert.equal(missing.statusCode, 404);
    assert.equal((missing.json() as { error: { code: string; message: string } }).error.code, 'not_found');
    assert.ok(!missing.body.includes('token=abc'), 'query string not echoed');

    const crash = await t.app.inject({ method: 'GET', url: '/api/probe/crash', headers: h });
    assert.equal(crash.statusCode, 500);
    assert.deepEqual(crash.json(), { error: { code: 'internal_error', message: 'Internal server error' } });
    assert.ok(!crash.body.includes('secret'));
  } finally {
    await t.cleanup();
  }
});

test('modules: mounted under /api/<name> with ctx.devices wired to the real registry', async () => {
  const t = await makeCoreApp({ modules: [probeModule()] });
  try {
    const { token, deviceId } = await pairPhone(t.app, 'P');
    const res = await t.app.inject({ method: 'GET', url: '/api/probe/devices', headers: auth(token) });
    const list = res.json() as { id: string }[];
    assert.deepEqual(
      list.map((d) => d.id),
      [deviceId],
    );
    assert.ok(!res.body.includes('tokenHash'));
  } finally {
    await t.cleanup();
  }
});

test('modules: a section whose register() throws is skipped; the rest keeps working', async () => {
  const broken: SectionModule = {
    name: 'broken',
    async register() {
      throw new Error('boom');
    },
  };
  const t = await makeCoreApp({ modules: [broken, probeModule()] });
  try {
    const { token } = await pairPhone(t.app);
    const res = await t.app.inject({ method: 'GET', url: '/api/probe/whoami', headers: auth(token) });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(t.app.core.failedModules, ['broken']);
  } finally {
    await t.cleanup();
  }
});

test('modules: stop() is called on close, even if another stop() throws', async () => {
  const stopped: string[] = [];
  const bad: SectionModule = {
    name: 'bad',
    async register() {},
    async stop() {
      throw new Error('stop failed');
    },
  };
  const t = await makeCoreApp({ modules: [bad, probeModule(stopped)] });
  await t.app.ready();
  await t.cleanup();
  assert.deepEqual(stopped, ['probe']);
});

test('modules: duplicate or invalid names are rejected at build time', async () => {
  const tmp = await tempDir();
  try {
    const m = (name: string): SectionModule => ({ name, async register() {} });
    const config = defaultConfig(tmp.dir);
    await assert.rejects(buildApp({ config, modules: [m('a'), m('a')] }), /duplicate/);
    await assert.rejects(buildApp({ config, modules: [m('core')] }), /duplicate/);
    await assert.rejects(buildApp({ config, modules: [m('../x')] }), /invalid/);
  } finally {
    await tmp.cleanup();
  }
});

test('ctx.store returns one shared instance per name (one write queue per file)', async () => {
  const t = await makeCoreApp();
  try {
    const a = t.app.core.ctx.store('probe.x', () => ({ n: 0 }));
    const b = t.app.core.ctx.store('probe.x', () => ({ n: 0 }));
    assert.equal(a, b);
    await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).update((v) => ({ n: v.n + 1 }))));
    assert.equal((await a.read()).n, 20);
  } finally {
    await t.cleanup();
  }
});

test('ctx.notifier defaults to Bark and never touches the network when not configured', async () => {
  const tmp = await tempDir();
  let calls = 0;
  const app = await buildApp({
    config: defaultConfig(tmp.dir),
    modules: [],
    heartbeatMs: 0,
    fetch: async () => {
      calls++;
      return Response.json({ code: 200 });
    },
  });
  try {
    const r = await app.core.notifier.notify({ category: 'pc_online', title: 'PC is on', body: 'x' });
    assert.deepEqual(r, { sent: false, reason: 'not_configured' });
    assert.equal(calls, 0);
  } finally {
    await app.close();
    await tmp.cleanup();
  }
});
