import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react-native';
import { NavigationContext } from 'expo-router/react-navigation';
import { useState } from 'react';
import { AppState, Text, type AppStateStatus } from 'react-native';
import { ApiError, useApi } from '@/shared/api';
import { useBusEvent, useConnection } from '@/shared/events';
import { createMockClient } from '@/shared/mock';
import { ApiProvider } from '../api/ApiProvider';
import { PcSessionProvider } from '../api/session';
import type { PcRecord, PcStoreLike } from '../api/store';
import { onUnpaired } from '../api/unpaired';
import { coreMocks } from '../mocks';
import { FakeSocket, createFakeSocket } from '../test-fakes';
import { LiveTether } from '../ui/LiveTether';
import { ConnectionProvider } from './ConnectionProvider';
import { getMockEvents } from './mock-events';
import { useSetTetherDetail } from './tether';

const pc: PcRecord = { baseUrl: 'http://laptop.tail1234.ts.net:7420', token: 'tok 1', deviceId: 'dev-iphone', pcName: 'OLDNAME' };

let appStateHandler: ((s: AppStateStatus) => void) | null = null;
beforeEach(() => {
  FakeSocket.reset();
  appStateHandler = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
    appStateHandler = fn as (s: AppStateStatus) => void;
    return { remove: jest.fn() } as never;
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.EXPO_PUBLIC_MOCK;
});

function Probe() {
  const c = useConnection();
  const [last, setLast] = useState('none');
  useBusEvent('claude', (e) => setLast(`${e.topic}:${JSON.stringify(e.data)}`));
  return (
    <>
      <Text testID="conn">{`${c.state}|${c.pcName}|${c.detail ?? '-'}`}</Text>
      <Text testID="last">{last}</Text>
    </>
  );
}

let fetches = 0;
function Counter() {
  const api = useApi();
  const q = useQuery({
    queryKey: ['claude', 'sessions'],
    queryFn: () => {
      fetches++;
      return api.get<{ n: number }>('/api/claude/sessions');
    },
  });
  return <Text testID="count">{String(q.data?.n ?? '')}</Text>;
}

function Detail({ text }: { text: string | null }) {
  useSetTetherDetail(text);
  return null;
}

/** Probes of the PC's other addresses never touch the network: answered per URL by the test (default: nobody there). */
type ProbeAnswer = (baseUrl: string) => unknown;
const nobodyThere: ProbeAnswer = () => {
  throw new ApiError(0, 'network', 'unreachable');
};

async function renderConnection(
  children: React.ReactNode,
  opts: { mock?: boolean; handlers?: typeof coreMocks; pc?: PcRecord; probe?: ProbeAnswer; save?: jest.Mock } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const saved = opts.pc ?? pc;
  const store: PcStoreLike = { load: async () => saved, save: opts.save ?? (async () => undefined), clear: async () => undefined };
  const probe = opts.probe ?? nobodyThere;
  const createProbeClient = (baseUrl: string) => createMockClient({ 'GET /api/health': () => probe(baseUrl) });
  const handlers = { ...coreMocks, 'GET /api/claude/sessions': () => ({ n: fetches }), ...opts.handlers };
  const client = createMockClient(handlers);
  const t = await render(
    <QueryClientProvider client={qc}>
      <PcSessionProvider store={store} mock={opts.mock ?? false}>
        <ApiProvider client={client}>
          <ConnectionProvider socketOptions={{ createSocket: createFakeSocket, offlineAfter: 2, createProbeClient }}>{children}</ConnectionProvider>
        </ApiProvider>
      </PcSessionProvider>
    </QueryClientProvider>,
  );
  return { ...t, qc, client };
}

test('connects to /ws with the token, goes online, PC name comes from /api/core/info', async () => {
  const t = await renderConnection(<Probe />);
  await t.findByText('connecting|LAPTOP|-');
  expect(FakeSocket.last().url).toBe('ws://laptop.tail1234.ts.net:7420/ws?token=tok%201');
  await act(async () => FakeSocket.last().open());
  await t.findByText('online|LAPTOP|-');
});

