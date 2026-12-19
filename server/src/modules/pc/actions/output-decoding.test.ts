import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_OEM_CODE_PAGE, decodeOem, decodeOutput, trimIncompleteUtf8 } from './output-decoding.ts';

const bytes = (...b: number[]) => Uint8Array.from(b);

test('decode: valid UTF-8 stays UTF-8', () => {
  assert.equal(decodeOutput(Buffer.from('café — ✓ 😀', 'utf8')), 'café — ✓ 😀');
  assert.equal(decodeOutput(bytes()), '');
});

test('decode: non-UTF-8 console output uses the OEM code page, never U+FFFD', () => {
  // "café" from cmd.exe on code page 437: é = 0x82.
  const s = decodeOutput(bytes(0x63, 0x61, 0x66, 0x82));
  assert.equal(s, 'café');
  assert.ok(!s.includes('\uFFFD'));
  assert.equal(DEFAULT_OEM_CODE_PAGE, 437);
  // Same bytes on a Western-European OEM page (850): 0x9B = ø there, ¢ on 437.
  assert.equal(decodeOutput(bytes(0x9b), { oemCodePage: 850 }), 'ø');
  assert.equal(decodeOutput(bytes(0x9b)), '¢');
});

test('decode: OEM tables cover all 128 high bytes (437 and 850)', () => {
  const high = Uint8Array.from({ length: 128 }, (_, i) => i + 0x80);
  for (const cp of [437, 850]) {
    const s = decodeOem(high, cp);
    assert.equal(s.length, 128, `cp${cp}`);
    assert.ok(!s.includes('\uFFFD'));
    assert.equal(s.at(-1), '\u00a0', `cp${cp} 0xFF is NBSP`);
  }
  assert.equal(decodeOem(bytes(0xb3, 0xc4), 437), '│─');
  assert.equal(decodeOem(bytes(0xf0), 850), '\u00ad');
});

test('decode: other OEM pages via TextDecoder labels, unknown pages as latin1', () => {
  assert.equal(decodeOem(bytes(0x8f, 0xe0), 866), 'Пр');
  assert.equal(decodeOem(bytes(0x41, 0xe9), 12345), 'Aé');
});

test('decode: a UTF-8 character cut by the output cap is dropped, not mangled', () => {
  const full = Buffer.from('ab€', 'utf8'); // € = E2 82 AC
  for (const cut of [3, 4]) {
    const s = decodeOutput(full.subarray(0, cut), { truncated: true });
    assert.equal(s, 'ab');
  }
  assert.equal(decodeOutput(full, { truncated: true }), 'ab€');
  // 4-byte emoji cut after 3 bytes.
  assert.equal(decodeOutput(Buffer.from('x😀', 'utf8').subarray(0, 4), { truncated: true }), 'x');
});

test('decode: an incomplete ending without truncation means it is not UTF-8 (no bytes lost)', () => {
  assert.equal(decodeOutput(bytes(0x61, 0xe2, 0x82)), 'aΓé');
});

test('trimIncompleteUtf8: only trims a genuinely incomplete trailing sequence', () => {
  assert.deepEqual(trimIncompleteUtf8(bytes(0x61, 0xc3)), bytes(0x61));
  assert.deepEqual(trimIncompleteUtf8(bytes(0x61, 0xc3, 0xa9)), bytes(0x61, 0xc3, 0xa9));
  assert.deepEqual(trimIncompleteUtf8(bytes(0x61, 0x62)), bytes(0x61, 0x62));
  assert.deepEqual(trimIncompleteUtf8(bytes()), bytes());
});
