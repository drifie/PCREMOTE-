import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { makeTestApp } from '../../../shared/testing.ts';
import { createClaudeModule } from '../index.ts';
import { ID1, ID2, makeProjectsDir, rec, type FakeProjects } from './test-fixtures.ts';

const T = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString();

let p: FakeProjects;
let app: FastifyInstance;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  p = await makeProjectsDir();
  await p.write('C--Users-me-proj', ID1, [rec.prompt('hello there', T(0)), rec.text('hi!', T(1)), rec.tool('Bash', { command: 'dir' }, T(2))]);
  await p.write('C--Users-me-proj', ID2, [rec.prompt('newer one', T(5)), rec.text('ok', T(6))]);
  const t = await makeTestApp(createClaudeModule({ sessionIndex: { minRescanMs: 0 } }), { claudeProjectsDir: p.dir });
  app = t.app;
  cleanup = t.cleanup;
});
afterEach(async () => {
  await cleanup();
  await p.cleanup();
});

const get = (url: string) => app.inject({ method: 'GET', url });

describe('GET /api/claude/sessions', () => {
  it('lists sessions newest first', async () => {
    const res = await get('/api/claude/sessions');
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.deepEqual(body.items.map((s: { id: string }) => s.id), [ID2, ID1]);
    assert.equal(body.nextCursor, null);
    assert.deepEqual(Object.keys(body.items[0]).sort(), ['cwd', 'id', 'lastMessage', 'project', 'status', 'title', 'updatedAt']);
  });

  it('supports limit, cursor and q', async () => {
    const first = (await get('/api/claude/sessions?limit=1')).json();
    assert.equal(first.items.length, 1);
    const second = (await get(`/api/claude/sessions?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).json();
    assert.deepEqual(second.items.map((s: { id: string }) => s.id), [ID1]);
    assert.equal(second.nextCursor, null);
    const found = (await get('/api/claude/sessions?q=HELLO')).json();
    assert.deepEqual(found.items.map((s: { id: string }) => s.id), [ID1]);
  });

  it('validates the query with the standard error shape', async () => {
    for (const qs of ['limit=0', 'limit=101', 'limit=abc', `q=${'x'.repeat(201)}`]) {
      const res = await get(`/api/claude/sessions?${qs}`);
      assert.equal(res.statusCode, 400, qs);
      assert.equal(res.json().error.code, 'invalid_request', qs);
      assert.equal(typeof res.json().error.message, 'string');
    }
    const bad = await get('/api/claude/sessions?cursor=not-a-cursor');
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, 'invalid_cursor');
  });
});

describe('GET /api/claude/sessions/:id', () => {
  it('returns one session or 404', async () => {
    const ok = await get(`/api/claude/sessions/${ID1}`);
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json().title, 'hello there');
    const missing = await get('/api/claude/sessions/99999999-9999-4999-8999-999999999999');
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(missing.json(), { error: { code: 'not_found', message: 'Session not found' } });
  });
});

describe('GET /api/claude/sessions/:id/messages', () => {
  it('returns normalized messages with pagination from the end', async () => {
    const res = await get(`/api/claude/sessions/${ID1}/messages?limit=2`);
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.deepEqual(body.items.map((m: { role: string }) => m.role), ['assistant', 'tool']);
    assert.equal(body.items[1].toolName, 'Bash');
    assert.equal(body.items[1].toolInput, 'dir');
    const older = (await get(`/api/claude/sessions/${ID1}/messages?limit=2&before=${encodeURIComponent(body.nextCursor)}`)).json();
    assert.deepEqual(older, { items: [{ id: older.items[0].id, role: 'user', text: 'hello there', at: T(0) }], nextCursor: null });
  });

  it('404s for unknown sessions and 400s for an unknown "before"', async () => {
    assert.equal((await get('/api/claude/sessions/99999999-9999-4999-8999-999999999999/messages')).statusCode, 404);
    const res = await get(`/api/claude/sessions/${ID1}/messages?before=zzz`);
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error.code, 'invalid_cursor');
    assert.equal((await get(`/api/claude/sessions/${ID1}/messages?limit=501`)).statusCode, 400);
  });

  it('rejects path-traversal style ids before touching the disk', async () => {
    for (const id of ['..', '..%2F..%2Fsecret', '..%5C..%5Csecret', `${ID1}.jsonl`, `%2E%2E`, 'a%00b']) {
      const res = await get(`/api/claude/sessions/${id}/messages`);
      assert.ok(res.statusCode === 400 || res.statusCode === 404, `${id} → ${res.statusCode}`);
      assert.ok(!('items' in res.json()), id);
    }
  });
});
