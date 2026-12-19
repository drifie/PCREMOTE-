/**
 * Notification deep links end to end: the real +native-intent hook queues the link, the real root layout
 * (PcSession, Face ID lock, DeepLinkGate) opens it under expo-router's test router.
 * Mocked: SecureStore (PcStore), splash screen, LocalAuthentication, WebSocket (FakeSocket), fetch (rejects; the
 * pairing test answers /api/health and /api/pair like the PC).
 */
import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';
import { act, fireEvent, renderRouter, screen, type RenderRouterResult } from 'expo-router/testing-library';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { Text } from 'react-native';
import RootLayout from '@/app/_layout';
import Index from '@/app/index';
import Pair from '@/app/pair';
import WebTabsLayout from '@/app/(tabs)/_layout.web';
import * as NativeIntent from '@/app/+native-intent';
import { FakeSocket, response } from '../test-fakes';
import { toast } from '../ui/Toast';
import { SECOND_STEP_TTL_MS } from './DeepLinkGate';
import { DUPLICATE_WINDOW_MS, resetLinksForTests } from './pending';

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
  supportedAuthenticationTypesAsync: jest.fn(async () => [2]),
  authenticateAsync: jest.fn(async () => ({ success: false, error: 'user_cancel' })),
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
}));
jest.mock('expo-device', () => ({ deviceName: 'Owner’s iPhone', modelName: 'iPhone 16 Pro' }));

const mem = (SecureStore as unknown as { __mem: Map<string, string> }).__mem;
const PC = { baseUrl: 'http://laptop:7420', token: 'tok', deviceId: 'd1', pcName: 'LAPTOP' };
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const { redirectSystemPath } = NativeIntent;

