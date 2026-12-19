/**
 * The real ApiClient: fetch + timeout, JSON in/out, ApiError from { error: { code, message } },
 * status 0 / "network" when the PC can't be reached, status 0 / "timeout" when it accepted the request but didn't answer
 * in time (it may still be working on it — callers must not blindly retry), 401 on an authenticated call → emitUnpaired(token),
 * a Retry-After header (429 pairing_locked) → error.retryAfterSec (read it with retryAfterSec(error)).
 * Uploads use XMLHttpRequest + FormData (React Native file objects) for progress.
 */
import { Platform } from 'react-native';
import { ApiError, type ApiClient, type MediaSource, type Query, type RequestOptions, type UploadFile, type UploadOptions } from '@/shared/api';
import { parseRetryAfter, withRetryAfter } from './retry-after';
import { emitUnpaired } from './unpaired';

export const DEFAULT_TIMEOUT_MS = 15_000;
export const UPLOAD_TIMEOUT_MS = 30 * 60_000;

export interface HttpClientOptions {
  baseUrl: string;
  /** Bearer token; null for the public pairing calls (/api/health, /api/pair). */
  token?: string | null;
  fetchImpl?: typeof fetch;
  createXhr?: () => XMLHttpRequest;
  /** Called with this client's token on 401 for requests that carried one. Default: emitUnpaired(token). */
  onUnauthorized?: (token: string) => void;
  timeoutMs?: number;
}

export function buildQuery(query?: Query): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

function parseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * ApiError from an HTTP error response (server shape { error: { code, message } }, anything else tolerated).
 * `retryAfter` is the raw Retry-After header; when present the error carries `retryAfterSec`.
 */
export function errorFromResponse(status: number, body: unknown, statusText = '', retryAfter?: string | null): ApiError {
  const err = (body as { error?: { code?: unknown; message?: unknown } } | null | undefined)?.error;
  const code = typeof err?.code === 'string' ? err.code : status === 401 ? 'unauthorized' : `http_${status}`;
  const message = typeof err?.message === 'string' ? err.message : typeof body === 'string' && body && body.length < 200 ? body : statusText || `Request failed (${status})`;
  return withRetryAfter(new ApiError(status, code, message), parseRetryAfter(retryAfter));
}

export function createHttpClient(opts: HttpClientOptions): ApiClient {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const token = opts.token ?? null;
  const doFetch = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const unauthorized = opts.onUnauthorized ?? emitUnpaired;
  const auth: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const url = (path: string, query?: Query) => `${base}${path.startsWith('/') ? path : `/${path}`}${buildQuery(query)}`;

  const fail = (status: number, body: unknown, statusText?: string, retryAfter?: string | null): never => {
    if (status === 401 && token) unauthorized(token);
    throw errorFromResponse(status, body, statusText, retryAfter);
  };

  async function request<T>(method: string, path: string, body: unknown, o: RequestOptions = {}): Promise<T> {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, o.timeoutMs ?? opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const onAbort = () => ctrl.abort();
    if (o.signal?.aborted) ctrl.abort();
    o.signal?.addEventListener?.('abort', onAbort);

    const headers: Record<string, string> = { Accept: 'application/json', ...auth };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    try {
      let res: Response;
      try {
        res = await doFetch(url(path, o.query), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal });
      } catch {
        if (timedOut) throw new ApiError(0, 'timeout', 'The PC took too long to answer.');
        if (o.signal?.aborted) throw new ApiError(0, 'aborted', 'Request cancelled.');
        throw new ApiError(0, 'network', 'Can’t reach the PC.');
      }
      let text = '';
      try {
        text = await res.text();
      } catch {
        if (timedOut) throw new ApiError(0, 'timeout', 'The PC took too long to answer.');
        throw new ApiError(0, 'network', 'The connection dropped.');
      }
      const parsed = parseBody(text);
      if (!res.ok) return fail(res.status, parsed, res.statusText, res.headers?.get?.('retry-after'));
      return parsed as T;
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener?.('abort', onAbort);
    }
  }

  async function buildForm(files: UploadFile[], fields: Record<string, string> = {}): Promise<FormData> {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    for (const f of files) {
      if (Platform.OS === 'web') {
        const blob = await (await fetch(f.uri)).blob();
        form.append('file', blob, f.name);
      } else {
        // React Native's FormData accepts { uri, name, type } file objects.
        form.append('file', { uri: f.uri, name: f.name, type: f.type } as unknown as Blob);
      }
    }
    return form;
  }

  function upload<T>(path: string, files: UploadFile[], o: UploadOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const xhr = opts.createXhr ? opts.createXhr() : new XMLHttpRequest();
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        o.signal?.removeEventListener?.('abort', onAbort);
        fn();
      };
      const onAbort = () => xhr.abort();

      xhr.open('POST', url(path, o.query));
      xhr.setRequestHeader('Accept', 'application/json');
      for (const [k, v] of Object.entries(auth)) xhr.setRequestHeader(k, v);
      xhr.timeout = o.timeoutMs ?? UPLOAD_TIMEOUT_MS;
      if (xhr.upload) {
        xhr.upload.onprogress = (e: ProgressEvent) => {
          if (e.lengthComputable && e.total > 0) o.onProgress?.(Math.min(1, e.loaded / e.total));
        };
      }
      xhr.onload = () =>
        done(() => {
          const parsed = parseBody(xhr.responseText ?? '');
          if (xhr.status >= 200 && xhr.status < 300) {
            o.onProgress?.(1);
            resolve(parsed as T);
          } else {
            try {
              fail(xhr.status, parsed, xhr.statusText, xhr.getResponseHeader?.('retry-after'));
            } catch (e) {
              reject(e);
            }
          }
        });
      xhr.onerror = () => done(() => reject(new ApiError(0, 'network', 'Upload failed — can’t reach the PC.')));
      xhr.ontimeout = () => done(() => reject(new ApiError(0, 'network', 'Upload timed out.')));
      xhr.onabort = () => done(() => reject(new ApiError(0, 'aborted', 'Upload cancelled.')));

      if (o.signal?.aborted) {
        done(() => reject(new ApiError(0, 'aborted', 'Upload cancelled.')));
        return;
      }
      o.signal?.addEventListener?.('abort', onAbort);
      buildForm(files, o.fields).then(
        (form) => {
          if (!settled) xhr.send(form);
        },
        () => done(() => reject(new ApiError(0, 'file', 'Couldn’t read the file to upload.'))),
      );
    });
  }

  return {
    get: (path, o) => request('GET', path, undefined, o),
    post: (path, body, o) => request('POST', path, body, o),
    put: (path, body, o) => request('PUT', path, body, o),
    del: (path, o) => request('DELETE', path, undefined, o),
    upload,
    media: (path, query): MediaSource => ({ uri: url(path, query), headers: { ...auth } }),
  };
}

/** A client for when no PC is paired: every call fails with ApiError(0, "unpaired"). */
export function createUnpairedClient(): ApiClient {
  const no = () => Promise.reject(new ApiError(0, 'unpaired', 'This phone isn’t paired with a PC yet.'));
  return { get: no, post: no, put: no, del: no, upload: no, media: () => ({ uri: '', headers: {} }) };
}
