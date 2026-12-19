/**
 * Device-owner authentication through expo-local-authentication, behind a small interface so the lock can be
 * tested and demoed. No biometrics enrolled (or no hardware, or web) → check() is null → the app never locks.
 * authenticate() uses the device-owner policy: Face ID first, the iPhone passcode as the system's own fallback.
 */
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';
import type { IconName } from '../ui/Icon';

export type BiometryKind = 'face' | 'touch' | 'other';

export type AuthResult = LocalAuthentication.LocalAuthenticationResult;

export interface BiometricAuth {
  /** Which biometry would unlock the app, or null when it can't lock (nothing enrolled / unsupported). */
  check(): Promise<BiometryKind | null>;
  authenticate(): Promise<AuthResult>;
}

export const deviceBiometrics: BiometricAuth = {
  async check() {
    if (Platform.OS === 'web') return null;
    try {
      const [hardware, enrolled] = await Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync()]);
      if (!hardware || !enrolled) return null;
      const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
      if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) return 'face';
      if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) return 'touch';
      return 'other';
    } catch {
      return null;
    }
  },
  async authenticate() {
    try {
      return await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock PC Remote',
        cancelLabel: 'Cancel',
        fallbackLabel: 'Use Passcode',
        disableDeviceFallback: false,
      });
    } catch {
      return { success: false, error: 'unknown' };
    }
  },
};

/**
 * Mock-mode web demo (/claude?lock=1): pretends Face ID is enrolled. The automatic prompt is "cancelled" so the
 * lock screen stays up for the screenshot; tapping "Unlock with Face ID" then succeeds.
 */
export function createDemoBiometrics(): BiometricAuth {
  let calls = 0;
  return {
    check: async () => 'face',
    authenticate: async () => (++calls === 1 ? { success: false, error: 'user_cancel' } : { success: true }),
  };
}

export function biometryName(kind: BiometryKind | null): string {
  return kind === 'face' ? 'Face ID' : kind === 'touch' ? 'Touch ID' : 'Passcode';
}

export function biometryIcon(kind: BiometryKind | null): IconName {
  return kind === 'face' ? 'faceid' : kind === 'touch' ? 'touchid' : 'lock.fill';
}

/** Results that mean "the person backed out / the system interrupted" — not worth an error message. */
export const SILENT_ERRORS = new Set(['user_cancel', 'system_cancel', 'app_cancel', 'user_fallback']);
/** Results that mean biometrics are gone; re-check, and with none left the app doesn't lock. */
export const UNAVAILABLE_ERRORS = new Set(['not_enrolled', 'not_available', 'passcode_not_set']);
