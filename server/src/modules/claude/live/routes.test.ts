import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { makeTestApp, type TestContext } from '../../../shared/testing.ts';
import { createClaudeModule, type ClaudeModuleOptions, type ClaudeServices } from '../index.ts';
import { ID1, makeProjectsDir, rec, type FakeProjects } from '../sessions/test-fixtures.ts';
import { fakeSdk, sdk, SID1, tick, type FakeSdk } from './fake-query.ts';
import type { FastifyInstance } from 'fastify';

let p: FakeProjects;
let f: FakeSdk;
let t: TestContext & { app: FastifyInstance };
let services: ClaudeServices;
let ids: string[];

async function boot(opts: ClaudeModuleOptions = {}) {
  t = await makeTestApp(
    createClaudeModule({
      query: f.query,
      sessionIndex: { minRescanMs: 0 },
      liveSessions: { startTimeoutMs: 1000, stopTimeoutMs: 200 },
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
  await t.cleanup(); // stop() closes every live session
  await p.cleanup();
});

const post = (body: unknown) => t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: body as object });

describe('POST /api/claude/sessions', () => {
  it('starts a session in an existing folder and returns the SDK session id (201)', async () => {
    const res = await post({ cwd: p.dir, prompt: 'Run the tests' });
    assert.equal(res.statusCode, 201);
    const body = res.json();
    assert.equal(body.id, SID1);
    assert.equal(body.status, 'running');
    assert.equal(body.title, 'Run the tests');
    assert.equal(body.cwd.toLowerCase(), p.dir.toLowerCase());
    assert.equal(f.queries.length, 1);
    assert.equal(f.queries[0].options.cwd, body.cwd);
    assert.ok(t.events.some((e) => e.topic === 'claude.session.started'));
    assert.equal(t.sent.length, 0, 'no notifications');
  });

  it('the live session shows up in the session list and GET /sessions/:id before any transcript exists', async () => {
    await post({ cwd: p.dir, prompt: 'Run the tests' });
    const list = (await t.app.inject({ method: 'GET', url: '/api/claude/sessions' })).json();
    assert.equal(list.items[0].id, SID1);
    assert.equal(list.items[0].status, 'running');
    assert.equal(list.items[0].title, 'Run the tests');
    const one = await t.app.inject({ method: 'GET', url: `/api/claude/sessions/${SID1}` });
    assert.equal(one.statusCode, 200);
    assert.equal(one.json().status, 'running');

    f.queries[0].emit(sdk.success(SID1, 'done'));
    await tick();
    assert.equal((await t.app.inject({ method: 'GET', url: `/api/claude/sessions/${SID1}` })).json().status, 'done');
  });

  it('overlays live status onto a session that is already in history', async () => {
    ids = [ID1];
    await p.write('C--work', ID1, [rec.prompt('from disk', '2026-01-01T00:00:00.000Z')]);
    await post({ cwd: p.dir, prompt: 'hello' });
    const one = (await t.app.inject({ method: 'GET', url: `/api/claude/sessions/${ID1}` })).json();
    assert.equal(one.title, 'from disk');
    assert.equal(one.status, 'running');
  });

  it('marks the saved prompt as used when promptId is given', async () => {
    const created = (await t.app.inject({ method: 'POST', url: '/api/claude/prompts', payload: { title: 'Tests', text: 'Run the tests' } })).json();
    assert.equal(created.lastUsedAt, undefined);
    const res = await post({ cwd: p.dir, prompt: 'Run the tests', promptId: created.id });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().promptId, created.id);
    const after = (await t.app.inject({ method: 'GET', url: `/api/claude/prompts/${created.id}` })).json();
    assert.equal(typeof after.lastUsedAt, 'string');
    assert.ok(t.events.some((e) => e.topic === 'claude.prompts.changed' && (e.data as { action: string }).action === 'used'));
  });

  it('404 prompt_not_found for an unknown promptId, before starting anything', async () => {
    const res = await post({ cwd: p.dir, prompt: 'x', promptId: '99999999-9999-4999-8999-999999999999' });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error.code, 'prompt_not_found');
    assert.equal(f.queries.length, 0);
  });

  it('a failing lastUsedAt write does not fail the started session', async () => {
    const created = (await t.app.inject({ method: 'POST', url: '/api/claude/prompts', payload: { title: 'T', text: 'x' } })).json();
    services.prompts.markUsed = async () => {
      throw new Error('disk full');
    };
    const res = await post({ cwd: p.dir, prompt: 'x', promptId: created.id });
    assert.equal(res.statusCode, 201);
  });

  it('validates the body: required fields, blank prompt, ids', async () => {
    const cases: [unknown, string][] = [
      [{ prompt: 'x' }, 'invalid_request'],
      [{ cwd: p.dir }, 'invalid_request'],
      [{ cwd: p.dir, prompt: '' }, 'invalid_request'],
      [{ cwd: p.dir, prompt: '   \n ' }, 'invalid_prompt'],
      [{ cwd: p.dir, prompt: 'x'.repeat(50_001) }, 'invalid_request'],
      [{ cwd: p.dir, prompt: 'x', promptId: '../x' }, 'invalid_request'],
      [{ cwd: 42, prompt: 'x' }, 'invalid_cwd'], // coerced to "42" by Fastify, then rejected as not absolute
      [{ cwd: p.dir, prompt: 'x', promptId: 42 }, 'invalid_request'],
    ];
    for (const [body, code] of cases) {
      const res = await post(body);
      assert.equal(res.statusCode, 400, JSON.stringify(body).slice(0, 80));
      assert.equal(res.json().error.code, code, JSON.stringify(body).slice(0, 80));
    }
    assert.equal(f.queries.length, 0);
  });

  it('rejects folders that are not existing absolute directories (no session started)', async () => {
    const file = join(p.dir, 'a.txt');
    await writeFile(file, 'x');
    const cases: [string, string][] = [
      [join(p.dir, 'missing'), 'cwd_not_found'],
      [file, 'cwd_not_directory'],
      ['relative\\path', 'invalid_cwd'],
      ['\\\\evil-server\\share', 'invalid_cwd'],
      ['\\\\?\\C:\\Windows', 'invalid_cwd'],
      ['  ', 'invalid_cwd'],
    ];
    for (const [cwd, code] of cases) {
      const res = await post({ cwd, prompt: 'x' });
      assert.equal(res.statusCode, 400, cwd);
      assert.equal(res.json().error.code, code, cwd);
    }
    assert.equal(f.queries.length, 0);
  });

  it('409 too_many_sessions when 5 sessions are busy', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await post({ cwd: p.dir, prompt: `p${i}` })).statusCode, 201);
    const res = await post({ cwd: p.dir, prompt: 'one more' });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error.code, 'too_many_sessions');
  });

  it('502 start_failed with the standard error shape and no stack trace', async () => {
    await t.cleanup();
    f = fakeSdk((q) => q.fail(new Error('internal detail at C:\\secret')));
    await boot();
    const res = await post({ cwd: p.dir, prompt: 'x' });
    assert.equal(res.statusCode, 502);
    const body = res.json();
    assert.deepEqual(Object.keys(body), ['error']);
    assert.equal(body.error.code, 'start_failed');
    assert.ok(!res.body.includes('secret') && !res.body.includes('    at '));
  });

  it('504 start_timeout when Claude never reports a session id', async () => {
    await t.cleanup();
    f = fakeSdk();
    await boot({ liveSessions: { startTimeoutMs: 30 } });
    const res = await post({ cwd: p.dir, prompt: 'x' });
    assert.equal(res.statusCode, 504);
    assert.equal(res.json().error.code, 'start_timeout');
  });

  it('module stop() closes the live sessions', async () => {
    await post({ cwd: p.dir, prompt: 'x' });
    await t.cleanup();
    assert.equal(f.queries[0].closed, true);
    assert.equal(services.live.get(SID1)?.status, 'stopped');
    // afterEach cleans up again: must be harmless.
  });
});
