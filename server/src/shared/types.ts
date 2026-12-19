import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { EventBus } from './bus.ts';
import type { AppConfig } from './config.ts';
import type { JsonStore } from './store.ts';

/** Which kind of notification — the Settings section lets the owner switch each one on/off. */
export type NotificationCategory = 'pc_online' | 'claude_finished' | 'claude_approval';

export interface Notification {
  category: NotificationCategory;
  title: string;
  body: string;
  /** Opened when the notification is tapped, e.g. "pcremote://claude/session/<id>". */
  url?: string;
  /** Groups notifications on the phone, e.g. a session id. */
  group?: string;
}

export interface NotifyResult {
  sent: boolean;
  /** Why it was not sent: "disabled", "not_configured", "muted_by_settings", or an error message. */
  reason?: string;
}

/** Implemented by Core (Wave A · Notification sender). Never throws — failures come back as { sent: false }. */
export interface Notifier {
  notify(n: Notification): Promise<NotifyResult>;
}

/** Stored at "settings.notifications" — written by the Settings section, read by Core's notifier. */
export interface NotificationPrefs {
  enabled: boolean;
  categories: Record<NotificationCategory, boolean>;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  enabled: true,
  categories: { pc_online: true, claude_finished: true, claude_approval: true },
};

/**
 * Stored at "settings.bark" — the owner can enter their Bark key from the phone (Settings section).
 * Core's notifier uses these when non-empty, otherwise falls back to config.barkServer / config.barkDeviceKey.
 */
export interface BarkSettings {
  server: string;
  deviceKey: string;
}

/** Store names shared between sections. */
export const STORES = {
  notificationPrefs: 'settings.notifications',
  bark: 'settings.bark',
} as const;

/** A paired phone. */
export interface Device {
  id: string;
  name: string;
  pairedAt: string;
  lastSeenAt?: string;
}

/** Implemented by Core (Wave A · Pairing). Used by the Settings section (Wave C · Connected PC). */
export interface DeviceRegistry {
  list(): Promise<Device[]>;
  /** Removes a phone; its token stops working immediately. Returns false if not found. */
  revoke(id: string): Promise<boolean>;
  /** New one-time code the phone types in to pair. */
  createPairingCode(): Promise<{ code: string; expiresAt: string }>;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** The paired phone making this request. Set by Core's auth hook; undefined only on public routes and in makeTestApp. */
    device?: Device;
  }
}

/** Everything a section module gets from Core. */
export interface ModuleContext {
  config: AppConfig;
  bus: EventBus;
  notifier: Notifier;
  devices: DeviceRegistry;
  /** Opens a JSON store in the data dir. Prefix names with the section: "claude.prompts". */
  store<T>(name: string, fallback: () => T): JsonStore<T>;
  log: FastifyBaseLogger;
}

/**
 * One section of the backend (claude, pc, files, media, settings).
 * Core mounts it under /api/<name> behind pairing auth: a route "/sessions" becomes "/api/claude/sessions".
 */
export interface SectionModule {
  name: string;
  register(app: FastifyInstance, ctx: ModuleContext): Promise<void>;
  /** Called on shutdown: stop child processes, close watchers. */
  stop?(): Promise<void>;
}
