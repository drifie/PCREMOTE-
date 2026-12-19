import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRIVE_LETTERS, DiskProber, type StatFsFn, type StatFsLike } from './disks.ts';

test('disks: existing drives only, total/free from statfs (number or bigint)', async () => {
  const statfs: StatFsFn = async (p) => {
    if (p === 'C:\\') return { bsize: 4096, blocks: 1000, bavail: 250 };
    if (p === 'D:\\') return { bsize: 4096n, blocks: 10n, bavail: 10n };
    throw Object.assign(new Error('nope'), { code: 'ENOENT' });
  };
  assert.deepEqual(await new DiskProber({ statfs }).probe(), [
    { mount: 'C:\\', totalBytes: 4_096_000, freeBytes: 1_024_000 },
    { mount: 'D:\\', totalBytes: 40_960, freeBytes: 40_960 },
  ]);
});

test('disks: zero-size and slow drives are skipped', async () => {
  const statfs: StatFsFn = (p) => {
    if (p === 'E:\\') return Promise.resolve({ bsize: 512, blocks: 0, bavail: 0 });
    if (p === 'F:\\') return new Promise(() => {}); // hung network drive
    return Promise.resolve({ bsize: 1, blocks: 100, bavail: 500 }); // free > total gets clamped
  };
  const disks = await new DiskProber({ statfs, letters: ['C', 'E', 'F'], timeoutMs: 20 }).probe();
  assert.deepEqual(disks, [{ mount: 'C:\\', totalBytes: 100, freeBytes: 100 }]);
});

test('disks: skips A:/B: by default', () => {
  assert.equal(DRIVE_LETTERS.includes('A'), false);
  assert.equal(DRIVE_LETTERS[0], 'C');
  assert.equal(DRIVE_LETTERS.at(-1), 'Z');
});

/**
 * statfs fake: letters in `disks` answer (the map can be changed mid-test — drives plugged in / pulled out),
 * listed `hung` letters hang until released, others don't exist. Counts calls. `delayMs` makes answers
 * arrive asynchronously, like the real threadpool round trip.
 */
function hangingStatfs(hung: readonly string[], delayMs = 0) {
  const calls: Record<string, number> = {};
  const disks = new Map<string, StatFsLike>([['C', { bsize: 1, blocks: 100, bavail: 40 }]]);
  const release = new Map<string, (err: Error) => void>();
  const later = <T>(f: () => T) =>
    delayMs > 0 ? new Promise<T>((res, rej) => setTimeout(() => { try { res(f()); } catch (e) { rej(e); } }, delayMs)) : Promise.resolve().then(f);
  const statfs: StatFsFn = (p) => {
    const letter = p[0]!;
    calls[letter] = (calls[letter] ?? 0) + 1;
    if (hung.includes(letter)) return new Promise<StatFsLike>((_, reject) => release.set(letter, reject));
    return later(() => {
      const d = disks.get(letter);
      if (!d) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      return d;
    });
  };
  return { statfs, calls, disks, release: (letter: string) => release.get(letter)!(new Error('network path not found')) };
}

const C_DISK = { mount: 'C:\\', totalBytes: 100, freeBytes: 40 };

/**
 * For tests whose healthy drives answer through a real timer (hangingStatfs delayMs > 0) and that assert
 * exact results: the timeout must be far above the fake delay, or a busy machine (parallel test runs)
 * fires the few-ms answer after the timeout and a healthy drive is wrongly counted as stuck.
 */
const ROOMY_TIMEOUT_MS = 500;

test('disks: a hung statfs is never started again for the same letter while it is still running', async () => {
  const fake = hangingStatfs(['F']);
  const prober = new DiskProber({ statfs: fake.statfs, letters: ['C', 'F'], timeoutMs: 20 });
  assert.deepEqual(await prober.probe(), [C_DISK]);
  assert.deepEqual(await prober.probe(), [C_DISK]);
  assert.deepEqual(await prober.probe(), [C_DISK]);
  assert.equal(fake.calls.F, 1);
  // The stuck call holds one slot; healthy C keeps being asked through the other one.
  assert.equal(fake.calls.C, 3);
  assert.equal(prober.pendingCount, 1);

  // Once the dead drive's call finally fails, it is asked again (once).
  fake.release('F');
  await new Promise((r) => setImmediate(r));
  assert.equal(prober.pendingCount, 0);
  assert.deepEqual(await prober.probe(), [C_DISK]);
  assert.equal(fake.calls.C, 4);
  assert.equal(fake.calls.F, 2);
});

test('disks: one dead network drive does not freeze the healthy drives (fresh sizes, plug-in, pull-out)', async () => {
  const fake = hangingStatfs(['F'], 2);
  fake.disks.set('D', { bsize: 1, blocks: 50, bavail: 50 });
  const prober = new DiskProber({ statfs: fake.statfs, letters: ['C', 'D', 'E', 'F', 'G'], timeoutMs: ROOMY_TIMEOUT_MS });

  assert.deepEqual(await prober.probe(), [C_DISK, { mount: 'D:\\', totalBytes: 50, freeBytes: 50 }]);
  assert.equal(prober.pendingCount, 1); // F is stuck

  // While F hangs: C's free space changes, the USB stick D is pulled out, a new drive G is plugged in.
  fake.disks.set('C', { bsize: 1, blocks: 100, bavail: 10 });
  fake.disks.delete('D');
  fake.disks.set('G', { bsize: 1, blocks: 70, bavail: 7 });
  assert.deepEqual(await prober.probe(), [
    { mount: 'C:\\', totalBytes: 100, freeBytes: 10 },
    { mount: 'G:\\', totalBytes: 70, freeBytes: 7 },
  ]);
  assert.equal(fake.calls.C, 2);
  assert.equal(fake.calls.F, 1);
  assert.equal(prober.pendingCount, 1);
});

