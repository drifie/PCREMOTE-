import { barkPushUrl } from '../../../core/notifier.ts';
import type { AppConfig } from '../../../shared/config.ts';
import type { BarkSettings } from '../../../shared/types.ts';
import { ApiError } from '../errors.ts';

export const BARK_SERVER_MAX_CHARS = 500;
export const BARK_KEY_MAX_CHARS = 200;
/** Bark keys are short base62-ish tokens; allow a bit more (self-hosted servers) but no spaces or URL syntax. */
const BARK_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;
const MASK = '****';

export function emptyBark(): BarkSettings {
  return { server: '', deviceKey: '' };
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** Whatever is stored over empty defaults. */
export function normalizeBark(stored: unknown): BarkSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  return { server: str(s.server), deviceKey: str(s.deviceKey) };
}

/** `abcdefghijkl` → `****ijkl`; short keys are fully hidden; empty stays empty. */
export function maskDeviceKey(key: string): string {
  if (!key) return '';
  return key.length >= 12 ? `${MASK}${key.slice(-4)}` : MASK;
}

/** True when `s` is the masked form of `key` (the phone echoing back what GET /bark returned). */
function isMaskOf(s: string, key: string): boolean {
  return key !== '' && s === maskDeviceKey(key);
}

/** Null when the server URL is usable by Core's notifier, otherwise why not. */
export function barkServerProblem(server: string): string | null {
  if (server.length > BARK_SERVER_MAX_CHARS) return `"server" must be at most ${BARK_SERVER_MAX_CHARS} characters`;
  let u: URL;
  try {
    u = new URL(server);
  } catch {
    return '"server" must be a full URL like https://api.day.app';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '"server" must start with http:// or https://';
  if (u.username || u.password) return '"server" must not contain a user name or password';
  if (u.search || u.hash) return '"server" must not contain a query string or #fragment';
  return null;
}

/** What GET /bark returns: never the real key. */
export interface BarkView {
  server: string;
  /** Masked, e.g. "****ab12". Empty when no key is saved here. */
  deviceKey: string;
  deviceKeySet: boolean;
  /** A usable server and a key are set here or in config.json (Core uses those as fallback). */
  configured: boolean;
  /**
   * Notifications can go out right now: same as `configured`. Core's notifier sends to any Bark server
   * (api.day.app, self-hosted, LAN or tailnet) directly, or through the env proxy when started proxied.
   */
  ready: boolean;
  /** Which values Core's notifier will use for each field. */
  source: { server: 'settings' | 'config' | 'none'; deviceKey: 'settings' | 'config' | 'none' };
}

export function toBarkView(stored: BarkSettings, config: Pick<AppConfig, 'barkServer' | 'barkDeviceKey'>): BarkView {
  const cfgServer = str(config.barkServer);
  const cfgKey = str(config.barkDeviceKey);
  const srcServer = stored.server ? 'settings' : cfgServer ? 'config' : 'none';
  const srcKey = stored.deviceKey ? 'settings' : cfgKey ? 'config' : 'none';
  const effectiveServer = stored.server || cfgServer;
  // Core's own check, so "configured" can't disagree with what the notifier accepts.
  const pushUrl = effectiveServer ? barkPushUrl(effectiveServer) : null;
  const configured = pushUrl !== null && srcKey !== 'none';
  return {
    server: stored.server,
    deviceKey: maskDeviceKey(stored.deviceKey),
    deviceKeySet: stored.deviceKey !== '',
    configured,
    ready: configured,
    source: { server: srcServer, deviceKey: srcKey },
  };
}

/** A validated PUT /bark: undefined = keep, '' = clear (Core falls back to config.json). */
export interface BarkPatch {
  server?: string;
  deviceKey?: string;
}

const invalid = (message: string) => new ApiError(400, 'invalid_request', message);

/** Strict validation of a PUT /bark body. Unknown fields are rejected; strings are trimmed. */
export function parseBarkPatch(body: unknown): BarkPatch {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Body must be a JSON object');
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (key !== 'server' && key !== 'deviceKey') throw invalid(`Unknown field "${key.slice(0, 40)}"`);
  }
  const patch: BarkPatch = {};
  if ('server' in b) {
    if (typeof b.server !== 'string') throw invalid('"server" must be a string');
    const server = b.server.trim();
    if (server) {
      const problem = barkServerProblem(server);
      if (problem) throw invalid(problem);
    }
    patch.server = server;
  }
  if ('deviceKey' in b) {
    if (typeof b.deviceKey !== 'string') throw invalid('"deviceKey" must be a string');
    const key = b.deviceKey.trim();
    if (key.length > BARK_KEY_MAX_CHARS) throw invalid(`"deviceKey" must be at most ${BARK_KEY_MAX_CHARS} characters`);
    // The masked value from GET /bark is accepted here (and means "unchanged"); anything else must look like a key.
    if (key && !key.startsWith(MASK) && !BARK_KEY_PATTERN.test(key)) {
      throw invalid('"deviceKey" may only contain letters, digits, "-" and "_"');
    }
    patch.deviceKey = key;
  }
  if (patch.server === undefined && patch.deviceKey === undefined) {
    throw invalid('Nothing to change: send "server" and/or "deviceKey"');
  }
  return patch;
}

export function applyBarkPatch(current: BarkSettings, patch: BarkPatch): BarkSettings {
  const next = normalizeBark(current);
  if (patch.server !== undefined) next.server = patch.server;
  if (patch.deviceKey !== undefined) {
    if (isMaskOf(patch.deviceKey, next.deviceKey)) {
      // The phone sent back the masked key it was shown: keep the real one.
    } else if (patch.deviceKey.startsWith(MASK)) {
      throw invalid('"deviceKey" looks masked; send the full Bark key, or omit it to keep the saved one');
    } else {
      next.deviceKey = patch.deviceKey;
    }
  }
  return next;
}
