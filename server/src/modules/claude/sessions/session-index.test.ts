import assert from 'node:assert/strict';
import { appendFile, mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ApiError } from '../errors.ts';
import { decodeSessionCursor, encodeSessionCursor, projectName, SessionIndex } from './session-index.ts';
import { ID1, ID2, ID3, jsonl, makeProjectsDir, rec, type FakeProjects } from './test-fixtures.ts';
import type { LiveSessionState, SessionOverlay } from './types.ts';

const T = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString();

let p: FakeProjects;
let index: SessionIndex;
beforeEach(async () => {
  p = await makeProjectsDir();
  index = new SessionIndex({ projectsDir: p.dir, minRescanMs: 0 });
});
afterEach(() => p.cleanup());

function conversation(prompt: string, start: number, reply = 'Sure.') {
  return [
    rec.snapshot(),
    rec.meta('<system-reminder>ctx</system-reminder>', T(start)),
    rec.prompt(prompt, T(start)),
    rec.thinking(T(start + 1)),
    rec.tool('Bash', { command: 'ls' }, T(start + 1)),
    rec.toolResult(T(start + 1)),
    rec.text(reply, T(start + 2)),
    rec.aiTitle('AI title'),
  ];
}

describe('SessionIndex.list', () => {
  it('lists sessions newest first with the summary fields', async () => {
    await p.write('C--Users-me-proj', ID1, conversation('first task', 0, 'Old reply'));
    await p.write('C--Users-me-proj', ID2, conversation('second task', 10, 'New reply'));
    const page = await index.list({ limit: 10 });
    assert.equal(page.nextCursor, null);
    assert.deepEqual(page.items, [
      { id: ID2, cwd: 'C:\\Users\\me\\proj', project: 'proj', title: 'second task', lastMessage: 'New reply', updatedAt: T(12), status: 'idle' },
      { id: ID1, cwd: 'C:\\Users\\me\\proj', project: 'proj', title: 'first task', lastMessage: 'Old reply', updatedAt: T(2), status: 'idle' },
    ]);
  });

  it('title is the first real prompt (not meta, commands or notifications), collapsed and ≤120 chars', async () => {
    const long = `  Please\n\nrefactor ${'the module '.repeat(30)}`;
    await p.write('f', ID1, [
      rec.prompt('<command-name>/clear</command-name>', T(0)),
      rec.prompt('<task-notification>x</task-notification>', T(0), { origin: { kind: 'task-notification' } }),
      rec.prompt(long, T(1)),
      rec.prompt('second prompt', T(2)),
    ]);
    const [s] = (await index.list({ limit: 5 })).items;
    assert.equal([...s.title].length, 120);
    assert.ok(s.title.startsWith('Please refactor the module'));
    assert.ok(s.title.endsWith('…'));
    assert.equal(s.lastMessage, 'second prompt');
  });

  it('falls back to the AI title, then the first command, when there is no real prompt', async () => {
    await p.write('f', ID1, [rec.text('hello', T(0)), rec.aiTitle('Generated title')]);
    await p.write('f', ID2, [rec.prompt('<command-name>/init</command-name>', T(1))]);
    const items = (await index.list({ limit: 5 })).items;
    assert.equal(items.find((s) => s.id === ID1)?.title, 'Generated title');
    assert.equal(items.find((s) => s.id === ID2)?.title, '/init');
  });

  it('lastMessage is the newest user/assistant text, ≤200 chars, ignoring tools and noise', async () => {
    await p.write('f', ID1, [
      rec.prompt('go', T(0)),
      rec.text(`Result: ${'word '.repeat(100)}`, T(1)),
      rec.tool('Read', { file_path: 'x' }, T(2)),
      rec.toolResult(T(3)),
      rec.system('turn_duration', T(4)),
    ]);
    const [s] = (await index.list({ limit: 5 })).items;
    assert.ok(s.lastMessage.startsWith('Result: word'));
    assert.equal([...s.lastMessage].length, 200);
    assert.equal(s.updatedAt, T(4));
  });

  it('hides transcripts without conversation and ignores other files, bad names and subfolders', async () => {
    await p.write('f', ID1, [rec.snapshot(), rec.meta('x', T(0)), rec.aiTitle('t')]);
    await p.write('f', ID2, conversation('real', 0));
    await p.write('f', 'bad name!', conversation('nope', 0));
    await writeFile(join(p.dir, 'f', 'notes.txt'), 'hi');
    await mkdir(join(p.dir, 'f', ID2, 'subagents'), { recursive: true });
    await writeFile(join(p.dir, 'f', ID2, 'subagents', `${ID3}.jsonl`), jsonl(conversation('sub', 0)));
    await writeFile(join(p.dir, `${ID3}.jsonl`), jsonl(conversation('top-level file', 0)));
    assert.deepEqual((await index.list({ limit: 10 })).items.map((s) => s.id), [ID2]);
  });

  it('returns an empty list when the projects folder does not exist', async () => {
    const missing = new SessionIndex({ projectsDir: join(p.dir, 'does-not-exist'), minRescanMs: 0 });
    assert.deepEqual(await missing.list({ limit: 10 }), { items: [], nextCursor: null });
  });

  it('survives corrupt lines and empty files', async () => {
    await p.write('f', ID1, `garbage\n${JSON.stringify(rec.prompt('ok prompt', T(0)))}\n{"broken":\n`);
    await p.write('f', ID2, '');
    const items = (await index.list({ limit: 10 })).items;
    assert.deepEqual(items.map((s) => [s.id, s.title]), [[ID1, 'ok prompt']]);
  });

  it('uses the file mtime when no record has a timestamp, and the folder name when there is no cwd', async () => {
    const file = await p.write('C--weird', ID1, [{ type: 'user', message: { content: 'no time' } }]);
    const when = new Date('2025-05-05T05:05:05.000Z');
    await utimes(file, when, when);
    const [s] = (await index.list({ limit: 1 })).items;
    assert.equal(s.updatedAt, when.toISOString());
    assert.equal(s.cwd, null);
    assert.equal(s.project, 'C--weird');
  });

  it('paginates with an opaque cursor', async () => {
    const ids = Array.from({ length: 5 }, (_, i) => `aaaaaaaa-0000-4000-8000-00000000000${i}`);
    for (const [i, id] of ids.entries()) await p.write('f', id, [rec.prompt(`p${i}`, T(i))]);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await index.list({ limit: 2, cursor });
      seen.push(...page.items.map((s) => s.title));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    assert.deepEqual(seen, ['p4', 'p3', 'p2', 'p1', 'p0']);
    assert.equal(pages, 3);
  });

  it('keeps ties in a stable order across pages', async () => {
    for (const id of [ID3, ID1, ID2]) await p.write('f', id, [rec.prompt(id, T(0))]);
    const a = await index.list({ limit: 2 });
    const b = await index.list({ limit: 2, cursor: a.nextCursor! });
    assert.deepEqual([...a.items, ...b.items].map((s) => s.id), [ID1, ID2, ID3]);
  });

  it('rejects a tampered cursor with invalid_cursor', async () => {
    for (const bad of ['%%%', Buffer.from('{"x":1}').toString('base64url'), Buffer.from('[1,2]').toString('base64url')]) {
      await assert.rejects(index.list({ limit: 5, cursor: bad }), (e: unknown) => e instanceof ApiError && e.code === 'invalid_cursor' && e.statusCode === 400);
    }
    assert.deepEqual(decodeSessionCursor(encodeSessionCursor({ updatedAt: T(1), id: ID1 })), { updatedAt: T(1), id: ID1 });
  });

  it('searches title, last message, project, cwd and id case-insensitively', async () => {
    await p.write('f', ID1, conversation('Fix LOGIN page', 0, 'done'));
    await p.write('f', ID2, conversation('write docs', 5, 'Docs written'));
    assert.deepEqual((await index.list({ limit: 5, q: 'login' })).items.map((s) => s.id), [ID1]);
    assert.deepEqual((await index.list({ limit: 5, q: 'DOCS WRITTEN' })).items.map((s) => s.id), [ID2]);
    assert.equal((await index.list({ limit: 5, q: 'proj' })).items.length, 2);
    assert.equal((await index.list({ limit: 5, q: '   ' })).items.length, 2);
    assert.equal((await index.list({ limit: 5, q: 'zzz' })).items.length, 0);
  });

  it('keeps the newest copy when the same session id exists in two folders', async () => {
    await p.write('a', ID1, conversation('older copy', 0));
    await p.write('b', ID1, conversation('newer copy', 30));
    const items = (await index.list({ limit: 5 })).items;
    assert.deepEqual(items.map((s) => s.title), ['newer copy']);
  });
});

