import type { JsonStore } from '../shared/store.ts';
import type { Device } from '../shared/types.ts';
import type { Clock } from './clock.ts';
import { newPairingCode, safeEqualHex, sha256Hex } from './crypto.ts';
import { cleanDeviceName, type DeviceService } from './devices.ts';

export const PAIRING_STORE = 'core.pairing';
export const CODE_TTL_MS = 5 * 60_000;
export const MAX_FAILED_ATTEMPTS = 5;
export const FAILURE_WINDOW_MS = 15 * 60_000;
export const PAIRING_CODE_PATTERN = /^[0-9]{6}$/;

/**
 * Shared by the server and the `npm run pair` CLI through the store file.
 * Only the SHA-256 of the active code is kept on disk.
 */
export interface PairingFile {
  /** At most one active code: creating a new one replaces the previous one. */
  code: { hash: string; createdAt: string; expiresAt: string } | null;
  /** ISO times of wrong attempts inside the current 15-minute window. */
  failures: string[];
  /** Set when MAX_FAILED_ATTEMPTS wrong codes were entered; nobody can pair before this time. */
  lockedUntil: string | null;
}

export const emptyPairingFile = (): PairingFile => ({ code: null, failures: [], lockedUntil: null });

export type RedeemResult =
  | { ok: true; token: string; device: Device }
  | { ok: false; reason: 'invalid_code' }
  | { ok: false; reason: 'invalid_name' }
  | { ok: false; reason: 'locked'; retryAfterSec: number; lockedUntil: string };

export interface PairingStatus {
  locked: boolean;
  lockedUntil: string | null;
  /** Expiry of the active (unused, unexpired) code, if any. */
  codeExpiresAt: string | null;
  failedAttempts: number;
}

function normalize(f: unknown): PairingFile {
  const v = (f ?? {}) as Partial<PairingFile>;
  const c = v.code as PairingFile['code'] | undefined;
  return {
    code:
      c && typeof c.hash === 'string' && typeof c.expiresAt === 'string' && typeof c.createdAt === 'string'
        ? { hash: c.hash, createdAt: c.createdAt, expiresAt: c.expiresAt }
        : null,
    failures: Array.isArray(v.failures) ? v.failures.filter((x): x is string => typeof x === 'string') : [],
    lockedUntil: typeof v.lockedUntil === 'string' ? v.lockedUntil : null,
  };
}

export interface PairingServiceOptions {
  store: JsonStore<PairingFile>;
  devices: DeviceService;
  clock: Clock;
  /** Injectable for tests; defaults to a crypto-random 6-digit code. */
  generateCode?: () => string;
}

/**
 * One-time 6-digit pairing codes (valid 5 minutes) and their redemption into a device token.
 * Brute-force guard: 5 wrong codes inside 15 minutes lock pairing for 15 minutes and burn the active code.
 */
export class PairingService {
  #store: JsonStore<PairingFile>;
  #devices: DeviceService;
  #clock: Clock;
  #generate: () => string;

  constructor(opts: PairingServiceOptions) {
    this.#store = opts.store;
    this.#devices = opts.devices;
    this.#clock = opts.clock;
    this.#generate = opts.generateCode ?? newPairingCode;
  }

  /** New one-time code; replaces any previous code. Does not lift an active brute-force lock. */
  async createPairingCode(): Promise<{ code: string; expiresAt: string }> {
    const code = this.#generate();
    if (!PAIRING_CODE_PATTERN.test(code)) throw new Error('generated pairing code is not 6 digits');
    const now = this.#clock.now();
    const expiresAt = new Date(now + CODE_TTL_MS).toISOString();
    await this.#store.update((f) => ({
      ...this.#prune(normalize(f), now),
      code: { hash: sha256Hex(code), createdAt: new Date(now).toISOString(), expiresAt },
    }));
    return { code, expiresAt };
  }

  async status(): Promise<PairingStatus> {
    const now = this.#clock.now();
    const s = this.#prune(normalize(await this.#store.read()), now);
    return {
      locked: s.lockedUntil !== null,
      lockedUntil: s.lockedUntil,
      codeExpiresAt: s.code?.expiresAt ?? null,
      failedAttempts: s.failures.length,
    };
  }

  async redeem(code: unknown, deviceName: unknown): Promise<RedeemResult> {
    const name = cleanDeviceName(deviceName);
    if (!name) return { ok: false, reason: 'invalid_name' };

    // Written inside the serialized store update (a closure), read after it.
    const r: { outcome: 'ok' | 'invalid' | 'locked'; lockedUntil: string | null } = { outcome: 'invalid', lockedUntil: null };
    await this.#store.update((f) => {
      const now = this.#clock.now();
      const s = this.#prune(normalize(f), now);
      if (s.lockedUntil !== null) {
        r.outcome = 'locked';
        r.lockedUntil = s.lockedUntil;
        return s;
      }
      const candidate = typeof code === 'string' && PAIRING_CODE_PATTERN.test(code) ? sha256Hex(code) : '';
      // Always run the comparison so timing doesn't reveal whether a code exists.
      const matches = safeEqualHex(s.code?.hash ?? '0'.repeat(64), candidate || 'ff'.repeat(32));
      if (s.code && candidate && matches) {
        r.outcome = 'ok';
        return { code: null, failures: [], lockedUntil: null }; // one-time: consumed
      }
      const failures = [...s.failures, new Date(now).toISOString()];
      if (failures.length >= MAX_FAILED_ATTEMPTS) {
        r.outcome = 'locked';
        r.lockedUntil = new Date(now + FAILURE_WINDOW_MS).toISOString();
        return { code: null, failures: [], lockedUntil: r.lockedUntil }; // burn the code too
      }
      r.outcome = 'invalid';
      return { ...s, failures };
    });

    if (r.outcome === 'locked' && r.lockedUntil !== null) {
      const retryAfterSec = Math.max(1, Math.ceil((Date.parse(r.lockedUntil) - this.#clock.now()) / 1000));
      return { ok: false, reason: 'locked', retryAfterSec, lockedUntil: r.lockedUntil };
    }
    if (r.outcome !== 'ok') return { ok: false, reason: 'invalid_code' };
    const { token, device } = await this.#devices.add(name);
    return { ok: true, token, device };
  }

  /** Drops expired codes, failures outside the window, and finished locks. */
  #prune(s: PairingFile, now: number): PairingFile {
    const code = s.code && Date.parse(s.code.expiresAt) > now ? s.code : null;
    const failures = s.failures.filter((t) => {
      const ms = Date.parse(t);
      return Number.isFinite(ms) && now - ms < FAILURE_WINDOW_MS && ms <= now;
    });
    const lockedUntil = s.lockedUntil && Date.parse(s.lockedUntil) > now ? s.lockedUntil : null;
    return { code, failures, lockedUntil };
  }
}
