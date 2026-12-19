import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openStore } from '../shared/store.ts';
import { DEVICES_STORE, DeviceService, emptyDevicesFile } from './devices.ts';
import {
  CODE_TTL_MS,
  FAILURE_WINDOW_MS,
  MAX_FAILED_ATTEMPTS,
  PAIRING_STORE,
  PairingService,
  emptyPairingFile,
} from './pairing.ts';
import { fakeClock, tempDir, type FakeClock } from './test-helpers.ts';

function services(dir: string, clock: FakeClock, generateCode?: () => string) {
  const devices = new DeviceService({ store: openStore(dir, DEVICES_STORE, emptyDevicesFile), clock });
  const store = openStore(dir, PAIRING_STORE, emptyPairingFile);
  const pairing = new PairingService({ store, devices, clock, generateCode });
  return { devices, pairing, store };
}

async function setup(generateCode?: () => string) {
  const tmp = await tempDir();
  const clock = fakeClock();
  return { tmp, clock, ...services(tmp.dir, clock, generateCode) };
}

/** A 6-digit code that is guaranteed not to be `code`. */
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');

test('createPairingCode: 6 digits, expires in 5 minutes, only the hash is stored', async () => {
  const s = await setup();
  try {
    const { code, expiresAt } = await s.pairing.createPairingCode();
    assert.match(code, /^[0-9]{6}$/);
    assert.equal(Date.parse(expiresAt) - s.clock.now(), CODE_TTL_MS);
    const raw = await readFile(s.store.file, 'utf8');
    assert.ok(!raw.includes(`"${code}"`), 'plain code must not be on disk');
    assert.match(raw, /"hash": "[0-9a-f]{64}"/);
  } finally {
    await s.tmp.cleanup();
  }
});

test('redeem: right code pairs a device whose token authenticates', async () => {
  const s = await setup();
  try {
    const { code } = await s.pairing.createPairingCode();
    const r = await s.pairing.redeem(code, 'iPhone 15');
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.device.name, 'iPhone 15');
    assert.equal((await s.devices.authenticate(r.token))?.id, r.device.id);
  } finally {
    await s.tmp.cleanup();
  }
});

test('redeem: a code works only once', async () => {
  const s = await setup();
  try {
    const { code } = await s.pairing.createPairingCode();
    assert.equal((await s.pairing.redeem(code, 'a')).ok, true);
    assert.deepEqual(await s.pairing.redeem(code, 'b'), { ok: false, reason: 'invalid_code' });
    assert.equal((await s.devices.list()).length, 1);
  } finally {
    await s.tmp.cleanup();
  }
});

test('redeem: concurrent redemptions of the same code → exactly one device', async () => {
  const s = await setup();
  try {
    const { code } = await s.pairing.createPairingCode();
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => s.pairing.redeem(code, `p${i}`)));
    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal((await s.devices.list()).length, 1);
  } finally {
    await s.tmp.cleanup();
  }
});

test('redeem: code is valid until 5 minutes, then expires', async () => {
  for (const [elapsed, ok] of [
    [CODE_TTL_MS - 1, true],
    [CODE_TTL_MS, false],
  ] as const) {
    const s = await setup();
    try {
      const { code } = await s.pairing.createPairingCode();
      s.clock.advance(elapsed);
      assert.equal((await s.pairing.redeem(code, 'x')).ok, ok, `after ${elapsed} ms`);
    } finally {
      await s.tmp.cleanup();
    }
  }
});

test('createPairingCode: a new code replaces the previous one', async () => {
  const codes = ['111111', '222222'];
  const s = await setup(() => codes.shift()!);
  try {
    await s.pairing.createPairingCode();
    await s.pairing.createPairingCode();
    assert.deepEqual(await s.pairing.redeem('111111', 'x'), { ok: false, reason: 'invalid_code' });
    assert.equal((await s.pairing.redeem('222222', 'x')).ok, true);
  } finally {
    await s.tmp.cleanup();
  }
});

test('redeem: no active code → invalid (and counts as a failure)', async () => {
  const s = await setup();
  try {
    assert.deepEqual(await s.pairing.redeem('123456', 'x'), { ok: false, reason: 'invalid_code' });
    assert.equal((await s.pairing.status()).failedAttempts, 1);
  } finally {
    await s.tmp.cleanup();
  }
});

test('redeem: malformed codes are rejected', async () => {
  const s = await setup(() => '123456');
  try {
    await s.pairing.createPairingCode();
    const bad: unknown[] = ['12345', '1234567', 'abcdef', 123456];
    for (const b of bad) assert.deepEqual(await s.pairing.redeem(b, 'x'), { ok: false, reason: 'invalid_code' });
    assert.equal((await s.pairing.status()).failedAttempts, bad.length, 'malformed guesses count as failures');
    assert.equal((await s.pairing.redeem('123456', 'x')).ok, true);
  } finally {
    await s.tmp.cleanup();
  }
});

