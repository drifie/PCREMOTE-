import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus, type BusEvent } from '../../../shared/bus.ts';
import { safeDecide } from '../live/permission-broker.ts';
import type { PermissionRequest, PermissionUpdate } from '../live/types.ts';
import { MAX_PENDING, PhonePermissionBroker } from './phone-broker.ts';
import type { PendingPermission, PermissionResolution } from './types.ts';

const SID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AT = new Date('2026-12-18T10:00:00.000Z');
const RULE: PermissionUpdate = {
  type: 'addRules',
  rules: [{ toolName: 'Bash', ruleContent: 'npm test' }],
  behavior: 'allow',
  destination: 'localSettings',
};

function setup(opts: { maxPending?: number } = {}) {
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.subscribe('*', (e) => events.push(e));
  const broker = new PhonePermissionBroker({ bus, now: () => AT, ...opts });
  const requested = () => events.filter((e) => e.topic === 'claude.permission.requested').map((e) => e.data as PendingPermission);
  const resolved = () => events.filter((e) => e.topic === 'claude.permission.resolved').map((e) => e.data as PermissionResolution);
  return { bus, events, broker, requested, resolved };
}

function req(over: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    sessionId: SID,
    cwd: 'C:\\Users\\me\\proj',
    toolName: 'Bash',
    input: { command: 'npm test', description: 'Run tests' },
    signal: new AbortController().signal,
    toolUseID: 'toolu_1',
    ...over,
  };
}

const tick = () => new Promise<void>((r) => setImmediate(r));

