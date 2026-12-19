/**
 * Face ID lock: cold start, background > 60 s, auto prompt, button, failures, no-biometrics, privacy cover, deep-link wait.
 * Side effects mocked: biometrics (fake BiometricAuth), AppState (captured listener), PcStore (memory), prefs (isEnabled).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Pressable, Text, AppState, Keyboard, type AppStateStatus } from 'react-native';
import { ConnectionContext } from '@/shared/events';
import { PcSessionProvider, usePcSession } from '../api/session';
import type { PcRecord, PcStoreLike } from '../api/store';
import { emitUnpaired } from '../api/unpaired';
import type { AuthResult, BiometricAuth, BiometryKind } from './biometrics';
import { toast, ToastHost } from '../ui/Toast';
import { getLockStatus, LockProvider, useLock, whenUnlocked, withSystemPrompt } from './LockProvider';
import { LockOverlay } from './LockOverlay';
import { useAnnounce } from './announce';
import type { ReactNode } from 'react';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 3,
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const mockStatusBars: string[] = [];
jest.mock('expo-status-bar', () => ({
  StatusBar: ({ style }: { style: string }) => {
    mockStatusBars.push(style);
    return null;
  },
}));

const PC: PcRecord = { baseUrl: 'http://laptop:7420', token: 'tok', deviceId: 'd1', pcName: 'LAPTOP' };

function memoryStore(initial: PcRecord | null): PcStoreLike {
  let saved = initial;
  return { load: jest.fn(async () => saved), save: jest.fn(async (p: PcRecord) => void (saved = p)), clear: jest.fn(async () => void (saved = null)) };
}

function fakeAuth(kind: BiometryKind | null, results: AuthResult[] = [{ success: true }]) {
  const queue = [...results];
  return {
    check: jest.fn(async () => kind),
    authenticate: jest.fn(async (): Promise<AuthResult> => queue.shift() ?? { success: true }),
  } satisfies BiometricAuth;
}

let appStateListener: ((s: AppStateStatus) => void) | null = null;
let clock = 1_000_000;

beforeEach(() => {
  appStateListener = null;
  clock = 1_000_000;
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, fn) => {
    if (type === 'change') appStateListener = fn as (s: AppStateStatus) => void;
    return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => jest.restoreAllMocks());

async function goTo(state: AppStateStatus) {
  (AppState as { currentState: string }).currentState = state;
  await act(async () => appStateListener?.(state));
}

function SignButtons() {
  const s = usePcSession();
  const lock = useLock();
  return (
    <>
      <Text testID="lock-status">{lock.status}</Text>
      <Pressable onPress={() => s.signIn(PC)}>
        <Text>sign in</Text>
      </Pressable>
    </>
  );
}

async function renderLock(opts: { pc?: PcRecord | null; auth?: BiometricAuth; enabled?: boolean; isEnabled?: () => Promise<boolean>; extra?: ReactNode } = {}) {
  const auth = opts.auth ?? fakeAuth('face');
  const qc = new QueryClient();
  const t = await render(
    <QueryClientProvider client={qc}>
      <PcSessionProvider store={memoryStore(opts.pc === undefined ? PC : opts.pc)} mock={false}>
        <ConnectionContext.Provider value={{ state: 'online', pcName: 'LAPTOP', detail: null }}>
          <LockProvider auth={auth} now={() => clock} isEnabled={opts.isEnabled ?? (async () => opts.enabled ?? true)}>
            <Text>App content</Text>
            <SignButtons />
            {opts.extra}
            <LockOverlay overlay={false} />
          </LockProvider>
        </ConnectionContext.Provider>
      </PcSessionProvider>
    </QueryClientProvider>,
  );
  return { ...t, auth };
}

function Announcer() {
  const announce = useAnnounce();
  return (
    <Pressable onPress={() => announce('Allow this command? npm test')} testID="announce">
      <Text>announce</Text>
    </Pressable>
  );
}

describe('announcements respect the lock (VoiceOver must not read protected content on a locked phone)', () => {
  test('locked: nothing is read aloud; the latest text is spoken once unlocked', async () => {
    const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    speak.mockClear();
    const auth = fakeAuth('face', [{ success: false, error: 'user_cancel' }, { success: true }]);
    await renderLock({ auth, extra: <Announcer /> });
    await screen.findByTestId('lock-screen');
    await act(() => fireEvent.press(screen.getByTestId('announce')));
    expect(speak).not.toHaveBeenCalledWith('Allow this command? npm test');
    await act(() => fireEvent.press(screen.getByTestId('unlock-button')));
    expect(speak).toHaveBeenCalledWith('Allow this command? npm test');
    expect(speak.mock.calls.filter((c) => c[0] === 'Allow this command? npm test')).toHaveLength(1);
  });

  test('unlocked: spoken at once; under the privacy cover: held', async () => {
    const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    speak.mockClear();
    await renderLock({ auth: fakeAuth('face', [{ success: true }]), extra: <Announcer /> });
    await screen.findByText('unlocked');
    const said = () => speak.mock.calls.filter((c) => c[0] === 'Allow this command? npm test').length;
    await act(() => fireEvent.press(screen.getByTestId('announce')));
    expect(said()).toBe(1);
    await goTo('inactive'); // privacy cover
    await act(() => fireEvent.press(screen.getByTestId('announce')));
    expect(said()).toBe(1);
    await goTo('active');
    expect(said()).toBe(2);
  });
});

test('the lock screen sets a dark status bar (readable over the light blur, even above the dark media viewer)', async () => {
  mockStatusBars.length = 0;
  await renderLock({ auth: fakeAuth('face', [{ success: false, error: 'user_cancel' }]) });
  await screen.findByTestId('lock-screen');
  expect(mockStatusBars).toContain('dark');
});

describe('cold start', () => {
  test('paired + Face ID enrolled → locked, asks for Face ID once automatically', async () => {
    const auth = fakeAuth('face', [{ success: false, error: 'user_cancel' }]);
    await renderLock({ auth });
    expect(await screen.findByTestId('lock-screen')).toBeTruthy();
    expect(screen.getByText('Locked')).toBeTruthy();
    expect(screen.getByText('Unlock to control LAPTOP')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unlock with Face ID' })).toBeTruthy();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
    // a cancel shows no error and keeps the lock
    expect(screen.queryByTestId('lock-message')).toBeNull();
    expect(getLockStatus()).toBe('locked');
  });

  test('the button unlocks and the overlay disappears', async () => {
    const auth = fakeAuth('face', [{ success: false, error: 'user_cancel' }, { success: true }]);
    await renderLock({ auth });
    await screen.findByTestId('lock-screen');
    await act(() => fireEvent.press(screen.getByTestId('unlock-button')));
    expect(screen.queryByTestId('lock-screen')).toBeNull();
    expect(screen.getByTestId('lock-status').props.children).toBe('unlocked');
    expect(auth.authenticate).toHaveBeenCalledTimes(2);
  });

  test('successful automatic Face ID never shows the button for long', async () => {
    await renderLock({ auth: fakeAuth('face', [{ success: true }]) });
    await screen.findByText('unlocked');
    expect(screen.queryByTestId('lock-screen')).toBeNull();
  });

  test('Touch ID wording', async () => {
    await renderLock({ auth: fakeAuth('touch', [{ success: false, error: 'user_cancel' }]) });
    expect(await screen.findByRole('button', { name: 'Unlock with Touch ID' })).toBeTruthy();
  });

  test('lock turned off in Settings → no lock, no prompt', async () => {
    const auth = fakeAuth('face');
    await renderLock({ auth, enabled: false });
    await screen.findByText('unlocked');
    expect(auth.authenticate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('lock-screen')).toBeNull();
  });

  test('locking dismisses the keyboard (a focused field must not type behind the lock screen)', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    await renderLock({ auth: fakeAuth('face', [{ success: false, error: 'user_cancel' }]) });
    await screen.findByTestId('lock-screen');
    expect(dismiss).toHaveBeenCalled();
  });

  test('a failed Face ID pref read fails closed: still locks', async () => {
    const auth = fakeAuth('face', [{ success: false, error: 'user_cancel' }]);
    await renderLock({ auth, isEnabled: () => Promise.reject(new Error('keychain')) });
    expect(await screen.findByTestId('lock-screen')).toBeTruthy();
    expect(getLockStatus()).toBe('locked');
  });

  test('no biometrics enrolled → no lock', async () => {
    const auth = fakeAuth(null);
    await renderLock({ auth });
    await screen.findByText('unlocked');
    expect(auth.authenticate).not.toHaveBeenCalled();
  });

  test('not paired → never locks (Welcome must be usable), and pairing during this run does not lock', async () => {
    const auth = fakeAuth('face');
    await renderLock({ auth, pc: null });
    await screen.findByText('unlocked');
    await act(() => fireEvent.press(screen.getByText('sign in')));
    expect(screen.getByTestId('lock-status').props.children).toBe('unlocked');
    expect(auth.authenticate).not.toHaveBeenCalled();
  });

  test('while the saved PC loads an opaque cover hides the app', async () => {
    const store: PcStoreLike = { load: () => new Promise(() => undefined), save: jest.fn(), clear: jest.fn() };
    await render(
      <QueryClientProvider client={new QueryClient()}>
        <PcSessionProvider store={store} mock={false}>
          <LockProvider auth={fakeAuth('face')} isEnabled={async () => true}>
            <LockOverlay overlay={false} />
          </LockProvider>
        </PcSessionProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('lock-checking')).toBeTruthy();
  });
});

describe('failures', () => {
  test('a failed Face ID says so; lockout explains the passcode', async () => {
    const auth = fakeAuth('face', [{ success: false, error: 'authentication_failed' }, { success: false, error: 'lockout' }]);
    await renderLock({ auth });
    expect((await screen.findByTestId('lock-message')).props.children).toBe('Face ID didn’t work. Try again.');
    await act(() => fireEvent.press(screen.getByTestId('unlock-button')));
    expect(screen.getByTestId('lock-message').props.children).toMatch(/locked after too many tries/);
  });

  test('biometrics removed meanwhile (not_enrolled, re-check finds none) → no lock', async () => {
    const auth = fakeAuth('face', [{ success: false, error: 'not_enrolled' }]);
    auth.check.mockResolvedValueOnce('face').mockResolvedValueOnce(null);
    await renderLock({ auth });
    await screen.findByText('unlocked');
  });

  test('a throwing authenticate() is treated as a failure, not a crash', async () => {
    const auth = fakeAuth('face');
    auth.authenticate.mockRejectedValueOnce(new Error('boom'));
    await renderLock({ auth });
    expect((await screen.findByTestId('lock-message')).props.children).toBe('Face ID didn’t work. Try again.');
  });

  test('token revoked while locked → unlocked (back to Welcome)', async () => {
    await renderLock({ auth: fakeAuth('face', [{ success: false, error: 'user_cancel' }]) });
    await screen.findByTestId('lock-screen');
    await act(async () => emitUnpaired());
    expect(screen.queryByTestId('lock-screen')).toBeNull();
  });
});

describe('background', () => {
  async function unlocked(auth = fakeAuth('face', [{ success: true }])) {
    const t = await renderLock({ auth });
    await screen.findByText('unlocked');
    return t;
  }

  test('privacy cover while in the background; back within 60 s → no lock', async () => {
    const { auth } = await unlocked();
    await goTo('inactive');
    await goTo('background');
    expect(screen.getByTestId('privacy-cover')).toBeTruthy();
    clock += 59_000;
    await goTo('active');
    expect(screen.queryByTestId('privacy-cover')).toBeNull();
    expect(screen.getByTestId('lock-status').props.children).toBe('unlocked');
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
  });

  test('the cover goes up already on "inactive" (before the app-switcher snapshot) and comes down on "active"', async () => {
    const { auth } = await unlocked();
    await goTo('inactive');
    expect(screen.getByTestId('privacy-cover')).toBeTruthy();
    await goTo('active');
    expect(screen.queryByTestId('privacy-cover')).toBeNull();
    expect(screen.getByTestId('lock-status').props.children).toBe('unlocked');
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
  });

  test('a system prompt the app raises itself (Face ID to turn the lock off, Allow Paste) → no cover flash', async () => {
    await unlocked();
    let answer!: (v: string) => void;
    const done = withSystemPrompt(() => new Promise<string>((r) => (answer = r)));
    await goTo('inactive');
    expect(screen.queryByTestId('privacy-cover')).toBeNull();
    // really leaving the app while it is up still covers
    await goTo('background');
    expect(screen.getByTestId('privacy-cover')).toBeTruthy();
    await goTo('active');
    await act(async () => answer('ok'));
    expect(await done).toBe('ok');
    // after the prompt, 'inactive' covers again
    await goTo('inactive');
    expect(screen.getByTestId('privacy-cover')).toBeTruthy();
  });

  test('withSystemPrompt passes errors through and still ends the prompt', async () => {
    await unlocked();
    await expect(withSystemPrompt(() => Promise.reject(new Error('denied')))).rejects.toThrow('denied');
    await goTo('inactive');
    expect(screen.getByTestId('privacy-cover')).toBeTruthy();
  });

  test('no cover on "inactive" while locked (Face ID prompts) — the lock screen stays', async () => {
    await renderLock({ auth: fakeAuth('face', [{ success: false, error: 'user_cancel' }]) });
    await screen.findByTestId('lock-screen');
    await goTo('inactive');
    expect(screen.getByTestId('lock-screen')).toBeTruthy();
    expect(screen.queryByTestId('privacy-cover')).toBeNull();
  });

  test('back after more than 60 s → locked, keyboard dismissed and Face ID asked again', async () => {
    const auth = fakeAuth('face', [{ success: true }, { success: false, error: 'user_cancel' }]);
    await unlocked(auth);
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    await goTo('background');
    clock += 61_000;
    await goTo('active');
    expect(await screen.findByTestId('lock-screen')).toBeTruthy();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(auth.authenticate).toHaveBeenCalledTimes(2);
  });

  test('back within 60 s keeps the keyboard (and the field it belongs to)', async () => {
    await unlocked();
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    await goTo('background');
    clock += 30_000;
    await goTo('active');
    expect(dismiss).not.toHaveBeenCalled();
  });

  test('Face ID prompts only make the app inactive — that never counts as leaving or loops the prompt', async () => {
    const auth = fakeAuth('face', [{ success: false, error: 'user_cancel' }]);
    await renderLock({ auth });
    await screen.findByTestId('lock-screen');
    await goTo('inactive');
    await goTo('active');
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
  });

  test('locked, leave, come back → asks again', async () => {
    const auth = fakeAuth('face', [{ success: false, error: 'user_cancel' }, { success: false, error: 'user_cancel' }]);
    await renderLock({ auth });
    await screen.findByTestId('lock-screen');
    await goTo('background');
    clock += 5_000;
    await goTo('active');
    expect(auth.authenticate).toHaveBeenCalledTimes(2);
  });

  test('cold start while not yet active: the prompt waits for the first "active"', async () => {
    (AppState as { currentState: string }).currentState = 'inactive';
    const auth = fakeAuth('face', [{ success: false, error: 'user_cancel' }]);
    await renderLock({ auth });
    await screen.findByTestId('lock-screen');
    expect(auth.authenticate).not.toHaveBeenCalled();
    await goTo('active');
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
  });
});

test('whenUnlocked() resolves once the person unlocks (deep links wait for it)', async () => {
  const auth = fakeAuth('face', [{ success: false, error: 'user_cancel' }, { success: true }]);
  await renderLock({ auth });
  await screen.findByTestId('lock-screen');
  let done = false;
  void whenUnlocked().then(() => {
    done = true;
  });
  await act(async () => undefined);
  expect(done).toBe(false);
  await act(() => fireEvent.press(screen.getByTestId('unlock-button')));
  expect(done).toBe(true);
});

describe('toasts never show over the lock', () => {
  async function renderWithToasts(auth: BiometricAuth) {
    await render(
      <QueryClientProvider client={new QueryClient()}>
        <PcSessionProvider store={memoryStore(PC)} mock={false}>
          <ConnectionContext.Provider value={{ state: 'online', pcName: 'LAPTOP', detail: null }}>
            <LockProvider auth={auth} now={() => clock} isEnabled={async () => true}>
              <SignButtons />
              <LockOverlay overlay={false} />
              <ToastHost overlay={false} />
            </LockProvider>
          </ConnectionContext.Provider>
        </PcSessionProvider>
      </QueryClientProvider>,
    );
  }
  afterEach(() => act(() => toast.dismiss()));

  test('locked: a toast is neither shown nor read out; it appears once unlocked', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    await renderWithToasts(fakeAuth('face', [{ success: false, error: 'user_cancel' }, { success: true }]));
    await screen.findByTestId('lock-screen');
    await act(async () => void toast.error('Claude stopped with an error', 'secret result text'));
    expect(screen.queryByTestId('toast')).toBeNull();
    expect(announce).not.toHaveBeenCalledWith(expect.stringContaining('secret result text'));
    await act(() => fireEvent.press(screen.getByTestId('unlock-button')));
    expect(screen.getByTestId('toast')).toBeTruthy();
    expect(announce).toHaveBeenCalledWith('Claude stopped with an error. secret result text');
  });

  test('privacy cover up: no toast either', async () => {
    await renderWithToasts(fakeAuth('face', [{ success: true }]));
    await screen.findByText('unlocked');
    await goTo('inactive');
    await act(async () => void toast.info('Backup finished'));
    expect(screen.queryByTestId('toast')).toBeNull();
    await goTo('active');
    expect(screen.getByTestId('toast')).toBeTruthy();
  });
});
