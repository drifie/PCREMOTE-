import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { ModuleContext, SectionModule } from '../../shared/types.ts';
import { ATTACHMENTS_DIR, AttachmentStore, type AttachmentStoreOptions } from './attachments/attachment-store.ts';
import { spawnFfmpegRunner, type FfmpegRunner } from './attachments/ffmpeg-runner.ts';
import { FfmpegImageConverter, type ImageConverter } from './attachments/image-convert.ts';
import { registerAttachmentRoutes } from './attachments/routes.ts';
import { registerChatRoutes } from './chat/routes.ts';
import { installErrorHandler } from './errors.ts';
import { OpenCodeClient } from './live/opencode-client.ts';
import { opencodeQuery } from './live/opencode-query.ts';
import { registerNewSessionRoutes } from './live/routes.ts';
import { SessionManager, type SessionManagerOptions } from './live/session-manager.ts';
import { sdkQuery } from './live/sdk-query.ts';
import type { PermissionBroker, QueryFn } from './live/types.ts';
import { ClaudeNotifications } from './notifications/claude-notifications.ts';
import { PhonePermissionBroker, type PhonePermissionBrokerOptions } from './permissions/phone-broker.ts';
import { registerPermissionRoutes } from './permissions/routes.ts';
import { PromptLibrary } from './prompts/prompt-library.ts';
import { registerPromptRoutes } from './prompts/routes.ts';
import { PROMPT_STORE } from './prompts/types.ts';
import { OpenCodeSessionSource } from './sessions/opencode-session-source.ts';
import { registerSessionRoutes } from './sessions/routes.ts';
import { SessionIndex, type SessionIndexOptions } from './sessions/session-index.ts';
import type { SessionOverlay, SessionSource } from './sessions/types.ts';

/**
 * claude section — routes are mounted under /api/claude.
 *   Sessions list / history: OpenCode sessions (all of them, via the local `opencode serve` API)
 *     or, when a test injects a `query`, the legacy Claude Code transcript index.
 *   Live sessions: SessionManager over an OpenCode-backed QueryFn (or the injected query).
 *   Wave C: live chat view (merged messages, reply / resume, stop), approve / deny from the phone
 *           (PhonePermissionBroker) and image attachments from the phone.
 *   Wave D: notifications — approval requests and finished turns become phone notifications
 *           (ClaudeNotifications, bus → ctx.notifier).
 */

/** Longest time module stop() waits for in-flight phone notifications before shutdown goes on. */
export const NOTIFICATION_FLUSH_MS = 3_000;

export interface ClaudeServices {
  sessions: SessionSource;
  prompts: PromptLibrary;
  live: SessionManager;
  /** Phone approvals — the broker of every live session (unless a test injects its own). */
  permissions: PhonePermissionBroker;
  attachments: AttachmentStore;
  /** Bus → phone notifications (approval needed, turn finished). */
  notifications: ClaudeNotifications;
  /** OpenCode client of the OpenCode backend (closed on module stop); absent in legacy mode. */
  opencode?: OpenCodeClient;
}

/** OpenCode backend overrides (tests: a fake fetch or an already-built client). */
export interface OpenCodeModuleOptions {
  client?: OpenCodeClient;
  url?: string;
  command?: string;
  port?: number;
  password?: string;
  fetch?: typeof fetch;
  startTimeoutMs?: number;
}

export interface ClaudeModuleOptions {
  /** Overrides for the session index (tests: throttle, cache size, clock). */
  sessionIndex?: Partial<Omit<SessionIndexOptions, 'projectsDir'>>;
  /** Clock for prompts, live sessions, approvals and attachments (tests). */
  now?: () => Date;
  /** Legacy Agent-SDK-shaped query() — tests inject a fake and get the legacy transcript index. */
  query?: QueryFn;
  /** OpenCode backend overrides (default reads the config's opencode* fields). */
  opencode?: OpenCodeModuleOptions;
  /** Legacy Claude transcript projects dir (default: ctx.config.claudeProjectsDir, then ~/.claude/projects). */
  claudeProjectsDir?: string;
  /** Tool-permission decisions for live sessions (default: ask the phone). */
  broker?: PermissionBroker;
  /** Limits of the phone approval broker (tests). */
  permissions?: Partial<Pick<PhonePermissionBrokerOptions, 'maxPending'>>;
  /** Limits/timeouts of the live session manager (tests). */
  liveSessions?: Partial<
    Pick<SessionManagerOptions, 'maxLive' | 'startTimeoutMs' | 'stopTimeoutMs' | 'maxTracked' | 'newMessageId'>
  >;
  /** Folder check for POST /sessions and resumes (tests); default: must be an existing directory. */
  resolveCwd?: (value: unknown) => Promise<string>;
  /** Image conversion: a whole converter, or just the ffmpeg/ffprobe runners (tests); default: real ffmpeg. */
  imageConverter?: ImageConverter;
  ffmpegRunner?: FfmpegRunner;
  ffprobeRunner?: FfmpegRunner;
  /** Attachment store tuning (tests: ttl, sweep interval). */
  attachments?: Partial<Pick<AttachmentStoreOptions, 'ttlMs' | 'sweepIntervalMs' | 'maxConcurrent'>>;
  /** How long stop() waits for notifications already being sent (default NOTIFICATION_FLUSH_MS). */
  notificationFlushMs?: number;
  /** Called once the services exist — lets tests (and later waves) reach them. */
  onReady?: (services: ClaudeServices) => void;
}