describe('SessionIndex caching', () => {
  it('does not re-read a file whose mtime and size are unchanged', async () => {
    const fixed = new Date('2025-06-01T12:00:00.000Z'); // whole seconds survive utimes exactly
    const file = await p.write('f', ID1, [rec.prompt('aaaa', T(0))]);
    await utimes(file, fixed, fixed);
    assert.equal((await index.list({ limit: 1 })).items[0].title, 'aaaa');
    const st = await stat(file);
    await writeFile(file, jsonl([rec.prompt('bbbb', T(0))])); // same length (uuids are fixed-width)
    assert.equal((await stat(file)).size, st.size);
    await utimes(file, fixed, fixed);
    assert.equal((await index.list({ limit: 1 })).items[0].title, 'aaaa', 'served from cache');
    await utimes(file, fixed, new Date(fixed.getTime() + 5000));
    assert.equal((await index.list({ limit: 1 })).items[0].title, 'bbbb', 're-read after mtime change');
  });

  it('picks up appended lines: new last message and time, same title', async () => {
    const file = await p.write('f', ID1, conversation('start', 0, 'first reply'));
    assert.equal((await index.list({ limit: 1 })).items[0].lastMessage, 'first reply');
    await appendFile(file, jsonl([rec.prompt('follow up', T(20)), rec.text('second reply', T(21))]));
    const [s] = (await index.list({ limit: 1 })).items;
    assert.deepEqual([s.title, s.lastMessage, s.updatedAt], ['start', 'second reply', T(21)]);
  });

  it('a long session whose last 4 MB are only tool output does not report its first prompt as lastMessage', async () => {
    const big = (at: string) => rec.userBlocks([{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(100_000) }], at);
    await p.write('f', ID1, [
      rec.prompt('first prompt', T(0)),
      ...Array.from({ length: 5 }, () => big(T(1))), // ~0.5 MB
      rec.text('latest reply', T(2)),
      ...Array.from({ length: 45 }, () => big(T(3))), // ~4.5 MB of tool output at the end
    ]);
    const [s] = (await index.list({ limit: 1 })).items;
    assert.deepEqual([s.title, s.lastMessage, s.updatedAt], ['first prompt', 'latest reply', T(3)]);
  });

  it('throttles directory rescans, but a lookup of an unknown id rescans', async () => {
    let now = 10_000;
    const throttled = new SessionIndex({ projectsDir: p.dir, minRescanMs: 60_000, now: () => now });
    await p.write('f', ID1, conversation('one', 0));
    assert.equal((await throttled.list({ limit: 5 })).items.length, 1);
    await p.write('f', ID2, conversation('two', 5));
    assert.equal((await throttled.list({ limit: 5 })).items.length, 1, 'still throttled');
    now += 1000;
    assert.equal((await throttled.get(ID2))?.title, 'two', 'unknown id forces a rescan');
    assert.equal((await throttled.list({ limit: 5 })).items.length, 2);
  });
});

