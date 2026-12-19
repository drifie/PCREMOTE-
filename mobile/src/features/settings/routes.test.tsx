/** The settings sheet's routes render the Settings section's screens. */
import { fireEvent } from '@testing-library/react-native';
import { router } from 'expo-router';
import { coreMocks } from '@/core/mocks';
import { DeliveryScreen, DevicesScreen, NotificationsScreen, PcDetailsScreen, SettingsHome } from '@/features/settings';
import { createSettingsMocks } from '@/features/settings/mocks';
import { renderWithApp } from '@/shared/testing';
import DeliveryRoute from '@/app/settings/delivery';
import DevicesRoute from '@/app/settings/devices';
import SettingsRoute from '@/app/settings/index';
import NotificationsRoute from '@/app/settings/notifications';
import PcRoute from '@/app/settings/pc';

jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => undefined), deleteItemAsync: jest.fn(async () => undefined) }));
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
  usePreventRemove: jest.fn(),
  Stack: () => null,
}));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

test('route files map to the section screens', () => {
  expect(SettingsRoute).toBe(SettingsHome);
  expect(PcRoute).toBe(PcDetailsScreen);
  expect(DevicesRoute).toBe(DevicesScreen);
  expect(NotificationsRoute).toBe(NotificationsScreen);
  expect(DeliveryRoute).toBe(DeliveryScreen);
});

test('the Settings sheet route renders', async () => {
  const t = await renderWithApp(<SettingsRoute />, { mocks: { ...coreMocks, ...createSettingsMocks() } });
  await t.findByText('All on');
  expect(t.getByText('Unpair this phone')).toBeTruthy();
});

test.each([
  ['notifications', NotificationsRoute, 'Notifications', 'Allow notifications'],
  ['delivery', DeliveryRoute, 'Connection & delivery', 'Ready'],
])('%s route renders with a back button', async (_name, Route, title, loaded) => {
  const t = await renderWithApp(<Route />, { mocks: { ...coreMocks, ...createSettingsMocks() } });
  await t.findByText(loaded);
  expect(t.getByText(title)).toBeTruthy();
  await fireEvent.press(t.getByLabelText('Back'));
  expect(router.back).toHaveBeenCalled();
  t.queryClient.clear();
});
