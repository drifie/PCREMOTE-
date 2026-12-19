import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { makeTestApp, type TestContext } from '../../../shared/testing.ts';
import { fakeConverter, fakePng, multipart } from '../attachments/test-helpers.ts';
import { createClaudeModule, type ClaudeModuleOptions, type ClaudeServices } from '../index.ts';
import { fakeSdk, sdk, SID1, tick, type FakeSdk } from '../live/fake-query.ts';
import { ID1, ID2, makeProjectsDir, rec, type FakeProjects } from '../sessions/test-fixtures.ts';

let p: FakeProjects;
let f: FakeSdk;
let t: TestContext & { app: FastifyInstance };
let services: ClaudeServices;
let ids: string[];

async function boot(opts: ClaudeModuleOptions = {}) {
  t = await makeTestApp(
    createClaudeModule({
      query: f.query,
      imageConverter: fakeConverter(),
      sessionIndex: { minRescanMs: 0 },
      liveSessions: { startTimeoutMs: 1000, stopTimeoutMs: 100 },
      onReady: (s) => (services = s),
      ...opts,
    }),
    { claudeProjectsDir: p.dir },
  );
}

beforeEach(async () => {
  p = await makeProjectsDir();
  ids = [SID1, ID1];
  f = fakeSdk((q, i) => q.emit(sdk.init(ids[i] ?? `cccccccc-cccc-4ccc-8ccc-${i.toString().padStart(12, '0')}`)));
  await boot();
});
afterEach(async () => {
  await t.cleanup();
  await p.cleanup();
});

const start = (prompt = 'Run the tests') => t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: { cwd: p.dir, prompt } });
const send = (id: string, body: unknown) => t.app.inject({ method: 'POST', url: `/api/claude/sessions/${id}/messages`, payload: body as object });
const stop = (id: string) => t.app.inject({ method: 'POST', url: `/api/claude/sessions/${id}/stop` });
const messages = (id: string, qs = '') => t.app.inject({ method: 'GET', url: `/api/claude/sessions/${id}/messages${qs}` });

/** A saved session whose transcript says it ran in `cwd`. */
async function saved(id: string, cwd: string, records = [rec.prompt('old prompt', '2026-01-01T00:00:00.000Z'), rec.text('old answer', '2026-01-01T00:00:05.000Z')]) {
  return p.write('C--work', id, records.map((r) => ({ ...r, cwd, sessionId: id })));
}

