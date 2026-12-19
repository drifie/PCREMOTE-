import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batchArgProblem, buildInvocation, isBatchFile } from './invocation.ts';

test('invocation: normal programs run directly with their args untouched', () => {
  assert.deepEqual(buildInvocation('C:\\Program Files\\x.exe', ['a b', 'c&d']), {
    command: 'C:\\Program Files\\x.exe',
    args: ['a b', 'c&d'],
    windowsVerbatimArguments: false,
  });
});

test('invocation: batch files go through cmd.exe /d /v:off /s /c with every part quoted', () => {
  const inv = buildInvocation('C:\\my tools\\backup.BAT', ['--dest', 'D:\\Back ups', 'a&b']);
  assert.match(inv.command, /cmd\.exe$/i);
  assert.equal(inv.windowsVerbatimArguments, true);
  assert.deepEqual(inv.args, ['/d', '/v:off', '/s', '/c', '""C:\\my tools\\backup.BAT" "--dest" "D:\\Back ups" "a&b""']);
});

test('invocation: batch detection and unsafe characters', () => {
  assert.equal(isBatchFile('x.cmd'), true);
  assert.equal(isBatchFile('x.bat '), true);
  assert.equal(isBatchFile('x.exe'), false);
  assert.equal(batchArgProblem('x.bat', ['ok', 'a&b|c<d>e^f']), null);
  assert.notEqual(batchArgProblem('x.bat', ['%USERPROFILE%']), null);
  assert.notEqual(batchArgProblem('x.bat', ['say "hi"']), null);
  assert.notEqual(batchArgProblem('x.bat', ['line\nbreak']), null);
  assert.notEqual(batchArgProblem('C:\\100%.bat', []), null);
});
