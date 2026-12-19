import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { EventBus } from '../shared/bus.ts';
import { makeCoreApp, pairPhone } from './test-helpers.ts';
import { CLOSE_GOING_AWAY, CLOSE_REVOKED, WsHub, type HubSocket } from './ws-hub.ts';

// ---------- end-to-end over @fastify/websocket's injectWS (no real port) ----------

interface Conn {
  ws: { send(s: string): void; close(): void; terminate(): void; on(e: string, fn: (...a: unknown[]) => void): void };
  messages: Record<string, unknown>[];
  closed: Promise<number>;
  next(pred?: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>;
}

async function connect(app: FastifyInstance, url: string, headers: Record<string, string> = {}): Promise<Conn> {
  const messages: Record<string, unknown>[] = [];
  const waiters: { pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }[] = [];
  let resolveClosed!: (code: number) => void;
  const closed = new Promise<number>((r) => (resolveClosed = r));
  const ws = (await app.injectWS(url, { headers } as never, {
    onInit(sock) {
      const s = sock as unknown as Conn['ws'];
      s.on('message', (data: unknown) => {
        const m = JSON.parse(String(data)) as Record<string, unknown>;
        messages.push(m);
        for (const w of [...waiters]) {
          if (w.pred(m)) {
            waiters.splice(waiters.indexOf(w), 1);
            w.resolve(m);
          }
        }
      });
      s.on('close', (code: unknown) => resolveClosed(code as number));
    },
  })) as unknown as Conn['ws'];
  return {
    ws,
    messages,
    closed,
    next(pred = () => true) {
      const seen = messages.find(pred);
      if (seen) {
        messages.splice(messages.indexOf(seen), 1);
        return Promise.resolve(seen);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no matching ws message within 2s')), 2000);
        waiters.push({
          pred,
          resolve: (m) => {
            clearTimeout(timer);
            messages.splice(messages.indexOf(m), 1);
            resolve(m);
          },
        });
      });
    },
  };
}

test('/ws: valid ?token= → hello with serverVersion; ping → pong', async () => {
  const t = await makeCoreApp();
  try {
    const { token } = await pairPhone(t.app);
    await t.app.ready();
    const c = await connect(t.app, `/ws?token=${token}`);
    assert.deepEqual(await c.next(), { type: 'hello', serverVersion: '9.9.9-test' });
    c.ws.send(JSON.stringify({ type: 'ping' }));
    assert.deepEqual(await c.next(), { type: 'pong' });
    c.ws.terminate();
  } finally {
    await t.cleanup();
  }
});

test('/ws: Authorization header works too', async () => {
  const t = await makeCoreApp();
  try {
    const { token } = await pairPhone(t.app);
    await t.app.ready();
    const c = await connect(t.app, '/ws', { authorization: `Bearer ${token}` });
    assert.equal((await c.next()).type, 'hello');
    c.ws.terminate();
  } finally {
    await t.cleanup();
  }
});

test('/ws: missing, wrong or revoked token → rejected with 401 before upgrading', async () => {
  const t = await makeCoreApp();
  try {
    const { token, deviceId } = await pairPhone(t.app);
    await t.app.ready();
    await assert.rejects(connect(t.app, '/ws'), /401/);
    await assert.rejects(connect(t.app, '/ws?token=nope'), /401/);
    await assert.rejects(connect(t.app, `/ws?token=${token}&token=${token}`), /401/);
    await t.app.core.registry.revoke(deviceId);
    await assert.rejects(connect(t.app, `/ws?token=${token}`), /401/);
  } finally {
    await t.cleanup();
  }
});

