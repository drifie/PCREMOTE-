/**
 * The "Face ID Lock" switch. Writes the shared pref (Core's lock reads it). Turning the lock OFF asks for
 * Face ID first — otherwise anyone holding the unlocked phone could switch the protection off.
 * No biometrics enrolled → the switch is disabled and the footer explains why (Core doesn't lock then).
 */
import { useQuery } from '@tanstack/react-query';
import * as LocalAuthentication from 'expo-local-authentication';
import { useState } from 'react';
import { isMockMode } from '@/core/api';
import { withSystemPrompt } from '@/core/lock';
import { toast } from '@/core/ui';
import { useLockEnabled } from '@/shared/prefs';
import { settingsKeys } from './api';

export interface Biometrics {
  available: boolean;
  /** "Face ID" · "Touch ID" · "Optic ID". */
  label: string;
}

const FACE_ID: Biometrics = { available: true, label: 'Face ID' };

async function readBiometrics(): Promise<Biometrics> {
  // Mock mode (web screenshots / demos) has no biometrics — pretend Face ID like the design.
  if (isMockMode()) return FACE_ID;
  try {
    const [hardware, enrolled, types] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
      LocalAuthentication.supportedAuthenticationTypesAsync(),
    ]);
    const T = LocalAuthentication.AuthenticationType;
    const label = types.includes(T.FACIAL_RECOGNITION) ? 'Face ID' : types.includes(T.FINGERPRINT) ? 'Touch ID' : types.includes(T.IRIS) ? 'Optic ID' : 'Face ID';
    return { available: hardware && enrolled, label };
  } catch {
    return { available: false, label: 'Face ID' };
  }
}

export function useBiometrics() {
  return useQuery({ queryKey: settingsKeys.biometrics, queryFn: readBiometrics, staleTime: 30_000 });
}

export interface LockToggle {
  /** What the switch shows (false while loading or when biometrics are unavailable). */
  value: boolean;
  disabled: boolean;
  label: string;
  /** Footer under the Security group, or null. */
  note: string | null;
  onChange: (next: boolean) => void;
}

export function useLockToggle(): LockToggle {
  const [enabled, setEnabled] = useLockEnabled();
  const bio = useBiometrics();
  const [busy, setBusy] = useState(false);
  const label = bio.data?.label ?? 'Face ID';
  const available = bio.data?.available ?? false;
  const loading = enabled === null || bio.isPending;

  /**
   * Save the switch. If the keychain write fails, the shared pref has already cached the new value (but never told
   * its listeners), so put the cache back to what is actually stored — otherwise Core's lock and the switch disagree —
   * and say so.
   */
  const save = async (next: boolean) => {
    try {
      await setEnabled(next);
    } catch {
      await setEnabled(!next).catch(() => undefined);
      toast.error(`Couldn’t save the ${label} Lock setting`, 'Try again.');
    }
  };

  const onChange = (next: boolean) => {
    if (busy || loading) return;
    if (next || isMockMode()) {
      setBusy(true);
      void save(next).finally(() => setBusy(false));
      return;
    }
    setBusy(true);
    // The Face ID sheet makes the app 'inactive': without withSystemPrompt the privacy cover would flash behind it.
    withSystemPrompt(() => LocalAuthentication.authenticateAsync({ promptMessage: `Turn off ${label} Lock`, cancelLabel: 'Cancel' }))
      .catch(() => ({ success: false }))
      .then((r) => (r.success ? save(false) : undefined))
      .finally(() => setBusy(false));
  };

  return {
    value: !loading && available && !!enabled,
    disabled: loading || busy || !available,
    label,
    note: !bio.isPending && !available ? `${label} isn’t set up on this iPhone, so PC Remote can’t lock. Turn it on in iOS Settings.` : null,
    onChange,
  };
}
