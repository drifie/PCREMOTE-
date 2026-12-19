import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeOs, probeHost } from './host.ts';
import { probeMemory } from './memory.ts';

test('describeOs: Windows 11 builds reporting "Windows 10" are corrected', () => {
  assert.equal(describeOs('win32', 'Windows 10 Home', '10.0.26300'), 'Windows 11 Home (10.0.26300)');
  assert.equal(describeOs('win32', 'Windows 10 Pro', '10.0.19045'), 'Windows 10 Pro (10.0.19045)');
  assert.equal(describeOs('win32', 'Windows 11 Home Single Language', '10.0.26300'), 'Windows 11 Home Single Language (10.0.26300)');
  assert.equal(describeOs('win32', '', ''), 'Windows');
  assert.equal(describeOs('linux', '#1 SMP', '6.1'), '#1 SMP (6.1)');
});

test('probeHost: uses injected os functions and fails soft', () => {
  const h = probeHost({ hostname: () => 'LOQ', platform: () => 'win32', version: () => 'Windows 10 Home', release: () => '10.0.22631', uptime: () => 123.9 });
  assert.deepEqual(h, { hostname: 'LOQ', os: 'Windows 11 Home (10.0.22631)', uptimeSec: 123 });
  const broken = probeHost({
    hostname: () => {
      throw new Error('x');
    },
    uptime: () => {
      throw new Error('x');
    },
  });
  assert.equal(broken.hostname, 'unknown');
  assert.equal(broken.uptimeSec, 0);
});

test('probeMemory: used = total - free, never negative', () => {
  assert.deepEqual(probeMemory(() => 1000, () => 300), { totalBytes: 1000, usedBytes: 700 });
  assert.deepEqual(probeMemory(() => 1000, () => 5000), { totalBytes: 1000, usedBytes: 0 });
});
