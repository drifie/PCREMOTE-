/**
 * Welcome → Pair → paired, through the real root layout and routes (expo-router test router).
 * The "PC" is a mocked fetch (no network); SecureStore is in memory; WebSocket is FakeSocket; Face ID not enrolled.
 */
import * as SecureStore from 'expo-secure-store';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Text } from 'react-native';
import RootLayout from '@/app/_layout';
import Index from '@/app/index';
import WebTabsLayout from '@/app/(tabs)/_layout.web';
import Welcome from '@/app/welcome';
import Pair from '@/app/pair';
import { FakeSocket, response } from '../test-fakes';
import { CODE_TTL_MS } from './logic';

jest.mock('expo-secure-store', () => {
  const mem = new Map<string, string>();
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 3,
    getItemAsync: jest.fn(async (k: string) => mem.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, v: string) => void mem.set(k, v)),
    deleteItemAsync: jest.fn(async (k: string) => void mem.delete(k)),
    __mem: mem,
  };
});
jest.mock('expo-splash-screen', () => ({ preventAutoHideAsync: jest.fn(() => Promise.resolve(true)), hideAsync: jest.fn(() => Promise.resolve()) }));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => false),
  supportedAuthenticationTypesAsync: jest.fn(async () => []),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
}));
jest.mock('expo-device', () => ({ deviceName: 'Owner’s iPhone', modelName: 'iPhone 16 Pro' }));

const mem = (SecureStore as unknown as { __mem: Map<string, string> }).__mem;
const HEALTH = { app: 'pc-remote', version: '0.1.0', hostname: 'LAPTOP', startedAt: '2026-12-18T06:00:00.000Z', tailscale: { ip: '100.101.102.103', dnsName: 'laptop.tail1234.ts.net' } };
const PAIRED = { token: 'new-token', device: { id: 'dev-9', name: 'Owner’s iPhone', pairedAt: '2026-12-18T09:00:00.000Z' } };

type Handler = (body: unknown) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: jest.Mock;
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
  mem.clear();
  FakeSocket.reset();
  routes = {
    'GET /api/health': () => response(200, HEALTH),
    'POST /api/pair': () => response(200, PAIRED),
  };
  fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const h = routes[`${init?.method ?? 'GET'} ${u.pathname}`];
    if (!h || u.host !== 'laptop.tail1234.ts.net:7420') throw new TypeError('Network request failed (test)');
    return h(init?.body ? JSON.parse(String(init.body)) : undefined);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  jest.restoreAllMocks();
});

const page = (label: string) =>
  function Page() {
    return <Text>{label}</Text>;
  };

/** How many times the Claude tab's screen has mounted (a second REPLACE to /claude would mount a new one). */
const claudeMounts = { count: 0 };
function ClaudePage() {
  useEffect(() => {
    claudeMounts.count += 1;
  }, []);
  return <Text>Claude screen</Text>;
}

async function open(url = '/') {
  claudeMounts.count = 0;
  await renderRouter(
    {
      _layout: RootLayout,
      index: Index,
      '(tabs)/_layout': WebTabsLayout,
      '(tabs)/claude/index': ClaudePage,
      '(tabs)/files/index': page('Files screen'),
      '(tabs)/media/index': page('Media screen'),
      '(tabs)/pc/index': page('PC screen'),
      welcome: Welcome,
      pair: Pair,
    },
    { initialUrl: url },
  );
}

async function findPc(address = 'laptop.tail1234.ts.net') {
  await open('/pair');
  await act(() => fireEvent.changeText(screen.getByTestId('address-input'), address));
  await act(() => fireEvent.press(screen.getByTestId('continue')));
  return screen.findByText('Enter pairing code');
}

const pairCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/pair'));

// expo-router prints its "`redirectTo` ... is a link" warning only once per layout and link for the whole module
// instance (GuardContext's warnedLinkRedirects), on the first render of the root layout in this file. So it is
// collected from before any render here, not from inside one test, and the check doesn't depend on test order.
// A plain wrapper, not jest.spyOn: afterEach's restoreAllMocks must not remove it.
const linkRedirectWarnings: string[] = [];
const originalWarn = console.warn;
beforeAll(() => {
  console.warn = (...args: unknown[]) => {
    if (/`redirectTo` .* is a link/.test(String(args[0]))) linkRedirectWarnings.push(String(args[0]));
    originalWarn(...args);
  };
});
afterAll(() => {
  console.warn = originalWarn;
});

