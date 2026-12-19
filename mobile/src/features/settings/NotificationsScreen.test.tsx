import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { renderWithApp as renderShared } from '@/shared/testing';
import { barkViewOf, createSettingsMocks, MOCK_BARK_KEY, type SettingsMockOptions } from './mocks';
import { NotificationsScreen } from './NotificationsScreen';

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

function mocks(opts: SettingsMockOptions = {}, extra: MockHandlers = {}): MockHandlers {
  return { ...createSettingsMocks(opts), ...extra };
}

/** renderWithApp that remembers its QueryClient so teardown can cancel react-query's mutation GC timers. */
const clients: { clear(): void }[] = [];
async function renderWithApp(...args: Parameters<typeof renderShared>) {
  const t = await renderShared(...args);
  clients.push(t.queryClient);
  return t;
}

type T = Awaited<ReturnType<typeof renderWithApp>>;
const sw = (t: T, id: string) => t.getByTestId(`row-${id}-switch`);

let success: jest.SpyInstance;
let error: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  success = jest.spyOn(toast, 'success').mockReturnValue(0);
  error = jest.spyOn(toast, 'error').mockReturnValue(0);
});

afterEach(() => {
  for (const c of clients.splice(0)) c.clear();
  jest.restoreAllMocks();
});

describe('Notification settings', () => {
  test('renders like the design: master + 3 switches on, Time Sensitive note, Delivery “Bark · On this PC”, test row', async () => {
    const t = await renderWithApp(<NotificationsScreen />, { mocks: mocks() });
    await waitFor(() => expect(sw(t, 'allow').props.value).toBe(true));
    expect(t.getByText('Notifications')).toBeTruthy();
    expect(t.getByText('Allow notifications')).toBeTruthy();
    expect(t.getByText('Send me')).toBeTruthy();
    for (const [id, label] of [
      ['pc_online', 'PC is on'],
      ['claude_finished', 'Claude finished'],
      ['claude_approval', 'Claude needs you'],
    ]) {
      expect(t.getByText(label)).toBeTruthy();
      expect(sw(t, id).props.value).toBe(true);
      expect(sw(t, id).props.disabled).toBe(false);
    }
    expect(t.getByText('“Claude needs you” arrives as Time Sensitive, so it breaks through Focus.')).toBeTruthy();
    await waitFor(() => expect(within(t.getByTestId('row-delivery')).getByText('Bark · On this PC')).toBeTruthy());
    expect(t.getByText('Send test notification')).toBeTruthy();
    expect(t.getByLabelText('Allow notifications')).toBeTruthy();
  });

  test('skeleton while loading', async () => {
    const t = await renderWithApp(<NotificationsScreen />, { mocks: mocks({}, { 'GET /api/settings/notifications': () => new Promise(() => undefined) }) });
    expect(t.getAllByTestId('skeleton').length).toBeGreaterThan(0);
    expect(t.queryByTestId('row-allow')).toBeNull();
  });

  test('error state with retry', async () => {
    let fail = true;
    const base = createSettingsMocks();
    const t = await renderWithApp(<NotificationsScreen />, {
      mocks: {
        ...base,
        'GET /api/settings/notifications': (req) => {
          if (fail) throw new ApiError(0, 'network', 'Network request failed');
          return base['GET /api/settings/notifications'](req);
        },
      },
    });
    await t.findByText('Couldn’t load notification settings');
    expect(t.getByText(/Can’t reach LAPTOP/)).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByTestId('retry-button'));
    await t.findByText('Allow notifications');
  });

  test('back pops to Settings; Delivery opens the delivery screen', async () => {
    const t = await renderWithApp(<NotificationsScreen />, { mocks: mocks() });
    await fireEvent.press(t.getByLabelText('Back'));
    expect(router.back).toHaveBeenCalled();
    await t.findByText('Bark · On this PC');
    await fireEvent.press(t.getByTestId('row-delivery'));
    expect(router.push).toHaveBeenCalledWith('/settings/delivery');
  });

  describe('switches', () => {
    test('a category saves just that switch (optimistic) and stays', async () => {
      const m = mocks();
      const put = jest.spyOn(m, 'PUT /api/settings/notifications');
      const t = await renderWithApp(<NotificationsScreen />, { mocks: m });
      await waitFor(() => expect(sw(t, 'claude_finished').props.value).toBe(true));
      await fireEvent(sw(t, 'claude_finished'), 'valueChange', false);
      await waitFor(() => expect(sw(t, 'claude_finished').props.value).toBe(false));
      await waitFor(() => expect(put).toHaveBeenCalledWith(expect.objectContaining({ body: { categories: { claude_finished: false } } })));
      await waitFor(() => expect(sw(t, 'claude_finished').props.value).toBe(false));
      expect(sw(t, 'pc_online').props.value).toBe(true);
    });

    test('master off greys out the categories (keeping their values) and the test row', async () => {
      const m = mocks();
      const put = jest.spyOn(m, 'PUT /api/settings/notifications');
      const t = await renderWithApp(<NotificationsScreen />, { mocks: m });
      await waitFor(() => expect(sw(t, 'allow').props.value).toBe(true));
      await fireEvent(sw(t, 'allow'), 'valueChange', false);
      await waitFor(() => expect(put).toHaveBeenCalledWith(expect.objectContaining({ body: { enabled: false } })));
      await waitFor(() => expect(sw(t, 'pc_online').props.disabled).toBe(true));
      expect(sw(t, 'pc_online').props.value).toBe(true);
      expect(t.getByText('LAPTOP won’t send anything to this iPhone.')).toBeTruthy();
      expect(t.getByText('Turn on a notification above to send a test.')).toBeTruthy();
      expect(t.getByTestId('row-test').props.accessibilityState).toMatchObject({ disabled: true });
    });

    test('a failed save puts the switch back and says why', async () => {
      const t = await renderWithApp(<NotificationsScreen />, {
        mocks: mocks({}, {
          'PUT /api/settings/notifications': () => {
            throw new ApiError(500, 'internal', 'Settings file is locked');
          },
        }),
      });
      await waitFor(() => expect(sw(t, 'pc_online').props.value).toBe(true));
      await fireEvent(sw(t, 'pc_online'), 'valueChange', false);
      await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t change “PC is on”', 'Settings file is locked'));
      await waitFor(() => expect(sw(t, 'pc_online').props.value).toBe(true));
    });

    test('quick taps on two switches both stick (each PUT carries only its own switch)', async () => {
      const resolvers: (() => void)[] = [];
      const base = createSettingsMocks();
      const put = jest.fn(
        (req: Parameters<MockHandlers[string]>[0]) =>
          new Promise((resolve) => {
            resolvers.push(() => resolve(base['PUT /api/settings/notifications'](req)));
          }),
      );
      const t = await renderWithApp(<NotificationsScreen />, { mocks: { ...base, 'PUT /api/settings/notifications': put } });
      await waitFor(() => expect(sw(t, 'pc_online').props.value).toBe(true));
      await fireEvent(sw(t, 'pc_online'), 'valueChange', false);
      await fireEvent(sw(t, 'claude_approval'), 'valueChange', false);
      await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(sw(t, 'claude_approval').props.value).toBe(false));
      expect(sw(t, 'pc_online').props.value).toBe(false);
      // The first answer (which doesn't know about the second tap yet) must not flip the second switch back.
      await act(async () => resolvers[0]());
      await act(() => new Promise((r) => setTimeout(r, 30))); // let react-query's batched notify run
      expect(sw(t, 'claude_approval').props.value).toBe(false);
      await act(async () => resolvers[1]());
      await act(() => new Promise((r) => setTimeout(r, 30)));
      expect(sw(t, 'pc_online').props.value).toBe(false);
      expect(sw(t, 'claude_approval').props.value).toBe(false);
      expect(sw(t, 'claude_finished').props.value).toBe(true);
    });
  });

  describe('send test notification', () => {
    test('sends for “Claude finished” and confirms', async () => {
      const m = mocks();
      const post = jest.spyOn(m, 'POST /api/settings/notifications/test');
      const t = await renderWithApp(<NotificationsScreen />, { mocks: m });
      await waitFor(() => expect(sw(t, 'allow').props.value).toBe(true));
      await fireEvent.press(t.getByTestId('row-test'));
      await waitFor(() => expect(success).toHaveBeenCalledWith('Test sent', 'It should arrive on this iPhone in a few seconds.'));
      expect(post).toHaveBeenCalledWith(expect.objectContaining({ body: { category: 'claude_finished' } }));
    });

    test('uses the first category that is on', async () => {
      const m = mocks({ prefs: { enabled: true, categories: { pc_online: true, claude_finished: false, claude_approval: false } } });
      const post = jest.spyOn(m, 'POST /api/settings/notifications/test');
      const t = await renderWithApp(<NotificationsScreen />, { mocks: m });
      await waitFor(() => expect(sw(t, 'pc_online').props.value).toBe(true));
      await fireEvent.press(t.getByTestId('row-test'));
      await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ body: { category: 'pc_online' } })));
    });

    test('every switch off: the test row is disabled and explains', async () => {
      const m = mocks({ prefs: { enabled: true, categories: { pc_online: false, claude_finished: false, claude_approval: false } } });
      const post = jest.spyOn(m, 'POST /api/settings/notifications/test');
      const t = await renderWithApp(<NotificationsScreen />, { mocks: m });
      await t.findByText('Turn on a notification above to send a test.');
      await fireEvent.press(t.getByTestId('row-test'));
      expect(post).not.toHaveBeenCalled();
    });

    test('Bark not set up: the reason comes back as a toast, and the Delivery row says so', async () => {
      const t = await renderWithApp(<NotificationsScreen />, { mocks: mocks({ bark: { server: '', deviceKey: '' } }) });
      await waitFor(() => expect(within(t.getByTestId('row-delivery')).getByText('Not set up')).toBeTruthy());
      expect(t.getByText('Bark isn’t set up yet, so nothing reaches this iPhone.')).toBeTruthy();
      await fireEvent.press(t.getByTestId('row-test'));
      await waitFor(() => expect(error).toHaveBeenCalledWith('Bark isn’t set up', 'Add your Bark key under Delivery.'));
    });

    test('the public api.day.app server works as is: the Delivery row names it, no problem footer, the test sends', async () => {
      const m = mocks({ bark: { server: 'https://api.day.app', deviceKey: MOCK_BARK_KEY } });
      const post = jest.spyOn(m, 'POST /api/settings/notifications/test');
      const t = await renderWithApp(<NotificationsScreen />, { mocks: m });
      await waitFor(() => expect(within(t.getByTestId('row-delivery')).getByText('Bark · api.day.app')).toBeTruthy());
      expect(t.queryByText(/proxy/i)).toBeNull();
      expect(t.queryByText('Bark isn’t set up yet, so nothing reaches this iPhone.')).toBeNull();
      await waitFor(() => expect(t.getByTestId('row-test').props.accessibilityState).toMatchObject({ disabled: false }));
      await fireEvent.press(t.getByTestId('row-test'));
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    });

    test('an older PC that reports Bark set up but not ready: no "Ready", and the footer says nothing is sent', async () => {
      const bark = { ...barkViewOf({ server: 'https://api.day.app', deviceKey: MOCK_BARK_KEY }), ready: false };
      const t = await renderWithApp(<NotificationsScreen />, { mocks: mocks({}, { 'GET /api/settings/bark': () => bark }) });
      await waitFor(() => expect(within(t.getByTestId('row-delivery')).getByText('Not ready')).toBeTruthy());
      expect(t.getByText('LAPTOP isn’t sending through Bark yet, so nothing reaches this iPhone.')).toBeTruthy();
      expect(t.queryByText('Bark isn’t set up yet, so nothing reaches this iPhone.')).toBeNull();
    });

    test('too soon (429) says to wait', async () => {
      const t = await renderWithApp(<NotificationsScreen />, {
        mocks: mocks({}, {
          'POST /api/settings/notifications/test': () => {
            throw new ApiError(429, 'too_many_requests', 'Wait 3 s before sending another test notification');
          },
        }),
      });
      await waitFor(() => expect(sw(t, 'allow').props.value).toBe(true));
      await fireEvent.press(t.getByTestId('row-test'));
      await waitFor(() => expect(error).toHaveBeenCalledWith('One moment', 'Wait 3 s before sending another test notification'));
    });

    test('PC unreachable', async () => {
      const t = await renderWithApp(<NotificationsScreen />, {
        mocks: mocks({}, {
          'POST /api/settings/notifications/test': () => {
            throw new ApiError(0, 'network', 'Network request failed');
          },
        }),
      });
      await waitFor(() => expect(sw(t, 'allow').props.value).toBe(true));
      await fireEvent.press(t.getByTestId('row-test'));
      await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t send the test', expect.stringContaining('Can’t reach LAPTOP')));
    });
  });

  describe('live updates', () => {
    test('settings.notifications.changed (edited on another phone) moves the switches', async () => {
      const t = await renderWithApp(<NotificationsScreen />, { mocks: mocks() });
      await waitFor(() => expect(sw(t, 'claude_approval').props.value).toBe(true));
      await act(() => t.events.emit('settings.notifications.changed', { enabled: true, categories: { pc_online: true, claude_finished: true, claude_approval: false } }));
      await waitFor(() => expect(sw(t, 'claude_approval').props.value).toBe(false));
    });

    test('an event while a switch is still saving keeps that switch (no flicker) but takes the other switches', async () => {
      let release: (() => void) | undefined;
      const base = createSettingsMocks();
      const put = jest.fn(
        (req: Parameters<MockHandlers[string]>[0]) =>
          new Promise((resolve) => {
            release = () => resolve(base['PUT /api/settings/notifications'](req));
          }),
      );
      const t = await renderWithApp(<NotificationsScreen />, { mocks: { ...base, 'PUT /api/settings/notifications': put } });
      await waitFor(() => expect(sw(t, 'claude_approval').props.value).toBe(true));
      await fireEvent(sw(t, 'claude_approval'), 'valueChange', false);
      await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
      // The PC's event for an earlier change (made elsewhere) still has claude_approval on, and pc_online now off.
      await act(() => t.events.emit('settings.notifications.changed', { enabled: true, categories: { pc_online: false, claude_finished: true, claude_approval: true } }));
      await act(() => new Promise((r) => setTimeout(r, 30)));
      expect(sw(t, 'claude_approval').props.value).toBe(false);
      expect(sw(t, 'pc_online').props.value).toBe(false);
      await act(async () => release!());
      await act(() => new Promise((r) => setTimeout(r, 30)));
      expect(sw(t, 'claude_approval').props.value).toBe(false);
      // Once nothing is saving, events apply as they are.
      await act(() => t.events.emit('settings.notifications.changed', { enabled: true, categories: { pc_online: true, claude_finished: true, claude_approval: true } }));
      await waitFor(() => expect(sw(t, 'claude_approval').props.value).toBe(true));
    });

    test('settings.bark.changed updates the Delivery row', async () => {
      const t = await renderWithApp(<NotificationsScreen />, { mocks: mocks() });
      await waitFor(() => expect(within(t.getByTestId('row-delivery')).getByText('Bark · On this PC')).toBeTruthy());
      await act(() => t.events.emit('settings.bark.changed', barkViewOf({ server: '', deviceKey: '' })));
      await waitFor(() => expect(within(t.getByTestId('row-delivery')).getByText('Not set up')).toBeTruthy());
    });

    test('a malformed bark event just refetches', async () => {
      const m = mocks();
      const get = jest.spyOn(m, 'GET /api/settings/bark');
      const t = await renderWithApp(<NotificationsScreen />, { mocks: m });
      await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
      await act(() => t.events.emit('settings.bark.changed', { nope: true }));
      await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    });
  });
});
