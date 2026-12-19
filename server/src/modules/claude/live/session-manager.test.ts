import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus, type BusEvent } from '../../../shared/bus.ts';
import { ApiError } from '../errors.ts';
import { fakeSdk, sdk, SID1, SID2, tick } from './fake-query.ts';
import { NOT_READY_MESSAGE } from './permission-broker.ts';
import { SessionManager, type SessionManagerOptions } from './session-manager.ts';
import type { PermissionBroker, QueryFn, QueryHandle, SDKMessage } from './types.ts';

const CWD = 'C:\\Users\\me\\proj';
const sid = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;

function setup(query: QueryFn, opts: Partial<SessionManagerOptions> = {}) {
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.subscribe('*', (e) => events.push(e));
  const manager = new SessionManager({ query, bus, startTimeoutMs: 2000, stopTimeoutMs: 500, ...opts });
  const topics = (prefix = '') => events.filter((e) => e.topic.startsWith(prefix)).map((e) => e.topic);
  const data = <T = Record<string, unknown>>(topic: string) => events.filter((e) => e.topic === topic).map((e) => e.data as T);
  return { bus, events, manager, topics, data };
}

/** A fake SDK whose n-th session gets id sid(n+1) (or `ids[n]`) right away. */
function autoInit(ids?: string[]) {
  return fakeSdk((q, i) => q.emit(sdk.init(ids?.[i] ?? sid(i + 1))));
}

async function expectApiError(p: Promise<unknown>, status: number, code: string): Promise<ApiError> {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof ApiError, String(err));
    assert.equal(err.statusCode, status);
    assert.equal(err.code, code);
    return err;
  }
  assert.fail(`expected ${code}`);
}