describe('Welcome', () => {
  test('first run shows Welcome per the design; "Pair with your PC" opens pairing', async () => {
    await open('/');
    expect(await screen.findByText('Your PC,\nin your pocket.')).toBeTruthy();
    expect(screen.getByTestId('app-icon', { includeHiddenElements: true })).toBeTruthy();
    for (const t of ['Claude, anywhere', 'Files & media', 'Your PC at a glance']) expect(screen.getByLabelText(new RegExp(`^${t}\\.`))).toBeTruthy();
    expect(screen.getByText('Needs Tailscale on your PC and iPhone')).toBeTruthy();
    await act(() => fireEvent.press(screen.getByRole('button', { name: 'Pair with your PC' })));
    expect(await screen.findByText('Find your PC')).toBeTruthy();
    expect(screen).toHavePathname('/pair');
  });
});

describe('step 1 — PC address', () => {
  test('Continue is disabled until something is typed', async () => {
    await open('/pair');
    expect(await screen.findByText('Find your PC')).toBeTruthy();
    expect(screen.getByTestId('continue').props.accessibilityState).toMatchObject({ disabled: true });
  });

  test('not an address → inline error, nothing sent', async () => {
    await open('/pair');
    await screen.findByText('Find your PC');
    await act(() => fireEvent.changeText(screen.getByTestId('address-input'), 'lap top'));
    await act(() => fireEvent.press(screen.getByTestId('continue')));
    expect(screen.getByTestId('address-error')).toHaveTextContent('That doesn’t look like a PC name or IP address.');
    expect(fetchMock).not.toHaveBeenCalled();
    // typing again clears the error
    await act(() => fireEvent.changeText(screen.getByTestId('address-input'), 'laptop'));
    expect(screen.queryByTestId('address-error')).toBeNull();
  });

  test('unreachable PC → plain words about Tailscale, stays on step 1', async () => {
    await open('/pair');
    await screen.findByText('Find your PC');
    await act(() => fireEvent.changeText(screen.getByTestId('address-input'), 'desktop'));
    await act(() => fireEvent.press(screen.getByTestId('continue')));
    expect(await screen.findByTestId('address-error')).toHaveTextContent(/Can’t reach desktop\. .*Tailscale is connected/);
    expect(String(fetchMock.mock.calls[0][0])).toBe('http://desktop:7420/api/health');
    expect(screen.getByText('Find your PC')).toBeTruthy();
  });

  test('something else answers on that port → "isn’t running PC Remote"', async () => {
    routes['GET /api/health'] = () => response(200, '<html>router</html>');
    await findPc().catch(() => undefined);
    expect(await screen.findByTestId('address-error')).toHaveTextContent(/isn’t running PC Remote/);
  });

  test('found → step 2 with "Found LAPTOP on your Tailscale network"; health is called without a token', async () => {
    await findPc();
    expect(screen.getByTestId('found-badge')).toHaveTextContent('Found LAPTOP on your Tailscale network');
    expect(screen.getByText('npm run pair')).toBeTruthy();
    expect(screen.getByText('The code expires in 5 minutes.')).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://laptop.tail1234.ts.net:7420/api/health');
    expect((init as RequestInit).headers).not.toHaveProperty('Authorization');
  });
});