describe('PhonePermissionBroker', () => {
  it('creates a pending request, publishes it and waits for the phone', async () => {
    const { broker, requested, resolved } = setup();
    let settled = false;
    const p = broker.decide(req({ suggestions: [RULE], title: 'Claude wants to run npm test', decisionReason: 'not in allow list' })).then((r) => {
      settled = true;
      return r;
    });
    await tick();
    assert.equal(settled, false, 'waits');
    const [pending] = requested();
    assert.ok(pending);
    assert.match(pending.id, /^[0-9a-f-]{36}$/);
    assert.equal(pending.sessionId, SID);
    assert.equal(pending.toolName, 'Bash');
    assert.equal(pending.project, 'proj');
    assert.equal(pending.summary, 'Claude wants to run npm test');
    assert.equal(pending.toolInput, 'npm test');
    assert.deepEqual(pending.input, { command: 'npm test', description: 'Run tests' });
    assert.equal(pending.reason, 'not in allow list');
    assert.equal(pending.canAlways, true);
    assert.equal(pending.createdAt, AT.toISOString());
    assert.deepEqual(broker.list(), [pending]);
    assert.equal(broker.get(pending.id), pending);
    assert.equal(resolved().length, 0);

    const r = broker.answer(pending.id, { decision: 'allow' });
    assert.deepEqual(r, { id: pending.id, sessionId: SID, toolName: 'Bash', decision: 'allow', always: false, by: 'phone', resolvedAt: AT.toISOString() });
    assert.deepEqual(await p, { behavior: 'allow', decisionClassification: 'user_temporary', toolUseID: 'toolu_1' });
    assert.deepEqual(resolved(), [r]);
    assert.equal(broker.size, 0);
  });

  it('summary falls back to "<tool>: <input>" when Claude gives no sentence', async () => {
    const { broker, requested } = setup();
    void broker.decide(req({ input: { file_path: 'C:\\x\\a.txt' }, toolName: 'Write' }));
    assert.equal(requested()[0].summary, 'Write: C:\\x\\a.txt');
    assert.equal(requested()[0].canAlways, false);
    broker.stop();
  });

  it('allow + always returns the SDK\'s own suggested rules; without suggestions it is a plain allow', async () => {
    const { broker, requested } = setup();
    const p = broker.decide(req({ suggestions: [RULE] }));
    const r = broker.answer(requested()[0].id, { decision: 'allow', always: true });
    assert.equal(r?.always, true);
    assert.deepEqual(await p, {
      behavior: 'allow',
      decisionClassification: 'user_permanent',
      updatedPermissions: [RULE],
      toolUseID: 'toolu_1',
    });

    const p2 = broker.decide(req({ suggestions: [] }));
    const r2 = broker.answer(requested()[1].id, { decision: 'allow', always: true });
    assert.equal(r2?.always, false);
    const res2 = await p2;
    assert.equal(res2.behavior, 'allow');
    assert.equal('updatedPermissions' in res2, false);
  });

  it('deny passes the phone\'s message to Claude (trimmed, bounded) or a default one', async () => {
    const { broker, requested } = setup();
    const p = broker.decide(req());
    broker.answer(requested()[0].id, { decision: 'deny', message: '  use yarn instead  ' });
    assert.deepEqual(await p, { behavior: 'deny', message: 'use yarn instead', decisionClassification: 'user_reject', toolUseID: 'toolu_1' });

    const p2 = broker.decide(req());
    broker.answer(requested()[1].id, { decision: 'deny', message: '   ' });
    const r2 = await p2;
    assert.equal(r2.behavior, 'deny');
    assert.match((r2 as { message: string }).message, /denied/i);

    const p3 = broker.decide(req());
    broker.answer(requested()[2].id, { decision: 'deny', message: 'x'.repeat(5000) });
    assert.ok(((await p3) as { message: string }).message.length <= 2000);
  });

  it('an unknown or already answered id returns null and changes nothing', async () => {
    const { broker, requested, resolved } = setup();
    const p = broker.decide(req());
    const id = requested()[0].id;
    assert.equal(broker.answer('00000000-0000-4000-8000-000000000000', { decision: 'allow' }), null);
    assert.ok(broker.answer(id, { decision: 'deny' }));
    assert.equal(broker.answer(id, { decision: 'allow' }), null, 'a late allow cannot override the deny');
    assert.equal((await p).behavior, 'deny');
    assert.equal(resolved().length, 1);
  });

  it('an abort signal resolves as deny and cleans up', async () => {
    const { broker, resolved } = setup();
    const ac = new AbortController();
    const p = broker.decide(req({ signal: ac.signal }));
    ac.abort();
    assert.deepEqual(await p, { behavior: 'deny', message: 'Session stopped' });
    assert.equal(broker.size, 0);
    assert.equal(resolved()[0].by, 'aborted');
    assert.equal(resolved()[0].decision, 'deny');

    const ac2 = new AbortController();
    ac2.abort();
    assert.equal((await broker.decide(req({ signal: ac2.signal }))).behavior, 'deny');
    assert.equal(broker.size, 0, 'an already aborted request is never published');
  });

  it('cancelSession denies only that session\'s questions', async () => {
    const { broker, resolved } = setup();
    const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const a = broker.decide(req());
    const b = broker.decide(req({ sessionId: other }));
    broker.cancelSession(SID);
    assert.deepEqual(await a, { behavior: 'deny', message: 'Session stopped' });
    assert.equal(broker.list().length, 1);
    assert.equal(broker.list(other).length, 1);
    assert.equal(broker.list(SID).length, 0);
    assert.equal(resolved()[0].by, 'session_stopped');
    broker.answer(broker.list()[0].id, { decision: 'allow' });
    assert.equal((await b).behavior, 'allow');
  });

  it('stop() denies everything open and every later question', async () => {
    const { broker, resolved } = setup();
    const a = broker.decide(req());
    broker.stop();
    assert.equal((await a).behavior, 'deny');
    assert.equal(resolved()[0].by, 'shutdown');
    assert.equal((await broker.decide(req())).behavior, 'deny');
    assert.equal(broker.size, 0);
  });

  it('at most maxPending questions wait; more are denied right away', async () => {
    const { broker, requested } = setup({ maxPending: 2 });
    void broker.decide(req());
    void broker.decide(req());
    const third = await broker.decide(req());
    assert.equal(third.behavior, 'deny');
    assert.equal(requested().length, 2);
    assert.ok(MAX_PENDING >= 10);
    broker.stop();
  });

  it('works through safeDecide: an abort while waiting is a deny even if the phone allows later', async () => {
    const { broker, requested } = setup();
    const ac = new AbortController();
    const p = safeDecide(broker, req({ signal: ac.signal }));
    const id = requested()[0].id;
    ac.abort();
    assert.equal(broker.answer(id, { decision: 'allow' }), null);
    assert.equal((await p).behavior, 'deny');
  });

  it('trims a huge tool input for the phone', async () => {
    const { broker, requested } = setup();
    void broker.decide(req({ toolName: 'Write', input: { file_path: 'a.txt', content: 'x'.repeat(100_000) } }));
    const p = requested()[0];
    assert.ok(JSON.stringify(p.input).length <= 16_000);
    assert.equal((p.input as { file_path: string }).file_path, 'a.txt');
    broker.stop();
  });
});
