import { FakeSocket, createFakeSocket } from '../test-fakes';
import { backoffDelay, LiveSocket, type SocketState } from './socket';
import { createEventHub, topicMatches } from './hub';

beforeEach(() => {
  jest.useFakeTimers();
  FakeSocket.reset();
});
afterEach(() => jest.useRealTimers());

function make(extra: Partial<ConstructorParameters<typeof LiveSocket>[0]> = {}) {
  const states: SocketState[] = [];
  const events: { topic: string; data: unknown }[] = [];
  const onOpen = jest.fn();
  const onRevoked = jest.fn();
  const s = new LiveSocket({
    url: 'ws://laptop:7420/ws?token=t',
    createSocket: createFakeSocket,
    onEvent: (e) => events.push({ topic: e.topic, data: e.data }),
    onState: (st) => states.push(st),
    onOpen,
    onRevoked,
    ...extra,
  });
  return { s, states, events, onOpen, onRevoked };
}

test('backoff: 1 s, 2 s, 4 s … capped at 30 s', () => {
  expect([0, 1, 2, 3, 4, 5, 6, 10].map((n) => backoffDelay(n))).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('connects to the URL, goes online on hello, forwards events', () => {
  const { s, states, events, onOpen } = make();
  s.start();
  expect(FakeSocket.last().url).toBe('ws://laptop:7420/ws?token=t');
  expect(states).toEqual(['connecting']);
  FakeSocket.last().open('1.2.3');
  expect(states).toEqual(['connecting', 'online']);
  expect(onOpen).toHaveBeenCalledWith({ reconnected: false, serverVersion: '1.2.3' });
  FakeSocket.last().receive({ type: 'event', topic: 'claude.session.status', data: { id: 's1', status: 'running' }, at: '2026-12-18T10:00:00Z' });
  FakeSocket.last().receive('not json');
  FakeSocket.last().receive({ type: 'event', data: {} });
  expect(events).toEqual([{ topic: 'claude.session.status', data: { id: 's1', status: 'running' } }]);
  s.stop();
});

test('heartbeat pings; a missing pong drops the link and reconnects', () => {
  const { s, states } = make({ heartbeatMs: 1000, pongTimeoutMs: 500 });
  s.start();
  const first = FakeSocket.last();
  first.open();
  jest.advanceTimersByTime(1000);
  expect(first.sent).toEqual(['{"type":"ping"}']);
  first.receive({ type: 'pong' });
  jest.advanceTimersByTime(1000);
  expect(first.sent).toHaveLength(2);
  jest.advanceTimersByTime(500); // no pong
  expect(first.closed).toMatchObject({ code: 4000 });
  expect(states.at(-1)).toBe('connecting');
  jest.advanceTimersByTime(1000); // first retry after 1 s
  expect(FakeSocket.all).toHaveLength(2);
  s.stop();
});

test('reconnects with exponential backoff, shows offline after repeated failures, and reports the reconnect', () => {
  const { s, states, onOpen } = make({ offlineAfter: 2 });
  s.start();
  FakeSocket.last().open();
  FakeSocket.last().drop();
  expect(states.at(-1)).toBe('connecting');
  jest.advanceTimersByTime(999);
  expect(FakeSocket.all).toHaveLength(1);
  jest.advanceTimersByTime(1);
  expect(FakeSocket.all).toHaveLength(2);
  FakeSocket.last().drop();
  expect(states.at(-1)).toBe('offline');
  jest.advanceTimersByTime(2000);
  expect(FakeSocket.all).toHaveLength(3);
  expect(states.at(-1)).toBe('offline'); // no flicker back to "connecting" while retrying
  FakeSocket.last().drop();
  jest.advanceTimersByTime(3999);
  expect(FakeSocket.all).toHaveLength(3);
  jest.advanceTimersByTime(1);
  FakeSocket.last().open();
  expect(states.at(-1)).toBe('online');
  expect(onOpen).toHaveBeenLastCalledWith({ reconnected: true, serverVersion: '0.1.0' });
  // backoff resets after a successful hello
  FakeSocket.last().drop();
  jest.advanceTimersByTime(1000);
  expect(FakeSocket.all).toHaveLength(5);
  s.stop();
});

test('a connect attempt without hello times out', () => {
  const { s } = make({ connectTimeoutMs: 3000 });
  s.start();
  jest.advanceTimersByTime(3000);
  expect(FakeSocket.all[0].closed).toBeTruthy();
  jest.advanceTimersByTime(1000);
  expect(FakeSocket.all).toHaveLength(2);
  s.stop();
});

test('close 4401 (device revoked) → onRevoked, never reconnects', () => {
  const { s, onRevoked } = make();
  s.start();
  FakeSocket.last().open();
  FakeSocket.last().drop(4401);
  expect(onRevoked).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(60_000);
  expect(FakeSocket.all).toHaveLength(1);
});

test('pause closes quietly without retry; resume reconnects immediately with fresh backoff', () => {
  const { s, states } = make();
  s.start();
  FakeSocket.last().open();
  s.pause();
  expect(FakeSocket.all[0].closed).toMatchObject({ code: 1000 });
  jest.advanceTimersByTime(60_000);
  expect(FakeSocket.all).toHaveLength(1);
  s.resume();
  expect(FakeSocket.all).toHaveLength(2);
  expect(states.at(-1)).toBe('connecting');
  FakeSocket.last().open();
  // resume while online only verifies the link with a ping
  s.resume();
  expect(FakeSocket.all).toHaveLength(2);
  expect(FakeSocket.last().sent).toContain('{"type":"ping"}');
  s.stop();
});

test('stop tears down and ignores late frames', () => {
  const { s, events } = make();
  s.start();
  const ws = FakeSocket.last();
  ws.open();
  s.stop();
  expect(ws.closed).toMatchObject({ code: 1000 });
  expect(ws.onmessage).toBeNull();
  jest.advanceTimersByTime(60_000);
  expect(FakeSocket.all).toHaveLength(1);
  expect(events).toEqual([]);
});

test('a throwing WebSocket constructor schedules a retry', () => {
  let n = 0;
  const { s } = make({
    createSocket: (url) => {
      n++;
      if (n === 1) throw new Error('bad url');
      return createFakeSocket(url);
    },
  });
  s.start();
  expect(FakeSocket.all).toHaveLength(0);
  jest.advanceTimersByTime(1000);
  expect(FakeSocket.all).toHaveLength(1);
  s.stop();
});

describe('event hub', () => {
  test('prefix matching like the server bus', () => {
    expect(topicMatches('claude', 'claude.session.status')).toBe(true);
    expect(topicMatches('claude', 'claude')).toBe(true);
    expect(topicMatches('claude', 'claudette.x')).toBe(false);
    expect(topicMatches('*', 'pc.status')).toBe(true);
  });

  test('publish reaches matching subscribers; unsubscribe; a throwing subscriber does not block others', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const hub = createEventHub();
    const a = jest.fn(() => {
      throw new Error('boom');
    });
    const b = jest.fn();
    const off = hub.subscribe('pc', b);
    hub.subscribe('pc.status', a);
    hub.publish({ topic: 'pc.status', data: 1, at: 'now' });
    expect(a).toHaveBeenCalled();
    expect(b).toHaveBeenCalledWith({ topic: 'pc.status', data: 1, at: 'now' });
    off();
    hub.publish({ topic: 'pc.status', data: 2, at: 'now' });
    expect(b).toHaveBeenCalledTimes(1);
    (console.warn as jest.Mock).mockRestore();
  });
});
