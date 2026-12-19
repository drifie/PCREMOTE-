import { addressLabel, connectionLine, deviceSubtitle, isTailscaleHost, mmss, notificationsSummary, spacedCode } from './format';
import { createSettingsMocks, MOCK_PAIRING_CODE, samplePrefs } from './mocks';
import { ApiError } from '@/shared/api';
import { createMockClient } from '@/shared/mock';

describe('notificationsSummary', () => {
  test('All on / Off / partial / unknown', () => {
    expect(notificationsSummary(undefined)).toBeNull();
    expect(notificationsSummary(samplePrefs())).toBe('All on');
    expect(notificationsSummary({ ...samplePrefs(), enabled: false })).toBe('Off');
    expect(notificationsSummary({ enabled: true, categories: { pc_online: true, claude_finished: false, claude_approval: true } })).toBe('2 on');
    expect(notificationsSummary({ enabled: true, categories: { pc_online: false, claude_finished: false, claude_approval: false } })).toBe('Off');
  });
});

describe('isTailscaleHost / connectionLine', () => {
  test('MagicDNS, short names and 100.64/10 are Tailscale; LAN and localhost are not', () => {
    expect(isTailscaleHost('laptop.tail1234.ts.net')).toBe(true);
    expect(isTailscaleHost('laptop')).toBe(true);
    expect(isTailscaleHost('100.101.102.103')).toBe(true);
    expect(isTailscaleHost('100.63.0.1')).toBe(false);
    expect(isTailscaleHost('192.168.1.20')).toBe(false);
    expect(isTailscaleHost('localhost')).toBe(false);
    expect(isTailscaleHost(null)).toBe(true);
  });

  test('every connection state has wording and a dot', () => {
    expect(connectionLine('online', 'laptop.tail1234.ts.net')).toEqual({ text: 'Online via Tailscale', tone: 'green' });
    expect(connectionLine('online', '192.168.1.20')).toEqual({ text: 'Online', tone: 'green' });
    expect(connectionLine('connecting')).toEqual({ text: 'Connecting…', tone: 'amber' });
    expect(connectionLine('offline')).toEqual({ text: 'Offline', tone: 'grey' });
    expect(connectionLine('unpaired')).toEqual({ text: 'Not paired', tone: 'grey' });
  });
});

describe('deviceSubtitle', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const base = { id: 'a', name: 'iPhone', pairedAt: '2026-12-01T09:00:00Z', lastSeenAt: null, current: false };
  test('current phone, last used, paired fallback', () => {
    expect(deviceSubtitle({ ...base, current: true }, now)).toBe('This phone');
    expect(deviceSubtitle({ ...base, lastSeenAt: '2026-12-18T10:00:00Z' }, now)).toBe('Last used 2h ago');
    expect(deviceSubtitle(base, now)).toBe('Paired 1 Dec');
    expect(deviceSubtitle({ ...base, pairedAt: '2026-12-18T11:59:50Z' }, now)).toBe('Paired just now');
  });
});

test('spacedCode, mmss, addressLabel', () => {
  expect(spacedCode('482913')).toBe('482 913');
  expect(spacedCode('12')).toBe('12');
  expect(mmss(299.2)).toBe('5:00');
  expect(mmss(65)).toBe('1:05');
  expect(mmss(-3)).toBe('0:00');
  expect(addressLabel('tailscale_dns')).toBe('Tailscale name');
  expect(addressLabel('tailscale_ip')).toBe('Tailscale IP');
  expect(addressLabel('loopback')).toBe('This PC only');
  expect(addressLabel('other')).toBe('Address');
});

describe('settings mocks', () => {
  test('devices: list, remove, 404 for unknown', async () => {
    const api = createMockClient(createSettingsMocks());
    const page = await api.get<{ items: { id: string; current: boolean }[]; nextCursor: null }>('/api/settings/devices');
    expect(page.items).toHaveLength(2);
    expect(page.items[0].current).toBe(true);
    await expect(api.del('/api/settings/devices/dev-work')).resolves.toEqual({ id: 'dev-work', revoked: true, wasCurrent: false });
    expect((await api.get<{ items: unknown[] }>('/api/settings/devices')).items).toHaveLength(1);
    await expect(api.del('/api/settings/devices/dev-work')).rejects.toBeInstanceOf(ApiError);
  });

  test('pairing code is 6 digits and expires in 5 minutes', async () => {
    const api = createMockClient(createSettingsMocks());
    const c = await api.post<{ code: string; expiresAt: string }>('/api/settings/pairing-code');
    expect(c.code).toBe(MOCK_PAIRING_CODE);
    expect(Date.parse(c.expiresAt) - Date.now()).toBeGreaterThan(4.9 * 60_000);
  });

  test('notification prefs: get + partial put', async () => {
    const api = createMockClient(createSettingsMocks());
    expect(await api.get('/api/settings/notifications')).toEqual(samplePrefs());
    const next = await api.put<{ enabled: boolean; categories: Record<string, boolean> }>('/api/settings/notifications', { categories: { pc_online: false } });
    expect(next.enabled).toBe(true);
    expect(next.categories.pc_online).toBe(false);
    expect(next.categories.claude_finished).toBe(true);
  });
});
