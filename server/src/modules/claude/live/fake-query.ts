import { AsyncQueue } from './async-queue.ts';
import type { PermissionResult, QueryFn, QueryHandle, QueryOptions, SDKMessage, SDKUserMessage } from './types.ts';

/**
 * Test-only stand-in for the Agent SDK query(): records the options, reads the streaming input
 * like the real SDK does, and lets a test emit SDK messages. Never starts a real Claude session.
 */

export const SID1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const SID2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${(++seq).toString().padStart(12, '0')}`;

export const sdk = {
  init: (sessionId: string, cwd = 'C:\\work'): SDKMessage =>
    ({ type: 'system', subtype: 'init', session_id: sessionId, cwd, uuid: uuid(), tools: [], model: 'm' }) as unknown as SDKMessage,
  text: (sessionId: string, text: string, extra: Record<string, unknown> = {}): SDKMessage =>
    ({
      type: 'assistant',
      session_id: sessionId,
      uuid: uuid(),
      parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'text', text }] },
      ...extra,
    }) as unknown as SDKMessage,
  tool: (sessionId: string, name: string, input: unknown): SDKMessage =>
    ({
      type: 'assistant',
      session_id: sessionId,
      uuid: uuid(),
      parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${seq}`, name, input }] },
    }) as unknown as SDKMessage,
  toolResult: (sessionId: string): SDKMessage =>
    ({
      type: 'user',
      session_id: sessionId,
      uuid: uuid(),
      parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'out' }] },
    }) as unknown as SDKMessage,
  compact: (sessionId: string): SDKMessage =>
    ({ type: 'system', subtype: 'compact_boundary', session_id: sessionId, uuid: uuid(), compact_metadata: { trigger: 'auto', pre_tokens: 1 } }) as unknown as SDKMessage,
  success: (sessionId: string, result: string, extra: Record<string, unknown> = {}): SDKMessage =>
    ({
      type: 'result',
      subtype: 'success',
      session_id: sessionId,
      uuid: uuid(),
      result,
      is_error: false,
      duration_ms: 1234,
      total_cost_usd: 0.05,
      ...extra,
    }) as unknown as SDKMessage,
  error: (sessionId: string, subtype: string, errors: string[] = []): SDKMessage =>
    ({
      type: 'result',
      subtype,
      session_id: sessionId,
      uuid: uuid(),
      is_error: true,
      errors,
      duration_ms: 50,
      total_cost_usd: 0,
    }) as unknown as SDKMessage,
};

export class FakeQuery implements QueryHandle {
  readonly options: QueryOptions;
  /** User messages the "SDK" has read from the streaming input. */
  readonly inputs: SDKUserMessage[] = [];
  inputEnded = false;
  closed = false;
  interrupted = false;
  #out = new AsyncQueue<SDKMessage>();
  #error: unknown = null;
  #inputWaiters: (() => void)[] = [];

  constructor(prompt: AsyncIterable<SDKUserMessage>, options: QueryOptions) {
    this.options = options;
    options.abortController?.signal.addEventListener('abort', () => this.fail(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    void (async () => {
      for await (const m of prompt) {
        this.inputs.push(m);
        for (const w of this.#inputWaiters.splice(0)) w();
      }
      this.inputEnded = true;
      for (const w of this.#inputWaiters.splice(0)) w();
    })();
  }

  emit(...msgs: SDKMessage[]): void {
    for (const m of msgs) this.#out.push(m);
  }

  /** The process exits normally. */
  end(): void {
    this.#out.end();
  }

  /** The stream throws (crash / abort). */
  fail(err: unknown): void {
    if (this.#error === null) this.#error = err;
    this.#out.end();
  }

  /** Calls the canUseTool callback the manager passed, like the SDK does. */
  askPermission(toolName: string, input: Record<string, unknown>, signal = new AbortController().signal): Promise<PermissionResult | null> {
    const fn = this.options.canUseTool;
    if (!fn) throw new Error('no canUseTool');
    return fn(toolName, input, { signal, toolUseID: 'toolu_x', requestId: 'req_x', suggestions: [] });
  }

  /** Resolves once at least `n` user messages were read (or the input ended). */
  async waitForInputs(n: number): Promise<void> {
    while (this.inputs.length < n && !this.inputEnded) await new Promise<void>((r) => this.#inputWaiters.push(r));
  }

  async interrupt(): Promise<unknown> {
    this.interrupted = true;
    return undefined;
  }

  close(): void {
    this.closed = true;
    this.#out.end();
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    const it = this.#out[Symbol.asyncIterator]();
    return {
      next: async () => {
        const r = await it.next();
        if (r.done && this.#error !== null) throw this.#error;
        return r.done ? { value: undefined, done: true } : r;
      },
    };
  }
}

export interface FakeSdk {
  query: QueryFn;
  queries: FakeQuery[];
  /** Resolves with the n-th (0-based) query once it was created. */
  nth(n: number): Promise<FakeQuery>;
}

/**
 * A fake query() factory. `onStart` runs right after each query is created (e.g. to emit init),
 * so tests can script the session.
 */
export function fakeSdk(onStart?: (q: FakeQuery, index: number) => void): FakeSdk {
  const queries: FakeQuery[] = [];
  const waiters = new Map<number, ((q: FakeQuery) => void)[]>();
  const query: QueryFn = ({ prompt, options }) => {
    const q = new FakeQuery(prompt, options);
    const i = queries.push(q) - 1;
    onStart?.(q, i);
    for (const w of waiters.get(i) ?? []) w(q);
    waiters.delete(i);
    return q;
  };
  return {
    query,
    queries,
    nth: (n) =>
      queries[n]
        ? Promise.resolve(queries[n])
        : new Promise((r) => {
            const list = waiters.get(n) ?? [];
            list.push(r);
            waiters.set(n, list);
          }),
  };
}

/** Lets pending microtasks / message pumps run. */
export const tick = () => new Promise<void>((r) => setImmediate(r));
