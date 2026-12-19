import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOKEN_PATTERN, newPairingCode, newToken, safeEqualHex, sha256Hex } from './crypto.ts';

test('newToken: 32 random bytes as base64url (43 chars), unique', () => {
  const tokens = new Set(Array.from({ length: 200 }, () => newToken()));
  assert.equal(tokens.size, 200);
  for (const t of tokens) {
    assert.match(t, TOKEN_PATTERN);
    assert.equal(Buffer.from(t, 'base64url').length, 32);
  }
});

test('newPairingCode: always 6 digits, leading zeros kept', () => {
  for (let i = 0; i < 500; i++) assert.match(newPairingCode(), /^[0-9]{6}$/);
});

test('sha256Hex: known vector', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('safeEqualHex: equal, different, different length, empty, malformed', () => {
  const a = sha256Hex('x');
  assert.equal(safeEqualHex(a, a), true);
  assert.equal(safeEqualHex(a, sha256Hex('y')), false);
  assert.equal(safeEqualHex(a, a.slice(0, 32)), false);
  assert.equal(safeEqualHex('', ''), false);
  assert.equal(safeEqualHex('zz', 'zz'), false);
  assert.equal(safeEqualHex(a, undefined as unknown as string), false);
});