describe('SessionManager.start', () => {
  it('starts a streaming-input query with the owner\'s Claude Code settings and returns the SDK session id', async () => {
    const f = autoInit([SID1]);
    const { manager, topics, data } = setup(f.query);
    const started = await manager.start({ cwd: CWD, prompt: 'Fix the failing test\nplease' });

    assert.equal(started.id, SID1);
    assert.equal(started.cwd, CWD);
    assert.equal(started.project, 'proj');
    assert.equal(started.title, 'Fix the failing test please');
    assert.equal(started.status, 'running');
    assert.equal(typeof started.startedAt, 'string');

    const q = f.queries[0];
    assert.equal(q.options.cwd, CWD);
    assert.deepEqual(q.options.settingSources, ['user', 'project', 'local']);
    assert.deepEqual(q.options.systemPrompt, { type: 'preset', preset: 'claude_code' });
    assert.ok(q.options.abortController instanceof AbortController);
    assert.equal(typeof q.options.canUseTool, 'function');
    assert.equal(q.options.permissionMode, undefined, 'permissions come from the owner\'s settings');
    assert.equal((q.options as Record<string, unknown>).allowDangerouslySkipPermissions, undefined);

    // The prompt is the first streaming-input message, with a uuid.
    await q.waitForInputs(1);
    assert.equal(q.inputs[0].type, 'user');
    assert.deepEqual(q.inputs[0].message, { role: 'user', content: 'Fix the failing test\nplease' });
    assert.match(String(q.inputs[0].uuid), /^[0-9a-f-]{36}$/);
    assert.equal(q.inputEnded, false, 'input stays open for later replies');

    assert.deepEqual(topics('claude.'), ['claude.session.started', 'claude.session.status', 'claude.message']);
    assert.equal(data('claude.session.started')[0].id, SID1);
    assert.deepEqual(data('claude.session.status'), [{ id: SID1, status: 'running' }]);
    const msg = data<{ sessionId: string; message: { id: string; role: string; text: string } }>('claude.message')[0];
    assert.equal(msg.sessionId, SID1);
    assert.equal(msg.message.role, 'user');
    assert.equal(msg.message.id, q.inputs[0].uuid, 'live prompt id = transcript uuid');
    assert.equal(manager.liveCount, 1);
    await manager.stop();
  });

  it('records promptId on the started event', async () => {
    const f = autoInit([SID1]);
    const { manager } = setup(f.query);
    const promptId = '12345678-1234-4234-8234-123456789012';
    assert.equal((await manager.start({ cwd: CWD, prompt: 'x', promptId })).promptId, promptId);
    await manager.stop();
  });

  it('waits for the init message even when it is not the first message', async () => {
    const f = fakeSdk((q) => {
      setTimeout(() => q.emit({ type: 'system', subtype: 'hook_started' } as unknown as SDKMessage, sdk.init(SID1)), 10);
    });
    const { manager } = setup(f.query);
    assert.equal((await manager.start({ cwd: CWD, prompt: 'hi' })).id, SID1);
    await manager.stop();
  });

  it('502 start_failed when query() throws, without leaking the error', async () => {
    const { manager, events } = setup(() => {
      throw new Error('spawn claude ENOENT C:\\secret\\path');
    });
    const err = await expectApiError(manager.start({ cwd: CWD, prompt: 'hi' }), 502, 'start_failed');
    assert.ok(!err.message.includes('secret'));
    assert.equal(manager.liveCount, 0);
    assert.equal(events.length, 0);
  });

  it('502 start_failed when the stream ends or crashes before init', async () => {
    const ended = fakeSdk((q) => q.end());
    const a = setup(ended.query);
    await expectApiError(a.manager.start({ cwd: CWD, prompt: 'hi' }), 502, 'start_failed');
    assert.equal(a.manager.liveCount, 0);
    assert.equal(ended.queries[0].closed, true);

    const crashed = fakeSdk((q) => q.fail(new Error('boom')));
    const b = setup(crashed.query);
    await expectApiError(b.manager.start({ cwd: CWD, prompt: 'hi' }), 502, 'start_failed');
    assert.equal(b.events.length, 0);
  });

  it('502 with Claude\'s own reason when it reports a startup failure result', async () => {
    const f = fakeSdk((q) => q.emit(sdk.error(SID1, 'error_during_execution', ['Not logged in · Please run /login'])));
    const { manager } = setup(f.query);
    const err = await expectApiError(manager.start({ cwd: CWD, prompt: 'hi' }), 502, 'start_failed');
    assert.match(err.message, /Not logged in/);
    assert.equal(f.queries[0].closed, true);
  });

  it('502 when the session id is not a safe id', async () => {
    const f = fakeSdk((q) => q.emit(sdk.init('../../etc')));
    const { manager, events } = setup(f.query);
    await expectApiError(manager.start({ cwd: CWD, prompt: 'hi' }), 502, 'start_failed');
    assert.equal(events.length, 0);
    assert.equal(manager.list().length, 0);
  });

  it('504 start_timeout when init never comes, and the query is closed', async () => {
    const f = fakeSdk();
    const { manager, events } = setup(f.query, { startTimeoutMs: 30 });
    await expectApiError(manager.start({ cwd: CWD, prompt: 'hi' }), 504, 'start_timeout');
    assert.equal(f.queries[0].closed, true);
    assert.equal(f.queries[0].options.abortController?.signal.aborted, true);
    assert.equal(manager.liveCount, 0);
    // A late init after the timeout is ignored.
    f.queries[0].emit(sdk.init(SID1));
    await tick();
    assert.equal(manager.get(SID1), undefined);
    assert.equal(events.length, 0);
  });

  it('accepts an async query function (lazy SDK load)', async () => {
    const f = autoInit([SID1]);
    const { manager } = setup(async (p) => f.query(p));
    assert.equal((await manager.start({ cwd: CWD, prompt: 'hi' })).id, SID1);
    await manager.stop();
  });
});

