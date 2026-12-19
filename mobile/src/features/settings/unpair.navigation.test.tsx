/**
 * "Unpair this phone" through the real root layout (expo-router test router): signing out lets the root stack's
 * pairing guard swap the open screens for Welcome. Nothing else navigates, so Welcome opens exactly once.
 * The "PC" is a mocked fetch (no network); SecureStore is in memory; WebSocket is FakeSocket; Face ID not enrolled.
 */
import * as SecureStore from 'expo-secure-store';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { useEffect } from 'react';
import { Pressable, Text } from 'react-native';
import RootLayout from '@/app/_layout';
import Index from '@/app/index';
import WebTabsLayout from '@/app/(tabs)/_layout.web';
import { FakeSocket, response } from '@/core/test-fakes';
import { spyAlert } from './test-helpers';
import { useUnpair } from './useUnpair';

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
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));

const mem = (SecureStore as unknown as { __mem: Map<string, string> }).__mem;
const PC = { baseUrl: 'http://laptop:7420', token: 'tok', deviceId: 'd1', pcName: 'LAPTOP' };
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
let fetchMock: jest.Mock;

beforeEach(() => {
  mem.clear();
  FakeSocket.reset();
  fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if ((init?.method ?? 'GET') === 'DELETE' && u.pathname === '/api/settings/devices/d1') return response(200, { id: 'd1', revoked: true, wasCurrent: true });
    throw new TypeError('Network request failed (test)');
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  jest.restoreAllMocks();
});

/** How many times Welcome has mounted (a second navigation to it would mount a new one). */
const welcomeMounts = { count: 0 };
function WelcomePage() {
  useEffect(() => {
    welcomeMounts.count += 1;
  }, []);
  return <Text>Welcome screen</Text>;
}

/** Stands in for the Settings sheet: just its "Unpair this phone" row, wired to the real hook. */
function SettingsPage() {
  const unpair = useUnpair();
  return (
    <Pressable testID="row-unpair" onPress={unpair.start}>
      <Text>Unpair this phone</Text>
    </Pressable>
  );
}

const page = (label: string) =>
  function Page() {
    return <Text>{label}</Text>;
  };

test('unpairing from the Settings sheet forgets the PC and opens Welcome once', async () => {
  welcomeMounts.count = 0;
  mem.set('pcr.pc', JSON.stringify(PC));
  const alert = spyAlert();
  await renderRouter(
    {
      _layout: RootLayout,
      index: Index,
      '(tabs)/_layout': WebTabsLayout,
      '(tabs)/claude/index': page('Claude screen'),
      '(tabs)/files/index': page('Files screen'),
      '(tabs)/media/index': page('Media screen'),
      '(tabs)/pc/index': page('PC screen'),
      'settings/index': SettingsPage,
      welcome: WelcomePage,
      pair: page('Pair screen'),
    },
    { initialUrl: '/settings' },
  );
  await act(async () => fireEvent.press(await screen.findByTestId('row-unpair')));
  expect(alert.title()).toBe('Unpair this phone?');
  await act(() => alert.press('Unpair'));
  expect(await screen.findByText('Welcome screen')).toBeTruthy();
  await act(async () => jest.advanceTimersByTime(1000));
  expect(screen).toHavePathname('/welcome');
  expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith('/api/settings/devices/d1') && (init as RequestInit)?.method === 'DELETE')).toBe(true);
  expect(mem.has('pcr.pc')).toBe(false);
  expect(welcomeMounts.count).toBe(1);
});