beforeEach(() => {
  mem.clear();
  resetLinksForTests(() => Date.now()); // looked up per call: renderRouter's fake clock (setSystemTime) applies
  toast.dismiss();
  (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(false);
  (LocalAuthentication.authenticateAsync as jest.Mock).mockReset().mockResolvedValue({ success: false, error: 'user_cancel' });
  FakeSocket.reset();
  globalThis.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed (test)'))) as unknown as typeof fetch;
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
/** Each tab has its own stack in the app (src/app/(tabs)/<tab>/_layout.tsx). */
const TabStack = () => <Stack screenOptions={{ headerShown: false }} />;

function Chat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Text>Chat {id}</Text>;
}
function Files() {
  const { path } = useLocalSearchParams<{ path?: string }>();
  return <Text>{path ? `Folder ${path}` : 'This PC'}</Text>;
}

/** The Files tab's stack as [This PC | Folder … | File …] (folders are the same route with another ?path=). */
function filesStack(): string[] {
  type S = { index?: number; routes: { name: string; params?: { path?: string }; state?: S }[] };
  const state = (screen as unknown as RenderRouterResult).getRouterState() as unknown as S;
  const root = state.routes.find((r) => r.name === '__root')?.state ?? state;
  const tabs = root.routes.find((r) => r.name === '(tabs)')?.state;
  const files = tabs?.routes.find((r) => r.name === 'files')?.state;
  return (files?.routes ?? []).map((r) => (r.name === 'file' ? `File ${r.params?.path}` : r.params?.path ? `Folder ${r.params.path}` : 'This PC'));
}

const routes = () => ({
  _layout: RootLayout,
  index: Index,
  '+native-intent': NativeIntent,
  '(tabs)/_layout': WebTabsLayout,
  '(tabs)/claude/_layout': TabStack,
  '(tabs)/files/_layout': TabStack,
  '(tabs)/media/_layout': TabStack,
  '(tabs)/pc/_layout': TabStack,
  '(tabs)/claude/index': page('Sessions'),
  '(tabs)/files/index': Files,
  '(tabs)/files/file': page('File details'),
  '(tabs)/media/index': page('Media'),
  '(tabs)/pc/index': page('PC dashboard'),
  'session/[id]': Chat,
  'new/index': page('New session sheet'),
  'settings/index': page('Settings sheet'),
  'media/[id]': page('Viewer'),
  'pc-screen': page('Screen peek'),
  welcome: page('Welcome screen'),
  pair: Pair,
});

/** A cold start from a notification tap: the OS launch URL goes through the hook first. */
async function launchWith(url: string) {
  expect(redirectSystemPath({ path: url, initial: true })).toBe('/');
  await renderRouter(routes(), { initialUrl: '/' });
}

/** A tap while the app is running. */
async function tap(url: string) {
  let result: string | null = 'unset';
  await act(async () => {
    result = redirectSystemPath({ path: url, initial: false });
  });
  expect(result).toBeNull();
}

describe('cold start from a notification', () => {
  beforeEach(() => mem.set('pcr.pc', JSON.stringify(PC)));

  test('pcremote://claude/session/<id> opens the chat on top of Sessions', async () => {
    await launchWith('pcremote://claude/session/s1');
    expect(await screen.findByText('Chat s1')).toBeTruthy();
    expect(screen).toHavePathname('/session/s1');
    await act(async () => router.back());
    expect(await screen.findByText('Sessions')).toBeTruthy();
    expect(screen).toHavePathname('/claude');
  });

  test('pcremote://pc opens the PC tab', async () => {
    await launchWith('pcremote://pc');
    expect(await screen.findByText('PC dashboard')).toBeTruthy();
    expect(screen).toHavePathname('/pc');
  });

  test('pcremote://files?path=… opens that folder on top of This PC', async () => {
    await launchWith('pcremote://files?path=D%3A%5CProjects%5Cinvoice-tool');
    expect(await screen.findByText('Folder D:\\Projects\\invoice-tool')).toBeTruthy();
    expect(screen).toHavePathname('/files');
    expect(screen).toHaveSearchParams({ path: 'D:\\Projects\\invoice-tool' });
    await act(async () => router.back());
    expect(await screen.findByText('This PC')).toBeTruthy();
  });

  test('pcremote://claude opens Sessions', async () => {
    await launchWith('pcremote://claude');
    expect(await screen.findByText('Sessions')).toBeTruthy();
    expect(screen).toHavePathname('/claude');
  });

  test('a malicious link opens nothing and says so', async () => {
    await launchWith('pcremote://claude/session/..%2F..%2Fsettings');
    expect(await screen.findByText('Sessions')).toBeTruthy();
    expect(await screen.findByText('Can’t open that link')).toBeTruthy();
    expect(screen).toHavePathname('/claude');
  });
});

describe('links wait for Face ID', () => {
  beforeEach(() => {
    mem.set('pcr.pc', JSON.stringify(PC));
    (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(true);
  });

  test('locked on launch: the chat opens only after unlocking', async () => {
    await launchWith('pcremote://claude/session/s9');
    expect(await screen.findByTestId('lock-screen')).toBeTruthy();
    expect(screen).toHavePathname('/claude');
    expect(screen.queryByText('Chat s9')).toBeNull();
    (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValueOnce({ success: true });
    await act(() => fireEvent.press(screen.getByRole('button', { name: 'Unlock with Face ID' })));
    expect(await screen.findByText('Chat s9')).toBeTruthy();
    expect(screen).toHavePathname('/session/s9');
  });

  test('Face ID cancelled: the link keeps waiting', async () => {
    await launchWith('pcremote://pc');
    expect(await screen.findByTestId('lock-screen')).toBeTruthy();
    await act(() => fireEvent.press(screen.getByRole('button', { name: 'Unlock with Face ID' })));
    expect(screen.getByTestId('lock-screen')).toBeTruthy();
    expect(screen).toHavePathname('/claude');
  });
});

describe('links wait for pairing', () => {
  const HEALTH = { app: 'pc-remote', version: '0.1.0', hostname: 'LAPTOP', startedAt: '2026-12-18T06:00:00.000Z', tailscale: { ip: '100.101.102.103', dnsName: 'laptop.tail1234.ts.net' } };
  const PAIRED = { token: 'new-token', device: { id: 'dev-9', name: 'Owner’s iPhone', pairedAt: '2026-12-18T09:00:00.000Z' } };
  beforeEach(() => {
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(url);
      if (pathname === '/api/health') return response(200, HEALTH);
      if (pathname === '/api/pair' && init?.method === 'POST') return response(200, PAIRED);
      throw new TypeError('Network request failed (test)');
    }) as unknown as typeof fetch;
  });

  test('not paired: Welcome first; the real pairing screen’s own navigation keeps the chat that opens after it', async () => {
    await launchWith('pcremote://claude/session/s3');
    expect(await screen.findByText('Welcome screen')).toBeTruthy();
    await act(async () => router.push('/pair'));
    await act(async () => fireEvent.changeText(await screen.findByTestId('address-input'), 'laptop.tail1234.ts.net'));
    await act(() => fireEvent.press(screen.getByTestId('continue')));
    expect(await screen.findByText('Enter pairing code')).toBeTruthy();
    expect(screen.queryByText('Chat s3')).toBeNull();
    // Six digits: PairScreen signs in, dismissAll()s and replace('/claude')s — the gate opens the chat after that.
    await act(() => fireEvent.changeText(screen.getByTestId('code-input'), '482913'));
    expect(await screen.findByText('Chat s3')).toBeTruthy();
    expect(screen).toHavePathname('/session/s3');
    expect(screen.queryByTestId('pair-screen')).toBeNull();
    await act(async () => router.back());
    expect(await screen.findByText('Sessions')).toBeTruthy();
    expect(screen).toHavePathname('/claude');
    expect(router.canGoBack()).toBe(false); // nothing behind Sessions (no Welcome / Pair to swipe back to)
  });

  test('a refused link shows its notice on Welcome right away — not minutes later after pairing', async () => {
    await launchWith('pcremote://claude/session/..%2F..%2Fsettings');
    expect(await screen.findByText('Welcome screen')).toBeTruthy();
    expect(await screen.findByText('Can’t open that link')).toBeTruthy();
    expect(screen).toHavePathname('/welcome');
  });
});

describe('taps while the app is open', () => {
  beforeEach(() => mem.set('pcr.pc', JSON.stringify(PC)));

  test('from an open sheet: the sheet closes and the chat opens over Sessions', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.push('/settings'));
    expect(await screen.findByText('Settings sheet')).toBeTruthy();
    await tap('pcremote://claude/session/s2');
    expect(await screen.findByText('Chat s2')).toBeTruthy();
    expect(screen).toHavePathname('/session/s2');
    await act(async () => router.back());
    expect(await screen.findByText('Sessions')).toBeTruthy();
    expect(screen.queryByText('Settings sheet')).toBeNull();
  });

  test('from one chat to another: replaces the chat instead of stacking chats', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.push('/session/s1'));
    expect(await screen.findByText('Chat s1')).toBeTruthy();
    await tap('pcremote://claude/session/s2');
    expect(await screen.findByText('Chat s2')).toBeTruthy();
    await act(async () => router.back());
    expect(await screen.findByText('Sessions')).toBeTruthy();
    expect(screen).toHavePathname('/claude');
  });

  test('from a full-screen viewer to the PC tab', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.push('/media/m1'));
    expect(await screen.findByText('Viewer')).toBeTruthy();
    await tap('pcremote://pc');
    expect(await screen.findByText('PC dashboard')).toBeTruthy();
    expect(screen).toHavePathname('/pc');
  });

  test('a folder link from another tab', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await tap('pcremote://files?path=C%3A%5CUsers%5Cme%5CDownloads');
    expect(await screen.findByText('Folder C:\\Users\\me\\Downloads')).toBeTruthy();
    expect(screen).toHaveSearchParams({ path: 'C:\\Users\\me\\Downloads' });
    await act(async () => router.back());
    expect(await screen.findByText('This PC')).toBeTruthy();
  });

  test('a folder link while deep in another folder: Back leads to This PC, not the old folder', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.navigate('/files'));
    await screen.findByText('This PC');
    await act(async () => router.push({ pathname: '/files', params: { path: 'C:\\Users' } }));
    expect(await screen.findByText('Folder C:\\Users')).toBeTruthy();
    await tap('pcremote://files?path=D%3A%5CProjects');
    expect(await screen.findByText('Folder D:\\Projects')).toBeTruthy();
    expect(screen).toHaveSearchParams({ path: 'D:\\Projects' });
    expect(filesStack()).toEqual(['This PC', 'Folder D:\\Projects']); // no old folder, no second This PC
    await act(async () => router.back());
    expect(await screen.findByText('This PC')).toBeTruthy();
    expect(screen.queryByText('Folder C:\\Users')).toBeNull();
  });

  test('a folder link from a file’s details: Back leads to This PC', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.navigate('/files'));
    await screen.findByText('This PC');
    await act(async () => router.push({ pathname: '/files', params: { path: 'C:\\Users' } }));
    await act(async () => router.push({ pathname: '/files/file', params: { path: 'C:\\Users\\a.txt' } }));
    expect(await screen.findByText('File details')).toBeTruthy();
    await tap('pcremote://files?path=D%3A%5CProjects');
    expect(await screen.findByText('Folder D:\\Projects')).toBeTruthy();
    expect(filesStack()).toEqual(['This PC', 'Folder D:\\Projects']);
  });

  test('a folder link while the Files tab, left deep in a folder, is behind another tab', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.navigate('/files'));
    await act(async () => router.push({ pathname: '/files', params: { path: 'C:\\Users' } }));
    expect(await screen.findByText('Folder C:\\Users')).toBeTruthy();
    await act(async () => router.navigate('/pc'));
    expect(await screen.findByText('PC dashboard')).toBeTruthy();
    await tap('pcremote://files?path=D%3A%5CProjects');
    expect(await screen.findByText('Folder D:\\Projects')).toBeTruthy();
    expect(filesStack()).toEqual(['This PC', 'Folder D:\\Projects']);
  });

  test('pcremote://files from inside a folder or a file’s details: back to This PC', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.navigate('/files'));
    await screen.findByText('This PC');
    await act(async () => router.push({ pathname: '/files', params: { path: 'C:\\Users' } }));
    expect(await screen.findByText('Folder C:\\Users')).toBeTruthy();
    await tap('pcremote://files');
    expect(await screen.findByText('This PC')).toBeTruthy();
    expect(screen.queryByText('Folder C:\\Users')).toBeNull();
    expect(filesStack()).toEqual(['This PC']);

    await act(async () => router.push({ pathname: '/files', params: { path: 'C:\\Users' } }));
    await act(async () => router.push({ pathname: '/files/file', params: { path: 'C:\\Users\\a.txt' } }));
    expect(await screen.findByText('File details')).toBeTruthy();
    jest.setSystemTime(Date.now() + DUPLICATE_WINDOW_MS); // a second tap, not the same tap delivered twice
    await tap('pcremote://files');
    expect(await screen.findByText('This PC')).toBeTruthy();
    expect(filesStack()).toEqual(['This PC']);
  });

  test('pcremote://files from another tab while Files was left in a folder: This PC', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.navigate('/files'));
    await act(async () => router.push({ pathname: '/files', params: { path: 'C:\\Users' } }));
    expect(await screen.findByText('Folder C:\\Users')).toBeTruthy();
    await act(async () => router.navigate('/claude'));
    await act(async () => router.push('/session/s1'));
    expect(await screen.findByText('Chat s1')).toBeTruthy();
    await tap('pcremote://files');
    expect(await screen.findByText('This PC')).toBeTruthy();
    expect(screen).toHavePathname('/files');
    expect(filesStack()).toEqual(['This PC']);
  });

  test('a folder link whose first step never moves the screen does not block later links', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    // As if the tab switch were swallowed (e.g. by native tabs): the gate waits on /claude for step 2.
    jest.spyOn(router, 'dismissTo').mockImplementationOnce(() => undefined);
    await tap('pcremote://files?path=D%3A%5CProjects');
    expect(screen).toHavePathname('/claude');
    await tap('pcremote://pc');
    expect(await screen.findByText('PC dashboard')).toBeTruthy();
    expect(screen).toHavePathname('/pc');
  });

  test('a stuck folder link expires: opening Files by hand later shows This PC, not that folder', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    jest.spyOn(router, 'dismissTo').mockImplementationOnce(() => undefined);
    await tap('pcremote://files?path=D%3A%5CProjects');
    expect(screen).toHavePathname('/claude');
    jest.setSystemTime(Date.now() + SECOND_STEP_TTL_MS + 1);
    await act(async () => router.navigate('/files'));
    expect(await screen.findByText('This PC')).toBeTruthy();
    expect(screen.queryByText('Folder D:\\Projects')).toBeNull();
    expect(filesStack()).toEqual(['This PC']);
  });

  test('two taps in a row: the newest one wins', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => {
      redirectSystemPath({ path: 'pcremote://files?path=D%3A%5CProjects', initial: false });
      redirectSystemPath({ path: 'pcremote://pc', initial: false });
    });
    expect(await screen.findByText('PC dashboard')).toBeTruthy();
    expect(screen).toHavePathname('/pc');
  });

  test('the chat already showing: nothing moves', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.push('/session/s1'));
    await screen.findByText('Chat s1');
    await tap('pcremote://claude/session/s1');
    await act(async () => router.back());
    expect(await screen.findByText('Sessions')).toBeTruthy();
  });

  test('unknown links leave the app where it is', async () => {
    await renderRouter(routes(), { initialUrl: '/' });
    await screen.findByText('Sessions');
    await act(async () => router.push('/pc'));
    await screen.findByText('PC dashboard');
    await tap('pcremote://settings/devices');
    expect(await screen.findByText('Can’t open that link')).toBeTruthy();
    expect(screen).toHavePathname('/pc');
    await tap('https://example.com/claude/session/x');
    expect(screen).toHavePathname('/pc');
  });
});