test('/ws: every bus event is forwarded as { type: event, topic, data, at }', async () => {
  const t = await makeCoreApp();
  try {
    const { token } = await pairPhone(t.app);
    await t.app.ready();
    const a = await connect(t.app, `/ws?token=${token}`);
    const b = await connect(t.app, `/ws?token=${token}`);
    await a.next();
    await b.next();
    const ev = t.app.core.bus.publish('claude.message', { sessionId: 's1', text: 'hi' });
    for (const c of [a, b]) {
      assert.deepEqual(await c.next((m) => m.type === 'event'), {
        type: 'event',
        topic: 'claude.message',
        data: { sessionId: 's1', text: 'hi' },
        at: ev.at,
      });
    }
    a.ws.terminate();
    b.ws.terminate();
  } finally {
    await t.cleanup();
  }
});

test('/ws: invalid and unknown messages get an error reply, connection stays open', async () => {
  const t = await makeCoreApp();
  try {
    const { token } = await pairPhone(t.app);
    await t.app.ready();
    const c = await connect(t.app, `/ws?token=${token}`);
    await c.next();
    c.ws.send('not json');
    assert.deepEqual(((await c.next()).error as { code: string }).code, 'invalid_message');
    c.ws.send(JSON.stringify({ type: 'launch_missiles' }));
    assert.deepEqual(((await c.next()).error as { code: string }).code, 'unknown_message');
    c.ws.send(JSON.stringify({ type: 'ping' }));
    assert.deepEqual(await c.next(), { type: 'pong' });
    c.ws.terminate();
  } finally {
    await t.cleanup();
  }
});

test('/ws: revoking a phone closes its open sockets (4401), other phones stay connected', async () => {
  const t = await makeCoreApp();
  try {
    const a = await pairPhone(t.app, 'A');
    const b = await pairPhone(t.app, 'B');
    await t.app.ready();
    const ca = await connect(t.app, `/ws?token=${a.token}`);
    const cb = await connect(t.app, `/ws?token=${b.token}`);
    await ca.next();
    await cb.next();
    await t.app.core.registry.revoke(a.deviceId);
    assert.equal(await ca.closed, CLOSE_REVOKED);
    // B still gets events (including the revoke notice).
    const ev = await cb.next((m) => m.type === 'event' && m.topic === 'core.device.revoked');
    assert.deepEqual(ev.data, { id: a.deviceId });
    cb.ws.terminate();
  } finally {
    await t.cleanup();
  }
});

test('/ws: server close closes the sockets', async () => {
  const t = await makeCoreApp();
  const { token } = await pairPhone(t.app);
  await t.app.ready();
  const c = await connect(t.app, `/ws?token=${token}`);
  await c.next();
  await t.cleanup();
  const code = await c.closed;
  assert.ok(code === CLOSE_GOING_AWAY || code === 1006 || code === 1005, `closed with ${code}`);
});

// ---------- WsHub unit tests with a fake socket ----------

class FakeSocket extends EventEmitter implements HubSocket {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  pings = 0;
  terminated = false;
  closedWith: number | undefined;
  send(d: string) {
    this.sent.push(d);
  }
  ping() {
    this.pings++;
  }
  terminate() {
    this.terminated = true;
    this.readyState = 3;
    this.emit('close');
  }
  close(code?: number) {
    this.closedWith = code;
    this.readyState = 3;
    this.emit('close');
  }
}

const quiet = { warn() {}, debug() {} };
const dev = (id: string) => ({ id, name: id, pairedAt: '2026-01-01T00:00:00.000Z' });

test('hub heartbeat: answering socket stays, silent socket is terminated', () => {
  const hub = new WsHub({ bus: new EventBus(), serverVersion: '1', log: quiet, heartbeatMs: 0 });
  const good = new FakeSocket();
  const dead = new FakeSocket();
  hub.attach(good, dev('a'));
  hub.attach(dead, dev('b'));
  hub.heartbeat();
  assert.equal(good.pings, 1);
  assert.equal(dead.pings, 1);
  good.emit('pong');
  hub.heartbeat();
  assert.equal(good.terminated, false);
  assert.equal(dead.terminated, true);
  assert.equal(hub.size, 1);
  // Any app message also counts as alive.
  good.emit('message', Buffer.from('{"type":"ping"}'), false);
  hub.heartbeat();
  assert.equal(good.terminated, false);
});

