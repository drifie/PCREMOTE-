import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus, type BusEvent } from '../../../shared/bus.ts';
import { ApiError } from '../errors.ts';
import { fakeSdk, sdk, SID1, SID2, tick, type FakeQuery } from './fake-query.ts';
import {
  CLOSED_KEEP_MESSAGES,
  MAX_LIVE_MESSAGES,
  SESSION_IMAGE_BUDGET_BYTES,
  SessionManager,
  userContent,
  type SessionManagerOptions,
} from './session-manager.ts';
import type { ImageBlock, PermissionBroker, PermissionRequest, PermissionResult, QueryFn } from './types.ts';

/** Wave C additions of the SessionManager: live message buffer, resume, rich input, interrupt. */

const CWD = 'C:\\Users\\me\\proj';
const IMG: ImageBlock = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } };

function setup(query: QueryFn, opts: Partial<SessionManagerOptions> = {}) {
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.subscribe('*', (e) => events.push(e));
  const manager = new SessionManager({ query, bus, startTimeoutMs: 2000, stopTimeoutMs: 200, ...opts });
  const data = <T = Record<string, unknown>>(topic: string) => events.filter((e) => e.topic === topic).map((e) => e.data as T);
  return { bus, events, manager, data };
}

async function expectApiError(p: Promise<unknown>, status: number, code: string): Promise<void> {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof ApiError, String(err));
    assert.equal(err.statusCode, status);
    assert.equal(err.code, code);
    return true;
  });
}

/** A broker that keeps questions open until the test answers / the session cancels them. */
class HoldingBroker implements PermissionBroker {
  open: { req: PermissionRequest; resolve(r: PermissionResult): void }[] = [];
  cancelled: string[] = [];
  decide(req: PermissionRequest): Promise<PermissionResult> {
    return new Promise((resolve) => this.open.push({ req, resolve }));
  }
  cancelSession(sessionId: string): void {
    this.cancelled.push(sessionId);
    for (const o of this.open.splice(0)) if (o.req.sessionId === sessionId) o.resolve({ behavior: 'deny', message: 'Session stopped' });
  }
}

describe('SessionManager · live messages for the chat view', () => {
  it('keeps the messages of the live run (prompt first) for the history merge', async () => {
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    const { manager } = setup(f.query);
    await manager.start({ cwd: CWD, prompt: 'Run the tests' });
    const q = f.queries[0];
    q.emit(sdk.text(SID1, 'Running'), sdk.tool(SID1, 'Bash', { command: 'npm test' }));
    await tick();
    const msgs = manager.messages(SID1);
    assert.deepEqual(
      msgs.map((m) => [m.role, m.text]),
      [
        ['user', 'Run the tests'],
        ['assistant', 'Running'],
        ['tool', 'Bash: npm test'],
      ],
    );
    assert.equal(msgs[0].id, (q.inputs[0] as unknown as { uuid: string }).uuid, 'prompt id = the uuid sent to the SDK');
    assert.deepEqual(manager.messages(SID2), []);
    await manager.stop();
  });

  it('bounds the buffer while live, and keeps only a short tail once the session closed', async () => {
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    const { manager } = setup(f.query);
    await manager.start({ cwd: CWD, prompt: 'go' });
    const q = f.queries[0];
    for (let i = 0; i < MAX_LIVE_MESSAGES + 20; i++) q.emit(sdk.text(SID1, `m${i}`));
    await tick();
    const msgs = manager.messages(SID1);
    assert.equal(msgs.length, MAX_LIVE_MESSAGES);
    assert.equal(msgs.at(-1)?.text, `m${MAX_LIVE_MESSAGES + 19}`);
    q.emit(sdk.success(SID1, 'ok'));
    q.end();
    await tick();
    await tick();
    assert.equal(manager.isLive(SID1), false);
    assert.equal(manager.messages(SID1).length, CLOSED_KEEP_MESSAGES);
  });
});

