// Entry point for `npm run pair`.
import { runPairCli } from './pair-cli.ts';

runPairCli().catch((err: unknown) => {
  console.error('Could not create a pairing code:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
