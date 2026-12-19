import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProcessStartError } from '../process/run-process.ts';
import { FakeRunner, result } from '../test-helpers.ts';
import { CAPTURE_SCRIPT } from './capture-script.ts';
import { ScreenCaptureError, ScreenUnavailableError, createPowerShellScreenCapturer, parseCaptureOutput } from './screen-capturer.ts';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const okOutput = `4480 1440 1600 514\n${JPEG.toString('base64')}`;

test('parseCaptureOutput: header + base64 JPEG', () => {
  const s = parseCaptureOutput(okOutput);
  assert.deepEqual(s.jpeg, JPEG);
  assert.equal(s.screenWidth, 4480);
  assert.equal(s.screenHeight, 1440);
  assert.equal(s.width, 1600);
  assert.equal(s.height, 514);
});

test('parseCaptureOutput: rejects missing/bad header, bad base64, non-JPEG', () => {
  assert.throws(() => parseCaptureOutput(''), ScreenCaptureError);
  assert.throws(() => parseCaptureOutput('1 2 3\nAAAA'), ScreenCaptureError);
  assert.throws(() => parseCaptureOutput('1 2 3 4\n'), ScreenCaptureError);
  assert.throws(() => parseCaptureOutput('1 2 3 4\n@@@'), ScreenCaptureError);
  assert.throws(() => parseCaptureOutput(`1 2 3 4\n${Buffer.from('PNG data').toString('base64')}`), ScreenCaptureError);
});

test('capturer: passes size/quality via env only, PowerShell no-profile non-interactive', async () => {
  const runner = new FakeRunner(() => result({ stdout: okOutput }));
  const shot = await createPowerShellScreenCapturer(runner).capture({ maxWidth: 1600, quality: 70 });
  assert.equal(shot.width, 1600);
  const call = runner.calls[0]!;
  assert.match(call.command, /powershell\.exe$/i);
  assert.deepEqual(call.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(call.args[3], CAPTURE_SCRIPT);
  assert.deepEqual(call.env, { PCR_MAX_WIDTH: '1600', PCR_QUALITY: '70' });
  assert.ok(call.timeoutMs > 0);
});

test('capturer: exit 3 → ScreenUnavailableError (locked)', async () => {
  const runner = new FakeRunner(() => result({ exitCode: 3, stderr: 'input desktop is Winlogon' }));
  await assert.rejects(createPowerShellScreenCapturer(runner).capture({ maxWidth: 800, quality: 50 }), ScreenUnavailableError);
});

test('capturer: other failures → ScreenCaptureError', async () => {
  const cases = [
    result({ exitCode: 1, stderr: 'boom' }),
    result({ exitCode: null, timedOut: true }),
    result({ stdout: okOutput, stdoutTruncated: true }),
    result({ stdout: 'garbage' }),
  ];
  for (const r of cases) {
    await assert.rejects(createPowerShellScreenCapturer(new FakeRunner(() => r)).capture({ maxWidth: 800, quality: 50 }), ScreenCaptureError);
  }
  const missing = new FakeRunner(() => {
    throw new ProcessStartError('powershell.exe', Object.assign(new Error('x'), { code: 'ENOENT' }));
  });
  await assert.rejects(createPowerShellScreenCapturer(missing).capture({ maxWidth: 800, quality: 50 }), ScreenCaptureError);
});

test('capture script: DPI aware, lock detection, reads data from env, read-only', () => {
  assert.match(CAPTURE_SCRIPT, /SetProcessDpiAwarenessContext/);
  assert.match(CAPTURE_SCRIPT, /OpenInputDesktop/);
  assert.match(CAPTURE_SCRIPT, /\$env:PCR_MAX_WIDTH/);
  assert.match(CAPTURE_SCRIPT, /\$env:PCR_QUALITY/);
  assert.match(CAPTURE_SCRIPT, /GetSystemMetrics\(78\)/); // virtual screen = every monitor
  assert.doesNotMatch(CAPTURE_SCRIPT, /Set-ItemProperty|Remove-Item|Start-Process|Invoke-Expression|\biex\b|LockWorkStation/i);
});
