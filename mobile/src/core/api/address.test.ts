import { fallbackUrls, hostOf, normalizeBaseUrl, portOf, tailscaleUrls, wsUrlFor } from './address';

test.each([
  ['laptop', 'http://laptop:7420'],
  ['  LAPTOP.tail1234.ts.net  ', 'http://laptop.tail1234.ts.net:7420'],
  ['laptop.tail1234.ts.net.', 'http://laptop.tail1234.ts.net:7420'],
  ['100.64.0.1', 'http://100.64.0.1:7420'],
  ['100.64.0.1:8080', 'http://100.64.0.1:8080'],
  ['http://laptop:7420/', 'http://laptop:7420'],
  ['https://laptop/api/health?x=1', 'https://laptop:7420'],
  ['[fd7a:115c::1]:7420', 'http://[fd7a:115c::1]:7420'],
])('normalizeBaseUrl(%j) → %s', (input, out) => {
  expect(normalizeBaseUrl(input)).toBe(out);
});

test.each(['', '   ', 'ws://laptop', 'lap top', 'user@laptop', 'laptop:abc', 'laptop:99999', 'laptop:0', 'a:b:c', '-bad-.host'])('normalizeBaseUrl(%j) → null', (input) => {
  expect(normalizeBaseUrl(input)).toBeNull();
});

test('wsUrlFor maps http→ws / https→wss and encodes the token', () => {
  expect(wsUrlFor('http://laptop:7420', 'a+b/c')).toBe('ws://laptop:7420/ws?token=a%2Bb%2Fc');
  expect(wsUrlFor('https://laptop:7420/', 't')).toBe('wss://laptop:7420/ws?token=t');
});

test('hostOf', () => {
  expect(hostOf('http://laptop.tail1234.ts.net:7420')).toBe('laptop.tail1234.ts.net');
});

describe('fallback addresses (the PC moved)', () => {
  test('pairing by IP keeps the MagicDNS name (first) as a fallback, on the port that answered', () => {
    const base = 'http://100.64.0.9:7421';
    expect(portOf(base)).toBe(7421);
    const ts = { ip: '100.64.0.9', dnsName: 'laptop.tail1234.ts.net' };
    expect(fallbackUrls(base, tailscaleUrls(base, ts))).toEqual(['http://laptop.tail1234.ts.net:7421']);
    expect(tailscaleUrls(base, null)).toEqual([]);
    expect(tailscaleUrls(base, { ip: 'fd7a:115c::1', dnsName: null })).toEqual(['http://[fd7a:115c::1]:7421']);
  });

  test('never loopback (the phone itself), never the current address, no duplicates, at most 3', () => {
    expect(
      fallbackUrls('http://laptop:7420', ['http://127.0.0.1:7420', 'http://localhost:7420', 'http://[::1]:7420', 'http://LAPTOP:7420', 'http://a:1', 'http://a:1', 'http://b:1', 'http://c:1', 'http://d:1', null, 'ftp://x']),
    ).toEqual(['http://a:1', 'http://b:1', 'http://c:1']);
  });
});
