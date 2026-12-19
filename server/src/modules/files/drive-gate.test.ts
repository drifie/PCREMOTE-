import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DriveGate, driveOf, isNotResponding } from './drive-gate.ts';

/** A call that finishes only when released. */
function hanging<T>(value: T) {
  let release!: () => void;
  const promise = new Promise<T>((resolve) => {
    release = () => resolve(value);
  });
  return { promise, release };
}

const tick = () => new Promise((r) => setImmediate(r));

test('gate: driveOf', () => {
  assert.equal(driveOf('c:\\x'), 'C');
  assert.equal(driveOf('Z:\\'), 'Z');
  assert.equal(driveOf('\\\\srv\\x'), '?');
});

test('gate: at most maxPerDrive calls per drive; other drives are independent', async () => {
  const gate = new DriveGate({ maxPerDrive: 2, timeoutMs: 5_000 });
  const calls = [hanging(1), hanging(2), hanging(3)];
  let started = 0;
  const ps = calls.map((c) => gate.run('C:\\a', () => (started++, c.promise)));
  await tick();
  assert.equal(started, 2);
  assert.equal(gate.active('C:\\'), 2);
  assert.equal(await gate.run('D:\\x', async () => 'd'), 'd'); // D: is not blocked by C:
  calls[0]!.release();
  await tick();
  assert.equal(started, 3);
  calls[1]!.release();
  calls[2]!.release();
  assert.deepEqual(await Promise.all(ps), [1, 2, 3]);
  assert.equal(gate.active('C:\\'), 0);
});

test('gate: a hung call → 503; the drive refuses new calls until it really finishes', async () => {
  const gate = new DriveGate({ maxPerDrive: 2, timeoutMs: 30 });
  const h = hanging('late');
  let fsCalls = 0;
  await assert.rejects(
    gate.run('F:\\', () => (fsCalls++, h.promise)),
    (err: unknown) => isNotResponding(err) && (err as { statusCode: number }).statusCode === 503,
  );
  assert.equal(gate.isStuck('F:\\x'), true);
  // Refused immediately: no new fs call reaches the dead drive.
  await assert.rejects(gate.run('F:\\x', async () => (fsCalls++, 1)), isNotResponding);
  assert.equal(fsCalls, 1);
  assert.equal(gate.active('F:\\'), 1); // the hung call still holds its slot

  h.release();
  await tick();
  await tick();
  assert.equal(gate.isStuck('F:\\'), false);
  assert.equal(gate.active('F:\\'), 0);
  assert.equal(await gate.run('F:\\x', async () => 'ok'), 'ok');
});

test('gate: callers queued behind a call that hangs are rejected, not left waiting', async () => {
  const gate = new DriveGate({ maxPerDrive: 1, timeoutMs: 40 });
  const h = hanging(0);
  const first = gate.run('G:\\', () => h.promise);
  let secondRan = false;
  const started = Date.now();
  // Its own wait limit is long: it is rejected because the call in front of it hung.
  const second = gate.run(
    'G:\\',
    async () => {
      secondRan = true;
      return 1;
    },
    5_000,
  );
  const [a, b] = await Promise.allSettled([first, second]);
  assert.ok(a.status === 'rejected' && isNotResponding(a.reason));
  assert.ok(b.status === 'rejected' && isNotResponding(b.reason));
  assert.ok(Date.now() - started < 2_000);
  assert.equal(secondRan, false);
  h.release();
});

test('gate: errors from the call pass through and free the slot (sync throw too)', async () => {
  const gate = new DriveGate({ maxPerDrive: 1 });
  await assert.rejects(gate.run('C:\\', async () => {
    throw Object.assign(new Error('x'), { code: 'ENOENT' });
  }), /x/);
  await assert.rejects(gate.run('C:\\', () => {
    throw new Error('sync');
  }), /sync/);
  assert.equal(gate.active('C:\\'), 0);
  assert.equal(await gate.run('C:\\', async () => 5), 5);
});

test('gate: a caller that stops waiting (waitMs) does not mark the drive stuck; stuckAfterMs does', async () => {
  const gate = new DriveGate({ maxPerDrive: 1, timeoutMs: 10_000 });
  const slow = hanging('slow');
  await assert.rejects(gate.run('D:\\', () => slow.promise, { waitMs: 20 }), isNotResponding);
  assert.equal(gate.isStuck('D:\\'), false);
  // A call queued behind the slow one is not failed: it gets the slot when the slow call ends.
  const queued = gate.run('D:\\folder', async () => 'listed');
  await tick();
  slow.release();
  assert.equal(await queued, 'listed');
  assert.equal(gate.active('D:\\'), 0);

  const hung = hanging(0);
  await assert.rejects(gate.run('E:\\', () => hung.promise, { waitMs: 5_000, stuckAfterMs: 20 }), isNotResponding);
  assert.equal(gate.isStuck('E:\\'), true);
  hung.release();
  await tick();
  await tick();
  assert.equal(gate.isStuck('E:\\'), false);
});

test('gate: singleFlight refuses a second call while the first still runs, without marking anything stuck', async () => {
  const gate = new DriveGate();
  const h = hanging(1);
  let calls = 0;
  await assert.rejects(gate.run('Z:\\', () => (calls++, h.promise), { waitMs: 10, singleFlight: 'k' }), isNotResponding);
  assert.equal(gate.inFlight('k'), true);
  await assert.rejects(gate.run('Z:\\', async () => (calls++, 2), { singleFlight: 'k' }), isNotResponding);
  assert.equal(calls, 1);
  assert.equal(gate.isStuck('Z:\\'), false);
  assert.equal(await gate.run('Z:\\x', async () => 'other'), 'other'); // other calls on Z: still run
  h.release();
  await tick();
  await tick();
  assert.equal(gate.inFlight('k'), false);
  assert.equal(await gate.run('Z:\\', async () => 3, { singleFlight: 'k' }), 3);
});

test('gate: named buckets are independent of the drive letter', async () => {
  const gate = new DriveGate({ timeoutMs: 20 });
  const h = hanging(0);
  await assert.rejects(gate.run('C:\\link', () => h.promise, { bucket: 'link:\\\\nas\\share' }), isNotResponding);
  assert.equal(gate.isStuck('', 'link:\\\\nas\\share'), true);
  assert.equal(gate.isStuck('C:\\'), false);
  assert.equal(await gate.run('C:\\x', async () => 'c'), 'c');
  h.release();
});
