import { act, fireEvent, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { renderWithApp as renderShared } from '@/shared/testing';
import { PAIRING_CODE_TTL_MS } from './api';
import { DevicesScreen } from './DevicesScreen';
import { createSettingsMocks } from './mocks';
import { spyAlert } from './test-helpers';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: jest.fn(() => ({})),
}));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

const params = useLocalSearchParams as jest.Mock;

function mocks(extra: MockHandlers = {}): MockHandlers {
  return { ...createSettingsMocks(), ...extra };
}

/** renderWithApp that remembers its QueryClient so teardown can cancel react-query's mutation GC timers (5 min). */
const clients: { clear(): void }[] = [];
async function renderWithApp(...args: Parameters<typeof renderShared>) {
  const t = await renderShared(...args);
  clients.push(t.queryClient);
  return t;
}

let success: jest.SpyInstance;
let error: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  params.mockReturnValue({});
  success = jest.spyOn(toast, 'success').mockReturnValue(0);
  error = jest.spyOn(toast, 'error').mockReturnValue(0);
});

afterEach(() => {
  for (const c of clients.splice(0)) c.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('Paired phones', () => {
  test('lists the phones: this one marked (no Remove), others removable', async () => {
    const t = await renderWithApp(<DevicesScreen />, { mocks: mocks() });
    await t.findByText('Work iPhone');
    expect(t.getByText('Paired phones')).toBeTruthy();
    expect(t.getByText('This phone')).toBeTruthy();
    expect(t.getByText('Last used 2h ago')).toBeTruthy();
    expect(t.queryByLabelText('Remove iPhone')).toBeNull();
    expect(t.getByLabelText('Remove Work iPhone')).toBeTruthy();
    expect(t.getByText('Pair another phone')).toBeTruthy();
  });

  test('back button pops the sheet stack', async () => {
    const t = await renderWithApp(<DevicesScreen />, { mocks: mocks() });
    await fireEvent.press(t.getByLabelText('Back'));
    expect(router.back).toHaveBeenCalled();
  });

  test('shows a skeleton while loading', async () => {
    const t = await renderWithApp(<DevicesScreen />, { mocks: mocks({ 'GET /api/settings/devices': () => new Promise(() => undefined) }) });
    expect(t.getByTestId('skeleton')).toBeTruthy();
  });

  test('error state with retry', async () => {
    let fail = true;
    const base = createSettingsMocks();
    const t = await renderWithApp(<DevicesScreen />, {
      mocks: {
        ...base,
        'GET /api/settings/devices': (req) => {
          if (fail) throw new ApiError(0, 'network', 'Network request failed');
          return base['GET /api/settings/devices'](req);
        },
      },
    });
    await t.findByText('Couldn’t load paired phones');
    expect(t.getByText(/Can’t reach LAPTOP/)).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByTestId('retry-button'));
    await t.findByText('Work iPhone');
  });

  test('a failed background refresh keeps the list on screen', async () => {
    let fail = false;
    const base = createSettingsMocks();
    const list = jest.fn((req: Parameters<MockHandlers[string]>[0]) => {
      if (fail) throw new ApiError(0, 'network', 'Network request failed');
      return base['GET /api/settings/devices'](req);
    });
    const t = await renderWithApp(<DevicesScreen />, { mocks: { ...base, 'GET /api/settings/devices': list } });
    await t.findByText('Work iPhone');
    fail = true;
    await act(() => t.events.emit('core.device.revoked', { id: 'x' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(t.queryByText('Couldn’t load paired phones')).toBeNull());
    expect(t.getByText('Work iPhone')).toBeTruthy();
    expect(t.getByText('Pair another phone')).toBeTruthy();
  });

  test('empty list explains how to add one', async () => {
    const t = await renderWithApp(<DevicesScreen />, { mocks: createSettingsMocks({ devices: [] }) });
    await t.findByText('No paired phones');
  });

  describe('remove', () => {
    test('confirm → DELETE → row disappears + toast', async () => {
      const alert = spyAlert();
      const m = mocks();
      const del = jest.spyOn(m, 'DELETE /api/settings/devices/:id');
      const t = await renderWithApp(<DevicesScreen />, { mocks: m });
      await fireEvent.press(await t.findByLabelText('Remove Work iPhone'));
      expect(alert.title()).toBe('Remove Work iPhone?');
      await act(() => alert.press('Remove'));
      await waitFor(() => expect(t.queryByText('Work iPhone')).toBeNull());
      expect(del).toHaveBeenCalledWith(expect.objectContaining({ params: { id: 'dev-work' } }));
      expect(success).toHaveBeenCalledWith('Removed Work iPhone');
    });

    test('cancel keeps it', async () => {
      const alert = spyAlert();
      const m = mocks();
      const del = jest.spyOn(m, 'DELETE /api/settings/devices/:id');
      const t = await renderWithApp(<DevicesScreen />, { mocks: m });
      await fireEvent.press(await t.findByLabelText('Remove Work iPhone'));
      await act(() => alert.press('Cancel'));
      expect(del).not.toHaveBeenCalled();
      expect(t.getByText('Work iPhone')).toBeTruthy();
    });

    test('a failed remove keeps the row and shows an error toast', async () => {
      const alert = spyAlert();
      const t = await renderWithApp(<DevicesScreen />, {
        mocks: mocks({
          'DELETE /api/settings/devices/:id': () => {
            throw new ApiError(500, 'internal', 'Store is locked');
          },
        }),
      });
      await fireEvent.press(await t.findByLabelText('Remove Work iPhone'));
      await act(() => alert.press('Remove'));
      await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t remove Work iPhone', 'Store is locked'));
      expect(t.getByText('Work iPhone')).toBeTruthy();
      expect(t.getByLabelText('Remove Work iPhone')).toBeTruthy();
    });
  });

  describe('pair another phone', () => {
    test('shows the big one-time code with a countdown; Copy puts it on the clipboard', async () => {
      const t = await renderWithApp(<DevicesScreen />, { mocks: mocks() });
      await fireEvent.press(await t.findByText('Pair another phone'));
      await t.findByText('482 913');
      expect(t.getByLabelText('Pairing code 4 8 2 9 1 3')).toBeTruthy();
      expect(t.getByTestId('pairing-code-status').props.children).toMatch(/^Expires in [45]:\d\d$/);
      await fireEvent.press(t.getByTestId('pairing-code-copy'));
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith('482913');
      await waitFor(() => expect(success).toHaveBeenCalledWith('Code copied'));
    });

    test('the code expires: struck through, "Expired", New code becomes the primary action', async () => {
      jest.useFakeTimers({ now: Date.parse('2026-12-18T12:00:00Z') });
      const t = await renderWithApp(<DevicesScreen />, {
        mocks: mocks({ 'POST /api/settings/pairing-code': () => ({ code: '111222', expiresAt: new Date(Date.now() + PAIRING_CODE_TTL_MS).toISOString() }) }),
      });
      await fireEvent.press(await t.findByText('Pair another phone'));
      await t.findByText('111 222');
      expect(t.getByTestId('pairing-code-status').props.children).toBe('Expires in 5:00');
      await act(() => jest.advanceTimersByTime(PAIRING_CODE_TTL_MS - 3000));
      expect(t.getByTestId('pairing-code-status').props.children).toBe('Expires in 0:03');
      await act(() => jest.advanceTimersByTime(3100));
      expect(t.getByTestId('pairing-code-status').props.children).toBe('Expired');
      expect(t.queryByTestId('pairing-code-copy')).toBeNull();
      expect(t.getByTestId('pairing-code-new')).toBeTruthy();
    });

    test.each([
      ['10 minutes behind', -10 * 60_000],
      ['3 minutes ahead', 3 * 60_000],
    ])('counts down on this phone’s clock: a PC clock %s doesn’t change it', async (_label, skewMs) => {
      const t = await renderWithApp(<DevicesScreen />, {
        mocks: mocks({ 'POST /api/settings/pairing-code': () => ({ code: '333444', expiresAt: new Date(Date.now() + skewMs + PAIRING_CODE_TTL_MS).toISOString() }) }),
      });
      await fireEvent.press(await t.findByText('Pair another phone'));
      await t.findByText('333 444');
      expect(t.getByTestId('pairing-code-status').props.children).toMatch(/^Expires in (5:00|4:59)$/);
      expect(t.getByTestId('pairing-code-copy')).toBeTruthy();
    });

    test('New code asks the PC for another one', async () => {
      const m = mocks();
      const post = jest.spyOn(m, 'POST /api/settings/pairing-code');
      const t = await renderWithApp(<DevicesScreen />, { mocks: m });
      await fireEvent.press(await t.findByText('Pair another phone'));
      await t.findByText('482 913');
      await fireEvent.press(t.getByTestId('pairing-code-new'));
      await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    });

    test('a failed request shows an error toast and keeps the row', async () => {
      const t = await renderWithApp(<DevicesScreen />, {
        mocks: mocks({
          'POST /api/settings/pairing-code': () => {
            throw new ApiError(0, 'network', 'Network request failed');
          },
        }),
      });
      await fireEvent.press(await t.findByText('Pair another phone'));
      await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t make a code', expect.stringContaining('Can’t reach LAPTOP')));
      expect(t.getByText('Pair another phone')).toBeTruthy();
    });

    test('a newer code made elsewhere retires ours (only the latest works)', async () => {
      const t = await renderWithApp(<DevicesScreen />, { mocks: mocks() });
      await fireEvent.press(await t.findByText('Pair another phone'));
      await t.findByText('482 913');
      const status = () => t.getByTestId('pairing-code-status').props.children;
      // Our own code's event (same expiresAt) changes nothing.
      const ours = await t.client.post<{ expiresAt: string }>('/api/settings/pairing-code');
      expect(status()).toMatch(/^Expires in/);
      await act(() => t.events.emit('settings.pairing_code.created', { expiresAt: new Date(Date.parse(ours.expiresAt) + 60_000).toISOString() }));
      expect(status()).toBe('Replaced by a newer code');
    });

    test('our own "created" event landing after the reply (before a re-render) keeps the new code live', async () => {
      const Haptics = jest.requireMock('expo-haptics') as { notificationAsync: jest.Mock };
      let n = 0;
      let release: (() => void) | undefined;
      const fresh = { code: '555666', expiresAt: new Date(Date.now() + PAIRING_CODE_TTL_MS + 60_000).toISOString() };
      const t = await renderWithApp(<DevicesScreen />, {
        mocks: mocks({
          'POST /api/settings/pairing-code': () => {
            n += 1;
            if (n === 1) return { code: '111222', expiresAt: new Date(Date.now() + PAIRING_CODE_TTL_MS).toISOString() };
            return new Promise((resolve) => {
              release = () => resolve(fresh);
            });
          },
        }),
      });
      await fireEvent.press(await t.findByText('Pair another phone'));
      await t.findByText('111 222');
      await fireEvent.press(t.getByTestId('pairing-code-new'));
      await waitFor(() => expect(release).toBeDefined());
      Haptics.notificationAsync.mockClear();
      // One act scope: React can't re-render between the reply's onSuccess and the WS event.
      await act(async () => {
        release!();
        for (let i = 0; i < 50 && Haptics.notificationAsync.mock.calls.length === 0; i++) await Promise.resolve();
        expect(Haptics.notificationAsync).toHaveBeenCalled();
        t.events.emit('settings.pairing_code.created', { expiresAt: fresh.expiresAt });
      });
      await t.findByText('555 666');
      expect(t.getByTestId('pairing-code-status').props.children).toMatch(/^Expires in/);
      expect(t.getByTestId('pairing-code-copy')).toBeTruthy();
    });

    test('when the new phone pairs, the spent code goes away and the list refreshes', async () => {
      const base = createSettingsMocks();
      let devices = 2;
      const list = jest.fn((req: Parameters<MockHandlers[string]>[0]) => {
        const page = base['GET /api/settings/devices'](req) as { items: { id: string; name: string }[] };
        return devices === 3 ? { ...page, items: [...page.items, { id: 'dev-new', name: 'Mom’s iPhone', pairedAt: new Date().toISOString(), lastSeenAt: null, current: false }] } : page;
      });
      const t = await renderWithApp(<DevicesScreen />, { mocks: { ...base, 'GET /api/settings/devices': list } });
      await fireEvent.press(await t.findByText('Pair another phone'));
      await t.findByText('482 913');
      devices = 3;
      await act(() => t.events.emit('core.device.paired', { device: { id: 'dev-new', name: 'Mom’s iPhone' } }));
      await waitFor(() => expect(t.queryByText('482 913')).toBeNull());
      expect(success).toHaveBeenCalledWith('Mom’s iPhone paired');
      await t.findByText('Mom’s iPhone');
      expect(t.getByText('Pair another phone')).toBeTruthy();
    });

    test('a phone pairing while no code is shown just refreshes the list', async () => {
      const t = await renderWithApp(<DevicesScreen />, { mocks: mocks() });
      await t.findByText('Work iPhone');
      await act(() => t.events.emit('core.device.paired', { device: { id: 'x', name: 'X' } }));
      expect(success).not.toHaveBeenCalled();
    });

    test('?pair=1 opens straight to a fresh code (made once)', async () => {
      params.mockReturnValue({ pair: '1' });
      const m = mocks();
      const post = jest.spyOn(m, 'POST /api/settings/pairing-code');
      const t = await renderWithApp(<DevicesScreen />, { mocks: m });
      await t.findByText('482 913');
      await t.findByText('Work iPhone');
      expect(post).toHaveBeenCalledTimes(1);
    });
  });
});
