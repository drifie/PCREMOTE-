import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { describe, it } from 'node:test';
import Fastify from 'fastify';
import { makeTestApp, makeTestContext } from '../../../shared/testing.ts';
import type { Notification, NotifyResult } from '../../../shared/types.ts';
import { createClaudeModule, type ClaudeServices } from '../index.ts';
import { fakeSdk, sdk, SID1, tick } from '../live/fake-query.ts';
import { makeProjectsDir } from '../sessions/test-fixtures.ts';

/**
 * End to end through the real section wiring: the fake SDK (never a real Claude session) drives the
 * live session manager and the phone broker, whose bus events become notifications on the
 * recording notifier of makeTestApp (never a real Bark push).
 */
describe('claude notifications — wired into the section', () => {
  it('approval request and finished turns notify once each; replies notify again; shutdown stays quiet', async () => {
    const p = await makeProjectsDir();
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    let services: ClaudeServices | undefined;
    const t = await makeTestApp(createClaudeModule({ query: f.query, onReady: (s) => (services = s) }), { claudeProjectsDir: p.dir });
    const url = `pcremote://claude/session/${SID1}`;
    try {
      assert.equal(services?.notifications.running, true);
      const start = await t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: { cwd: p.dir, prompt: 'fix the tests' } });
      assert.equal(start.statusCode, 201);
      const q = f.queries[0];

      // Claude asks for a tool → "Claude needs approval" / "Bash in <project>".
      const decision = q.askPermission('Bash', { command: 'npm test' });
      await tick();
      await services!.notifications.idle();
      assert.deepEqual(t.sent, [
        { category: 'claude_approval', title: 'Claude needs approval', body: `Bash in ${basename(p.dir)}`, url, group: SID1 },
      ]);
      const [pending] = (await t.app.inject({ method: 'GET', url: '/api/claude/permissions' })).json().items ?? [];
      assert.ok(pending, 'the question is pending');
      const answered = await t.app.inject({ method: 'POST', url: `/api/claude/permissions/${pending.id}`, payload: { decision: 'allow' } });
      assert.equal(answered.statusCode, 200);
      assert.equal(((await decision) as { behavior: string }).behavior, 'allow');

      // The turn ends → "Claude finished" with the result.
      q.emit(sdk.text(SID1, 'working'), sdk.success(SID1, 'All tests pass now.'));
      await tick();
      await services!.notifications.idle();
      assert.equal(t.sent.length, 2);
      assert.deepEqual(t.sent[1], { category: 'claude_finished', title: 'Claude finished', body: 'All tests pass now.', url, group: SID1 });

      // A reply starts a new turn → its end is notified again.
      const reply = await t.app.inject({ method: 'POST', url: `/api/claude/sessions/${SID1}/messages`, payload: { text: 'thanks, commit it' } });
      assert.ok(reply.statusCode < 300, `reply: ${reply.statusCode} ${reply.body}`);
      await q.waitForInputs(2);
      q.emit(sdk.text(SID1, 'committing'), sdk.success(SID1, 'Committed.'));
      await tick();
      await services!.notifications.idle();
      assert.deepEqual(
        t.sent.map((n) => n.body),
        [`Bash in ${basename(p.dir)}`, 'All tests pass now.', 'Committed.'],
      );
    } finally {
      await t.cleanup(); // stop(): closes the live session
      await p.cleanup();
    }
    await tick();
    await services!.notifications.idle();
    assert.equal(services?.notifications.running, false);
    assert.equal(t.sent.length, 3, 'shutting down does not notify');
  });

  it('a turn the owner stops from the phone is not notified', async () => {
    const p = await makeProjectsDir();
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    let services: ClaudeServices | undefined;
    const t = await makeTestApp(createClaudeModule({ query: f.query, onReady: (s) => (services = s) }), { claudeProjectsDir: p.dir });
    try {
      await t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: { cwd: p.dir, prompt: 'long job' } });
      const q = f.queries[0];
      q.emit(sdk.text(SID1, 'starting'));
      await tick();
      const stop = await t.app.inject({ method: 'POST', url: `/api/claude/sessions/${SID1}/stop` });
      assert.ok(stop.statusCode < 300, `stop: ${stop.statusCode} ${stop.body}`);
      q.emit(sdk.error(SID1, 'error_during_execution', ['interrupted']));
      await tick();
      await services!.notifications.idle();
      assert.ok(
        t.events.some((e) => e.topic === 'claude.session.finished' && (e.data as { stopped?: boolean }).stopped === true),
        'the stopped turn was published',
      );
      assert.equal(t.sent.length, 0);
    } finally {
      await t.cleanup();
      await p.cleanup();
    }
  });

  it('a reply queued while a turn runs: both turns are notified, even with no assistant message in between', async () => {
    const p = await makeProjectsDir();
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    let services: ClaudeServices | undefined;
    const t = await makeTestApp(createClaudeModule({ query: f.query, onReady: (s) => (services = s) }), { claudeProjectsDir: p.dir });
    try {
      await t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: { cwd: p.dir, prompt: 'long job' } });
      const q = f.queries[0];
      q.emit(sdk.text(SID1, 'working'));
      await tick();
      const reply = await t.app.inject({ method: 'POST', url: `/api/claude/sessions/${SID1}/messages`, payload: { text: '/compact' } });
      assert.ok(reply.statusCode < 300, `reply: ${reply.statusCode} ${reply.body}`);
      await q.waitForInputs(2);
      // Turn 1 ends, then the queued turn ends at once without any assistant message.
      q.emit(sdk.success(SID1, 'Job done.'), sdk.error(SID1, 'error_during_execution', ['boom']));
      await tick();
      await services!.notifications.idle();
      assert.equal(t.sent.length, 2, JSON.stringify(t.sent.map((n) => n.body)));
      assert.equal(t.sent[0].body, 'Job done.');
      assert.ok(t.sent.every((n) => n.category === 'claude_finished'));
    } finally {
      await t.cleanup();
      await p.cleanup();
    }
  });

  it('module stop() waits (bounded) for a notification that is still being sent', async () => {
    for (const hang of [false, true]) {
      const t = await makeTestContext();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const delivered: Notification[] = [];
      (t.ctx as { notifier: unknown }).notifier = {
        notify: async (n: Notification): Promise<NotifyResult> => {
          await gate;
          delivered.push(n);
          return { sent: true };
        },
      };
      const mod = createClaudeModule({ query: fakeSdk(() => undefined).query, notificationFlushMs: hang ? 30 : 5_000 });
      const app = Fastify({ logger: false });
      await app.register(async (scope) => mod.register(scope, t.ctx), { prefix: '/api/claude' });
      await app.ready();
      try {
        t.ctx.bus.publish('claude.session.finished', { id: SID1, turnId: 'turn-1', result: 'Done.', durationMs: 1, isError: false });
        if (!hang) setTimeout(release, 20);
        const began = Date.now();
        await mod.stop!();
        if (hang) {
          assert.equal(delivered.length, 0, 'gave up after the flush limit');
          assert.ok(Date.now() - began < 2_000, 'shutdown stays bounded');
          release();
        } else {
          assert.equal(delivered.length, 1, 'stop() waited for the in-flight push');
        }
      } finally {
        await app.close();
        await t.cleanup();
      }
    }
  });
});
