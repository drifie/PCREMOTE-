import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PermissionResult, PermissionUpdate, QueryHandle, SDKMessage, SDKUserMessage } from './types.ts';
import { FakeOpenCodeClient, flush, waitFor } from './opencode-fake.ts';
import { OpenCodeError } from './opencode-client.ts';
import { opencodeQuery } from './opencode-query.ts';

const SID = 'ses_new';
const CWD = 'C:\\work\\proj';

function promptOf(...msgs: SDKUserMessage[]): AsyncIterable<SDKUserMessage> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const m of msgs) yield m;
    },
  };
}

function userMessage(text: string, uuid = 'msg_user1'): SDKUserMessage {
  return { type: 'user', message: { role: 'user', content: text }, uuid };
}

function assistantText(uuid: string, text: string): SDKMessage {
  return {
    type: 'assistant',
    uuid,
    session_id: SID,
    parent_tool_use_id: null,
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  } as unknown as SDKMessage;
}

/** Consumes the handle up to and including the first result message. */
async function takeUntilResult(handle: QueryHandle): Promise<SDKMessage[]> {
  const out: SDKMessage[] = [];
  for await (const m of handle) {
    out.push(m);
    if (m.type === 'result') break;
  }
  return out;
}

/** Creates a session + prompt route pair on the fake. */
function sessionRoutes(fake: FakeOpenCodeClient, onPrompt?: () => void): void {
  fake.on('POST', '/api/session', { data: { id: SID } });
  fake.on('POST', `/api/session/${SID}/prompt`, () => {
    onPrompt?.();
    return { data: { id: 'msg_user1', sessionID: SID, type: 'user' } };
  });
}

describe('opencodeQuery: new session and SSE mapping', () => {
  it('creates a session, posts the prompt and maps text, tools and the result', async () => {
    const fake = new FakeOpenCodeClient();
    sessionRoutes(fake, () => {
      fake.push({ type: 'session.execution.started', data: { sessionID: SID } });
      fake.push({
        type: 'session.text.started',
        data: { sessionID: SID, assistantMessageID: 'msg_a', ordinal: 0 },
      });
      fake.push({
        type: 'session.text.delta',
        data: { sessionID: SID, assistantMessageID: 'msg_a', ordinal: 0, delta: 'po' },
      });
      fake.push({
        type: 'session.text.delta',
        data: { sessionID: SID, assistantMessageID: 'msg_a', ordinal: 0, delta: 'ng' },
      });
      fake.push({
        type: 'session.text.ended',
        data: { sessionID: SID, assistantMessageID: 'msg_a', ordinal: 0 },
      });
      fake.push({
        type: 'session.tool.input.started',
        data: { sessionID: SID, assistantMessageID: 'msg_a', id: 'call_1', name: 'shell' },
      });
      fake.push({
        type: 'session.tool.called',
        data: {
          sessionID: SID,
          assistantMessageID: 'msg_a',
          id: 'call_1',
          input: { command: 'echo hi' },
          executed: false,
        },
      });
      fake.push({ type: 'session.execution.succeeded', data: { sessionID: SID } });
    });
    const handle = await opencodeQuery(fake.asClient())({
      prompt: promptOf(userMessage('hello')),
      options: { cwd: CWD },
    });
    try {
      const msgs = await takeUntilResult(handle);
      const init = msgs.find((m) => m.type === 'system' && m.subtype === 'init');
      assert.equal(init?.session_id, SID);
      assert.equal(init?.cwd, CWD);
      assert.equal(msgs[0], init);
      assert.deepEqual(msgs[1], assistantText('msg_a', 'pong'));
      const tool = msgs[2] as unknown as { type: string; uuid: string; message: { content: unknown[] } };
      assert.equal(tool.type, 'assistant');
      assert.equal(tool.uuid, 'msg_a#1');
      assert.deepEqual(tool.message.content, [
        { type: 'tool_use', id: 'call_1', name: 'shell', input: { command: 'echo hi' } },
      ]);
      const result = msgs[3];
      assert.equal(result.type, 'result');
      assert.equal(result.subtype, 'success');
      assert.equal(result.is_error, false);
      assert.equal(result.result, 'pong');
      assert.equal(typeof result.duration_ms, 'number');
    } finally {
      handle.close();
    }
    assert.deepEqual(
      fake.calls.map((c) => `${c.method} ${c.path}`),
      ['POST /api/session', `POST /api/session/${SID}/prompt`],
    );
    assert.deepEqual(fake.calls[0].body, { location: { directory: CWD } });
    assert.deepEqual(fake.calls[1].body, { id: 'msg_user1', text: 'hello' });
  });

  it('uses the ended text, skips empty text and sends image blocks as data URIs', async () => {
    const fake = new FakeOpenCodeClient();
    sessionRoutes(fake, () => {
      fake.push({
        type: 'session.text.started',
        data: { sessionID: SID, assistantMessageID: 'msg_a', ordinal: 0 },
      });
      fake.push({
        type: 'session.text.ended',
        data: { sessionID: SID, assistantMessageID: 'msg_a', ordinal: 0, text: '  ' },
      });
      fake.push({
        type: 'session.text.started',
        data: { sessionID: SID, assistantMessageID: 'msg_a', ordinal: 1 },
      });
      fake.push({
        type: 'session.text.ended',
        data: { sessionID: SID, assistantMessageID: 'msg_a', ordinal: 1, text: 'looked at it' },
      });
      fake.push({ type: 'session.execution.succeeded', data: { sessionID: SID } });
    });
    const withImage: SDKUserMessage = {
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'what is this' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
        ],
      },
      uuid: 'msg_img',
    };
    const handle = await opencodeQuery(fake.asClient())({ prompt: promptOf(withImage), options: { cwd: CWD } });
    try {
      const msgs = await takeUntilResult(handle);
      assert.deepEqual(msgs[1], assistantText('msg_a', 'looked at it'));
      assert.equal(msgs[2].type, 'result');
      assert.equal(msgs[2].result, 'looked at it');
    } finally {
      handle.close();
    }
    assert.deepEqual(fake.calls[1].body, {
      id: 'msg_img',
      text: 'what is this',
      files: [{ uri: 'data:image/png;base64,QUJD' }],
    });
  });

  it('reports a failed prompt post as an error result', async () => {
    const fake = new FakeOpenCodeClient();
    fake.on('POST', '/api/session', { data: { id: SID } });
    fake.on('POST', `/api/session/${SID}/prompt`, () => {
      throw new OpenCodeError(400, 'BadRequestError', 'prompt rejected');
    });
    const handle = await opencodeQuery(fake.asClient())({ prompt: promptOf(userMessage('hi')), options: { cwd: CWD } });
    try {
      const msgs = await takeUntilResult(handle);
      const result = msgs.at(-1);
      assert.equal(result?.type, 'result');
      assert.equal(result?.subtype, 'error_during_execution');
      assert.equal(result?.is_error, true);
      assert.deepEqual(result?.errors, ['prompt rejected']);
    } finally {
      handle.close();
    }
  });

  it('maps execution failures and interrupts to error results with the error message', async () => {
    for (const [evType, data, errors] of [
      ['session.execution.failed', { error: { type: 'provider_error', message: 'model unavailable' } }, ['model unavailable']],
      ['session.execution.interrupted', { reason: 'user' }, ['Interrupted']],
    ] as const) {
      const fake = new FakeOpenCodeClient();
      sessionRoutes(fake, () => {
        fake.push({ type: evType, data: { sessionID: SID, ...data } });
      });
      const handle = await opencodeQuery(fake.asClient())({
        prompt: promptOf(userMessage('hi')),
        options: { cwd: CWD },
      });
      try {
        const msgs = await takeUntilResult(handle);
        const result = msgs.at(-1);
        assert.equal(result?.type, 'result', evType);
        assert.equal(result?.is_error, true, evType);
        assert.deepEqual(result?.errors, [...errors], evType);
      } finally {
        handle.close();
      }
    }
  });
});

