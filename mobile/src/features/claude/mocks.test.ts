import { ApiError } from '@/shared/api';
import { createMockClient } from '@/shared/mock';
import { formatRelative } from '@/core/ui/format';
import { claudeMocks, createClaudeMocks, normalizeMockCwd, samplePermissions, sampleSessions } from './mocks';
import type { PendingPermission, Prompt, SessionSummary } from './types';

type Page<T> = { items: T[]; nextCursor: string | null };

test('sample sessions read like the design: now · 2m · 1h · Yesterday · weekday', () => {
  const now = Date.parse('2026-12-18T12:00:00');
  const list = sampleSessions(now);
  expect(list.slice(0, 5).map((s) => s.project)).toEqual(['portfolio-site', 'invoice-tool', 'pc-remote', 'notes-app', 'scripts']);
  expect(list.slice(0, 5).map((s) => formatRelative(s.updatedAt, now))).toEqual(['now', '2m', '1h', 'Yesterday', 'Mon']);
});

test('sessions are paginated with cursors and searchable', async () => {
  const api = createMockClient(createClaudeMocks());
  const first = await api.get<Page<SessionSummary>>('/api/claude/sessions', { query: { limit: 4 } });
  expect(first.items).toHaveLength(4);
  // opaque base64url keyset cursor like the server's — not a plain offset
  expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(first.nextCursor).not.toBe('4');
  const rest = await api.get<Page<SessionSummary>>('/api/claude/sessions', { query: { limit: 30, cursor: first.nextCursor } });
  expect(rest.nextCursor).toBeNull();
  expect([...first.items, ...rest.items]).toHaveLength(sampleSessions().length);
  const hit = await api.get<Page<SessionSummary>>('/api/claude/sessions', { query: { q: 'invoice' } });
  expect(hit.items.map((s) => s.project)).toEqual(['invoice-tool']);
  // like the server, search also matches the folder and the id
  expect((await api.get<Page<SessionSummary>>('/api/claude/sessions', { query: { q: 'd:\\projects\\blog' } })).items.map((s) => s.id)).toEqual(['s7']);
  expect((await api.get<Page<SessionSummary>>('/api/claude/sessions', { query: { q: 's9' } })).items.map((s) => s.project)).toEqual(['resume-site']);
  await expect(api.get('/api/claude/sessions', { query: { cursor: '4' } })).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' });
});

test('prompt pages use opaque cursors too', async () => {
  const api = createMockClient(createClaudeMocks());
  const first = await api.get<Page<Prompt>>('/api/claude/prompts', { query: { limit: 3 } });
  expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
  const rest = await api.get<Page<Prompt>>('/api/claude/prompts', { query: { cursor: first.nextCursor } });
  expect([...first.items, ...rest.items].map((p) => p.title)).toHaveLength(7);
  expect(rest.nextCursor).toBeNull();
  await expect(api.get('/api/claude/prompts', { query: { cursor: 'nope' } })).rejects.toMatchObject({ code: 'invalid_cursor' });
});

test('prompt folders are normalised like the server does', () => {
  expect(normalizeMockCwd('  d:/Projects//blog\\ ')).toBe('D:\\Projects\\blog');
  expect(normalizeMockCwd('c:\\')).toBe('C:\\');
  expect(normalizeMockCwd('C:\\a\\.\\b\\..\\c')).toBe('C:\\a\\c');
  expect(normalizeMockCwd('')).toBeNull();
  expect(normalizeMockCwd(null)).toBeNull();
  for (const bad of ['projects', '\\\\server\\share', 'C:\\a<b', 'C:\\a|b', 'C:\\a?', 'C:\\x:y', 'C:\\a\u0001']) {
    let code: string | undefined;
    try {
      normalizeMockCwd(bad);
    } catch (e) {
      code = (e as ApiError).code;
    }
    expect([bad, code]).toEqual([bad, 'invalid_cwd']);
  }
});

test('permissions: invoice-tool waits for npm test; filter by session', async () => {
  const api = createMockClient(claudeMocks);
  const all = await api.get<Page<PendingPermission>>('/api/claude/permissions');
  expect(all.items[0]).toMatchObject({ sessionId: 's2', toolName: 'Bash', toolInput: 'npm test' });
  expect((await api.get<Page<PendingPermission>>('/api/claude/permissions', { query: { sessionId: 's1' } })).items).toEqual([]);
});

