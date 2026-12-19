import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPowerShellHost } from './powershell.ts';

const onWindows = { skip: process.platform !== 'win32' };

test('powershell: refuses scripts with double quotes (no command-line escaping games)', async () => {
  const ps = createPowerShellHost('definitely-not-run.exe');
  await assert.rejects(ps.run('Write-Output "x"'), /double quotes/);
  assert.equal(ps.running, 0);
});

test('powershell: refuses to run after stop()', async () => {
  const ps = createPowerShellHost('definitely-not-run.exe');
  ps.stop();
  await assert.rejects(ps.run('Write-Output 1'), /stopped/);
});

test('powershell: missing executable rejects', async () => {
  const ps = createPowerShellHost('pcr-no-such-exe-12345.exe');
  await assert.rejects(ps.run('Write-Output 1'));
  assert.equal(ps.running, 0);
});

test('powershell: data arrives via env untouched, output is UTF-8', onWindows, async () => {
  const ps = createPowerShellHost();
  try {
    const value = "C:\\it's \"quoted\" $(Get-Date) `tick ü 日本";
    const out = await ps.run('Write-Output $env:PCR_VALUE', { env: { PCR_VALUE: value }, timeoutMs: 30_000 });
    assert.equal(out.replace(/\r?\n$/, ''), value);
  } finally {
    ps.stop();
  }
});

test('powershell: timeout kills the process', onWindows, async () => {
  const ps = createPowerShellHost();
  try {
    const started = Date.now();
    await assert.rejects(ps.run('Start-Sleep -Seconds 30', { timeoutMs: 1500 }));
    assert.ok(Date.now() - started < 15_000);
    assert.equal(ps.running, 0);
  } finally {
    ps.stop();
  }
});

test('powershell: stop() kills running children', onWindows, async () => {
  const ps = createPowerShellHost();
  const p = ps.run('Start-Sleep -Seconds 30', { timeoutMs: 60_000 });
  assert.equal(ps.running, 1);
  ps.stop();
  assert.equal(ps.running, 0);
  await assert.rejects(p);
});
