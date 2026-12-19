import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { makeTestApp } from '../../../shared/testing.ts';
import { createClaudeModule } from '../index.ts';

type App = Awaited<ReturnType<typeof makeTestApp>>;
let t: App;
let clock: number;

beforeEach(async () => {
  clock = Date.UTC(2026, 0, 1);
  t = await makeTestApp(createClaudeModule({ now: () => new Date((clock += 1000)) }), { claudeProjectsDir: join('C:\\', 'nonexistent-pcr-test') });
});
afterEach(() => t.cleanup());

const post = (payload: unknown) => t.app.inject({ method: 'POST', url: '/api/claude/prompts', payload: payload as object });
const put = (id: string, payload: unknown) => t.app.inject({ method: 'PUT', url: `/api/claude/prompts/${id}`, payload: payload as object });
const del = (id: string) => t.app.inject({ method: 'DELETE', url: `/api/claude/prompts/${id}` });
const get = (url: string) => t.app.inject({ method: 'GET', url });
const MISSING = '00000000-0000-4000-8000-000000000000';

describe('POST /api/claude/prompts', () => {
  it('creates a prompt (201) and stores it in claude.prompts', async () => {
    const res = await post({ title: 'Daily review', text: 'Review yesterday’s commits', cwd: 'C:\\Users\\me\\app' });
    assert.equal(res.statusCode, 201);
    const p = res.json();
    assert.deepEqual(Object.keys(p).sort(), ['createdAt', 'cwd', 'id', 'text', 'title', 'updatedAt']);
    const stored = JSON.parse(await readFile(join(t.dataDir, 'claude.prompts.json'), 'utf8'));
    assert.deepEqual(stored, [p]);
    assert.ok(t.events.some((e) => e.topic === 'claude.prompts.changed'));
  });

  it('ignores client-supplied id, timestamps and lastUsedAt', async () => {
    const res = await post({ title: 't', text: 'x', id: MISSING, createdAt: '1999-01-01T00:00:00Z', lastUsedAt: '2999-01-01T00:00:00Z', admin: true });
    assert.equal(res.statusCode, 201);
    const p = res.json();
    assert.notEqual(p.id, MISSING);
    assert.notEqual(p.createdAt, '1999-01-01T00:00:00Z');
    assert.equal('lastUsedAt' in p, false);
    assert.equal('admin' in p, false);
  });

  it('validates title, text and cwd', async () => {
    const cases: [unknown, string][] = [
      [{ text: 'x' }, 'invalid_request'],
      [{ title: 'x' }, 'invalid_request'],
      [{ title: '', text: 'x' }, 'invalid_request'],
      [{ title: '   ', text: 'x' }, 'invalid_title'],
      [{ title: 'x'.repeat(121), text: 'x' }, 'invalid_title'],
      [{ title: 'x', text: 'y'.repeat(50_001) }, 'invalid_request'],
      [{ title: 'x', text: ' \n ' }, 'invalid_text'],
      [{ title: 'x', text: 'y', cwd: '\\\\server\\share' }, 'invalid_cwd'],
      [{ title: 'x', text: 'y', cwd: 'relative\\dir' }, 'invalid_cwd'],
      [{ title: 'x', text: 'y', cwd: { evil: 1 } }, 'invalid_request'],
      [[1, 2], 'invalid_request'],
    ];
    for (const [body, code] of cases) {
      const res = await post(body);
      assert.equal(res.statusCode, 400, JSON.stringify(body).slice(0, 80));
      assert.equal(res.json().error.code, code, JSON.stringify(body).slice(0, 80));
    }
    assert.equal((await post({ title: 'x'.repeat(120), text: 'y'.repeat(50_000) })).statusCode, 201);
    assert.deepEqual((await get('/api/claude/prompts')).json().items.length, 1);
  });

  it('rejects malformed JSON and non-JSON bodies with the standard error shape', async () => {
    const bad = await t.app.inject({ method: 'POST', url: '/api/claude/prompts', headers: { 'content-type': 'application/json' }, payload: '{"title":' });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, 'invalid_json');
    const text = await t.app.inject({ method: 'POST', url: '/api/claude/prompts', headers: { 'content-type': 'text/plain' }, payload: 'hi' });
    assert.equal(text.statusCode, 400);
    assert.equal(text.json().error.code, 'invalid_request');
    const xml = await t.app.inject({ method: 'POST', url: '/api/claude/prompts', headers: { 'content-type': 'application/xml' }, payload: '<a/>' });
    assert.equal(xml.statusCode, 415);
    assert.equal(xml.json().error.code, 'unsupported_media_type');
  });
});

