import { act, render } from '@testing-library/react-native';
import { AppState, Text, type AppStateStatus } from 'react-native';
import { useScreenActive } from './useScreenActive';

/** Route focus as expo-router's useIsFocused() reports it (screens render bare here; a real navigator drives it in
 *  useScreenActive.router.test.tsx). */
const mockFocus = { current: true };
jest.mock('expo-router', () => ({ useIsFocused: () => mockFocus.current }));

let mockLock: { status: 'checking' | 'locked' | 'unlocked'; covered: boolean } = { status: 'unlocked', covered: false };
jest.mock('@/core/lock', () => ({
  useLock: () => mockLock,
  isLockOpen: (l: { status: string; covered: boolean }) => l.status === 'unlocked' && !l.covered,
}));

function Probe() {
  return <Text testID="probe">{useScreenActive() ? 'active' : 'idle'}</Text>;
}

let appListener: ((s: AppStateStatus) => void) | null = null;
beforeEach(() => {
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
    appListener = fn as (s: AppStateStatus) => void;
    return { remove: jest.fn() } as never;
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  appListener = null;
  mockLock = { status: 'unlocked', covered: false };
  mockFocus.current = true;
});

test('active while the route is focused and follows the app state', async () => {
  const t = await render(<Probe />);
  expect(t.getByTestId('probe')).toHaveTextContent('active');
  await act(async () => appListener?.('background'));
  expect(t.getByTestId('probe')).toHaveTextContent('idle');
  await act(async () => appListener?.('active'));
  expect(t.getByTestId('probe')).toHaveTextContent('active');
});

test('follows route focus / blur (useIsFocused)', async () => {
  mockFocus.current = false;
  const t = await render(<Probe />);
  expect(t.getByTestId('probe')).toHaveTextContent('idle');
  mockFocus.current = true;
  await t.rerender(<Probe />);
  expect(t.getByTestId('probe')).toHaveTextContent('active');
  mockFocus.current = false;
  await t.rerender(<Probe />);
  expect(t.getByTestId('probe')).toHaveTextContent('idle');
});

test('pauses behind the Face ID lock screen and the privacy cover (AppState is "active" there too)', async () => {
  const t = await render(<Probe />);
  expect(t.getByTestId('probe')).toHaveTextContent('active');
  mockLock = { status: 'locked', covered: false };
  await t.rerender(<Probe />);
  expect(t.getByTestId('probe')).toHaveTextContent('idle');
  mockLock = { status: 'unlocked', covered: true };
  await t.rerender(<Probe />);
  expect(t.getByTestId('probe')).toHaveTextContent('idle');
  mockLock = { status: 'checking', covered: false };
  await t.rerender(<Probe />);
  expect(t.getByTestId('probe')).toHaveTextContent('idle');
  mockLock = { status: 'unlocked', covered: false };
  await t.rerender(<Probe />);
  expect(t.getByTestId('probe')).toHaveTextContent('active');
});
