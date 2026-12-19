import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createPowerShellHiddenReader, HIDDEN_SCRIPT, HIDDEN_UNKNOWN, noHiddenReader, parseHiddenOutput } from './hidden.ts';
import { createPowerShellHost, type PowerShellOptions } from './powershell.ts';

function fakeRunner(outputs: (dir: string) => string | Promise<string>) {
  const calls: Array<{ script: string; opts: PowerShellOptions | undefined }> = [];
  const run = async (script: string, opts?: PowerShellOptions) => {
    calls.push({ script, opts });
    return outputs(opts?.env?.PCR_DIR ?? '');
  };
  return { run, calls };
}

test('hidden: parse output (CRLF, BOM, blank lines, case-folded)', () => {
  assert.deepEqual([...parseHiddenOutput('\uFEFFdesktop.ini\r\nNTUSER.DAT\r\n\r\n  \r\n$Recycle.Bin\n')], [
    'desktop.ini',
    'ntuser.dat',
    '$recycle.bin',
  ]);
  assert.equal(parseHiddenOutput('').size, 0);
});

test('hidden: script is constant, path passed via env only', async () => {
  const r = fakeRunner(() => 'Secret.txt\r\n');
  const reader = createPowerShellHiddenReader({ run: r.run });
  const dir = "C:\\it's $(evil) `x\\';Remove-Item";
  const names = await reader.read(dir, 1);
  assert.deepEqual([...names], ['secret.txt']);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0]!.script, HIDDEN_SCRIPT);
  assert.ok(!r.calls[0]!.script.includes(dir));
  assert.equal(r.calls[0]!.opts?.env?.PCR_DIR, dir);
  assert.ok(!HIDDEN_SCRIPT.includes('"'));
});

test('hidden: cached per folder (case-insensitive) until mtime changes or TTL passes', async () => {
  let now = 0;
  const r = fakeRunner(() => 'x\n');
  const reader = createPowerShellHiddenReader({ run: r.run, ttlMs: 1000, now: () => now });
  await reader.read('C:\\A', 5);
  await reader.read('c:\\a', 5);
  assert.equal(r.calls.length, 1);
  await reader.read('C:\\A', 6);
  assert.equal(r.calls.length, 2);
  now = 999;
  await reader.read('C:\\A', 6);
  assert.equal(r.calls.length, 2);
  now = 1000;
  await reader.read('C:\\A', 6);
  assert.equal(r.calls.length, 3);
  reader.clear();
  await reader.read('C:\\A', 6);
  assert.equal(r.calls.length, 4);
});

test('hidden: cache is bounded', async () => {
  const r = fakeRunner(() => '');
  const reader = createPowerShellHiddenReader({ run: r.run, maxEntries: 2 });
  await reader.read('C:\\1');
  await reader.read('C:\\2');
  await reader.read('C:\\3');
  await reader.read('C:\\1');
  assert.equal(r.calls.length, 4);
});

test('hidden: concurrent reads of one folder share one probe; probes are limited', async () => {
  let running = 0;
  let maxRunning = 0;
  let probes = 0;
  const release: Array<() => void> = [];
  const run = async (_s: string, _o?: PowerShellOptions) => {
    running++;
    probes++;
    maxRunning = Math.max(maxRunning, running);
    await new Promise<void>((r) => release.push(r));
    running--;
    return 'h\n';
  };
  const reader = createPowerShellHiddenReader({ run, maxConcurrent: 2 });
  const ps = [reader.read('C:\\a'), reader.read('C:\\A'), reader.read('C:\\b'), reader.read('C:\\c'), reader.read('C:\\d')];
  let settled = false;
  const all = Promise.all(ps).finally(() => {
    settled = true;
  });
  for (let i = 0; i < 100 && !settled; i++) {
    await new Promise((r) => setImmediate(r));
    assert.ok(running <= 2);
    release.splice(0).forEach((r) => r());
  }
  const results = await all;
  assert.equal(results.length, 5);
  assert.ok(results.every((s) => s.has('h')));
  assert.equal(maxRunning, 2);
  assert.equal(probes, 4); // C:\\a and C:\\A shared one probe
});

test('hidden: failure → empty set, logged, never throws', async () => {
  const warnings: unknown[] = [];
  const log = { warn: (...a: unknown[]) => warnings.push(a) } as never;
  const reader = createPowerShellHiddenReader({
    run: async () => {
      throw new Error('powershell.exe not found');
    },
    log,
  });
  const names = await reader.read('C:\\x');
  assert.equal(names.size, 0);
  assert.equal(warnings.length, 1);
});

test('hidden: a failed or timed-out probe is not cached (HIDDEN_UNKNOWN), the next read asks again', async () => {
  let calls = 0;
  const reader = createPowerShellHiddenReader({
    run: async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('timed out'), { killed: true });
      return 'desktop.ini\r\n';
    },
  });
  const first = await reader.read('C:\\x', 1);
  assert.equal(first, HIDDEN_UNKNOWN);
  assert.equal(first.size, 0);
  const second = await reader.read('C:\\x', 1);
  assert.deepEqual([...second], ['desktop.ini']);
  await reader.read('C:\\x', 1);
  assert.equal(calls, 2); // the good answer is cached
});

test('hidden: noHiddenReader reports nothing', async () => {
  assert.equal((await noHiddenReader.read('C:\\')).size, 0);
});

test('hidden: real PowerShell finds hidden entries in a temp folder (Windows only)', { skip: process.platform !== 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pcr-files-hidden-'));
  const ps = createPowerShellHost();
  try {
    await writeFile(join(dir, 'visible.txt'), 'v');
    await writeFile(join(dir, 'Geheim ü.txt'), 'h');
    await mkdir(join(dir, 'hidden dir'));
    const attrib = promisify(execFile);
    await attrib('attrib.exe', ['+h', join(dir, 'Geheim ü.txt')], { windowsHide: true });
    await attrib('attrib.exe', ['+h', join(dir, 'hidden dir')], { windowsHide: true });
    const reader = createPowerShellHiddenReader({ run: ps.run, timeoutMs: 30_000 });
    const names = await reader.read(dir);
    assert.deepEqual([...names].sort(), ['geheim ü.txt', 'hidden dir']);
  } finally {
    ps.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
