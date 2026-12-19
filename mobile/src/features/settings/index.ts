/** Settings section — screens, hooks and query keys (import from '@/features/settings'). */
export { SettingsHome, closeSheet, appVersion } from './SettingsHome';
export { DevicesScreen } from './DevicesScreen';
export { PcDetailsScreen } from './PcDetailsScreen';
export { NotificationsScreen, CATEGORY_LABELS } from './NotificationsScreen';
export { DeliveryScreen, DELIVERY_TITLE } from './DeliveryScreen';
export { FieldRow, type FieldRowProps } from './FieldRow';
export { PairingCodeCard, type PairingCodeCardProps } from './PairingCodeCard';
export { DeviceRow, type DeviceRowProps } from './DeviceRow';
export {
  settingsKeys,
  useDevices,
  useNotificationPrefs,
  useRemoveDevice,
  useCreatePairingCode,
  devicePath,
  pairingDeadline,
  PAIRING_CODE_TTL_MS,
  NOTIFICATION_CATEGORIES,
  type PairedDevice,
  type PairingCode,
  type NotificationPrefs,
  type NotificationCategory,
  type NotificationPrefsPatch,
} from './api';
export { useBarkSettings, useSaveBark, isBarkView, type BarkView, type BarkPatch, type BarkSource } from './bark-api';
export { useUpdateNotificationPrefs, useSendTestNotification, testCategory, applyPrefsPatch, type TestNotificationResult } from './notifications-api';
export { useTestNotification, type TestNotification } from './useTestNotification';
export { useBarkForm, type BarkForm } from './useBarkForm';
export {
  barkSummary,
  barkStatus,
  barkPlace,
  barkServerProblem,
  barkKeyProblem,
  parseBarkUrl,
  describeTestResult,
  maskForDisplay,
  DEFAULT_BARK_SERVER,
} from './bark-format';
export { useSettingsLive } from './useSettingsLive';
export { useLockToggle, useBiometrics, type LockToggle, type Biometrics } from './useLockToggle';
export { useUnpair, type Unpair } from './useUnpair';
export { useCountdown } from './useCountdown';
export { notificationsSummary, connectionLine, deviceSubtitle, isTailscaleHost, spacedCode, mmss, addressLabel } from './format';
