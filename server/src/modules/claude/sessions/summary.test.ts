import assert from 'node:assert/strict';
import { stat, utimes } from 'node:fs/promises';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { pickLastMessage, pickUpdatedAt, scanHead, scanTailFor, type HeadInfo } from './summary.ts';
import { ID1, makeProjectsDir, rec, type FakeProjects } from './test-fixtures.ts';

const T = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString();
/** A tool_result line of roughly `bytes` bytes (no user/assistant text). */
const bigToolResult = (bytes: number, at: string) =>
  rec.userBlocks([{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(bytes) }], at);

let p: FakeProjects;
beforeEach(async () => {
  p = await makeProjectsDir();
});
afterEach(() => p.cleanup());

describe('scanHead', () => {
  it('complete=true when it stopped early on the first prompt and cwd', async () => {
    const file = await p.write('f', ID1, [rec.prompt('first', T(0)), rec.text('reply', T(1))]);
    const head = await scanHead(file);
    assert.equal(head.complete, true);
    assert.equal(head.firstPrompt, 'first');
    assert.equal(head.lastText, 'first', 'stopped before the reply');
  });

  it('complete=false when it read the whole file without a prompt; lastText is then the newest text', async () => {
    const file = await p.write('f', ID1, [rec.text('a', T(0)), rec.text('b', T(1))]);
    const head = await scanHead(file);
    assert.equal(head.complete, false);
    assert.equal(head.lastText, 'b');
  });
});

describe('pickLastMessage', () => {
  const head = (complete: boolean): HeadInfo => ({
    cwd: null,
    firstPrompt: complete ? 'first prompt' : null,
    firstCommand: null,
    titleHint: null,
    hasMessages: true,
    lastText: 'first prompt',
    lastTimestamp: null,
    complete,
  });
  const noMsg = { lastMessage: null, lastTimestamp: null, aiTitle: null };

  it('prefers the tail message', () => {
    assert.equal(pickLastMessage(head(true), { ...noMsg, lastMessage: 'newest' }), 'newest');
  });
  it('never reports the stale head text of an early-stopped head', () => {
    assert.equal(pickLastMessage(head(true), noMsg), '');
  });
  it('uses the head text when the head read the whole file', () => {
    assert.equal(pickLastMessage(head(false), noMsg), 'first prompt');
  });
});

describe('scanTailFor', () => {
  it('retries once with a wider window when the first one holds only tool output', async () => {
    const file = await p.write('f', ID1, [
      rec.prompt('first prompt', T(0)),
      bigToolResult(20_000, T(1)),
      rec.text('latest reply', T(2)),
      bigToolResult(20_000, T(3)),
      bigToolResult(20_000, T(4)),
    ]);
    const { size } = await stat(file);
    const head = await scanHead(file);
    const tail = await scanTailFor(head, file, size, 30_000, 60_000);
    assert.equal(tail.lastMessage, 'latest reply');
    assert.equal(tail.lastTimestamp, T(4));
    assert.equal(pickLastMessage(head, tail), 'latest reply');
  });

  it('gives no message (not the first prompt) when even the wider window holds none', async () => {
    const file = await p.write('f', ID1, [
      rec.prompt('first prompt', T(0)),
      rec.text('old reply', T(1)),
      ...Array.from({ length: 5 }, (_, i) => bigToolResult(20_000, T(2 + i))),
    ]);
    const { size } = await stat(file);
    const head = await scanHead(file);
    const tail = await scanTailFor(head, file, size, 30_000, 60_000);
    assert.equal(tail.lastMessage, null);
    assert.equal(tail.lastTimestamp, T(6));
    assert.equal(pickLastMessage(head, tail), '');
  });
});

describe('pickUpdatedAt', () => {
  const head = (complete: boolean): HeadInfo => ({
    cwd: null,
    firstPrompt: complete ? 'first prompt' : null,
    firstCommand: null,
    titleHint: null,
    hasMessages: true,
    lastText: 'first prompt',
    lastTimestamp: T(0),
    complete,
  });
  const noTs = { lastMessage: null, lastTimestamp: null, aiTitle: null };
  const mtimeMs = Date.UTC(2026, 0, 5, 8, 0);

  it('prefers the tail timestamp', () => {
    assert.equal(pickUpdatedAt(head(true), { ...noTs, lastTimestamp: T(30) }, mtimeMs), T(30));
  });
  it('never reports the first-prompt time of an early-stopped head; uses the mtime', () => {
    assert.equal(pickUpdatedAt(head(true), noTs, mtimeMs), new Date(mtimeMs).toISOString());
  });
  it('uses the head timestamp when the head read the whole file', () => {
    assert.equal(pickUpdatedAt(head(false), noTs, mtimeMs), T(0));
  });

  it('reports the file mtime when the last line is bigger than both tail windows', async () => {
    const file = await p.write('f', ID1, [
      rec.prompt('first prompt', T(0)),
      rec.text('reply', T(120)),
      bigToolResult(100_000, new Date(Date.UTC(2026, 0, 5)).toISOString()),
    ]);
    await utimes(file, new Date(mtimeMs), new Date(mtimeMs));
    const st = await stat(file);
    const head = await scanHead(file);
    assert.equal(head.complete, true);
    assert.equal(head.lastTimestamp, T(0));
    const tail = await scanTailFor(head, file, st.size, 30_000, 60_000);
    assert.equal(tail.lastTimestamp, null, 'no complete line fits in either window');
    assert.equal(pickUpdatedAt(head, tail, st.mtimeMs), new Date(mtimeMs).toISOString());
  });
});
