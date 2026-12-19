import assert from 'node:assert/strict';
import { createServer as createHttpServer, type Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { defaultConfig } from '../shared/config.ts';
import type { SectionModule } from '../shared/types.ts';
import { isAllowedBindHost, startListening } from './listen.ts';
import { describeStartupError, installCrashGuards, installShutdown, startServer } from './server.ts';
import { forbiddenFetch, makeCoreApp, pairPhone, tempDir } from './test-helpers.ts';

/** Raw HTTP over a socket to 127.0.0.1 (no fetch/agent, so no proxy env can interfere). */
function rawRequest(port: number, lines: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host: '127.0.0.1', port });
    let buf = '';
    sock.setTimeout(3000, () => sock.destroy(new Error('timeout')));
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      if (/^HTTP\/1\.1 101/.test(buf) && buf.includes('\r\n\r\n')) sock.destroy();
    });
    sock.on('error', reject);
    sock.on('close', () => resolve(buf));
    sock.write(`${lines.join('\r\n')}\r\n\r\n`);
  });
}

/** Upgrades to a WebSocket over a raw socket and keeps it open without ever answering (worst-case phone). */
function openUpgradedSocket(port: number, token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host: '127.0.0.1', port });
    let buf = '';
    sock.on('error', reject);
    sock.on('data', (d) => {
      if (buf.includes('\r\n\r\n')) return; // frames after the handshake are ignored on purpose
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      if (/^HTTP\/1\.1 101/.test(buf)) resolve(sock);
      else reject(new Error(`no upgrade: ${buf.split('\r\n')[0]}`));
    });
    sock.write(
      [
        `GET /ws?token=${token} HTTP/1.1`,
        'Host: 127.0.0.1',
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      ].join('\r\n') + '\r\n\r\n',
    );
  });
}

const get = (port: number, path: string, extra: string[] = []) =>
  rawRequest(port, [`GET ${path} HTTP/1.1`, 'Host: 127.0.0.1', 'Connection: close', ...extra]);

const portOf = (addr: string) => Number(addr.split(':').at(-1));

test('isAllowedBindHost: only loopback and Tailscale addresses', () => {
  assert.equal(isAllowedBindHost('127.0.0.1'), true);
  assert.equal(isAllowedBindHost('100.100.1.1'), true);
  for (const h of ['0.0.0.0', '::', '', 'localhost', '192.168.0.2', '10.0.0.1', '::1']) assert.equal(isAllowedBindHost(h), false, h);
});

test('startListening refuses wildcard / LAN hosts before binding anything', async () => {
  const t = await makeCoreApp();
  try {
    await assert.rejects(startListening(t.app, { port: 0, extraHosts: ['0.0.0.0'] }), /refusing/);
    assert.equal(t.app.server.listening, false);
  } finally {
    await t.cleanup();
  }
});

test('extra listener serves the same app: HTTP routes, auth and WebSocket upgrades', async () => {
  const t = await makeCoreApp();
  const { token } = await pairPhone(t.app);
  // An extra host on loopback stands in for the Tailscale IP (same code path).
  const l = await startListening(t.app, { port: 0, extraHosts: ['127.0.0.1'] });
  try {
    assert.equal(l.addresses.length, 2);
    assert.ok(l.addresses.every((a) => a.startsWith('127.0.0.1:')));
    for (const addr of l.addresses) {
      const res = await get(portOf(addr), '/api/health');
      assert.match(res, /^HTTP\/1\.1 200/);
      assert.match(res, /"app":"pc-remote"/);
    }
    const extra = portOf(l.addresses[1]);
    assert.match(await get(extra, '/api/core/me'), /^HTTP\/1\.1 401/);
    assert.match(await get(extra, '/api/core/me', [`Authorization: Bearer ${token}`]), /^HTTP\/1\.1 200/);
    const upgradeHeaders = ['Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='];
    const ok = await rawRequest(extra, [`GET /ws?token=${token} HTTP/1.1`, 'Host: 127.0.0.1', ...upgradeHeaders]);
    assert.match(ok, /^HTTP\/1\.1 101/);
    const denied = await rawRequest(extra, ['GET /ws?token=bad HTTP/1.1', 'Host: 127.0.0.1', ...upgradeHeaders]);
    assert.match(denied, /^HTTP\/1\.1 401/);
    await assert.rejects(l.addHost('0.0.0.0'), /refusing/);
  } finally {
    await l.close();
    await t.cleanup();
  }
  assert.equal(t.app.server.listening, false);
});