describe('SessionManager live messages and status', () => {
  async function started(ids = [SID1]) {
    const f = autoInit(ids);
    const s = setup(f.query);
    await s.manager.start({ cwd: CWD, prompt: 'Do it' });
    return { ...s, f, q: f.queries[0] };
  }

  it('publishes normalized assistant / tool messages and skips tool results and subagent output', async () => {
    const { manager, q, data } = await started();
    q.emit(
      sdk.text(SID1, 'Looking…'),
      sdk.tool(SID1, 'Bash', { command: 'npm test' }),
      sdk.toolResult(SID1),
      sdk.text(SID1, 'subagent chatter', { parent_tool_use_id: 'toolu_9' }),
      sdk.text(SID1, 'All green'),
    );
    await tick();
    const msgs = data<{ sessionId: string; message: { role: string; text: string; toolName?: string } }>('claude.message');
    assert.deepEqual(
      msgs.map((m) => [m.message.role, m.message.text]),
      [
        ['user', 'Do it'],
        ['assistant', 'Looking…'],
        ['tool', 'Bash: npm test'],
        ['assistant', 'All green'],
      ],
    );
    assert.ok(msgs.every((m) => m.sessionId === SID1));
    assert.equal(manager.get(SID1)?.lastMessage, 'All green');
    await manager.stop();
  });

  it('a successful result → status done + finished event with result, duration and cost', async () => {
    const { manager, q, data } = await started();
    const result = sdk.success(SID1, 'Done!', { duration_ms: 4200, total_cost_usd: 0.12 });
    q.emit(sdk.text(SID1, 'Done!'), result);
    await tick();
    assert.equal(manager.get(SID1)?.status, 'done');
    assert.deepEqual(data('claude.session.status').at(-1), { id: SID1, status: 'done' });
    assert.deepEqual(data('claude.session.finished'), [
      { id: SID1, turnId: (result as { uuid: string }).uuid, result: 'Done!', durationMs: 4200, costUsd: 0.12, isError: false },
    ]);
    assert.equal(manager.isLive(SID1), true, 'the session stays open for more messages');
    assert.equal(q.closed, false);
    await manager.stop();
  });

  it('an error result → status error, a system message and an error finished event', async () => {
    const { manager, q, data } = await started();
    q.emit(sdk.error(SID1, 'error_max_turns'));
    await tick();
    assert.equal(manager.get(SID1)?.status, 'error');
    const fin = data<{ isError: boolean; result: string; costUsd?: number }>('claude.session.finished')[0];
    assert.equal(fin.isError, true);
    assert.equal(fin.result, 'Stopped: too many turns');
    assert.equal(fin.costUsd, 0);
    const last = data<{ message: { role: string; text: string } }>('claude.message').at(-1);
    assert.deepEqual([last?.message.role, last?.message.text], ['system', 'Stopped: too many turns']);
    await manager.stop();
  });

  it('a reply queued while running: each result is its own turn (distinct turnId), even with no status change', async () => {
    const { manager, q, data } = await started();
    q.emit(sdk.text(SID1, 'working'));
    await tick();
    assert.equal(manager.send(SID1, 'also do this'), true); // queued: status already running, no event
    await q.waitForInputs(2);
    q.emit(sdk.success(SID1, 'turn 1'), sdk.error(SID1, 'error_during_execution'));
    await tick();
    const fin = data<{ turnId: string; result: string }>('claude.session.finished');
    assert.equal(fin.length, 2);
    assert.ok(fin.every((f) => typeof f.turnId === 'string' && f.turnId.length > 0));
    assert.notEqual(fin[0].turnId, fin[1].turnId);
    await manager.stop();
  });

  it('a result without a uuid still gets a turn id', async () => {
    const { manager, q, data } = await started();
    const result = sdk.success(SID1, 'ok') as unknown as Record<string, unknown>;
    delete result.uuid;
    q.emit(result as unknown as SDKMessage);
    await tick();
    assert.match(String(data('claude.session.finished')[0]?.turnId), /^[0-9a-f-]{36}$/);
    await manager.stop();
  });

  it('omits costUsd when the SDK gives none', async () => {
    const { manager, q, data } = await started();
    q.emit(sdk.success(SID1, 'ok', { total_cost_usd: undefined }));
    await tick();
    assert.equal('costUsd' in data('claude.session.finished')[0], false);
    await manager.stop();
  });

  it('send() pushes a follow-up into the same query and sets status running', async () => {
    const { manager, q, data } = await started();
    q.emit(sdk.success(SID1, 'first'));
    await tick();
    assert.equal(manager.send(SID1, 'and now this'), true);
    await q.waitForInputs(2);
    assert.deepEqual(q.inputs[1].message, { role: 'user', content: 'and now this' });
    assert.equal(manager.get(SID1)?.status, 'running');
    assert.equal(data<{ message: { text: string } }>('claude.message').at(-1)?.message.text, 'and now this');
    assert.equal(manager.send(SID2, 'nobody'), false);
    await manager.stop();
    assert.equal(manager.send(SID1, 'too late'), false);
  });

  it('a crash mid-turn → status error and an error finished event', async () => {
    const { manager, q, data } = await started();
    q.emit(sdk.text(SID1, 'working'));
    q.fail(new Error('process exited with code 1'));
    await tick();
    await tick();
    assert.equal(manager.get(SID1)?.status, 'error');
    assert.equal(manager.isLive(SID1), false);
    assert.equal(manager.liveCount, 0);
    const fin = data<{ isError: boolean; result: string; turnId: string }>('claude.session.finished');
    assert.equal(fin.length, 1);
    assert.equal(fin[0].isError, true);
    assert.match(fin[0].turnId, /^[0-9a-f-]{36}$/, 'a crashed turn has a turn id too');
    assert.ok(!fin[0].result.includes('code 1'), 'no internal error text');
  });

  it('a message that cannot be handled ends the session and still closes the Claude process', async () => {
    const { manager, q, data } = await started();
    const weird = { type: 'assistant', session_id: SID1, uuid: 'u-weird', parent_tool_use_id: null };
    Object.defineProperty(weird, 'message', {
      get() {
        throw new Error('unexpected SDK shape');
      },
    });
    q.emit(weird as unknown as SDKMessage);
    await tick();
    await tick();
    assert.equal(q.closed, true, 'handle.close() ran');
    assert.equal(q.options.abortController?.signal.aborted, true);
    assert.equal(q.inputEnded, true);
    assert.equal(manager.get(SID1)?.status, 'error');
    assert.equal(manager.liveCount, 0);
    assert.equal(data<{ isError: boolean }>('claude.session.finished')[0]?.isError, true);
  });

  it('a crash reports the duration of the current turn, not of the whole session', async () => {
    let t = Date.UTC(2026, 11, 18, 10, 0, 0);
    const f = autoInit([SID1]);
    const { manager, data } = setup(f.query, { now: () => new Date(t) });
    await manager.start({ cwd: CWD, prompt: 'first' });
    const q = f.queries[0];
    t += 60_000;
    q.emit(sdk.success(SID1, 'ok'));
    await tick();
    t += 600_000; // the session sits idle for 10 minutes
    assert.equal(manager.send(SID1, 'second'), true);
    t += 7_000;
    q.fail(new Error('process exited'));
    await tick();
    await tick();
    const fin = data<{ durationMs: number; isError: boolean }>('claude.session.finished');
    assert.equal(fin.length, 2);
    assert.deepEqual([fin[1].isError, fin[1].durationMs], [true, 7_000]);
  });

  it('the query ending after a finished turn keeps status done', async () => {
    const { manager, q, data } = await started();
    q.emit(sdk.success(SID1, 'ok'));
    q.end();
    await tick();
    await tick();
    assert.equal(manager.get(SID1)?.status, 'done');
    assert.equal(manager.isLive(SID1), false);
    assert.equal(data('claude.session.finished').length, 1);
  });

  it('overlays live state for the history list', async () => {
    const { manager } = await started();
    const state = manager.get(SID1);
    assert.deepEqual(Object.keys(state ?? {}).sort(), ['cwd', 'id', 'lastMessage', 'status', 'title', 'updatedAt']);
    assert.equal(state?.title, 'Do it');
    assert.deepEqual(manager.list().map((s) => s.id), [SID1]);
    assert.equal(manager.get(SID2), undefined);
    await manager.stop();
  });
});

