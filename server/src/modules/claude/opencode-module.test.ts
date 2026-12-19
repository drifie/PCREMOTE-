import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeTestApp } from '../../shared/testing.ts';
import { createClaudeModule, type ClaudeServices } from './index.ts';
import type { SessionSummary } from './sessions/types.ts';
import { FakeOpenCodeClient, waitFor } from './live/opencode-fake.ts';
import { OpenCodeError } from './live/opencode-client.ts';

/**
 * The claude module on the real OpenCode backend wiring (a fake OpenCode server): every OpenCode
 * session is listed, new sessions run through the OpenCode query, the phone approval bridge
 * answers permission.asked, live and history ids line up, replies reuse the live query, saved
 * sessions resume, and module stop() closes the client.
 */

const T = Date.UTC(2026, 0, 1, 10, 0, 0);
const HIST = {
  id: 'ses_hist',
  title: 'Older saved chat',
  time: { created: T, updated: T },
  location: { directory: 'C:\\work\\old' },
};

interface PromptBody {
  id: string;
  text: string;
  files?: unknown;
}

function boot(fake: FakeOpenCodeClient, onReady: (s: ClaudeServices) => void) {
  return makeTestApp(
    createClaudeModule({
      opencode: { client: fake.asClient() },
      liveSessions: { startTimeoutMs: 1_000, stopTimeoutMs: 100 },
      resolveCwd: async (v) => {
        if (typeof v !== 'string' || !v.trim()) throw new Error('cwd must be a non-empty string');
        return v;
      },
      onReady,
    }),
  );
}