for (const scenario of [
  { name: 'hub closes it', wsCloseGraceMs: 20, upgradeCloseGraceMs: 60_000 },
  { name: 'backstop destroys it', wsCloseGraceMs: 60_000, upgradeCloseGraceMs: 50 },
]) {
  test(`close() with a WebSocket open on the extra listener resolves quickly and stops modules (${scenario.name})`, async () => {
    let stopped = 0;
    const mod: SectionModule = { name: 'probe', register: async () => {}, stop: async () => void stopped++ };
    const t = await makeCoreApp({ modules: [mod], wsCloseGraceMs: scenario.wsCloseGraceMs });
    const { token } = await pairPhone(t.app);
    const l = await startListening(t.app, { port: 0, extraHosts: ['127.0.0.1'], upgradeCloseGraceMs: scenario.upgradeCloseGraceMs });
    const sock = await openUpgradedSocket(portOf(l.addresses[1]), token);
    const sockClosed = new Promise<void>((r) => sock.once('close', () => r()));
    try {
      const started = Date.now();
      let timer: NodeJS.Timeout | undefined;
      const outcome = await Promise.race([
        l.close().then(() => 'closed'),
        new Promise<string>((r) => (timer = setTimeout(() => r('hung'), 3000))),
      ]);
      clearTimeout(timer);
      assert.equal(outcome, 'closed');
      assert.ok(Date.now() - started < 2000, `close took ${Date.now() - started} ms`);
      assert.equal(stopped, 1, "the module's stop() ran");
      await sockClosed;
    } finally {
      sock.destroy();
      await t.cleanup();
    }
  });
}

/** Connect attempt that resolves 'refused' instead of throwing, so a closed port can be asserted. */
function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect({ host: '127.0.0.1', port });
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => resolve(false));
  });
}

test('extra listener that fails later (address gone) is dropped without crashing, and can be bound again', async () => {
  const t = await makeCoreApp();
  const { token } = await pairPhone(t.app);
  const made: Server[] = [];
  const lost: { host: string; err: Error }[] = [];
  const l = await startListening(t.app, {
    port: 0,
    createServer: (handler) => {
      const s = createHttpServer(handler);
      made.push(s);
      return s;
    },
    onHostLost: (host, err) => lost.push({ host, err }),
  });
  try {
    const addr = await l.addHost('127.0.0.1');
    const port = portOf(addr);
    const ws = await openUpgradedSocket(port, token);
    const wsClosed = new Promise<void>((r) => ws.once('close', () => r()));
    ws.on('error', () => {});
    assert.equal(made.length, 1);
    // What libuv reports when Windows fails the pending accept on a vanished address. Without a permanent handler
    // emit('error') throws synchronously (= uncaughtException = crash).
    const err = Object.assign(new Error('accept ENETDOWN'), { code: 'ENETDOWN' });
    assert.doesNotThrow(() => made[0].emit('error', err));
    assert.deepEqual(l.addresses.length, 1, 'dropped from addresses → isListeningOn() is false → the watcher rebinds');
    assert.deepEqual(lost.map((x) => [x.host, x.err.message]), [['127.0.0.1', 'accept ENETDOWN']]);
    await wsClosed; // a WebSocket on the dead listener is ended, not left to hold the server open
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await canConnect(port), false, 'the failed listener is closed');
    assert.doesNotThrow(() => made[0].emit('error', err), 'a late second error is still handled');
    assert.equal(lost.length, 1);

    const again = await l.addHost('127.0.0.1');
    assert.equal(l.addresses.length, 2);
    assert.match(await get(portOf(again), '/api/health'), /^HTTP\/1\.1 200/);
  } finally {
    await l.close();
    await t.cleanup();
  }
});

test('removeHost: closes that host\'s listener (old Tailscale IP) and keeps the primary', async () => {
  const t = await makeCoreApp();
  const l = await startListening(t.app, { port: 0 });
  try {
    const extra = portOf(await l.addHost('127.0.0.1'));
    assert.equal(await l.removeHost('100.64.1.1'), false, 'nothing bound there');
    assert.equal(await l.removeHost('127.0.0.1'), true);
    assert.equal(l.addresses.length, 1);
    assert.equal(await canConnect(extra), false);
    assert.match(await get(portOf(l.addresses[0]), '/api/health'), /^HTTP\/1\.1 200/, 'primary still serves');
    assert.equal(await l.removeHost('127.0.0.1'), false, 'primary is never removed');
  } finally {
    await l.close();
    await t.cleanup();
  }
  assert.equal(await l.removeHost('127.0.0.1'), false, 'no-op after close');
});

