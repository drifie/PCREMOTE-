import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { withRetryAfter } from './api/retry-after';

/**
 * Core — mock handlers for /api/health, /api/pair, /api/core/* (shapes from server/src/core/routes.ts + module.ts).
 * Sample PC matches the design: LAPTOP on Tailscale, up 3h 12m, version 0.1.0.
 * Pairing codes: "000000" → invalid_code (401), "999999" → pairing_locked (429, retryAfterSec 300 like the server's
 * Retry-After), any other 6 digits pairs.
 */
const HOST = 'LAPTOP';
const VERSION = '0.1.0';
const UPTIME_SEC = 3 * 3600 + 12 * 60;
const TAILSCALE = { ip: '100.101.102.103', dnsName: 'laptop.tail1234.ts.net' };

const startedAt = () => new Date(Date.now() - UPTIME_SEC * 1000).toISOString();

export const MOCK_DEVICE = { id: 'dev-iphone', name: 'iPhone', pairedAt: '2026-12-01T09:30:00.000Z', lastSeenAt: new Date().toISOString() };

export const coreMocks: MockHandlers = {
  'GET /api/health': () => ({ app: 'pc-remote', version: VERSION, hostname: HOST, startedAt: startedAt(), tailscale: TAILSCALE }),

  'POST /api/pair': (req) => {
    const { code, deviceName } = (req.body ?? {}) as { code?: string; deviceName?: string };
    if (!code || !/^\d{6}$/.test(code) || !deviceName) throw new ApiError(400, 'invalid_request', 'code must be 6 digits and deviceName is required');
    if (code === '000000') throw new ApiError(401, 'invalid_code', 'Pairing code is wrong or expired');
    if (code === '999999') {
      const retryAfter = 300;
      const until = new Date(Date.now() + retryAfter * 1000).toISOString();
      throw withRetryAfter(new ApiError(429, 'pairing_locked', `Too many wrong codes. Pairing is locked until ${until}`), retryAfter);
    }
    return { token: 'mock-token', device: { ...MOCK_DEVICE, name: deviceName, pairedAt: new Date().toISOString() } };
  },

  'GET /api/core/me': () => ({ device: MOCK_DEVICE }),

  'GET /api/core/info': () => ({
    app: 'pc-remote',
    version: VERSION,
    hostname: HOST,
    startedAt: startedAt(),
    uptimeSec: UPTIME_SEC,
    port: 7420,
    addresses: [
      { kind: 'tailscale_dns', host: TAILSCALE.dnsName, port: 7420, url: `http://${TAILSCALE.dnsName}:7420`, listening: true },
      { kind: 'tailscale_ip', host: TAILSCALE.ip, port: 7420, url: `http://${TAILSCALE.ip}:7420`, listening: true },
      { kind: 'loopback', host: '127.0.0.1', port: 7420, url: 'http://127.0.0.1:7420', listening: true },
    ],
    listening: [`${TAILSCALE.ip}:7420`, '127.0.0.1:7420'],
    tailscale: TAILSCALE,
  }),
};
