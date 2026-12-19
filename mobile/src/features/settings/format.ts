/** Small pure helpers for the Settings screens (wording matches the design). */
import type { DotTone } from '@/core/ui';
import { formatAgo, formatRelative } from '@/core/ui';
import type { ConnectionState } from '@/shared/events';
import { NOTIFICATION_CATEGORIES, type NotificationPrefs, type PairedDevice } from './api';

/** "Notifications" row value: "All on" · "Off" · "2 on". */
export function notificationsSummary(prefs: NotificationPrefs | undefined | null): string | null {
  if (!prefs) return null;
  if (!prefs.enabled) return 'Off';
  const on = NOTIFICATION_CATEGORIES.filter((c) => prefs.categories?.[c]).length;
  if (on === NOTIFICATION_CATEGORIES.length) return 'All on';
  if (on === 0) return 'Off';
  return `${on} on`;
}

/** Tailscale MagicDNS (*.ts.net or a bare machine name) or a CGNAT 100.64.0.0/10 address. */
export function isTailscaleHost(host: string | null | undefined): boolean {
  if (!host) return true; // the app only pairs over Tailscale; unknown = assume it
  const h = host.toLowerCase();
  if (h.endsWith('.ts.net')) return true;
  const ip = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (ip) return Number(ip[1]) === 100 && Number(ip[2]) >= 64 && Number(ip[2]) <= 127;
  return !h.includes('.') && h !== 'localhost';
}

/** "● Online via Tailscale" line under the PC name. */
export function connectionLine(state: ConnectionState, host?: string | null): { text: string; tone: DotTone } {
  switch (state) {
    case 'online':
      return { text: isTailscaleHost(host) ? 'Online via Tailscale' : 'Online', tone: 'green' };
    case 'connecting':
      return { text: 'Connecting…', tone: 'amber' };
    case 'offline':
      return { text: 'Offline', tone: 'grey' };
    default:
      return { text: 'Not paired', tone: 'grey' };
  }
}

/** Paired-phones row subtitle: "This phone" · "Last used 2h ago" · "Paired 12 Dec". */
export function deviceSubtitle(d: PairedDevice, now: number = Date.now()): string {
  if (d.current) return 'This phone';
  if (d.lastSeenAt) return `Last used ${formatAgo(d.lastSeenAt, now)}`;
  const paired = formatRelative(d.pairedAt, now);
  return paired ? `Paired ${paired === 'now' ? 'just now' : paired}` : 'Paired';
}

/** "482913" → "482 913" (easier to read out and type). */
export function spacedCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/** Seconds → "4:05". */
export function mmss(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Human label for a PC address kind from /api/core/info. */
export function addressLabel(kind: string): string {
  switch (kind) {
    case 'tailscale_dns':
      return 'Tailscale name';
    case 'tailscale_ip':
      return 'Tailscale IP';
    case 'loopback':
      return 'This PC only';
    default:
      return 'Address';
  }
}
