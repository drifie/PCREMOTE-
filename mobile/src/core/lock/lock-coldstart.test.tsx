/**
 * Cold start, in a fresh module registry (this file's own): a launch URL that asks whenUnlocked() BEFORE
 * LockProvider has mounted must still wait for the lock's decision and the unlock ("deep links wait until unlocked").
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { PcSessionProvider } from '../api/session';
import type { PcRecord, PcStoreLike } from '../api/store';
import type { AuthResult, BiometricAuth } from './biometrics';
import { getLockStatus, LockProvider, whenUnlocked } from './LockProvider';
import { LockOverlay } from './LockOverlay';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 3,
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const PC: PcRecord = { baseUrl: 'http://laptop:7420', token: 'tok', deviceId: 'd1', pcName: 'LAPTOP' };

test('whenUnlocked() asked before the provider mounts resolves only after the unlock', async () => {
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(() => ({ remove: jest.fn() }) as unknown as ReturnType<typeof AppState.addEventListener>);
  expect(getLockStatus()).toBe('checking');
  let done = false;
  void whenUnlocked().then(() => {
    done = true;
  });

  const queue: AuthResult[] = [{ success: false, error: 'user_cancel' }, { success: true }];
  const auth: BiometricAuth = { check: async () => 'face', authenticate: async () => queue.shift() ?? { success: true } };
  const store: PcStoreLike = { load: async () => PC, save: jest.fn(), clear: jest.fn() };
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <PcSessionProvider store={store} mock={false}>
        <LockProvider auth={auth} isEnabled={async () => true}>
          <LockOverlay overlay={false} />
        </LockProvider>
      </PcSessionProvider>
    </QueryClientProvider>,
  );
  await screen.findByTestId('lock-screen');
  expect(done).toBe(false);
  await act(() => fireEvent.press(screen.getByTestId('unlock-button')));
  expect(done).toBe(true);
  jest.restoreAllMocks();
});