test('close() twice: the second call waits for the same shutdown (slow module stop) instead of resolving at once', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let stopCalls = 0;
  let stopFinished = false;
  const mod: SectionModule = {
    name: 'slow',
    register: async () => {},
    stop: async () => {
      stopCalls++;
      await gate;
      stopFinished = true;
    },
  };
  const t = await makeCoreApp({ modules: [mod] });
  const l = await startListening(t.app, { port: 0, extraHosts: ['127.0.0.1'] });
  try {
    const first = l.close();
    const second = l.close();
    assert.equal(first, second, 'same promise');
    let secondDone = false;
    void second.then(() => (secondDone = true));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(secondDone, false, 'second close() resolved before the module stop() finished');
    release();
    await second;
    assert.equal(stopFinished, true);
    assert.equal(stopCalls, 1);
  } finally {
    release();
    await t.cleanup();
  }
});

test('addHost racing close(): the listener bound after close() started is closed, not left open', async () => {
  const t = await makeCoreApp();
  const l = await startListening(t.app, { port: 0 });
  const tcpServers = () => process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap').length;
  try {
    await new Promise((r) => setImmediate(r));
    const before = tcpServers(); // the primary listener (+ anything else already open in this process)
    const adding = l.addHost('127.0.0.1');
    const closing = l.close();
    await assert.rejects(adding, /server is closed/);
    await closing;
    await new Promise((r) => setTimeout(r, 50)); // closed handles leave the resource list a moment later
    assert.equal(tcpServers(), before - 1, 'only the primary went away; the late extra listener is not still bound');
    await assert.rejects(l.addHost('127.0.0.1'), /server is closed/);
  } finally {
    await t.cleanup();
  }
});

test('startServer: Tailscale down → listens on 127.0.0.1 only and warns', async () => {
  const tmp = await tempDir();
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(String(chunk));
      cb();
    },
  });
  const s = await startServer({
    config: { ...defaultConfig(tmp.dir), port: 0 },
    modules: [],
    fetch: forbiddenFetch,
    heartbeatMs: 0,
    logger: { level: 'warn', stream },
    tailscale: async () => ({ ip: null, error: 'tailscale ip -4 failed: Tailscale is stopped.' }),
  });
  try {
    assert.equal(s.listening.addresses.length, 1);
    assert.match(s.listening.addresses[0], /^127\.0\.0\.1:\d+$/);
    assert.ok(lines.some((l) => l.includes('Tailscale is not available') && l.includes('Tailscale is stopped')));
  } finally {
    await s.stop();
    await tmp.cleanup();
  }
});

test('startServer: a non-Tailscale address from the probe is never bound', async () => {
  const tmp = await tempDir();
  const s = await startServer({
    config: { ...defaultConfig(tmp.dir), port: 0 },
    modules: [],
    fetch: forbiddenFetch,
    heartbeatMs: 0,
    tailscale: async () => ({ ip: '0.0.0.0' }),
  });
  try {
    assert.equal(s.listening.addresses.length, 1);
  } finally {
    await s.stop();
    await tmp.cleanup();
  }
});

test('installShutdown: first signal stops then exits 0; second signal forces exit 1', async () => {
  const { EventEmitter } = await import('node:events');
  const proc = new EventEmitter();
  const exits: number[] = [];
  let release!: () => void;
  const stopped = new Promise<void>((r) => (release = r));
  let stopCalls = 0;
  installShutdown(
    async () => {
      stopCalls++;
      await stopped;
    },
    { log: { info() {}, error() {} }, exit: (c) => exits.push(c), proc },
  );
  proc.emit('SIGTERM');
  assert.equal(stopCalls, 1);
  proc.emit('SIGINT');
  assert.deepEqual(exits, [1]);
  release();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(exits, [1, 0]);
});

test('installShutdown: stop() that hangs is forced after the timeout; a failing stop exits 1', async () => {
  const { EventEmitter } = await import('node:events');
  const hang = new EventEmitter();
  const exits: number[] = [];
  installShutdown(() => new Promise<void>(() => {}), { log: { info() {}, error() {} }, exit: (c) => exits.push(c), proc: hang, forceAfterMs: 10 });
  hang.emit('SIGINT');
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(exits, [1]);

  const fail = new EventEmitter();
  const exits2: number[] = [];
  installShutdown(async () => Promise.reject(new Error('x')), { log: { info() {}, error() {} }, exit: (c) => exits2.push(c), proc: fail });
  fail.emit('SIGTERM');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(exits2, [1]);
});

