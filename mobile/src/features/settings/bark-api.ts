/**
 * Bark delivery data: GET/PUT /api/settings/bark (server/src/modules/settings/notifications/bark.ts).
 * The PC never sends the real device key back — only a masked "****St12".
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '@/shared/api';
import { settingsKeys } from './api';

export type BarkSource = 'settings' | 'config' | 'none';

/** What GET /api/settings/bark returns. */
export interface BarkView {
  /** Saved Bark server URL ("" = none saved here; the PC may still use one from its config.json). */
  server: string;
  /** Masked key, e.g. "****St12"; "" when none is saved here. */
  deviceKey: string;
  deviceKeySet: boolean;
  /** A usable server and key are set (here or in the PC's config.json). */
  configured: boolean;
  /** Notifications can actually go out (the PC sets it to `configured`). */
  ready: boolean;
  source: { server: BarkSource; deviceKey: BarkSource };
}

/** PUT body: undefined = keep, "" = clear (the PC falls back to its config.json). */
export interface BarkPatch {
  server?: string;
  deviceKey?: string;
}

export function isBarkView(v: unknown): v is BarkView {
  if (!v || typeof v !== 'object') return false;
  const b = v as BarkView;
  return typeof b.server === 'string' && typeof b.configured === 'boolean' && typeof b.ready === 'boolean' && !!b.source && typeof b.source === 'object';
}

export function useBarkSettings() {
  const api = useApi();
  return useQuery({
    queryKey: settingsKeys.bark,
    queryFn: ({ signal }) => api.get<BarkView>('/api/settings/bark', { signal }),
  });
}

export function useSaveBark() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: BarkPatch) => api.put<BarkView>('/api/settings/bark', patch),
    onSuccess: (view) => qc.setQueryData(settingsKeys.bark, view),
  });
}