describe('SessionManager · images', () => {
  it('userContent puts images first, then the text; plain text stays a string', () => {
    assert.equal(userContent('hi'), 'hi');
    assert.deepEqual(userContent('look', [IMG]), [
      { type: 'image', source: IMG.source },
      { type: 'text', text: 'look' },
    ]);
    assert.deepEqual(userContent('', [IMG]), [{ type: 'image', source: IMG.source }]);
  });

  it('start and sendMessage push image blocks to the SDK and publish "[Image]" for an image-only message', async () => {
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    const { manager, data } = setup(f.query);
    await manager.start({ cwd: CWD, prompt: 'what is this?', images: [IMG] });
    const q = f.queries[0];
    await q.waitForInputs(1);
    const content = q.inputs[0].message.content as { type: string }[];
    assert.deepEqual(content.map((b) => b.type), ['image', 'text']);

    const r = await manager.sendMessage(SID1, { text: '', images: [IMG, IMG] });
    assert.ok(r);
    assert.equal(r.resumed, false);
    assert.equal(r.sessionId, SID1);
    await q.waitForInputs(2);
    assert.deepEqual((q.inputs[1].message.content as { type: string }[]).map((b) => b.type), ['image', 'image']);
    const last = data<{ message: { id: string; text: string } }>('claude.message').at(-1);
    assert.equal(last?.message.text, '[2 images]');
    assert.equal(last?.message.id, r.messageId);
    await manager.stop();
  });

  it('refuses images past the session budget (all earlier images ride along in every request)', async () => {
    const big = (bytes: number): ImageBlock => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'A'.repeat(bytes) } });
    const third = Math.floor(SESSION_IMAGE_BUDGET_BYTES / 3);
    const f = fakeSdk((q, i) => q.emit(sdk.init(i === 0 ? SID1 : SID2)));
    const { manager } = setup(f.query);
    await manager.start({ cwd: CWD, prompt: 'look', images: [big(third)] });
    assert.ok(await manager.sendMessage(SID1, { text: 'and', images: [big(third)] }));
    await expectApiError(manager.sendMessage(SID1, { text: 'more', images: [big(third), big(third)] }), 400, 'attachments_too_large');
    assert.equal(manager.send(SID1, 'text still works'), true);
    await f.queries[0].waitForInputs(3);
    assert.equal(f.queries[0].inputs.length, 3, 'the refused message was not queued');

    // The budget survives a stop + resume (same conversation)…
    f.queries[0].emit(sdk.success(SID1, 'ok'));
    await tick();
    await manager.interrupt(SID1); // turn over → closed
    await tick();
    await expectApiError(
      manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'x', images: [big(third), big(third)] } }),
      400,
      'attachments_too_large',
    );
    assert.equal(f.queries.length, 1, 'nothing was started for the refused resume');

    // …and a compaction (the old images are gone from the conversation) frees it again.
    await manager.start({ cwd: CWD, prompt: 'p', images: [big(third), big(third)] });
    await expectApiError(manager.sendMessage(SID2, { text: '', images: [big(third), big(third)] }), 400, 'attachments_too_large');
    f.queries[1].emit(sdk.compact(SID2));
    await tick();
    assert.ok(await manager.sendMessage(SID2, { text: '', images: [big(third), big(third)] }));
    await manager.stop();
  });
});