test('redeem: an empty device name is rejected without using the code or counting a failure', async () => {
  const s = await setup();
  try {
    const { code } = await s.pairing.createPairingCode();
    assert.deepEqual(await s.pairing.redeem(code, ' \n '), { ok: false, reason: 'invalid_name' });
    assert.equal((await s.pairing.status()).failedAttempts, 0);
    assert.equal((await s.pairing.redeem(code, 'ok')).ok, true);
  } finally {
    await s.tmp.cleanup();
  }
});

test('brute-force guard: 5 wrong codes lock pairing, burn the code, block even the right code', async () => {
  const s = await setup(() => '424242');
  try {
    const { code } = await s.pairing.createPairingCode();
    for (let i = 1; i < MAX_FAILED_ATTEMPTS; i++) {
      assert.deepEqual(await s.pairing.redeem(wrong(code), 'x'), { ok: false, reason: 'invalid_code' });
    }
    const fifth = await s.pairing.redeem(wrong(code), 'x');
    assert.equal(fifth.ok, false);
    assert.equal(!fifth.ok && fifth.reason, 'locked');
    if (!fifth.ok && fifth.reason === 'locked') {
      assert.equal(fifth.retryAfterSec, FAILURE_WINDOW_MS / 1000);
      assert.equal(fifth.lockedUntil, new Date(s.clock.now() + FAILURE_WINDOW_MS).toISOString());
    }
    const right = await s.pairing.redeem(code, 'x');
    assert.equal(!right.ok && right.reason, 'locked', 'right code refused while locked');

    // A fresh code from the owner doesn't lift the lock.
    await s.pairing.createPairingCode();
    assert.equal((await s.pairing.status()).locked, true);
    const stillLocked = await s.pairing.redeem(code, 'x');
    assert.equal(!stillLocked.ok && stillLocked.reason, 'locked');
    assert.equal((await s.devices.list()).length, 0);
  } finally {
    await s.tmp.cleanup();
  }
});

test('brute-force guard: lock ends after 15 minutes; the burned code stays dead', async () => {
  const s = await setup(() => '424242');
  try {
    const { code } = await s.pairing.createPairingCode();
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) await s.pairing.redeem(wrong(code), 'x');
    s.clock.advance(FAILURE_WINDOW_MS - 1000);
    const almost = await s.pairing.redeem(code, 'x');
    assert.equal(!almost.ok && almost.reason, 'locked');
    if (!almost.ok && almost.reason === 'locked') assert.equal(almost.retryAfterSec, 1);
    s.clock.advance(1000);
    assert.deepEqual(await s.pairing.redeem(code, 'x'), { ok: false, reason: 'invalid_code' }, 'burned');
    const fresh = await s.pairing.createPairingCode();
    assert.equal((await s.pairing.redeem(fresh.code, 'x')).ok, true);
  } finally {
    await s.tmp.cleanup();
  }
});

test('brute-force guard: failures older than 15 minutes no longer count', async () => {
  const s = await setup(() => '424242');
  try {
    for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) await s.pairing.redeem('000000', 'x');
    s.clock.advance(FAILURE_WINDOW_MS);
    for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) await s.pairing.redeem('000000', 'x');
    const st = await s.pairing.status();
    assert.equal(st.locked, false);
    assert.equal(st.failedAttempts, MAX_FAILED_ATTEMPTS - 1);
  } finally {
    await s.tmp.cleanup();
  }
});

test('success resets the failure count', async () => {
  const s = await setup(() => '424242');
  try {
    const { code } = await s.pairing.createPairingCode();
    for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) await s.pairing.redeem(wrong(code), 'x');
    assert.equal((await s.pairing.redeem(code, 'x')).ok, true);
    assert.equal((await s.pairing.status()).failedAttempts, 0);
  } finally {
    await s.tmp.cleanup();
  }
});

test('the CLI process and the server share codes through the store file', async () => {
  const tmp = await tempDir();
  try {
    const clock = fakeClock();
    const cli = services(tmp.dir, clock);
    const server = services(tmp.dir, clock);
    const { code } = await cli.pairing.createPairingCode();
    const r = await server.pairing.redeem(code, 'phone');
    assert.equal(r.ok, true);
  } finally {
    await tmp.cleanup();
  }
});

test('createPairingCode: refuses a generator that does not produce 6 digits', async () => {
  const s = await setup(() => '12ab');
  try {
    await assert.rejects(s.pairing.createPairingCode(), /6 digits/);
  } finally {
    await s.tmp.cleanup();
  }
});