describe('POST /api/claude/sessions/:id/messages', () => {
  it('pushes a reply into a live session (202) and publishes it', async () => {
    await start();
    const res = await send(SID1, { text: 'and then deploy' });
    assert.equal(res.statusCode, 202, res.body);
    const body = res.json();
    assert.equal(body.sessionId, SID1);
    assert.equal(body.resumed, false);
    assert.equal(body.status, 'running');
    assert.match(body.messageId, /^[0-9a-f-]{36}$/);
    const q = f.queries[0];
    await q.waitForInputs(2);
    assert.equal(q.inputs[1].message.content, 'and then deploy');
    assert.equal(f.queries.length, 1);
    const ev = t.events.filter((e) => e.topic === 'claude.message').at(-1)?.data as { message: { id: string; text: string } };
    assert.equal(ev.message.id, body.messageId);
    assert.equal(ev.message.text, 'and then deploy');
  });

  it('resumes a saved session in its original folder with the SDK `resume` option', async () => {
    ids = [ID1];
    await saved(ID1, p.dir);
    const res = await send(ID1, { text: 'continue' });
    assert.equal(res.statusCode, 202, res.body);
    assert.equal(res.json().resumed, true);
    assert.equal(res.json().sessionId, ID1);
    const q = f.queries[0];
    assert.equal(q.options.resume, ID1);
    assert.equal(q.options.cwd?.toLowerCase(), p.dir.toLowerCase());
    assert.deepEqual(q.options.settingSources, ['user', 'project', 'local']);
    assert.equal(typeof q.options.canUseTool, 'function');
    const one = (await t.app.inject({ method: 'GET', url: `/api/claude/sessions/${ID1}` })).json();
    assert.equal(one.status, 'running');
    assert.equal(one.title, 'old prompt');
  });

  it('a stopped live session (closed) is resumed again on the next message', async () => {
    ids = [SID1, SID1];
    await start();
    f.queries[0].emit(sdk.success(SID1, 'ok'));
    await tick();
    assert.equal((await stop(SID1)).json().status, 'stopped'); // turn over → closed
    await tick();
    const res = await send(SID1, { text: 'more' });
    assert.equal(res.statusCode, 202, res.body);
    assert.equal(res.json().resumed, true);
    assert.equal(f.queries[1].options.resume, SID1);
    assert.equal(f.queries[1].options.cwd?.toLowerCase(), p.dir.toLowerCase());
  });

  it('404 for an unknown session — nothing is started', async () => {
    const res = await send(ID2, { text: 'hello?' });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error.code, 'not_found');
    assert.equal(f.queries.length, 0);
  });

  it('400 when the session\'s folder no longer exists; 409 when it is unknown', async () => {
    await saved(ID1, 'C:\\definitely-missing-pcr-folder\\proj');
    const res = await send(ID1, { text: 'x' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error.code, 'cwd_not_found');

    await p.write('C--other', ID2, [{ ...rec.prompt('no cwd', '2026-01-01T00:00:00.000Z'), cwd: undefined, sessionId: ID2 }]);
    const res2 = await send(ID2, { text: 'x' });
    assert.equal(res2.statusCode, 409, res2.body);
    assert.equal(res2.json().error.code, 'cwd_unknown');
    assert.equal(f.queries.length, 0);
  });

  it('validates the body and the id', async () => {
    await start();
    for (const body of [{}, { text: '' }, { text: '   ' }, { attachmentIds: [] }]) {
      const res = await send(SID1, body);
      assert.equal(res.statusCode, 400, JSON.stringify(body));
    }
    assert.equal((await send(SID1, { text: 'x'.repeat(50_001) })).statusCode, 400);
    assert.equal((await send(SID1, { text: 'x', attachmentIds: ['../../secret'] })).statusCode, 400);
    assert.equal((await send(SID1, { text: 'x', attachmentIds: Array(11).fill('00000000-0000-4000-8000-000000000000') })).statusCode, 400);
    assert.equal((await send('..%2F..%2Fetc', { text: 'x' })).statusCode, 400);
    await f.queries[0].waitForInputs(1);
    assert.equal(f.queries[0].inputs.length, 1, 'nothing invalid was pushed');
  });

  it('attachments become image blocks (image-only messages are allowed)', async () => {
    await start();
    const { payload, headers } = multipart([{ name: 'file', filename: 'a.png', contentType: 'image/png', data: fakePng() }]);
    const up = await t.app.inject({ method: 'POST', url: '/api/claude/attachments', payload, headers });
    assert.equal(up.statusCode, 201);
    const id = up.json().id;

    const res = await send(SID1, { text: 'what is this?', attachmentIds: [id] });
    assert.equal(res.statusCode, 202, res.body);
    const res2 = await send(SID1, { attachmentIds: [id] });
    assert.equal(res2.statusCode, 202, res2.body);
    const q = f.queries[0];
    await q.waitForInputs(3);
    const c1 = q.inputs[1].message.content as { type: string; source?: { media_type: string; data: string } }[];
    assert.deepEqual(c1.map((b) => b.type), ['image', 'text']);
    assert.equal(c1[0].source?.media_type, 'image/jpeg');
    assert.ok((c1[0].source?.data.length ?? 0) > 0);
    assert.deepEqual((q.inputs[2].message.content as { type: string }[]).map((b) => b.type), ['image']);
  });

  it('an unknown attachment id is rejected and nothing is sent', async () => {
    await start();
    const res = await send(SID1, { text: 'look', attachmentIds: ['00000000-0000-4000-8000-000000000000'] });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error.code, 'attachment_not_found');
    await tick();
    assert.equal(f.queries[0].inputs.length, 1);
  });

  it('POST /sessions accepts attachmentIds for the first prompt too', async () => {
    const { payload, headers } = multipart([{ name: 'file', filename: 'a.png', contentType: 'image/png', data: fakePng() }]);
    const id = (await t.app.inject({ method: 'POST', url: '/api/claude/attachments', payload, headers })).json().id;
    const res = await t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: { cwd: p.dir, prompt: 'see image', attachmentIds: [id] } });
    assert.equal(res.statusCode, 201, res.body);
    const q = f.queries[0];
    await q.waitForInputs(1);
    assert.deepEqual((q.inputs[0].message.content as { type: string }[]).map((b) => b.type), ['image', 'text']);

    const bad = await t.app.inject({
      method: 'POST',
      url: '/api/claude/sessions',
      payload: { cwd: p.dir, prompt: 'x', attachmentIds: ['00000000-0000-4000-8000-000000000000'] },
    });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, 'attachment_not_found');
    assert.equal(f.queries.length, 1, 'no session started for a bad attachment');
  });
});

