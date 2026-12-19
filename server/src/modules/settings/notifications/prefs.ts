import { DEFAULT_NOTIFICATION_PREFS, type NotificationCategory, type NotificationPrefs } from '../../../shared/types.ts';
import { ApiError } from '../errors.ts';
import { NOTIFICATION_CATEGORIES, isNotificationCategory } from './categories.ts';

/** A change from the phone: any subset of the switches. */
export interface NotificationPrefsPatch {
  enabled?: boolean;
  categories?: Partial<Record<NotificationCategory, boolean>>;
}

export function defaultPrefs(): NotificationPrefs {
  return { enabled: DEFAULT_NOTIFICATION_PREFS.enabled, categories: { ...DEFAULT_NOTIFICATION_PREFS.categories } };
}

/** Whatever is stored (old, partial, hand-edited) over the defaults — same rules as Core's notifier. */
export function normalizePrefs(stored: unknown): NotificationPrefs {
  const out = defaultPrefs();
  if (!stored || typeof stored !== 'object') return out;
  const s = stored as { enabled?: unknown; categories?: unknown };
  if (typeof s.enabled === 'boolean') out.enabled = s.enabled;
  if (s.categories && typeof s.categories === 'object') {
    for (const c of NOTIFICATION_CATEGORIES) {
      const v = (s.categories as Record<string, unknown>)[c];
      if (typeof v === 'boolean') out.categories[c] = v;
    }
  }
  return out;
}

const invalid = (message: string) => new ApiError(400, 'invalid_request', message);

/**
 * Strictly validates a PUT /notifications body (no type coercion: "false" or 0 are rejected, not guessed).
 * Accepts a full NotificationPrefs or any subset; unknown fields and categories are rejected.
 */
export function parsePrefsPatch(body: unknown): NotificationPrefsPatch {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Body must be a JSON object');
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (key !== 'enabled' && key !== 'categories') throw invalid(`Unknown field "${key.slice(0, 40)}"`);
  }
  const patch: NotificationPrefsPatch = {};
  if ('enabled' in b) {
    if (typeof b.enabled !== 'boolean') throw invalid('"enabled" must be true or false');
    patch.enabled = b.enabled;
  }
  if ('categories' in b) {
    const c = b.categories;
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw invalid('"categories" must be an object');
    const cats: Partial<Record<NotificationCategory, boolean>> = {};
    for (const [key, value] of Object.entries(c as Record<string, unknown>)) {
      if (!isNotificationCategory(key)) throw invalid(`Unknown category "${key.slice(0, 40)}"`);
      if (typeof value !== 'boolean') throw invalid(`Category "${key}" must be true or false`);
      cats[key] = value;
    }
    patch.categories = cats;
  }
  if (patch.enabled === undefined && (!patch.categories || Object.keys(patch.categories).length === 0)) {
    throw invalid('Nothing to change: send "enabled" and/or "categories"');
  }
  return patch;
}

export function applyPrefsPatch(current: NotificationPrefs, patch: NotificationPrefsPatch): NotificationPrefs {
  const next = normalizePrefs(current);
  if (patch.enabled !== undefined) next.enabled = patch.enabled;
  for (const c of NOTIFICATION_CATEGORIES) {
    const v = patch.categories?.[c];
    if (v !== undefined) next.categories[c] = v;
  }
  return next;
}
