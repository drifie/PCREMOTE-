import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventBus, type BusEvent } from '../shared/bus.ts';
import { defaultConfig } from '../shared/config.ts';
import { NetworkState, hostOf, type NetworkSnapshot } from './network.ts';
import { startServer } from './server.ts';
import type { TailscaleProbeResult } from './tailscale.ts';
import { hasLocalIPv4, NETWORK_CHANGED_TOPIC, TailscaleWatcher, type IntervalTimers } from './tailscale-watch.ts';
import { forbiddenFetch, makeCoreApp, pairPhone, tempDir } from './test-helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const silentLog = { info() {}, warn() {}, debug() {} };

function recordingLog() {
  const lines: { level: string; msg: string }[] = [];
  const at = (level: string) => (a: unknown, b?: unknown) => lines.push({ level, msg: String(typeof a === 'string' ? a : b) });
  return { lines, log: { info: at('info'), warn: at('warn'), debug: at('debug') } };
}

function fakeTimers() {
  const intervals: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const timers: IntervalTimers = {
    setInterval(fn, ms) {
      const h = { fn, ms, cleared: false };
      intervals.push(h);
      return h;
    },
    clearInterval(h) {
      (h as { cleared: boolean }).cleared = true;
    },
  };
  return { timers, intervals };
}

/** A probe that answers from a script; the last answer repeats. */
function scriptedProbe(answers: (TailscaleProbeResult | Error)[]) {
  let i = 0;
  let calls = 0;
  const probe = async (): Promise<TailscaleProbeResult> => {
    calls++;
    const a = answers[Math.min(i++, answers.length - 1)];
    if (a instanceof Error) throw a;
    return a;
  };
  return { probe, calls: () => calls };
}

/** Fake listener set: records addHost calls, can be told to fail. */
function fakeListening(port = 7420) {
  const addresses = [`127.0.0.1:${port}`];
  const calls: string[] = [];
  const removed: string[] = [];
  let failWith: Error | null = null;
  return {
    addresses,
    calls,
    removed,
    async removeHost(host: string) {
      removed.push(host);
      const before = addresses.length;
      for (let i = addresses.length - 1; i >= 1; i--) if (hostOf(addresses[i]) === host) addresses.splice(i, 1);
      return addresses.length !== before;
    },
    failNext(err: Error | null) {
      failWith = err;
    },
    async addHost(host: string) {
      calls.push(host);
      if (failWith) throw failWith;
      const a = `${host}:${port}`;
      addresses.push(a);
      return a;
    },
  };
}

function setup(
  answers: (TailscaleProbeResult | Error)[],
  opts: { initial?: { ip: string; dnsName: string | null }; localIps?: Set<string> } = {},
) {
  const localIps = opts.localIps ?? new Set<string>(); // fake adapter list: nothing local unless a test says so
  const state = new NetworkState(7420);
  const l = fakeListening();
  state.attach(7420, () => l.addresses);
  if (opts.initial) state.setTailscale(opts.initial);
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.subscribe('*', (e) => events.push(e));
  const p = scriptedProbe(answers);
  const rec = recordingLog();
  const t = fakeTimers();
  const watcher = new TailscaleWatcher({
    probe: p.probe,
    state,
    addHost: (h) => l.addHost(h),
    removeHost: (h) => l.removeHost(h),
    hasLocalAddress: (ip) => localIps.has(ip),
    bus,
    log: rec.log,
    timers: t.timers,
  });
  return { state, l, events, p, rec, t, watcher, localIps };
}

const UP = { ip: '100.101.102.103', dnsName: 'laptop.tail1234.ts.net' };

// ---------- NetworkState ----------

test('NetworkState: addresses best-first (MagicDNS, Tailscale IP, loopback) with live listening flags', () => {
  const s = new NetworkState(7420);
  assert.deepEqual(s.addresses(), [{ kind: 'loopback', host: '127.0.0.1', port: 7420, url: 'http://127.0.0.1:7420', listening: false }]);
  const bound = ['127.0.0.1:7420'];
  s.attach(7420, () => bound);
  assert.equal(s.setTailscale(UP), true);
  assert.equal(s.setTailscale({ ...UP }), false, 'same address is not a change');
  assert.deepEqual(
    s.addresses().map((a) => [a.kind, a.url, a.listening]),
    [
      ['tailscale_dns', 'http://laptop.tail1234.ts.net:7420', false],
      ['tailscale_ip', 'http://100.101.102.103:7420', false],
      ['loopback', 'http://127.0.0.1:7420', true],
    ],
  );
  bound.push('100.101.102.103:7420');
  assert.equal(s.addresses()[0].listening, true);
  assert.equal(s.setTailscale({ ip: UP.ip, dnsName: null }), true);
  assert.deepEqual(s.addresses().map((a) => a.kind), ['tailscale_ip', 'loopback']);
  assert.equal(s.setTailscale(null), true);
  assert.equal(s.setTailscale(null), false);
  assert.equal(hostOf('100.64.0.1:80'), '100.64.0.1');
});

