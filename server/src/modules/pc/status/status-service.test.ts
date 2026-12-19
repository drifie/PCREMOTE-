import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeRunner, result } from '../test-helpers.ts';
import { StatusService, defaultProbes, type StatusProbes } from './status-service.ts';

function probes(over: Partial<StatusProbes> = {}): StatusProbes & { calls: number } {
  const p = {
    calls: 0,
    host: () => ({ hostname: 'LOQ', os: 'Windows 11', uptimeSec: 60 }),
    cpu: () => {
      p.calls++;
      return { model: 'i5', cores: 16, usagePercent: 12.5 };
    },
    memory: () => ({ totalBytes: 100, usedBytes: 40 }),
    disks: async () => [{ mount: 'C:\\', totalBytes: 10, freeBytes: 5 }],
    gpu: async () => ({ name: 'RTX 4050', utilPercent: 3, memUsedMB: 1, memTotalMB: 6141, tempC: 40 }),
    battery: async () => ({ percent: 90, charging: true, pluggedIn: true }),
    ...over,
  };
  return p;
}

test('status: full snapshot shape', async () => {
  const s = new StatusService(probes(), { now: () => Date.parse('2026-12-18T10:00:00Z') });
  const st = await s.get();
  assert.deepEqual(st, {
    hostname: 'LOQ',
    os: 'Windows 11',
    uptimeSec: 60,
    cpu: { model: 'i5', cores: 16, usagePercent: 12.5 },
    memory: { totalBytes: 100, usedBytes: 40 },
    disks: [{ mount: 'C:\\', totalBytes: 10, freeBytes: 5 }],
    gpu: { name: 'RTX 4050', utilPercent: 3, memUsedMB: 1, memTotalMB: 6141, tempC: 40 },
    battery: { percent: 90, charging: true, pluggedIn: true },
    at: '2026-12-18T10:00:00.000Z',
  });
});

test('status: every probe fails soft', async () => {
  const boom = () => {
    throw new Error('boom');
  };
  const s = new StatusService(
    probes({ host: boom, cpu: boom, memory: boom, disks: async () => boom(), gpu: async () => boom(), battery: () => Promise.reject(new Error('x')) }),
  );
  const st = await s.get();
  assert.equal(st.hostname, 'unknown');
  assert.equal(st.cpu.usagePercent, 0);
  assert.deepEqual(st.disks, []);
  assert.equal(st.gpu, null);
  assert.equal(st.battery, null);
});

test('status: cached for the ttl and shared by concurrent callers', async () => {
  let t = 0;
  const p = probes();
  const s = new StatusService(p, { ttlMs: 2000, now: () => t });
  await Promise.all([s.get(), s.get(), s.get()]);
  assert.equal(p.calls, 1);
  t = 1999;
  await s.get();
  assert.equal(p.calls, 1);
  t = 2000;
  await s.get();
  assert.equal(p.calls, 2);
});

test('defaultProbes: gpu and battery go through the injected runner (no real processes)', async () => {
  const runner = new FakeRunner((req) =>
    /nvidia-smi/.test(req.command)
      ? result({ stdout: 'Fake GPU, 7, 100, 200, 50' })
      : result({ stdout: '{"EstimatedChargeRemaining":33,"BatteryStatus":1}' }),
  );
  const p = defaultProbes(runner, { nvidiaSmiPath: 'nvidia-smi' });
  assert.equal((await p.gpu())?.name, 'Fake GPU');
  assert.equal((await p.battery())?.percent, 33);
  await p.battery(); // cached
  assert.equal(runner.calls.length, 2);
  const mem = p.memory();
  assert.ok(mem.totalBytes > 0);
  assert.ok(p.cpu().cores > 0);
  assert.ok(Array.isArray(await p.disks()));
});
