import { randomUUID } from 'node:crypto';
import { AsyncQueue } from './async-queue.ts';
import { isOpenCodeNotFound, OpenCodeError, type OpenCodeClient, type OpenCodeEvent, type OpenCodeEventStream, type OpenCodeLogger } from './opencode-client.ts';
import type { PermissionUpdate, QueryFn, QueryHandle, QueryOptions, SDKMessage, SDKUserMessage } from './types.ts';

/**
 * OpenCode-backed QueryFn for the live SessionManager: each SDK-shaped query is one OpenCode
 * session. User messages become POST /api/session/{id}/prompt items (with the manager's message
 * id as the prompt id, so live and history ids match); OpenCode SSE events become SDK-shaped
 * stream messages (init, assistant text, tool calls, result). Permission questions are routed
 * through canUseTool (the phone broker) and answered with once / always / reject.
 */

interface TextBlock {
  assistantMessageID: string;
  ordinal: number;
  text: string;
  done: boolean;
  emitted: boolean;
}

interface PromptPayload {
  id: string;
  text: string;
  files: { uri: string }[];
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function errMessage(err: unknown): string {
  if (err instanceof OpenCodeError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function abortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

/** What the manager needs from one query stream (same contract as an SDK Query). */
class MessageStream implements AsyncIterable<SDKMessage> {
  #q = new AsyncQueue<SDKMessage>();
  #error: unknown = null;
  #iterated = false;

  push(msg: SDKMessage): void {
    this.#q.push(msg);
  }

  end(): void {
    this.#q.end();
  }

  fail(err: unknown): void {
    if (this.#error === null) this.#error = err;
    this.#q.end();
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    if (this.#iterated) throw new Error('MessageStream can only be consumed once');
    this.#iterated = true;
    const it = this.#q[Symbol.asyncIterator]();
    return {
      next: async () => {
        const r = await it.next();
        if (r.done && this.#error !== null) {
          const err = this.#error;
          this.#error = null;
          throw err;
        }
        return r;
      },
    };
  }
}

function initMessage(sessionId: string, cwd: string | undefined): SDKMessage {
  return {
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    ...(cwd ? { cwd } : {}),
    uuid: randomUUID(),
    tools: [],
    model: 'opencode',
  } as SDKMessage;
}

function assistantMessage(sessionId: string, uuid: string, content: unknown[]): SDKMessage {
  return {
    type: 'assistant',
    uuid,
    session_id: sessionId,
    parent_tool_use_id: null,
    message: { role: 'assistant', content },
  } as SDKMessage;
}

function resultMessage(
  sessionId: string,
  subtype: string,
  opts: { result?: string; isError: boolean; errors?: string[]; durationMs: number },
): SDKMessage {
  return {
    type: 'result',
    subtype,
    uuid: randomUUID(),
    session_id: sessionId,
    ...(opts.result !== undefined ? { result: opts.result } : {}),
    is_error: opts.isError,
    ...(opts.errors ? { errors: opts.errors } : {}),
    duration_ms: opts.durationMs,
  } as SDKMessage;
}

/** Turns one SDK user message into an OpenCode prompt body. */
function promptPayload(msg: SDKUserMessage): PromptPayload {
  const uuid = typeof msg.uuid === 'string' && msg.uuid ? msg.uuid : `msg_${randomUUID().replace(/-/g, '')}`;
  const content = msg.message?.content;
  let text = '';
  const files: { uri: string }[] = [];
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const b of content) {
      if (!isObj(b)) continue;
      if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
      else if (b.type === 'image' && isObj(b.source) && typeof b.source.data === 'string') {
        const media = typeof b.source.media_type === 'string' ? b.source.media_type : 'image/jpeg';
        files.push({ uri: `data:${media};base64,${b.source.data}` });
      }
    }
    text = texts.join('\n');
  }
  return { id: uuid, text, files };
}

function errorTextOf(error: unknown): string {
  if (isObj(error)) {
    const m = str(error.message);
    if (m && m.trim()) return m;
    const t = str(error.type);
    if (t) return t;
  }
  if (typeof error === 'string' && error.trim()) return error;
  return 'OpenCode run failed';
}

async function startQuery(
  client: OpenCodeClient,
  prompt: AsyncIterable<SDKUserMessage>,
  options: QueryOptions,
  log?: OpenCodeLogger,
): Promise<QueryHandle> {
  const internal = new AbortController();
  const ext = options.abortController;
  const onExtAbort = () => internal.abort();
  if (ext) {
    if (ext.signal.aborted) internal.abort();
    else ext.signal.addEventListener('abort', onExtAbort, { once: true });
  }

  let sessionId = options.resume;
  if (sessionId) {
    // A resume names an existing OpenCode session; fail fast with a clear error when it is gone.
    try {
      await client.get(`/api/session/${encodeURIComponent(sessionId)}`);
    } catch (err) {
      if (isOpenCodeNotFound(err)) throw new Error(`OpenCode session not found: ${sessionId}`);
      throw err;
    }
  } else {
    const cwd = options.cwd ?? process.cwd();
    const created = await client.post<{ data?: { id?: unknown } }>('/api/session', { location: { directory: cwd } });
    const id = created?.data?.id;
    if (typeof id !== 'string' || !id) throw new Error('OpenCode did not return a session id');
    sessionId = id;
  }
  if (internal.signal.aborted) {
    if (ext) ext.signal.removeEventListener('abort', onExtAbort);
    throw abortError();
  }

  let events: OpenCodeEventStream;
  try {
    events = await client.openEvents(internal.signal);
  } catch (err) {
    if (ext) ext.signal.removeEventListener('abort', onExtAbort);
    throw err;
  }

  const stream = new MessageStream();
  let closed = false;
  let turnStartedAt: number | null = null;
  let turnText = '';
  const assistantCounts = new Map<string, number>();
  const textBlocks = new Map<string, TextBlock>();
  const pendingPermissions = new Map<string, AbortController>();
  const toolNames = new Map<string, string>();
  let lastAssistantMessageID: string | undefined;

  const nextMessageId = (assistantMessageID: string): string => {
    const n = assistantCounts.get(assistantMessageID) ?? 0;
    assistantCounts.set(assistantMessageID, n + 1);
    return n === 0 ? assistantMessageID : `${assistantMessageID}#${n}`;
  };

  const emitAssistantText = (assistantMessageID: string, text: string): void => {
    if (!text.trim()) return;
    const uuid = nextMessageId(assistantMessageID);
    stream.push(assistantMessage(sessionId as string, uuid, [{ type: 'text', text }]));
    turnText = turnText ? `${turnText}\n${text}` : text;
  };

  const blockKey = (assistantMessageID: string, ordinal: number): string => `${assistantMessageID}\u0000${ordinal}`;
  const textBlock = (data: Record<string, unknown>): TextBlock | null => {
    const assistantMessageID = str(data.assistantMessageID);
    if (!assistantMessageID) return null;
    const ordinal = typeof data.ordinal === 'number' ? data.ordinal : 0;
    const key = blockKey(assistantMessageID, ordinal);
    let b = textBlocks.get(key);
    if (!b) {
      b = { assistantMessageID, ordinal, text: '', done: false, emitted: false };
      textBlocks.set(key, b);
    }
    return b;
  };

  const abortPermissions = (): void => {
    for (const ac of pendingPermissions.values()) ac.abort();
    pendingPermissions.clear();
  };

  const finishTurn = (kind: 'success' | 'failed' | 'interrupted', data: Record<string, unknown>): void => {
    // A block that never got its ended event (interrupt / crash) still carries streamed text.
    for (const b of textBlocks.values()) {
      if (!b.emitted && b.done === false && b.text.trim()) {
        b.emitted = true;
        emitAssistantText(b.assistantMessageID, b.text);
      }
    }
    textBlocks.clear();
    abortPermissions();
    const durationMs = turnStartedAt !== null ? Math.max(0, Date.now() - turnStartedAt) : 0;
    const text = turnText.trim();
    turnText = '';
    turnStartedAt = null;
    if (kind === 'success') {
      stream.push(resultMessage(sessionId as string, 'success', { result: text, isError: false, durationMs }));
      return;
    }
    if (kind === 'failed') {
      const msg = errorTextOf(data.error);
      // Same id as the failed raw assistant message, so the live error and history line up.
      const uuid = lastAssistantMessageID ?? randomUUID();
      stream.push({
        ...resultMessage(sessionId as string, 'error_during_execution', { isError: true, errors: [msg], durationMs }),
        uuid,
      });
      return;
    }
    const reason = str(data.reason) ?? 'user';
    stream.push(
      resultMessage(sessionId as string, 'error_interrupted', {
        isError: true,
        errors: [reason === 'user' ? 'Interrupted' : `Interrupted (${reason})`],
        durationMs,
      }),
    );
  };

  const onPermissionReplied = (data: Record<string, unknown>): void => {
    const requestId = str(data.requestID);
    if (!requestId) return;
    const ac = pendingPermissions.get(requestId);
    if (!ac) return;
    pendingPermissions.delete(requestId);
    ac.abort();
  };

  const onPermissionAsked = (data: Record<string, unknown>): void => {
    const requestId = str(data.id);
    if (!requestId || closed || internal.signal.aborted) return;
    const toolName = str(data.action)?.trim() || 'tool';
    const resources = Array.isArray(data.resources)
      ? data.resources.filter((r): r is string => typeof r === 'string')
      : [];
    const input: Record<string, unknown> = { resources };
    if (toolName === 'shell') input.command = resources.join(' ');
    else if (resources.length === 1) input.path = resources[0];
    const detail = str(data.message);
    if (detail) input.message = detail;
    const save = Array.isArray(data.save) ? data.save.filter((s): s is string => typeof s === 'string') : [];
    const suggestions: PermissionUpdate[] | undefined = save.length
      ? [{ type: 'addRules', rules: save.map((ruleContent) => ({ toolName, ruleContent })), behavior: 'allow' }]
      : undefined;
    const source = isObj(data.source) ? data.source : undefined;
    const toolUseID = source ? str(source.id) : undefined;

    const ac = new AbortController();
    const onInternalAbort = () => ac.abort();
    if (internal.signal.aborted) return;
    internal.signal.addEventListener('abort', onInternalAbort, { once: true });
    pendingPermissions.set(requestId, ac);

    void (async () => {
      let decision: 'once' | 'always' | 'reject' = 'reject';
      let message: string | undefined;
      try {
        const fn = options.canUseTool;
        if (!fn) {
          message = 'Tool use is not available';
        } else {
          const res = await fn(toolName, input, {
            signal: ac.signal,
            ...(suggestions ? { suggestions } : {}),
            ...(toolUseID ? { toolUseID } : {}),
            requestId,
          });
          if (res?.behavior === 'allow') {
            decision = Array.isArray(res.updatedPermissions) && res.updatedPermissions.length > 0 ? 'always' : 'once';
          } else {
            decision = 'reject';
            if (typeof res?.message === 'string' && res.message) message = res.message;
          }
        }
      } catch {
        decision = 'reject';
      }
      try {
        if (ac.signal.aborted || closed) return;
        await client.post(`/api/session/${encodeURIComponent(sessionId as string)}/permission/${encodeURIComponent(requestId)}/reply`, {
          decision,
          ...(message ? { message } : {}),
        });
      } catch (err) {
        if (!isOpenCodeNotFound(err) && !closed) {
          log?.warn?.({ err, sessionId, requestId }, 'claude: could not reply to an OpenCode permission request');
        }
      } finally {
        internal.signal.removeEventListener('abort', onInternalAbort);
        if (pendingPermissions.get(requestId) === ac) pendingPermissions.delete(requestId);
      }
    })();
  };

  const handleEvent = (ev: OpenCodeEvent): void => {
    const data = isObj(ev.data) ? ev.data : {};
    if (data.sessionID !== sessionId) return;
    const assistantMessageID = str(data.assistantMessageID);
    if (assistantMessageID) lastAssistantMessageID = assistantMessageID;
    switch (ev.type) {
      case 'session.execution.started': {
        if (turnStartedAt === null) turnStartedAt = Date.now();
        break;
      }
      case 'session.text.started': {
        textBlock(data);
        break;
      }
      case 'session.text.delta': {
        const b = textBlock(data);
        if (b && typeof data.delta === 'string') b.text += data.delta;
        break;
      }
      case 'session.text.ended': {
        const b = textBlock(data);
        if (!b) break;
        if (typeof data.text === 'string') b.text = data.text;
        b.done = true;
        if (!b.emitted && b.text.trim()) {
          b.emitted = true;
          emitAssistantText(b.assistantMessageID, b.text);
        }
        break;
      }
      case 'session.tool.input.started': {
        const id = str(data.id);
        const name = str(data.name)?.trim();
        if (id && name) toolNames.set(id, name);
        break;
      }
      case 'session.tool.called': {
        const aid = str(data.assistantMessageID);
        if (!aid) break;
        const toolId = str(data.id) ?? '';
        const name = toolNames.get(toolId) || 'tool';
        const toolInput = isObj(data.input) ? data.input : {};
        stream.push(
          assistantMessage(sessionId as string, nextMessageId(aid), [
            { type: 'tool_use', id: toolId, name, input: toolInput },
          ]),
        );
        break;
      }
      case 'permission.asked': {
        onPermissionAsked(data);
        break;
      }
      case 'permission.replied': {
        onPermissionReplied(data);
        break;
      }
      case 'session.execution.succeeded': {
        finishTurn('success', data);
        break;
      }
      case 'session.execution.failed': {
        finishTurn('failed', data);
        break;
      }
      case 'session.execution.interrupted': {
        finishTurn('interrupted', data);
        break;
      }
      default:
        break;
    }
  };

  // Init goes out first: the manager registers the session id before any turn output.
  stream.push(initMessage(sessionId, options.cwd));

  const pumpEvents = (async () => {
    try {
      for await (const ev of events) {
        if (closed) break;
        handleEvent(ev);
      }
      if (!closed) {
        if (internal.signal.aborted) close();
        else stream.fail(new Error('OpenCode event stream ended'));
      }
    } catch (err) {
      if (!closed) {
        if (internal.signal.aborted) close();
        else {
          log?.warn?.({ err, sessionId }, 'claude: OpenCode event stream failed');
          stream.fail(err instanceof Error ? err : new Error(errMessage(err)));
        }
      }
    }
  })();

  const promptOne = async (m: SDKUserMessage): Promise<void> => {
    const body = promptPayload(m);
    try {
      await client.post(`/api/session/${encodeURIComponent(sessionId as string)}/prompt`, {
        id: body.id,
        text: body.text,
        ...(body.files.length ? { files: body.files } : {}),
      });
      if (turnStartedAt === null) turnStartedAt = Date.now();
    } catch (err) {
      if (closed) return;
      log?.warn?.({ err, sessionId }, 'claude: OpenCode prompt failed');
      const msg = errorTextOf(err);
      turnText = '';
      turnStartedAt = null;
      stream.push(
        resultMessage(sessionId as string, 'error_during_execution', { isError: true, errors: [msg], durationMs: 0 }),
      );
    }
  };

  const pumpPrompts = (async () => {
    try {
      for await (const m of prompt) {
        if (closed) break;
        if (!isObj(m) || m.type !== 'user') continue;
        await promptOne(m);
      }
    } catch (err) {
      if (!closed) stream.fail(err);
    }
  })();

  // Keep the background pumps from surfacing as unhandled rejections; they report via the stream.
  void pumpEvents.catch(() => undefined);
  void pumpPrompts.catch(() => undefined);

  function close(): void {
    if (closed) return;
    closed = true;
    if (ext) ext.signal.removeEventListener('abort', onExtAbort);
    abortPermissions();
    try {
      events.close();
    } catch {
      // ignore
    }
    try {
      internal.abort();
    } catch {
      // ignore
    }
    stream.end();
  }

  return {
    interrupt: async (): Promise<unknown> => {
      if (closed) return undefined;
      return client.post(`/api/session/${encodeURIComponent(sessionId as string)}/interrupt`);
    },
    close,
    [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator](),
  };
}

/** OpenCode-backed replacement for the Claude SDK query() used by SessionManager. */
export function opencodeQuery(client: OpenCodeClient, log?: OpenCodeLogger): QueryFn {
  return ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: QueryOptions }) =>
    startQuery(client, prompt, options, log);
}
