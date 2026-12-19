import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultConfig } from '../../shared/config.ts';
import { buildApp } from '../app.ts';
import { MAX_FAILED_ATTEMPTS } from '../pairing.ts';
import { fakeClock, forbiddenFetch, tempDir } from '../test-helpers.ts';
import { runPairCli } from './pair-cli.ts';

test('npm run pair: prints a code the running server accepts', async () => {
  const tmp = await tempDir();
  const clock = fakeClock();
  const app = await buildApp({ config: defaultConfig(tmp.dir), modules: [], clock, fetch: forbiddenFetch, heartbeatMs: 0 });
  try {
    const lines: string[] = [];
    const { code, expiresAt } = await runPairCli({ dataDir: tmp.dir, clock, out: (l) => lines.push(l) });
    assert.match(code, /^[0-9]{6}$/);
    assert.equal(expiresAt, '2026-01-01T00:05:00.000Z');
    assert.ok(lines.some((l) => l.includes(`${code.slice(0, 3)} ${code.slice(3)}`)));
    assert.ok(lines.some((l) => l.includes('5 minutes')));
    const raw = await readFile(join(tmp.dir, 'core.pairing.json'), 'utf8');
    assert.ok(!raw.includes(code));

    const res = await app.inject({ method: 'POST', url: '/api/pair', payload: { code, deviceName: 'iPhone' } });
    assert.equal(res.statusCode, 200);
  } finally {
    await app.close();
    await tmp.cleanup();
  }
});

test('npm run pair: warns while pairing is locked', async () => {
  const tmp = await tempDir();
  const clock = fakeClock();
  try {
    const first = await runPairCli({ dataDir: tmp.dir, clock, out: () => {} });
    const app = await buildApp({ config: defaultConfig(tmp.dir), modules: [], clock, fetch: forbiddenFetch, heartbeatMs: 0 });
    const wrong = first.code === '000000' ? '000001' : '000000';
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) await app.core.pairing.redeem(wrong, 'x');
    await app.close();
    const lines: string[] = [];
    await runPairCli({ dataDir: tmp.dir, clock, out: (l) => lines.push(l) });
    assert.ok(lines.some((l) => l.includes('WARNING') && l.includes('locked')));
  } finally {
    await tmp.cleanup();
  }
});