test('disks: a slot busy with a call still within its timeout is waited for, not skipped', async () => {
  // F stuck holds one of the two slots; the 2 workers then contend for the single free one.
  const fake = hangingStatfs(['F'], 3);
  for (const l of ['D', 'E', 'G', 'H']) fake.disks.set(l, { bsize: 1, blocks: 10, bavail: 1 });
  const prober = new DiskProber({ statfs: fake.statfs, letters: ['F', 'C', 'D', 'E', 'G', 'H'], timeoutMs: ROOMY_TIMEOUT_MS });
  await prober.probe();
  assert.equal(prober.pendingCount, 1);
  const mounts = (await prober.probe()).map((d) => d.mount[0]);
  assert.deepEqual(mounts, ['C', 'D', 'E', 'G', 'H']);
  for (const l of ['C', 'D', 'E', 'G', 'H']) assert.equal(fake.calls[l], 2, l);
  assert.equal(fake.calls.F, 1);
});

test('disks: with one slot, timed-out calls still running hold back new calls; dead drives go last', async () => {
  const fake = hangingStatfs(['D', 'E']);
  const prober = new DiskProber({ statfs: fake.statfs, letters: ['C', 'D', 'E'], timeoutMs: 20, concurrency: 1, maxStuck: 1 });

  // C answers, D hangs past the timeout and holds the only slot → E is not asked at all.
  assert.deepEqual(await prober.probe(), [C_DISK]);
  assert.deepEqual(fake.calls, { C: 1, D: 1 });

  // D still stuck in the only slot: nothing is asked; C reports its last known value.
  assert.deepEqual(await prober.probe(), [C_DISK]);
  assert.deepEqual(fake.calls, { C: 1, D: 1 });
  assert.equal(prober.pendingCount, 1);

  // D finally fails. Next round: C and the never-asked E go before the known-slow D,
  // E hangs → D is held back this time instead of hiding E.
  fake.release('D');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await prober.probe(), [C_DISK]);
  assert.deepEqual(fake.calls, { C: 2, D: 1, E: 1 });
  assert.equal(prober.pendingCount, 1);
});

test('disks: a known-slow letter is not retried while another call is stuck (keeps the free slot for healthy drives)', async () => {
  const fake = hangingStatfs(['E', 'F']);
  const prober = new DiskProber({ statfs: fake.statfs, letters: ['C', 'E', 'F'], timeoutMs: 20, concurrency: 3 });
  await prober.probe(); // E and F both stuck and slow
  assert.equal(prober.pendingCount, 2);
  fake.release('E');
  await new Promise((r) => setImmediate(r));
  // F still stuck → the known-slow E is not asked again; C is.
  assert.deepEqual(await prober.probe(), [C_DISK]);
  assert.deepEqual(fake.calls, { C: 2, E: 1, F: 1 });
  assert.equal(prober.pendingCount, 1);
});

test('disks: default limits never run more than 2 statfs calls at once, even with many dead drives', async () => {
  const letters = ['C', 'D', 'E', 'F', 'G', 'H', 'I'];
  const fake = hangingStatfs(['D', 'E', 'F', 'G', 'H', 'I']);
  const prober = new DiskProber({ statfs: fake.statfs, letters, timeoutMs: 20 });
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(await prober.probe(), [C_DISK]);
    assert.ok(prober.pendingCount <= 2, `pending ${prober.pendingCount}`);
  }
  const started = Object.entries(fake.calls).filter(([l]) => l !== 'C').reduce((n, [, c]) => n + c, 0);
  assert.equal(started, 2);
});

test('disks: statfs calls in flight never exceed the limit, also with overlapping probes', async () => {
  const letters = ['C', 'D', 'E', 'F', 'G', 'H', 'I'];
  const fake = hangingStatfs(['E', 'H'], 1);
  for (const l of ['D', 'F', 'G', 'I']) fake.disks.set(l, { bsize: 1, blocks: 10, bavail: 1 });
  let inFlight = 0;
  let max = 0;
  const statfs: StatFsFn = (p) => {
    inFlight++;
    max = Math.max(max, inFlight);
    const done = () => void inFlight--;
    const call = fake.statfs(p);
    call.then(done, done);
    return call;
  };
  const prober = new DiskProber({ statfs, letters, timeoutMs: 15 });
  for (let i = 0; i < 3; i++) await Promise.all([prober.probe(), prober.probe()]);
  assert.ok(max <= 2, `max in flight ${max}`);
  assert.equal(fake.calls.E, 1);
  assert.ok((fake.calls.H ?? 0) <= 1); // a hung letter is never restarted while its call runs
});
