/**
 * Settings data: types (from server/src/modules/settings/**), query keys and react-query hooks.
 * Query keys start with 'settings' so the Wave C screens (notifications, delivery) share the same cache.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi, type Paginated } from '@/shared/api';

/** A paired phone as the server shows it (`GET /api/settings/devices`). The calling phone has `current: true`. */
export interface PairedDevice {
  id: string;
  name: string;
  pairedAt: string;
  lastSeenAt: string | null;
  current: boolean;
}

/** `POST /api/settings/pairing-code` → a one-time 6-digit code, valid for 5 minutes. */
export interface PairingCode {
  code: string;
  expiresAt: string;
}

/** The PC mints every code valid for exactly 5 minutes (server/src/core/pairing.ts CODE_TTL_MS). */
export const PAIRING_CODE_TTL_MS = 5 * 60_000;

/**
 * When a code that just arrived runs out, on THIS phone's clock. The PC's `expiresAt` is on the PC's clock — comparing
 * it with the phone's would show too little (or too much) time, or "Expired" for a code that still works, whenever the
 * clocks differ. The code was minted moments ago, so count the fixed lifetime from its arrival instead.
 */
export function pairingDeadline(receivedAt: number = Date.now()): number {
  return receivedAt + PAIRING_CODE_TTL_MS;
}

export type NotificationCategory = 'pc_online' | 'claude_finished' | 'claude_approval';

/** `GET /api/settings/notifications` — master switch + one switch per category. */
export interface NotificationPrefs {
  enabled: boolean;
  categories: Record<NotificationCategory, boolean>;
}

/** `PUT /api/settings/notifications` body: any subset of the switches. */
export interface NotificationPrefsPatch {
  enabled?: boolean;
  categories?: Partial<Record<NotificationCategory, boolean>>;
}

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = ['pc_online', 'claude_finished', 'claude_approval'];

export const settingsKeys = {
  all: ['settings'] as const,
  devices: ['settings', 'devices'] as const,
  notifications: ['settings', 'notifications'] as const,
  bark: ['settings', 'bark'] as const,
  biometrics: ['settings', 'biometrics'] as const,
};

/** A personal app pairs a handful of phones: one page (server max 100) is the whole list. */
const DEVICES_LIMIT = 100;

export function useDevices() {
  const api = useApi();
  return useQuery({
    queryKey: settingsKeys.devices,
    queryFn: ({ signal }) => api.get<Paginated<PairedDevice>>('/api/settings/devices', { query: { limit: DEVICES_LIMIT }, signal }),
    select: (page) => page.items,
  });
}

export function useNotificationPrefs() {
  const api = useApi();
  return useQuery({
    queryKey: settingsKeys.notifications,
    queryFn: ({ signal }) => api.get<NotificationPrefs>('/api/settings/notifications', { signal }),
  });
}

export function devicePath(id: string): string {
  return `/api/settings/devices/${encodeURIComponent(id)}`;
}

/** Remove (unpair) another phone. The list drops it at once; the server's event refreshes it again. */
export function useRemoveDevice() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ id: string; revoked: boolean; wasCurrent: boolean }>(devicePath(id)),
    onSuccess: (_res, id) => {
      qc.setQueryData<Paginated<PairedDevice>>(settingsKeys.devices, (page) => (page ? { ...page, items: page.items.filter((d) => d.id !== id) } : page));
      void qc.invalidateQueries({ queryKey: settingsKeys.devices });
    },
  });
}

export function useCreatePairingCode() {
  const api = useApi();
  return useMutation({ mutationFn: () => api.post<PairingCode>('/api/settings/pairing-code') });
}
