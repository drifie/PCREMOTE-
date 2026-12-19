import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus } from '../../../shared/bus.ts';
import type { Notification, Notifier, NotifyResult } from '../../../shared/types.ts';
import { SID1, SID2 } from '../live/fake-query.ts';
import { ClaudeNotifications } from './claude-notifications.ts';

const REQ1 = '11111111-1111-4111-8111-111111111111';
const REQ2 = '22222222-2222-4222-8222-222222222222';

const requested = (id: string, sessionId = SID1, extra: Record<string, unknown> = {}) => ({
  id,
  sessionId,
  cwd: 'C:\\work\\app',
  project: 'app',
  toolName: 'Edit',
  summary: 'Edit: src/a.ts',
  toolInput: 'src/a.ts',
  input: { file_path: 'src/a.ts' },
  canAlways: false,
  createdAt: '2026-12-18T10:00:00.000Z',
  ...extra,
});

let turnSeq = 0;
/** A finished event of a new turn (fresh turn id) unless `extra.turnId` names one. */
const finished = (id = SID1, extra: Record<string, unknown> = {}) => ({
  id,
  turnId: `00000000-0000-4000-8000-${(++turnSeq).toString().padStart(12, '0')}`,
  result: 'Done: fixed it',
  durationMs: 10,
  isError: false,
  ...extra,
});
const TURN_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface Logged {
  level: 'warn' | 'debug';
  obj: unknown;
  msg: string;
}

function setup(opts: { result?: NotifyResult | (() => Promise<NotifyResult>); maxRemembered?: number } = {}) {
  const bus = new EventBus();
  const sent: Notification[] = [];
  const logs: Logged[] = [];
  const notifier: Notifier = {
    notify: async (n) => {
      sent.push(n);
      const r = opts.result;
      return typeof r === 'function' ? r() : (r ?? { sent: true });
    },
  };
  const log = {
    warn: (obj: unknown, msg: string) => logs.push({ level: 'warn', obj, msg }),
    debug: (obj: unknown, msg: string) => logs.push({ level: 'debug', obj, msg }),
  };
  const n = new ClaudeNotifications({ bus, notifier, log: log as never, maxRemembered: opts.maxRemembered });
  n.start();
  return { bus, sent, logs, n };
}

describe('ClaudeNotifications — approvals', () => {
  it('sends claude_approval for claude.permission.requested', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.permission.requested', requested(REQ1));
    await n.idle();
    assert.deepEqual(sent, [
      {
        category: 'claude_approval',
        title: 'Claude needs approval',
        body: 'Edit in app',
        url: `pcremote://claude/session/${SID1}`,
        group: SID1,
      },
    ]);
  });

  it('never notifies twice for the same request id, but does for a new request', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.permission.requested', requested(REQ1));
    bus.publish('claude.permission.requested', requested(REQ1));
    bus.publish('claude.permission.requested', requested(REQ2));
    await n.idle();
    assert.deepEqual(
      sent.map((s) => s.category),
      ['claude_approval', 'claude_approval'],
    );
  });

  it('ignores resolutions and other claude topics', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.permission.resolved', { id: REQ1, sessionId: SID1, decision: 'allow' });
    bus.publish('claude.message', { sessionId: SID1, message: { id: 'm', role: 'assistant', text: 'hi', at: 'x' } });
    bus.publish('claude.prompts.changed', { action: 'created', id: 'p' });
    bus.publish('pc.action.finished', finished());
    bus.publish('claudeX.session.finished', finished());
    await n.idle();
    assert.equal(sent.length, 0);
  });

  it('logs and skips malformed events without throwing into the bus', async () => {
    const { bus, sent, logs, n } = setup();
    bus.publish('claude.permission.requested', { id: REQ1 });
    bus.publish('claude.permission.requested', null);
    bus.publish('claude.session.finished', 'garbage');
    await n.idle();
    assert.equal(sent.length, 0);
    assert.equal(logs.filter((l) => l.level === 'warn').length, 3);
  });
});

