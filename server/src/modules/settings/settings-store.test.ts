import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../../shared/store.ts';
import { ApiError } from './errors.ts';
import { SettingsStore } from './settings-store.ts';

interface V {
  n: number;
}
const normalize = (raw: unknown): V => ({ n: typeof (raw as V | undefined)?.n === 'number' ? (raw as V).n : 0 });

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'pcr-settings-store-'));
  const warnings: unknown[] = [];
  const raw = openStore<V>(dir, 'settings.test', () => ({ n: 0 }));
  const store = new SettingsStore<V>(raw, normalize, { warn: (o: unknown) => warnings.push(o) } as never, 'settings.test');
  return { dir, raw, store, warnings, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('read: missing file → normalized fallback; partial file → normalized', async () => {
  const s = await setup();
  try {
    assert.deepEqual(await s.store.read(), { n: 0 });
    await writeFile(s.raw.file, JSON.stringify({ n: 'x', extra: true }));
    assert.deepEqual(await s.store.read(), { n: 0 });
  } finally {
    await s.cleanup();
  }
});

test('a corrupt file reads as defaults and is replaced by the next update', async () => {
  const s = await setup();
  try {
    await writeFile(s.raw.file, '{ not json');
    assert.deepEqual(await s.store.read(), { n: 0 });
    assert.deepEqual(await s.store.update((v) => ({ n: v.n + 5 })), { n: 5 });
    assert.deepEqual(JSON.parse(await readFile(s.raw.file, 'utf8')), { n: 5 });
    assert.equal(s.warnings.length, 2);
  } finally {
    await s.cleanup();
  }
});

test('concurrent updates are serialized (no lost writes)', async () => {
  const s = await setup();
  try {
    await Promise.all(Array.from({ length: 10 }, () => s.store.update((v) => ({ n: v.n + 1 }))));
    assert.deepEqual(await s.store.read(), { n: 10 });
  } finally {
    await s.cleanup();
  }
});

test('an update that throws writes nothing and the error propagates', async () => {
  const s = await setup();
  try {
    await s.store.update(() => ({ n: 1 }));
    await assert.rejects(
      s.store.update(() => {
        throw new ApiError(400, 'invalid_request', 'nope');
      }),
      ApiError,
    );
    assert.deepEqual(await s.store.read(), { n: 1 });
  } finally {
    await s.cleanup();
  }
});

test('concurrent updates against a corrupt file all persist (repair is serialized too)', async () => {
  const s = await setup();
  try {
    await writeFile(s.raw.file, '{ not json');
    const results = await Promise.all([
      s.store.update((v) => ({ n: v.n + 1 })),
      s.store.update((v) => ({ n: v.n + 10 })),
      s.store.update((v) => ({ n: v.n + 100 })),
    ]);
    assert.deepEqual(results, [{ n: 1 }, { n: 11 }, { n: 111 }]);
    assert.deepEqual(JSON.parse(await readFile(s.raw.file, 'utf8')), { n: 111 });
    assert.equal(s.warnings.length, 1);
  } finally {
    await s.cleanup();
  }
});
