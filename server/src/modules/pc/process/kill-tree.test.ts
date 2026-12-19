import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeChild, fakeSpawn } from '../test-helpers.ts';
import { killProcessTree, system32 } from './kill-tree.ts';
import type { SpawnFn } from './run-process.ts';

test('killProcessTree: on Windows runs taskkill /T /F for the pid, hidden, then child.kill', () => {
  const { spawn, calls } = fakeSpawn();
  const child = new FakeChild(777);
  killProcessTree(child.asChild(), spawn, 'win32');
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.command, /taskkill\.exe$/i);
  assert.deepEqual(calls[0]!.args, ['/PID', '777', '/T', '/F']);
  assert.equal(calls[0]!.options.shell, false);
  assert.equal(calls[0]!.options.windowsHide, true);
  assert.deepEqual(child.killSignals, ['SIGKILL']);
});

test('killProcessTree: already exited → does nothing', () => {
  const { spawn, calls } = fakeSpawn();
  const child = new FakeChild(5);
  child.exitCode = 0;
  killProcessTree(child.asChild(), spawn, 'win32');
  assert.equal(calls.length, 0);
  assert.deepEqual(child.killSignals, []);
});

test('killProcessTree: other platforms / taskkill failure fall back to child.kill', () => {
  const { spawn, calls } = fakeSpawn();
  const child = new FakeChild(5);
  killProcessTree(child.asChild(), spawn, 'linux');
  assert.equal(calls.length, 0);
  assert.deepEqual(child.killSignals, ['SIGKILL']);

  const throwing: SpawnFn = () => {
    throw new Error('nope');
  };
  const c2 = new FakeChild(6);
  killProcessTree(c2.asChild(), throwing, 'win32');
  assert.deepEqual(c2.killSignals, ['SIGKILL']);
});

test('system32: absolute path under SystemRoot', () => {
  const p = system32('rundll32.exe');
  if (process.env.SystemRoot) assert.match(p, /^[A-Za-z]:\\.*\\System32\\rundll32\.exe$/i);
  else assert.equal(p, 'rundll32.exe');
});
