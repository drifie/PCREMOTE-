import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../shared/config.ts';
import {
  DEFAULT_NOTIFICATION_PREFS,
  STORES,
  type BarkSettings,
  type Notification,
  type NotificationCategory,
  type NotificationPrefs,
  type Notifier,
  type NotifyResult,
} from '../shared/types.ts';

export const NOTIFY_TIMEOUT_MS = 10_000;
export const NOTIFY_RETRY_DELAY_MS = 1_000;
const MAX_TITLE = 200;
const MAX_BODY = 1_000;
const MAX_URL = 2_000;
const MAX_GROUP = 100;

/**
 * Failures where the POST never reached Bark (DNS, refused, unreachable, connect timeout, a stale keep-alive socket
 * reset), so one retry can't cause a duplicate push. Anything else — a timeout, 'other side closed' (UND_ERR_SOCKET)
 * after Bark took the request, a proxy error — may already have delivered the alert and is not retried.
 */
const RETRYABLE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET']);

const CATEGORIES: readonly NotificationCategory[] = ['pc_online', 'claude_finished', 'claude_approval'];

type FetchFn = (input: string, init: RequestInit) => Promise<Response>;
interface ReadableStore<T> {
  read(): Promise<T>;
}

export interface BarkNotifierOptions {
  config: Pick<AppConfig, 'barkServer' | 'barkDeviceKey'>;
  /** ctx.store — used to read `settings.notifications` and `settings.bark` on every send (they change at runtime). */
  store: <T>(name: string, fallback: () => T) => ReadableStore<T>;
  /** Injectable for tests. Defaults to the global fetch. */
  fetch?: FetchFn;
  timeoutMs?: number;
  retryDelayMs?: number;
  log?: Pick<FastifyBaseLogger, 'warn' | 'debug'>;
}

/** Bark's `POST {server}/push` body. */
export interface BarkPayload {
  device_key: string;
  title: string;
  body: string;
  url?: string;
  group: string;
  level?: 'timeSensitive';
}

