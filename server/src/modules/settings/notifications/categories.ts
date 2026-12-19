import type { NotificationCategory } from '../../../shared/types.ts';

/** Every notification category, in the order the Settings screen lists them. */
export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = ['pc_online', 'claude_finished', 'claude_approval'];

export function isNotificationCategory(v: unknown): v is NotificationCategory {
  return typeof v === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(v);
}
