import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeRunner, result } from '../test-helpers.ts';
import { nvidiaSmiArgs, parseNvidiaSmi, probeGpu } from './gpu.ts';

test('gpu: parses nvidia-smi csv', () => {
  assert.deepEqual(parseNvidiaSmi('NVIDIA GeForce RTX 4050 Laptop GPU, 1, 1101, 6141, 42\r\n'), {
    name: 'NVIDIA GeForce RTX 4050 Laptop GPU',
    utilPercent: 1,
    memUsedMB: 1101,
    memTotalMB: 6141,
    tempC: 42,
  });
});

test('gpu: [N/A] fields become null; first GPU wins; comma in name kept', () => {
  assert.deepEqual(parseNvidiaSmi('\nGPU A, [N/A], 10, 20, [Not Supported]\nGPU B, 1, 2, 3, 4\n'), {
    name: 'GPU A',
    utilPercent: null,
    memUsedMB: 10,
    memTotalMB: 20,
    tempC: null,
  });
  assert.equal(parseNvidiaSmi('Odd, Name, 5, 6, 7, 8')?.name, 'Odd, Name');
});

test('gpu: empty or garbage output → null', () => {
  assert.equal(parseNvidiaSmi(''), null);
  assert.equal(parseNvidiaSmi('No devices were found'), null);
  assert.equal(parseNvidiaSmi(', 1, 2, 3, 4'), null);
});

test('probeGpu: runs nvidia-smi with the query args and a timeout', async () => {
  const runner = new FakeRunner(() => result({ stdout: 'G, 5, 6, 7, 8' }));
  const gpu = await probeGpu(runner);
  assert.equal(gpu?.utilPercent, 5);
  const call = runner.calls[0]!;
  assert.equal(call.command, 'nvidia-smi');
  assert.deepEqual(call.args, nvidiaSmiArgs());
  assert.match(call.args[0]!, /^--query-gpu=name,utilization\.gpu,memory\.used,memory\.total,temperature\.gpu$/);
  assert.ok(call.timeoutMs > 0 && call.timeoutMs <= 10_000);
});

test('probeGpu: non-zero exit, timeout or missing nvidia-smi → null', async () => {
  assert.equal(await probeGpu(new FakeRunner(() => result({ exitCode: 9, stdout: 'G, 1, 2, 3, 4' }))), null);
  assert.equal(await probeGpu(new FakeRunner(() => result({ exitCode: null, timedOut: true }))), null);
  assert.equal(
    await probeGpu(
      new FakeRunner(() => {
        throw new Error('ENOENT');
      }),
    ),
    null,
  );
});
