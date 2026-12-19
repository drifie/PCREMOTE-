// Entry point for `npm run autostart:install` / `autostart:uninstall` / `autostart:status`.
// install/uninstall change Windows Task Scheduler for the current user — run them yourself, only when you mean it.
import { parseAutostartFlags, realFs, runAutostartCommand } from '../autostart/commands.ts';
import { querySupervisor } from '../autostart/instance-lock.ts';
import { serverRoot } from '../autostart/paths.ts';
import { defaultRun } from '../autostart/scheduler.ts';
import { loadConfig } from '../../shared/config.ts';

const [command, ...flags] = process.argv.slice(2);
const { proxied, json } = parseAutostartFlags(flags, process.env);

try {
  const config = await loadConfig();
  process.exitCode = await runAutostartCommand(command, {
    dataDir: config.dataDir,
    env: process.env,
    platform: process.platform,
    nodePath: process.execPath,
    serverRoot: serverRoot(),
    run: defaultRun,
    fs: realFs,
    querySupervisor: (pipe) => querySupervisor(pipe),
    // Uninstall: asks an auto-started supervisor that outlived its task to stop the server cleanly.
    stopSupervisor: (pipe) => querySupervisor(pipe, 2_000, 'stop'),
    // Uninstall's last resort if that stop request is ignored (also ends the server, uncleanly).
    kill: (pid) => void process.kill(pid),
    out: (line) => console.log(line),
    proxied,
    json,
  });
} catch (err) {
  console.error(`autostart ${command ?? ''} failed:`, err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
