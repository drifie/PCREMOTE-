import { createMockClient } from '@/shared/mock';
import { coreMocks } from './mocks';

const api = createMockClient(coreMocks);

test('health is public info about LAPTOP on Tailscale', async () => {
  await expect(api.get('/api/health')).resolves.toMatchObject({ app: 'pc-remote', hostname: 'LAPTOP', tailscale: { dnsName: 'laptop.tail1234.ts.net' } });
});

test('core/info: version, uptime 3h 12m, addresses best first', async () => {
  const info = await api.get<{ uptimeSec: number; version: string; addresses: { kind: string }[] }>('/api/core/info');
  expect(info.version).toBe('0.1.0');
  expect(info.uptimeSec).toBe(11520);
  expect(info.addresses.map((a) => a.kind)).toEqual(['tailscale_dns', 'tailscale_ip', 'loopback']);
});

test('core/me returns the calling device', async () => {
  await expect(api.get('/api/core/me')).resolves.toMatchObject({ device: { id: 'dev-iphone' } });
});

test('pair: success, wrong code, locked, bad input', async () => {
  await expect(api.post('/api/pair', { code: '482913', deviceName: 'iPhone' })).resolves.toMatchObject({ token: 'mock-token', device: { name: 'iPhone' } });
  await expect(api.post('/api/pair', { code: '000000', deviceName: 'iPhone' })).rejects.toMatchObject({ status: 401, code: 'invalid_code' });
  await expect(api.post('/api/pair', { code: '999999', deviceName: 'iPhone' })).rejects.toMatchObject({ status: 429, code: 'pairing_locked', retryAfterSec: 300 });
  await expect(api.post('/api/pair', { code: '12', deviceName: 'iPhone' })).rejects.toMatchObject({ status: 400 });
});