/** One user message id in OpenCode shape (msg_ + 32 hex), so live and history ids agree. */
export function openCodeMessageId(): string {
  return `msg_${randomUUID().replace(/-/g, '')}`;
}

export function createClaudeServices(ctx: ModuleContext, opts: ClaudeModuleOptions = {}): ClaudeServices {
  const now = opts.now ? { now: opts.now } : {};
  // Legacy Claude Code transcript index + injected query = test/old wiring only; real servers use OpenCode.
  const legacy =
    !!opts.query || !!opts.sessionIndex || !!opts.claudeProjectsDir || !!ctx.config.claudeProjectsDir;
  const oc = opts.opencode;
  const client = legacy
    ? undefined
    : (oc?.client ??
      new OpenCodeClient({
        url: oc?.url ?? ctx.config.opencodeUrl,
        command: oc?.command ?? ctx.config.opencodeCommand,
        port: oc?.port ?? ctx.config.opencodePort,
        password: oc?.password ?? ctx.config.opencodePassword,
        ...(oc?.startTimeoutMs !== undefined ? { startTimeoutMs: oc.startTimeoutMs } : {}),
        ...(oc?.fetch ? { fetch: oc.fetch } : {}),
        log: ctx.log,
      }));

  const sessions: SessionSource = legacy
    ? new SessionIndex({
        log: ctx.log,
        ...opts.sessionIndex,
        projectsDir: opts.claudeProjectsDir ?? ctx.config.claudeProjectsDir ?? join(homedir(), '.claude', 'projects'),
      })
    : new OpenCodeSessionSource({ client: client as OpenCodeClient, log: ctx.log });
  const query: QueryFn = opts.query ?? (legacy ? sdkQuery : opencodeQuery(client as OpenCodeClient, ctx.log));
  const prompts = new PromptLibrary(ctx.store<unknown>(PROMPT_STORE, () => []), { bus: ctx.bus, ...now });
  const permissions = new PhonePermissionBroker({ bus: ctx.bus, log: ctx.log, ...opts.permissions, ...now });
  const live = new SessionManager({
    ...opts.liveSessions,
    query,
    bus: ctx.bus,
    log: ctx.log,
    broker: opts.broker ?? permissions,
    ...(legacy ? {} : { newMessageId: opts.liveSessions?.newMessageId ?? openCodeMessageId }),
    ...now,
  });
  const converter =
    opts.imageConverter ??
    new FfmpegImageConverter({
      run: opts.ffmpegRunner ?? spawnFfmpegRunner(ctx.config.ffmpegPath),
      probe: opts.ffprobeRunner ?? spawnFfmpegRunner(ctx.config.ffprobePath),
      log: ctx.log,
    });
  const attachments = new AttachmentStore({
    ...opts.attachments,
    dir: join(ctx.config.dataDir, ATTACHMENTS_DIR),
    converter,
    log: ctx.log,
    ...now,
  });
  const notifications = new ClaudeNotifications({ bus: ctx.bus, notifier: ctx.notifier, log: ctx.log });
  sessions.setOverlay(live);
  return {
    sessions,
    prompts,
    live,
    permissions,
    attachments,
    notifications,
    ...(client ? { opencode: client } : {}),
  };
}

export function createClaudeModule(opts: ClaudeModuleOptions = {}): SectionModule {
  const active = new Set<ClaudeServices>();
  return {
    name: 'claude',
    async register(app: FastifyInstance, ctx: ModuleContext) {
      const services = createClaudeServices(ctx, opts);
      active.add(services);
      installErrorHandler(app);
      registerSessionRoutes(app, services.sessions);
      const resolveCwd = opts.resolveCwd ? { resolveCwd: opts.resolveCwd } : {};
      registerNewSessionRoutes(app, {
        manager: services.live,
        prompts: services.prompts,
        attachments: services.attachments,
        log: ctx.log,
        ...resolveCwd,
      });
      registerChatRoutes(app, {
        manager: services.live,
        sessions: services.sessions,
        attachments: services.attachments,
        ...resolveCwd,
      });
      registerPermissionRoutes(app, services.permissions);
      await registerAttachmentRoutes(app, services.attachments);
      registerPromptRoutes(app, services.prompts);
      services.attachments.start();
      services.notifications.start();
      opts.onReady?.(services);
    },
    async stop() {
      // Stop notifying (shutdown must not page the phone for every session it closes), deny open
      // approvals, close every live Claude session (kills their processes), stop the attachment
      // sweeper and kill running ffmpeg conversions, then drop caches. Pushes that were already
      // being sent (e.g. "Claude finished" just before shutdown) get a bounded time to reach Bark,
      // in parallel with closing the sessions — Core exits the process right after stop().
      const all = [...active];
      active.clear();
      for (const s of all) {
        s.notifications.stop();
        s.permissions.stop();
        s.attachments.stop();
      }
      const flushMs = opts.notificationFlushMs ?? NOTIFICATION_FLUSH_MS;
      await Promise.all([
        ...all.map((s) => s.live.stop()),
        ...all.map((s) => s.notifications.settle(flushMs)),
      ]);
      for (const s of all) {
        s.sessions.setOverlay(null);
        s.sessions.clear();
        s.opencode?.close();
      }
    },
  };
}

const claudeModule: SectionModule = createClaudeModule();

export default claudeModule;