describe('GET /api/claude/sessions/:id/messages (history + live)', () => {
  it('a brand-new live session without a transcript shows its live messages', async () => {
    await start('hello there');
    f.queries[0].emit(sdk.text(SID1, 'Hi!'));
    await tick();
    const res = await messages(SID1);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().items.map((m: { role: string; text: string }) => [m.role, m.text]), [
      ['user', 'hello there'],
      ['assistant', 'Hi!'],
    ]);
  });

  it('a resumed session shows history first, then the live messages, without duplicates once the transcript catches up', async () => {
    ids = [ID1];
    const file = await saved(ID1, p.dir);
    const r = (await send(ID1, { text: 'new question' })).json();
    const reply = sdk.text(ID1, 'new answer');
    f.queries[0].emit(reply);
    await tick();
    let items = (await messages(ID1)).json().items as { id: string; text: string }[];
    assert.deepEqual(items.map((m) => m.text), ['old prompt', 'old answer', 'new question', 'new answer']);
    assert.equal(items[2].id, r.messageId);

    // Claude Code writes the same messages (same uuids) to the transcript.
    const replyUuid = (reply as unknown as { uuid: string }).uuid;
    await appendFile(
      file,
      [
        JSON.stringify({ ...rec.prompt('new question', '2026-01-02T00:00:00.000Z'), uuid: r.messageId, cwd: p.dir, sessionId: ID1 }),
        JSON.stringify({ ...rec.text('new answer', '2026-01-02T00:00:01.000Z'), uuid: replyUuid, cwd: p.dir, sessionId: ID1 }),
      ].join('\n') + '\n',
    );
    items = (await messages(ID1)).json().items;
    assert.deepEqual(items.map((m) => m.text), ['old prompt', 'old answer', 'new question', 'new answer']);
  });

  it('the error of a failed turn stays between that turn and the next, also once the transcript has both turns', async () => {
    ids = [ID1];
    const file = await saved(ID1, p.dir);
    const uuidOf = (m: unknown) => (m as { uuid: string }).uuid;
    const q1 = (await send(ID1, { text: 'q1' })).json();
    const a1 = sdk.text(ID1, 'a1');
    f.queries[0].emit(a1, sdk.error(ID1, 'error_during_execution', ['API overloaded']));
    await tick();
    const q2 = (await send(ID1, { text: 'q2' })).json();
    assert.equal(f.queries.length, 1, 'the second turn runs in the same live session');
    const a2 = sdk.text(ID1, 'a2');
    f.queries[0].emit(a2);
    await tick();
    const expected = ['old prompt', 'old answer', 'q1', 'a1', 'API overloaded', 'q2', 'a2'];
    assert.deepEqual(((await messages(ID1)).json().items as { text: string }[]).map((m) => m.text), expected);

    // Claude Code writes both turns (same uuids) — but never the failed turn's error.
    const line = (r: Record<string, unknown>, uuid: string) => JSON.stringify({ ...r, uuid, cwd: p.dir, sessionId: ID1 });
    await appendFile(
      file,
      [
        line(rec.prompt('q1', '2026-01-02T00:00:00.000Z'), q1.messageId),
        line(rec.text('a1', '2026-01-02T00:00:01.000Z'), uuidOf(a1)),
        line(rec.prompt('q2', '2026-01-02T00:00:02.000Z'), q2.messageId),
        line(rec.text('a2', '2026-01-02T00:00:03.000Z'), uuidOf(a2)),
      ].join('\n') + '\n',
    );
    const items = (await messages(ID1)).json().items as { id: string; role: string; text: string }[];
    assert.deepEqual(items.map((m) => m.text), expected);
    assert.equal(items[4].role, 'system');
    // `before` pagination walks the same order.
    const older = (await messages(ID1, `?limit=3&before=${encodeURIComponent(items[5].id)}`)).json();
    assert.deepEqual(older.items.map((m: { text: string }) => m.text), ['q1', 'a1', 'API overloaded']);
  });

  it('paginates the merged list from the end', async () => {
    ids = [ID1];
    await saved(ID1, p.dir);
    await send(ID1, { text: 'q2' });
    f.queries[0].emit(sdk.text(ID1, 'a2'));
    await tick();
    const page1 = (await messages(ID1, '?limit=2')).json();
    assert.deepEqual(page1.items.map((m: { text: string }) => m.text), ['q2', 'a2']);
    assert.ok(page1.nextCursor);
    const page2 = (await messages(ID1, `?limit=2&before=${encodeURIComponent(page1.nextCursor)}`)).json();
    assert.deepEqual(page2.items.map((m: { text: string }) => m.text), ['old prompt', 'old answer']);
    assert.equal(page2.nextCursor, null);
  });

  it('404 for an unknown session', async () => {
    assert.equal((await messages(ID2)).statusCode, 404);
  });
});