test('NetworkState: returned values are copies; dispose runs every disposer once even if one throws', () => {
  const s = new NetworkState(1);
  s.setTailscale(UP);
  s.tailscale!.ip = 'x';
  assert.equal(s.tailscale!.ip, UP.ip);
  let n = 0;
  s.onDispose(() => {
    throw new Error('x');
  });
  s.onDispose(() => void n++);
  s.dispose();
  s.dispose();
  assert.equal(n, 1);
});

// ---------- TailscaleWatcher ----------

test('watcher: Tailscale appears later → listens on its IP and publishes core.network.changed', async () => {
  const w = setup([{ ip: null, error: 'Tailscale is not running (state: NeedsLogin)' }, { ip: UP.ip, dnsName: UP.dnsName }]);
  w.watcher.start();
  assert.equal(w.t.intervals.length, 1);
  assert.equal(w.t.intervals[0].ms, 30_000);

  await w.watcher.check();
  assert.deepEqual(w.l.calls, []);
  assert.equal(w.events.length, 0, 'still down at startup: nothing changed, nothing published');

  w.t.intervals[0].fn(); // the 30 s tick
  await w.watcher.check(); // joins the run in progress
  assert.deepEqual(w.l.calls, [UP.ip]);
  assert.deepEqual(w.state.tailscale, UP);
  assert.equal(w.events.length, 1);
  assert.equal(w.events[0].topic, NETWORK_CHANGED_TOPIC);
  const data = w.events[0].data as NetworkSnapshot;
  assert.deepEqual(data.tailscale, UP);
  assert.deepEqual(data.listening, ['127.0.0.1:7420', '100.101.102.103:7420']);
  assert.equal(data.addresses[0].url, 'http://laptop.tail1234.ts.net:7420');
  assert.equal(data.addresses[0].listening, true);
  assert.ok(w.rec.lines.some((l) => l.level === 'info' && /Tailscale is up/.test(l.msg)));

  await w.watcher.check(); // steady state: no re-bind, no event
  assert.deepEqual(w.l.calls, [UP.ip]);
  assert.equal(w.events.length, 1);
  w.watcher.stop();
  assert.equal(w.t.intervals[0].cleared, true);
});

test('watcher: overlapping checks share one probe (single-flight)', async () => {
  const w = setup([{ ip: UP.ip, dnsName: null }]);
  await Promise.all([w.watcher.check(), w.watcher.check(), w.watcher.check()]);
  assert.equal(w.p.calls(), 1);
  assert.deepEqual(w.l.calls, [UP.ip]);
});

test('watcher: one failed probe keeps the known address; the second in a row declares it down', async () => {
  const w = setup([{ ip: null, error: 'timeout' }, new Error('spawn failed'), { ip: UP.ip, dnsName: UP.dnsName }], { initial: UP });
  w.l.addresses.push(`${UP.ip}:7420`);
  await w.watcher.check();
  assert.deepEqual(w.state.tailscale, UP);
  assert.equal(w.events.length, 0);
  await w.watcher.check();
  assert.equal(w.state.tailscale, null);
  assert.equal(w.events.length, 1);
  assert.equal((w.events[0].data as NetworkSnapshot).tailscale, null);
  assert.ok(w.rec.lines.some((l) => l.level === 'warn' && /went down/.test(l.msg)));
  assert.deepEqual(w.l.removed, [UP.ip], 'the listener on the vanished IP is closed, not left behind');
  assert.deepEqual(w.l.addresses, ['127.0.0.1:7420']);
  await w.watcher.check(); // back: a fresh listener is bound on that IP and it is published
  assert.deepEqual(w.l.calls, [UP.ip]);
  assert.deepEqual(w.state.tailscale, UP);
  assert.equal(w.events.length, 2);
  assert.equal((w.events[1].data as NetworkSnapshot).addresses[0].listening, true);
});