test('hub: slow consumer (large send buffer) is dropped instead of buffering forever', () => {
  const bus = new EventBus();
  const hub = new WsHub({ bus, serverVersion: '1', log: quiet, heartbeatMs: 0, maxBufferedBytes: 100 });
  hub.start();
  const slow = new FakeSocket();
  const fast = new FakeSocket();
  hub.attach(slow, dev('a'));
  hub.attach(fast, dev('b'));
  slow.bufferedAmount = 101;
  bus.publish('pc.status', { x: 1 });
  assert.equal(slow.terminated, true);
  assert.equal(fast.sent.length, 2);
  hub.stop();
});

test('hub: unserializable event is skipped, not thrown; binary frames are rejected', () => {
  const bus = new EventBus();
  const hub = new WsHub({ bus, serverVersion: '1', log: quiet, heartbeatMs: 0 });
  hub.start();
  const s = new FakeSocket();
  hub.attach(s, dev('a'));
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  bus.publish('x.y', circular);
  bus.publish('x.big', 10n);
  assert.equal(s.sent.length, 1, 'only hello');
  s.emit('message', Buffer.from('{"type":"ping"}'), true);
  assert.match(s.sent.at(-1)!, /invalid_message/);
  hub.stop();
});

test('hub: closed sockets are skipped and removed; stop() closes all and unsubscribes', () => {
  const bus = new EventBus();
  const hub = new WsHub({ bus, serverVersion: '1', log: quiet, heartbeatMs: 0 });
  hub.start();
  const a = new FakeSocket();
  const b = new FakeSocket();
  hub.attach(a, dev('a'));
  hub.attach(b, dev('b'));
  a.readyState = 2; // closing
  bus.publish('x', 1);
  assert.equal(a.sent.length, 1);
  assert.equal(b.sent.length, 2);
  b.emit('error', new Error('reset'));
  assert.equal(b.terminated, true);
  hub.stop();
  assert.equal(a.closedWith, CLOSE_GOING_AWAY);
  assert.equal(hub.size, 0);
  const c = new FakeSocket();
  hub.attach(c, dev('c'));
  bus.publish('x', 2);
  assert.equal(c.sent.length, 1, 'no forwarding after stop');
});

test('hub: closeDevice closes only that device', () => {
  const hub = new WsHub({ bus: new EventBus(), serverVersion: '1', log: quiet, heartbeatMs: 0 });
  const a1 = new FakeSocket();
  const a2 = new FakeSocket();
  const b = new FakeSocket();
  hub.attach(a1, dev('a'));
  hub.attach(a2, dev('a'));
  hub.attach(b, dev('b'));
  assert.equal(hub.closeDevice('a'), 2);
  assert.equal(a1.closedWith, CLOSE_REVOKED);
  assert.equal(a2.closedWith, CLOSE_REVOKED);
  assert.equal(b.closedWith, undefined);
  assert.equal(hub.size, 1);
});

test('hub: heartbeat timer runs on start and is cleared on stop', async () => {
  const hub = new WsHub({ bus: new EventBus(), serverVersion: '1', log: quiet, heartbeatMs: 10 });
  const s = new FakeSocket();
  hub.attach(s, dev('a'));
  hub.start();
  await new Promise((r) => setTimeout(r, 35));
  hub.stop();
  assert.ok(s.pings >= 1);
  assert.equal(s.terminated || s.closedWith !== undefined, true);
});

test('hub: a peer that never finishes the close handshake is terminated after the grace period', async () => {
  const hub = new WsHub({ bus: new EventBus(), serverVersion: '1', log: quiet, heartbeatMs: 0, closeGraceMs: 10 });
  const s = new FakeSocket();
  s.close = (code?: number) => {
    s.closedWith = code; // no 'close' event: peer is unresponsive
  };
  hub.attach(s, dev('a'));
  hub.closeDevice('a');
  assert.equal(s.terminated, false);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.terminated, true);
});