describe('GET /api/claude/prompts', () => {
  it('lists newest first with pagination and search', async () => {
    for (const n of ['one', 'two', 'three']) await post({ title: n, text: `text ${n}` });
    const all = (await get('/api/claude/prompts')).json();
    assert.deepEqual(all.items.map((p: { title: string }) => p.title), ['three', 'two', 'one']);
    assert.equal(all.nextCursor, null);
    const p1 = (await get('/api/claude/prompts?limit=2')).json();
    assert.equal(p1.items.length, 2);
    const p2 = (await get(`/api/claude/prompts?limit=2&cursor=${p1.nextCursor}`)).json();
    assert.deepEqual(p2.items.map((p: { title: string }) => p.title), ['one']);
    assert.equal(p2.nextCursor, null);
    assert.deepEqual((await get('/api/claude/prompts?q=TEXT%20TW')).json().items.map((p: { title: string }) => p.title), ['two']);
    const badCursor = await get('/api/claude/prompts?cursor=xyz');
    assert.equal(badCursor.statusCode, 400);
    assert.equal(badCursor.json().error.code, 'invalid_cursor');
    assert.equal((await get('/api/claude/prompts?limit=0')).statusCode, 400);
  });

  it('returns an empty list when nothing is saved', async () => {
    assert.deepEqual((await get('/api/claude/prompts')).json(), { items: [], nextCursor: null });
  });

  it('GET /prompts/:id returns one prompt or 404', async () => {
    const p = (await post({ title: 'a', text: 'b' })).json();
    assert.deepEqual((await get(`/api/claude/prompts/${p.id}`)).json(), p);
    const missing = await get(`/api/claude/prompts/${MISSING}`);
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(missing.json(), { error: { code: 'not_found', message: 'Prompt not found' } });
  });
});

describe('PUT /api/claude/prompts/:id', () => {
  it('updates fields and moves the prompt to the top', async () => {
    const a = (await post({ title: 'a', text: 'a', cwd: 'C:\\a' })).json();
    await post({ title: 'b', text: 'b' });
    const res = await put(a.id, { title: 'a2', cwd: null });
    assert.equal(res.statusCode, 200);
    const u = res.json();
    assert.deepEqual([u.title, u.text, u.cwd, u.createdAt], ['a2', 'a', undefined, a.createdAt]);
    assert.ok(u.updatedAt > a.updatedAt);
    assert.deepEqual((await get('/api/claude/prompts')).json().items.map((p: { title: string }) => p.title), ['a2', 'b']);
  });

  it('rejects empty/invalid updates, unknown ids and malformed ids', async () => {
    const a = (await post({ title: 'a', text: 'a' })).json();
    assert.equal((await put(a.id, {})).json().error.code, 'invalid_request');
    assert.equal((await put(a.id, { id: MISSING })).statusCode, 400, 'only unknown fields = nothing to update');
    assert.equal((await put(a.id, { text: '' })).statusCode, 400);
    assert.equal((await put(a.id, { title: 'x'.repeat(121) })).json().error.code, 'invalid_title');
    assert.equal((await put(MISSING, { title: 'x' })).statusCode, 404);
    const badId = await put('..%2F..%2Fx', { title: 'x' });
    assert.equal(badId.statusCode, 400);
    assert.equal(badId.json().error.code, 'invalid_request');
    assert.equal((await get(`/api/claude/prompts/${a.id}`)).json().title, 'a');
  });
});

describe('DELETE /api/claude/prompts/:id', () => {
  it('deletes (204) then 404s', async () => {
    const a = (await post({ title: 'a', text: 'a' })).json();
    const res = await del(a.id);
    assert.equal(res.statusCode, 204);
    assert.equal(res.body, '');
    assert.equal((await del(a.id)).statusCode, 404);
    assert.equal((await del('not-a-uuid')).statusCode, 400);
  });
});

describe('errors', () => {
  it('a damaged store file gives 500 without leaking internals, and is not overwritten', async () => {
    const file = join(t.dataDir, 'claude.prompts.json');
    await writeFile(file, '{ this is not json', 'utf8');
    const res = await get('/api/claude/prompts');
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.json(), { error: { code: 'internal_error', message: 'Internal error' } });
    assert.ok(!res.body.includes('SyntaxError') && !res.body.includes('at '));
    assert.equal((await post({ title: 'a', text: 'b' })).statusCode, 500);
    assert.equal(await readFile(file, 'utf8'), '{ this is not json');
  });
});