test('watcher: probes failing while the IP is still on this PC → listener kept (phone stays connected)', async () => {
  const fail = { ip: null, error: 'tailscale status timed out after 5000 ms' };
  const w = setup([fail, fail, fail, { ip: UP.ip, dnsName: UP.dnsName }], { initial: UP, localIps: new Set([UP.ip]) });
  w.l.addresses.push(`${UP.ip}:7420`);
  await w.watcher.check();
  await w.watcher.check(); // second failure in a row: declared down
  assert.deepEqual(w.l.removed, [], 'not closed: the address is still on the Tailscale adapter');
  assert.deepEqual(w.l.addresses, ['127.0.0.1:7420', `${UP.ip}:7420`]);
  assert.equal(w.state.tailscale, null, 'state still says the probe is failing');
  assert.equal(w.events.length, 1);
  assert.ok(w.rec.lines.some((l) => l.level === 'warn' && /still listening there/.test(l.msg)));
  await w.watcher.check(); // still failing: still kept, nothing new published
  assert.deepEqual(w.l.removed, []);
  assert.equal(w.events.length, 1);
  await w.watcher.check(); // probe works again: same listener reused, address published
  assert.deepEqual(w.l.calls, [], 'no rebind needed');
  assert.deepEqual(w.l.removed, []);
  assert.deepEqual(w.state.tailscale, UP);
  assert.equal(w.events.length, 2);
  assert.equal((w.events[1].data as NetworkSnapshot).addresses[0].listening, true);
});

test('watcher: a kept listener is closed once its IP leaves this PC, or when Tailscale returns on another IP', async () => {
  const fail = { ip: null, error: 'NoState' };
  const gone = setup([fail], { initial: UP, localIps: new Set([UP.ip]) });
  gone.l.addresses.push(`${UP.ip}:7420`);
  await gone.watcher.check();
  await gone.watcher.check();
  assert.deepEqual(gone.l.removed, []);
  gone.localIps.delete(UP.ip); // adapter lost the address
  await gone.watcher.check();
  assert.deepEqual(gone.l.removed, [UP.ip]);
  assert.deepEqual(gone.l.addresses, ['127.0.0.1:7420']);
  assert.equal(gone.events.length, 2, 'down, then the listener closed');
  await gone.watcher.check();
  assert.deepEqual(gone.l.removed, [UP.ip], 'only once');

  const moved = setup([fail, fail, { ip: '100.64.9.9', dnsName: UP.dnsName }], { initial: UP, localIps: new Set([UP.ip]) });
  moved.l.addresses.push(`${UP.ip}:7420`);
  await moved.watcher.check();
  await moved.watcher.check();
  assert.deepEqual(moved.l.removed, []);
  await moved.watcher.check();
  assert.deepEqual(moved.l.removed, [UP.ip], 'old kept listener not leaked');
  assert.deepEqual(moved.l.addresses, ['127.0.0.1:7420', '100.64.9.9:7420']);
});

test('hasLocalIPv4: reads the local adapters (loopback yes, a documentation address no)', () => {
  assert.equal(hasLocalIPv4('127.0.0.1'), true);
  assert.equal(hasLocalIPv4('203.0.113.77'), false);
});

test('watcher: new Tailscale IP → listens on it too and publishes', async () => {
  const w = setup([{ ip: '100.64.9.9', dnsName: UP.dnsName }], { initial: UP });
  w.l.addresses.push(`${UP.ip}:7420`);
  await w.watcher.check();
  assert.deepEqual(w.l.removed, [UP.ip], 'the old IP is no longer served (no leaked listener)');
  assert.deepEqual(w.l.calls, ['100.64.9.9']);
  assert.deepEqual(w.l.addresses, ['127.0.0.1:7420', '100.64.9.9:7420']);
  assert.equal(w.state.tailscale!.ip, '100.64.9.9');
  assert.equal(w.events.length, 1);
  assert.ok(w.rec.lines.some((l) => /address changed/.test(l.msg)));
});

test('watcher: a listener dropped after an error (same IP, still up) is rebound on the next check', async () => {
  const w = setup([{ ip: UP.ip, dnsName: UP.dnsName }], { initial: UP });
  w.l.addresses.push(`${UP.ip}:7420`);
  await w.watcher.check();
  assert.deepEqual(w.l.calls, [], 'steady state');
  w.l.addresses.splice(1, 1); // listen.ts dropped the failed listener
  await w.watcher.check();
  assert.deepEqual(w.l.calls, [UP.ip]);
  assert.deepEqual(w.l.removed, []);
  assert.equal(w.events.length, 1);
  assert.equal((w.events[0].data as NetworkSnapshot).addresses[0].listening, true);
});