describe('SessionManager · resume', () => {
  it('a session that is not live is resumed with the SDK `resume` option in the given folder', async () => {
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    const { manager, data } = setup(f.query);
    const r = await manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'continue please' }, title: 'Old title' });
    assert.equal(r.sessionId, SID1);
    assert.equal(r.resumed, true);
    assert.equal(r.status, 'running');
    const q = f.queries[0];
    assert.equal(q.options.resume, SID1);
    assert.equal(q.options.cwd, CWD);
    assert.deepEqual(q.options.settingSources, ['user', 'project', 'local']);
    await q.waitForInputs(1);
    assert.equal(q.inputs[0].message.content, 'continue please');
    assert.equal(manager.get(SID1)?.title, 'Old title', 'keeps the saved title');
    const msg = data<{ sessionId: string; message: { id: string; text: string } }>('claude.message');
    assert.equal(msg.length, 1);
    assert.equal(msg[0].message.id, r.messageId);
    assert.equal(msg[0].sessionId, SID1);
    assert.equal(manager.isLive(SID1), true);
    await manager.stop();
  });

  it('a live session gets the message pushed instead (no second query)', async () => {
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    const { manager } = setup(f.query);
    await manager.start({ cwd: CWD, prompt: 'first' });
    const r = await manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'second' } });
    assert.equal(r.resumed, false);
    assert.equal(f.queries.length, 1);
    await f.queries[0].waitForInputs(2);
    await manager.stop();
  });

  it('a second message while the resume is still starting joins it (one Claude process)', async () => {
    const f = fakeSdk();
    const { manager } = setup(f.query);
    const p1 = manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'one' } });
    const q = await f.nth(0);
    let answered = false;
    const p2 = manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'two' } }).finally(() => (answered = true));
    await tick();
    assert.equal(answered, false, 'the joined message is answered only once the resume is up');
    q.emit(sdk.init(SID1));
    const r2 = await p2;
    assert.equal(r2.resumed, true);
    assert.equal(r2.sessionId, SID1);
    const r1 = await p1;
    assert.equal(r1.sessionId, SID1);
    assert.equal(f.queries.length, 1);
    await q.waitForInputs(2);
    assert.deepEqual(q.inputs.map((m) => m.message.content), ['one', 'two']);
    assert.deepEqual(manager.messages(SID1).map((m) => m.text), ['one', 'two']);
    await manager.stop();
  });

  it('a message that joined a resume gets that resume\'s error too (never a silent 202)', async () => {
    const f = fakeSdk();
    const { manager, data } = setup(f.query);
    const e1 = expectApiError(manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'one' } }), 502, 'start_failed');
    const q = await f.nth(0);
    const e2 = expectApiError(manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'two' } }), 502, 'start_failed');
    q.emit(sdk.error(SID1, 'error_during_execution', ['No conversation found with session ID']));
    await e1;
    await e2;
    assert.equal(f.queries.length, 1);
    assert.equal(data('claude.message').length, 0);

    // Same for a resume that never starts in time.
    const g = fakeSdk();
    const m2 = setup(g.query, { startTimeoutMs: 30 }).manager;
    const t1 = expectApiError(m2.sendOrResume({ id: SID2, cwd: CWD, message: { text: 'one' } }), 504, 'start_timeout');
    await g.nth(0);
    const t2 = expectApiError(m2.sendMessage(SID2, { text: 'two' }), 504, 'start_timeout');
    await t1;
    await t2;
    assert.equal(m2.liveCount, 0);
  });

  it('stop while a resume is still starting: stopped right away, its turn is interrupted once Claude is up', async () => {
    const f = fakeSdk();
    const { manager, data } = setup(f.query);
    const p1 = manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'long job' } });
    const q = await f.nth(0);
    assert.equal(await manager.interrupt(SID1), 'stopped');
    assert.equal(await manager.interrupt(SID2), null);
    q.emit(sdk.init(SID1));
    const r1 = await p1;
    assert.equal(r1.status, 'stopped');
    assert.equal(q.interrupted, true);
    assert.equal(manager.get(SID1)?.status, 'stopped');
    assert.deepEqual(manager.messages(SID1).map((m) => m.text), ['long job'], 'the message is kept');
    assert.deepEqual(data('claude.session.status').at(-1), { id: SID1, status: 'stopped' });
    // Like any stop: the interrupted turn ends as "Stopped", and the session takes the next message.
    q.emit(sdk.error(SID1, 'error_during_execution', ['Request was aborted']));
    await tick();
    assert.equal(data<Record<string, unknown>>('claude.session.finished').at(-1)?.stopped, true);
    assert.equal(manager.send(SID1, 'next'), true);
    assert.equal(manager.get(SID1)?.status, 'running');
    await manager.stop();
  });

  it('resuming a stopped (closed) run takes the id over and keeps the messages the phone saw', async () => {
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    const { manager } = setup(f.query);
    await manager.start({ cwd: CWD, prompt: 'first prompt' });
    f.queries[0].emit(sdk.text(SID1, 'answer one'), sdk.success(SID1, 'answer one'));
    await tick();
    assert.equal(await manager.interrupt(SID1), 'stopped'); // turn over → closes the process
    assert.equal(manager.isLive(SID1), false);
    const r = await manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'again' } });
    assert.equal(r.resumed, true);
    assert.equal(f.queries.length, 2);
    assert.equal(f.queries[1].options.resume, SID1);
    assert.deepEqual(manager.messages(SID1).map((m) => m.text), ['first prompt', 'answer one', 'again']);
    assert.equal(manager.get(SID1)?.title, 'first prompt');
    await manager.stop();
  });

  it('a resume that Claude refuses fails with its reason and leaves nothing live', async () => {
    const f = fakeSdk((q) => q.emit(sdk.error(SID1, 'error_during_execution', ['No conversation found with session ID'])));
    const { manager } = setup(f.query);
    await expectApiError(manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'x' } }), 502, 'start_failed');
    assert.equal(manager.liveCount, 0);
    assert.equal(f.queries[0].closed, true);
    // The next attempt is a fresh resume, not a push into the failed one.
    await expectApiError(manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'y' } }), 502, 'start_failed');
    assert.equal(f.queries.length, 2);
  });

  it('resumes count against the live limit', async () => {
    const f = fakeSdk((q, i) => q.emit(sdk.init([SID1, SID2][i] ?? SID1)));
    const { manager } = setup(f.query, { maxLive: 1 });
    await manager.start({ cwd: CWD, prompt: 'busy' });
    await expectApiError(manager.sendOrResume({ id: SID2, cwd: CWD, message: { text: 'x' } }), 409, 'too_many_sessions');
    assert.equal(f.queries.length, 1);
    await manager.stop();
  });

  it('refuses after shutdown', async () => {
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    const { manager } = setup(f.query);
    await manager.stop();
    await expectApiError(manager.sendOrResume({ id: SID1, cwd: CWD, message: { text: 'x' } }), 503, 'shutting_down');
    assert.equal(f.queries.length, 0);
  });
});