test('live events reach useBusEvent subscribers by prefix', async () => {
  const t = await renderConnection(<Probe />);
  await act(async () => FakeSocket.last().open());
  await act(async () => FakeSocket.last().receive({ type: 'event', topic: 'pc.status', data: {}, at: 'x' }));
  expect(t.getByTestId('last').props.children).toBe('none');
  await act(async () => FakeSocket.last().receive({ type: 'event', topic: 'claude.session.status', data: { id: 's1' }, at: 'x' }));
  expect(t.getByTestId('last').props.children).toBe('claude.session.status:{"id":"s1"}');
});

test('after a reconnect every query is refetched', async () => {
  fetches = 0;
  jest.useFakeTimers();
  const t = await renderConnection(
    <>
      <Probe />
      <Counter />
    </>,
  );
  await act(async () => FakeSocket.last().open());
  await t.findByText('1');
  await act(async () => FakeSocket.last().drop());
  expect(t.getByTestId('conn').props.children).toMatch(/^connecting/);
  await act(async () => jest.advanceTimersByTime(1000));
  await act(async () => FakeSocket.last().open());
  await t.findByText('2');
  jest.useRealTimers();
});

test('first connect refetches only what failed while the PC was unreachable', async () => {
  let failing = true;
  let calls = 0;
  function Flaky() {
    const api = useApi();
    const q = useQuery({ queryKey: ['pc', 'status'], queryFn: () => api.get<{ ok: boolean }>('/api/pc/status') });
    return <Text testID="flaky">{q.status}</Text>;
  }
  const t = await renderConnection(
    <>
      <Flaky />
      <Counter />
    </>,
    {
      handlers: {
        ...coreMocks,
        'GET /api/pc/status': () => {
          calls++;
          if (failing) throw new Error('offline');
          return { ok: true };
        },
      },
    },
  );
  await t.findByText('error');
  const sessionsBefore = fetches;
  failing = false;
  await act(async () => FakeSocket.last().open());
  await t.findByText('success');
  expect(calls).toBe(2);
  expect(fetches).toBe(sessionsBefore);
});

test('offline → the tether says Offline and the token is checked once (/api/core/me)', async () => {
  jest.useFakeTimers();
  const me = jest.fn(() => ({ device: { id: 'dev-iphone' } }));
  const t = await renderConnection(<Probe />, { handlers: { ...coreMocks, 'GET /api/core/me': me } });
  await act(async () => FakeSocket.last().drop());
  await act(async () => jest.advanceTimersByTime(1000));
  await act(async () => FakeSocket.last().drop());
  expect(t.getByTestId('conn').props.children).toMatch(/^offline\|/);
  expect(me).toHaveBeenCalledTimes(1);
  await act(async () => jest.advanceTimersByTime(2000));
  await act(async () => FakeSocket.last().drop());
  expect(me).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
});