describe('claude module on the OpenCode backend', () => {
  it('lists all OpenCode sessions, runs one live, bridges approvals and closes the client on stop', async () => {
    const fake = new FakeOpenCodeClient();
    const promptBodies: PromptBody[] = [];
    let livePromptId = '';
    fake.on('GET', '/api/session?limit=200&order=desc', { data: [HIST], cursor: {} });
    fake.on('GET', '/api/session/active', { data: {} });
    fake.on('GET', '/api/session/ses_hist', { data: HIST });
    fake.on('POST', '/api/session', { data: { id: 'ses_live1' } });
    fake.on('POST', '/api/session/ses_live1/prompt', ({ body }) => {
      const b = body as PromptBody;
      promptBodies.push(b);
      livePromptId = b.id;
      return { data: { id: b.id, sessionID: 'ses_live1', type: 'user' } };
    });
    fake.on('POST', '/api/session/ses_live1/permission/per_1/reply', undefined);
    fake.on('POST', '/api/session/ses_live1/interrupt', () => {
      fake.push({ type: 'session.execution.interrupted', data: { sessionID: 'ses_live1', reason: 'user' } });
      return { interrupted: true };
    });
    fake.on('GET', '/api/session/ses_live1/message?limit=200&order=desc', () => ({
      data: [
        { id: 'msg_idle', type: 'idle', time: { created: T + 3000 }, outcome: 'succeeded' },
        {
          id: 'msg_asst',
          type: 'assistant',
          time: { created: T + 2000 },
          content: [{ type: 'text', text: 'reply from opencode' }],
        },
        { id: livePromptId, type: 'user', time: { created: T + 1000 }, text: 'hello live' },
      ],
    }));

    let services: ClaudeServices | undefined;
    const t = await boot(fake, (s) => (services = s));
    try {
      const start = await t.app.inject({
        method: 'POST',
        url: '/api/claude/sessions',
        payload: { cwd: 'C:\\work\\live', prompt: 'hello live' },
      });
      assert.equal(start.statusCode, 201, start.body);
      assert.equal(start.json().id, 'ses_live1');
      assert.equal(start.json().status, 'running');
      assert.equal(services?.live.isLive('ses_live1'), true);

      await waitFor(() => promptBodies.length === 1, 'the first OpenCode prompt');
      assert.match(promptBodies[0].id, /^msg_[0-9a-f]{32}$/);
      assert.equal(promptBodies[0].text, 'hello live');

      // The phone sees a shell approval, allows it permanently, and OpenCode gets `always`.
      fake.push({
        type: 'permission.asked',
        data: {
          id: 'per_1',
          sessionID: 'ses_live1',
          action: 'shell',
          resources: ['echo hi'],
          save: ['echo *'],
          message: 'Run echo',
          source: { type: 'tool', messageID: 'msg_asst', id: 'call_1' },
        },
      });
      await waitFor(() => t.events.some((e) => e.topic === 'claude.permission.requested'), 'the phone approval');
      const asked = t.events.find((e) => e.topic === 'claude.permission.requested')?.data as {
        id: string;
        toolName: string;
        canAlways: boolean;
        summary: string;
      };
      assert.equal(asked.toolName, 'shell');
      assert.equal(asked.canAlways, true);
      assert.match(asked.summary, /echo hi/);

      const answer = await t.app.inject({
        method: 'POST',
        url: `/api/claude/permissions/${asked.id}`,
        payload: { decision: 'allow', always: true },
      });
      assert.equal(answer.statusCode, 200, answer.body);
      assert.equal(answer.json().always, true);
      await waitFor(
        () => fake.calls.some((c) => c.path === '/api/session/ses_live1/permission/per_1/reply'),
        'the OpenCode permission reply',
      );
      assert.deepEqual(
        fake.calls.find((c) => c.path === '/api/session/ses_live1/permission/per_1/reply')?.body,
        { decision: 'always' },
      );

      // The turn finishes: live text ids are the raw assistant ids.
      fake.push({
        type: 'session.text.started',
        data: { sessionID: 'ses_live1', assistantMessageID: 'msg_asst', ordinal: 0 },
      });
      fake.push({
        type: 'session.text.delta',
        data: { sessionID: 'ses_live1', assistantMessageID: 'msg_asst', ordinal: 0, delta: 'reply from opencode' },
      });
      fake.push({
        type: 'session.text.ended',
        data: { sessionID: 'ses_live1', assistantMessageID: 'msg_asst', ordinal: 0, text: 'reply from opencode' },
      });
      fake.push({ type: 'session.execution.succeeded', data: { sessionID: 'ses_live1' } });
      await waitFor(
        () => t.events.some((e) => e.topic === 'claude.session.finished' && (e.data as { id: string }).id === 'ses_live1'),
        'the finished turn',
      );
      const finished = t.events.find(
        (e) => e.topic === 'claude.session.finished' && (e.data as { id: string }).id === 'ses_live1',
      )?.data as { result: string; isError: boolean; stopped?: boolean };
      assert.equal(finished.isError, false);
      assert.equal(finished.result, 'reply from opencode');
      const liveText = t.events
        .filter((e) => e.topic === 'claude.message')
        .map((e) => e.data as { id: string; message: { id: string; role: string; text: string } })
        .find((d) => d.message.id === 'msg_asst');
      assert.equal(liveText?.message.role, 'assistant');
      assert.equal(liveText?.message.text, 'reply from opencode');

      // The list has the saved OpenCode session AND the live one, with the live state on top.
      const list = await t.app.inject({ method: 'GET', url: '/api/claude/sessions?limit=10' });
      assert.equal(list.statusCode, 200);
      const items = list.json().items as SessionSummary[];
      assert.deepEqual(items.map((s) => s.id), ['ses_live1', 'ses_hist']);
      assert.equal(items[0].status, 'done');
      assert.equal(items[0].title, 'hello live');
      assert.equal(items[0].project, 'live');
      assert.equal(items[1].title, 'Older saved chat');

      // History and live overlay use the same ids: no duplicates, no idle records.
      const history = await t.app.inject({ method: 'GET', url: '/api/claude/sessions/ses_live1/messages?limit=10' });
      assert.equal(history.statusCode, 200, history.body);
      const msgs = history.json().items as { id: string; role: string; text: string }[];
      assert.deepEqual(msgs.map((m) => m.id), [livePromptId, 'msg_asst']);
      assert.equal(msgs[0].role, 'user');
      assert.equal(msgs[0].text, 'hello live');
      assert.equal(msgs[1].text, 'reply from opencode');

      // A reply goes into the same OpenCode session with the same msg_ id the phone gets.
      const reply = await t.app.inject({
        method: 'POST',
        url: '/api/claude/sessions/ses_live1/messages',
        payload: { text: 'second question' },
      });
      assert.equal(reply.statusCode, 202, reply.body);
      assert.match(reply.json().messageId, /^msg_[0-9a-f]{32}$/);
      await waitFor(() => promptBodies.length === 2, 'the second OpenCode prompt');
      assert.deepEqual(promptBodies[1], { id: reply.json().messageId, text: 'second question' });

      // Stop interrupts the OpenCode run and returns `stopped`.
      const stop = await t.app.inject({ method: 'POST', url: '/api/claude/sessions/ses_live1/stop' });
      assert.equal(stop.statusCode, 200, stop.body);
      assert.deepEqual(stop.json(), { id: 'ses_live1', status: 'stopped' });
      assert.ok(fake.calls.some((c) => c.path === '/api/session/ses_live1/interrupt'));
    } finally {
      await t.cleanup();
    }
    assert.equal(fake.closed, true, 'module stop() closes the OpenCode client');
    assert.equal(services?.live.liveCount, 0);
  });

  it('resumes a saved OpenCode session in its original folder without creating a new one', async () => {
    const fake = new FakeOpenCodeClient();
    const promptBodies: PromptBody[] = [];
    fake.on('GET', '/api/session?limit=200&order=desc', { data: [HIST], cursor: {} });
    fake.on('GET', '/api/session/active', { data: {} });
    fake.on('GET', '/api/session/ses_hist', { data: HIST });
    fake.on('POST', '/api/session/ses_hist/prompt', ({ body }) => {
      const b = body as PromptBody;
      promptBodies.push(b);
      return { data: { id: b.id, sessionID: 'ses_hist', type: 'user' } };
    });

    let services: ClaudeServices | undefined;
    const t = await boot(fake, (s) => (services = s));
    try {
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/claude/sessions/ses_hist/messages',
        payload: { text: 'continue please' },
      });
      assert.equal(res.statusCode, 202, res.body);
      assert.equal(res.json().sessionId, 'ses_hist');
      assert.equal(res.json().resumed, true);
      assert.match(res.json().messageId, /^msg_[0-9a-f]{32}$/);
      await waitFor(() => promptBodies.length === 1, 'the resumed prompt');
      assert.deepEqual(promptBodies[0], { id: res.json().messageId, text: 'continue please' });
      assert.equal(
        fake.calls.some((c) => c.method === 'POST' && c.path === '/api/session'),
        false,
        'a resume must not create a new OpenCode session',
      );
      assert.equal(services?.live.isLive('ses_hist'), true);
    } finally {
      await t.cleanup();
    }
    assert.equal(fake.closed, true);
  });

  it('turns an OpenCode startup failure into 502 start_failed', async () => {
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session?limit=200&order=desc', { data: [], cursor: {} });
    fake.on('GET', '/api/session/active', { data: {} });
    fake.on('POST', '/api/session', () => {
      throw new OpenCodeError(500, 'ProviderError', 'no model available');
    });
    let services: ClaudeServices | undefined;
    const t = await boot(fake, (s) => (services = s));
    try {
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/claude/sessions',
        payload: { cwd: 'C:\\work\\live', prompt: 'hello' },
      });
      assert.equal(res.statusCode, 502, res.body);
      assert.equal(res.json().error.code, 'start_failed');
      assert.equal(services?.live.liveCount, 0);
    } finally {
      await t.cleanup();
    }
    assert.equal(fake.closed, true);
  });
});
