import { ApiError } from '@/shared/api';
import { createMockClient } from '@/shared/mock';
import type { BarkView } from './bark-api';
import {
  barkKeyProblem,
  barkPlace,
  barkServerProblem,
  barkStatus,
  barkSummary,
  describeTestResult,
  maskForDisplay,
  parseBarkUrl,
  urlHost,
} from './bark-format';
import { barkViewOf, createSettingsMocks, MOCK_BARK_KEY } from './mocks';
import { applyPrefsPatch, pickPatched, testCategory } from './notifications-api';

const view = (over: Partial<BarkView> = {}): BarkView => ({
  server: 'http://localhost:8080',
  deviceKey: '****St12',
  deviceKeySet: true,
  configured: true,
  ready: true,
  source: { server: 'settings', deviceKey: 'settings' },
  ...over,
});

describe('Bark validation (same rules as the PC)', () => {
  test('server: empty is fine (use the PC config); plain http(s) URLs only', () => {
    expect(barkServerProblem('')).toBeNull();
    expect(barkServerProblem('https://api.day.app')).toBeNull();
    expect(barkServerProblem('http://100.64.1.2:8080/bark/')).toBeNull();
    expect(barkServerProblem(' http://localhost:8080 ')).toBeNull();
    expect(barkServerProblem('api.day.app')).toMatch(/Start with https:\/\//);
    expect(barkServerProblem('ftp://x')).toMatch(/Start with/);
    expect(barkServerProblem('javascript:alert(1)')).toMatch(/Start with/);
    expect(barkServerProblem('https://u:p@host')).toMatch(/user name/);
    expect(barkServerProblem('https://h/?a=1')).toMatch(/query/);
    expect(barkServerProblem('https://h/#x')).toMatch(/query/);
    expect(barkServerProblem('https://')).toMatch(/isn’t a web address/);
    expect(barkServerProblem(`https://h/${'a'.repeat(600)}`)).toMatch(/at most 500/);
  });

  test('key: letters, digits, - and _ ; empty = keep', () => {
    expect(barkKeyProblem('')).toBeNull();
    expect(barkKeyProblem(MOCK_BARK_KEY)).toBeNull();
    expect(barkKeyProblem('a-b_c')).toBeNull();
    expect(barkKeyProblem('has space')).toMatch(/only letters/);
    expect(barkKeyProblem('a/b')).toMatch(/only letters/);
    expect(barkKeyProblem('k'.repeat(201))).toMatch(/at most 200/);
  });

  test('a pasted Bark URL gives server + key', () => {
    expect(parseBarkUrl('https://api.day.app/AbCd123/Hello/World')).toEqual({ server: 'https://api.day.app', deviceKey: 'AbCd123' });
    expect(parseBarkUrl(' http://100.64.1.2:8080/Key_1 ')).toEqual({ server: 'http://100.64.1.2:8080', deviceKey: 'Key_1' });
    expect(parseBarkUrl('https://api.day.app/AbCd?x=1')).toEqual({ server: 'https://api.day.app', deviceKey: 'AbCd' });
    expect(parseBarkUrl('AbCd123')).toBeNull();
    expect(parseBarkUrl('https://api.day.app')).toBeNull();
    expect(parseBarkUrl('https://u@api.day.app/k')).toBeNull();
  });

  test('urlHost', () => {
    expect(urlHost('https://API.day.app/x')).toBe('api.day.app');
    expect(urlHost('http://[::1]:8080')).toBe('::1');
    expect(urlHost('nope')).toBeNull();
  });
});

describe('where the Bark server is', () => {
  test.each([
    ['http://localhost:8080', 'On this PC'],
    ['http://127.0.0.1:8080', 'On this PC'],
    ['http://[::1]:8080', 'On this PC'],
    ['http://laptop.tail1234.ts.net:8080', 'On this PC'],
    ['http://desktop.tail1234.ts.net:8080', 'On your tailnet'],
    ['http://100.101.102.103:8080', 'On your tailnet'],
    ['http://192.168.1.20:8080', 'On your network'],
    ['http://nas.local', 'On your network'],
    ['http://nas.local.:8080', 'On your network'],
    ['http://[fd7a:115c:a1e0::5]:8080', 'On your tailnet'],
    ['http://[fd12:3456::5]:8080', 'On your network'],
    ['http://[fc00::1]:8080', 'On your network'],
    ['http://[fe80::1]:8080', 'On your network'],
    ['http://[2001:db8::1]:8080', '2001:db8::1'],
    ['https://api.day.app', 'api.day.app'],
    ['garbage', 'Custom server'],
  ])('%s → %s', (server, place) => {
    expect(barkPlace(server, 'LAPTOP')).toBe(place);
  });

  test('Delivery row summary', () => {
    expect(barkSummary(undefined)).toBeNull();
    expect(barkSummary(view(), 'LAPTOP')).toBe('Bark · On this PC');
    expect(barkSummary(view({ server: 'https://api.day.app' }))).toBe('Bark · api.day.app');
    expect(barkSummary(view({ configured: false, ready: false }))).toBe('Not set up');
    // An older PC server could report a configured Bark that isn't ready (it then sends nothing).
    expect(barkSummary(view({ server: 'https://api.day.app', ready: false }))).toBe('Not ready');
    expect(barkSummary(view({ server: '', source: { server: 'config', deviceKey: 'settings' } }))).toBe('Bark · PC config');
    expect(barkSummary(view({ server: 'https://bark.example.com' }))).toBe('Bark · bark.example.com');
  });

  test('status hero', () => {
    expect(barkStatus(view(), 'LAPTOP')).toEqual({ title: 'Ready', detail: 'Notifications go out through Bark on this PC.', tone: 'green' });
    expect(barkStatus(view({ server: 'https://bark.example.com' }), 'LAPTOP').detail).toBe('Notifications go out through Bark via bark.example.com.');
    expect(barkStatus(view({ server: 'https://api.day.app' }), 'LAPTOP')).toEqual({
      title: 'Ready',
      detail: 'Notifications go out through Bark via api.day.app.',
      tone: 'green',
    });
    const none = view({ server: '', deviceKey: '', deviceKeySet: false, configured: false, ready: false, source: { server: 'none', deviceKey: 'none' } });
    expect(barkStatus(none, null)).toEqual({ title: 'Not set up', detail: 'Add your Bark key below so your PC can reach this iPhone.', tone: 'grey' });
    expect(barkStatus({ ...none, source: { server: 'none', deviceKey: 'settings' } }, 'LAPTOP').detail).toMatch(/^Add a Bark server below/);
    expect(barkStatus(view({ server: 'https://api.day.app', ready: false }), 'LAPTOP')).toEqual({
      title: 'Not ready',
      detail: 'LAPTOP isn’t sending through Bark via api.day.app yet, so nothing is sent.',
      tone: 'amber',
    });
  });

  test('masked key shown with bullets', () => {
    expect(maskForDisplay('****St12')).toBe('••••St12');
    expect(maskForDisplay('')).toBe('');
  });
});

describe('describeTestResult', () => {
  test.each([
    [{ sent: true }, true, 'Test sent'],
    [{ sent: false, reason: 'disabled' }, false, 'Notifications are off'],
    [{ sent: false, reason: 'muted_by_settings' }, false, 'That notification is off'],
    [{ sent: false, reason: 'not_configured' }, false, 'Bark isn’t set up'],
    [{ sent: false, reason: 'invalid_bark_server' }, false, 'Bark server address isn’t valid'],
    [{ sent: false, reason: 'network_error: ETIMEDOUT' }, false, 'Couldn’t reach the Bark server'],
    [{ sent: false, reason: 'bark_http_400: failed to get device token' }, false, 'Bark refused it (400)'],
    [{ sent: false, reason: 'bark_http_500' }, false, 'Bark refused it (500)'],
    [{ sent: false, reason: 'bark_error: code 500' }, false, 'Bark couldn’t send it'],
    [{ sent: false, reason: 'notifier_error' }, false, 'Couldn’t send the test'],
    [{ sent: false }, false, 'Couldn’t send the test'],
  ])('%j', (r, ok, title) => {
    const d = describeTestResult(r, 'LAPTOP');
    expect(d.ok).toBe(ok);
    expect(d.title).toBe(title);
  });

  test('messages carry the useful detail', () => {
    expect(describeTestResult({ sent: false, reason: 'network_error: ETIMEDOUT' }).message).toBe('ETIMEDOUT');
    expect(describeTestResult({ sent: false, reason: 'bark_http_400: bad' }).message).toBe('Check your Bark key under Delivery.');
    expect(describeTestResult({ sent: false, reason: 'bark_http_502: upstream' }).message).toBe('upstream');
    expect(describeTestResult({ sent: false, reason: 'network_error' }, 'LAPTOP').message).toBe('Check LAPTOP’s internet connection.');
    expect(describeTestResult({ sent: false, reason: 'notifier_error' }).message).toBe('notifier error');
  });
});

describe('prefs helpers', () => {
  const all = { enabled: true, categories: { pc_online: true, claude_finished: true, claude_approval: true } };

  test('applyPrefsPatch / pickPatched', () => {
    expect(applyPrefsPatch(all, { categories: { pc_online: false } })).toEqual({ ...all, categories: { ...all.categories, pc_online: false } });
    expect(applyPrefsPatch(all, { enabled: false }).enabled).toBe(false);
    expect(pickPatched(all, { enabled: false })).toEqual({ enabled: true });
    expect(pickPatched(all, { categories: { claude_finished: false } })).toEqual({ categories: { claude_finished: true } });
  });

  test('testCategory picks the first one switched on', () => {
    expect(testCategory(undefined)).toBeNull();
    expect(testCategory(all)).toBe('claude_finished');
    expect(testCategory({ ...all, categories: { ...all.categories, claude_finished: false } })).toBe('claude_approval');
    expect(testCategory({ enabled: true, categories: { pc_online: true, claude_finished: false, claude_approval: false } })).toBe('pc_online');
    expect(testCategory({ enabled: true, categories: { pc_online: false, claude_finished: false, claude_approval: false } })).toBeNull();
    expect(testCategory({ ...all, enabled: false })).toBeNull();
  });
});

describe('Bark mocks', () => {
  test('GET never returns the real key; PUT validates, keeps on masked echo, clears on ""', async () => {
    const api = createMockClient(createSettingsMocks());
    const v = await api.get<BarkView>('/api/settings/bark');
    expect(v).toMatchObject({ server: 'http://localhost:8080', deviceKey: '****St12', deviceKeySet: true, ready: true });
    expect(JSON.stringify(v)).not.toContain(MOCK_BARK_KEY);
    await expect(api.put('/api/settings/bark', { server: 'api.day.app' })).rejects.toBeInstanceOf(ApiError);
    await expect(api.put('/api/settings/bark', { deviceKey: '****XXXX' })).rejects.toBeInstanceOf(ApiError);
    expect(await api.put<BarkView>('/api/settings/bark', { deviceKey: '****St12' })).toMatchObject({ deviceKeySet: true, deviceKey: '****St12' });
    expect(await api.put<BarkView>('/api/settings/bark', { server: 'https://api.day.app' })).toMatchObject({ server: 'https://api.day.app', configured: true, ready: true });
    expect(await api.put<BarkView>('/api/settings/bark', { deviceKey: '' })).toMatchObject({ deviceKeySet: false, configured: false });
  });

  test('test notification mirrors the notifier', async () => {
    const api = createMockClient(createSettingsMocks({ testCooldownMs: 0 }));
    expect(await api.post('/api/settings/notifications/test', { category: 'claude_finished' })).toEqual({ sent: true });
    await api.put('/api/settings/notifications', { categories: { claude_finished: false } });
    expect(await api.post('/api/settings/notifications/test', { category: 'claude_finished' })).toEqual({ sent: false, reason: 'muted_by_settings' });
    await api.put('/api/settings/notifications', { enabled: false });
    expect(await api.post('/api/settings/notifications/test', { category: 'pc_online' })).toEqual({ sent: false, reason: 'disabled' });
    await expect(api.post('/api/settings/notifications/test', { category: 'nope' })).rejects.toBeInstanceOf(ApiError);
    const none = createMockClient(createSettingsMocks({ bark: { server: '', deviceKey: '' } }));
    expect(await none.post('/api/settings/notifications/test', { category: 'pc_online' })).toEqual({ sent: false, reason: 'not_configured' });
    const day = createMockClient(createSettingsMocks({ bark: { server: 'https://api.day.app', deviceKey: MOCK_BARK_KEY } }));
    expect(await day.post('/api/settings/notifications/test', { category: 'pc_online' })).toEqual({ sent: true });
  });

  test('like the PC, one test per category every 3 s, else 429 too_many_requests', async () => {
    let now = 1_000_000;
    const api = createMockClient(createSettingsMocks({ now: () => now }));
    expect(await api.post('/api/settings/notifications/test', { category: 'claude_finished' })).toEqual({ sent: true });
    await expect(api.post('/api/settings/notifications/test', { category: 'claude_finished' })).rejects.toMatchObject({
      status: 429,
      code: 'too_many_requests',
      message: 'Wait 3 s before sending another test notification',
    });
    expect(await api.post('/api/settings/notifications/test', { category: 'pc_online' })).toEqual({ sent: true });
    now += 2_100;
    await expect(api.post('/api/settings/notifications/test', { category: 'claude_finished' })).rejects.toMatchObject({ message: 'Wait 1 s before sending another test notification' });
    now += 1_000;
    expect(await api.post('/api/settings/notifications/test', { category: 'claude_finished' })).toEqual({ sent: true });
  });

  test('like the PC, any valid server is ready (local, tailnet, network or public) and the view has no proxyRequired', () => {
    for (const server of ['http://[fd12:3456::5]:8080', 'http://[fe80::1]:8080', 'http://[fd7a:115c:a1e0::5]:8080', 'http://nas.local:8080', 'http://10.0.0.5', 'http://[2001:db8::1]:8080', 'https://api.day.app']) {
      const v = barkViewOf({ server, deviceKey: MOCK_BARK_KEY });
      expect(v).toMatchObject({ configured: true, ready: true });
      expect(v).not.toHaveProperty('proxyRequired');
    }
    expect(barkViewOf({ server: 'https://api.day.app', deviceKey: '' })).toMatchObject({ configured: false, ready: false });
  });
});
