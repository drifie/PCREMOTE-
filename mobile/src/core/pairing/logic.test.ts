import { ApiError } from '@/shared/api';
import { withRetryAfter } from '../api/retry-after';
import { addressErrorText, codeError, CODE_TTL_MS, formatCountdown, foundText, isPcRemote, phoneName, sanitizeCode } from './logic';

test('sanitizeCode keeps up to six digits from typing, paste and autofill', () => {
  expect(sanitizeCode('482 913')).toBe('482913');
  expect(sanitizeCode('48-29-13-77')).toBe('482913');
  expect(sanitizeCode('abc')).toBe('');
});

test('phoneName: device name, else model, else "iPhone"; trimmed and capped at the server limit', () => {
  expect(phoneName({ deviceName: '  Owner’s iPhone ', modelName: 'iPhone 16 Pro' })).toBe('Owner’s iPhone');
  expect(phoneName({ deviceName: null, modelName: 'iPhone 16 Pro' })).toBe('iPhone 16 Pro');
  expect(phoneName({ deviceName: ' ', modelName: null })).toBe('iPhone');
  expect(phoneName({ deviceName: 'x'.repeat(300) })).toHaveLength(100);
});

test('isPcRemote accepts only the PC Remote health answer', () => {
  expect(isPcRemote({ app: 'pc-remote', hostname: 'LAPTOP', version: '0.1.0', startedAt: '', tailscale: null })).toBe(true);
  expect(isPcRemote({ app: 'other', hostname: 'LAPTOP' })).toBe(false);
  expect(isPcRemote({ app: 'pc-remote', hostname: '' })).toBe(false);
  expect(isPcRemote('<html>')).toBe(false);
  expect(isPcRemote(null)).toBe(false);
});

test('foundText mentions Tailscale only when the PC is on it', () => {
  const pc = { app: 'pc-remote', version: '0.1.0', hostname: 'LAPTOP', startedAt: '' };
  expect(foundText({ ...pc, tailscale: { ip: '100.1.2.3', dnsName: 'laptop.ts.net' } })).toBe('Found LAPTOP on your Tailscale network');
  expect(foundText({ ...pc, tailscale: null })).toBe('Found LAPTOP');
});

test('addressErrorText: unreachable, wrong program, other', () => {
  const base = 'http://laptop.tail1234.ts.net:7420';
  expect(addressErrorText(new ApiError(0, 'network', ''), base)).toMatch(/^Can’t reach laptop\.tail1234\.ts\.net\. .*Tailscale/);
  expect(addressErrorText(new ApiError(200, 'wrong_app', ''), base)).toMatch(/isn’t running PC Remote/);
  expect(addressErrorText(new ApiError(404, 'not_found', ''), base)).toMatch(/isn’t running PC Remote/);
  expect(addressErrorText(new ApiError(500, 'x', ''), base)).toMatch(/didn’t answer properly/);
});

describe('codeError', () => {
  test('wrong code, and "expired" once the code would have run out', () => {
    const e = new ApiError(401, 'invalid_code', 'Pairing code is wrong or expired');
    // the server's 5-minute clock starts at `npm run pair`, so the usual text covers wrong AND expired
    expect(codeError(e, 'LAPTOP', 10_000)).toMatchObject({ kind: 'wrong', text: expect.stringMatching(/wrong or has expired.*npm run pair/) });
    expect(codeError(e, 'LAPTOP', CODE_TTL_MS + 1)).toMatchObject({ kind: 'expired', text: expect.stringMatching(/expired.*npm run pair/) });
  });

  test('pairing_locked carries the Retry-After seconds (default 15 min)', () => {
    const locked = withRetryAfter(new ApiError(429, 'pairing_locked', ''), 300);
    expect(codeError(locked, 'LAPTOP', 0)).toEqual({ kind: 'locked', text: 'Too many wrong codes.', retryAfterSec: 300 });
    expect(codeError(new ApiError(429, 'pairing_locked', ''), 'LAPTOP', 0).retryAfterSec).toBe(900);
  });

  test('network, bad request, anything else', () => {
    expect(codeError(new ApiError(0, 'network', ''), 'LAPTOP', 0)).toMatchObject({ kind: 'network', text: expect.stringContaining('LAPTOP') });
    expect(codeError(new ApiError(400, 'invalid_request', ''), 'LAPTOP', 0).kind).toBe('other');
    expect(codeError(new Error('x'), 'LAPTOP', 0).kind).toBe('other');
  });
});

test('formatCountdown', () => {
  expect(formatCountdown(299)).toBe('4:59');
  expect(formatCountdown(5)).toBe('0:05');
  expect(formatCountdown(-3)).toBe('0:00');
  expect(formatCountdown(0.2)).toBe('0:01');
});
