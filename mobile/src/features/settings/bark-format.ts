/** Pure helpers for the Bark delivery screen and the "Delivery" row (wording matches the design). */
import type { DotTone } from '@/core/ui';
import type { BarkView } from './bark-api';

export const BARK_SERVER_MAX = 500;
export const BARK_KEY_MAX = 200;
export const DEFAULT_BARK_SERVER = 'https://api.day.app';
const KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

/** The host of an http(s) URL, lower-case, or null. */
export function urlHost(url: string): string | null {
  const m = /^https?:\/\/(\[[^\]]+\]|[^/:?#@\s]+)/i.exec(url.trim());
  return m ? m[1].replace(/^\[|\]$/g, '').toLowerCase() : null;
}

/** Same rules as the PC (barkServerProblem): null when fine (or empty = "use the PC's config"), else why not. */
export function barkServerProblem(server: string): string | null {
  const s = server.trim();
  if (!s) return null;
  if (s.length > BARK_SERVER_MAX) return `Use at most ${BARK_SERVER_MAX} characters.`;
  if (!/^https?:\/\//i.test(s)) return 'Start with https:// (or http://), like https://api.day.app';
  if (!/^https?:\/\/[^/?#\s]+(\/[^?#\s]*)?$/i.test(s) || !urlHost(s)) {
    if (/[?#]/.test(s)) return 'Leave out the ?query and #part.';
    return 'That isn’t a web address.';
  }
  if (/^https?:\/\/[^/]*@/i.test(s)) return 'Leave out the user name and password.';
  return null;
}

/** Same rules as the PC: letters, digits, "-" and "_" only. Empty = keep the saved key. */
export function barkKeyProblem(key: string): string | null {
  const k = key.trim();
  if (!k) return null;
  if (k.length > BARK_KEY_MAX) return `Use at most ${BARK_KEY_MAX} characters.`;
  if (!KEY_PATTERN.test(k)) return 'A Bark key has only letters, digits, “-” and “_”.';
  return null;
}

/**
 * Bark shows a push URL like "https://api.day.app/AbCdEf123/Title/Body". Pasting the whole thing into the key field
 * fills in both: the server (the origin) and the key (the first path part). Null when it isn't such a URL.
 */
export function parseBarkUrl(text: string): { server: string; deviceKey: string } | null {
  const m = /^(https?:\/\/[^/?#\s@]+)\/([A-Za-z0-9_-]+)(?:[/?#].*)?$/i.exec(text.trim());
  if (!m) return null;
  return { server: m[1].replace(/\/+$/, ''), deviceKey: m[2] };
}

function isPrivateIPv4(h: string): 'loopback' | 'tailnet' | 'lan' | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 127) return 'loopback';
  if (a === 100 && b >= 64 && b <= 127) return 'tailnet';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'lan';
  return null;
}

/** IPv6 unique-local (fc00::/7) or link-local (fe80::/10): shown as "On your network" (display wording only). */
function isPrivateIPv6(h: string): boolean {
  return h.includes(':') && (/^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h));
}

/** Where a Bark server lives, in words: "On this PC" · "On your tailnet" · "On your network" · "api.day.app". */
export function barkPlace(server: string, pcName?: string | null): string {
  const host = urlHost(server)?.replace(/\.$/, '');
  if (!host) return 'Custom server';
  const pc = pcName?.trim().toLowerCase();
  const first = host.split('.')[0];
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || isPrivateIPv4(host) === 'loopback' || (pc && first === pc)) return 'On this PC';
  // Tailscale's IPv6 range is fd7a:115c:a1e0::/48 (inside the unique-local range below).
  if (host.endsWith('.ts.net') || isPrivateIPv4(host) === 'tailnet' || host.startsWith('fd7a:115c:a1e0:')) return 'On your tailnet';
  if (host.endsWith('.local') || host.endsWith('.lan') || isPrivateIPv4(host) === 'lan' || isPrivateIPv6(host)) return 'On your network';
  return host;
}

/** The Notifications screen's "Delivery" row value: "Bark · On this PC" · "Bark · api.day.app" · "Not set up" · "Not ready". */
export function barkSummary(view: BarkView | undefined, pcName?: string | null): string | null {
  if (!view) return null;
  if (!view.configured) return 'Not set up';
  if (!view.ready) return 'Not ready';
  if (!view.server) return 'Bark · PC config';
  return `Bark · ${barkPlace(view.server, pcName)}`;
}

/** The status line at the top of the delivery screen. */
export function barkStatus(view: BarkView, pcName?: string | null): { title: string; detail: string; tone: DotTone } {
  const pc = pcName || 'your PC';
  if (!view.configured) {
    const missing = view.source.deviceKey === 'none' ? 'Add your Bark key below' : 'Add a Bark server below';
    return { title: 'Not set up', detail: `${missing} so ${pc} can reach this iPhone.`, tone: 'grey' };
  }
  const where = view.server ? barkPlace(view.server, pcName) : `the server in ${pc}’s config`;
  const place = where.startsWith('On ') ? `Bark ${where.charAt(0).toLowerCase()}${where.slice(1)}` : `Bark via ${where}`;
  // Set up but not ready: only an older PC server reports that (the current one sets ready = configured).
  if (!view.ready) return { title: 'Not ready', detail: `${pc} isn’t sending through ${place} yet, so nothing is sent.`, tone: 'amber' };
  return { title: 'Ready', detail: `Notifications go out through ${place}.`, tone: 'green' };
}

/** "****St12" → "••••St12" (what a person expects a hidden key to look like). */
export function maskForDisplay(masked: string): string {
  return masked.replace(/\*/g, '•');
}

/** A test's outcome, in plain words, for the toast. */
export function describeTestResult(r: { sent: boolean; reason?: string }, pcName?: string | null): { ok: boolean; title: string; message?: string } {
  const pc = pcName || 'your PC';
  if (r.sent) return { ok: true, title: 'Test sent', message: 'It should arrive on this iPhone in a few seconds.' };
  const reason = r.reason ?? '';
  if (reason === 'disabled') return { ok: false, title: 'Notifications are off', message: 'Turn on Allow notifications first.' };
  if (reason === 'muted_by_settings') return { ok: false, title: 'That notification is off', message: 'Turn it on under Send me.' };
  if (reason === 'not_configured') return { ok: false, title: 'Bark isn’t set up', message: 'Add your Bark key under Delivery.' };
  if (reason === 'invalid_bark_server') return { ok: false, title: 'Bark server address isn’t valid', message: 'Check it under Delivery.' };
  if (reason.startsWith('network_error')) return { ok: false, title: 'Couldn’t reach the Bark server', message: tail(reason) || `Check ${pc}’s internet connection.` };
  const http = /^bark_http_(\d{3})(?::\s*(.*))?$/.exec(reason);
  if (http) {
    const bad = http[1] === '400' || http[1] === '404';
    return { ok: false, title: `Bark refused it (${http[1]})`, message: bad ? 'Check your Bark key under Delivery.' : http[2] || undefined };
  }
  if (reason.startsWith('bark_error')) return { ok: false, title: 'Bark couldn’t send it', message: tail(reason) || undefined };
  return { ok: false, title: 'Couldn’t send the test', message: reason ? reason.replace(/_/g, ' ') : undefined };
}

function tail(reason: string): string {
  const i = reason.indexOf(':');
  return i >= 0 ? reason.slice(i + 1).trim() : '';
}
