// Entry point the auto-start task runs (through the hidden launcher): keeps the PC program running.
// `npm run supervise` runs it in the foreground (Ctrl+C stops both).
import { runSupervisor } from '../autostart/supervise-main.ts';

runSupervisor({ argv: process.argv.slice(2) }).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error('PC Remote supervisor failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
