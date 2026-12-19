import { act, fireEvent, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { coreMocks } from '@/core/mocks';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { renderWithApp } from '@/shared/testing';
import { PcDetailsScreen } from './PcDetailsScreen';
import { fakeStore, TEST_PC, withSession } from './test-helpers';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) } }));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

const info = coreMocks['GET /api/core/info'];

beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());

describe('This PC', () => {
  test('name, live status, uptime, server version, port and the Tailscale addresses (current one ticked)', async () => {
    const t = await renderWithApp(withSession(<PcDetailsScreen />), { mocks: coreMocks });
    await t.findByText('3h 12m');
    expect(t.getAllByText('LAPTOP').length).toBeGreaterThan(0);
    expect(t.getByText('Online via Tailscale')).toBeTruthy();
    expect(t.getByText('0.1.0')).toBeTruthy();
    expect(t.getByText('7420')).toBeTruthy();
    expect(t.getByText('laptop.tail1234.ts.net')).toBeTruthy();
    expect(t.getByText('100.101.102.103')).toBeTruthy();
    expect(t.queryByText('127.0.0.1')).toBeNull(); // loopback is useless from a phone
    await waitFor(() => expect(t.getByLabelText('Tailscale name, laptop.tail1234.ts.net, in use')).toBeTruthy());
    expect(t.getByLabelText('Tailscale IP, 100.101.102.103')).toBeTruthy();
  });

  test('tap an address to copy it', async () => {
    const ok = jest.spyOn(toast, 'success').mockReturnValue(0);
    const t = await renderWithApp(<PcDetailsScreen />, { mocks: coreMocks });
    await fireEvent.press(await t.findByLabelText('Tailscale IP, 100.101.102.103'));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('100.101.102.103');
    await waitFor(() => expect(ok).toHaveBeenCalledWith('Copied', '100.101.102.103'));
  });

  test('a phone saved with another address shows it as the one in use', async () => {
    const store = fakeStore({ ...TEST_PC, baseUrl: 'http://192.168.1.20:7420' });
    const t = await renderWithApp(withSession(<PcDetailsScreen />, store), { mocks: coreMocks });
    await t.findByLabelText('Saved on this phone, 192.168.1.20, in use');
    expect(t.getByText('Online')).toBeTruthy();
  });

  test('Tailscale down: footer says so', async () => {
    const mocks: MockHandlers = {
      'GET /api/core/info': (req) => ({ ...(info(req) as object), tailscale: null, addresses: [{ kind: 'loopback', host: '127.0.0.1', port: 7420, url: 'http://127.0.0.1:7420', listening: true }] }),
    };
    const t = await renderWithApp(<PcDetailsScreen />, { mocks });
    await t.findByText('Tailscale isn’t running on LAPTOP right now.');
    expect(t.getByText('No addresses')).toBeTruthy();
  });

  test('error state with retry', async () => {
    let fail = true;
    const t = await renderWithApp(<PcDetailsScreen />, {
      mocks: {
        'GET /api/core/info': (req) => {
          if (fail) throw new ApiError(0, 'network', 'Network request failed');
          return info(req);
        },
      },
    });
    await t.findByText('Couldn’t load PC details');
    fail = false;
    await fireEvent.press(t.getByTestId('retry-button'));
    await t.findByText('3h 12m');
  });

  test('core.network.changed refetches the addresses', async () => {
    let ip = '100.101.102.103';
    const t = await renderWithApp(<PcDetailsScreen />, {
      mocks: {
        'GET /api/core/info': (req) => {
          const base = info(req) as { addresses: { kind: string; host: string }[] };
          return { ...base, addresses: base.addresses.map((a) => (a.kind === 'tailscale_ip' ? { ...a, host: ip } : a)) };
        },
      },
    });
    await t.findByText('100.101.102.103');
    ip = '100.90.1.2';
    await act(() => t.events.emit('core.network.changed', {}));
    await t.findByText('100.90.1.2');
  });

  test('uptime comes from the PC’s own count, not its startedAt against the phone’s clock', async () => {
    const t = await renderWithApp(<PcDetailsScreen />, {
      // A PC clock 2 hours ahead of the phone: startedAt looks like it's in the future.
      mocks: { 'GET /api/core/info': (req) => ({ ...(info(req) as object), startedAt: new Date(Date.now() + 2 * 3_600_000).toISOString() }) },
    });
    await t.findByText('3h 12m');
  });

  test('uptime keeps counting while the screen is open', async () => {
    jest.useFakeTimers({ now: Date.parse('2026-12-18T12:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const t = await renderWithApp(<PcDetailsScreen />, { mocks: coreMocks });
      await t.findByText('3h 12m');
      await act(() => jest.advanceTimersByTime(60_000));
      expect(t.getByText('3h 13m')).toBeTruthy();
      t.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  test('a failed background refresh keeps the details on screen', async () => {
    let fail = false;
    const get = jest.fn((req: Parameters<MockHandlers[string]>[0]) => {
      if (fail) throw new ApiError(0, 'network', 'Network request failed');
      return info(req);
    });
    const t = await renderWithApp(<PcDetailsScreen />, { mocks: { 'GET /api/core/info': get } });
    await t.findByText('100.101.102.103');
    fail = true;
    await act(() => t.events.emit('core.network.changed', {}));
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(t.queryByText('Couldn’t load PC details')).toBeNull());
    expect(t.getByText('100.101.102.103')).toBeTruthy();
    expect(t.getByText('3h 12m')).toBeTruthy();
  });

  test('back pops to Settings', async () => {
    const t = await renderWithApp(<PcDetailsScreen />, { mocks: coreMocks });
    await fireEvent.press(t.getByLabelText('Back'));
    expect(router.back).toHaveBeenCalled();
  });
});