describe('the PC moved (its saved address stopped answering)', () => {
  const health = (hostname: string) => ({ app: 'pc-remote', version: '0.1.0', hostname, startedAt: 'x', tailscale: null });

  test('its other addresses from /api/core/info are saved as fallbacks (not loopback, not the current one)', async () => {
    const save = jest.fn(async () => undefined);
    const t = await renderConnection(<Probe />, { save });
    await t.findByText('connecting|LAPTOP|-');
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: pc.baseUrl, token: pc.token, altUrls: ['http://100.101.102.103:7420'] })));
  });

  test('offline → the MagicDNS name answers as the same PC → the app switches to it (socket + saved address)', async () => {
    jest.useFakeTimers();
    const save = jest.fn(async () => undefined);
    const typedIp: PcRecord = { ...pc, baseUrl: 'http://100.64.0.9:7420', pcName: 'LAPTOP', altUrls: ['http://laptop.tail1234.ts.net:7420'] };
    const asked: string[] = [];
    const probe: ProbeAnswer = (url) => {
      asked.push(url);
      return health('LAPTOP');
    };
    // the PC answers nothing on the old IP (its /api/core/info never comes back)
    const t = await renderConnection(<Probe />, { pc: typedIp, save, probe, handlers: { ...coreMocks, 'GET /api/core/info': () => new Promise(() => undefined) } });
    expect(FakeSocket.last().url).toBe('ws://100.64.0.9:7420/ws?token=tok%201');
    await act(async () => FakeSocket.last().drop());
    await act(async () => jest.advanceTimersByTime(1000));
    // offline (2nd failure) → probe → switch, all within the same tick
    await act(async () => FakeSocket.last().drop());
    await act(async () => undefined);
    expect(asked).toEqual(['http://laptop.tail1234.ts.net:7420']);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: 'http://laptop.tail1234.ts.net:7420', altUrls: ['http://100.64.0.9:7420'] }));
    expect(FakeSocket.last().url).toBe('ws://laptop.tail1234.ts.net:7420/ws?token=tok%201');
    await act(async () => FakeSocket.last().open());
    expect(t.getByTestId('conn').props.children).toMatch(/^online\|/);
    jest.useRealTimers();
  });

  test('another PC answering on that address (different hostname) is never switched to', async () => {
    jest.useFakeTimers();
    const save = jest.fn(async () => undefined);
    const typedIp: PcRecord = { ...pc, baseUrl: 'http://100.64.0.9:7420', pcName: 'LAPTOP', altUrls: ['http://desktop.tail1234.ts.net:7420'] };
    await renderConnection(<Probe />, { pc: typedIp, save, probe: () => health('DESKTOP'), handlers: { ...coreMocks, 'GET /api/core/info': () => new Promise(() => undefined) } });
    await act(async () => FakeSocket.last().drop());
    await act(async () => jest.advanceTimersByTime(1000));
    await act(async () => FakeSocket.last().drop());
    await act(async () => undefined);
    expect(save).not.toHaveBeenCalled();
    expect(FakeSocket.last().url).toBe('ws://100.64.0.9:7420/ws?token=tok%201');
    jest.useRealTimers();
  });

  test('core.network.changed updates the saved fallbacks', async () => {
    const save = jest.fn(async () => undefined);
    await renderConnection(<Probe />, { save, handlers: { ...coreMocks, 'GET /api/core/info': () => new Promise(() => undefined) } });
    await act(async () => FakeSocket.last().open());
    await act(async () =>
      FakeSocket.last().receive({
        type: 'event',
        topic: 'core.network.changed',
        data: { addresses: [{ kind: 'tailscale_dns', url: 'http://laptop.tail1234.ts.net:7420' }, { kind: 'tailscale_ip', url: 'http://100.70.1.2:7420' }, { kind: 'loopback', url: 'http://127.0.0.1:7420' }] },
        at: 'x',
      }),
    );
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: pc.baseUrl, altUrls: ['http://100.70.1.2:7420'] }));
  });
});

test('device revoked (close 4401) → unpaired', async () => {
  const heard = jest.fn();
  const off = onUnpaired(heard);
  const t = await renderConnection(<Probe />);
  await act(async () => FakeSocket.last().open());
  await act(async () => FakeSocket.last().drop(4401));
  expect(heard).toHaveBeenCalledWith('tok 1');
  await t.findByText(/^unpaired\|/);
  off();
});

test('background pauses the socket, foreground reconnects at once', async () => {
  const t = await renderConnection(<Probe />);
  await act(async () => FakeSocket.last().open());
  await act(async () => appStateHandler?.('background'));
  expect(FakeSocket.all[0].closed).toMatchObject({ code: 1000 });
  await act(async () => appStateHandler?.('active'));
  expect(FakeSocket.all).toHaveLength(2);
  await act(async () => FakeSocket.last().open());
  await t.findByText(/^online\|/);
});

