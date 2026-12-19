// PC Remote — the PC program. `npm start` runs this file.
import { describeStartupError, installCrashGuards, installShutdown, startServer, type RunningServer } from './core/index.ts';
import { serverLoggerOptions } from './core/logging.ts';
import { ShutdownSignals } from './core/supervised.ts';
import { modules } from './modules/registry.ts';
import { loadConfig } from './shared/config.ts';

let server: RunningServer | null = null;

// Before anything else: a stray rejected promise in any section must not kill the remote-control server.
const guards = installCrashGuards({
  getStop: () => server?.stop ?? null,
  log: {
    error(obj, msg) {
      if (server) server.app.log.error(obj, msg);
      else console.error(msg ?? 'error', (obj as { err?: unknown } | null)?.err ?? obj);
    },
  },
});

// SIGINT/SIGTERM, plus the auto-start supervisor's IPC shutdown request (Windows can't send SIGTERM to a hidden
// process). Created early so a request that arrives while the server is still starting isn't lost.
const signals = new ShutdownSignals();

const config = await loadConfig();
try {
  // startServer closes the app it built (stopping every section) when listening fails.
  server = await startServer({ config, modules, logger: serverLoggerOptions() });
} catch (err) {
  console.error(describeStartupError(err, config.port));
  process.exit(1);
}
// Both paths share one shutdown (listening.close() returns the same promise); a crash keeps the exit code at 1 even if
// a signal's shutdown finishes first, so the auto-start's restart-on-crash sees the crash.
installShutdown(server.stop, { log: server.app.log, exit: (code) => process.exit(guards.crashed ? 1 : code), proc: signals });
