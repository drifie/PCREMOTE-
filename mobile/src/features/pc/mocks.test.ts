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

test('actions list mirrors the server (no command, lock last)', async () => {
  const r = await api.get<{ items: PcAction[]; nextCursor: null }>('/api/pc/actions');
  expect(r.nextCursor).toBeNull();
  expect(r.items.at(-1)).toMatchObject({ id: 'lock', builtIn: true, confirm: true });
  for (const a of r.items) expect(Object.keys(a).sort()).toEqual(['background', 'builtIn', 'confirm', 'id', 'name']);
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
