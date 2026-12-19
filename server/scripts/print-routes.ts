// Prints every HTTP route the server exposes (method + url). Read-only: temp data dir, no listening.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/core/app.ts';
import { defaultConfig } from '../src/shared/config.ts';
import { modules } from '../src/modules/registry.ts';

const dataDir = await mkdtemp(join(tmpdir(), 'pcr-routes-'));
const routes: string[] = [];
const app = await buildApp({ config: defaultConfig(dataDir), modules } as Parameters<typeof buildApp>[0]);
app.addHook('onRoute', () => {});
await app.ready();
for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) routes.push(line);
console.log(routes.join('\n'));
await app.close();
await rm(dataDir, { recursive: true, force: true });
