import { execFile } from 'node:child_process';
import { isIPv4 } from 'node:net';

export type ExecFileFn = (
  file: string,
  args: string[],
  opts: { timeout: number; windowsHide: boolean; maxBuffer?: number },
) => Promise<{ stdout: string }>;

/** execFile without a shell, hidden, killed after the timeout. */
export const defaultExecFile: ExecFileFn = (file, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { ...opts, encoding: 'utf8', shell: false, killSignal: 'SIGKILL' }, (err, stdout) => {
      if (err) reject(err);
      else resolve({ stdout });
    });
  });

/** Tailscale hands out addresses from the CGNAT range 100.64.0.0/10. Anything else is refused as a bind address. */
export function isTailscaleIPv4(ip: string): boolean {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

export interface TailscaleIpResult {
  ip: string | null;
  /** Why there's no IP (logged out, not installed, timeout, unexpected output). */
  error?: string;
}

/** `tailscale ip -4` (read-only). Never throws. */
export async function getTailscaleIPv4(exec: ExecFileFn = defaultExecFile, timeoutMs = 5_000): Promise<TailscaleIpResult> {
  let stdout: string;
  try {
    ({ stdout } = await exec('tailscale', ['ip', '-4'], { timeout: timeoutMs, windowsHide: true }));
  } catch (err) {
    const e = err as Omit<NodeJS.ErrnoException, 'code'> & { code?: string | number; stderr?: string; stdout?: string };
    const output = (typeof e.stderr === 'string' && e.stderr.trim()) || (typeof e.stdout === 'string' && e.stdout.trim());
    const detail =
      output ||
      (typeof e.code === 'number' ? `exit code ${e.code} (logged out or stopped?)` : e.code) ||
      e.message ||
      String(err);
    return { ip: null, error: `tailscale ip -4 failed: ${String(detail).split(/\r?\n/)[0]}` };
  }
  const first = String(stdout).split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  if (!first) return { ip: null, error: 'tailscale ip -4 returned nothing' };
  if (!isTailscaleIPv4(first)) return { ip: null, error: `unexpected tailscale address "${first.slice(0, 64)}"` };
  return { ip: first };
}

/** The PC's own address on the tailnet, as the phone should store it. */
export interface TailscaleAddress {
  /** Tailscale IPv4 (100.64.0.0/10). */
  ip: string;
  /** MagicDNS name without the trailing dot, e.g. "laptop.tail1234.ts.net". Null when MagicDNS is off. */
  dnsName: string | null;
}

/** What a Tailscale probe found. `ip` null = not reachable over Tailscale right now (`error` says why). */
export interface TailscaleProbeResult {
  ip: string | null;
  dnsName?: string | null;
  error?: string;
}

/** `tailscale status --json` output is small without peers, but cap it anyway. */
export const STATUS_MAX_BUFFER = 4 * 1024 * 1024;

const DNS_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const DNS_NAME = new RegExp(`^(?=.{1,253}$)${DNS_LABEL}(?:\\.${DNS_LABEL})*$`);

/** "Laptop.Tail1234.TS.net." → "laptop.tail1234.ts.net". Anything that isn't a plain DNS name → null. */
export function normalizeDnsName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\.$/, '').toLowerCase();
  return DNS_NAME.test(name) ? name : null;
}

export type TailscaleStatusParse =
  | { kind: 'up'; address: TailscaleAddress }
  | { kind: 'down'; error: string }
  | { kind: 'invalid'; error: string };

/**
 * Reads the parts of `tailscale status --json` the phone needs: this PC's Tailscale IPv4 and MagicDNS name.
 * Only `BackendState: "Running"` counts as up. Peers, public endpoints (`Self.Addrs`) etc. are ignored on purpose.
 */
export function parseTailscaleStatus(stdout: string): TailscaleStatusParse {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return { kind: 'invalid', error: 'tailscale status --json returned invalid JSON' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { kind: 'invalid', error: 'tailscale status --json returned an unexpected shape' };
  }
  const status = data as { BackendState?: unknown; Self?: unknown; TailscaleIPs?: unknown };
  if (typeof status.BackendState !== 'string') {
    return { kind: 'invalid', error: 'tailscale status --json has no BackendState' };
  }
  if (status.BackendState !== 'Running') {
    return { kind: 'down', error: `Tailscale is not running (state: ${status.BackendState.slice(0, 40)})` };
  }
  const self = status.Self && typeof status.Self === 'object' ? (status.Self as { TailscaleIPs?: unknown; DNSName?: unknown }) : {};
  const ips = [self.TailscaleIPs, status.TailscaleIPs].flatMap((v) => (Array.isArray(v) ? v : []));
  const ip = ips.find((v): v is string => typeof v === 'string' && isTailscaleIPv4(v));
  if (!ip) return { kind: 'down', error: 'Tailscale is running but this PC has no Tailscale IPv4 address' };
  return { kind: 'up', address: { ip, dnsName: normalizeDnsName(self.DNSName) } };
}

/** `tailscale status --json --peers=false` (read-only). Never throws. */
export async function getTailscaleStatus(exec: ExecFileFn = defaultExecFile, timeoutMs = 5_000): Promise<TailscaleStatusParse> {
  let stdout: string;
  try {
    ({ stdout } = await exec('tailscale', ['status', '--json', '--peers=false'], {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: STATUS_MAX_BUFFER,
    }));
  } catch (err) {
    const e = err as { code?: unknown; stdout?: unknown; message?: unknown };
    // Some versions exit non-zero while still printing the status (e.g. when stopped): use it if it parses.
    if (typeof e.stdout === 'string' && e.stdout.trim()) {
      const parsed = parseTailscaleStatus(e.stdout);
      if (parsed.kind !== 'invalid') return parsed;
    }
    if (e.code === 'ENOENT') return { kind: 'down', error: 'tailscale is not installed (or not on PATH)' };
    const detail = typeof e.code === 'number' ? `exit code ${e.code}` : String(e.code ?? e.message ?? err);
    return { kind: 'invalid', error: `tailscale status --json failed: ${detail.split(/\r?\n/)[0]}` };
  }
  return parseTailscaleStatus(stdout);
}

/**
 * This PC's Tailscale address for listening and for the phone: `tailscale status --json` first (IP + MagicDNS name);
 * if that can't be read (old CLI, odd output) falls back to `tailscale ip -4` (IP only). Read-only, never throws.
 */
export async function probeTailscale(exec: ExecFileFn = defaultExecFile, timeoutMs = 5_000): Promise<TailscaleProbeResult> {
  const status = await getTailscaleStatus(exec, timeoutMs);
  if (status.kind === 'up') return { ip: status.address.ip, dnsName: status.address.dnsName };
  if (status.kind === 'down') return { ip: null, dnsName: null, error: status.error };
  const fallback = await getTailscaleIPv4(exec, timeoutMs);
  return fallback.ip ? { ip: fallback.ip, dnsName: null } : { ip: null, dnsName: null, error: `${status.error}; ${fallback.error}` };
}