test('watcher: bind failure is retried on the next check and warned only once per reason', async () => {
  const w = setup([{ ip: UP.ip, dnsName: UP.dnsName }]);
  w.l.failNext(Object.assign(new Error('listen EADDRNOTAVAIL'), { code: 'EADDRNOTAVAIL' }));
  await w.watcher.check();
  await w.watcher.check();
  assert.deepEqual(w.l.calls, [UP.ip, UP.ip]);
  assert.equal(w.rec.lines.filter((l) => l.level === 'warn').length, 1);
  assert.deepEqual(w.state.tailscale, UP, 'the address is known even before the bind works');
  assert.equal(w.events.length, 1, 'published once for the new address');
  assert.equal((w.events[0].data as NetworkSnapshot).addresses[0].listening, false);

  w.l.failNext(null);
  await w.watcher.check();
  assert.deepEqual(w.l.calls, [UP.ip, UP.ip, UP.ip]);
  assert.equal(w.events.length, 2, 'published again once actually listening');
  assert.equal((w.events[1].data as NetworkSnapshot).addresses[0].listening, true);
});

test('watcher: never binds a non-Tailscale address from the probe', async () => {
  const w = setup([{ ip: '0.0.0.0' }, { ip: '192.168.1.12' }, { ip: '127.0.0.1' }]);
  for (let i = 0; i < 3; i++) await w.watcher.check();
  assert.deepEqual(w.l.calls, []);
  assert.equal(w.state.tailscale, null);
  assert.equal(w.events.length, 0);
});

test('watcher: server closed → watcher stops itself; stopped watcher does nothing', async () => {
  const w = setup([{ ip: UP.ip, dnsName: null }]);
  w.watcher.start();
  w.l.failNext(new Error('server is closed'));
  await w.watcher.check();
  assert.equal(w.watcher.stopped, true);
  assert.equal(w.t.intervals[0].cleared, true);
  assert.equal(w.events.length, 0);
  await w.watcher.check();
  assert.equal(w.p.calls(), 1);
  w.watcher.start();
  assert.equal(w.t.intervals.length, 1, 'cannot be restarted after stop');
});

test('watcher: stop() during a probe → result is dropped (no bind after shutdown)', async () => {
  let release!: (r: TailscaleProbeResult) => void;
  const state = new NetworkState(7420);
  const l = fakeListening();
  state.attach(7420, () => l.addresses);
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.subscribe('*', (e) => events.push(e));
  const watcher = new TailscaleWatcher({
    probe: () => new Promise((r) => (release = r)),
    state,
    addHost: (h) => l.addHost(h),
    removeHost: (h) => l.removeHost(h),
    bus,
    log: silentLog,
    timers: fakeTimers().timers,
  });
  const running = watcher.check();
  watcher.stop();
  release({ ip: UP.ip, dnsName: null });
  await running;
  assert.deepEqual(l.calls, []);
  assert.equal(events.length, 0);
});

test('watcher: interval 0 disables the timer', () => {
  const t = fakeTimers();
  const w = new TailscaleWatcher({
    probe: async () => ({ ip: null }),
    state: new NetworkState(1),
    addHost: async () => '',
    removeHost: async () => false,
    bus: new EventBus(),
    log: silentLog,
    intervalMs: 0,
    timers: t.timers,
  });
  w.start();
  assert.equal(t.intervals.length, 0);
});

// ---------- HTTP: /api/health and /api/core/info ----------

test('GET /api/health includes the cached Tailscale address (public, no process started per request)', async () => {
  const t = await makeCoreApp();
  try {
    t.app.core.network.setTailscale(UP);
    const res = await t.app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Record<string, unknown>;
    assert.deepEqual(body.tailscale, UP);
    assert.deepEqual(Object.keys(body).sort(), ['app', 'hostname', 'startedAt', 'tailscale', 'version']);
  } finally {
    await t.cleanup();
  }
});

test('GET /api/core/info requires a token', async () => {
  const t = await makeCoreApp();
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/core/info' });
    assert.equal(res.statusCode, 401);
    const bad = await t.app.inject({ method: 'GET', url: '/api/core/info', headers: auth('nope') });
    assert.equal(bad.statusCode, 401);
  } finally {
    await t.cleanup();
  }
});