describe('SessionManager permissions (canUseTool → PermissionBroker)', () => {
  it('Wave B default denies with "approval from phone not ready yet" and flags waiting_approval meanwhile', async () => {
    const f = autoInit([SID1]);
    const { manager, data } = setup(f.query);
    await manager.start({ cwd: CWD, prompt: 'hi' });
    const r = await f.queries[0].askPermission('Bash', { command: 'rm -rf build' });
    assert.deepEqual(r, { behavior: 'deny', message: NOT_READY_MESSAGE });
    assert.deepEqual(
      data<{ status: string }>('claude.session.status').map((d) => d.status),
      ['running', 'waiting_approval', 'running'],
    );
    await manager.stop();
  });

  it('passes the request details to a custom broker and returns its decision', async () => {
    const seen: unknown[] = [];
    let release!: () => void;
    const broker: PermissionBroker = {
      decide: (req) => {
        seen.push({ sessionId: req.sessionId, cwd: req.cwd, toolName: req.toolName, input: req.input, toolUseID: req.toolUseID });
        return new Promise((r) => (release = () => r({ behavior: 'allow' })));
      },
    };
    const f = autoInit([SID1]);
    const { manager } = setup(f.query, { broker });
    await manager.start({ cwd: CWD, prompt: 'hi' });
    const pending = f.queries[0].askPermission('Write', { file_path: 'C:\\x.txt' });
    await tick();
    assert.equal(manager.get(SID1)?.status, 'waiting_approval');
    release();
    assert.deepEqual(await pending, { behavior: 'allow' });
    assert.equal(manager.get(SID1)?.status, 'running');
    assert.deepEqual(seen, [{ sessionId: SID1, cwd: CWD, toolName: 'Write', input: { file_path: 'C:\\x.txt' }, toolUseID: 'toolu_x' }]);
    await manager.stop();
  });

  it('a throwing broker results in a deny; setBroker swaps the broker', async () => {
    const f = autoInit([SID1]);
    const { manager } = setup(f.query, {
      broker: {
        decide: async () => {
          throw new Error('x');
        },
      },
    });
    await manager.start({ cwd: CWD, prompt: 'hi' });
    assert.equal((await f.queries[0].askPermission('Bash', {}))?.behavior, 'deny');
    manager.setBroker({ decide: async () => ({ behavior: 'allow' }) });
    assert.equal((await f.queries[0].askPermission('Bash', {}))?.behavior, 'allow');
    await manager.stop();
  });

  it('a closed session denies without asking the broker', async () => {
    let asked = 0;
    const f = autoInit([SID1]);
    const { manager } = setup(f.query, {
      broker: {
        decide: async () => {
          asked++;
          return { behavior: 'allow' };
        },
      },
    });
    await manager.start({ cwd: CWD, prompt: 'hi' });
    await manager.stop();
    assert.equal((await f.queries[0].askPermission('Bash', {}))?.behavior, 'deny');
    assert.equal(asked, 0);
  });
});

