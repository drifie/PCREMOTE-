import { LOCALHOST } from './listen.ts';
import type { TailscaleAddress } from './tailscale.ts';

/** How the phone can reach this PC, best first. */
export type ConnectAddressKind = 'tailscale_dns' | 'tailscale_ip' | 'loopback';

export interface ConnectAddress {
  kind: ConnectAddressKind;
  host: string;
  port: number;
  /** Base URL of the API, e.g. "http://laptop.tail1234.ts.net:7420". */
  url: string;
  /** True when the server is accepting connections on this address right now. */
  listening: boolean;
}

/** Payload of `core.network.changed` and the network part of `GET /api/core/info`. */
export interface NetworkSnapshot {
  tailscale: TailscaleAddress | null;
  port: number;
  addresses: ConnectAddress[];
  /** Every bound "host:port". */
  listening: string[];
}

/** "100.64.0.1:7420" → "100.64.0.1". */
export function hostOf(address: string): string {
  const i = address.lastIndexOf(':');
  return i < 0 ? address : address.slice(0, i);
}

/**
 * Where the server can be reached: the Tailscale address (once known) and the bound listeners.
 * Read by GET /api/health and GET /api/core/info; written by startServer and the Tailscale watcher.
 */
export class NetworkState {
  #tailscale: TailscaleAddress | null = null;
  #port: number;
  #listening: () => readonly string[] = () => [];
  #disposers: (() => void)[] = [];

  /** `port` = the configured port until the server actually listens. */
  constructor(port: number) {
    this.#port = port;
  }

  get tailscale(): TailscaleAddress | null {
    return this.#tailscale ? { ...this.#tailscale } : null;
  }

  get port(): number {
    return this.#port;
  }

  get listening(): string[] {
    return [...this.#listening()];
  }

  /** Called once the server listens: the real port and a live view of the bound addresses. */
  attach(port: number, listening: () => readonly string[]): void {
    this.#port = port;
    this.#listening = listening;
  }

  /** Returns true when the address actually changed. */
  setTailscale(next: TailscaleAddress | null): boolean {
    const prev = this.#tailscale;
    if (prev === next || (prev && next && prev.ip === next.ip && prev.dnsName === next.dnsName)) return false;
    this.#tailscale = next ? { ip: next.ip, dnsName: next.dnsName } : null;
    return true;
  }

  isListeningOn(host: string): boolean {
    return this.#listening().some((a) => hostOf(a) === host);
  }

  /** Addresses for the phone, best first: MagicDNS name (survives IP changes), Tailscale IP, then loopback. */
  addresses(): ConnectAddress[] {
    const port = this.#port;
    const make = (kind: ConnectAddressKind, host: string, listening: boolean): ConnectAddress => ({
      kind,
      host,
      port,
      url: `http://${host}:${port}`,
      listening,
    });
    const out: ConnectAddress[] = [];
    const ts = this.#tailscale;
    if (ts) {
      const up = this.isListeningOn(ts.ip);
      if (ts.dnsName) out.push(make('tailscale_dns', ts.dnsName, up));
      out.push(make('tailscale_ip', ts.ip, up));
    }
    out.push(make('loopback', LOCALHOST, this.isListeningOn(LOCALHOST)));
    return out;
  }

  snapshot(): NetworkSnapshot {
    return { tailscale: this.tailscale, port: this.#port, addresses: this.addresses(), listening: this.listening };
  }

  /** Runs `fn` when the app closes (e.g. stops the Tailscale watcher). */
  onDispose(fn: () => void): void {
    this.#disposers.push(fn);
  }

  dispose(): void {
    const fns = this.#disposers.splice(0);
    for (const fn of fns) {
      try {
        fn();
      } catch {
        // a failing disposer must not block the others
      }
    }
  }
}
