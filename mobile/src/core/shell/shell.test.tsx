/**
 * Navigation shell: the real root layout, index redirect and tab layouts under expo-router's test router.
 * Side effects mocked: SecureStore (PcStore), splash screen, WebSocket (FakeSocket), fetch (rejects — no network),
 * expo-local-authentication (no biometrics unless a test enrolls Face ID).
 */
import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SplashScreen from 'expo-splash-screen';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';
import RootLayout from '@/app/_layout';
import Index from '@/app/index';
import NativeTabsLayout from '@/app/(tabs)/_layout';
import WebTabsLayout from '@/app/(tabs)/_layout.web';
import { emitUnpaired } from '../api/unpaired';
import { FakeSocket } from '../test-fakes';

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

const mem = (SecureStore as unknown as { __mem: Map<string, string> }).__mem;
const PC = { baseUrl: 'http://laptop:7420', token: 'tok', deviceId: 'd1', pcName: 'LAPTOP' };
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
  mem.clear();
  (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(false);
  (LocalAuthentication.authenticateAsync as jest.Mock).mockClear();
  FakeSocket.reset();
  globalThis.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed (test)'))) as unknown as typeof fetch;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
});

const page = (label: string) =>
  function Page() {
    return <Text>{label}</Text>;
  };

function routes(tabsLayout: React.ComponentType = WebTabsLayout) {
  return {
    _layout: RootLayout,
    index: Index,
    '(tabs)/_layout': tabsLayout,
    '(tabs)/claude/index': page('Claude screen'),
    '(tabs)/files/index': page('Files screen'),
    '(tabs)/media/index': page('Media screen'),
    '(tabs)/pc/index': page('PC screen'),
    'session/[id]': page('Chat screen'),
    'new/index': page('New session sheet'),
    'settings/index': page('Settings sheet'),
    'media/[id]': page('Viewer'),
    'pc-screen': page('Screen peek'),
    welcome: page('Welcome screen'),
    pair: page('Pair screen'),
  };
}

test('not paired → Welcome; the splash hides once the saved PC is known', async () => {
  await renderRouter(routes(), { initialUrl: '/' });
  expect(await screen.findByText('Welcome screen')).toBeTruthy();
  expect(screen).toHavePathname('/welcome');
  expect(SplashScreen.hideAsync).toHaveBeenCalled();
  expect(FakeSocket.all).toHaveLength(0);
});

test('paired → Claude tab, and the live socket connects with the token', async () => {
  mem.set('pcr.pc', JSON.stringify(PC));
  await renderRouter(routes(), { initialUrl: '/' });
  expect(await screen.findByText('Claude screen')).toBeTruthy();
  expect(screen).toHavePathname('/claude');
  expect(FakeSocket.last().url).toBe('ws://laptop:7420/ws?token=tok');
});

test('web tab pill: four tabs, Claude selected, switching tabs', async () => {
  mem.set('pcr.pc', JSON.stringify(PC));
  await renderRouter(routes(), { initialUrl: '/claude' });
  await screen.findByText('Claude screen');
  for (const name of ['Claude', 'Files', 'Media', 'PC']) expect(screen.getByRole('tab', { name })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Claude' }).props.accessibilityState).toMatchObject({ selected: true });
  await fireEvent.press(screen.getByRole('tab', { name: 'Files' }));
  expect(await screen.findByText('Files screen')).toBeTruthy();
  expect(screen).toHavePathname('/files');
  expect(screen.getByRole('tab', { name: 'Files' }).props.accessibilityState).toMatchObject({ selected: true });
});

test('native tabs layout mounts the four tab routes (iOS NativeTabs)', async () => {
  mem.set('pcr.pc', JSON.stringify(PC));
  await renderRouter(routes(NativeTabsLayout), { initialUrl: '/pc' });
  expect(await screen.findByText('PC screen')).toBeTruthy();
  expect(screen).toHavePathname('/pc');
});

test('paired deep links open sheets and full-screen routes', async () => {
  mem.set('pcr.pc', JSON.stringify(PC));
  await renderRouter(routes(), { initialUrl: '/settings' });
  expect(await screen.findByText('Settings sheet')).toBeTruthy();
  expect(screen).toHavePathname('/settings');
});

test('not paired: app routes redirect to Welcome', async () => {
  await renderRouter(routes(), { initialUrl: '/session/abc' });
  expect(await screen.findByText('Welcome screen')).toBeTruthy();
  expect(screen).toHavePathname('/welcome');
});

test('paired: Welcome/Pair are closed and send you into the app', async () => {
  mem.set('pcr.pc', JSON.stringify(PC));
  await renderRouter(routes(), { initialUrl: '/pair' });
  expect(await screen.findByText('Claude screen')).toBeTruthy();
});

test('token revoked (401 anywhere) → back to Welcome and the saved PC is forgotten', async () => {
  mem.set('pcr.pc', JSON.stringify(PC));
  await renderRouter(routes(), { initialUrl: '/' });
  await screen.findByText('Claude screen');
  await act(async () => emitUnpaired());
  expect(await screen.findByText('Welcome screen')).toBeTruthy();
  expect(mem.has('pcr.pc')).toBe(false);
});

test('paired + Face ID enrolled: the lock covers the app on launch and asks for Face ID; unlocking reveals it', async () => {
  mem.set('pcr.pc', JSON.stringify(PC));
  (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(true);
  await renderRouter(routes(), { initialUrl: '/' });
  expect(await screen.findByTestId('lock-screen')).toBeTruthy();
  expect(screen.getByText('Unlock to control LAPTOP')).toBeTruthy();
  expect(LocalAuthentication.authenticateAsync).toHaveBeenCalledTimes(1);
  expect(SplashScreen.hideAsync).toHaveBeenCalled();
  (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValueOnce({ success: true });
  await act(() => fireEvent.press(screen.getByRole('button', { name: 'Unlock with Face ID' })));
  expect(screen.queryByTestId('lock-screen')).toBeNull();
  expect(screen.getByText('Claude screen')).toBeTruthy();
});

test('not paired: Welcome is never locked, even with Face ID enrolled', async () => {
  (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(true);
  await renderRouter(routes(), { initialUrl: '/' });
  expect(await screen.findByText('Welcome screen')).toBeTruthy();
  expect(screen.queryByTestId('lock-screen')).toBeNull();
  expect(LocalAuthentication.authenticateAsync).not.toHaveBeenCalled();
});