test('prompts: design list, search, create / update / delete with server-like validation', async () => {
  const api = createMockClient(createClaudeMocks());
  const list = await api.get<Page<Prompt>>('/api/claude/prompts');
  expect(list.items.slice(0, 5).map((p) => p.title)).toEqual(['Run tests and fix failures', 'Review my last commit', 'Explain this error', 'Write a README', 'Make it faster']);
  expect((await api.get<Page<Prompt>>('/api/claude/prompts', { query: { q: 'readme' } })).items.map((p) => p.title)).toEqual(['Write a README']);

  const created = await api.post<Prompt>('/api/claude/prompts', { title: '  Deploy   it ', text: 'Deploy to staging', cwd: 'd:\\Projects\\blog\\' });
  expect(created).toMatchObject({ title: 'Deploy it', cwd: 'D:\\Projects\\blog' });
  expect((await api.get<Page<Prompt>>('/api/claude/prompts')).items[0].id).toBe(created.id);

  const updated = await api.put<Prompt>(`/api/claude/prompts/${created.id}`, { title: 'Deploy', cwd: null });
  expect(updated.title).toBe('Deploy');
  expect(updated.cwd).toBeUndefined();
  expect(await api.get<Prompt>(`/api/claude/prompts/${created.id}`)).toMatchObject({ title: 'Deploy', text: 'Deploy to staging' });

  await api.del(`/api/claude/prompts/${created.id}`);
  await expect(api.get(`/api/claude/prompts/${created.id}`)).rejects.toMatchObject({ status: 404 });
  await expect(api.del(`/api/claude/prompts/${created.id}`)).rejects.toBeInstanceOf(ApiError);

  await expect(api.post('/api/claude/prompts', { title: ' ', text: 'x' })).rejects.toMatchObject({ code: 'invalid_title' });
  await expect(api.post('/api/claude/prompts', { title: 'x', text: '  ' })).rejects.toMatchObject({ code: 'invalid_text' });
  await expect(api.post('/api/claude/prompts', { title: 'x', text: 'y', cwd: 'projects' })).rejects.toMatchObject({ code: 'invalid_cwd' });
  await expect(api.put('/api/claude/prompts/nope', { title: 'x' })).rejects.toMatchObject({ status: 404 });
});

test('createClaudeMocks() instances do not share prompts', async () => {
  const a = createMockClient(createClaudeMocks());
  const b = createMockClient(createClaudeMocks());
  await a.post('/api/claude/prompts', { title: 'Only in A', text: 'x' });
  const titles = (await b.get<Page<Prompt>>('/api/claude/prompts')).items.map((p) => p.title);
  expect(titles).not.toContain('Only in A');
});

