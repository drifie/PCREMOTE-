/**
 * PcStore — the paired PC: { baseUrl, token, deviceId, pcName }. iOS Keychain via expo-secure-store
 * (this device only, readable after first unlock so reconnects work), localStorage on web.
 */
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export interface PcRecord {
  /** "http://laptop.tail1234.ts.net:7420" */
  baseUrl: string;
  token: string;
  deviceId: string;
  /** PC hostname, e.g. "LAPTOP". */
  pcName: string;
  /**
   * Other addresses of the same PC (MagicDNS name, Tailscale IP — best first), from pairing and GET /api/core/info.
   * Tried when baseUrl stops answering; the one that answers with the same hostname becomes baseUrl.
   */
  altUrls?: string[];
}

const KEY = 'pcr.pc';
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

function isRecord(v: unknown): v is PcRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return ['baseUrl', 'token', 'deviceId', 'pcName'].every((k) => typeof r[k] === 'string') && !!r.baseUrl && !!r.token;
}

async function read(): Promise<string | null> {
  if (Platform.OS === 'web') return globalThis.localStorage?.getItem(KEY) ?? null;
  return SecureStore.getItemAsync(KEY, OPTIONS);
}

export const PcStore = {
  /** The saved PC, or null (nothing saved, unreadable, or corrupt). */
  async load(): Promise<PcRecord | null> {
    try {
      const raw = await read();
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return null;
      const alt = Array.isArray(parsed.altUrls) ? parsed.altUrls.filter((u): u is string => typeof u === 'string' && !!u) : [];
      const { baseUrl, token, deviceId, pcName } = parsed;
      return alt.length ? { baseUrl, token, deviceId, pcName, altUrls: alt } : { baseUrl, token, deviceId, pcName };
    } catch {
      return null;
    }
  },
  async save(pc: PcRecord): Promise<void> {
    const raw = JSON.stringify({ baseUrl: pc.baseUrl, token: pc.token, deviceId: pc.deviceId, pcName: pc.pcName, ...(pc.altUrls?.length ? { altUrls: pc.altUrls } : {}) });
    if (Platform.OS === 'web') globalThis.localStorage?.setItem(KEY, raw);
    else await SecureStore.setItemAsync(KEY, raw, OPTIONS);
  },
  async clear(): Promise<void> {
    if (Platform.OS === 'web') globalThis.localStorage?.removeItem(KEY);
    else await SecureStore.deleteItemAsync(KEY, OPTIONS);
  },
};

export type PcStoreLike = typeof PcStore;
