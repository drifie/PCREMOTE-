import { hostname as osHostname, platform as osPlatform, release as osRelease, uptime as osUptime, version as osVersion } from 'node:os';

export interface HostInfo {
  hostname: string;
  os: string;
  uptimeSec: number;
}

/**
 * Human OS name. Windows 11 still reports "Windows 10 …" as its product name; build ≥ 22000 is Windows 11.
 * e.g. ("win32", "Windows 10 Home Single Language", "10.0.26300") → "Windows 11 Home Single Language (10.0.26300)".
 */
export function describeOs(platform: string, version: string, release: string): string {
  let name = version.trim();
  if (platform === 'win32') {
    const build = Number(release.split('.')[2]);
    if (Number.isFinite(build) && build >= 22000) name = name.replace(/^Windows 10\b/, 'Windows 11');
    if (!name) name = 'Windows';
  }
  if (!name) name = platform;
  return release ? `${name} (${release})` : name;
}

export interface HostDeps {
  hostname?: () => string;
  platform?: () => string;
  version?: () => string;
  release?: () => string;
  uptime?: () => number;
}

export function probeHost(deps: HostDeps = {}): HostInfo {
  const safe = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };
  return {
    hostname: safe(deps.hostname ?? osHostname, 'unknown'),
    os: describeOs(
      safe(deps.platform ?? osPlatform, 'unknown'),
      safe(deps.version ?? osVersion, ''),
      safe(deps.release ?? osRelease, ''),
    ),
    uptimeSec: Math.max(0, Math.floor(safe(deps.uptime ?? osUptime, 0))),
  };
}