describe('POST /api/claude/sessions/:id/stop', () => {
  it('interrupts a running session: 200 { status: stopped }, still live for the next message', async () => {
    await start();
    const res = await stop(SID1);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { id: SID1, status: 'stopped' });
    assert.equal(f.queries[0].interrupted, true);
    assert.equal(services.live.isLive(SID1), true);
    assert.ok(t.events.some((e) => e.topic === 'claude.session.status' && (e.data as { status: string }).status === 'stopped'));
    const again = await send(SID1, { text: 'go on' });
    assert.equal(again.json().resumed, false);
  });

  it('denies the approval the session was waiting for', async () => {
    await start();
    const ask = f.queries[0].askPermission('Bash', { command: 'rm -rf dist' });
    await tick();
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/claude/permissions' })).json().items.length, 1);
    await stop(SID1);
    assert.equal((await ask)?.behavior, 'deny');
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/claude/permissions' })).json().items.length, 0);
  });

  it('stop while a resume is still starting: 200 stopped, and the turn is interrupted once Claude is up', async () => {
    await t.cleanup();
    f = fakeSdk(); // init comes only when the test sends it
    await boot();
    await saved(ID1, p.dir);
    const sending = send(ID1, { text: 'long job' });
    const q = await f.nth(0);
    const res = await stop(ID1);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { id: ID1, status: 'stopped' });
    q.emit(sdk.init(ID1));
    const sent = await sending;
    assert.equal(sent.statusCode, 202, sent.body);
    assert.equal(sent.json().status, 'stopped');
    assert.equal(q.interrupted, true);
    assert.equal(services.live.get(ID1)?.status, 'stopped');
  });

  it('a message that joined a failing resume gets the error too', async () => {
    await t.cleanup();
    f = fakeSdk();
    await boot();
    await saved(ID1, p.dir);
    const first = send(ID1, { text: 'one' });
    const q = await f.nth(0);
    const second = send(ID1, { text: 'two' });
    await q.waitForInputs(2); // joined the pending resume
    q.emit(sdk.error(ID1, 'error_during_execution', ['No conversation found with session ID']));
    for (const res of [await first, await second]) {
      assert.equal(res.statusCode, 502, res.body);
      assert.equal(res.json().error.code, 'start_failed');
    }
    assert.equal(f.queries.length, 1);
  });

  it('409 not_running for a saved session that is not live; 404 for an unknown one', async () => {
    await saved(ID1, p.dir);
    const res = await stop(ID1);
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error.code, 'not_running');
    const res2 = await stop(ID2);
    assert.equal(res2.statusCode, 404);
    assert.equal(f.queries.length, 0);
  });
});
