/**
 * Notification settings data: change the switches (optimistic, PUT /api/settings/notifications) and send a test
 * (POST /api/settings/notifications/test). Shapes from server/src/modules/settings/notifications/*.
 */
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useApi } from '@/shared/api';
import { NOTIFICATION_CATEGORIES, settingsKeys, type NotificationCategory, type NotificationPrefs, type NotificationPrefsPatch } from './api';

/** The notifier's answer to a test: `{ sent: true }` or `{ sent: false, reason }`. */
export interface TestNotificationResult {
  sent: boolean;
  reason?: string;
}

/** `prefs` with `patch` applied (same rules as the server's applyPrefsPatch). */
export function applyPrefsPatch(prefs: NotificationPrefs, patch: NotificationPrefsPatch): NotificationPrefs {
  return {
    enabled: patch.enabled ?? prefs.enabled,
    categories: { ...prefs.categories, ...stripUndefined(patch.categories) },
  };
}

/** Only the fields `patch` touches, taken from `source` (used to roll back or to take the server's answer). */
export function pickPatched(source: NotificationPrefs, patch: NotificationPrefsPatch): NotificationPrefsPatch {
  const out: NotificationPrefsPatch = {};
  if (patch.enabled !== undefined) out.enabled = source.enabled;
  if (patch.categories) {
    const cats: Partial<Record<NotificationCategory, boolean>> = {};
    for (const c of NOTIFICATION_CATEGORIES) if (patch.categories[c] !== undefined) cats[c] = source.categories[c];
    out.categories = cats;
  }
  return out;
}

function stripUndefined(c: NotificationPrefsPatch['categories']): Partial<Record<NotificationCategory, boolean>> {
  const out: Partial<Record<NotificationCategory, boolean>> = {};
  for (const k of NOTIFICATION_CATEGORIES) if (typeof c?.[k] === 'boolean') out[k] = c[k];
  return out;
}

/** Marks the switch-saving mutations, so live updates can tell which switches are still being saved. */
export const UPDATE_PREFS_KEY = ['settings', 'notifications', 'update'] as const;

/**
 * Prefs that arrived from the PC (a live event), with every switch that is still being saved from this phone kept
 * at what this phone shows. An event for switch A carries switch B's old value while B's save is in flight; taking
 * it as is would flip B back and forth. Each save's own answer then settles its switch.
 */
export function withPendingSwitches(qc: QueryClient, incoming: NotificationPrefs): NotificationPrefs {
  const current = qc.getQueryData<NotificationPrefs>(settingsKeys.notifications);
  if (!current) return incoming;
  const pending = qc.getMutationCache().findAll({ mutationKey: UPDATE_PREFS_KEY, status: 'pending' });
  return pending.reduce((acc, m) => {
    const patch = m.state.variables as NotificationPrefsPatch | undefined;
    return patch ? applyPrefsPatch(acc, pickPatched(current, patch)) : acc;
  }, incoming);
}

/**
 * Flip switches at once (optimistic); the PC's answer then confirms them. Each PUT carries only the switch that
 * changed, so quick taps on different switches never undo each other, and a failure puts back only its own switch.
 */
export function useUpdateNotificationPrefs() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: UPDATE_PREFS_KEY,
    mutationFn: (patch: NotificationPrefsPatch) => api.put<NotificationPrefs>('/api/settings/notifications', patch),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: settingsKeys.notifications });
      const prev = qc.getQueryData<NotificationPrefs>(settingsKeys.notifications);
      if (prev) qc.setQueryData<NotificationPrefs>(settingsKeys.notifications, applyPrefsPatch(prev, patch));
      return { prev };
    },
    onSuccess: (next, patch) => {
      qc.setQueryData<NotificationPrefs>(settingsKeys.notifications, (cur) => (cur ? applyPrefsPatch(cur, pickPatched(next, patch)) : next));
    },
    onError: (_err, patch, ctx) => {
      const prev = ctx?.prev;
      if (prev) qc.setQueryData<NotificationPrefs>(settingsKeys.notifications, (cur) => (cur ? applyPrefsPatch(cur, pickPatched(prev, patch)) : prev));
      void qc.invalidateQueries({ queryKey: settingsKeys.notifications });
    },
  });
}

/**
 * Which category a "Send test notification" uses: the first one that is switched on (Claude finished first —
 * the one you get most), so the test isn't silently muted. Null when nothing would be sent.
 */
const TEST_ORDER: readonly NotificationCategory[] = ['claude_finished', 'claude_approval', 'pc_online'];

export function testCategory(prefs: NotificationPrefs | undefined): NotificationCategory | null {
  if (!prefs?.enabled) return null;
  return TEST_ORDER.find((c) => prefs.categories?.[c]) ?? null;
}

export function useSendTestNotification() {
  const api = useApi();
  return useMutation({
    mutationFn: (category: NotificationCategory) => api.post<TestNotificationResult>('/api/settings/notifications/test', { category }),
  });
}