test('GET /api/core/info: addresses, port, version, uptime — what the phone stores to reconnect', async () => {
  const t = await makeCoreApp({ config: { port: 7420 } });
  try {
    const { token } = await pairPhone(t.app);
    t.clock.advance(90_500);
    const before = (await t.app.inject({ method: 'GET', url: '/api/core/info', headers: auth(token) })).json() as Record<string, unknown>;
    assert.deepEqual(before, {
      app: 'pc-remote',
      version: '9.9.9-test',
      hostname: 'test-pc',
      startedAt: '2026-01-01T00:00:00.000Z',
      uptimeSec: 90,
      port: 7420,
      addresses: [{ kind: 'loopback', host: '127.0.0.1', port: 7420, url: 'http://127.0.0.1:7420', listening: false }],
      listening: [],
      tailscale: null,
    });

    t.app.core.network.attach(7420, () => ['127.0.0.1:7420', '100.101.102.103:7420']);
    t.app.core.network.setTailscale(UP);
    const after = (await t.app.inject({ method: 'GET', url: '/api/core/info', headers: auth(token) })).json() as {
      addresses: { kind: string; url: string; listening: boolean }[];
      tailscale: unknown;
    };
    assert.deepEqual(after.tailscale, UP);
    assert.deepEqual(
      after.addresses.map((a) => [a.kind, a.url, a.listening]),
      [
        ['tailscale_dns', 'http://laptop.tail1234.ts.net:7420', true],
        ['tailscale_ip', 'http://100.101.102.103:7420', true],
        ['loopback', 'http://127.0.0.1:7420', true],
      ],
    );
  } finally {
    await t.cleanup();
  }
});

test('core.network.changed reaches connected phones as a normal bus event', async () => {
  const t = await makeCoreApp();
  try {
    t.app.core.bus.publish(NETWORK_CHANGED_TOPIC, t.app.core.network.snapshot());
    assert.equal(t.events.at(-1)?.topic, 'core.network.changed');
  } finally {
    await t.cleanup();
  }
});

// ---------- startServer integration (real 127.0.0.1 listener, probe mocked) ----------

test('startServer: Tailscale up at start → address known; unbindable IP → warned, watcher retries; stop() stops the watcher', async () => {
  const tmp = await tempDir();
  const t = fakeTimers();
  let probes = 0;
  const s = await startServer({
    config: { ...defaultConfig(tmp.dir), port: 0 },
    modules: [],
    fetch: forbiddenFetch,
    heartbeatMs: 0,
    // A valid Tailscale address that is not on this machine: binding fails like a not-yet-ready adapter.
    tailscale: async () => (probes++, { ip: '100.127.254.253', dnsName: 'pc.t.ts.net' }),
    timers: t.timers,
  });
  try {
    assert.equal(probes, 1);
    assert.deepEqual(s.app.core.network.tailscale, { ip: '100.127.254.253', dnsName: 'pc.t.ts.net' });
    assert.equal(s.listening.addresses.length, 1);
    const port = Number(s.listening.addresses[0].split(':')[1]);
    assert.equal(s.app.core.network.port, port);
    assert.equal(t.intervals.length, 1);
    await s.watcher.check();
    assert.equal(probes, 2);
    assert.equal(s.listening.addresses.length, 1, 'still unbindable, nothing else bound');
    const health = await s.app.inject({ method: 'GET', url: '/api/health' });
    assert.deepEqual((health.json() as { tailscale: unknown }).tailscale, { ip: '100.127.254.253', dnsName: 'pc.t.ts.net' });
  } finally {
    await s.stop();
    await tmp.cleanup();
  }
  assert.equal(t.intervals[0].cleared, true);
  assert.equal(s.watcher.stopped, true);
});

test('startServer: Tailscale down at start → localhost only, watcher armed at 30 s; a throwing probe is survived', async () => {
  const tmp = await tempDir();
  const t = fakeTimers();
  const s = await startServer({
    config: { ...defaultConfig(tmp.dir), port: 0 },
    modules: [],
    fetch: forbiddenFetch,
    heartbeatMs: 0,
    tailscale: async () => {
      throw new Error('probe exploded');
    },
    timers: t.timers,
  });
  try {
    assert.equal(s.listening.addresses.length, 1);
    assert.equal(s.app.core.network.tailscale, null);
    assert.equal(t.intervals[0].ms, 30_000);
    await s.watcher.check();
    assert.equal(s.app.core.network.tailscale, null);
  } finally {
    await s.stop();
    await tmp.cleanup();
  }
});

test('app.close() alone also stops the watcher (no timer left behind)', async () => {
  const tmp = await tempDir();
  const t = fakeTimers();
  const s = await startServer({
    config: { ...defaultConfig(tmp.dir), port: 0 },
    modules: [],
    fetch: forbiddenFetch,
    heartbeatMs: 0,
    tailscale: async () => ({ ip: null }),
    timers: t.timers,
  });
  await s.listening.close();
  await tmp.cleanup();
  assert.equal(s.watcher.stopped, true);
  assert.equal(t.intervals[0].cleared, true);
});
