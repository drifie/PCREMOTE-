import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeTestApp } from '../../shared/testing.ts';
import claudeModule, { createClaudeModule, type ClaudeServices } from './index.ts';
import { fakeSdk, sdk, SID1 } from './live/fake-query.ts';
import { underNodeTest } from './live/sdk-query.ts';
import { ID1, makeProjectsDir, rec } from './sessions/test-fixtures.ts';
import type { SessionIndex } from './sessions/session-index.ts';

describe('claude section module', () => {
  it('default-exports a SectionModule named "claude" with stop()', () => {
    assert.equal(claudeModule.name, 'claude');
    assert.equal(typeof claudeModule.register, 'function');
    assert.equal(typeof claudeModule.stop, 'function');
  });

  it('mounts the session and prompt routes under /api/claude and reads the configured projects dir', async () => {
    const p = await makeProjectsDir();
    await p.write('f', ID1, [rec.prompt('from config dir', '2026-01-01T00:00:00.000Z')]);
    let services: ClaudeServices | undefined;
    const t = await makeTestApp(createClaudeModule({ onReady: (s) => (services = s) }), { claudeProjectsDir: p.dir });
    try {
      assert.equal((services?.sessions as SessionIndex).projectsDir, p.dir);
      const sessions = await t.app.inject({ method: 'GET', url: '/api/claude/sessions' });
      assert.equal(sessions.statusCode, 200);
      assert.equal(sessions.json().items[0].title, 'from config dir');
      assert.equal((await t.app.inject({ method: 'GET', url: '/api/claude/prompts' })).statusCode, 200);
      assert.equal(t.sent.length, 0, 'no notifications');
    } finally {
      await t.cleanup(); // calls stop()
      await p.cleanup();
    }
  });

  it('the default module can be registered, stopped and registered again', async () => {
    for (let i = 0; i < 2; i++) {
      const t = await makeTestApp(claudeModule, { claudeProjectsDir: 'C:\\nonexistent-pcr-test' });
      const res = await t.app.inject({ method: 'GET', url: '/api/claude/sessions' });
      assert.deepEqual(res.json(), { items: [], nextCursor: null });
      await t.cleanup();
    }
  });

  it('wires the live session manager: POST /sessions starts via the injected query and stop() closes it', async () => {
    const p = await makeProjectsDir();
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    let services: ClaudeServices | undefined;
    const t = await makeTestApp(createClaudeModule({ query: f.query, onReady: (s) => (services = s) }), { claudeProjectsDir: p.dir });
    try {
      const res = await t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: { cwd: p.dir, prompt: 'hi' } });
      assert.equal(res.statusCode, 201);
      assert.equal(res.json().id, SID1);
      assert.equal(services?.live.isLive(SID1), true);
      assert.equal((await t.app.inject({ method: 'GET', url: '/api/claude/sessions' })).json().items[0].id, SID1);
    } finally {
      await t.cleanup();
      await p.cleanup();
    }
    assert.equal(f.queries[0].closed, true);
    assert.equal(services?.live.liveCount, 0);
  });

  it('Wave C: live sessions ask the phone, and stop() denies open questions and stops the attachment sweeper', async () => {
    const p = await makeProjectsDir();
    const f = fakeSdk((q) => q.emit(sdk.init(SID1)));
    let services: ClaudeServices | undefined;
    const t = await makeTestApp(createClaudeModule({ query: f.query, onReady: (s) => (services = s) }), { claudeProjectsDir: p.dir });
    let decision: Promise<unknown> | undefined;
    try {
      await t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: { cwd: p.dir, prompt: 'hi' } });
      decision = f.queries[0].askPermission('Bash', { command: 'ls' });
      await new Promise<void>((r) => setImmediate(r));
      assert.equal(services?.permissions.size, 1, 'waits for the phone instead of the Wave B deny');
      assert.ok(services?.attachments.dir.startsWith(t.dataDir), 'attachments live in the data dir');
      for (const url of ['/api/claude/permissions', `/api/claude/sessions/${SID1}/messages`]) {
        assert.equal((await t.app.inject({ method: 'GET', url })).statusCode, 200, url);
      }
    } finally {
      await t.cleanup();
      await p.cleanup();
    }
    assert.equal(((await decision) as { behavior: string }).behavior, 'deny');
    assert.equal(services?.permissions.size, 0);
  });

  it('the default module never starts a real Claude session under the test runner', { skip: !underNodeTest() }, async () => {
    const p = await makeProjectsDir();
    const t = await makeTestApp(claudeModule, { claudeProjectsDir: p.dir });
    try {
      const res = await t.app.inject({ method: 'POST', url: '/api/claude/sessions', payload: { cwd: p.dir, prompt: 'hi' } });
      assert.equal(res.statusCode, 502);
      assert.equal(res.json().error.code, 'start_failed');
    } finally {
      await t.cleanup();
      await p.cleanup();
    }
  });
});
