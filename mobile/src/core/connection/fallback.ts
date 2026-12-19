/**
 * The PC moved: its saved address stopped answering (e.g. a new Tailscale IP after re-installing Tailscale), but
 * another of its addresses (the MagicDNS name) still works. Without this the app would stay offline for good and the
 * only way out would be Unpair (which can't reach the PC) and pairing again.
 */
import type { ApiClient } from '@/shared/api';
import { fallbackUrls } from '../api/address';
import type { PcRecord } from '../api/store';
import { isPcRemote } from '../pairing/logic';

export const PROBE_TIMEOUT_MS = 5_000;

/**
 * Ask each saved alternate address for GET /api/health (public, no token); the first that answers as PC Remote with
 * the SAME hostname is the PC. Returns `{ baseUrl, altUrls }` to switch to, or null.
 */
export async function findMovedPc(pc: PcRecord, createClient: (baseUrl: string) => ApiClient): Promise<{ baseUrl: string; altUrls: string[] } | null> {
  for (const url of pc.altUrls ?? []) {
    try {
      const body = await createClient(url).get<unknown>('/api/health', { timeoutMs: PROBE_TIMEOUT_MS });
      if (isPcRemote(body) && body.hostname.toLowerCase() === pc.pcName.toLowerCase()) {
        // The old address stays a fallback (it may come back).
        return { baseUrl: url, altUrls: fallbackUrls(url, [...(pc.altUrls ?? []), pc.baseUrl]) };
      }
    } catch {
      // not there — try the next
    }
  }
  return null;
}

/** The PC's own address list (GET /api/core/info, core.network.changed) → fallbacks for `baseUrl`, or null if not a list. */
export function fallbacksFromNetwork(baseUrl: string, addresses: unknown): string[] | null {
  if (!Array.isArray(addresses)) return null;
  const urls = addresses
    .filter((a): a is { kind?: unknown; url: string } => !!a && typeof a === 'object' && typeof (a as { url?: unknown }).url === 'string')
    .filter((a) => a.kind !== 'loopback')
    .map((a) => a.url);
  return fallbackUrls(baseUrl, urls);
}