describe('ClaudeNotifications — finished turns', () => {
  it('sends claude_finished with the short result', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.session.finished', finished());
    await n.idle();
    assert.deepEqual(sent, [
      {
        category: 'claude_finished',
        title: 'Claude finished',
        body: 'Done: fixed it',
        url: `pcremote://claude/session/${SID1}`,
        group: SID1,
      },
    ]);
  });

  it('a duplicate finished event of the same turn is not notified', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.session.finished', finished(SID1, { turnId: TURN_A }));
    bus.publish('claude.session.status', { id: SID1, status: 'done' });
    bus.publish('claude.session.finished', finished(SID1, { turnId: TURN_A }));
    await n.idle();
    assert.equal(sent.length, 1);
  });

  it('every distinct turn is notified, whatever the status events in between', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.session.finished', finished());
    bus.publish('claude.session.status', { id: SID1, status: 'running' });
    bus.publish('claude.session.finished', finished(SID1, { result: 'second' }));
    bus.publish('claude.session.started', { id: SID1, cwd: 'C:\\work', status: 'running' });
    bus.publish('claude.session.finished', finished(SID1, { result: 'third' }));
    await n.idle();
    assert.deepEqual(
      sent.map((s) => s.body),
      ['Done: fixed it', 'second', 'third'],
    );
  });

  it('a reply queued while running: two results with no status change in between → two notifications', async () => {
    // The reply's setStatus('running') is a no-op (already running), and the second turn (e.g. an
    // immediate error result or a /compact) has no assistant message that would flip the status.
    const { bus, sent, n } = setup();
    bus.publish('claude.session.status', { id: SID1, status: 'running' });
    bus.publish('claude.session.finished', finished(SID1, { result: 'turn 1' }));
    bus.publish('claude.session.status', { id: SID1, status: 'done' });
    bus.publish('claude.session.finished', finished(SID1, { result: 'turn 2', isError: true }));
    await n.idle();
    assert.deepEqual(
      sent.map((s) => s.body),
      ['turn 1', 'turn 2'],
    );
  });

  it('the same turn id in another session is a different turn', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.session.finished', finished(SID1, { turnId: TURN_A }));
    bus.publish('claude.session.finished', finished(SID2, { turnId: TURN_A }));
    await n.idle();
    assert.equal(sent.length, 2);
  });

  it('an event without a usable turn id is still notified (never dropped as a duplicate)', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.session.finished', finished(SID1, { turnId: undefined }));
    bus.publish('claude.session.finished', finished(SID1, { turnId: '' }));
    await n.idle();
    assert.equal(sent.length, 2);
  });

  it('separate sessions are notified separately, each grouped by its own id', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.session.finished', finished(SID1));
    bus.publish('claude.session.finished', finished(SID2));
    await n.idle();
    assert.deepEqual(
      sent.map((s) => s.group),
      [SID1, SID2],
    );
  });

  it('does not notify a turn the owner stopped from the phone', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.session.finished', finished(SID1, { result: 'Stopped', stopped: true }));
    await n.idle();
    assert.equal(sent.length, 0);
  });

  it('a late stopped result does not swallow the next turn (stop, then reply right away)', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.session.status', { id: SID1, status: 'stopped' });
    bus.publish('claude.session.status', { id: SID1, status: 'running' }); // owner replied
    bus.publish('claude.session.finished', finished(SID1, { result: 'Stopped', stopped: true })); // old turn's result
    bus.publish('claude.session.finished', finished(SID1, { result: 'reply done' }));
    await n.idle();
    assert.deepEqual(
      sent.map((s) => s.body),
      ['reply done'],
    );
  });

  it('notifies failed turns', async () => {
    const { bus, sent, n } = setup();
    bus.publish('claude.session.finished', finished(SID1, { result: 'Claude stopped unexpectedly', isError: true }));
    await n.idle();
    assert.equal(sent[0]?.body, 'Claude stopped unexpectedly');
  });
});