describe('step 2 — code', () => {
  test('six digits auto-submit, the PC is saved, and the app opens on Claude with nothing to swipe back to', async () => {
    await findPc();
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '4829'));
    expect(pairCalls()).toHaveLength(0);
    expect(screen.getByTestId('code-cell-3', { includeHiddenElements: true })).toHaveTextContent('9');
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '482913'));
    expect(await screen.findByText('Claude screen')).toBeTruthy();
    expect(screen).toHavePathname('/claude');
    expect(JSON.parse(String((pairCalls()[0][1] as RequestInit).body))).toEqual({ code: '482913', deviceName: 'Owner’s iPhone' });
    // the PC's Tailscale IP is kept as a fallback address (the typed MagicDNS name is the main one)
    expect(JSON.parse(mem.get('pcr.pc')!)).toEqual({ baseUrl: 'http://laptop.tail1234.ts.net:7420', token: 'new-token', deviceId: 'dev-9', pcName: 'LAPTOP', altUrls: ['http://100.101.102.103:7420'] });
    expect(router.canGoBack()).toBe(false);
    expect(FakeSocket.last().url).toBe('ws://laptop.tail1234.ts.net:7420/ws?token=new-token');
  });

  test('Welcome → Pair → paired: a clean hand-over to Claude (no unhandled navigation action, no link redirects)', async () => {
    const warn = jest.spyOn(console, 'warn');
    const error = jest.spyOn(console, 'error');
    await open('/welcome');
    await act(async () => fireEvent.press(await screen.findByTestId('pair-button')));
    await act(() => fireEvent.changeText(screen.getByTestId('address-input'), 'laptop.tail1234.ts.net'));
    await act(() => fireEvent.press(screen.getByTestId('continue')));
    await screen.findByText('Enter pairing code');
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '482913'));
    expect(await screen.findByText('Claude screen')).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(1000));
    expect(screen).toHavePathname('/claude');
    expect(router.canGoBack()).toBe(false); // Welcome and Pair are gone, nothing to swipe back to
    expect(claudeMounts.count).toBe(1); // one hand-over to Claude, not two REPLACEs each mounting it
    const logged = [...warn.mock.calls, ...error.mock.calls].map((c) => String(c[0]));
    expect(logged.filter((m) => /was not handled by any navigator|called during render/.test(m))).toEqual([]);
    // The guards' redirectTo are route names, not links (collected since the file's first render, see above).
    expect(linkRedirectWarnings).toEqual([]);
  });

  test('mock mode (Welcome/Pair stay open for screenshots): pairing still leaves them behind', async () => {
    process.env.EXPO_PUBLIC_MOCK = '1';
    const error = jest.spyOn(console, 'error');
    try {
      await open('/welcome');
      await act(async () => fireEvent.press(await screen.findByTestId('pair-button')));
      await act(() => fireEvent.changeText(screen.getByTestId('address-input'), 'laptop'));
      await act(() => fireEvent.press(screen.getByTestId('continue')));
      await screen.findByText('Enter pairing code');
      await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '482913'));
      expect(await screen.findByText('Claude screen')).toBeTruthy();
      expect(screen).toHavePathname('/claude');
      expect(router.canGoBack()).toBe(false);
      expect(claudeMounts.count).toBe(1);
      expect(error.mock.calls.map((c) => String(c[0])).filter((m) => /was not handled by any navigator/.test(m))).toEqual([]);
    } finally {
      delete process.env.EXPO_PUBLIC_MOCK;
    }
  });

  test('pasted "482 913" is cleaned up and submitted (no maxLength: iOS would cut it to "482 91" first)', async () => {
    await findPc();
    expect(screen.getByTestId('code-input').props.maxLength).toBeUndefined();
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '482 913'));
    expect(await screen.findByText('Claude screen')).toBeTruthy();
  });

  test('autofill/paste firing twice in one render sends ONE pair request', async () => {
    await findPc();
    const input = screen.getByTestId('code-input');
    await act(async () => {
      fireEvent.changeText(input, '482913');
      fireEvent.changeText(input, '482913');
    });
    expect(await screen.findByText('Claude screen')).toBeTruthy();
    expect(pairCalls()).toHaveLength(1);
  });

  test('VoiceOver finds one "Pairing code" control over the cells; the drawn cells are hidden from it', async () => {
    await findPc();
    expect(screen.getByLabelText('Pairing code')).toBe(screen.getByTestId('code-input'));
    expect(screen.getByTestId('code-cells', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(true);
    expect(screen.queryByTestId('code-cell-0')).toBeNull(); // hidden from accessibility queries
  });

  test('wrong code → cleared cells, message, and the next code can be typed', async () => {
    routes['POST /api/pair'] = () => response(401, { error: { code: 'invalid_code', message: 'Pairing code is wrong or expired' } });
    await findPc();
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '000000'));
    expect(await screen.findByTestId('code-error')).toHaveTextContent('That code is wrong or has expired. Check your PC, or run npm run pair for a new one.');
    expect(screen.getByTestId('code-input').props.value).toBe('');
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '1'));
    expect(screen.queryByTestId('code-error')).toBeNull();
    expect(screen.getByText('The code expires in 5 minutes.')).toBeTruthy();
  });

  test('wrong code after more than 5 minutes on the step → "expired" with what to do', async () => {
    routes['POST /api/pair'] = () => response(401, { error: { code: 'invalid_code', message: 'Pairing code is wrong or expired' } });
    await findPc();
    // renderRouter runs on Jest's modern fake timers, so the clock is moved with setSystemTime.
    jest.setSystemTime(Date.now() + CODE_TTL_MS + 1000);
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '482913'));
    expect(await screen.findByTestId('code-error')).toHaveTextContent('That code has expired. Run npm run pair on your PC for a new one.');
  });

  test('pairing_locked (429 + Retry-After) counts down, ignores typing, then accepts codes again', async () => {
    routes['POST /api/pair'] = () => response(429, { error: { code: 'pairing_locked', message: 'Too many wrong codes.' } }, '', { 'Retry-After': '2' });
    await findPc();
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '111111'));
    expect(await screen.findByTestId('code-error')).toHaveTextContent('Too many wrong codes. Try again in 0:02.');
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '22'));
    expect(screen.getByTestId('code-input').props.value).toBe('');
    // the lock burned the PC's code: ask for a new one rather than "expires in 5 minutes"
    await waitFor(() => expect(screen.getByTestId('code-hint')).toHaveTextContent('Run npm run pair on your PC for a new code.'), { timeout: 4000 });
    expect(screen.queryByText('The code expires in 5 minutes.')).toBeNull();
    routes['POST /api/pair'] = () => response(200, PAIRED);
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '482913'));
    expect(await screen.findByText('Claude screen')).toBeTruthy();
  });

  test('connection lost while pairing → digits kept, "Try again" resends them', async () => {
    routes['POST /api/pair'] = () => {
      throw new TypeError('Network request failed');
    };
    await findPc();
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '482913'));
    expect(await screen.findByTestId('code-error')).toHaveTextContent('Lost contact with LAPTOP. Check Tailscale and try again.');
    expect(screen.getByTestId('code-input').props.value).toBe('482913');
    routes['POST /api/pair'] = () => response(200, PAIRED);
    await act(() => fireEvent.press(screen.getByTestId('retry-pair')));
    expect(await screen.findByText('Claude screen')).toBeTruthy();
    expect(pairCalls()).toHaveLength(2);
  });

  test('a malformed pair answer is an error, nothing is saved', async () => {
    routes['POST /api/pair'] = () => response(200, { ok: true });
    await findPc();
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '482913'));
    expect(await screen.findByTestId('code-error')).toHaveTextContent('Something went wrong on LAPTOP. Try again.');
    expect(mem.has('pcr.pc')).toBe(false);
  });

  test('back: code step → address step (address kept) → Welcome', async () => {
    await open('/welcome');
    const pairButton = await screen.findByTestId('pair-button');
    await act(() => fireEvent.press(pairButton));
    const input = await screen.findByTestId('address-input');
    await act(() => fireEvent.changeText(input, 'laptop.tail1234.ts.net'));
    await act(() => fireEvent.press(screen.getByTestId('continue')));
    await screen.findByText('Enter pairing code');
    await act(() => fireEvent.press(screen.getByRole('button', { name: 'Change PC address' })));
    expect(screen.getByText('Find your PC')).toBeTruthy();
    expect(screen.getByTestId('address-input').props.value).toBe('laptop.tail1234.ts.net');
    await act(() => fireEvent.press(screen.getByRole('button', { name: 'Back' })));
    expect(await screen.findByText('Your PC,\nin your pocket.')).toBeTruthy();
    expect(screen).toHavePathname('/welcome');
  });

  test('outside mock mode, /pair?address=… is ignored — a link can’t point pairing at another server', async () => {
    await open('/pair?address=evil.example&code=12345');
    expect(await screen.findByText('Find your PC')).toBeTruthy();
    expect(screen.getByTestId('address-input').props.value).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

test('mock mode (screenshots): /pair?address=…&code=482 opens the code step pre-filled, never more than 5 digits', async () => {
  process.env.EXPO_PUBLIC_MOCK = '1';
  try {
    await open('/pair?address=laptop.tail1234.ts.net&code=482913');
    expect(await screen.findByText('Enter pairing code')).toBeTruthy();
    expect(screen.getByTestId('code-input').props.value).toBe('48291');
    expect(screen.getByTestId('found-badge')).toHaveTextContent('Found LAPTOP on your Tailscale network');
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    delete process.env.EXPO_PUBLIC_MOCK;
  }
});
