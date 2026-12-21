import { ApiError } from '@/shared/api';
import { createMockClient } from '@/shared/mock';
import { MOCK_ACTIONS, pcMocks, resetPcMocks } from './mocks';
import type { ClipboardText, PcAction, PcStatus, RunActionResult } from './types';

const api = createMockClient(pcMocks);
beforeEach(() => resetPcMocks());

test('status matches the design sample (LAPTOP, 3h 12m up, C: + D:)', async () => {
  const s = await api.get<PcStatus>('/api/pc/status');
  expect(s.hostname).toBe('LAPTOP');
  expect(Math.floor(s.uptimeSec / 60)).toBe(192);
  expect(s.disks.map((d) => d.mount)).toEqual(['C:\\', 'D:\\']);
  expect(Number.isNaN(Date.parse(s.at))).toBe(false);
});

test('actions list mirrors the server (no command, built-in lock/restart/shutdown)', async () => {
  const r = await api.get<{ items: PcAction[]; nextCursor: null }>('/api/pc/actions');
  expect(r.nextCursor).toBeNull();
  expect(r.items.filter((a) => a.builtIn).map((a) => a.id)).toEqual(['lock', 'restart', 'shutdown']);
  expect(r.items.find((a) => a.id === 'restart')).toMatchObject({ requiresPassword: true, confirm: true });
  expect(r.items.find((a) => a.id === 'shutdown')).toMatchObject({ requiresPassword: true, confirm: true });
  for (const a of r.items) expect(Object.keys(a).sort()).toEqual(['background', 'builtIn', 'confirm', 'id', 'name', 'requiresPassword']);
});

test('input mock accepts events and rejects junk', async () => {
  await expect(api.post('/api/pc/input', { type: 'click', x: 0.5, y: 0.5 })).resolves.toMatchObject({ ok: true });
  await expect(api.post('/api/pc/input', { type: 'type', text: 'hi' })).resolves.toMatchObject({ ok: true });
  await expect(api.post('/api/pc/input', { type: 'hack' })).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
  await expect(api.post('/api/pc/input', null)).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
});

test('restart / shutdown need the power password; lock never asks for one', async () => {
  await expect(api.post('/api/pc/actions/restart/run')).rejects.toMatchObject({ status: 403, code: 'bad_password' });
  await expect(api.post('/api/pc/actions/restart/run', { password: '0000' })).rejects.toMatchObject({ status: 403, code: 'bad_password' });
  await expect(api.post('/api/pc/actions/shutdown/run', { password: '1234' })).rejects.toMatchObject({ status: 403, code: 'bad_password' });
  const r1 = await api.post<RunActionResult>('/api/pc/actions/restart/run', { password: '0561' });
  expect(r1).toMatchObject({ actionId: 'restart', exitCode: 0 });
  const r2 = await api.post<RunActionResult>('/api/pc/actions/shutdown/run', { password: '0561' });
  expect(r2).toMatchObject({ actionId: 'shutdown', exitCode: 0 });
  const lock = await api.post<RunActionResult>('/api/pc/actions/lock/run');
  expect(lock).toMatchObject({ actionId: 'lock', exitCode: 0 });
});

test('run: background → started + pid; foreground → exit code and output; unknown → 404', async () => {
  const bg = await api.post<RunActionResult>('/api/pc/actions/server/run');
  expect(bg).toMatchObject({ actionId: 'server', started: true });
  const fg = await api.post<RunActionResult>('/api/pc/actions/backup/run');
  expect(fg).toMatchObject({ actionId: 'backup', exitCode: 0, timedOut: false });
  expect((fg as { stdout: string }).stdout).toContain('Done');
  await expect(api.post('/api/pc/actions/nope/run')).rejects.toMatchObject({ status: 404, code: 'not_found' });
  expect(MOCK_ACTIONS.length).toBeGreaterThanOrEqual(4);
});

test('clipboard: read, write, validation, reset', async () => {
  expect(await api.get<ClipboardText>('/api/pc/clipboard')).toEqual({ text: 'git push origin main', truncated: false });
  expect(await api.put('/api/pc/clipboard', { text: 'hello' })).toEqual({ ok: true, length: 5 });
  expect((await api.get<ClipboardText>('/api/pc/clipboard')).text).toBe('hello');
  await expect(api.put('/api/pc/clipboard', {})).rejects.toBeInstanceOf(ApiError);
  resetPcMocks();
  expect((await api.get<ClipboardText>('/api/pc/clipboard')).text).toBe('git push origin main');
});
