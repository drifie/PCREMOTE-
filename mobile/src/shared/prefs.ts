/**
 * Small persisted app preferences shared across sections. ORCHESTRATOR-OWNED.
 * Face ID lock: Core's lock reads it, the Settings sheet's switch writes it (built in parallel in Wave B).
 */
import * as SecureStore from 'expo-secure-store';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

const KEY_LOCK = 'pcr.lockEnabled';
const listeners = new Set<(v: boolean) => void>();
let cached: boolean | null = null;

async function readRaw(key: string): Promise<string | null> {
  if (Platform.OS === 'web') return globalThis.localStorage?.getItem(key) ?? null;
  return SecureStore.getItemAsync(key);
}
async function writeRaw(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') globalThis.localStorage?.setItem(key, value);
  else await SecureStore.setItemAsync(key, value);
}

/** Face ID lock on/off. Default: ON. */
export async function getLockEnabled(): Promise<boolean> {
  if (cached === null) cached = (await readRaw(KEY_LOCK)) !== '0';
  return cached;
}

export async function setLockEnabled(on: boolean): Promise<void> {
  cached = on;
  await writeRaw(KEY_LOCK, on ? '1' : '0');
  for (const l of [...listeners]) l(on);
}

/** [enabled (null while loading), setEnabled] — stays in sync across screens. */
export function useLockEnabled(): [boolean | null, (on: boolean) => Promise<void>] {
  const [value, setValue] = useState<boolean | null>(cached);
  useEffect(() => {
    let alive = true;
    // A keychain read that fails (e.g. a prewarmed launch before the first unlock) must not leave the Settings switch
    // disabled for good: show the default (ON) — the same fail-closed answer LockProvider uses.
    getLockEnabled()
      .then((v) => alive && setValue(v))
      .catch(() => alive && setValue(true));
    listeners.add(setValue);
    return () => {
      alive = false;
      listeners.delete(setValue);
    };
  }, []);
  return [value, setLockEnabled];
}
