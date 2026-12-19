/**
 * PC addresses. The PC program listens on plain HTTP over Tailscale (encrypted by Tailscale), default port 7420.
 * Accepts what a person types: "laptop", "laptop.tail1234.ts.net", "100.64.0.1:7420", "http://laptop:7420/".
 */
export const DEFAULT_PORT = 7420;

/** Normalised base URL ("http://host:port", no trailing slash) or null when the input can't be an address. */
export function normalizeBaseUrl(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  let scheme = 'http';
  const m = /^(https?):\/\//i.exec(s);
  if (m) {
    scheme = m[1].toLowerCase();
    s = s.slice(m[0].length);
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    return null; // ws://, ftp:// …
  }
  s = s.replace(/[/?#].*$/, '');
  if (!s || /[\s@]/.test(s)) return null;

  let host = s;
  let port: number | null = null;
  const ipv6 = /^\[([0-9a-f:.]+)\](?::(\d+))?$/i.exec(s);
  if (ipv6) {
    host = `[${ipv6[1]}]`;
    port = ipv6[2] ? Number(ipv6[2]) : null;
  } else {
    const parts = s.split(':');
    if (parts.length > 2) return null;
    host = parts[0];
    if (parts.length === 2) {
      if (!/^\d{1,5}$/.test(parts[1])) return null;
      port = Number(parts[1]);
    }
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.?$/i.test(host)) return null;
    host = host.replace(/\.$/, '').toLowerCase();
  }
  if (port !== null && (port < 1 || port > 65535)) return null;
  return `${scheme}://${host}:${port ?? DEFAULT_PORT}`;
}

/** Base URL → WebSocket URL for live events: "ws://host:port/ws?token=…". */
export function wsUrlFor(baseUrl: string, token: string): string {
  const base = baseUrl.replace(/\/+$/, '').replace(/^http(s?):\/\//i, (_m, s: string) => `ws${s}://`);
  return `${base}/ws?token=${encodeURIComponent(token)}`;
}

/** "http://laptop.tail1234.ts.net:7420" → "laptop.tail1234.ts.net" (for captions). */
export function hostOf(baseUrl: string): string {
  return baseUrl.replace(/^[a-z]+:\/\//i, '').replace(/:\d+$/, '').replace(/\/.*$/, '');
}

/** Port of a base URL ("http://host:7420" → 7420). */
export function portOf(baseUrl: string): number {
  const m = /:(\d+)$/.exec(baseUrl.replace(/\/+$/, ''));
  return m ? Number(m[1]) : DEFAULT_PORT;
}

const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/i;
/** Most addresses kept to fall back on. */
export const MAX_FALLBACKS = 3;

/**
 * Other addresses of the same PC to try when the saved one stops answering (e.g. its Tailscale IP changed after a
 * re-install, while the MagicDNS name still works): normalised, best first, never loopback (that's the phone itself),
 * never the current address, no duplicates.
 */
export function fallbackUrls(current: string, candidates: readonly (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const c of candidates) {
    const url = c ? normalizeBaseUrl(c) : null;
    if (!url || url === current || out.includes(url) || LOOPBACK.test(hostOf(url))) continue;
    out.push(url);
    if (out.length >= MAX_FALLBACKS) break;
  }
  return out;
}

/** The PC's Tailscale addresses (from GET /api/health) on the port that answered — MagicDNS first. */
export function tailscaleUrls(baseUrl: string, tailscale: { ip: string; dnsName: string | null } | null | undefined): string[] {
  if (!tailscale) return [];
  const port = portOf(baseUrl);
  return [tailscale.dnsName ? `http://${tailscale.dnsName}:${port}` : null, tailscale.ip ? `http://${tailscale.ip.includes(':') ? `[${tailscale.ip}]` : tailscale.ip}:${port}` : null].filter(
    (u): u is string => !!u,
  );
}