/** `https://bark.example.com/` → `https://bark.example.com/push`. Null for anything that isn't plain http(s). */
export function barkPushUrl(server: string): string | null {
  let u: URL;
  try {
    u = new URL(server.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.search || u.hash) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/push`;
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export function buildBarkPayload(n: Notification, deviceKey: string): BarkPayload {
  const p: BarkPayload = {
    device_key: deviceKey,
    title: clip(n.title, MAX_TITLE),
    body: clip(n.body, MAX_BODY),
    group: clip(n.group || n.category, MAX_GROUP),
  };
  if (n.url) p.url = n.url.slice(0, MAX_URL);
  if (n.category === 'claude_approval') p.level = 'timeSensitive';
  return p;
}

/** Merges whatever is stored over the defaults, so a partial or old prefs file can't break sending. */
function mergePrefs(stored: unknown): NotificationPrefs {
  const s = (stored ?? {}) as Partial<NotificationPrefs>;
  const categories = { ...DEFAULT_NOTIFICATION_PREFS.categories };
  if (s.categories && typeof s.categories === 'object') {
    for (const c of CATEGORIES) {
      const v = (s.categories as Record<string, unknown>)[c];
      if (typeof v === 'boolean') categories[c] = v;
    }
  }
  return { enabled: typeof s.enabled === 'boolean' ? s.enabled : DEFAULT_NOTIFICATION_PREFS.enabled, categories };
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function describe(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'timeout';
    const cause = (err as Error & { cause?: { code?: unknown } }).cause;
    if (cause && typeof cause.code === 'string') return cause.code;
    return err.message || err.name;
  }
  return String(err);
}

interface BarkResponse {
  code?: unknown;
  message?: unknown;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The Notifier behind ctx.notifier: sends to the owner's iPhone through Bark (Bark → Apple push).
 * Never throws; every failure comes back as `{ sent: false, reason }`.
 * Any Bark server (api.day.app, self-hosted, LAN or tailnet) is contacted directly. A proxied start
 * (`--use-env-proxy` + HTTPS_PROXY, e.g. `autostart:install --proxied`) still routes this fetch through the proxy
 * on its own: Node's global fetch picks the env proxy up, nothing here has to.
 */
export function createBarkNotifier(opts: BarkNotifierOptions): Notifier {
  const doFetch: FetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = opts.timeoutMs ?? NOTIFY_TIMEOUT_MS;
  const retryDelayMs = opts.retryDelayMs ?? NOTIFY_RETRY_DELAY_MS;
  const log = opts.log;

  async function readPrefs(): Promise<NotificationPrefs> {
    try {
      return mergePrefs(await opts.store<NotificationPrefs>(STORES.notificationPrefs, () => DEFAULT_NOTIFICATION_PREFS).read());
    } catch (err) {
      log?.warn({ err }, 'notification prefs unreadable, using defaults');
      return mergePrefs(undefined);
    }
  }

  async function readTarget(): Promise<{ server: string; deviceKey: string }> {
    let stored: Partial<BarkSettings> = {};
    try {
      stored = (await opts.store<BarkSettings>(STORES.bark, () => ({ server: '', deviceKey: '' })).read()) ?? {};
    } catch (err) {
      log?.warn({ err }, 'bark settings unreadable, using config');
    }
    return {
      server: str(stored.server) || str(opts.config.barkServer),
      deviceKey: str(stored.deviceKey) || str(opts.config.barkDeviceKey),
    };
  }

  async function post(url: string, payload: BarkPayload): Promise<NotifyResult> {
    const body = JSON.stringify(payload);
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=utf-8' },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const reason = describe(err);
        // Only a failure that proves the request never reached Bark gets one retry (no duplicate alerts). A timeout
        // is never retried, which also keeps notify() within the 10 s budget.
        if (attempt === 0 && RETRYABLE.has(reason)) {
          log?.debug({ reason }, 'bark push failed, retrying once');
          await sleep(retryDelayMs);
          continue;
        }
        return { sent: false, reason: `network_error: ${reason}` };
      }
      return interpret(res);
    }
  }

  async function interpret(res: Response): Promise<NotifyResult> {
    let json: BarkResponse | null;
    try {
      const parsed: unknown = await res.json();
      json = typeof parsed === 'object' && parsed !== null ? (parsed as BarkResponse) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const msg = json && typeof json.message === 'string' ? `: ${clip(json.message, 200)}` : '';
      return { sent: false, reason: `bark_http_${res.status}${msg}` };
    }
    if (json && typeof json.code === 'number' && json.code !== 200) {
      const msg = typeof json.message === 'string' ? clip(json.message, 200) : `code ${json.code}`;
      return { sent: false, reason: `bark_error: ${msg}` };
    }
    return { sent: true };
  }

  return {
    async notify(n: Notification): Promise<NotifyResult> {
      try {
        if (!n || !CATEGORIES.includes(n.category) || typeof n.title !== 'string' || typeof n.body !== 'string') {
          return { sent: false, reason: 'invalid_notification' };
        }
        const prefs = await readPrefs();
        if (!prefs.enabled) return { sent: false, reason: 'disabled' };
        if (!prefs.categories[n.category]) return { sent: false, reason: 'muted_by_settings' };

        const target = await readTarget();
        if (!target.server || !target.deviceKey) return { sent: false, reason: 'not_configured' };
        const url = barkPushUrl(target.server);
        if (!url) return { sent: false, reason: 'invalid_bark_server' };

        const result = await post(url, buildBarkPayload(n, target.deviceKey));
        if (!result.sent) log?.warn({ category: n.category, reason: result.reason }, 'notification not sent');
        return result;
      } catch (err) {
        log?.warn({ err }, 'notifier failed');
        return { sent: false, reason: describe(err) };
      }
    },
  };
}
