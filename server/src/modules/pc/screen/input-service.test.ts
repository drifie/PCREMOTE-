import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../errors.ts';
import { FakeRunner, result } from '../test-helpers.ts';
import { INPUT_SCRIPT } from './input-script.ts';
import { InputService, createPowerShellInputSender } from './input-service.ts';
import { ScreenUnavailableError } from './screen-capturer.ts';

test('sender: click maps to env (fractions stay fractions, script untouched)', async () => {
  const runner = new FakeRunner(() => result());
  await createPowerShellInputSender(runner).send({ type: 'click', x: 0.25, y: 0.75, button: 'right', double: true });
  const call = runner.calls[0]!;
  assert.match(call.command, /powershell\.exe$/i);
  assert.deepEqual(call.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(call.args[3], INPUT_SCRIPT);
  assert.deepEqual(call.env, { PCR_ACTION: 'click', PCR_X1: '0.25', PCR_Y1: '0.75', PCR_BUTTON: 'right', PCR_DOUBLE: '1' });
});

test('sender: drag, scroll, keys and type map to env', async () => {
  const runner = new FakeRunner(() => result());
  const sender = createPowerShellInputSender(runner);
  await sender.send({ type: 'drag', fromX: 0.1, fromY: 0.2, toX: 0.9, toY: 0.8 });
  assert.deepEqual(runner.calls[0]!.env, { PCR_ACTION: 'drag', PCR_X1: '0.1', PCR_Y1: '0.2', PCR_X2: '0.9', PCR_Y2: '0.8' });
  await sender.send({ type: 'scroll', x: 0.5, y: 0.5, deltaY: -3 });
  assert.deepEqual(runner.calls[1]!.env, { PCR_ACTION: 'scroll', PCR_X1: '0.5', PCR_Y1: '0.5', PCR_DELTA: '-3' });
  await sender.send({ type: 'keys', keys: ['VK_CONTROL', 'V'] });
  assert.deepEqual(runner.calls[2]!.env, { PCR_ACTION: 'keys', PCR_KEYS: 'VK_CONTROL,V' });
  await sender.send({ type: 'type', text: 'héllo {world}' });
  assert.deepEqual(runner.calls[3]!.env, { PCR_ACTION: 'type', PCR_TEXT: 'héllo {world}' });
  for (const call of runner.calls) assert.equal(call.args[3], INPUT_SCRIPT);
});

test('sender: exit 3 (locked desktop) → ScreenUnavailableError; other failures → input_failed', async () => {
  const locked = new FakeRunner(() => result({ exitCode: 3, stderr: 'input desktop is Winlogon' }));
  await assert.rejects(createPowerShellInputSender(locked).send({ type: 'move', x: 0.5, y: 0.5 }), ScreenUnavailableError);

  const broken = new FakeRunner(() => result({ exitCode: 1, stderr: 'boom' }));
  await assert.rejects(
    createPowerShellInputSender(broken).send({ type: 'key', key: 'VK_RETURN' }),
    (err: unknown) => err instanceof ApiError && err.code === 'input_failed',
  );
});

test('service: locked desktop becomes 409 screen_unavailable, other errors pass through', async () => {
  const locked = new InputService({
    send: async () => {
      throw new ScreenUnavailableError('Winlogon');
    },
  });
  await assert.rejects(locked.send({ type: 'click', x: 0.5, y: 0.5 }), (err: unknown) => {
    return err instanceof ApiError && err.statusCode === 409 && err.code === 'screen_unavailable';
  });

  const failing = new InputService({
    send: async () => {
      throw new ApiError(500, 'input_failed', 'nope');
    },
  });
  await assert.rejects(failing.send({ type: 'move', x: 0, y: 0 }), (err: unknown) => {
    return err instanceof ApiError && err.code === 'input_failed';
  });
});
