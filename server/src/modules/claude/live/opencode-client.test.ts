import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess, spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import { OpenCodeClient, OpenCodeError, isOpenCodeNotFound } from './opencode-client.ts';

interface RecordedCall {
  url: string;
  init: RequestInit;
}

function fakeFetch(handler: (call: RecordedCall) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return handler(call);
  };
  return { fetch: fn as unknown as typeof fetch, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const BASIC = (pw: string) => `Basic ${Buffer.from(`opencode:${pw}`).toString('base64')}`;

describe('OpenCodeClient: JSON requests', () => {
  it('sends basic auth, JSON bodies and parses responses', async () => {
    const { fetch, calls } = fakeFetch(({ url }) => {
      if (url.endsWith('/api/session')) {
        return jsonResponse({ data: [{ id: 'ses_1' }] });
      }
      return new Response(null, { status: 204 });
    });
    const client = new OpenCodeClient({ url: 'http://127.0.0.1:9999/', password: 'secret', fetch });
    assert.deepEqual(await client.get('/api/session'), { data: [{ id: 'ses_1' }] });
    assert.equal(await client.post('/api/session/ses_1/interrupt'), undefined);
    await client.post('/api/session/ses_1/permission/per_1/reply', { decision: 'once' });
    await client.del('/api/session/ses_1');

    assert.equal(calls[0].url, 'http://127.0.0.1:9999/api/session');
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, BASIC('secret'));
    assert.equal(headers.Accept, 'application/json');
    assert.equal(calls[0].init.body, undefined);
    assert.equal(calls[1].init.body, undefined);
    assert.equal((calls[1].init.headers as Record<string, string>)['Content-Type'], undefined);
    assert.equal(calls[2].init.body, JSON.stringify({ decision: 'once' }));
    assert.equal((calls[2].init.headers as Record<string, string>)['Content-Type'], 'application/json');
    assert.equal(calls[3].init.method, 'DELETE');
    assert.equal(calls[3].url, 'http://127.0.0.1:9999/api/session/ses_1');
  });

  it('uses OPENCODE_SERVER_PASSWORD when url is set without a configured password', async () => {
    const prev = process.env.OPENCODE_SERVER_PASSWORD;
    process.env.OPENCODE_SERVER_PASSWORD = 'from-env';
    try {
      const { fetch, calls } = fakeFetch(() => jsonResponse({ ok: true }));
      const client = new OpenCodeClient({ url: 'http://127.0.0.1:9999', password: '', fetch });
      await client.get('/x');
      assert.equal((calls[0].init.headers as Record<string, string>).Authorization, BASIC('from-env'));
    } finally {
      if (prev === undefined) delete process.env.OPENCODE_SERVER_PASSWORD;
      else process.env.OPENCODE_SERVER_PASSWORD = prev;
    }
  });

  it('turns non-2xx OpenCode error bodies into OpenCodeError', async () => {
    const { fetch } = fakeFetch(({ url }) => {
      if (url.endsWith('/notfound')) {
        return jsonResponse({ _tag: 'SessionNotFoundError', sessionID: 'ses_x', message: 'Session not found: ses_x' }, 404);
      }
      if (url.endsWith('/conflict')) return jsonResponse({ _tag: 'BusyError', message: 'still running' }, 409);
      return new Response('plain gateway failure', { status: 502 });
    });
    const client = new OpenCodeClient({ url: 'http://127.0.0.1:9999', password: 'pw', fetch });

    await assert.rejects(
      async () => client.get('/notfound'),
      (err: unknown) =>
        err instanceof OpenCodeError &&
        err.status === 404 &&
        err.tag === 'SessionNotFoundError' &&
        err.message === 'Session not found: ses_x' &&
        isOpenCodeNotFound(err),
    );
    await assert.rejects(
      async () => client.get('/conflict'),
      (err: unknown) => err instanceof OpenCodeError && err.status === 409 && err.tag === 'BusyError' && !isOpenCodeNotFound(err),
    );
    await assert.rejects(
      async () => client.get('/gateway'),
      (err: unknown) => err instanceof OpenCodeError && err.status === 502 && err.message === 'plain gateway failure',
    );
  });

  it('maps network failures and invalid JSON to OpenCodeError', async () => {
    const failing = new OpenCodeClient({
      url: 'http://127.0.0.1:9999',
      password: 'pw',
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });
    await assert.rejects(
      async () => failing.get('/x'),
      (err: unknown) => err instanceof OpenCodeError && err.status === 0 && err.tag === 'network_error' && /fetch failed/.test(err.message),
    );
    const badJson = new OpenCodeClient({
      url: 'http://127.0.0.1:9999',
      password: 'pw',
      fetch: (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch,
    });
    await assert.rejects(
      async () => badJson.get('/x'),
      (err: unknown) => err instanceof OpenCodeError && err.tag === 'invalid_response',
    );
  });
});

describe('OpenCodeClient: SSE event stream', () => {
  it('parses chunked, multi-line and commented frames and aborts on close', async () => {
    const enc = new TextEncoder();
    let streamAborted = false;
    const { fetch, calls } = fakeFetch(({ init }) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode(': heartbeat\n\n'));
          controller.enqueue(enc.encode('data: {"type":"session.execution.started","data":{"sessionID":"ses_1"}}\n'));
          controller.enqueue(enc.encode('\ndata: {"type":"x",\ndata: "ok":true}\n\n'));
          init.signal?.addEventListener('abort', () => {
            streamAborted = true;
            try {
              controller.close();
            } catch {
              // already closed
            }
          });
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const client = new OpenCodeClient({ url: 'http://127.0.0.1:9999', password: 'pw', fetch });
    const events = await client.openEvents();
    assert.equal(calls[0].url, 'http://127.0.0.1:9999/api/event');
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, BASIC('pw'));
    assert.equal(headers.Accept, 'text/event-stream');

    const it = events[Symbol.asyncIterator]();
    const first = await it.next();
    assert.deepEqual(first.value, {
      type: 'session.execution.started',
      data: { sessionID: 'ses_1' },
    });
    const second = await it.next();
    assert.deepEqual(second.value, { type: 'x', ok: true });
    events.close();
    assert.equal((await it.next()).done, true);
    assert.equal(streamAborted, true);
  });

  it('throws OpenCodeError when the event request is rejected', async () => {
    const { fetch } = fakeFetch(() => jsonResponse({ _tag: 'UnauthorizedError', message: 'bad password' }, 401));
    const client = new OpenCodeClient({ url: 'http://127.0.0.1:9999', password: 'wrong', fetch });
    await assert.rejects(
      async () => client.openEvents(),
      (err: unknown) => err instanceof OpenCodeError && err.status === 401 && err.message === 'bad password',
    );
  });

  it('rejects openEvents when the abort signal is already aborted', async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse({}));
    const client = new OpenCodeClient({ url: 'http://127.0.0.1:9999', password: 'pw', fetch });
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(async () => client.openEvents(ac.signal), /Aborted/);
    assert.equal(calls.length, 0);
  });
});

