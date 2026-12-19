import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from '../errors.ts';
import { FakeOpenCodeClient } from '../live/opencode-fake.ts';
import { OpenCodeError } from '../live/opencode-client.ts';
import { encodeSessionCursor } from './session-index.ts';
import { OpenCodeSessionSource, openCodeMessages } from './opencode-session-source.ts';
import type { LiveSessionState, SessionMessage, SessionOverlay, SessionSummary } from './types.ts';

const T0 = Date.UTC(2026, 0, 1, 10, 0, 0);

function info(id: string, updatedMin: number, opts: { title?: string; dir?: string } = {}) {
  return {
    id,
    projectID: 'proj',
    title: opts.title,
    time: { created: T0, updated: T0 + updatedMin * 60_000 },
    ...(opts.dir ? { location: { directory: opts.dir } } : {}),
  };
}

function overlayOf(live: LiveSessionState[], messages?: (id: string) => SessionMessage[]): SessionOverlay {
  return {
    get: (id) => live.find((s) => s.id === id),
    list: () => live,
    ...(messages ? { messages } : {}),
  };
}

describe('OPENCODE_MSGS: OpenCode raw message conversion', () => {
  const at = new Date(T0).toISOString();

  it('converts user, assistant text, tool and skips reasoning / idle', () => {
    const user = openCodeMessages({ id: 'msg_u', type: 'user', time: { created: T0 }, text: 'hello' }, at);
    assert.deepEqual(user, [{ id: 'msg_u', role: 'user', text: 'hello', at }]);

    const raw = {
      id: 'msg_a',
      type: 'assistant',
      time: { created: T0 + 1000 },
      content: [
        { type: 'reasoning', text: 'thinking hard' },
        { type: 'text', text: 'hi there' },
        { type: 'tool', id: 'call_1', name: 'shell', state: { status: 'completed', input: { command: 'echo hi' } } },
        { type: 'text', text: 'done' },
      ],
    };
    const msgs = openCodeMessages(raw, at);
    assert.deepEqual(msgs, [
      { id: 'msg_a', role: 'assistant', text: 'hi there', at: new Date(T0 + 1000).toISOString() },
      {
        id: 'msg_a#1',
        role: 'tool',
        text: 'shell: echo hi',
        toolName: 'shell',
        toolInput: 'echo hi',
        at: new Date(T0 + 1000).toISOString(),
      },
      { id: 'msg_a#2', role: 'assistant', text: 'done', at: new Date(T0 + 1000).toISOString() },
    ]);

    assert.deepEqual(openCodeMessages({ id: 'msg_idle', type: 'idle', time: { created: T0 } }, at), []);
    assert.deepEqual(
      openCodeMessages({ id: 'msg_reason', type: 'assistant', content: [{ type: 'reasoning', text: 'x' }] }, at),
      [],
    );
  });

  it('converts file-only prompts, failed assistants and compaction boundaries', () => {
    const fileOnly = openCodeMessages(
      { id: 'msg_img', type: 'user', time: { created: T0 }, text: '', files: [{ mime: 'image/png' }, { mime: 'image/png' }] },
      at,
    );
    assert.deepEqual(fileOnly, [{ id: 'msg_img', role: 'user', text: '[2 images]', at }]);

    const failed = openCodeMessages(
      {
        id: 'msg_fail',
        type: 'assistant',
        time: { created: T0 },
        content: [],
        error: { message: 'provider overloaded' },
      },
      at,
    );
    assert.deepEqual(failed, [{ id: 'msg_fail', role: 'system', text: 'provider overloaded', at }]);

    const compact = openCodeMessages({ id: 'msg_c', type: 'compaction', status: 'completed', summary: 'x' }, at);
    assert.deepEqual(compact, [{ id: 'msg_c', role: 'system', text: 'Conversation compacted', at }]);
    assert.deepEqual(openCodeMessages({ id: 'msg_c2', type: 'compaction', status: 'running' }, at), []);
  });
});

