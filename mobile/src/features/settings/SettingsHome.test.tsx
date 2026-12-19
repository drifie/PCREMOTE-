import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { router } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { coreMocks } from '@/core/mocks';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { getLockEnabled, setLockEnabled } from '@/shared/prefs';
import { renderWithApp } from '@/shared/testing';
import { createSettingsMocks } from './mocks';
import { SettingsHome, appVersion } from './SettingsHome';
import { fakeStore, spyAlert, TEST_PC, withSession } from './test-helpers';

jest.mock('expo-secure-store', () => {
  const mem = new Map<string, string>();
  return {
    getItemAsync: jest.fn(async (k: string) => mem.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, v: string) => void mem.set(k, v)),
    deleteItemAsync: jest.fn(async (k: string) => void mem.delete(k)),
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
  };
});
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  supportedAuthenticationTypesAsync: jest.fn(async () => [2]),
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
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: jest.fn(() => ({})),
}));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.0' } } }));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

const LA = LocalAuthentication as jest.Mocked<typeof LocalAuthentication>;

function mocks(extra: MockHandlers = {}): MockHandlers {
  return { ...coreMocks, ...createSettingsMocks(), ...extra };
}

beforeEach(async () => {
  jest.clearAllMocks();
  LA.hasHardwareAsync.mockResolvedValue(true);
  LA.isEnrolledAsync.mockResolvedValue(true);
  LA.supportedAuthenticationTypesAsync.mockResolvedValue([LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION]);
  LA.authenticateAsync.mockResolvedValue({ success: true });
  await setLockEnabled(true);
});

afterEach(() => jest.restoreAllMocks());

const lockSwitch = (t: Awaited<ReturnType<typeof renderWithApp>>) => t.getByTestId('row-lock-switch');