describe('SessionManager limits', () => {
  it('max 5 live sessions: a 6th start is 409 while all are busy, and no query is created', async () => {
    const f = autoInit();
    const { manager } = setup(f.query);
    for (let i = 0; i < 5; i++) await manager.start({ cwd: CWD, prompt: `p${i}` });
    assert.equal(manager.liveCount, 5);
    await expectApiError(manager.start({ cwd: CWD, prompt: 'p6' }), 409, 'too_many_sessions');
    assert.equal(f.queries.length, 5);
    await manager.stop();
  });

  it('pending starts count against the limit', async () => {
    const f = fakeSdk(); // never sends init
    const { manager } = setup(f.query, { maxLive: 2, startTimeoutMs: 1000 });
    const a = manager.start({ cwd: CWD, prompt: 'a' });
    const b = manager.start({ cwd: CWD, prompt: 'b' });
    await expectApiError(manager.start({ cwd: CWD, prompt: 'c' }), 409, 'too_many_sessions');
    await manager.stop();
    await Promise.allSettled([a, b]);
    assert.equal(manager.liveCount, 0);
  });

  it('at the limit, the oldest session whose turn is finished is closed to make room (keeps status done)', async () => {
    let t = Date.UTC(2026, 11, 18, 10, 0, 0);
    const f = autoInit();
    const { manager } = setup(f.query, { maxLive: 2, now: () => new Date((t += 1000)) });
    await manager.start({ cwd: CWD, prompt: 'a' }); // sid(1)
    await manager.start({ cwd: CWD, prompt: 'b' }); // sid(2)
    f.queries[1].emit(sdk.success(sid(2), 'b done'));
    f.queries[0].emit(sdk.success(sid(1), 'a done')); // finished later → newer
    await tick();
    const third = await manager.start({ cwd: CWD, prompt: 'c' });
    assert.equal(third.id, sid(3));
    assert.equal(f.queries[1].closed, true, 'oldest idle session closed');
    assert.equal(f.queries[0].closed, false);
    await tick();
    assert.equal(manager.get(sid(2))?.status, 'done');
    assert.equal(manager.isLive(sid(2)), false);
    assert.equal(manager.liveCount, 2);
    await manager.stop();
  });

  it('at the limit, a failing start leaves the idle session running', async () => {
    let mode: 'throw' | 'result' | 'silent' | 'ok' = 'result';
    const f = fakeSdk((q, i) => {
      if (i === 0) q.emit(sdk.init(SID1));
      else if (mode === 'result') q.emit(sdk.error(SID2, 'error_during_execution', ['Not logged in']));
      else if (mode === 'ok') q.emit(sdk.init(SID2));
    });
    const { manager } = setup(
      (p) => {
        if (f.queries.length > 0 && mode === 'throw') throw new Error('spawn failed');
        return f.query(p);
      },
      { maxLive: 1, startTimeoutMs: 30 },
    );
    await manager.start({ cwd: CWD, prompt: 'a' });
    f.queries[0].emit(sdk.success(SID1, 'a done'));
    await tick();

    await expectApiError(manager.start({ cwd: CWD, prompt: 'b' }), 502, 'start_failed');
    mode = 'throw';
    await expectApiError(manager.start({ cwd: CWD, prompt: 'c' }), 502, 'start_failed');
    mode = 'silent';
    await expectApiError(manager.start({ cwd: CWD, prompt: 'd' }), 504, 'start_timeout');

    assert.equal(f.queries[0].closed, false, 'the idle session was not closed for nothing');
    assert.equal(manager.isLive(SID1), true);
    assert.equal(manager.liveCount, 1);
    // The reservations were released: a working start still takes the slot.
    mode = 'ok';
    assert.equal((await manager.start({ cwd: CWD, prompt: 'e' })).id, SID2);
    assert.equal(f.queries[0].closed, true);
    assert.equal(manager.liveCount, 1);
    await manager.stop();
  });

  it('the idle session is closed only once the new session started; concurrent starts cannot share one victim', async () => {
    const f = fakeSdk((q, i) => {
      if (i === 0) q.emit(sdk.init(SID1));
    });
    const { manager } = setup(f.query, { maxLive: 1 });
    await manager.start({ cwd: CWD, prompt: 'a' });
    f.queries[0].emit(sdk.success(SID1, 'a done'));
    await tick();

    const b = manager.start({ cwd: CWD, prompt: 'b' });
    const qb = await f.nth(1);
    await tick();
    assert.equal(f.queries[0].closed, false, 'not closed while the new session is still starting');
    await expectApiError(manager.start({ cwd: CWD, prompt: 'c' }), 409, 'too_many_sessions');
    qb.emit(sdk.init(SID2));
    assert.equal((await b).id, SID2);
    assert.equal(f.queries[0].closed, true);
    assert.equal(manager.liveCount, 1);
    await manager.stop();
  });

  it('when the reserved idle session ends by itself meanwhile, no other session is closed', async () => {
    const f = fakeSdk((q, i) => {
      if (i < 2) q.emit(sdk.init(sid(i + 1)));
    });
    const { manager } = setup(f.query, { maxLive: 2 });
    await manager.start({ cwd: CWD, prompt: 'a' });
    await manager.start({ cwd: CWD, prompt: 'b' });
    f.queries[0].emit(sdk.success(sid(1), 'ok'));
    f.queries[1].emit(sdk.success(sid(2), 'ok'));
    await tick();
    const c = manager.start({ cwd: CWD, prompt: 'c' });
    const qc = await f.nth(2);
    f.queries[0].end(); // sid(1) exits on its own
    await tick();
    qc.emit(sdk.init(sid(3)));
    await c;
    assert.equal(f.queries[1].closed, false);
    assert.equal(manager.isLive(sid(2)), true);
    assert.equal(manager.liveCount, 2);
    await manager.stop();
  });

  it('a reservation whose idle session ended meanwhile frees no slot: the limit is never exceeded', async () => {
    const f = fakeSdk((q, i) => {
      if (i < 2) q.emit(sdk.init(sid(i + 1)));
    });
    const { manager } = setup(f.query, { maxLive: 2 });
    await manager.start({ cwd: CWD, prompt: 'a' });
    await manager.start({ cwd: CWD, prompt: 'b' });
    f.queries[0].emit(sdk.success(sid(1), 'a done')); // A idle, B still busy
    await tick();

    const c = manager.start({ cwd: CWD, prompt: 'c' }); // reserves A
    const qc = await f.nth(2);
    f.queries[0].end(); // A exits on its own: C's reservation has no victim any more
    await tick();
    assert.equal(manager.liveCount, 2);
    await expectApiError(manager.start({ cwd: CWD, prompt: 'd' }), 409, 'too_many_sessions');
    assert.equal(f.queries.length, 3, 'no query created for the refused start');

    qc.emit(sdk.init(sid(3)));
    await c;
    assert.equal(f.queries[1].closed, false, 'the busy session is never closed');
    assert.equal(manager.liveCount, 2);
    assert.ok(manager.liveCount <= manager.maxLive);
    await manager.stop();
  });

  it('remembers at most maxTracked closed sessions for the overlay', async () => {
    const f = autoInit();
    const { manager } = setup(f.query, { maxLive: 1, maxTracked: 3 });
    for (let i = 0; i < 6; i++) {
      const s = await manager.start({ cwd: CWD, prompt: `p${i}` });
      f.queries[i].emit(sdk.success(s.id, 'ok'));
      await tick();
    }
    await tick();
    assert.ok(manager.list().length <= 3);
    assert.ok(manager.get(sid(6)), 'newest kept');
    await manager.stop();
  });
});