describe('opencodeQuery: permissions, resume, interrupt and close', () => {
  it('routes permission.asked through canUseTool and replies once / always / reject', async () => {
    const fake = new FakeOpenCodeClient();
    sessionRoutes(fake, () => {
      for (const [id, action, resources, save, message] of [
        ['per_1', 'shell', ['echo hi'], ['echo *'], 'Run a shell command'],
        ['per_2', 'write', ['C:\\work\\proj\\a.txt'], undefined, undefined],
        ['per_3', 'shell', ['rm -rf temp'], [], 'Delete temp folder'],
      ] as const) {
        fake.push({
          type: 'permission.asked',
          data: {
            id,
            sessionID: SID,
            action,
            resources: [...resources],
            ...(save ? { save: [...save] } : {}),
            ...(message ? { message } : {}),
            source: { type: 'tool', messageID: 'msg_a', id: `call_${id}` },
          },
        });
      }
    });
    fake.on('POST', `/api/session/${SID}/permission/per_1/reply`, undefined);
    fake.on('POST', `/api/session/${SID}/permission/per_2/reply`, undefined);
    fake.on('POST', `/api/session/${SID}/permission/per_3/reply`, undefined);

    const seen: { toolName: string; input: Record<string, unknown>; suggestions?: PermissionUpdate[] }[] = [];
    const canUseTool = async (
      toolName: string,
      input: Record<string, unknown>,
      o: { signal: AbortSignal; suggestions?: PermissionUpdate[]; toolUseID?: string; requestId?: string },
    ): Promise<PermissionResult> => {
      seen.push({ toolName, input, ...(o.suggestions ? { suggestions: o.suggestions } : {}) });
      if (o.requestId === 'per_1') return { behavior: 'allow', updatedPermissions: o.suggestions };
      if (o.requestId === 'per_2') return { behavior: 'allow' };
      return { behavior: 'deny', message: 'nope' };
    };

    const handle = await opencodeQuery(fake.asClient())({
      prompt: promptOf(userMessage('do things')),
      options: { cwd: CWD, canUseTool },
    });
    try {
      const collecting = takeUntilResult(handle);
      await waitFor(
        () => fake.calls.filter((c) => c.path.endsWith('/reply')).length >= 3,
        'three permission replies',
      );
      fake.push({ type: 'session.execution.succeeded', data: { sessionID: SID } });
      const msgs = await collecting;
      assert.equal(msgs.at(-1)?.type, 'result');

      const replies = Object.fromEntries(
        fake.calls.filter((c) => c.path.endsWith('/reply')).map((c) => [`${c.method} ${c.path}`, c.body]),
      );
      assert.deepEqual(replies[`POST /api/session/${SID}/permission/per_1/reply`], { decision: 'always' });
      assert.deepEqual(replies[`POST /api/session/${SID}/permission/per_2/reply`], { decision: 'once' });
      assert.deepEqual(replies[`POST /api/session/${SID}/permission/per_3/reply`], {
        decision: 'reject',
        message: 'nope',
      });

      assert.equal(seen[0].toolName, 'shell');
      assert.deepEqual(seen[0].input, {
        command: 'echo hi',
        resources: ['echo hi'],
        message: 'Run a shell command',
      });
      assert.deepEqual(seen[0].suggestions, [
        { type: 'addRules', behavior: 'allow', rules: [{ toolName: 'shell', ruleContent: 'echo *' }] },
      ]);
      assert.equal(seen[1].toolName, 'write');
      assert.equal(seen[1].input.path, 'C:\\work\\proj\\a.txt');
      assert.equal(seen[1].suggestions, undefined);
    } finally {
      handle.close();
    }
  });

  it('aborts a waiting permission without replying when the handle closes', async () => {
    const fake = new FakeOpenCodeClient();
    sessionRoutes(fake, () => {
      fake.push({
        type: 'permission.asked',
        data: {
          id: 'per_wait',
          sessionID: SID,
          action: 'shell',
          resources: ['echo hi'],
          source: { type: 'tool', messageID: 'msg_a', id: 'call_1' },
        },
      });
    });
    let signalAborted = false;
    let asked = false;
    const handle = await opencodeQuery(fake.asClient())({
      prompt: promptOf(userMessage('hold on')),
      options: {
        cwd: CWD,
        canUseTool: (_toolName, _input, o) => {
          asked = true;
          return new Promise<PermissionResult>((resolve) => {
            o.signal.addEventListener('abort', () => {
              signalAborted = true;
              resolve({ behavior: 'deny', message: 'Session stopped' });
            });
          });
        },
      },
    });
    await waitFor(() => asked, 'canUseTool to be called');
    handle.close();
    await flush();
    assert.equal(signalAborted, true);
    assert.equal(
      fake.calls.some((c) => c.path.endsWith('/reply')),
      false,
    );
  });

  it('resumes an existing session, rejects a missing one, and posts interrupt', async () => {
    const fake = new FakeOpenCodeClient();
    fake.on('GET', '/api/session/ses_old', { data: { id: 'ses_old' } });
    fake.on('POST', '/api/session/ses_old/prompt', { data: { id: 'msg_user1' } });
    fake.on('POST', '/api/session/ses_old/interrupt', { interrupted: true });
    const handle = await opencodeQuery(fake.asClient())({
      prompt: promptOf(userMessage('again')),
      options: { cwd: CWD, resume: 'ses_old' },
    });
    try {
      const it = handle[Symbol.asyncIterator]();
      const first = await it.next();
      assert.equal(first.value?.type, 'system');
      assert.equal(first.value?.subtype, 'init');
      assert.equal(first.value?.session_id, 'ses_old');
      assert.deepEqual(await handle.interrupt(), { interrupted: true });
      await waitFor(() => fake.calls.some((c) => c.path === '/api/session/ses_old/prompt'), 'prompt post');
    } finally {
      handle.close();
    }
    assert.equal(
      fake.calls.some((c) => c.method === 'POST' && c.path === '/api/session'),
      false,
      'resume must not create a session',
    );

    const missing = new FakeOpenCodeClient();
    missing.on('GET', '/api/session/ses_gone', () => {
      throw new OpenCodeError(404, 'SessionNotFoundError', 'Session not found: ses_gone');
    });
    await assert.rejects(
      async () =>
        opencodeQuery(missing.asClient())({
          prompt: promptOf(userMessage('hi')),
          options: { cwd: CWD, resume: 'ses_gone' },
        }),
      /OpenCode session not found: ses_gone/,
    );
  });

  it('closes the event stream when the abort controller fires', async () => {
    const fake = new FakeOpenCodeClient();
    sessionRoutes(fake);
    const ac = new AbortController();
    const handle = await opencodeQuery(fake.asClient())({
      prompt: promptOf(userMessage('hi')),
      options: { cwd: CWD, abortController: ac },
    });
    const iterator = handle[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.value?.subtype, 'init');
    ac.abort();
    const next = await iterator.next();
    assert.equal(next.done, true, 'stream ends after the abort controller fires');
  });
});
