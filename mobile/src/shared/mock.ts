/**
 * Mock mode: the whole app runs on sample data with no PC (EXPO_PUBLIC_MOCK=1), and every screen can be
 * tested and screenshotted in isolation. Each section registers handlers for ITS endpoints in its own
 * mocks.ts; sample content should match the approved design (design/out/v2-*.jpg). ORCHESTRATOR-OWNED.
 */
import { ApiError, type ApiClient, type MediaSource, type Query } from './api';
import type { BusEvent, EventSource } from './events';

export interface MockRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
}

export type MockHandler = (req: MockRequest) => unknown | Promise<unknown>;

/** Keys: "GET /api/claude/sessions", "POST /api/claude/sessions/:id/messages". Throw ApiError for error cases. */
export type MockHandlers = Record<string, MockHandler>;

export function matchMock(handlers: MockHandlers, method: string, path: string) {
  for (const [key, handler] of Object.entries(handlers)) {
    const [m, pattern] = key.split(' ');
    if (m !== method) continue;
    const want = pattern.split('/');
    const got = path.split('/');
    if (want.length !== got.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < want.length; i++) {
      if (want[i].startsWith(':')) params[want[i].slice(1)] = decodeURIComponent(got[i]);
      else if (want[i] !== got[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { handler, params };
  }
  return null;
}

function toQuery(q?: Query): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(q ?? {})) if (v !== undefined && v !== null) out[k] = String(v);
  return out;
}

/** An ApiClient answered by mock handlers. Unknown route → ApiError 404 "no_mock". */
export function createMockClient(handlers: MockHandlers, opts: { latencyMs?: number; mediaBase?: string } = {}): ApiClient {
  const call = async <T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> => {
    if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
    const found = matchMock(handlers, method, path);
    if (!found) throw new ApiError(404, 'no_mock', `No mock for ${method} ${path}`);
    return (await found.handler({ method, path, params: found.params, query: toQuery(query), body })) as T;
  };
  return {
    get: (path, o) => call('GET', path, undefined, o?.query),
    post: (path, body, o) => call('POST', path, body, o?.query),
    put: (path, body, o) => call('PUT', path, body, o?.query),
    del: (path, o) => call('DELETE', path, undefined, o?.query),
    upload: (path, files, o) => {
      o?.onProgress?.(1);
      return call('POST', path, { files, fields: o?.fields ?? {} }, o?.query);
    },
    media: (path, query): MediaSource => {
      const qs = new URLSearchParams(toQuery(query)).toString();
      return { uri: `${opts.mediaBase ?? 'mock://'}${path}${qs ? `?${qs}` : ''}`, headers: {} };
    },
  };
}

/** An EventSource you can push events into (tests, mock mode demos). */
export function createMockEvents(): EventSource & { emit(topic: string, data: unknown): void } {
  const listeners = new Set<{ prefix: string; fn: (e: BusEvent) => void }>();
  return {
    subscribe(prefix, fn) {
      const entry = { prefix, fn };
      listeners.add(entry);
      return () => listeners.delete(entry);
    },
    emit(topic, data) {
      const event: BusEvent = { topic, data, at: new Date().toISOString() };
      for (const l of [...listeners]) {
        if (l.prefix === '*' || topic === l.prefix || topic.startsWith(`${l.prefix}.`)) l.fn(event);
      }
    },
  };
}
