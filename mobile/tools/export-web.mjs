// Build a static web version of the app in MOCK mode (sample data, no PC) into dist/.
// Usage: npm run export:web            -> dist/
//        node tools/export-web.mjs <dir> -> <dir>/  (use your own dir when agents run in parallel, e.g. dist-claude)
import { spawnSync } from 'node:child_process';

const outDir = process.argv[2] ?? 'dist';
if (!/^[\w.-]+$/.test(outDir)) { console.error('bad output dir'); process.exit(1); }

const r = spawnSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', outDir], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, EXPO_PUBLIC_MOCK: '1', CI: '1' },
});
process.exit(r.status ?? 1);