test('useSetTetherDetail puts the focused screen’s text in the pill and clears it on unmount', async () => {
  function Screen({ show, text }: { show: boolean; text: string | null }) {
    return (
      <>
        <Probe />
        <LiveTether />
        {show ? <Detail text={text} /> : null}
      </>
    );
  }
  const t = await renderConnection(<Screen show text="1 running" />);
  await act(async () => FakeSocket.last().open());
  await t.findByText('online|LAPTOP|1 running');
  expect(t.getByTestId('live-tether').props.accessibilityLabel).toBe('LAPTOP, online, 1 running');
  await t.rerender(
    <QueryClientProvider client={t.qc}>
      <PcSessionProvider store={{ load: async () => pc, save: async () => undefined, clear: async () => undefined }} mock={false}>
        <ApiProvider client={t.client}>
          <ConnectionProvider socketOptions={{ createSocket: createFakeSocket }}>
            <Screen show={false} text={null} />
          </ConnectionProvider>
        </ApiProvider>
      </PcSessionProvider>
    </QueryClientProvider>,
  );
  await t.findByText(/\|-$/);
});

test('useSetTetherDetail follows navigator focus: only the focused screen’s text shows, swapped on focus/blur', async () => {
  /** A screen's navigation object: focus is read in effects and followed through focus/blur events. */
  function fakeNav(initiallyFocused: boolean) {
    const s = { focused: initiallyFocused, listeners: { focus: new Set<() => void>(), blur: new Set<() => void>() } };
    const nav = {
      isFocused: jest.fn(() => s.focused),
      addListener: (type: 'focus' | 'blur', fn: () => void) => {
        s.listeners[type].add(fn);
        return () => s.listeners[type].delete(fn);
      },
    };
    const emit = (type: 'focus' | 'blur') => {
      s.focused = type === 'focus';
      for (const fn of s.listeners[type]) fn();
    };
    return { nav, emit, listeners: s.listeners };
  }
  const a = fakeNav(true);
  const b = fakeNav(false);
  const t = await renderConnection(
    <>
      <Probe />
      <NavigationContext.Provider value={a.nav as never}>
        <Detail text="1 running" />
      </NavigationContext.Provider>
      <NavigationContext.Provider value={b.nav as never}>
        <Detail text="up 3h 12m" />
      </NavigationContext.Provider>
    </>,
  );
  await act(async () => FakeSocket.last().open());
  await t.findByText('online|LAPTOP|1 running');
  // Switch screens: A loses focus, B gains it.
  await act(async () => {
    a.emit('blur');
    b.emit('focus');
  });
  expect(t.getByTestId('conn').props.children).toBe('online|LAPTOP|up 3h 12m');
  // The focus event can also come first: A's late blur must not wipe B's text.
  await act(async () => {
    a.emit('focus');
    b.emit('blur');
    a.emit('blur');
  });
  expect(t.getByTestId('conn').props.children).toBe('online|LAPTOP|-');
  await act(async () => {
    b.emit('focus');
    a.emit('blur');
  });
  expect(t.getByTestId('conn').props.children).toBe('online|LAPTOP|up 3h 12m');
  // Unmount removes the listeners.
  await t.unmount();
  expect(a.listeners.focus.size + a.listeners.blur.size + b.listeners.focus.size + b.listeners.blur.size).toBe(0);
});

test('mock mode: always online as LAPTOP, no socket, events from the mock source', async () => {
  process.env.EXPO_PUBLIC_MOCK = '1';
  const t = await renderConnection(<Probe />, { mock: true });
  await t.findByText('online|LAPTOP|-');
  expect(FakeSocket.all).toHaveLength(0);
  await act(async () => getMockEvents().emit('claude.message', { text: 'hi' }));
  expect(t.getByTestId('last').props.children).toBe('claude.message:{"text":"hi"}');
});