describe('SessionIndex overlay (live sessions)', () => {
  function overlay(states: LiveSessionState[]): SessionOverlay {
    return { get: (id) => states.find((s) => s.id === id), list: () => states };
  }

  it('overlays live status onto history and adds live-only sessions', async () => {
    await p.write('f', ID1, conversation('history', 0, 'old'));
    index.setOverlay(
      overlay([
        { id: ID1, cwd: 'C:\\x', status: 'running', updatedAt: T(50), lastMessage: 'working…' },
        { id: ID2, cwd: 'C:\\Users\\me\\newproj', status: 'waiting_approval', updatedAt: T(40), title: 'brand new' },
      ]),
    );
    const items = (await index.list({ limit: 5 })).items;
    assert.deepEqual(
      items.map((s) => [s.id, s.status, s.updatedAt, s.title, s.lastMessage, s.project]),
      [
        [ID1, 'running', T(50), 'history', 'working…', 'proj'],
        [ID2, 'waiting_approval', T(40), 'brand new', '', 'newproj'],
      ],
    );
    assert.equal((await index.get(ID2))?.status, 'waiting_approval');
    index.setOverlay(null);
    assert.deepEqual((await index.list({ limit: 5 })).items.map((s) => s.status), ['idle']);
  });
});

describe('SessionIndex.messages', () => {
  async function seed() {
    const records = [
      rec.prompt('q1', T(0)),
      rec.text('a1', T(1)),
      rec.tool('Edit', { file_path: 'C:\\p\\x.ts', old_string: 'a', new_string: 'b' }, T(2)),
      rec.toolResult(T(2)),
      rec.prompt('sub', T(3), { isSidechain: true }),
      rec.prompt('q2', T(4)),
      rec.text('a2', T(5)),
    ];
    const file = await p.write('f', ID1, records);
    return { records, file };
  }

  it('returns normalized messages oldest→newest, paginated from the end', async () => {
    await seed();
    const last = await index.messages(ID1, { limit: 2 });
    assert.deepEqual(last?.items.map((m) => m.text), ['q2', 'a2']);
    assert.ok(last?.nextCursor);
    const prev = await index.messages(ID1, { limit: 2, before: last!.nextCursor! });
    assert.deepEqual(prev?.items.map((m) => [m.role, m.text, m.toolName, m.toolInput]), [
      ['assistant', 'a1', undefined, undefined],
      ['tool', 'Edit: C:\\p\\x.ts', 'Edit', 'C:\\p\\x.ts'],
    ]);
    const first = await index.messages(ID1, { limit: 2, before: prev!.nextCursor! });
    assert.deepEqual(first, { items: [{ id: first!.items[0].id, role: 'user', text: 'q1', at: T(0) }], nextCursor: null });
  });

  it('returns everything with no cursor when the limit covers it', async () => {
    await seed();
    const all = await index.messages(ID1, { limit: 100 });
    assert.equal(all?.items.length, 5);
    assert.equal(all?.nextCursor, null);
  });

  it('rejects an unknown "before" id and returns null for unknown or malformed session ids', async () => {
    await seed();
    await assert.rejects(index.messages(ID1, { limit: 5, before: 'nope' }), (e: unknown) => e instanceof ApiError && e.code === 'invalid_cursor');
    assert.equal(await index.messages(ID2, { limit: 5 }), null);
    for (const bad of ['..', '../f/' + ID1, '..\\f\\' + ID1, ID1 + '.jsonl', '', 'a/b']) {
      assert.equal(await index.messages(bad, { limit: 5 }), null, bad);
      assert.equal(await index.get(bad), null, bad);
      assert.equal(await index.locate(bad), null, bad);
    }
  });

  it('extends the cached list when the transcript grows, and rebuilds when it is rewritten', async () => {
    const { file } = await seed();
    assert.equal((await index.messages(ID1, { limit: 100 }))?.items.length, 5);
    await appendFile(file, jsonl([rec.prompt('q3', T(6))]));
    assert.deepEqual((await index.messages(ID1, { limit: 2 }))?.items.map((m) => m.text), ['a2', 'q3']);
    await writeFile(file, jsonl([rec.prompt('only', T(9))]));
    assert.deepEqual((await index.messages(ID1, { limit: 100 }))?.items.map((m) => m.text), ['only']);
  });

  it('drops messages a later record supersedes', async () => {
    const r = rec.text('draft answer', T(1));
    await p.write('f', ID1, [rec.prompt('q', T(0)), r, { ...rec.text('final answer', T(2)), supersedesUuids: [r.uuid] }]);
    assert.deepEqual((await index.messages(ID1, { limit: 10 }))?.items.map((m) => m.text), ['q', 'final answer']);
  });

  it('returns null if the file disappears after indexing', async () => {
    const { file } = await seed();
    await index.list({ limit: 1 });
    const { rm } = await import('node:fs/promises');
    await rm(file);
    assert.equal(await index.messages(ID1, { limit: 5 }), null);
  });

  it('locate() reports the file and original cwd', async () => {
    const { file } = await seed();
    assert.deepEqual(await index.locate(ID1), { file, cwd: 'C:\\Users\\me\\proj' });
  });
});

describe('read-only guarantee', () => {
  it('never modifies transcript files or creates files in the projects folder', async () => {
    const file = await p.write('f', ID1, conversation('readonly', 0));
    const before = await readFile(file);
    const old = new Date('2024-01-01T00:00:00Z');
    await utimes(file, old, old);
    await index.list({ limit: 5, q: 'read' });
    await index.messages(ID1, { limit: 5 });
    await index.get(ID1);
    assert.deepEqual(await readFile(file), before);
    assert.equal((await stat(file)).mtimeMs, old.getTime());
    const { readdir } = await import('node:fs/promises');
    assert.deepEqual(await readdir(join(p.dir, 'f')), [`${ID1}.jsonl`]);
  });
});

describe('projectName', () => {
  it('takes the last folder of a Windows or POSIX path', () => {
    assert.equal(projectName('C:\\Users\\me\\app\\'), 'app');
    assert.equal(projectName('C:/Users/me/web'), 'web');
    assert.equal(projectName('/home/me/x'), 'x');
    assert.equal(projectName('C:\\'), null);
    assert.equal(projectName(null), null);
  });
});
