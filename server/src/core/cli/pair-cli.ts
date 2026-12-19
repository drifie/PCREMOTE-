import { loadConfig } from '../../shared/config.ts';
import { openStore } from '../../shared/store.ts';
import { systemClock, type Clock } from '../clock.ts';
import { DEVICES_STORE, DeviceService, emptyDevicesFile } from '../devices.ts';
import { PAIRING_STORE, PairingService, emptyPairingFile } from '../pairing.ts';

/**
 * `npm run pair`: creates a one-time pairing code in the shared `core.pairing` store (the running
 * server sees it immediately) and prints it. Touches nothing but the data dir; no network.
 */
export async function runPairCli(opts: { dataDir?: string; clock?: Clock; out?: (line: string) => void } = {}): Promise<{
  code: string;
  expiresAt: string;
}> {
  const out = opts.out ?? ((l: string) => console.log(l));
  const clock = opts.clock ?? systemClock;
  const config = await loadConfig(opts.dataDir);
  const devices = new DeviceService({ store: openStore(config.dataDir, DEVICES_STORE, emptyDevicesFile), clock });
  const pairing = new PairingService({ store: openStore(config.dataDir, PAIRING_STORE, emptyPairingFile), devices, clock });
  const { code, expiresAt } = await pairing.createPairingCode();
  const status = await pairing.status();
  const minutes = Math.round((Date.parse(expiresAt) - clock.now()) / 60_000);
  out('');
  out(`  Pairing code:  ${code.slice(0, 3)} ${code.slice(3)}`);
  out(`  Valid for ${minutes} minutes (until ${new Date(expiresAt).toLocaleTimeString()}). One use only.`);
  out('  Type it into the PC Remote app on your iPhone.');
  if (status.locked && status.lockedUntil) {
    out('');
    out(`  WARNING: pairing is locked after too many wrong codes until ${new Date(status.lockedUntil).toLocaleTimeString()}.`);
    out('  This code only works after that.');
  }
  out('');
  return { code, expiresAt };
}
