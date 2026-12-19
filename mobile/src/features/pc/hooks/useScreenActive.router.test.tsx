/**
 * useScreenActive under a real expo-router stack (no mocked useIsFocused): the screen underneath a pushed route goes
 * idle, and comes back when that route is popped. The lock is mocked open; the app is in the foreground.
 */
import { router, Stack } from 'expo-router';
import { act, renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';
import { useScreenActive } from './useScreenActive';

jest.mock('@/core/lock', () => ({
  useLock: () => ({ status: 'unlocked', covered: false }),
  isLockOpen: (l: { status: string; covered: boolean }) => l.status === 'unlocked' && !l.covered,
}));

function Probe() {
  return <Text testID="probe">{useScreenActive() ? 'active' : 'idle'}</Text>;
}

function Layout() {
  return <Stack />;
}

/** Stands in for a screen pushed on top (like Screen Peek over the PC tab). */
function Other() {
  return <Text>Other screen</Text>;
}

test('follows real route focus: idle under a pushed screen, active again after going back', async () => {
  await renderRouter({ _layout: Layout, index: Probe, 'pc-screen': Other }, { initialUrl: '/' });
  expect(await screen.findByTestId('probe')).toHaveTextContent('active');
  await act(async () => router.push('/pc-screen'));
  expect(await screen.findByText('Other screen')).toBeTruthy();
  expect(screen.getByTestId('probe', { includeHiddenElements: true })).toHaveTextContent('idle');
  await act(async () => router.back());
  expect(screen).toHavePathname('/');
  expect(screen.getByTestId('probe')).toHaveTextContent('active');
});