describe('ClaudeNotifications — lifecycle and failures', () => {
  it('start() twice subscribes once; stop() unsubscribes', async () => {
    const { bus, sent, n } = setup();
    n.start();
    assert.equal(n.running, true);
    bus.publish('claude.permission.requested', requested(REQ1));
    await n.idle();
    assert.equal(sent.length, 1, 'not doubled by the second start()');
    n.stop();
    assert.equal(n.running, false);
    bus.publish('claude.permission.requested', requested(REQ2));
    bus.publish('claude.session.finished', finished());
    await n.idle();
    assert.equal(sent.length, 1);
    n.stop(); // idempotent
  });

  it('a notifier that throws or rejects is logged, never breaks the bus or other listeners', async () => {
    const { bus, sent, logs, n } = setup({ result: () => Promise.reject(new Error('boom')) });
    const seen: string[] = [];
    bus.subscribe('claude', (e) => seen.push(e.topic));
    bus.publish('claude.session.finished', finished());
    await n.idle();
    assert.equal(sent.length, 1);
    assert.deepEqual(seen, ['claude.session.finished']);
    assert.equal(logs.some((l) => l.level === 'warn' && l.msg.includes('notification failed')), true);
  });

  it('a synchronously throwing notifier is contained too', async () => {
    const bus = new EventBus();
    const logs: string[] = [];
    const n = new ClaudeNotifications({
      bus,
      notifier: {
        notify: () => {
          throw new Error('sync boom');
        },
      },
      log: { warn: (_o: unknown, m: string) => logs.push(m), debug: () => undefined } as never,
    });
    n.start();
    assert.doesNotThrow(() => bus.publish('claude.session.finished', finished()));
    await n.idle();
    assert.deepEqual(logs, ['claude: notification failed']);
  });

  it('expected "not sent" reasons stay quiet; unexpected ones are logged', async () => {
    for (const reason of ['disabled', 'not_configured', 'muted_by_settings']) {
      const { bus, logs, n } = setup({ result: { sent: false, reason } });
      bus.publish('claude.session.finished', finished());
      await n.idle();
      assert.equal(logs.length, 0, reason);
    }
    const { bus, logs, n } = setup({ result: { sent: false, reason: 'HTTP 500' } });
    bus.publish('claude.session.finished', finished());
    await n.idle();
    assert.equal(logs.length, 1);
    assert.deepEqual((logs[0].obj as { reason: string }).reason, 'HTTP 500');
  });

  it('a failed send still counts: the same request is not re-sent on a duplicate event', async () => {
    const { bus, sent, n } = setup({ result: { sent: false, reason: 'timeout' } });
    bus.publish('claude.permission.requested', requested(REQ1));
    bus.publish('claude.permission.requested', requested(REQ1));
    await n.idle();
    assert.equal(sent.length, 1);
  });

  it('idle() waits for slow sends', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let done = false;
    const { bus, n } = setup({
      result: async () => {
        await gate;
        done = true;
        return { sent: true };
      },
    });
    bus.publish('claude.session.finished', finished());
    const idle = n.idle();
    setImmediate(release);
    await idle;
    assert.equal(done, true);
  });

  it('settle() waits for slow sends but gives up after the limit', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { bus, n } = setup({
      result: async () => {
        await gate;
        return { sent: true };
      },
    });
    assert.equal(await n.settle(1_000), true, 'nothing in flight');
    bus.publish('claude.session.finished', finished());
    n.stop(); // stopping does not cancel what is already being sent
    assert.equal(await n.settle(20), false, 'timed out while the send hangs');
    setImmediate(release);
    assert.equal(await n.settle(1_000), true);
  });

  it('remembers a bounded number of ids', async () => {
    const { bus, sent, n } = setup({ maxRemembered: 2 });
    const ids = ['a1', 'a2', 'a3'];
    for (const id of ids) bus.publish('claude.permission.requested', requested(id));
    bus.publish('claude.permission.requested', requested('a3')); // still remembered
    await n.idle();
    assert.equal(sent.length, 3);
    bus.publish('claude.permission.requested', requested('a1')); // the oldest was forgotten
    await n.idle();
    assert.equal(sent.length, 4);
  });
});
