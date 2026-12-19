/** Core Face ID lock — import from '@/core/lock'. The on/off pref lives in '@/shared/prefs' (Settings' switch). */
export { LockProvider, useLock, getLockStatus, onLockStatus, whenUnlocked, withSystemPrompt, LOCK_AFTER_MS, type LockControl, type LockStatus, type LockProviderProps } from './LockProvider';
export { LockOverlay } from './LockOverlay';
export { useAnnounce, isOpen as isLockOpen } from './announce';
export { deviceBiometrics, createDemoBiometrics, biometryName, biometryIcon, type BiometricAuth, type BiometryKind, type AuthResult } from './biometrics';