describe('Settings sheet', () => {
  test('renders every group like the design: PC online via Tailscale, 2 phones, notifications all on, version', async () => {
    const t = await renderWithApp(withSession(<SettingsHome />), { mocks: mocks() });
    expect(t.getByText('Settings')).toBeTruthy();
    for (const h of ['This PC', 'Security', 'Advanced', 'About']) expect(t.getByText(h)).toBeTruthy();
    expect(t.getByText('LAPTOP')).toBeTruthy();
    expect(t.getByText('Online via Tailscale')).toBeTruthy();
    expect(t.getByText('Connection & delivery')).toBeTruthy();
    await waitFor(() => expect(within(t.getByTestId('row-devices')).getByText('2')).toBeTruthy());
    await t.findByText('All on');
    expect(within(t.getByTestId('row-version')).getByText(appVersion())).toBeTruthy();
    expect(appVersion()).toBe('1.0.0');
    expect(t.getByText('Unpair this phone')).toBeTruthy();
    await waitFor(() => expect(lockSwitch(t).props.value).toBe(true));
  });

  test('connection state drives the PC subtitle', async () => {
    const t = await renderWithApp(<SettingsHome />, { mocks: mocks(), connection: { state: 'offline', pcName: 'DESKTOP' } });
    expect(t.getByText('DESKTOP')).toBeTruthy();
    expect(t.getByText('Offline')).toBeTruthy();
    expect(t.getByLabelText('DESKTOP, Offline')).toBeTruthy();
  });

  test('rows navigate inside the sheet; ✕ closes it', async () => {
    const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
    await fireEvent.press(t.getByTestId('row-pc'));
    expect(router.push).toHaveBeenLastCalledWith('/settings/pc');
    // The row is disabled while the phone count loads; wait for it so the press is not a race.
    await waitFor(() => expect(within(t.getByTestId('row-devices')).getByText('2')).toBeTruthy());
    await fireEvent.press(t.getByTestId('row-devices'));
    expect(router.push).toHaveBeenLastCalledWith('/settings/devices');
    await fireEvent.press(t.getByTestId('row-notifications'));
    expect(router.push).toHaveBeenLastCalledWith('/settings/notifications');
    await fireEvent.press(t.getByTestId('row-delivery'));
    expect(router.push).toHaveBeenLastCalledWith('/settings/delivery');
    await fireEvent.press(t.getByLabelText('Close'));
    expect(router.back).toHaveBeenCalled();
  });

  test('✕ with nothing to go back to (opened by a deep link) goes home', async () => {
    (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
    const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
    await fireEvent.press(t.getByLabelText('Close'));
    expect(router.replace).toHaveBeenCalledWith('/');
  });

  test('a devices request that fails leaves the row without a count (no crash)', async () => {
    const t = await renderWithApp(<SettingsHome />, {
      mocks: mocks({
        'GET /api/settings/devices': () => {
          throw new ApiError(500, 'internal', 'boom');
        },
      }),
    });
    await t.findByText('All on');
    expect(within(t.getByTestId('row-devices')).queryByText('2')).toBeNull();
  });

  describe('live updates', () => {
    test('settings.notifications.changed updates the summary from the event payload', async () => {
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await t.findByText('All on');
      await act(() => t.events.emit('settings.notifications.changed', { enabled: false, categories: { pc_online: true, claude_finished: true, claude_approval: true } }));
      await t.findByText('Off');
    });

    test('settings.devices.changed refetches the phone count', async () => {
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await waitFor(() => expect(within(t.getByTestId('row-devices')).getByText('2')).toBeTruthy());
      await t.client.del('/api/settings/devices/dev-work');
      await act(() => t.events.emit('settings.devices.changed', { removedId: 'dev-work' }));
      await waitFor(() => expect(within(t.getByTestId('row-devices')).getByText('1')).toBeTruthy());
    });
  });

  describe('Face ID Lock', () => {
    test('turning it off asks for Face ID first, then saves', async () => {
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await waitFor(() => expect(lockSwitch(t).props.value).toBe(true));
      await fireEvent(lockSwitch(t), 'valueChange', false);
      await waitFor(() => expect(lockSwitch(t).props.value).toBe(false));
      expect(LA.authenticateAsync).toHaveBeenCalledWith(expect.objectContaining({ promptMessage: 'Turn off Face ID Lock' }));
      expect(await getLockEnabled()).toBe(false);
    });

    test('a failed / cancelled Face ID keeps the lock on', async () => {
      LA.authenticateAsync.mockResolvedValue({ success: false, error: 'user_cancel' });
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await waitFor(() => expect(lockSwitch(t).props.value).toBe(true));
      await fireEvent(lockSwitch(t), 'valueChange', false);
      await waitFor(() => expect(LA.authenticateAsync).toHaveBeenCalled());
      await waitFor(() => expect(lockSwitch(t).props.disabled).toBe(false));
      expect(lockSwitch(t).props.value).toBe(true);
      expect(await getLockEnabled()).toBe(true);
    });

    test('turning it on needs no prompt', async () => {
      await setLockEnabled(false);
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await waitFor(() => expect(lockSwitch(t).props.disabled).toBe(false));
      expect(lockSwitch(t).props.value).toBe(false);
      await fireEvent(lockSwitch(t), 'valueChange', true);
      await waitFor(() => expect(lockSwitch(t).props.value).toBe(true));
      expect(LA.authenticateAsync).not.toHaveBeenCalled();
      expect(await getLockEnabled()).toBe(true);
    });

    test('a failed keychain write keeps the switch and the lock in agreement and says so', async () => {
      const err = jest.spyOn(toast, 'error').mockReturnValue(0);
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await waitFor(() => expect(lockSwitch(t).props.value).toBe(true));
      (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keychain unavailable'));
      await fireEvent(lockSwitch(t), 'valueChange', false);
      await waitFor(() => expect(err).toHaveBeenCalledWith('Couldn’t save the Face ID Lock setting', 'Try again.'));
      await waitFor(() => expect(lockSwitch(t).props.disabled).toBe(false));
      expect(lockSwitch(t).props.value).toBe(true);
      expect(await getLockEnabled()).toBe(true); // Core's lock reads this: still on, like the switch
    });

    test('a failed write when turning it on reverts too', async () => {
      const err = jest.spyOn(toast, 'error').mockReturnValue(0);
      await setLockEnabled(false);
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await waitFor(() => expect(lockSwitch(t).props.disabled).toBe(false));
      (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keychain unavailable'));
      await fireEvent(lockSwitch(t), 'valueChange', true);
      await waitFor(() => expect(err).toHaveBeenCalled());
      await waitFor(() => expect(lockSwitch(t).props.disabled).toBe(false));
      expect(lockSwitch(t).props.value).toBe(false);
      expect(await getLockEnabled()).toBe(false);
    });

    test('no biometrics enrolled: switch disabled and a footer explains', async () => {
      LA.isEnrolledAsync.mockResolvedValue(false);
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await t.findByText(/isn’t set up on this iPhone/);
      expect(lockSwitch(t).props.disabled).toBe(true);
      expect(lockSwitch(t).props.value).toBe(false);
    });

    test('Touch ID phones get the right label', async () => {
      LA.supportedAuthenticationTypesAsync.mockResolvedValue([LocalAuthentication.AuthenticationType.FINGERPRINT]);
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await t.findByText('Touch ID Lock');
    });

    test('a biometrics check that throws is treated as unavailable', async () => {
      LA.hasHardwareAsync.mockRejectedValue(new Error('no module'));
      const t = await renderWithApp(<SettingsHome />, { mocks: mocks() });
      await t.findByText(/isn’t set up on this iPhone/);
      expect(lockSwitch(t).props.disabled).toBe(true);
    });
  });

  describe('Unpair this phone', () => {
    /** A saved PC without its device id: the hook has to find it (devices list, then /api/core/me). */
    const NO_DEVICE_ID = { ...TEST_PC, deviceId: '' };

    test('confirm → DELETE own device → forget the PC (the pairing guard then opens Welcome)', async () => {
      const store = fakeStore();
      const alert = spyAlert();
      const m = mocks();
      const del = jest.spyOn(m, 'DELETE /api/settings/devices/:id');
      const t = await renderWithApp(withSession(<SettingsHome />, store), { mocks: m });
      await waitFor(() => expect(store.load).toHaveBeenCalled());
      await fireEvent.press(t.getByTestId('row-unpair'));
      expect(alert.title()).toBe('Unpair this phone?');
      expect(alert.message()).toContain('LAPTOP');
      await act(() => alert.press('Unpair'));
      await waitFor(() => expect(store.clear).toHaveBeenCalled());
      expect(router.replace).not.toHaveBeenCalled(); // the root stack's pairing guard opens Welcome
      expect(del).toHaveBeenCalledWith(expect.objectContaining({ params: { id: 'dev-iphone' } }));
      expect(store.clear).toHaveBeenCalled();
    });

    test('Cancel does nothing', async () => {
      const store = fakeStore();
      const alert = spyAlert();
      const t = await renderWithApp(withSession(<SettingsHome />, store), { mocks: mocks() });
      await fireEvent.press(t.getByTestId('row-unpair'));
      await act(() => alert.press('Cancel'));
      expect(store.clear).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    });

    test('already removed on the PC (404) still finishes locally', async () => {
      const store = fakeStore();
      const alert = spyAlert();
      const t = await renderWithApp(withSession(<SettingsHome />, store), {
        mocks: mocks({
          'DELETE /api/settings/devices/:id': () => {
            throw new ApiError(404, 'not_found', 'Device not found');
          },
        }),
      });
      await waitFor(() => expect(store.load).toHaveBeenCalled());
      await fireEvent.press(t.getByTestId('row-unpair'));
      await act(() => alert.press('Unpair'));
      await waitFor(() => expect(store.clear).toHaveBeenCalled());
      expect(router.replace).not.toHaveBeenCalled(); // the root stack's pairing guard opens Welcome
      expect(store.clear).toHaveBeenCalled();
    });

    test('PC unreachable → offer to forget it anyway', async () => {
      const store = fakeStore();
      const alert = spyAlert();
      const t = await renderWithApp(withSession(<SettingsHome />, store), {
        mocks: mocks({
          'DELETE /api/settings/devices/:id': () => {
            throw new ApiError(0, 'network', 'Network request failed');
          },
        }),
      });
      await waitFor(() => expect(store.load).toHaveBeenCalled());
      await fireEvent.press(t.getByTestId('row-unpair'));
      await act(() => alert.press('Unpair'));
      await waitFor(() => expect(alert.title()).toBe('Can’t reach LAPTOP'));
      expect(store.clear).not.toHaveBeenCalled();
      await act(() => alert.press('Forget anyway'));
      await waitFor(() => expect(store.clear).toHaveBeenCalled());
      expect(router.replace).not.toHaveBeenCalled(); // the root stack's pairing guard opens Welcome
      expect(store.clear).toHaveBeenCalled();
    });

    test('a server error keeps the pairing and says why', async () => {
      const store = fakeStore();
      const alert = spyAlert();
      const t = await renderWithApp(withSession(<SettingsHome />, store), {
        mocks: mocks({
          'DELETE /api/settings/devices/:id': () => {
            throw new ApiError(500, 'internal', 'Disk full');
          },
        }),
      });
      await waitFor(() => expect(store.load).toHaveBeenCalled());
      await fireEvent.press(t.getByTestId('row-unpair'));
      await act(() => alert.press('Unpair'));
      await waitFor(() => expect(alert.title()).toBe('Couldn’t unpair'));
      expect(alert.message()).toBe('Disk full');
      expect(store.clear).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    });

    test('a cancelled request is not "can’t reach": no Forget anyway, the pairing stays', async () => {
      const store = fakeStore();
      const alert = spyAlert();
      const t = await renderWithApp(withSession(<SettingsHome />, store), {
        mocks: mocks({
          'DELETE /api/settings/devices/:id': () => {
            throw new ApiError(0, 'aborted', 'Request cancelled.');
          },
        }),
      });
      await waitFor(() => expect(store.load).toHaveBeenCalled());
      await fireEvent.press(t.getByTestId('row-unpair'));
      await act(() => alert.press('Unpair'));
      await waitFor(() => expect(alert.title()).toBe('Couldn’t unpair'));
      expect(alert.message()).toBe('Cancelled.');
      expect(store.clear).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    });

    test('an "unpaired" client finishes locally', async () => {
      const store = fakeStore();
      const alert = spyAlert();
      const t = await renderWithApp(withSession(<SettingsHome />, store), {
        mocks: mocks({
          'DELETE /api/settings/devices/:id': () => {
            throw new ApiError(0, 'unpaired', 'Not paired');
          },
        }),
      });
      await waitFor(() => expect(store.load).toHaveBeenCalled());
      await fireEvent.press(t.getByTestId('row-unpair'));
      await act(() => alert.press('Unpair'));
      await waitFor(() => expect(store.clear).toHaveBeenCalled());
      expect(router.replace).not.toHaveBeenCalled(); // the root stack's pairing guard opens Welcome
      expect(store.clear).toHaveBeenCalled();
    });

    test('/api/core/me without a device (PC forgot this token) finishes locally, no DELETE', async () => {
      const alert = spyAlert();
      const m = mocks({
        'GET /api/settings/devices': () => new Promise(() => undefined),
        'GET /api/core/me': () => ({ device: null }),
      });
      const del = jest.spyOn(m, 'DELETE /api/settings/devices/:id');
      const store = fakeStore(NO_DEVICE_ID);
      const t = await renderWithApp(withSession(<SettingsHome />, store), { mocks: m });
      await waitFor(() => expect(store.load).toHaveBeenCalled());
      await fireEvent.press(t.getByTestId('row-unpair'));
      await act(() => alert.press('Unpair'));
      await waitFor(() => expect(store.clear).toHaveBeenCalled());
      expect(router.replace).not.toHaveBeenCalled(); // the root stack's pairing guard opens Welcome
      expect(del).not.toHaveBeenCalled();
      expect(alert.spy).toHaveBeenCalledTimes(1); // only the confirmation — no raw JS error alert
    });

    test('without a stored device id it unpairs the device marked current', async () => {
      const alert = spyAlert();
      const m = mocks();
      const del = jest.spyOn(m, 'DELETE /api/settings/devices/:id');
      const store = fakeStore(NO_DEVICE_ID);
      const t = await renderWithApp(withSession(<SettingsHome />, store), { mocks: m });
      await waitFor(() => expect(store.load).toHaveBeenCalled());
      await waitFor(() => expect(within(t.getByTestId('row-devices')).getByText('2')).toBeTruthy());
      await fireEvent.press(t.getByTestId('row-unpair'));
      await act(() => alert.press('Unpair'));
      await waitFor(() => expect(store.clear).toHaveBeenCalled());
      expect(router.replace).not.toHaveBeenCalled(); // the root stack's pairing guard opens Welcome
      expect(del).toHaveBeenCalledWith(expect.objectContaining({ params: { id: 'dev-iphone' } }));
    });

    test('falls back to /api/core/me when the list isn’t loaded', async () => {
      const alert = spyAlert();
      const m = mocks({
        'GET /api/settings/devices': () => new Promise(() => undefined),
      });
      const del = jest.spyOn(m, 'DELETE /api/settings/devices/:id');
      const store = fakeStore(NO_DEVICE_ID);
      const t = await renderWithApp(withSession(<SettingsHome />, store), { mocks: m });
      await waitFor(() => expect(store.load).toHaveBeenCalled());
      await fireEvent.press(t.getByTestId('row-unpair'));
      await act(() => alert.press('Unpair'));
      await waitFor(() => expect(store.clear).toHaveBeenCalled());
      expect(router.replace).not.toHaveBeenCalled(); // the root stack's pairing guard opens Welcome
      expect(del).toHaveBeenCalledWith(expect.objectContaining({ params: { id: 'dev-iphone' } }));
    });
  });
});
