import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { TextInput } from 'react-native';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { renderWithApp as renderShared } from '@/shared/testing';
import { DeliveryScreen, DELIVERY_TITLE } from './DeliveryScreen';
import { barkViewOf, createSettingsMocks, MOCK_BARK_KEY, type SettingsMockOptions } from './mocks';
import { spyAlert, withSession } from './test-helpers';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
/**
 * A tiny stand-in for React Navigation's removal prevention: usePreventRemove records the screen's latest wish,
 * and `mockLeave` is any way of leaving (router.back, an edge swipe, swiping the sheet down).
 */
const mockNav = {
  prevent: false,
  onPrevented: undefined as undefined | ((o: { data: { action: { type: string } }; repeat: () => void }) => void),
  left: [] as string[],
};
function mockLeave(type: string) {
  const leave = () => mockNav.left.push(type);
  if (mockNav.prevent && mockNav.onPrevented) mockNav.onPrevented({ data: { action: { type } }, repeat: leave });
  else if (!mockNav.prevent) leave();
}
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: jest.fn(() => ({})),
  usePreventRemove: (prevent: boolean, cb: typeof mockNav.onPrevented) => {
    mockNav.prevent = prevent;
    mockNav.onPrevented = cb;
  },
}));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

function mocks(opts: SettingsMockOptions = {}, extra: MockHandlers = {}): MockHandlers {
  return { ...createSettingsMocks(opts), ...extra };
}

const clients: { clear(): void }[] = [];
async function renderWithApp(...args: Parameters<typeof renderShared>) {
  const t = await renderShared(...args);
  clients.push(t.queryClient);
  return t;
}

type T = Awaited<ReturnType<typeof renderWithApp>>;
const ready = (t: T) => t.findByText('Ready');
const saveDisabled = (t: T) => t.getByTestId('delivery-save').props.accessibilityState?.disabled;

let success: jest.SpyInstance;
let error: jest.SpyInstance;
let info: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockNav.prevent = false;
  mockNav.onPrevented = undefined;
  mockNav.left = [];
  (router.back as jest.Mock).mockImplementation(() => mockLeave('GO_BACK'));
  success = jest.spyOn(toast, 'success').mockReturnValue(0);
  error = jest.spyOn(toast, 'error').mockReturnValue(0);
  info = jest.spyOn(toast, 'info').mockReturnValue(0);
});

afterEach(() => {
  for (const c of clients.splice(0)) c.clear();
  jest.restoreAllMocks();
});

