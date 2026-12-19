import { ApiError } from '@/shared/api';
import { FakeXhr, response } from '../test-fakes';
import { buildQuery, createHttpClient, createUnpairedClient, errorFromResponse } from './http';
import { parseRetryAfter, retryAfterSec } from './retry-after';
import { onUnpaired } from './unpaired';

const BASE = 'http://laptop.tail1234.ts.net:7420';

function setup(fetchImpl: jest.Mock, token: string | null = 'tok-1') {
  const onUnauthorized = jest.fn();
  const client = createHttpClient({ baseUrl: `${BASE}/`, token, fetchImpl: fetchImpl as unknown as typeof fetch, onUnauthorized, createXhr: () => new FakeXhr() as unknown as XMLHttpRequest });
  return { client, onUnauthorized };
}

describe('buildQuery', () => {
  test('encodes, skips null/undefined, stringifies booleans and numbers', () => {
    expect(buildQuery({ path: 'D:\\Projects & co', limit: 50, showHidden: false, cursor: undefined, x: null })).toBe('?path=D%3A%5CProjects%20%26%20co&limit=50&showHidden=false');
    expect(buildQuery()).toBe('');
    expect(buildQuery({})).toBe('');
  });
});

describe('createHttpClient', () => {
  test('GET sends bearer token + Accept, builds the URL and parses JSON', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(200, { items: [1], nextCursor: null }));
    const { client } = setup(fetchImpl);
    await expect(client.get('/api/files/list', { query: { path: 'C:\\', limit: 2 } })).resolves.toEqual({ items: [1], nextCursor: null });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${BASE}/api/files/list?path=C%3A%5C&limit=2`);
    expect(init.method).toBe('GET');
    expect(init.headers).toEqual({ Accept: 'application/json', Authorization: 'Bearer tok-1' });
    expect(init.body).toBeUndefined();
  });

  test('POST/PUT send JSON bodies, DELETE has none; empty response → undefined', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(204));
    const { client } = setup(fetchImpl);
    await expect(client.post('/api/claude/sessions', { cwd: 'D:\\Projects', prompt: 'hi' })).resolves.toBeUndefined();
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{"cwd":"D:\\\\Projects","prompt":"hi"}' });
    expect(fetchImpl.mock.calls[0][1].headers['Content-Type']).toBe('application/json');
    await client.put('/api/pc/clipboard', { text: 'x' });
    expect(fetchImpl.mock.calls[1][1].method).toBe('PUT');
    await client.del('/api/settings/devices/d1');
    expect(fetchImpl.mock.calls[2][1]).toMatchObject({ method: 'DELETE', body: undefined });
  });

  test('server error body becomes ApiError(status, code, message)', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(404, { error: { code: 'not_found', message: 'No such session' } }));
    const { client, onUnauthorized } = setup(fetchImpl);
    const err = await client.get('/api/claude/sessions/x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, code: 'not_found', message: 'No such session' });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  test('401 on an authenticated call → onUnauthorized + ApiError', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(401, { error: { code: 'unauthorized', message: 'Invalid or revoked token' } }));
    const { client, onUnauthorized } = setup(fetchImpl);
    await expect(client.get('/api/core/me')).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).toHaveBeenCalledWith('tok-1');
  });

  test('429 pairing_locked carries the Retry-After seconds', async () => {
    const body = { error: { code: 'pairing_locked', message: 'Too many wrong codes. Pairing is locked until 2026-12-18T10:05:00.000Z' } };
    const { client } = setup(jest.fn().mockResolvedValue(response(429, body, 'Too Many Requests', { 'Retry-After': '300' })), null);
    const err = await client.post('/api/pair', { code: '111111', deviceName: 'iPhone' }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 429, code: 'pairing_locked', retryAfterSec: 300 });
    expect(retryAfterSec(err)).toBe(300);
  });

  test('no Retry-After header → retryAfterSec(error) is null', async () => {
    const { client } = setup(jest.fn().mockResolvedValue(response(404, { error: { code: 'not_found', message: 'x' } })));
    const err = await client.get('/api/x').catch((e) => e);
    expect(retryAfterSec(err)).toBeNull();
    expect('retryAfterSec' in (err as object)).toBe(false);
  });

  test('401 without a token (wrong pairing code) does NOT unpair', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(401, { error: { code: 'invalid_code', message: 'Pairing code is wrong or expired' } }));
    const { client, onUnauthorized } = setup(fetchImpl, null);
    await expect(client.post('/api/pair', { code: '123456', deviceName: 'iPhone' })).rejects.toMatchObject({ code: 'invalid_code' });
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  test('default 401 handler emits the global "unpaired" signal', async () => {
    const heard = jest.fn();
    const off = onUnpaired(heard);
    const client = createHttpClient({ baseUrl: BASE, token: 't', fetchImpl: jest.fn().mockResolvedValue(response(401, {})) as unknown as typeof fetch });
    await expect(client.get('/api/core/me')).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith('t');
    off();
  });

  test('network failure → status 0 "network"', async () => {
    const { client } = setup(jest.fn().mockRejectedValue(new TypeError('Network request failed')));
    await expect(client.get('/api/health')).rejects.toMatchObject({ status: 0, code: 'network' });
  });

  test('timeout aborts the request → status 0 "timeout" (not "network": the PC may still be working)', async () => {
    jest.useFakeTimers();
    const fetchImpl = jest.fn((_url: string, init: RequestInit) => new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted')))));
    const { client } = setup(fetchImpl as unknown as jest.Mock);
    const p = client.get('/api/pc/status', { timeoutMs: 500 }).catch((e) => e);
    jest.advanceTimersByTime(501);
    const err = await p;
    expect(err).toMatchObject({ status: 0, code: 'timeout', message: 'The PC took too long to answer.' });
    jest.useRealTimers();
  });

  test('caller abort (react-query cancel) → "aborted"', async () => {
    const fetchImpl = jest.fn((_url: string, init: RequestInit) => new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted')))));
    const { client } = setup(fetchImpl as unknown as jest.Mock);
    const ctrl = new AbortController();
    const p = client.get('/api/media/items', { signal: ctrl.signal }).catch((e) => e);
    ctrl.abort();
    await expect(p).resolves.toMatchObject({ status: 0, code: 'aborted' });
  });

  test('non-JSON error body is tolerated', async () => {
    const { client } = setup(jest.fn().mockResolvedValue(response(502, 'Bad Gateway', 'Bad Gateway')));
    await expect(client.get('/api/x')).rejects.toMatchObject({ status: 502, code: 'http_502', message: 'Bad Gateway' });
  });

  test('media() → absolute URL + auth header', () => {
    const { client } = setup(jest.fn());
    expect(client.media('/api/media/items/m1/thumb', { size: 256 })).toEqual({
      uri: `${BASE}/api/media/items/m1/thumb?size=256`,
      headers: { Authorization: 'Bearer tok-1' },
    });
  });

  describe('upload', () => {
    test('multipart via XHR with fields, files, auth and progress', async () => {
      const { client } = setup(jest.fn());
      const progress = jest.fn();
      const p = client.upload<{ ok: true }>('/api/files/upload', [{ uri: 'file:///a.jpg', name: 'a.jpg', type: 'image/jpeg' }], {
        query: { dir: 'D:\\Photos', conflict: 'rename' },
        fields: { note: 'x' },
        onProgress: progress,
      });
      await Promise.resolve();
      await Promise.resolve();
      const xhr = FakeXhr.last!;
      expect(xhr.method).toBe('POST');
      expect(xhr.url).toBe(`${BASE}/api/files/upload?dir=D%3A%5CPhotos&conflict=rename`);
      expect(xhr.headers.Authorization).toBe('Bearer tok-1');
      expect(xhr.body).toBeInstanceOf(FormData);
      xhr.progress(31, 50);
      expect(progress).toHaveBeenLastCalledWith(0.62);
      xhr.respond(200, { ok: true });
      await expect(p).resolves.toEqual({ ok: true });
      expect(progress).toHaveBeenLastCalledWith(1);
    });

    test('server error → ApiError; network error → status 0', async () => {
      const { client, onUnauthorized } = setup(jest.fn());
      const p1 = client.upload('/api/claude/attachments', [{ uri: 'file:///b.png', name: 'b.png', type: 'image/png' }]);
      await Promise.resolve();
      await Promise.resolve();
      FakeXhr.last!.respond(413, { error: { code: 'too_large', message: 'File too large' } });
      await expect(p1).rejects.toMatchObject({ status: 413, code: 'too_large' });

      const p2 = client.upload('/api/claude/attachments', []);
      await Promise.resolve();
      await Promise.resolve();
      FakeXhr.last!.onerror?.();
      await expect(p2).rejects.toMatchObject({ status: 0, code: 'network' });

      const p3 = client.upload('/api/files/upload', []);
      await Promise.resolve();
      await Promise.resolve();
      FakeXhr.last!.respond(401, {});
      await expect(p3).rejects.toMatchObject({ status: 401 });
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });

    test('upload error keeps the Retry-After seconds', async () => {
      const { client } = setup(jest.fn());
      const p = client.upload('/api/files/upload', []);
      await Promise.resolve();
      await Promise.resolve();
      FakeXhr.last!.respond(429, { error: { code: 'rate_limited', message: 'Slow down' } }, { 'Retry-After': '12' });
      await expect(p).rejects.toMatchObject({ status: 429, code: 'rate_limited', retryAfterSec: 12 });
    });

    test('abort signal cancels the upload', async () => {
      const { client } = setup(jest.fn());
      const ctrl = new AbortController();
      const p = client.upload('/api/files/upload', [], { signal: ctrl.signal });
      await Promise.resolve();
      await Promise.resolve();
      ctrl.abort();
      await expect(p).rejects.toMatchObject({ code: 'aborted' });
      expect(FakeXhr.last!.aborted).toBe(true);

      const pre = new AbortController();
      pre.abort();
      await expect(client.upload('/api/files/upload', [], { signal: pre.signal })).rejects.toMatchObject({ code: 'aborted' });
    });
  });
});

test('parseRetryAfter: delta-seconds, HTTP-date, junk', () => {
  const now = Date.parse('2026-12-18T10:00:00.000Z');
  expect(parseRetryAfter('300', now)).toBe(300);
  expect(parseRetryAfter(' 0 ', now)).toBe(0);
  expect(parseRetryAfter('Fri, 18 Dec 2026 10:01:30 GMT', now)).toBe(90);
  expect(parseRetryAfter('Fri, 18 Dec 2026 09:00:00 GMT', now)).toBe(0);
  expect(parseRetryAfter('soon', now)).toBeNull();
  expect(parseRetryAfter('', now)).toBeNull();
  expect(parseRetryAfter(null, now)).toBeNull();
  expect(errorFromResponse(429, {}, '', '7')).toMatchObject({ retryAfterSec: 7 });
  expect(retryAfterSec(new Error('x'))).toBeNull();
});

test('errorFromResponse defaults', () => {
  expect(errorFromResponse(401, null)).toMatchObject({ code: 'unauthorized' });
  expect(errorFromResponse(500, {})).toMatchObject({ code: 'http_500', message: 'Request failed (500)' });
});

test('unpaired client rejects everything with "unpaired"', async () => {
  const c = createUnpairedClient();
  await expect(c.get('/api/x')).rejects.toMatchObject({ status: 0, code: 'unpaired' });
  await expect(c.upload('/api/x', [])).rejects.toMatchObject({ code: 'unpaired' });
  expect(c.media('/api/pc/screen')).toEqual({ uri: '', headers: {} });
});
