import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { makeTestApp, type TestContext } from '../../../shared/testing.ts';
import { fakeConverter } from '../attachments/test-helpers.ts';
import { createClaudeModule, type ClaudeServices } from '../index.ts';
import { fakeSdk, sdk, SID1, tick, type FakeQuery, type FakeSdk } from '../live/fake-query.ts';
import type { PermissionResult, PermissionUpdate } from '../live/types.ts';
import { makeProjectsDir, type FakeProjects } from '../sessions/test-fixtures.ts';
import type { PendingPermission } from './types.ts';

let p: FakeProjects;
let f: FakeSdk;
let t: TestContext & { app: FastifyInstance };
let services: ClaudeServices;
let q: FakeQuery;

const RULE: PermissionUpdate = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' };

beforeEach(async () => {
  p = await makeProjectsDir();
  f = fakeSdk((fq) => fq.emit(sdk.init(SID1)));
  t = await makeTestApp(
    createClaudeModule({
      query: f.query,
      imageConverter: fakeConverter(),
      liveSessions: { stopTimeoutMs: 100 },
      onReady: (s) => (services = s),
    }),
    { claudeProjectsDir: p.dir },
  );
  const res = await t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: { cwd: p.dir, prompt: 'run the tests' } });
  assert.equal(res.statusCode, 201);
  q = f.queries[0];
});
afterEach(async () => {
  await t.cleanup();
  await p.cleanup();
});

/** Asks like the SDK does (with suggestions and its own abort signal). */
function ask(toolName: string, input: Record<string, unknown>, suggestions: PermissionUpdate[] = [], signal = new AbortController().signal): Promise<PermissionResult | null> {
  return q.options.canUseTool!(toolName, input, { signal, toolUseID: 'toolu_9', requestId: 'r', suggestions, title: `Claude wants to use ${toolName}` });
}
const list = async (qs = '') => (await t.app.inject({ method: 'GET', url: `/api/claude/permissions${qs}` })).json();
const answer = (id: string, body: unknown) => t.app.inject({ method: 'POST', url: `/api/claude/permissions/${id}`, payload: body as object });
const status = () => services.live.get(SID1)?.status;

describe('approve / deny from the phone', () => {
  it('a tool question shows up as pending, sets waiting_approval, and the phone\'s allow lets it run', async () => {
    const decision = ask('Bash', { command: 'npm test' });
    await tick();
    const { items, nextCursor } = await list();
    assert.equal(nextCursor, null);
    assert.equal(items.length, 1);
    const pending: PendingPermission = items[0];
    assert.equal(pending.sessionId, SID1);
    assert.equal(pending.toolName, 'Bash');
    assert.equal(pending.summary, 'Claude wants to use Bash');
    assert.deepEqual(pending.input, { command: 'npm test' });
    assert.equal(status(), 'waiting_approval');
    const requested = t.events.find((e) => e.topic === 'claude.permission.requested');
    assert.deepEqual(requested?.data, pending);

    const res = await answer(pending.id, { decision: 'allow' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().decision, 'allow');
    assert.equal(res.json().by, 'phone');
    const r = await decision;
    assert.equal(r?.behavior, 'allow');
    assert.equal(status(), 'running');
    assert.deepEqual((await list()).items, []);
    assert.ok(t.events.some((e) => e.topic === 'claude.permission.resolved'));
    // Wave D: the question went to makeTestApp's recording notifier (never a real push) — once.
    assert.deepEqual(
      t.sent.map((n) => n.category),
      ['claude_approval'],
    );
  });

  it('allow always returns Claude Code\'s suggested rules', async () => {
    const decision = ask('Bash', { command: 'npm test' }, [RULE]);
    await tick();
    const [pending] = (await list()).items;
    assert.equal(pending.canAlways, true);
    const res = await answer(pending.id, { decision: 'allow', always: true });
    assert.equal(res.json().always, true);
    const r = await decision;
    assert.deepEqual(r && r.behavior === 'allow' ? r.updatedPermissions : null, [RULE]);
  });

  it('deny sends the phone\'s message to Claude', async () => {
    const decision = ask('Write', { file_path: 'C:\\x\\prod.env', content: 'x' });
    await tick();
    const [pending] = (await list()).items;
    await answer(pending.id, { decision: 'deny', message: 'never touch prod.env' });
    const r = await decision;
    assert.equal(r?.behavior, 'deny');
    assert.equal(r && r.behavior === 'deny' ? r.message : '', 'never touch prod.env');
  });

  it('GET filters by session', async () => {
    void ask('Bash', { command: 'ls' });
    await tick();
    assert.equal((await list(`?sessionId=${SID1}`)).items.length, 1);
    assert.equal((await list('?sessionId=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')).items.length, 0);
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/claude/permissions?sessionId=..%2F' })).statusCode, 400);
  });

  it('validates the answer; unknown or already answered ids are 404', async () => {
    const decision = ask('Bash', { command: 'ls' });
    await tick();
    const [pending] = (await list()).items;
    for (const body of [{}, { decision: 'maybe' }, { decision: 'allow', message: 'x'.repeat(2001) }]) {
      const res = await answer(pending.id, body);
      assert.equal(res.statusCode, 400, JSON.stringify(body));
      assert.equal(res.json().error.code, 'invalid_request');
    }
    assert.equal((await answer('not-a-uuid', { decision: 'allow' })).statusCode, 400);
    const missing = await answer('00000000-0000-4000-8000-000000000000', { decision: 'allow' });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, 'permission_not_found');
    assert.equal(status(), 'waiting_approval', 'invalid answers change nothing');

    assert.equal((await answer(pending.id, { decision: 'deny' })).statusCode, 200);
    assert.equal((await decision)?.behavior, 'deny');
    const late = await answer(pending.id, { decision: 'allow' });
    assert.equal(late.statusCode, 404, 'a second answer cannot flip the decision');
  });

  it('the SDK cancelling the question (abort signal) resolves it as deny and removes it', async () => {
    const ac = new AbortController();
    const decision = ask('Bash', { command: 'sleep 100' }, [], ac.signal);
    await tick();
    assert.equal((await list()).items.length, 1);
    ac.abort();
    assert.equal((await decision)?.behavior, 'deny');
    assert.equal((await list()).items.length, 0);
    const resolved = t.events.filter((e) => e.topic === 'claude.permission.resolved').at(-1)?.data as { by: string };
    assert.equal(resolved.by, 'aborted');
  });

  it('two questions at once: status stays waiting_approval until both are answered', async () => {
    const a = ask('Bash', { command: 'a' });
    const b = ask('Bash', { command: 'b' });
    await tick();
    const items: PendingPermission[] = (await list()).items;
    assert.equal(items.length, 2);
    await answer(items[0].id, { decision: 'allow' });
    await a;
    assert.equal(status(), 'waiting_approval');
    await answer(items[1].id, { decision: 'deny' });
    await b;
    assert.equal(status(), 'running');
  });

  it('module stop() denies every open question', async () => {
    const decision = ask('Bash', { command: 'ls' });
    await tick();
    await services.live.stop();
    services.permissions.stop();
    assert.equal((await decision)?.behavior, 'deny');
    assert.equal(services.permissions.size, 0);
  });
});
