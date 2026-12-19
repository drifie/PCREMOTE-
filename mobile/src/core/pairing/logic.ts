/**
 * Pairing — pure logic shared by the Pair screen and its tests.
 * Server contract (server/src/core/routes.ts):
 *   GET  /api/health (public) → { app: 'pc-remote', version, hostname, startedAt, tailscale: { ip, dnsName } | null }
 *   POST /api/pair (public) { code: /^\d{6}$/, deviceName: 1..100 chars } → { token, device }
 *     401 invalid_code (wrong OR expired — the server doesn't say which) · 429 pairing_locked + Retry-After
 */
import * as Device from 'expo-device';
import { ApiError } from '@/shared/api';
import { hostOf } from '../api/address';
import { retryAfterSec } from '../api/retry-after';

export const CODE_LENGTH = 6;
/** The server's one-time codes live 5 minutes (server/src/core/pairing.ts CODE_TTL_MS). */
export const CODE_TTL_MS = 5 * 60_000;
/** The health check should answer fast over Tailscale; don't leave the person waiting 15 s on a typo. */
export const HEALTH_TIMEOUT_MS = 8_000;
const MAX_DEVICE_NAME = 100;

export interface HealthInfo {
  app: string;
  version: string;
  hostname: string;
  startedAt: string;
  tailscale: { ip: string; dnsName: string | null } | null;
}

export interface PairedDevice {
  id: string;
  name: string;
  pairedAt?: string;
}

export interface PairResponse {
  token: string;
  device: PairedDevice;
}

/** Keep digits only, at most 6 (typing, paste "482 913", autofill). */
export function sanitizeCode(input: string): string {
  return input.replace(/\D+/g, '').slice(0, CODE_LENGTH);
}

/** What the PC sees in Settings → Paired phones: the iPhone's name, else its model, else "iPhone". */
export function phoneName(device: { deviceName?: string | null; modelName?: string | null } = Device): string {
  const raw = (device.deviceName ?? '').trim() || (device.modelName ?? '').trim() || 'iPhone';
  return raw.slice(0, MAX_DEVICE_NAME);
}

/** Is this /api/health answer from PC Remote? (Anything else on that port is the wrong program.) */
export function isPcRemote(body: unknown): body is HealthInfo {
  const b = body as Partial<HealthInfo> | null;
  return !!b && typeof b === 'object' && b.app === 'pc-remote' && typeof b.hostname === 'string' && b.hostname.length > 0;
}

/** "Found LAPTOP on your Tailscale network" / "Found LAPTOP". */
export function foundText(pc: HealthInfo): string {
  return pc.tailscale ? `Found ${pc.hostname} on your Tailscale network` : `Found ${pc.hostname}`;
}

/** Plain words for a failed address check. */
export function addressErrorText(error: unknown, baseUrl: string): string {
  const host = hostOf(baseUrl);
  if (error instanceof ApiError) {
    if (error.code === 'wrong_app') return `${host} answered, but it isn’t running PC Remote. Check the address and port.`;
    if (error.status === 0) return `Can’t reach ${host}. Make sure the PC is on, PC Remote is running, and Tailscale is connected on both devices.`;
    if (error.status === 404) return `${host} answered, but it isn’t running PC Remote. Check the address and port.`;
  }
  return `${host} didn’t answer properly. Check the address and try again.`;
}

export type CodeErrorKind = 'wrong' | 'expired' | 'locked' | 'network' | 'other';

export interface CodeError {
  kind: CodeErrorKind;
  text: string;
  /** pairing_locked: seconds until codes are accepted again. */
  retryAfterSec?: number;
}

/**
 * Plain words for a failed POST /api/pair. The server answers invalid_code for wrong AND expired codes, and its
 * 5-minute clock starts at `npm run pair`, not on this step — so the usual text covers both. Only when the person
 * has been on this step longer than a code lives is "expired" certain enough to say on its own.
 */
export function codeError(error: unknown, pcName: string, msOnStep: number): CodeError {
  if (error instanceof ApiError) {
    if (error.code === 'pairing_locked' || error.status === 429) {
      const sec = retryAfterSec(error) ?? 15 * 60;
      return { kind: 'locked', text: 'Too many wrong codes.', retryAfterSec: sec };
    }
    if (error.code === 'invalid_code' || error.status === 401) {
      return msOnStep > CODE_TTL_MS
        ? { kind: 'expired', text: 'That code has expired. Run npm run pair on your PC for a new one.' }
        : { kind: 'wrong', text: 'That code is wrong or has expired. Check your PC, or run npm run pair for a new one.' };
    }
    if (error.status === 0) return { kind: 'network', text: `Lost contact with ${pcName}. Check Tailscale and try again.` };
    if (error.status === 400) return { kind: 'other', text: 'The PC didn’t accept this phone’s details. Try again.' };
  }
  return { kind: 'other', text: `Something went wrong on ${pcName}. Try again.` };
}

/** 299 → "4:59". */
export function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
