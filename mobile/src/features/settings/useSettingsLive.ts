/**
 * Live updates for the Settings screens: keeps the paired-phones list, notification switches, Bark delivery and PC
 * info fresh when anything changes on the PC (another phone paired/removed, prefs or Bark edited elsewhere,
 * Tailscale address moved).
 */
import { useQueryClient } from '@tanstack/react-query';
import { coreInfoKey } from '@/core/connection';
import { useBusEvent, type BusEvent } from '@/shared/events';
import { settingsKeys, type NotificationPrefs } from './api';
import { isBarkView } from './bark-api';
import { withPendingSwitches } from './notifications-api';

function isPrefs(v: unknown): v is NotificationPrefs {
  return !!v && typeof v === 'object' && typeof (v as NotificationPrefs).enabled === 'boolean' && typeof (v as NotificationPrefs).categories === 'object';
}

export function useSettingsLive(): void {
  const qc = useQueryClient();

  useBusEvent('settings', (e: BusEvent) => {
    if (e.topic === 'settings.devices.changed') void qc.invalidateQueries({ queryKey: settingsKeys.devices });
    else if (e.topic === 'settings.notifications.changed') {
      // The event carries the full new prefs; switches this phone is still saving keep what it shows.
      if (isPrefs(e.data)) qc.setQueryData(settingsKeys.notifications, withPendingSwitches(qc, e.data));
      else void qc.invalidateQueries({ queryKey: settingsKeys.notifications });
    } else if (e.topic === 'settings.bark.changed') {
      // The event carries the masked view (never the key itself).
      if (isBarkView(e.data)) qc.setQueryData(settingsKeys.bark, e.data);
      else void qc.invalidateQueries({ queryKey: settingsKeys.bark });
    }
  });

  // core.device.paired / core.device.revoked
  useBusEvent('core.device', () => {
    void qc.invalidateQueries({ queryKey: settingsKeys.devices });
  });

  useBusEvent('core.network', () => {
    void qc.invalidateQueries({ queryKey: coreInfoKey });
  });
}
