import type { SectionModule } from '../shared/types.ts';
import type { ConnectAddress } from './network.ts';
import type { TailscaleAddress } from './tailscale.ts';

/** GET /api/core/info — everything the phone stores to find this PC again. */
export interface CoreInfo {
  app: 'pc-remote';
  version: string;
  hostname: string;
  startedAt: string;
  /** Seconds since the PC program started. */
  uptimeSec: number;
  port: number;
  /** Where to reconnect, best first (MagicDNS name, Tailscale IP, loopback). */
  addresses: ConnectAddress[];
  /** Every bound "host:port". */
  listening: string[];
  tailscale: TailscaleAddress | null;
}

/**
 * Core's own authenticated routes, mounted under /api/core.
 * GET /api/core/me — the paired phone this token belongs to (lets the app verify its token).
 * GET /api/core/info — addresses, port, version, uptime (auto-connect).
 */
const coreModule: SectionModule = {
  name: 'core',
  async register(app) {
    app.get('/me', async (request) => ({ device: request.device ?? null }));

    app.get('/info', async (): Promise<CoreInfo> => {
      const core = app.core;
      const net = core.network.snapshot();
      return {
        app: 'pc-remote',
        version: core.version,
        hostname: core.hostname,
        startedAt: core.startedAt,
        uptimeSec: Math.max(0, Math.floor((core.clock.now() - Date.parse(core.startedAt)) / 1000)),
        port: net.port,
        addresses: net.addresses,
        listening: net.listening,
        tailscale: net.tailscale,
      };
    });
  },
};

export default coreModule;
