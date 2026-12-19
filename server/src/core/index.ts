/**
 * Core section: secure connection (server, auth, /ws), pairing, notification sender, auto-connect (Tailscale watcher,
 * /api/core/info), auto-start (Task Scheduler task + supervisor, see autostart/) and the "PC is on" notification
 * (once per Windows boot, pc-online.ts, started by startServer).
 * Default export: Core's own SectionModule (/api/core). buildApp() mounts it next to the section modules.
 */
export { default } from './module.ts';
export { buildApp, type BuildAppOptions, type CoreServices } from './app.ts';
export { startServer, installShutdown, installCrashGuards, describeStartupError, type RunningServer, type StartServerOptions } from './server.ts';
export { startListening, isAllowedBindHost, type Listening } from './listen.ts';
export { ApiError, errorBody, type ErrorBody } from './errors.ts';
export { createBarkNotifier, barkPushUrl, buildBarkPayload, type BarkNotifierOptions } from './notifier.ts';
export { DeviceService, DEVICES_STORE } from './devices.ts';
export { PairingService, PAIRING_STORE } from './pairing.ts';
export { WsHub } from './ws-hub.ts';
export { getTailscaleIPv4, getTailscaleStatus, isTailscaleIPv4, probeTailscale, type TailscaleAddress, type TailscaleProbeResult } from './tailscale.ts';
export { NetworkState, type ConnectAddress, type NetworkSnapshot } from './network.ts';
export { TailscaleWatcher, NETWORK_CHANGED_TOPIC, TAILSCALE_RECHECK_MS } from './tailscale-watch.ts';
export {
  PcOnlineAnnouncer,
  PC_ONLINE_TOPIC,
  CORE_STATE_STORE,
  isSameBoot,
  bootTimeMs,
  resolveBootMs,
  bootEventOfThisUptime,
  bootIdentity,
  classifyResult,
  pcOnlineNotification,
  type PcOnlineEvent,
  type PcOnlineOutcome,
  type PcOnlineRecord,
  type PcOnlinePublishedRecord,
  type BootIdentity,
  type BootProbe,
  type CoreStateFile,
} from './pc-online.ts';
export { readBootEventTime, parseBootEventTime, bootEventArgs, BOOT_EVENT_QUERY } from './boot-event.ts';
export { ShutdownSignals, SHUTDOWN_MESSAGE, isSupervised } from './supervised.ts';
export { Supervisor, type SupervisorStatus } from './autostart/supervisor.ts';
export { RotatingLog } from './autostart/rotating-log.ts';
export { planInstall, runAutostartCommand, type AutostartDeps } from './autostart/commands.ts';
export { autostartPaths, TASK_NAME } from './autostart/paths.ts';
export type { CoreInfo } from './module.ts';
export { serverLoggerOptions, redactUrl } from './logging.ts';
export { systemClock, type Clock } from './clock.ts';
