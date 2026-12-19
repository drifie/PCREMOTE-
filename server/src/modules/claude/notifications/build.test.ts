import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SID1 } from '../live/fake-query.ts';
import {
  APPROVAL_TITLE,
  approvalNotification,
  cleanText,
  EMPTY_ERROR_BODY,
  EMPTY_RESULT_BODY,
  FINISHED_TITLE,
  finishedNotification,
  MAX_PROJECT_CHARS,
  MAX_RESULT_CHARS,
  MAX_TOOL_CHARS,
  MAX_TURN_ID_CHARS,
  sessionUrl,
} from './build.ts';

const REQ = '11111111-1111-4111-8111-111111111111';

const pending = (extra: Record<string, unknown> = {}) => ({
  id: REQ,
  sessionId: SID1,
  cwd: 'C:\\Users\\me\\app',
  project: 'app',
  toolName: 'Bash',
  summary: 'Bash: npm test',
  toolInput: 'npm test',
  input: { command: 'npm test' },
  canAlways: true,
  createdAt: '2026-12-18T10:00:00.000Z',
  ...extra,
});

const TURN = '00000000-0000-4000-8000-000000000042';

const finished = (extra: Record<string, unknown> = {}) => ({
  id: SID1,
  turnId: TURN,
  result: 'All 42 tests pass.',
  durationMs: 1234,
  costUsd: 0.05,
  isError: false,
  ...extra,
});

describe('approvalNotification', () => {
  it('maps claude.permission.requested to claude_approval "<tool> in <project>"', () => {
    assert.deepEqual(approvalNotification(pending()), {
      requestId: REQ,
      sessionId: SID1,
      notification: {
        category: 'claude_approval',
        title: APPROVAL_TITLE,
        body: 'Bash in app',
        url: `pcremote://claude/session/${SID1}`,
        group: SID1,
      },
    });
    assert.equal(APPROVAL_TITLE, 'Claude needs approval');
  });

  it('never puts the tool input (commands, paths, secrets) into the notification', () => {
    const ev = approvalNotification(pending({ toolInput: 'curl -H "Authorization: secret-token"', input: { command: 'secret-token' } }));
    assert.ok(ev);
    assert.doesNotMatch(JSON.stringify(ev.notification), /secret-token/);
  });

  it('works without a project and with a missing tool name', () => {
    assert.equal(approvalNotification(pending({ project: '' }))?.notification.body, 'Bash');
    assert.equal(approvalNotification(pending({ project: undefined }))?.notification.body, 'Bash');
    assert.equal(approvalNotification(pending({ toolName: 42 }))?.notification.body, 'A tool in app');
  });

  it('cuts long tool and project names', () => {
    const ev = approvalNotification(pending({ toolName: `mcp__${'x'.repeat(200)}`, project: 'p'.repeat(200) }));
    const [tool, project] = ev!.notification.body.split(' in ');
    assert.equal(Array.from(tool).length, MAX_TOOL_CHARS);
    assert.equal(Array.from(project).length, MAX_PROJECT_CHARS);
    assert.ok(tool.endsWith('…'));
  });

  it('strips control characters and bidi overrides from the visible text', () => {
    const ev = approvalNotification(pending({ toolName: 'Ba\u0000sh\u202E', project: 'my\napp\u2066\u0007' }));
    assert.equal(ev?.notification.body, 'Bash in my app');
  });

  it('rejects malformed payloads', () => {
    for (const bad of [
      null,
      undefined,
      'x',
      42,
      [],
      {},
      pending({ id: undefined }),
      pending({ id: '' }),
      pending({ id: 'has space' }),
      pending({ id: 'x'.repeat(200) }),
      pending({ sessionId: undefined }),
      pending({ sessionId: '../../etc' }),
      pending({ sessionId: 'a/b' }),
      pending({ sessionId: 'a?b=c' }),
    ]) {
      assert.equal(approvalNotification(bad), null, JSON.stringify(bad));
    }
  });
});

describe('finishedNotification', () => {
  it('maps claude.session.finished to claude_finished with the short result', () => {
    assert.deepEqual(finishedNotification(finished()), {
      sessionId: SID1,
      turnId: TURN,
      stopped: false,
      notification: {
        category: 'claude_finished',
        title: FINISHED_TITLE,
        body: 'All 42 tests pass.',
        url: `pcremote://claude/session/${SID1}`,
        group: SID1,
      },
    });
    assert.equal(FINISHED_TITLE, 'Claude finished');
  });

  it('shortens long results to one line', () => {
    const body = finishedNotification(finished({ result: `Summary:\n\n${'word '.repeat(500)}` }))!.notification.body;
    assert.equal(Array.from(body).length, MAX_RESULT_CHARS);
    assert.ok(body.startsWith('Summary: word'));
    assert.ok(body.endsWith('…'));
    assert.doesNotMatch(body, /\n/);
  });

  it('falls back to a fixed body when there is no result text', () => {
    assert.equal(finishedNotification(finished({ result: '' }))?.notification.body, EMPTY_RESULT_BODY);
    assert.equal(finishedNotification(finished({ result: '  \n ' }))?.notification.body, EMPTY_RESULT_BODY);
    assert.equal(finishedNotification(finished({ result: undefined }))?.notification.body, EMPTY_RESULT_BODY);
    assert.equal(finishedNotification(finished({ result: '', isError: true }))?.notification.body, EMPTY_ERROR_BODY);
  });

  it('keeps the error text of a failed turn', () => {
    const ev = finishedNotification(finished({ result: 'Claude stopped unexpectedly', isError: true }));
    assert.equal(ev?.notification.body, 'Claude stopped unexpectedly');
    assert.equal(ev?.notification.category, 'claude_finished');
  });

  it('passes the turn id through; a missing or unusable one becomes null', () => {
    assert.equal(finishedNotification(finished())?.turnId, TURN);
    for (const turnId of [undefined, null, 7, '', 'x'.repeat(MAX_TURN_ID_CHARS + 1)]) {
      const ev = finishedNotification(finished({ turnId }));
      assert.ok(ev, 'still notified');
      assert.equal(ev.turnId, null, String(turnId));
    }
  });

  it('reports stopped turns', () => {
    assert.equal(finishedNotification(finished({ stopped: true }))?.stopped, true);
    assert.equal(finishedNotification(finished({ stopped: 'yes' }))?.stopped, false);
  });

  it('rejects malformed payloads', () => {
    for (const bad of [null, 'x', [], {}, finished({ id: undefined }), finished({ id: 7 }), finished({ id: 'a/../b' }), finished({ id: '' })]) {
      assert.equal(finishedNotification(bad), null, JSON.stringify(bad));
    }
  });
});

describe('helpers', () => {
  it('sessionUrl builds the pcremote:// tap URL', () => {
    assert.equal(sessionUrl(SID1), `pcremote://claude/session/${SID1}`);
    assert.equal(sessionUrl('a b'), 'pcremote://claude/session/a%20b', 'encoded even if a caller skips validation');
  });

  it('cleanText handles non-strings and huge strings', () => {
    assert.equal(cleanText(undefined, 10), '');
    assert.equal(cleanText({ toString: () => 'x' }, 10), '');
    const big = 'a'.repeat(5_000_000);
    assert.equal(Array.from(cleanText(big, 20)).length, 20);
  });

  it('cleanText keeps emoji and non-Latin text intact', () => {
    assert.equal(cleanText('Готово ✅ 完成', 50), 'Готово ✅ 完成');
  });
});