describe('SessionManager same session id twice', () => {
  it('409 session_already_live when a new run reports the id of a session that is still running; the first one keeps running', async () => {
    const f = autoInit([SID1, SID1]);
    const { manager, data } = setup(f.query);
    await manager.start({ cwd: CWD, prompt: 'a' });
    await expectApiError(manager.start({ cwd: CWD, prompt: 'b' }), 409, 'session_already_live');
    assert.equal(f.queries[1].closed, true, 'the duplicate process is closed');
    assert.equal(f.queries[0].closed, false);
    assert.equal(manager.isLive(SID1), true);
    assert.equal(manager.liveCount, 1);
    assert.equal(data('claude.session.started').length, 1);
    assert.equal(manager.send(SID1, 'still reachable'), true);
    await manager.stop();
    assert.equal(f.queries[0].closed, true, 'stop() still reaches the first run');
  });

  it('a run that is being closed is taken over by the new run with the same id, and its late output is dropped', async () => {
    const f = fakeSdk((q, i) => {
      if (i === 0) {
        // A Claude process that is slow to exit: ignores close() and abort.
        q.close = () => {
          q.closed = true;
        };
        q.fail = () => undefined;
      }
      q.emit(sdk.init([SID1, SID2, SID1][i]));
    });
    const { manager, data } = setup(f.query, { maxLive: 1, stopTimeoutMs: 50 });
    await manager.start({ cwd: CWD, prompt: 'a' });
    f.queries[0].emit(sdk.success(SID1, 'a done'));
    await tick();
    await manager.start({ cwd: CWD, prompt: 'b' }); // closes SID1 (still winding down)
    assert.equal(f.queries[0].closed, true);
    f.queries[1].emit(sdk.success(SID2, 'b done'));
    await tick();

    const again = await manager.start({ cwd: CWD, prompt: 'c' }); // e.g. a resume of SID1
    assert.equal(again.id, SID1);
    assert.equal(manager.isLive(SID1), true);
    assert.equal(manager.get(SID1)?.status, 'running');

    const before = data('claude.message').length;
    f.queries[0].emit(sdk.text(SID1, 'stale output'));
    f.queries[0].end();
    await tick();
    await tick();
    assert.equal(data('claude.message').length, before, 'old run output dropped');
    assert.equal(manager.get(SID1)?.status, 'running');
    assert.equal(manager.liveCount, 1);
    await manager.stop();
  });
});

