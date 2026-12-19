import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { makeTestContext, type TestContext } from '../../../shared/testing.ts';
import { ApiError } from '../errors.ts';
import { comparePrompts, PromptLibrary } from './prompt-library.ts';
import { PROMPT_STORE, type Prompt } from './types.ts';

let t: TestContext;
let clock: number;
const now = () => new Date(clock);
const tick = (ms = 1000) => {
  clock += ms;
};
const make = (opts: { maxPrompts?: number } = {}) => new PromptLibrary(t.ctx.store<unknown>(PROMPT_STORE, () => []), { now, bus: t.ctx.bus, ...opts });

beforeEach(async () => {
  t = await makeTestContext();
  clock = Date.UTC(2026, 0, 1);
});
afterEach(() => t.cleanup());

describe('PromptLibrary', () => {
  it('creates, persists and reads back a prompt', async () => {
    const lib = make();
    const p = await lib.create({ title: ' Review ', text: 'Review the diff', cwd: 'c:/Users/me/app' });
    assert.match(p.id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(p, { id: p.id, title: 'Review', text: 'Review the diff', cwd: 'C:\\Users\\me\\app', createdAt: now().toISOString(), updatedAt: now().toISOString() });
    const reopened = make();
    assert.deepEqual(await reopened.get(p.id), p);
    const file = JSON.parse(await readFile(t.ctx.store(PROMPT_STORE, () => []).file, 'utf8'));
    assert.deepEqual(file, [p]);
    assert.deepEqual(t.events.map((e) => [e.topic, e.data]), [['claude.prompts.changed', { action: 'created', id: p.id }]]);
  });

  it('omits cwd when not given', async () => {
    const p = await make().create({ title: 'a', text: 'b', cwd: null });
    assert.equal('cwd' in p, false);
  });

  it('validates on create', async () => {
    const lib = make();
    await assert.rejects(lib.create({ title: '', text: 'x' }), (e: unknown) => e instanceof ApiError && e.code === 'invalid_title');
    await assert.rejects(lib.create({ title: 'x', text: '  ' }), (e: unknown) => e instanceof ApiError && e.code === 'invalid_text');
    await assert.rejects(lib.create({ title: 'x', text: 'y', cwd: '\\\\evil\\share' }), (e: unknown) => e instanceof ApiError && e.code === 'invalid_cwd');
    assert.deepEqual(await lib.list(), []);
  });

  it('updates fields partially, bumps updatedAt, clears cwd with null', async () => {
    const lib = make();
    const p = await lib.create({ title: 'a', text: 'b', cwd: 'C:\\x' });
    tick();
    const u = await lib.update(p.id, { text: 'new text' });
    assert.deepEqual(u, { ...p, text: 'new text', updatedAt: now().toISOString() });
    tick();
    const c = await lib.update(p.id, { cwd: null });
    assert.equal(c && 'cwd' in c, false);
    assert.equal(c?.createdAt, p.createdAt);
    const c2 = await lib.update(p.id, { title: 'T', cwd: 'D:\\y' });
    assert.deepEqual([c2?.title, c2?.cwd], ['T', 'D:\\y']);
  });

  it('rejects an empty update and returns null for unknown ids without writing', async () => {
    const lib = make();
    const p = await lib.create({ title: 'a', text: 'b' });
    await assert.rejects(lib.update(p.id, {}), (e: unknown) => e instanceof ApiError && e.code === 'invalid_request');
    const file = t.ctx.store(PROMPT_STORE, () => []).file;
    const before = await readFile(file, 'utf8');
    assert.equal(await lib.update('00000000-0000-4000-8000-000000000000', { title: 'x' }), null);
    assert.equal(await lib.markUsed('00000000-0000-4000-8000-000000000000'), null);
    assert.equal(await lib.remove('00000000-0000-4000-8000-000000000000'), false);
    assert.equal(await readFile(file, 'utf8'), before);
  });

  it('removes prompts', async () => {
    const lib = make();
    const a = await lib.create({ title: 'a', text: 'a' });
    const b = await lib.create({ title: 'b', text: 'b' });
    assert.equal(await lib.remove(a.id), true);
    assert.deepEqual((await lib.list()).map((p) => p.id), [b.id]);
    assert.equal(t.events.at(-1)?.topic, 'claude.prompts.changed');
    assert.deepEqual(t.events.at(-1)?.data, { action: 'deleted', id: a.id });
  });

  it('sorts by the later of lastUsedAt / updatedAt, newest first', async () => {
    const lib = make();
    const a = await lib.create({ title: 'a', text: 'a' });
    tick();
    const b = await lib.create({ title: 'b', text: 'b' });
    tick();
    const c = await lib.create({ title: 'c', text: 'c' });
    assert.deepEqual((await lib.list()).map((p) => p.title), ['c', 'b', 'a']);
    tick();
    const used = await lib.markUsed(a.id);
    assert.equal(used?.lastUsedAt, now().toISOString());
    assert.equal(used?.updatedAt, a.updatedAt, 'using a prompt does not count as editing it');
    assert.deepEqual((await lib.list()).map((p) => p.title), ['a', 'c', 'b']);
    tick();
    await lib.update(b.id, { title: 'b2' });
    assert.deepEqual((await lib.list()).map((p) => p.title), ['b2', 'a', 'c']);
    assert.ok(c);
  });

  it('comparePrompts breaks ties by createdAt then id', () => {
    const base: Prompt = { id: 'b', title: '', text: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' };
    const newer = { ...base, id: 'c', createdAt: '2026-01-01T01:00:00.000Z' };
    const sameA = { ...base, id: 'a' };
    assert.deepEqual([base, newer, sameA].sort(comparePrompts).map((p) => p.id), ['c', 'a', 'b']);
  });

  it('searches title and text', async () => {
    const lib = make();
    await lib.create({ title: 'Deploy', text: 'run the deploy script' });
    await lib.create({ title: 'Review', text: 'look at the PR' });
    assert.deepEqual((await lib.list('PR')).map((p) => p.title), ['Review']);
    assert.deepEqual((await lib.list('deploy')).map((p) => p.title), ['Deploy']);
  });

  it('enforces the maximum number of prompts', async () => {
    const lib = make({ maxPrompts: 2 });
    await lib.create({ title: 'a', text: 'a' });
    await lib.create({ title: 'b', text: 'b' });
    await assert.rejects(lib.create({ title: 'c', text: 'c' }), (e: unknown) => e instanceof ApiError && e.statusCode === 409 && e.code === 'limit_reached');
  });

  it('serializes concurrent creates without losing any', async () => {
    const lib = make();
    await Promise.all(Array.from({ length: 20 }, (_, i) => lib.create({ title: `p${i}`, text: 'x' })));
    assert.equal((await lib.list()).length, 20);
  });

  it('refuses to work on (and never overwrites) a store that is not an array', async () => {
    const file = t.ctx.store(PROMPT_STORE, () => []).file;
    await writeFile(file, '{"oops":true}', 'utf8');
    const lib = make();
    await assert.rejects(lib.list(), (e: unknown) => e instanceof ApiError && e.statusCode === 500 && e.code === 'store_corrupt');
    await assert.rejects(lib.create({ title: 'a', text: 'b' }), (e: unknown) => e instanceof ApiError && e.code === 'store_corrupt');
    assert.equal(await readFile(file, 'utf8'), '{"oops":true}');
  });

  it('ignores malformed entries but keeps them in the file', async () => {
    const file = t.ctx.store(PROMPT_STORE, () => []).file;
    await writeFile(file, JSON.stringify([{ junk: 1 }, 'str']), 'utf8');
    const lib = make();
    assert.deepEqual(await lib.list(), []);
    const p = await lib.create({ title: 'a', text: 'b' });
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [{ junk: 1 }, 'str', p]);
  });
});
