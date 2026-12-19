import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openStore } from '../shared/store.ts';
import type { Device } from '../shared/types.ts';
import { newToken } from './crypto.ts';
import { DEVICES_STORE, DeviceService, LAST_SEEN_INTERVAL_MS, cleanDeviceName, emptyDevicesFile } from './devices.ts';
import { fakeClock, tempDir } from './test-helpers.ts';

async function setup() {
  const tmp = await tempDir();
  const clock = fakeClock();
  const store = openStore(tmp.dir, DEVICES_STORE, emptyDevicesFile);
  const devices = new DeviceService({ store, clock });
  return { tmp, clock, store, devices, file: store.file };
}

test('add: returns token once, stores only its SHA-256 hash', async () => {
  const s = await setup();
  try {
    const { token, device } = await s.devices.add('  My   iPhone  ');
    assert.equal(device.name, 'My iPhone');
    assert.equal(device.pairedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(device.lastSeenAt, undefined);
    assert.equal((device as Device & { tokenHash?: string }).tokenHash, undefined, 'hash never leaves the service');
    const raw = await readFile(s.file, 'utf8');
    assert.ok(!raw.includes(token), 'plain token must not be on disk');
    assert.match(raw, /"tokenHash": "[0-9a-f]{64}"/);
  } finally {
    await s.tmp.cleanup();
  }
});

test('add: rejects an empty / control-only name', async () => {
  const s = await setup();
  try {
    await assert.rejects(s.devices.add('  \u0000\n '));
  } finally {
    await s.tmp.cleanup();
  }
});

test('authenticate: right token → device; wrong, malformed or non-string → null', async () => {
  const s = await setup();
  try {
    const a = await s.devices.add('A');
    const b = await s.devices.add('B');
    assert.equal((await s.devices.authenticate(a.token))?.id, a.device.id);
    assert.equal((await s.devices.authenticate(b.token))?.id, b.device.id);
    assert.equal(await s.devices.authenticate(newToken()), null);
    assert.equal(await s.devices.authenticate(''), null);
    assert.equal(await s.devices.authenticate(`${a.token}x`), null);
    assert.equal(await s.devices.authenticate(a.token.slice(0, -1)), null);
    assert.equal(await s.devices.authenticate(undefined), null);
    assert.equal(await s.devices.authenticate(42), null);
  } finally {
    await s.tmp.cleanup();
  }
});

test('authenticate: lastSeenAt written on first use, then at most once a minute', async () => {
  const s = await setup();
  try {
    const { token, device } = await s.devices.add('A');
    const first = await s.devices.authenticate(token);
    assert.equal(first?.lastSeenAt, '2026-01-01T00:00:00.000Z');

    s.clock.advance(LAST_SEEN_INTERVAL_MS - 1);
    await s.devices.authenticate(token);
    assert.equal((await s.devices.get(device.id))?.lastSeenAt, '2026-01-01T00:00:00.000Z', 'not rewritten within a minute');

    s.clock.advance(1);
    const later = await s.devices.authenticate(token);
    assert.equal(later?.lastSeenAt, '2026-01-01T00:01:00.000Z');
    assert.equal((await s.devices.get(device.id))?.lastSeenAt, '2026-01-01T00:01:00.000Z');
  } finally {
    await s.tmp.cleanup();
  }
});

test('authenticate: a burst of concurrent requests writes lastSeenAt once', async () => {
  const s = await setup();
  try {
    const { token } = await s.devices.add('A');
    let writes = 0;
    const origUpdate = s.store.update.bind(s.store);
    s.store.update = (fn) => {
      writes++;
      return origUpdate(fn);
    };
    const results = await Promise.all(Array.from({ length: 10 }, () => s.devices.authenticate(token)));
    assert.ok(results.every((d) => d !== null));
    assert.equal(writes, 1);
  } finally {
    await s.tmp.cleanup();
  }
});

test('revoke: token stops working immediately, listeners called, unknown id → false', async () => {
  const s = await setup();
  try {
    const a = await s.devices.add('A');
    const b = await s.devices.add('B');
    const revoked: string[] = [];
    const off = s.devices.onRevoke((d) => revoked.push(d.id));
    assert.equal(await s.devices.revoke(a.device.id), true);
    assert.equal(await s.devices.authenticate(a.token), null);
    assert.equal((await s.devices.authenticate(b.token))?.id, b.device.id, 'other phones unaffected');
    assert.deepEqual(revoked, [a.device.id]);
    assert.equal(await s.devices.revoke(a.device.id), false);
    assert.equal(await s.devices.revoke('nope'), false);
    off();
    await s.devices.revoke(b.device.id);
    assert.deepEqual(revoked, [a.device.id]);
  } finally {
    await s.tmp.cleanup();
  }
});

test('revoke: a throwing listener does not break revoke', async () => {
  const s = await setup();
  try {
    const a = await s.devices.add('A');
    s.devices.onRevoke(() => {
      throw new Error('boom');
    });
    assert.equal(await s.devices.revoke(a.device.id), true);
  } finally {
    await s.tmp.cleanup();
  }
});

test('list: public fields only, oldest first', async () => {
  const s = await setup();
  try {
    await s.devices.add('first');
    s.clock.advance(1000);
    await s.devices.add('second');
    const list = await s.devices.list();
    assert.deepEqual(
      list.map((d) => d.name),
      ['first', 'second'],
    );
    for (const d of list) assert.deepEqual(Object.keys(d).sort(), ['id', 'name', 'pairedAt']);
  } finally {
    await s.tmp.cleanup();
  }
});

test('malformed store file: entries without a hash are ignored (fail closed)', async () => {
  const s = await setup();
  try {
    await writeFile(
      s.file,
      JSON.stringify({ devices: [{ id: 'x', name: 'no hash', pairedAt: '2026-01-01T00:00:00Z' }, null, 'junk'] }),
    );
    assert.deepEqual(await s.devices.list(), []);
    await writeFile(s.file, JSON.stringify(['not', 'an', 'object']));
    assert.deepEqual(await s.devices.list(), []);
    const { token } = await s.devices.add('fresh');
    assert.ok(await s.devices.authenticate(token));
  } finally {
    await s.tmp.cleanup();
  }
});

test('cleanDeviceName', () => {
  assert.equal(cleanDeviceName(' a\tb\nc '), 'a b c');
  assert.equal(cleanDeviceName('x'.repeat(300)).length, 100);
  assert.equal(cleanDeviceName(5), '');
  assert.equal(cleanDeviceName('\u0007\u0000'), '');
  assert.equal(cleanDeviceName('Owner’s iPhone café'), 'Owner’s iPhone café');
});
