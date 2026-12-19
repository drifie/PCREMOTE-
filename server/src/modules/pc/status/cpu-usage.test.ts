import assert from 'node:assert/strict';
import type { CpuInfo } from 'node:os';
import { test } from 'node:test';
import { CpuUsageSampler } from './cpu-usage.ts';

function cpus(perCore: { busy: number; idle: number }[], model = '  Test CPU  '): CpuInfo[] {
  return perCore.map((c) => ({ model, speed: 3000, times: { user: c.busy, nice: 0, sys: 0, idle: c.idle, irq: 0 } }));
}

function scripted(samples: CpuInfo[][]) {
  let i = 0;
  return () => samples[Math.min(i++, samples.length - 1)]!;
}

test('cpu: usage from deltas between samples', () => {
  const read = scripted([
    cpus([{ busy: 100, idle: 900 }, { busy: 100, idle: 900 }]), // baseline
    cpus([{ busy: 400, idle: 1100 }, { busy: 200, idle: 1300 }]), // +400 busy, +600 idle → 40%
  ]);
  const s = new CpuUsageSampler(read, 100);
  assert.equal(s.sample(), 40);
});

test('cpu: too-short window reuses the last value', () => {
  const read = scripted([
    cpus([{ busy: 0, idle: 0 }]),
    cpus([{ busy: 500, idle: 500 }]), // 50%
    cpus([{ busy: 510, idle: 500 }]), // only 10ms more → reuse 50
  ]);
  const s = new CpuUsageSampler(read, 100);
  assert.equal(s.sample(), 50);
  assert.equal(s.sample(), 50);
});

test('cpu: no previous value → average since boot', () => {
  const read = scripted([cpus([{ busy: 250, idle: 750 }]), cpus([{ busy: 251, idle: 750 }])]);
  const s = new CpuUsageSampler(read, 100);
  assert.equal(s.sample(), 25.1);
});

test('cpu: clamps and survives counter resets / all-zero counters', () => {
  const zero = new CpuUsageSampler(() => cpus([{ busy: 0, idle: 0 }]), 100);
  assert.equal(zero.sample(), 0);
  const read = scripted([cpus([{ busy: 1000, idle: 1000 }]), cpus([{ busy: 10, idle: 10 }]), cpus([{ busy: 1010, idle: 10 }])]);
  const s = new CpuUsageSampler(read, 100);
  const first = s.sample(); // reset → since boot
  assert.ok(first >= 0 && first <= 100);
  assert.equal(s.sample(), 100);
});

test('cpu: status reports trimmed model and core count', () => {
  const s = new CpuUsageSampler(() => cpus([{ busy: 1, idle: 1 }, { busy: 1, idle: 1 }]), 100);
  const st = s.status();
  assert.equal(st.model, 'Test CPU');
  assert.ok(st.cores >= 1);
  assert.equal(typeof st.usagePercent, 'number');
  const empty = new CpuUsageSampler(() => [], 100).status();
  assert.equal(empty.model, 'Unknown CPU');
});