class FakeChild extends EventEmitter {
  stdout = Object.assign(new EventEmitter(), { resume: () => undefined });
  stderr = Object.assign(new EventEmitter(), { resume: () => undefined });
  killed: (string | number | undefined)[] = [];
  kill(sig?: string | number): boolean {
    this.killed.push(sig);
    return true;
  }
}

interface SpawnCall {
  command: string;
  args: readonly string[];
  options: { env: NodeJS.ProcessEnv; stdio: unknown; windowsHide?: boolean };
}

function fakeSpawn(child: FakeChild, calls: SpawnCall[]): typeof spawn {
  return ((command: string, args: readonly string[], options: SpawnCall['options']) => {
    calls.push({ command, args, options });
    return child as unknown as ChildProcess;
  }) as unknown as typeof spawn;
}

describe('OpenCodeClient: spawning a local server', () => {
  it('spawns `serve` with a random password, parses the URL and kills only its own child on close', async () => {
    const child = new FakeChild();
    const childCalls: SpawnCall[] = [];
    const { fetch, calls } = fakeFetch(() => jsonResponse({ data: [] }));
    const client = new OpenCodeClient({
      command: 'opencode-test',
      port: 45678,
      fetch,
      spawn: fakeSpawn(child, childCalls),
      startTimeoutMs: 2_000,
    });
    const endpointPromise = client.endpoint();
    await new Promise<void>((r) => setImmediate(r));
    assert.equal(childCalls.length, 1);
    assert.equal(childCalls[0].command, 'opencode-test');
    assert.deepEqual(childCalls[0].args, ['serve', '--port', '45678', '--hostname', '127.0.0.1']);
    const env = childCalls[0].options.env;
    assert.equal(env.OPENCODE, undefined);
    assert.equal(env.OPENCODE_SESSION_ID, undefined);
    const pw = env.OPENCODE_SERVER_PASSWORD;
    assert.ok(pw && pw.length >= 24, 'random password is set for the spawned server');

    child.stdout.emit('data', Buffer.from('server listening on http://127.0.0.1:45678\nserver password ' + pw + '\n'));
    const endpoint = await endpointPromise;
    assert.equal(endpoint.baseUrl, 'http://127.0.0.1:45678');
    assert.equal(endpoint.authHeader, BASIC(pw));
    assert.equal(client.baseUrl, 'http://127.0.0.1:45678');

    await client.get('/api/session');
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, BASIC(pw));

    client.close();
    assert.deepEqual(child.killed, ['SIGTERM']);
    client.close();
    assert.deepEqual(child.killed, ['SIGTERM'], 'close is idempotent');
    await assert.rejects(async () => client.get('/api/session'), (err: unknown) => err instanceof OpenCodeError && err.tag === 'closed');
  });

  it('rejects with spawn_failed when the process errors, exits early or times out', async () => {
    {
      const child = new FakeChild();
      const client = new OpenCodeClient({
        port: 45678,
        fetch: fakeFetch(() => jsonResponse({})).fetch,
        spawn: fakeSpawn(child, []),
        startTimeoutMs: 2_000,
      });
      const p = client.endpoint();
      await new Promise<void>((r) => setImmediate(r));
      child.emit('error', new Error('ENOENT'));
      await assert.rejects(
        p,
        (err: unknown) => err instanceof OpenCodeError && err.tag === 'spawn_failed' && /ENOENT/.test(err.message),
      );
    }
    {
      const child = new FakeChild();
      const client = new OpenCodeClient({
        port: 45678,
        fetch: fakeFetch(() => jsonResponse({})).fetch,
        spawn: fakeSpawn(child, []),
        startTimeoutMs: 2_000,
      });
      const p = client.endpoint();
      await new Promise<void>((r) => setImmediate(r));
      child.stderr.emit('data', Buffer.from('boom: bad config\n'));
      child.emit('exit', 1, null);
      await assert.rejects(
        p,
        (err: unknown) => err instanceof OpenCodeError && err.tag === 'spawn_failed' && /bad config/.test(err.message),
      );
    }
    {
      const child = new FakeChild();
      const client = new OpenCodeClient({
        port: 45678,
        fetch: fakeFetch(() => jsonResponse({})).fetch,
        spawn: fakeSpawn(child, []),
        startTimeoutMs: 20,
      });
      await assert.rejects(
        client.endpoint(),
        (err: unknown) => err instanceof OpenCodeError && err.tag === 'start_timeout',
      );
      assert.deepEqual(child.killed, ['SIGTERM']);
    }
  });

  it('uses a free port when port is 0 and closes a child that finishes starting after close', async () => {
    const child = new FakeChild();
    const childCalls: SpawnCall[] = [];
    const client = new OpenCodeClient({
      port: 0,
      fetch: fakeFetch(() => jsonResponse({})).fetch,
      spawn: fakeSpawn(child, childCalls),
      startTimeoutMs: 2_000,
    });
    const p = client.endpoint();
    for (let i = 0; i < 20 && childCalls.length === 0; i++) await new Promise<void>((r) => setImmediate(r));
    const port = childCalls[0].args[2];
    assert.match(port, /^\d+$/);
    assert.notEqual(port, '0');
    client.close();
    child.stdout.emit('data', `server listening on http://127.0.0.1:${port}\n`);
    await assert.rejects(p, (err: unknown) => err instanceof OpenCodeError && err.tag === 'closed');
    assert.deepEqual(child.killed, ['SIGTERM']);
  });
});
