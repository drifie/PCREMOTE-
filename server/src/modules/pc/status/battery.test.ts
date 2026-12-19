import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeRunner, result } from '../test-helpers.ts';
import { BATTERY_SCRIPT, parseBattery, probeBattery } from './battery.ts';

test('battery: on AC below 100% is charging', () => {
  assert.deepEqual(parseBattery('{"EstimatedChargeRemaining":97,"BatteryStatus":2}'), { percent: 97, charging: true, pluggedIn: true });
});

test('battery: discharging, full, charging statuses', () => {
  assert.deepEqual(parseBattery('{"EstimatedChargeRemaining":40,"BatteryStatus":1}'), { percent: 40, charging: false, pluggedIn: false });
  assert.deepEqual(parseBattery('{"EstimatedChargeRemaining":100,"BatteryStatus":3}'), { percent: 100, charging: false, pluggedIn: true });
  assert.deepEqual(parseBattery('{"EstimatedChargeRemaining":100,"BatteryStatus":2}'), { percent: 100, charging: false, pluggedIn: true });
  assert.deepEqual(parseBattery('{"EstimatedChargeRemaining":20,"BatteryStatus":8}'), { percent: 20, charging: true, pluggedIn: true });
});

test('battery: array output uses the first battery; values clamped', () => {
  assert.equal(parseBattery('[{"EstimatedChargeRemaining":150,"BatteryStatus":1},{"EstimatedChargeRemaining":5}]')?.percent, 100);
});

test('battery: no battery / garbage → null', () => {
  assert.equal(parseBattery(''), null);
  assert.equal(parseBattery('not json'), null);
  assert.equal(parseBattery('{"EstimatedChargeRemaining":null,"BatteryStatus":2}'), null);
  assert.equal(parseBattery('[]'), null);
  assert.equal(parseBattery('42'), null);
});

test('probeBattery: read-only PowerShell query; failures → null', async () => {
  const runner = new FakeRunner(() => result({ stdout: '{"EstimatedChargeRemaining":50,"BatteryStatus":1}' }));
  assert.equal((await probeBattery(runner))?.percent, 50);
  const call = runner.calls[0]!;
  assert.match(call.command, /powershell\.exe$/i);
  assert.equal(call.args.at(-1), BATTERY_SCRIPT);
  assert.match(BATTERY_SCRIPT, /Get-CimInstance -ClassName Win32_Battery/);
  assert.doesNotMatch(BATTERY_SCRIPT, /Set-|Remove-|New-Item|Invoke-/);
  assert.equal(await probeBattery(new FakeRunner(() => result({ exitCode: 1 }))), null);
  assert.equal(
    await probeBattery(
      new FakeRunner(() => {
        throw new Error('x');
      }),
    ),
    null,
  );
});
