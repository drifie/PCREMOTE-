import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProcessStartError } from '../process/run-process.ts';
import { FakeRunner, result } from '../test-helpers.ts';
import { ClipboardError, READ_SCRIPT, WRITE_SCRIPT, createPowerShellClipboard, parseReadOutput } from './clipboard-backend.ts';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

test('parseReadOutput: decodes UTF-8 base64 and the truncated flag', () => {
  assert.deepEqual(parseReadOutput(`F\n${b64('héllo ✓ 😀')}`), { text: 'héllo ✓ 😀', truncated: false });
  assert.deepEqual(parseReadOutput('T\nYQ=='), { text: 'a', truncated: true });
  assert.deepEqual(parseReadOutput('F\n'), { text: '', truncated: false });
  assert.throws(() => parseReadOutput('garbage'), ClipboardError);
  assert.throws(() => parseReadOutput('X\nYQ=='), ClipboardError);
});

test('read: Get-Clipboard -Raw script, limit passed via env', async () => {
  const runner = new FakeRunner(() => result({ stdout: `F\n${b64('copied')}` }));
  const got = await createPowerShellClipboard(runner).readText(1000);
  assert.deepEqual(got, { text: 'copied', truncated: false });
  const call = runner.calls[0]!;
  assert.match(call.command, /powershell\.exe$/i);
  assert.equal(call.args.at(-1), READ_SCRIPT);
  assert.deepEqual(call.env, { PCR_MAX_CHARS: '1000' });
  assert.equal(call.input, undefined);
  assert.match(READ_SCRIPT, /Get-Clipboard -Raw/);
  assert.doesNotMatch(READ_SCRIPT, /Set-Clipboard|Clear\(\)/);
});

test('write: text goes in as base64 on stdin, never in the script or args', async () => {
  const runner = new FakeRunner(() => result({ stdout: 'OK' }));
  const text = "evil'; Remove-Item C:\\ -Recurse; '$(calc)\"";
  await createPowerShellClipboard(runner).writeText(text);
  const call = runner.calls[0]!;
  assert.equal(call.args.at(-1), WRITE_SCRIPT);
  assert.equal(call.input, b64(text));
  assert.ok(!call.args.some((a) => a.includes('Remove-Item')));
  assert.equal(call.env, undefined);
  assert.match(WRITE_SCRIPT, /Set-Clipboard -Value \$t/);
  assert.match(WRITE_SCRIPT, /FromBase64String/);
});

test('backend errors: non-zero exit, timeout, unconfirmed write, missing PowerShell, oversized output', async () => {
  const fail = (r: ReturnType<typeof result>) => createPowerShellClipboard(new FakeRunner(() => r));
  await assert.rejects(fail(result({ exitCode: 1, stderr: 'OpenClipboard Failed' })).readText(10), ClipboardError);
  await assert.rejects(fail(result({ exitCode: null, timedOut: true })).writeText('x'), ClipboardError);
  await assert.rejects(fail(result({ stdout: '' })).writeText('x'), ClipboardError);
  await assert.rejects(fail(result({ stdout: 'F\nYQ==', stdoutTruncated: true })).readText(10), ClipboardError);
  const missing = new FakeRunner(() => {
    throw new ProcessStartError('powershell.exe', Object.assign(new Error('x'), { code: 'ENOENT' }));
  });
  await assert.rejects(createPowerShellClipboard(missing).readText(10), ClipboardError);
});
