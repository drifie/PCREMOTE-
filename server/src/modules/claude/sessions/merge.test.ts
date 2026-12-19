import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeMessages } from './session-index.ts';
import type { SessionMessage } from './types.ts';

const m = (id: string, text = id): SessionMessage => ({ id, role: 'assistant', text, at: '2026-12-18T10:00:00.000Z' });
/** A message at minute `min` of the conversation. */
const at = (id: string, min: number, role: SessionMessage['role'] = 'assistant'): SessionMessage => ({
  id,
  role,
  text: id,
  at: `2026-12-18T10:${String(min).padStart(2, '0')}:00.000Z`,
});
const ids = (list: SessionMessage[]) => list.map((x) => x.id);

describe('mergeMessages (history + live)', () => {
  it('appends the live messages the transcript does not have yet, in order', () => {
    const history = [m('a'), m('b')];
    assert.deepEqual(mergeMessages(history, [m('b', 'live b'), m('c'), m('d')]).map((x) => x.text), ['a', 'b', 'c', 'd']);
  });

  it('history wins for messages it already has (same id)', () => {
    const out = mergeMessages([m('a', 'from disk')], [m('a', 'from live')]);
    assert.deepEqual(out.map((x) => x.text), ['from disk']);
  });

  it('handles empty sides and never mutates its inputs', () => {
    const history = [m('a')];
    const live = [m('b')];
    assert.equal(mergeMessages(history, []), history);
    assert.deepEqual(mergeMessages([], live), live);
    assert.notEqual(mergeMessages([], live), live);
    mergeMessages(history, live);
    assert.deepEqual(history.map((x) => x.id), ['a']);
    assert.deepEqual(live.map((x) => x.id), ['b']);
  });

  it('the error of a failed turn stays between that turn and the next (resumed from the phone)', () => {
    // Turn 1 failed: its system message never reaches the transcript. Turn 2 followed in the same live buffer.
    const err = at('err1', 2, 'system');
    const live = [at('u1', 0, 'user'), at('a1', 1), err, at('u2', 3, 'user'), at('a2', 4)];
    const history = [at('u1', 0, 'user'), at('a1', 1), at('u2', 3, 'user'), at('a2', 4)];
    assert.deepEqual(ids(mergeMessages(history, live)), ['u1', 'a1', 'err1', 'u2', 'a2']);
    // Later turns written to the transcript keep it in place too.
    assert.deepEqual(ids(mergeMessages([...history, at('u3', 5, 'user'), at('a3', 6)], live)), ['u1', 'a1', 'err1', 'u2', 'a2', 'u3', 'a3']);
  });

  it('…and when the session was continued in the desktop terminal (turn 2 only in the transcript)', () => {
    const live = [at('u1', 0, 'user'), at('a1', 1), at('stop', 2, 'system')];
    const history = [at('u1', 0, 'user'), at('a1', 1), at('tool1', 1, 'tool'), at('u2', 3, 'user'), at('a2', 4)];
    // History-only messages in the gap are ordered by time: the tool output (older) first, turn 2 after.
    assert.deepEqual(ids(mergeMessages(history, live)), ['u1', 'a1', 'tool1', 'stop', 'u2', 'a2']);
  });

  it('live messages Claude Code has not written yet come last, after older history; pagination sees one order', () => {
    const history = [at('old1', 0, 'user'), at('old2', 1)];
    const live = [at('q', 5, 'user'), at('r', 6)];
    assert.deepEqual(ids(mergeMessages(history, live)), ['old1', 'old2', 'q', 'r']);
    // A live buffer that starts with messages before any shared one.
    assert.deepEqual(ids(mergeMessages([at('a', 0), at('b', 3)], [at('x', 1, 'system'), at('b', 3)])), ['a', 'x', 'b']);
  });
});
