import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstErrorLine, powershellPath, powershellRequest } from './powershell.ts';

test('powershellRequest: fixed flags, script as one -Command arg, data only via env/stdin', () => {
  const req = powershellRequest('Write-Output 1', { env: { PCR_A: 'x' }, input: 'data', timeoutMs: 100, maxOutputBytes: 10 });
  assert.equal(req.command, powershellPath());
  assert.match(req.command, /powershell\.exe$/i);
  assert.deepEqual(req.args, ['-NoProfile', '-NonInteractive', '-Command', 'Write-Output 1']);
  assert.deepEqual(req.env, { PCR_A: 'x' });
  assert.equal(req.input, 'data');
  assert.equal(req.timeoutMs, 100);
});

test('powershellRequest: omits env/input when not given', () => {
  const req = powershellRequest('x', { timeoutMs: 1, maxOutputBytes: 1 });
  assert.equal('env' in req, false);
  assert.equal('input' in req, false);
});

test('firstErrorLine: first non-empty line, trimmed and capped', () => {
  assert.equal(firstErrorLine(Buffer.from('\r\n  boom happened \r\nAt line:1')), 'boom happened');
  assert.equal(firstErrorLine(Buffer.from('')), '');
  assert.equal(firstErrorLine(Buffer.from('x'.repeat(1000))).length, 300);
});
