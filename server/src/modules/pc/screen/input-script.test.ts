import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INPUT_SCRIPT, parseInputEvent } from './input-script.ts';

test('parseInputEvent: click/move/drag/scroll shapes', () => {
  assert.deepEqual(parseInputEvent({ type: 'click', x: 0.5, y: 0.25 }), { type: 'click', x: 0.5, y: 0.25, button: 'left', double: false });
  assert.deepEqual(parseInputEvent({ type: 'click', x: 0, y: 1, button: 'right', double: true }), { type: 'click', x: 0, y: 1, button: 'right', double: true });
  assert.deepEqual(parseInputEvent({ type: 'click', x: 0.1, y: 0.2, button: 'middle' }), { type: 'click', x: 0.1, y: 0.2, button: 'middle', double: false });
  assert.deepEqual(parseInputEvent({ type: 'move', x: 0.75, y: 0.125 }), { type: 'move', x: 0.75, y: 0.125 });
  assert.deepEqual(parseInputEvent({ type: 'drag', fromX: 0.1, fromY: 0.2, toX: 0.9, toY: 0.8 }), { type: 'drag', fromX: 0.1, fromY: 0.2, toX: 0.9, toY: 0.8 });
  assert.deepEqual(parseInputEvent({ type: 'scroll', x: 0.5, y: 0.5, deltaY: -3.7 }), { type: 'scroll', x: 0.5, y: 0.5, deltaY: -3 });
  assert.deepEqual(parseInputEvent({ type: 'scroll', x: 0.5, y: 0.5, deltaY: 999 }), { type: 'scroll', x: 0.5, y: 0.5, deltaY: 50 });
});

test('parseInputEvent: key / keys / type shapes', () => {
  assert.deepEqual(parseInputEvent({ type: 'key', key: 'VK_RETURN' }), { type: 'key', key: 'VK_RETURN' });
  assert.deepEqual(parseInputEvent({ type: 'key', key: 'a' }), { type: 'key', key: 'A' });
  assert.deepEqual(parseInputEvent({ type: 'keys', keys: ['VK_CONTROL', 'v'] }), { type: 'keys', keys: ['VK_CONTROL', 'V'] });
  assert.deepEqual(parseInputEvent({ type: 'type', text: 'héllo {world}' }), { type: 'type', text: 'héllo {world}' });
});

test('parseInputEvent: rejects junk, out-of-range fractions, bad keys and oversized text', () => {
  const bad: unknown[] = [
    null,
    'click',
    [],
    { type: 'nope', x: 0.5, y: 0.5 },
    { type: 'click', x: -0.1, y: 0.5 },
    { type: 'click', x: 0.5, y: 1.1 },
    { type: 'click', x: '0.5', y: 0.5 },
    { type: 'drag', fromX: 0, fromY: 0, toX: 2, toY: 0 },
    { type: 'scroll', x: 0.5, y: 0.5, deltaY: 'down' },
    { type: 'key', key: 'VK_HACK_THE_PLANET' },
    { type: 'key', key: 'a'.repeat(3) },
    { type: 'keys', keys: [] },
    { type: 'keys', keys: ['VK_CONTROL', 'VK_CONTROL', 'VK_CONTROL', 'VK_CONTROL', 'VK_CONTROL', 'VK_CONTROL'] },
    { type: 'keys', keys: ['VK_CONTROL', 42] },
    { type: 'type', text: '' },
    { type: 'type', text: 'x'.repeat(2001) },
    { type: 'type', text: 42 },
  ];
  for (const b of bad) assert.equal(parseInputEvent(b), null, JSON.stringify(b));
});

test('input script: SendInput on the Default desktop, data only via env', () => {
  assert.match(INPUT_SCRIPT, /SendInput/);
  assert.match(INPUT_SCRIPT, /OpenInputDesktop/);
  assert.match(INPUT_SCRIPT, /GetSystemMetrics\(78\)/);
  assert.match(INPUT_SCRIPT, /\$env:PCR_ACTION/);
  assert.match(INPUT_SCRIPT, /\$env:PCR_TEXT/);
  assert.match(INPUT_SCRIPT, /KEYEVENTF_UNICODE|dwFlags = 4/);
  // Nothing from the request is ever spliced into the script text.
  assert.doesNotMatch(INPUT_SCRIPT, /Start-Process|Invoke-Expression|\biex\b|Set-Clipboard|Get-Clipboard/i);
});