describe('SessionManager.stop', () => {
  it('closes every live session: running → stopped, finished turns keep their status', async () => {
    const f = autoInit();
    const { manager, data } = setup(f.query);
    await manager.start({ cwd: CWD, prompt: 'a' });
    await manager.start({ cwd: CWD, prompt: 'b' });
    f.queries[1].emit(sdk.success(sid(2), 'ok'));
    await tick();
    await manager.stop();
    for (const q of f.queries) {
      assert.equal(q.closed, true);
      assert.equal(q.inputEnded || q.options.abortController?.signal.aborted, true);
    }
    assert.equal(manager.get(sid(1))?.status, 'stopped');
    assert.equal(manager.get(sid(2))?.status, 'done');
    assert.equal(manager.liveCount, 0);
    assert.equal(data('claude.session.finished').length, 1, 'stopping is not a finished turn');
  });

  it('refuses new sessions after stop()', async () => {
    const f = autoInit();
    const { manager } = setup(f.query);
    await manager.stop();
    await expectApiError(manager.start({ cwd: CWD, prompt: 'a' }), 503, 'shutting_down');
    assert.equal(f.queries.length, 0);
  });

  it('a stop() during query() startup closes the new query', async () => {
    const f = autoInit([SID1]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { manager } = setup(async (p) => {
      await gate;
      return f.query(p);
    });
    const starting = manager.start({ cwd: CWD, prompt: 'a' });
    await tick();
    await manager.stop();
    release();
    await expectApiError(starting, 503, 'shutting_down');
    assert.equal(f.queries[0].closed, true);
  });

  it('is bounded in time when a query ignores close()', async () => {
    const stuck: QueryHandle = {
      interrupt: async () => undefined,
      close: () => undefined,
      [Symbol.asyncIterator]: () => {
        let sent = false;
        return {
          next: () => {
            if (!sent) {
              sent = true;
              return Promise.resolve({ value: sdk.init(SID1), done: false });
            }
            return new Promise<IteratorResult<SDKMessage>>(() => undefined);
          },
        };
      },
    };
    const { manager } = setup(() => stuck, { stopTimeoutMs: 50 });
    await manager.start({ cwd: CWD, prompt: 'a' });
    const t0 = Date.now();
    await manager.stop();
    assert.ok(Date.now() - t0 < 2000);
  });
});