describe('chat + start mocks', () => {
  type Msgs = { items: { id: string; role: string; text: string }[]; nextCursor: string | null };

  test('session detail and messages like the design (invoice-tool), 404 / 400 like the server', async () => {
    const api = createMockClient(createClaudeMocks());
    expect((await api.get<SessionSummary>('/api/claude/sessions/s2')).project).toBe('invoice-tool');
    const msgs = await api.get<Msgs>('/api/claude/sessions/s2/messages');
    expect(msgs.items.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool']);
    expect(msgs.items[0].text).toBe('Add tax rounding and run the tests');
    expect(msgs.nextCursor).toBeNull();
    // sessions without a hand-written transcript: title → last message
    expect((await api.get<Msgs>('/api/claude/sessions/s5/messages')).items.map((m) => m.text)).toEqual(['Write a nightly backup script', 'Backup script finished']);
    // notes-app has a screenshot sent from the phone: the transcript keeps "[Image]"
    expect((await api.get<Msgs>('/api/claude/sessions/s4/messages')).items.map((m) => m.text)).toContain('[Image]');
    await expect(api.get('/api/claude/sessions/zzz')).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(api.get('/api/claude/sessions/-bad/messages')).rejects.toMatchObject({ status: 400 });
  });

  test('messages page from the end; `before` walks back; unknown `before` → 400', async () => {
    const at = '2026-12-18T10:00:00Z';
    const long = Array.from({ length: 7 }, (_, i) => ({ id: `m${i}`, role: 'user' as const, text: `t${i}`, at }));
    const api = createMockClient(createClaudeMocks({ messages: { s1: long } }));
    const last = await api.get<Msgs>('/api/claude/sessions/s1/messages', { query: { limit: 3 } });
    expect(last.items.map((m) => m.id)).toEqual(['m4', 'm5', 'm6']);
    expect(last.nextCursor).toBe('m4');
    const before = await api.get<Msgs>('/api/claude/sessions/s1/messages', { query: { limit: 3, before: 'm4' } });
    expect(before.items.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    const first = await api.get<Msgs>('/api/claude/sessions/s1/messages', { query: { limit: 3, before: 'm1' } });
    expect(first).toEqual({ items: [expect.objectContaining({ id: 'm0' })], nextCursor: null });
    await expect(api.get('/api/claude/sessions/s1/messages', { query: { before: 'nope' } })).rejects.toMatchObject({ code: 'invalid_cursor' });
  });

  test('start and prompt edits publish what the server publishes (started + status, prompts.changed)', async () => {
    const emit = jest.fn();
    jest.useFakeTimers();
    try {
      const api = createMockClient(createClaudeMocks({ emit }));
      const s = await api.post<{ id: string }>('/api/claude/sessions', { cwd: 'D:\\Projects\\invoice-tool', prompt: 'Fix the tests' });
      expect(emit).toHaveBeenCalledWith('claude.session.started', expect.objectContaining({ id: s.id, status: 'running', startedAt: expect.any(String) }));
      expect(emit).toHaveBeenCalledWith('claude.session.status', { id: s.id, status: 'running' });
      const p = await api.post<{ id: string }>('/api/claude/prompts', { title: 'T', text: 'Body' });
      expect(emit).toHaveBeenCalledWith('claude.prompts.changed', { action: 'created', id: p.id });
      await api.put(`/api/claude/prompts/${p.id}`, { title: 'T2' });
      expect(emit).toHaveBeenCalledWith('claude.prompts.changed', { action: 'updated', id: p.id });
      await api.del(`/api/claude/prompts/${p.id}`);
      expect(emit).toHaveBeenCalledWith('claude.prompts.changed', { action: 'deleted', id: p.id });
      await api.post(`/api/claude/sessions/${s.id}/stop`);
      expect(emit).toHaveBeenCalledWith('claude.session.finished', expect.objectContaining({ id: s.id, stopped: true, isError: false }));
    } finally {
      jest.useRealTimers();
    }
  });

  test('send: 202 body, message stored, status running, events emitted; empty text → 400', async () => {
    const emit = jest.fn();
    jest.useFakeTimers();
    try {
      const api = createMockClient(createClaudeMocks({ emit }));
      const r = await api.post<{ sessionId: string; messageId: string; resumed: boolean; status: string }>('/api/claude/sessions/s4/messages', { text: '  Again  ' });
      expect(r).toMatchObject({ sessionId: 's4', resumed: true, status: 'running' });
      const msgs = await api.get<Msgs>('/api/claude/sessions/s4/messages');
      // kept as sent, like the server (normalizeText does not trim) — the echo carries the same text
      expect(msgs.items[msgs.items.length - 1]).toMatchObject({ id: r.messageId, role: 'user', text: '  Again  ' });
      expect(emit).toHaveBeenCalledWith('claude.message', { sessionId: 's4', message: expect.objectContaining({ id: r.messageId, text: '  Again  ' }) });
      expect((await api.get<SessionSummary>('/api/claude/sessions/s4')).lastMessage).toBe('Again');
      expect((await api.get<SessionSummary>('/api/claude/sessions/s4')).status).toBe('running');
      expect(emit).toHaveBeenCalledWith('claude.message', expect.objectContaining({ sessionId: 's4' }));
      expect(emit).toHaveBeenCalledWith('claude.session.status', { id: 's4', status: 'running' });
      // the demo reply arrives a moment later, then the turn ends like on the server: status done + finished
      jest.advanceTimersByTime(2000);
      expect(emit).toHaveBeenCalledWith('claude.session.status', { id: 's4', status: 'done' });
      expect(emit).toHaveBeenCalledWith(
        'claude.session.finished',
        expect.objectContaining({ id: 's4', turnId: expect.any(String), result: expect.any(String), durationMs: expect.any(Number), isError: false }),
      );
      const topics = emit.mock.calls.map((c) => c[0]);
      expect(topics.lastIndexOf('claude.session.finished')).toBeGreaterThan(topics.lastIndexOf('claude.session.status'));
      expect((await api.get<SessionSummary>('/api/claude/sessions/s4')).status).toBe('done');
      await expect(api.post('/api/claude/sessions/s4/messages', { text: '  ' })).rejects.toMatchObject({ status: 400, code: 'invalid_text' });
      // photo-only: like the server, the transcript and the echo read "[Image]" / "[N images]"
      await expect(api.post('/api/claude/sessions/s4/messages', { text: '', attachmentIds: ['00000000-0000-4000-8000-00000000abcd'] })).rejects.toMatchObject({
        status: 400,
        code: 'attachment_not_found',
      });
      const a1 = await api.upload<{ id: string }>('/api/claude/attachments', [{ uri: 'file:///a.heic', name: 'a.heic', type: 'image/heic' }]);
      const a2 = await api.upload<{ id: string }>('/api/claude/attachments', [{ uri: 'file:///b.jpg', name: 'b.jpg', type: 'image/jpeg' }]);
      const photo = await api.post<{ messageId: string }>('/api/claude/sessions/s4/messages', { text: ' ', attachmentIds: [a1.id] });
      const after = await api.get<Msgs>('/api/claude/sessions/s4/messages');
      expect(after.items[after.items.length - 1]).toMatchObject({ id: photo.messageId, text: '[Image]' });
      expect((await api.get<SessionSummary>('/api/claude/sessions/s4')).lastMessage).toBe('[Image]');
      const two = await api.post<{ messageId: string }>('/api/claude/sessions/s4/messages', { attachmentIds: [a1.id, a2.id] });
      expect(emit).toHaveBeenCalledWith('claude.message', { sessionId: 's4', message: expect.objectContaining({ id: two.messageId, text: '[2 images]' }) });
    } finally {
      jest.useRealTimers();
    }
  });

  test('stop: running → stopped; idle → 409 not_running', async () => {
    const api = createMockClient(createClaudeMocks());
    expect(await api.post('/api/claude/sessions/s1/stop')).toEqual({ id: 's1', status: 'stopped' });
    expect((await api.get<SessionSummary>('/api/claude/sessions/s1')).status).toBe('stopped');
    await expect(api.post('/api/claude/sessions/s4/stop')).rejects.toMatchObject({ status: 409, code: 'not_running' });
  });

  test('start: validates like the server, then lists the new session first with its prompt', async () => {
    const prompts = samplePromptsForStart();
    const api = createMockClient(createClaudeMocks({ prompts }));
    await expect(api.post('/api/claude/sessions', { cwd: '', prompt: 'x' })).rejects.toMatchObject({ code: 'invalid_cwd' });
    await expect(api.post('/api/claude/sessions', { cwd: 'relative', prompt: 'x' })).rejects.toMatchObject({ code: 'invalid_cwd' });
    await expect(api.post('/api/claude/sessions', { cwd: 'D:\\missing', prompt: 'x' })).rejects.toMatchObject({ code: 'cwd_not_found' });
    await expect(api.post('/api/claude/sessions', { cwd: 'D:\\Projects\\a', prompt: ' ' })).rejects.toMatchObject({ code: 'invalid_prompt' });
    await expect(api.post('/api/claude/sessions', { cwd: 'D:\\Projects\\a', prompt: 'x', promptId: '00000000-0000-4000-8000-0000000000ff' })).rejects.toMatchObject({ code: 'prompt_not_found' });
    const s = await api.post<SessionSummary & { startedAt: string; promptId?: string }>('/api/claude/sessions', { cwd: 'd:/Projects/api/', prompt: 'Fix it\n', promptId: prompts[0].id });
    expect(s).toMatchObject({ cwd: 'D:\\Projects\\api', project: 'api', title: 'Fix it', status: 'running', promptId: prompts[0].id });
    expect(s.startedAt).toEqual(expect.any(String));
    const list = await api.get<Page<SessionSummary>>('/api/claude/sessions');
    expect(list.items[0].id).toBe(s.id);
    expect((await api.get<Msgs>(`/api/claude/sessions/${s.id}/messages`)).items.map((m) => m.text)).toEqual(['Fix it\n']); // as sent
    expect((await api.get<Prompt>(`/api/claude/prompts/${prompts[0].id}`)).lastUsedAt).toEqual(expect.any(String));
  });

  test('the app instance (claudeMocks) has every chat endpoint', () => {
    for (const key of ['GET /api/claude/sessions/:id', 'GET /api/claude/sessions/:id/messages', 'POST /api/claude/sessions', 'POST /api/claude/sessions/:id/messages', 'POST /api/claude/sessions/:id/stop']) {
      expect(claudeMocks[key]).toEqual(expect.any(Function));
    }
  });
});

describe('approval + attachment mocks', () => {
  test('answering a question: resolution like the server, gone from the list, events + demo reply; again → 404', async () => {
    const emit = jest.fn();
    jest.useFakeTimers();
    try {
      const api = createMockClient(createClaudeMocks({ emit }));
      const [p] = (await api.get<Page<PendingPermission>>('/api/claude/permissions')).items;
      expect(p).toMatchObject({ sessionId: 's2', toolName: 'Bash', toolInput: 'npm test', canAlways: true });
      await expect(api.post(`/api/claude/permissions/${p.id}`, { decision: 'maybe' })).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
      const r = await api.post(`/api/claude/permissions/${p.id}`, { decision: 'allow', always: true });
      expect(r).toMatchObject({ id: p.id, sessionId: 's2', toolName: 'Bash', decision: 'allow', always: true, by: 'phone' });
      expect((await api.get<Page<PendingPermission>>('/api/claude/permissions')).items).toEqual([]);
      expect((await api.get<SessionSummary>('/api/claude/sessions/s2')).status).toBe('running');
      expect(emit).toHaveBeenCalledWith('claude.permission.resolved', expect.objectContaining({ id: p.id, decision: 'allow' }));
      expect(emit).toHaveBeenCalledWith('claude.session.status', { id: 's2', status: 'running' });
      jest.advanceTimersByTime(2000);
      expect(emit).toHaveBeenCalledWith('claude.message', { sessionId: 's2', message: expect.objectContaining({ role: 'tool', text: 'Ran the tests · 48 passed' }) });
      expect(emit).toHaveBeenCalledWith('claude.session.status', { id: 's2', status: 'done' });
      expect(emit).toHaveBeenCalledWith('claude.session.finished', expect.objectContaining({ id: 's2', isError: false }));
      await expect(api.post(`/api/claude/permissions/${p.id}`, { decision: 'deny' })).rejects.toMatchObject({ status: 404, code: 'permission_not_found' });
    } finally {
      jest.useRealTimers();
    }
  });

  test('always is only applied when the question offers it', async () => {
    const [p] = samplePermissions();
    const api = createMockClient(createClaudeMocks({ permissions: [{ ...p, canAlways: false }] }));
    expect(await api.post(`/api/claude/permissions/${p.id}`, { decision: 'allow', always: true })).toMatchObject({ always: false });
  });

  test('attachments: one image per request → { id, expiresAt }; not an image → 415; usable on start', async () => {
    const api = createMockClient(createClaudeMocks());
    const info = await api.upload<{ id: string; expiresAt: string }>('/api/claude/attachments', [{ uri: 'file:///s.png', name: 's.png', type: 'image/png' }]);
    expect(info.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(Date.parse(info.expiresAt)).toBeGreaterThan(Date.now());
    await expect(api.upload('/api/claude/attachments', [{ uri: 'file:///a.pdf', name: 'a.pdf', type: 'application/pdf' }])).rejects.toMatchObject({ status: 415 });
    await expect(api.upload('/api/claude/attachments', [])).rejects.toMatchObject({ status: 400, code: 'no_file' });
    const two = [{ uri: 'file:///a.jpg', name: 'a.jpg', type: 'image/jpeg' }, { uri: 'file:///b.jpg', name: 'b.jpg', type: 'image/jpeg' }];
    await expect(api.upload('/api/claude/attachments', two)).rejects.toMatchObject({ status: 413 });
    await expect(api.post('/api/claude/sessions', { cwd: 'D:\\Projects\\a', prompt: 'look', attachmentIds: ['nope'] })).rejects.toMatchObject({ code: 'attachment_not_found' });
    const tooMany = Array.from({ length: 11 }, () => info.id);
    await expect(api.post('/api/claude/sessions', { cwd: 'D:\\Projects\\a', prompt: 'look', attachmentIds: tooMany })).rejects.toMatchObject({ code: 'too_many_attachments' });
    expect(await api.post('/api/claude/sessions', { cwd: 'D:\\Projects\\a', prompt: 'look', attachmentIds: [info.id] })).toMatchObject({ project: 'a' });
  });
});

function samplePromptsForStart(): Prompt[] {
  const at = '2026-12-01T10:00:00.000Z';
  return [{ id: '00000000-0000-4000-8000-000000000001', title: 'Run tests', text: 'Run the tests', createdAt: at, updatedAt: at }];
}