describe('OpenCodeSessionSource: list / get / locate', () => {
  it('lists every OpenCode session newest first with active status and project info', async () => {
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session?limit=200&order=desc', {
      data: [
        info('ses_b', 20, { title: 'Second session', dir: 'C:\\work\\beta' }),
        info('ses_a', 10, { title: '', dir: 'C:\\work\\alpha' }),
      ],
      cursor: {},
    });
    fake.on('GET', '/api/session/active', { data: { ses_a: { type: 'running' } } });
    const src = new OpenCodeSessionSource({ client: fake.asClient() });

    const page = await src.list({ limit: 10 });
    assert.deepEqual(page.items.map((s) => s.id), ['ses_b', 'ses_a']);
    assert.equal(page.nextCursor, null);
    assert.deepEqual(page.items[0], {
      id: 'ses_b',
      cwd: 'C:\\work\\beta',
      project: 'beta',
      title: 'Second session',
      lastMessage: '',
      updatedAt: new Date(T0 + 20 * 60_000).toISOString(),
      status: 'idle',
    });
    assert.equal(page.items[1].title, 'New session');
    assert.equal(page.items[1].project, 'alpha');
    assert.equal(page.items[1].status, 'running');

    assert.deepEqual((await src.list({ limit: 10, q: 'ALPHA' })).items.map((s) => s.id), ['ses_a']);
    assert.deepEqual((await src.list({ limit: 10, q: 'second' })).items.map((s) => s.id), ['ses_b']);
    assert.deepEqual((await src.list({ limit: 10, q: 'ses_a' })).items.map((s) => s.id), ['ses_a']);
    assert.deepEqual((await src.list({ limit: 10, q: 'nothing-matches' })).items, []);

    const first = await src.list({ limit: 1 });
    assert.deepEqual(first.items.map((s) => s.id), ['ses_b']);
    assert.ok(first.nextCursor);
    const second = await src.list({ limit: 1, cursor: first.nextCursor as string });
    assert.deepEqual(second.items.map((s) => s.id), ['ses_a']);
    assert.equal(second.nextCursor, null);

    await assert.rejects(
      async () => src.list({ limit: 1, cursor: 'not-a-cursor' }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'invalid_cursor',
    );
  });

  it('keeps a real saved title but replaces the "New session" placeholder with the live title', async () => {
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session?limit=200&order=desc', {
      data: [
        info('ses_new', 10, { title: 'New session', dir: 'C:\\work\\new' }),
        info('ses_saved', 5, { title: 'Real saved title', dir: 'C:\\work\\saved' }),
      ],
      cursor: {},
    });
    fake.on('GET', '/api/session/active', { data: {} });
    fake.on('GET', '/api/session/ses_new', { data: info('ses_new', 10, { title: 'New session', dir: 'C:\\work\\new' }) });
    fake.on('GET', '/api/session/ses_saved', { data: info('ses_saved', 5, { title: 'Real saved title', dir: 'C:\\work\\saved' }) });
    const src = new OpenCodeSessionSource({ client: fake.asClient() });
    src.setOverlay(
      overlayOf([
        {
          id: 'ses_new',
          cwd: 'C:\\work\\new',
          status: 'done',
          updatedAt: new Date(T0 + 20 * 60_000).toISOString(),
          title: 'Fix the title overlay',
        },
        {
          id: 'ses_saved',
          cwd: 'C:\\work\\saved',
          status: 'running',
          updatedAt: new Date(T0 + 30 * 60_000).toISOString(),
          title: 'Prompt preview',
        },
      ]),
    );

    const list = await src.list({ limit: 10 });
    assert.deepEqual(list.items.map((s) => s.id), ['ses_saved', 'ses_new']);
    assert.equal(list.items[0].title, 'Real saved title');
    assert.equal(list.items[1].title, 'Fix the title overlay');
    assert.equal((await src.get('ses_new'))?.title, 'Fix the title overlay');
    assert.equal((await src.get('ses_saved'))?.title, 'Real saved title');
  });

  it('follows OpenCode pagination cursors to collect all sessions', async () => {
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session?limit=200&order=desc', {
      data: [info('ses_1', 30, { title: 'One', dir: 'C:\\w\\one' })],
      cursor: { next: 'oc_next_1' },
    });
    fake.on('GET', '/api/session?limit=200&cursor=oc_next_1', {
      data: [info('ses_2', 10, { title: 'Two', dir: 'C:\\w\\two' })],
    });
    fake.on('GET', '/api/session/active', { data: {} });
    const src = new OpenCodeSessionSource({ client: fake.asClient() });
    const page = await src.list({ limit: 10 });
    assert.deepEqual(page.items.map((s) => s.id), ['ses_1', 'ses_2']);
    assert.deepEqual(
      fake.calls.filter((c) => c.path.startsWith('/api/session?')).map((c) => c.path),
      ['/api/session?limit=200&order=desc', '/api/session?limit=200&cursor=oc_next_1'],
    );
  });

  it('overlays live sessions on the list and on get / locate', async () => {
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session?limit=200&order=desc', {
      data: [info('ses_a', 10, { title: 'Saved title', dir: 'C:\\work\\alpha' })],
      cursor: {},
    });
    fake.on('GET', '/api/session/active', { data: {} });
    fake.on('GET', '/api/session/ses_a', { data: info('ses_a', 10, { title: 'Saved title', dir: 'C:\\work\\alpha' }) });
    fake.on('GET', '/api/session/ses_missing', () => {
      throw new OpenCodeError(404, 'SessionNotFoundError', 'Session not found: ses_missing');
    });
    fake.on('GET', '/api/session/ses_other', { data: info('ses_other', 5, { title: 'Other', dir: 'C:\\work\\other' }) });
    fake.on('GET', '/api/session/active2', { data: {} });
    const src = new OpenCodeSessionSource({ client: fake.asClient() });
    const live: LiveSessionState[] = [
      {
        id: 'ses_a',
        cwd: 'C:\\work\\alpha',
        status: 'waiting_approval',
        updatedAt: new Date(T0 + 99 * 60_000).toISOString(),
        lastMessage: 'please approve',
      },
      {
        id: 'ses_live',
        cwd: 'C:\\work\\live',
        status: 'running',
        updatedAt: new Date(T0 + 50 * 60_000).toISOString(),
        title: 'First prompt',
        lastMessage: 'working on it',
      },
    ];
    src.setOverlay(overlayOf(live));

    const list = await src.list({ limit: 10 });
    assert.deepEqual(list.items.map((s) => s.id), ['ses_a', 'ses_live']);
    assert.equal(list.items[0].title, 'Saved title');
    assert.equal(list.items[0].status, 'waiting_approval');
    assert.equal(list.items[0].lastMessage, 'please approve');
    assert.equal(list.items[0].updatedAt, new Date(T0 + 99 * 60_000).toISOString());
    assert.equal(list.items[1].title, 'First prompt');
    assert.equal(list.items[1].project, 'live');
    assert.equal(list.items[1].status, 'running');

    const saved = await src.get('ses_a');
    assert.equal(saved?.status, 'waiting_approval');
    const liveOnly = await src.get('ses_live');
    assert.equal(liveOnly?.title, 'First prompt');
    assert.equal(await src.get('ses_missing'), null);
    assert.equal(await src.get('bad id!'), null);
    assert.equal(await src.get('ses_other') !== null, true);
    assert.deepEqual(await src.locate('ses_a'), { file: '', cwd: 'C:\\work\\alpha' });
    assert.equal(await src.locate('ses_missing'), null);

    src.setOverlay(null);
    const after = await src.list({ limit: 10 });
    assert.deepEqual(after.items.map((s) => s.id), ['ses_a']);
    assert.equal(after.items[0].status, 'idle');
  });
});

