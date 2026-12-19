import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { JsonStore } from '../shared/store.ts';
import type { Device } from '../shared/types.ts';
import type { Clock } from './clock.ts';
import { TOKEN_PATTERN, newToken, safeEqualHex, sha256Hex } from './crypto.ts';

export const DEVICES_STORE = 'core.devices';
/** `lastSeenAt` is written at most this often per device. */
export const LAST_SEEN_INTERVAL_MS = 60_000;
export const MAX_DEVICE_NAME_LENGTH = 100;

/** A paired phone as stored on disk: only the SHA-256 of its token, never the token itself. */
export interface StoredDevice extends Device {
  tokenHash: string;
}

export interface DevicesFile {
  devices: StoredDevice[];
}

export const emptyDevicesFile = (): DevicesFile => ({ devices: [] });

/** Trims, strips control characters, collapses whitespace, caps the length. Returns '' if nothing usable is left. */
export function cleanDeviceName(name: unknown): string {
  if (typeof name !== 'string') return '';
  return name
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DEVICE_NAME_LENGTH)
    .trim();
}

function isStoredDevice(v: unknown): v is StoredDevice {
  const d = v as StoredDevice;
  return (
    typeof d === 'object' &&
    d !== null &&
    typeof d.id === 'string' &&
    typeof d.name === 'string' &&
    typeof d.pairedAt === 'string' &&
    typeof d.tokenHash === 'string'
  );
}

/** Tolerates a hand-edited or partially written file: anything malformed is dropped (fail closed). */
function normalize(file: unknown): DevicesFile {
  const list = (file as DevicesFile | null)?.devices;
  return { devices: Array.isArray(list) ? list.filter(isStoredDevice) : [] };
}

function toPublic(d: StoredDevice): Device {
  const out: Device = { id: d.id, name: d.name, pairedAt: d.pairedAt };
  if (d.lastSeenAt !== undefined) out.lastSeenAt = d.lastSeenAt;
  return out;
}

export interface DeviceServiceOptions {
  store: JsonStore<DevicesFile>;
  clock: Clock;
  log?: Pick<FastifyBaseLogger, 'warn'>;
}

/** Paired phones and their tokens (store `core.devices`). */
export class DeviceService {
  #store: JsonStore<DevicesFile>;
  #clock: Clock;
  #log?: Pick<FastifyBaseLogger, 'warn'>;
  #revokeListeners = new Set<(device: Device) => void>();
  /** In-memory guard so a burst of requests from one phone writes lastSeenAt only once. */
  #lastTouch = new Map<string, number>();

  constructor(opts: DeviceServiceOptions) {
    this.#store = opts.store;
    this.#clock = opts.clock;
    this.#log = opts.log;
  }

  /** Registers a new phone. Returns the plain token — the only time it exists outside the phone. */
  async add(name: string): Promise<{ token: string; device: Device }> {
    const cleaned = cleanDeviceName(name);
    if (!cleaned) throw new Error('device name is empty');
    const token = newToken();
    const stored: StoredDevice = {
      id: randomUUID(),
      name: cleaned,
      pairedAt: new Date(this.#clock.now()).toISOString(),
      tokenHash: sha256Hex(token),
    };
    await this.#store.update((f) => {
      const cur = normalize(f);
      return { devices: [...cur.devices, stored] };
    });
    return { token, device: toPublic(stored) };
  }

  /** The device owning this token, or null. Reads the store every time, so a revoke takes effect immediately. */
  async authenticate(token: unknown): Promise<Device | null> {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
    const hash = sha256Hex(token);
    const { devices } = normalize(await this.#store.read());
    let match: StoredDevice | undefined;
    // Compare against every entry (no early exit) in constant time per entry.
    for (const d of devices) {
      if (safeEqualHex(d.tokenHash, hash) && match === undefined) match = d;
    }
    if (!match) return null;
    return toPublic(await this.#touch(match));
  }

  async list(): Promise<Device[]> {
    const { devices } = normalize(await this.#store.read());
    return devices.map(toPublic).sort((a, b) => a.pairedAt.localeCompare(b.pairedAt));
  }

  async get(id: string): Promise<Device | null> {
    const d = normalize(await this.#store.read()).devices.find((x) => x.id === id);
    return d ? toPublic(d) : null;
  }

  /** Removes a phone; its token stops working on the next request and its live sockets are closed. */
  async revoke(id: string): Promise<boolean> {
    let removed: StoredDevice | undefined;
    await this.#store.update((f) => {
      const cur = normalize(f);
      removed = cur.devices.find((d) => d.id === id);
      return removed ? { devices: cur.devices.filter((d) => d.id !== id) } : cur;
    });
    if (!removed) return false;
    this.#lastTouch.delete(id);
    const pub = toPublic(removed);
    for (const fn of [...this.#revokeListeners]) {
      try {
        fn(pub);
      } catch (err) {
        this.#log?.warn({ err }, 'revoke listener failed');
      }
    }
    return true;
  }

  /** Called after a device is revoked (e.g. to close its WebSocket). Returns an unsubscribe function. */
  onRevoke(fn: (device: Device) => void): () => void {
    this.#revokeListeners.add(fn);
    return () => {
      this.#revokeListeners.delete(fn);
    };
  }

  async #touch(device: StoredDevice): Promise<StoredDevice> {
    const now = this.#clock.now();
    const last = device.lastSeenAt ? Date.parse(device.lastSeenAt) : Number.NaN;
    if (now - last < LAST_SEEN_INTERVAL_MS) return device; // false for NaN → write
    const prev = this.#lastTouch.get(device.id);
    if (prev !== undefined && now - prev < LAST_SEEN_INTERVAL_MS && now >= prev) return device;
    this.#lastTouch.set(device.id, now);
    const at = new Date(now).toISOString();
    try {
      await this.#store.update((f) => {
        const cur = normalize(f);
        // Only touch a device that still exists (it may have been revoked meanwhile).
        return { devices: cur.devices.map((d) => (d.id === device.id ? { ...d, lastSeenAt: at } : d)) };
      });
      return { ...device, lastSeenAt: at };
    } catch (err) {
      this.#log?.warn({ err }, 'could not update lastSeenAt');
      return device;
    }
  }
}