describe('SessionManager · interrupt (stop button)', () => {
  async function running(broker?: PermissionBroker) {
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    const ctx = setup(f.query, broker ? { broker } : {});
    await ctx.manager.start({ cwd: CWD, prompt: 'long task' });
    return { ...ctx, f, q: f.queries[0] as FakeQuery };
  }

  it('interrupts the running turn: status stopped, session stays live for the next message', async () => {
    const { manager, q, data } = await running();
    q.emit(sdk.text(SID1, 'working…'));
    await tick();
    assert.equal(await manager.interrupt(SID1), 'stopped');
    assert.equal(q.interrupted, true);
    assert.equal(q.closed, false);
    assert.equal(manager.get(SID1)?.status, 'stopped');
    assert.deepEqual(data('claude.session.status').at(-1), { id: SID1, status: 'stopped' });

    // The SDK ends the interrupted turn with an error result: no error status / message for it.
    q.emit(sdk.text(SID1, 'partial'), sdk.error(SID1, 'error_during_execution', ['Request was aborted']));
    await tick();
    assert.equal(manager.get(SID1)?.status, 'stopped');
    assert.ok(!data<{ message: { role: string } }>('claude.message').some((m) => m.message.role === 'system'));
    const fin = data<Record<string, unknown>>('claude.session.finished');
    assert.equal(fin.length, 1);
    assert.equal(fin[0].stopped, true);
    assert.equal(fin[0].isError, false);
    assert.equal(fin[0].result, 'Stopped');

    // Next message continues in the same process, and its result counts normally.
    assert.equal(manager.send(SID1, 'try something else'), true);
    assert.equal(manager.get(SID1)?.status, 'running');
    q.emit(sdk.success(SID1, 'done now'));
    await tick();
    assert.equal(manager.get(SID1)?.status, 'done');
    assert.equal(data<Record<string, unknown>>('claude.session.finished')[1].stopped, undefined);
    await manager.stop();
  });

  it('denies the open approval questions of the session and new ones of the stopped turn', async () => {
    const broker = new HoldingBroker();
    const { manager, q } = await running(broker);
    const ask = q.askPermission('Bash', { command: 'rm -rf build' });
    await tick();
    assert.equal(manager.get(SID1)?.status, 'waiting_approval');
    await manager.interrupt(SID1);
    assert.deepEqual(await ask, { behavior: 'deny', message: 'Session stopped' });
    assert.deepEqual(broker.cancelled, [SID1]);
    assert.equal(manager.get(SID1)?.status, 'stopped', 'the deny does not flip it back to running');
    // A late question from the interrupted turn is denied without asking the phone.
    assert.deepEqual(await q.askPermission('Write', { file_path: 'x' }), { behavior: 'deny', message: 'Session stopped' });
    assert.equal(broker.open.length, 0);
    await manager.stop();
  });

  it('closes the session when the interrupt fails or hangs', async () => {
    const f = fakeSdk((q) => {
      q.emit(sdk.init(SID1));
      q.interrupt = () => new Promise(() => undefined); // never answers
    });
    const { manager } = setup(f.query, { stopTimeoutMs: 30 });
    await manager.start({ cwd: CWD, prompt: 'x' });
    assert.equal(await manager.interrupt(SID1), 'stopped');
    await tick();
    assert.equal(f.queries[0].closed, true);
    assert.equal(manager.isLive(SID1), false);
    assert.equal(manager.get(SID1)?.status, 'stopped');

    const g = fakeSdk((q) => {
      q.emit(sdk.init(SID2));
      q.interrupt = () => Promise.reject(new Error('boom'));
    });
    const m2 = setup(g.query).manager;
    await m2.start({ cwd: CWD, prompt: 'x' });
    assert.equal(await m2.interrupt(SID2), 'stopped');
    assert.equal(g.queries[0].closed, true);
    await manager.stop();
    await m2.stop();
  });

  it('a session whose turn is over is closed (frees its slot) and marked stopped', async () => {
    const { manager, q } = await running();
    q.emit(sdk.success(SID1, 'ok'));
    await tick();
    assert.equal(manager.get(SID1)?.status, 'done');
    assert.equal(await manager.interrupt(SID1), 'stopped');
    assert.equal(q.interrupted, false);
    assert.equal(q.closed, true);
    await tick();
    assert.equal(manager.isLive(SID1), false);
    assert.equal(manager.get(SID1)?.status, 'stopped');
    assert.equal(manager.liveCount, 0);
  });

  it('returns null for unknown or closed sessions; a second stop of a stopped session closes it', async () => {
    const { manager, q } = await running();
    assert.equal(await manager.interrupt(SID2), null);
    await manager.interrupt(SID1);
    assert.equal(manager.isLive(SID1), true);
    assert.equal(await manager.interrupt(SID1), 'stopped');
    assert.equal(q.closed, true);
    await tick();
    assert.equal(await manager.interrupt(SID1), null);
  });

  it('closing a session (shutdown) cancels its approval questions too', async () => {
    const broker = new HoldingBroker();
    const { manager, q } = await running(broker);
    const ask = q.askPermission('Bash', { command: 'ls' });
    await tick();
    await manager.stop();
    assert.deepEqual(await ask, { behavior: 'deny', message: 'Session stopped' });
    assert.deepEqual(broker.cancelled, [SID1]);
  });
});