test('startServer: port already in use → rejects with EADDRINUSE, the built app is closed (modules stopped)', async () => {
  const tmp = await tempDir();
  const blocker = await startServer({
    config: { ...defaultConfig(tmp.dir), port: 0 },
    modules: [],
    fetch: forbiddenFetch,
    heartbeatMs: 0,
    tailscale: async () => ({ ip: null }),
  });
  let stopped = 0;
  const mod: SectionModule = { name: 'probe', register: async () => {}, stop: async () => void stopped++ };
  try {
    const port = portOf(blocker.listening.addresses[0]);
    const err = await startServer({
      config: { ...defaultConfig(tmp.dir), port },
      modules: [mod],
      fetch: forbiddenFetch,
      heartbeatMs: 0,
      tailscale: async () => ({ ip: null }),
    }).then(
      () => assert.fail('should not listen twice on the same port'),
      (e: unknown) => e,
    );
    assert.equal((err as { code?: string }).code, 'EADDRINUSE');
    assert.equal(stopped, 1);
    assert.equal(describeStartupError(err, port), `Port ${port} on 127.0.0.1 is already in use. Is PC Remote already running?`);
    assert.match(describeStartupError(new Error('boom'), port), /^PC Remote failed to start: boom$/);
  } finally {
    await blocker.stop();
    await tmp.cleanup();
  }
});

test('crash guard + signal shutdown share one stop; a crash keeps the exit code at 1 whichever path finishes first', async () => {
  const { EventEmitter } = await import('node:events');
  const quiet = { info() {}, error() {} };
  for (const order of ['crash then SIGTERM', 'SIGTERM then crash'] as const) {
    const t = await makeCoreApp({
      modules: [{ name: 'slow', register: async () => {}, stop: () => new Promise<void>((r) => setTimeout(r, 40)) }],
    });
    const l = await startListening(t.app, { port: 0 });
    const proc = new EventEmitter();
    const exits: number[] = [];
    let stopCalls = 0;
    const stop = () => (stopCalls++, l.close());
    // Same wiring as main.ts.
    const guards = installCrashGuards({ getStop: () => stop, log: quiet, exit: (c) => exits.push(c), proc });
    installShutdown(stop, { log: quiet, exit: (c) => exits.push(guards.crashed ? 1 : c), proc });
    try {
      if (order === 'crash then SIGTERM') {
        proc.emit('uncaughtException', new Error('bad'));
        proc.emit('SIGTERM');
      } else {
        proc.emit('SIGTERM');
        proc.emit('uncaughtException', new Error('bad'));
      }
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(exits, [], `${order}: nobody exits while the sections are still stopping`);
      await l.close();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(stopCalls, 2, order);
      assert.deepEqual(exits, [1, 1], order);
    } finally {
      await t.cleanup();
    }
  }
});

test('installCrashGuards: unhandled rejection is logged and the server keeps running', async () => {
  const { EventEmitter } = await import('node:events');
  const proc = new EventEmitter();
  const logged: string[] = [];
  const exits: number[] = [];
  let stops = 0;
  installCrashGuards({
    getStop: () => async () => void stops++,
    log: { error: (_o, msg) => logged.push(String(msg)) },
    exit: (c) => exits.push(c),
    proc,
  });
  proc.emit('unhandledRejection', new Error('stray'));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(exits, []);
  assert.equal(stops, 0);
  assert.ok(logged.some((m) => m.includes('unhandled promise rejection')));
});

test('installCrashGuards: uncaught exception → graceful stop then exit 1; before startup → exit 1; hang → forced', async () => {
  const { EventEmitter } = await import('node:events');
  const quiet = { error() {} };

  const proc = new EventEmitter();
  const exits: number[] = [];
  let stops = 0;
  installCrashGuards({ getStop: () => async () => void stops++, log: quiet, exit: (c) => exits.push(c), proc });
  proc.emit('uncaughtException', new Error('bad'));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(stops, 1);
  assert.deepEqual(exits, [1]);

  const early = new EventEmitter();
  const exits2: number[] = [];
  installCrashGuards({ getStop: () => null, log: quiet, exit: (c) => exits2.push(c), proc: early });
  early.emit('uncaughtException', new Error('bad'));
  assert.deepEqual(exits2, [1]);

  const hang = new EventEmitter();
  const exits3: number[] = [];
  installCrashGuards({ getStop: () => () => new Promise<void>(() => {}), log: quiet, exit: (c) => exits3.push(c), proc: hang, forceAfterMs: 10 });
  hang.emit('uncaughtException', new Error('bad'));
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(exits3, [1]);
});