describe('Connection & delivery', () => {
  test('shows the Bark status, the saved server, the key only masked, the how-to and the connection', async () => {
    const t = await renderWithApp(withSession(<DeliveryScreen />), { mocks: mocks() });
    await ready(t);
    expect(t.getByText(DELIVERY_TITLE)).toBeTruthy();
    expect(t.getByText('Notifications go out through Bark on this PC.')).toBeTruthy();
    expect(t.getByTestId('field-server').props.value).toBe('http://localhost:8080');
    const key = t.getByTestId('field-key');
    expect(key.props.value).toBe('');
    expect(key.props.placeholder).toBe('Saved · ••••St12');
    expect(key.props.secureTextEntry).toBe(true);
    expect(t.queryByText(new RegExp(MOCK_BARK_KEY))).toBeNull();
    expect(t.getByText('How to set it up')).toBeTruthy();
    expect(t.getByLabelText(/^Step 1\. Install Bark/)).toBeTruthy();
    expect(
      t.getByText('The default server, api.day.app, works as is. A self-hosted Bark server on LAPTOP or your tailnet works too.'),
    ).toBeTruthy();
    expect(t.getByText('Online via Tailscale')).toBeTruthy();
    expect(t.getByTestId('row-remove-key')).toBeTruthy();
    expect(saveDisabled(t)).toBe(true);
  });

  test('not set up: grey status, paste placeholder, no Remove row', async () => {
    const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks({ bark: { server: '', deviceKey: '' } }) });
    await t.findByText('Not set up');
    expect(t.getByText('Add your Bark key below so LAPTOP can reach this iPhone.')).toBeTruthy();
    expect(t.getByTestId('field-key').props.placeholder).toBe('Paste your Bark key or URL');
    expect(t.getByTestId('field-server').props.placeholder).toBe('https://api.day.app');
    expect(t.queryByTestId('row-remove-key')).toBeNull();
  });

  test('values from the PC’s config.json show as placeholders', async () => {
    const view = { ...barkViewOf({ server: '', deviceKey: '' }), configured: true, ready: true, source: { server: 'config' as const, deviceKey: 'config' as const } };
    const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks({}, { 'GET /api/settings/bark': () => view }) });
    await ready(t);
    expect(t.getByTestId('field-server').props.placeholder).toBe('From the PC’s config');
    expect(t.getByTestId('field-key').props.placeholder).toBe('From the PC’s config');
    expect(t.getByText('Notifications go out through Bark via the server in LAPTOP’s config.')).toBeTruthy();
  });

  test('skeleton while loading', async () => {
    const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks({}, { 'GET /api/settings/bark': () => new Promise(() => undefined) }) });
    expect(t.getAllByTestId('skeleton').length).toBeGreaterThan(0);
    expect(t.queryByTestId('field-key')).toBeNull();
  });

  test('error state with retry', async () => {
    let fail = true;
    const base = createSettingsMocks();
    const t = await renderWithApp(<DeliveryScreen />, {
      mocks: {
        ...base,
        'GET /api/settings/bark': (req) => {
          if (fail) throw new ApiError(0, 'network', 'Network request failed');
          return base['GET /api/settings/bark'](req);
        },
      },
    });
    await t.findByText('Couldn’t load delivery settings');
    expect(t.getByText(/Can’t reach LAPTOP/)).toBeTruthy();
    expect(t.getByTestId('row-connection')).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByTestId('retry-button'));
    await ready(t);
  });

  test('the connection row opens This PC', async () => {
    const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
    await fireEvent.press(t.getByTestId('row-connection'));
    expect(router.push).toHaveBeenCalledWith('/settings/pc');
  });

  describe('editing and saving', () => {
    test('a new key: Save sends only the key, then the field empties and the masked key updates', async () => {
      const m = mocks();
      const put = jest.spyOn(m, 'PUT /api/settings/bark');
      const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-key'), ' NewKey_123456789 ');
      expect(saveDisabled(t)).toBe(false);
      await fireEvent.press(t.getByTestId('delivery-save'));
      await waitFor(() => expect(success).toHaveBeenCalledWith('Delivery saved'));
      expect(put).toHaveBeenCalledTimes(1);
      expect(put.mock.calls[0][0].body).toEqual({ deviceKey: 'NewKey_123456789' });
      await waitFor(() => expect(t.getByTestId('field-key').props.value).toBe(''));
      expect(t.getByTestId('field-key').props.placeholder).toBe('Saved · ••••6789');
      expect(saveDisabled(t)).toBe(true);
    });

    test('the public api.day.app server saves and is ready as is (no proxy needed)', async () => {
      const m = mocks();
      const put = jest.spyOn(m, 'PUT /api/settings/bark');
      const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-server'), 'https://api.day.app');
      await fireEvent.press(t.getByTestId('delivery-save'));
      await t.findByText('Notifications go out through Bark via api.day.app.');
      expect(put.mock.calls[0][0].body).toEqual({ server: 'https://api.day.app' });
      expect(t.getByText('Ready')).toBeTruthy();
      expect(t.queryByText(/proxy/i)).toBeNull();
    });

    test('typing the saved value back is not a change', async () => {
      const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-server'), 'http://localhost:8080 ');
      expect(saveDisabled(t)).toBe(true);
    });

    test('an invalid server is caught on the phone: red label, footer, no request', async () => {
      const m = mocks();
      const put = jest.spyOn(m, 'PUT /api/settings/bark');
      const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-server'), 'api.day.app');
      await fireEvent.press(t.getByTestId('delivery-save'));
      await t.findByText('Server: Start with https:// (or http://), like https://api.day.app');
      expect(t.getByLabelText('Server, needs fixing')).toBeTruthy();
      expect(put).not.toHaveBeenCalled();
    });

    test('an invalid key shows its problem after leaving the field', async () => {
      const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-key'), 'not a key!');
      expect(t.queryByText(/^Device key:/)).toBeNull();
      await fireEvent(t.getByTestId('field-key'), 'blur');
      await t.findByText('Device key: A Bark key has only letters, digits, “-” and “_”.');
    });

    test('pasting the whole Bark URL fills in server and key', async () => {
      const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks({ bark: { server: '', deviceKey: '' } }) });
      await t.findByText('Not set up');
      await fireEvent.changeText(t.getByTestId('field-key'), 'https://api.day.app/Zx9Yw8Vu7Ts6/Hello');
      expect(t.getByTestId('field-key').props.value).toBe('Zx9Yw8Vu7Ts6');
      expect(t.getByTestId('field-server').props.value).toBe('https://api.day.app');
      expect(info).toHaveBeenCalledWith('Filled in from your Bark URL', 'Server and key were picked out of it.');
    });

    test('Show / Hide reveals what is being typed', async () => {
      const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
      await ready(t);
      expect(t.queryByTestId('field-key-reveal')).toBeNull();
      await fireEvent.changeText(t.getByTestId('field-key'), 'SecretKey123');
      await fireEvent.press(t.getByLabelText('Show Device key'));
      expect(t.getByTestId('field-key').props.secureTextEntry).toBe(false);
      await fireEvent.press(t.getByLabelText('Hide Device key'));
      expect(t.getByTestId('field-key').props.secureTextEntry).toBe(true);
    });

    test('the PC rejecting it keeps the edits and says why', async () => {
      const t = await renderWithApp(<DeliveryScreen />, {
        mocks: mocks({}, {
          'PUT /api/settings/bark': () => {
            throw new ApiError(400, 'invalid_request', '"server" must not contain a user name or password');
          },
        }),
      });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-key'), 'Key12345');
      await fireEvent.press(t.getByTestId('delivery-save'));
      await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t save', '"server" must not contain a user name or password'));
      expect(t.getByTestId('field-key').props.value).toBe('Key12345');
      expect(saveDisabled(t)).toBe(false);
    });

    test('shows a spinner in place of Save while saving', async () => {
      let release: (() => void) | undefined;
      const base = createSettingsMocks();
      const t = await renderWithApp(<DeliveryScreen />, {
        mocks: {
          ...base,
          'PUT /api/settings/bark': (req) =>
            new Promise((resolve) => {
              release = () => resolve(base['PUT /api/settings/bark'](req));
            }),
        },
      });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-key'), 'Key12345');
      await fireEvent.press(t.getByTestId('delivery-save'));
      await t.findByTestId('delivery-saving');
      await act(async () => release!());
      await t.findByTestId('delivery-save');
    });
  });

  describe('back with unsaved edits', () => {
    test('clean: just goes back', async () => {
      const alert = spyAlert();
      const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
      await ready(t);
      await fireEvent.press(t.getByLabelText('Back'));
      expect(router.back).toHaveBeenCalled();
      expect(mockNav.left).toEqual(['GO_BACK']);
      expect(alert.spy).not.toHaveBeenCalled();
    });

    test('dirty: asks first; Keep editing stays, Discard leaves', async () => {
      const alert = spyAlert();
      const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-key'), 'Key12345');
      expect(mockNav.prevent).toBe(true);
      await fireEvent.press(t.getByLabelText('Back'));
      expect(alert.title()).toBe('Discard changes?');
      await act(() => alert.press('Keep editing'));
      expect(mockNav.left).toEqual([]);
      await fireEvent.press(t.getByLabelText('Back'));
      await act(() => alert.press('Discard'));
      expect(mockNav.left).toEqual(['GO_BACK']);
    });

    test('dirty: a swipe back or swiping the sheet down is held too', async () => {
      const alert = spyAlert();
      const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-server'), 'http://localhost:9090');
      await act(async () => mockLeave('POP'));
      expect(alert.title()).toBe('Discard changes?');
      await act(() => alert.press('Keep editing'));
      expect(mockNav.left).toEqual([]);
      await act(async () => mockLeave('POP'));
      await act(() => alert.press('Discard'));
      expect(mockNav.left).toEqual(['POP']);
    });

    test('after saving, leaving is not held', async () => {
      const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
      await ready(t);
      await fireEvent.changeText(t.getByTestId('field-key'), 'Key12345');
      expect(mockNav.prevent).toBe(true);
      await fireEvent.press(t.getByTestId('delivery-save'));
      await waitFor(() => expect(success).toHaveBeenCalledWith('Delivery saved'));
      await waitFor(() => expect(mockNav.prevent).toBe(false));
    });
  });

  test('Next on the Server field moves to Device key', async () => {
    const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
    await ready(t);
    const server = t.getByTestId('field-server');
    expect(server.props.returnKeyType).toBe('next');
    expect(server.props.submitBehavior).toBe('submit');
    // jest's TextInput is a class whose focus() does nothing; spy on it to see which field gets focus.
    const focus = jest.spyOn(TextInput.prototype as unknown as { focus: () => void }, 'focus');
    await fireEvent(server, 'submitEditing');
    expect(focus).toHaveBeenCalledTimes(1);
    expect((focus.mock.contexts[0] as { props: { testID?: string } }).props.testID).toBe('field-key');
  });

  describe('test notification', () => {
    test('sends a test with the saved settings', async () => {
      const m = mocks();
      const post = jest.spyOn(m, 'POST /api/settings/notifications/test');
      const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
      await ready(t);
      await waitFor(() => expect(t.getByTestId('row-test').props.accessibilityState).toMatchObject({ disabled: false }));
      await fireEvent.press(t.getByTestId('row-test'));
      await waitFor(() => expect(success).toHaveBeenCalledWith('Test sent', expect.any(String)));
      expect(post).toHaveBeenCalledWith(expect.objectContaining({ body: { category: 'claude_finished' } }));
    });

    test('with unsaved edits it saves first, then tests', async () => {
      const m = mocks({ bark: { server: '', deviceKey: '' } });
      const put = jest.spyOn(m, 'PUT /api/settings/bark');
      const post = jest.spyOn(m, 'POST /api/settings/notifications/test');
      const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
      await t.findByText('Not set up');
      await fireEvent.changeText(t.getByTestId('field-server'), 'http://localhost:8080');
      await fireEvent.changeText(t.getByTestId('field-key'), 'Key12345');
      await t.findByText('Save & send test notification');
      await waitFor(() => expect(t.getByTestId('row-test').props.accessibilityState).toMatchObject({ disabled: false }));
      await fireEvent.press(t.getByTestId('row-test'));
      await waitFor(() => expect(success).toHaveBeenCalledWith('Test sent', expect.any(String)));
      expect(put).toHaveBeenCalledWith(expect.objectContaining({ body: { server: 'http://localhost:8080', deviceKey: 'Key12345' } }));
      expect(put.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[0]);
      expect(success).toHaveBeenCalledWith('Delivery saved');
    });

    test('notifications switched off: the test row is greyed out and says why', async () => {
      const m = mocks({ prefs: { enabled: false, categories: { pc_online: true, claude_finished: true, claude_approval: true } } });
      const post = jest.spyOn(m, 'POST /api/settings/notifications/test');
      const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
      await t.findByText('Turn on notifications in Settings › Notifications to send a test.');
      expect(t.getByTestId('row-test').props.accessibilityState).toMatchObject({ disabled: true });
      await fireEvent.press(t.getByTestId('row-test'));
      expect(post).not.toHaveBeenCalled();
    });

    test('switches that failed to load: says the test can’t be sent', async () => {
      const t = await renderWithApp(<DeliveryScreen />, {
        mocks: mocks({}, {
          'GET /api/settings/notifications': () => {
            throw new ApiError(500, 'internal', 'boom');
          },
        }),
      });
      await t.findByText('Couldn’t load your notification switches, so a test can’t be sent.', {}, { timeout: 4000 });
      expect(t.getByTestId('row-test').props.accessibilityState).toMatchObject({ disabled: true });
    });

    test('api.day.app: ready, the test row is on and no proxy note anywhere', async () => {
      const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks({ bark: { server: 'https://api.day.app', deviceKey: MOCK_BARK_KEY } }) });
      await t.findByText('Notifications go out through Bark via api.day.app.');
      await waitFor(() => expect(t.getByTestId('row-test').props.accessibilityState).toMatchObject({ disabled: false }));
      expect(t.queryByText(/proxy/i)).toBeNull();
    });

    test('invalid unsaved edits: no save, no test', async () => {
      const m = mocks();
      const put = jest.spyOn(m, 'PUT /api/settings/bark');
      const post = jest.spyOn(m, 'POST /api/settings/notifications/test');
      const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
      await ready(t);
      await waitFor(() => expect(t.getByTestId('row-test').props.accessibilityState).toMatchObject({ disabled: false }));
      await fireEvent.changeText(t.getByTestId('field-server'), 'nope');
      await fireEvent.press(t.getByTestId('row-test'));
      await t.findByText(/^Server: /);
      expect(put).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
    });
  });

  test('Remove Bark key: confirm → clears it → Not set up', async () => {
    const alert = spyAlert();
    const m = mocks();
    const put = jest.spyOn(m, 'PUT /api/settings/bark');
    const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
    await ready(t);
    await fireEvent.press(t.getByTestId('row-remove-key'));
    expect(alert.title()).toBe('Remove the Bark key?');
    await act(() => alert.press('Remove'));
    await t.findByText('Not set up');
    expect(put.mock.calls[0][0].body).toEqual({ deviceKey: '' });
    expect(success).toHaveBeenCalledWith('Bark key removed');
    await waitFor(() => expect(t.queryByTestId('row-remove-key')).toBeNull());
  });

  test('Remove Bark key with an unsaved server: only the key goes out, the typed server stays and can still be saved', async () => {
    const alert = spyAlert();
    const m = mocks();
    const put = jest.spyOn(m, 'PUT /api/settings/bark');
    const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
    await ready(t);
    await fireEvent.changeText(t.getByTestId('field-server'), 'https://bark.example.ts.net');
    await fireEvent.changeText(t.getByTestId('field-key'), 'Typing123');
    await fireEvent.press(t.getByTestId('row-remove-key'));
    await act(() => alert.press('Remove'));
    await t.findByText('Not set up');
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0].body).toEqual({ deviceKey: '' });
    expect(success).toHaveBeenCalledWith('Bark key removed', 'Your server change isn’t saved yet.');
    expect(t.getByTestId('field-server').props.value).toBe('https://bark.example.ts.net');
    expect(t.getByTestId('field-key').props.value).toBe('');
    expect(saveDisabled(t)).toBe(false);
    // Leaving now still asks first, and Save sends the kept server.
    await fireEvent.press(t.getByTestId('delivery-save'));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(put.mock.calls[1][0].body).toEqual({ server: 'https://bark.example.ts.net' });
  });

  test('Remove → Cancel changes nothing', async () => {
    const alert = spyAlert();
    const m = mocks();
    const put = jest.spyOn(m, 'PUT /api/settings/bark');
    const t = await renderWithApp(<DeliveryScreen />, { mocks: m });
    await ready(t);
    await fireEvent.press(t.getByTestId('row-remove-key'));
    await act(() => alert.press('Cancel'));
    expect(put).not.toHaveBeenCalled();
  });

  test('live: settings.bark.changed from another phone updates the status but keeps what is being typed', async () => {
    const t = await renderWithApp(<DeliveryScreen />, { mocks: mocks() });
    await ready(t);
    await fireEvent.changeText(t.getByTestId('field-key'), 'Typing123');
    await act(() => t.events.emit('settings.bark.changed', barkViewOf({ server: 'https://api.day.app', deviceKey: MOCK_BARK_KEY })));
    await t.findByText('Notifications go out through Bark via api.day.app.');
    expect(t.getByTestId('field-key').props.value).toBe('Typing123');
    expect(t.getByTestId('field-server').props.value).toBe('https://api.day.app');
  });
});