describe('OpenCodeSessionSource: messages', () => {
  const at = (ms: number) => new Date(ms).toISOString();
  const rawUser = { id: 'msg_u', type: 'user', time: { created: T0 }, text: 'hello' };
  const rawAssistant = {
    id: 'msg_a',
    type: 'assistant',
    time: { created: T0 + 1000 },
    content: [
      { type: 'reasoning', text: 'hidden' },
      { type: 'text', text: 'hi!' },
      { type: 'tool', id: 'call_1', name: 'shell', state: { status: 'completed', input: { command: 'dir' } } },
    ],
  };
  const rawIdle = { id: 'msg_idle', type: 'idle', time: { created: T0 + 2000 }, outcome: 'succeeded' };

  function sourceWithMessages(messagesNewestFirst: unknown[]) {
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session/ses_m/message?limit=200&order=desc', { data: messagesNewestFirst });
    return { fake, src: new OpenCodeSessionSource({ client: fake.asClient() }) };
  }

  it('returns normalized messages oldest to newest and paginates from the end', async () => {
    const { src } = sourceWithMessages([rawIdle, rawAssistant, rawUser]);
    const page = await src.messages('ses_m', { limit: 10 });
    assert.ok(page);
    assert.deepEqual(page.items, [
      { id: 'msg_u', role: 'user', text: 'hello', at: at(T0) },
      { id: 'msg_a', role: 'assistant', text: 'hi!', at: at(T0 + 1000) },
      {
        id: 'msg_a#1',
        role: 'tool',
        text: 'shell: dir',
        toolName: 'shell',
        toolInput: 'dir',
        at: at(T0 + 1000),
      },
    ]);
    assert.equal(page.nextCursor, null);

    const newest = await src.messages('ses_m', { limit: 2 });
    assert.deepEqual(newest?.items.map((m) => m.id), ['msg_a', 'msg_a#1']);
    assert.equal(newest?.nextCursor, 'msg_a');

    const older = await src.messages('ses_m', { limit: 10, before: 'msg_a' });
    assert.deepEqual(older?.items.map((m) => m.id), ['msg_u']);
    assert.equal(older?.nextCursor, null);

    await assert.rejects(
      async () => src.messages('ses_m', { limit: 10, before: 'msg_nope' }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'invalid_cursor',
    );
  });

  it('follows OpenCode message page cursors and reverses them into conversation order', async () => {
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session/ses_m/message?limit=200&order=desc', {
      data: [rawIdle],
      cursor: { next: 'mc1' },
    });
    fake.on('GET', '/api/session/ses_m/message?limit=200&cursor=mc1', {
      data: [rawAssistant, rawUser],
    });
    const src = new OpenCodeSessionSource({ client: fake.asClient() });
    const page = await src.messages('ses_m', { limit: 10 });
    assert.deepEqual(page?.items.map((m) => m.id), ['msg_u', 'msg_a', 'msg_a#1']);
    assert.deepEqual(
      fake.calls.map((c) => c.path),
      ['/api/session/ses_m/message?limit=200&order=desc', '/api/session/ses_m/message?limit=200&cursor=mc1'],
    );
  });

  it('merges live overlay messages by id and tolerates a 404 history', async () => {
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session/ses_m/message?limit=200&order=desc', () => {
      throw new OpenCodeError(404, 'SessionNotFoundError', 'Session not found: ses_m');
    });
    const src = new OpenCodeSessionSource({ client: fake.asClient() });
    const liveMsgs: SessionMessage[] = [
      { id: 'msg_a', role: 'assistant', text: 'live copy', at: at(T0 + 1500) },
      { id: 'msg_live', role: 'assistant', text: 'newest live', at: at(T0 + 3000) },
    ];
    src.setOverlay(overlayOf([], () => liveMsgs));
    const page = await src.messages('ses_m', { limit: 10 });
    assert.deepEqual(page?.items.map((m) => `${m.id}:${m.text}`), ['msg_a:live copy', 'msg_live:newest live']);

    // Unknown session + no live overlay -> null.
    src.setOverlay(null);
    assert.equal(await src.messages('ses_missing', { limit: 10 }), null);
    assert.equal(await src.messages('bad id!', { limit: 10 }), null);
  });

  it('returns live-only messages when the session exists only in the overlay', async () => {
    const src = new OpenCodeSessionSource({ client: new FakeOpenCodeClient().asClient() });
    const live: LiveSessionState[] = [
      {
        id: 'ses_live',
        cwd: 'C:\\w\\live',
        status: 'done',
        updatedAt: at(T0 + 5000),
        title: 'Live',
      },
    ];
    const msg: SessionMessage = { id: 'msg_live', role: 'user', text: 'hey', at: at(T0 + 4000) };
    src.setOverlay(overlayOf(live, () => [msg]));
    const page = await src.messages('ses_live', { limit: 10 });
    assert.deepEqual(page, { items: [msg], nextCursor: null });
  });
});

describe('OpenCodeSessionSource: encode/decode cursor helpers match the list contract', () => {
  it('round-trips a summary cursor', async () => {
    const s: SessionSummary = {
      id: 'ses_x',
      cwd: null,
      project: 'x',
      title: 'x',
      lastMessage: '',
      updatedAt: new Date(T0).toISOString(),
      status: 'idle',
    };
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session?limit=200&order=desc', { data: [info('ses_y', 10, { title: 'Y' })], cursor: {} });
    fake.on('GET', '/api/session/active', { data: {} });
    const src = new OpenCodeSessionSource({ client: fake.asClient() });
    // A cursor newer than every item starts at the beginning of the list.
    const page = await src.list({
      limit: 10,
      cursor: encodeSessionCursor({ ...s, updatedAt: new Date(T0 + 3_600_000).toISOString() }),
    });
    assert.deepEqual(page.items, [
      {
        id: 'ses_y',
        cwd: null,
        project: 'OpenCode',
        title: 'Y',
        lastMessage: '',
        updatedAt: new Date(T0 + 10 * 60_000).toISOString(),
        status: 'idle',
      },
    ]);
    assert.equal(page.nextCursor, null);
  });
});
