import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import { makeTestApp } from '../../shared/testing.ts';
import { DriveGate } from './drive-gate.ts';
import { installErrorHandler } from './errors.ts';
import { sendFileWithRange, type DownloadFs, type DownloadHandle } from './download.ts';
import { createFilesModule, validateWindowsPath } from './index.ts';
import type { PowerShellHost } from './powershell.ts';
import { etagFor } from './range.ts';

let root = '';
const content = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz'); // 36 bytes

before(async () => {
  root = validateWindowsPath(await mkdtemp(join(tmpdir(), 'pcr-files-dl-')));
  await writeFile(join(root, 'data.bin'), content);
  await writeFile(join(root, 'empty.txt'), '');
  await writeFile(join(root, 'Fotos März 📷.jpg'), 'jpegdata');
  await writeFile(join(root, 'page.html'), '<script>alert(1)</script>');
  await writeFile(join(root, 'clip.mp4'), 'mp4data');
  await mkdir(join(root, 'folder'));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

const noPowerShell: PowerShellHost = { run: async () => '', stop: () => undefined } as unknown as PowerShellHost;

async function setup() {
  const mod = createFilesModule({ powershell: noPowerShell, home: root, browser: { drives: async () => [] } });
  return makeTestApp(mod);
}

const url = (path: string, extra = '') => `/api/files/download?path=${encodeURIComponent(path)}${extra}`;

test('GET /download → 200 whole file with headers', async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: 'GET', url: url(join(root, 'data.bin')) });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.rawPayload, content);
    assert.equal(res.headers['content-length'], '36');
    assert.equal(res.headers['accept-ranges'], 'bytes');
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.equal(res.headers['content-disposition'], 'attachment; filename="data.bin"');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(String(res.headers.etag), /^"24-[0-9a-f]+"$/);
    assert.ok(res.headers['last-modified']);
  } finally {
    await t.cleanup();
  }
});

test('GET /download with Range → 206 partial content', async () => {
  const t = await setup();
  try {
    const p = join(root, 'data.bin');
    const a = await t.app.inject({ method: 'GET', url: url(p), headers: { range: 'bytes=10-19' } });
    assert.equal(a.statusCode, 206);
    assert.equal(a.payload, 'abcdefghij');
    assert.equal(a.headers['content-range'], 'bytes 10-19/36');
    assert.equal(a.headers['content-length'], '10');

    const b = await t.app.inject({ method: 'GET', url: url(p), headers: { range: 'bytes=-6' } });
    assert.equal(b.statusCode, 206);
    assert.equal(b.payload, 'uvwxyz');
    assert.equal(b.headers['content-range'], 'bytes 30-35/36');

    const c = await t.app.inject({ method: 'GET', url: url(p), headers: { range: 'bytes=30-' } });
    assert.equal(c.statusCode, 206);
    assert.equal(c.payload, 'uvwxyz');

    const d = await t.app.inject({ method: 'GET', url: url(p), headers: { range: 'bytes=35-1000' } });
    assert.equal(d.statusCode, 206);
    assert.equal(d.payload, 'z');
    assert.equal(d.headers['content-range'], 'bytes 35-35/36');
  } finally {
    await t.cleanup();
  }
});

test('GET /download with an unsatisfiable Range → 416 with Content-Range: bytes */size', async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: 'GET', url: url(join(root, 'data.bin')), headers: { range: 'bytes=36-' } });
    assert.equal(res.statusCode, 416);
    assert.equal(res.headers['content-range'], 'bytes */36');
    assert.equal(res.json().error.code, 'range_not_satisfiable');

    const empty = await t.app.inject({ method: 'GET', url: url(join(root, 'empty.txt')), headers: { range: 'bytes=0-' } });
    assert.equal(empty.statusCode, 416);
    assert.equal(empty.headers['content-range'], 'bytes */0');
  } finally {
    await t.cleanup();
  }
});

test('GET /download ignores malformed / multi ranges and stale If-Range (200 full)', async () => {
  const t = await setup();
  try {
    const p = join(root, 'data.bin');
    for (const range of ['bytes=5-2', 'bytes=0-1,4-5', 'lines=1-2', 'bytes=x-y']) {
      const res = await t.app.inject({ method: 'GET', url: url(p), headers: { range } });
      assert.equal(res.statusCode, 200, range);
      assert.equal(res.rawPayload.length, 36, range);
    }
    const stale = await t.app.inject({
      method: 'GET',
      url: url(p),
      headers: { range: 'bytes=0-1', 'if-range': '"stale-etag"' },
    });
    assert.equal(stale.statusCode, 200);
    assert.equal(stale.rawPayload.length, 36);

    const first = await t.app.inject({ method: 'GET', url: url(p) });
    const fresh = await t.app.inject({
      method: 'GET',
      url: url(p),
      headers: { range: 'bytes=0-1', 'if-range': String(first.headers.etag) },
    });
    assert.equal(fresh.statusCode, 206);
    assert.equal(fresh.payload, '01');
  } finally {
    await t.cleanup();
  }
});

test('GET /download: If-None-Match / If-Modified-Since → 304 without a body', async () => {
  const t = await setup();
  try {
    const p = join(root, 'data.bin');
    const first = await t.app.inject({ method: 'GET', url: url(p) });
    const a = await t.app.inject({ method: 'GET', url: url(p), headers: { 'if-none-match': String(first.headers.etag) } });
    assert.equal(a.statusCode, 304);
    assert.equal(a.payload, '');
    const b = await t.app.inject({
      method: 'GET',
      url: url(p),
      headers: { 'if-modified-since': String(first.headers['last-modified']) },
    });
    assert.equal(b.statusCode, 304);
    const c = await t.app.inject({ method: 'GET', url: url(p), headers: { 'if-none-match': '"other"' } });
    assert.equal(c.statusCode, 200);
  } finally {
    await t.cleanup();
  }
});

test('GET /download: empty file → 200 with Content-Length 0', async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: 'GET', url: url(join(root, 'empty.txt')) });
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload, '');
    assert.equal(res.headers['content-length'], '0');
    assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8');
  } finally {
    await t.cleanup();
  }
});

test('GET /download: Unicode name → RFC 5987 filename*; inline=true for media', async () => {
  const t = await setup();
  try {
    const p = join(root, 'Fotos März 📷.jpg');
    const res = await t.app.inject({ method: 'GET', url: url(p) });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'image/jpeg');
    assert.equal(
      res.headers['content-disposition'],
      `attachment; filename="Fotos M_rz _.jpg"; filename*=UTF-8''Fotos%20M%C3%A4rz%20%F0%9F%93%B7.jpg`,
    );
    const inline = await t.app.inject({ method: 'GET', url: url(join(root, 'clip.mp4'), '&inline=true') });
    assert.equal(inline.headers['content-type'], 'video/mp4');
    assert.equal(inline.headers['content-disposition'], 'inline; filename="clip.mp4"');
  } finally {
    await t.cleanup();
  }
});

test('GET /download: HTML is never inline and is sandboxed', async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: 'GET', url: url(join(root, 'page.html'), '&inline=true') });
    assert.equal(res.statusCode, 200);
    assert.ok(String(res.headers['content-disposition']).startsWith('attachment;'));
    assert.match(String(res.headers['content-security-policy']), /sandbox/);
  } finally {
    await t.cleanup();
  }
});

test('HEAD /download → headers only', async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: 'HEAD', url: url(join(root, 'data.bin')), headers: { range: 'bytes=0-3' } });
    assert.equal(res.statusCode, 206);
    assert.equal(res.headers['content-length'], '4');
    assert.equal(res.headers['content-range'], 'bytes 0-3/36');
    assert.equal(res.payload, '');
  } finally {
    await t.cleanup();
  }
});

test('GET /download errors: missing file 404, folder 400, invalid / UNC / relative paths 400, no path 400', async () => {
  const t = await setup();
  try {
    const missing = await t.app.inject({ method: 'GET', url: url(join(root, 'nope.bin')) });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, 'not_found');

    const folder = await t.app.inject({ method: 'GET', url: url(join(root, 'folder')) });
    assert.equal(folder.statusCode, 400);
    assert.equal(folder.json().error.code, 'not_a_file');

    for (const bad of ['relative\\x.txt', '\\\\server\\share\\x.txt', '\\\\?\\C:\\x.txt', 'C:\\a.txt:stream', 'C:\\CON']) {
      const res = await t.app.inject({ method: 'GET', url: url(bad) });
      assert.equal(res.statusCode, 400, bad);
      assert.equal(res.json().error.code, 'invalid_path', bad);
      assert.ok(!/at .*\.ts/.test(res.payload), 'no stack trace');
    }

    const none = await t.app.inject({ method: 'GET', url: '/api/files/download' });
    assert.equal(none.statusCode, 400);
    assert.equal(none.json().error.code, 'invalid_request');
  } finally {
    await t.cleanup();
  }
});

// ---- sendFileWithRange with a fake fs (error mapping, handle cleanup, use from another scope) ----

interface FakeHandle extends DownloadHandle {
  closed: number;
}

function fakeHandle(data: Buffer, kind: 'file' | 'dir' | 'other' = 'file'): FakeHandle {
  const h: FakeHandle = {
    closed: 0,
    stat: async () => ({
      size: data.length,
      mtimeMs: 1_700_000_000_000,
      isFile: () => kind === 'file',
      isDirectory: () => kind === 'dir',
    }),
    createReadStream: ({ start, end }) => Readable.from([data.subarray(start, end + 1)]),
    close: async () => {
      h.closed++;
    },
  };
  return h;
}

/** A bare Fastify app (no files error handler) — like the Media section would use the helper. */
async function bareApp(fs: DownloadFs, gate?: DriveGate, openTimeoutMs?: number) {
  const app = Fastify({ logger: false });
  app.get<{ Querystring: { p: string } }>('/f', async (req, reply) =>
    sendFileWithRange(reply, req.query.p, { fs, ...(gate ? { gate } : {}), ...(openTimeoutMs ? { openTimeoutMs } : {}), disposition: 'inline' }),
  );
  await app.ready();
  return app;
}

test('sendFileWithRange works in any scope and sends errors in the API format', async () => {
  const errors: Record<string, [number, string]> = {
    ENOENT: [404, 'not_found'],
    EACCES: [403, 'access_denied'],
    EPERM: [403, 'access_denied'],
    EBUSY: [409, 'busy'],
    EISDIR: [400, 'not_a_file'],
    EIO: [500, 'internal_error'],
  };
  for (const [code, [status, apiCode]] of Object.entries(errors)) {
    const app = await bareApp({ open: async () => Promise.reject(Object.assign(new Error(`secret detail ${code}`), { code })) });
    const res = await app.inject({ method: 'GET', url: '/f?p=C:\\x\\a.bin' });
    assert.equal(res.statusCode, status, code);
    assert.equal(res.json().error.code, apiCode, code);
    assert.ok(!res.payload.includes('secret detail'), 'raw system error text is not leaked');
    await app.close();
  }
});

test('sendFileWithRange: invalid path is rejected before any fs call', async () => {
  let opened = 0;
  const app = await bareApp({ open: async () => (opened++, fakeHandle(content)) });
  const res = await app.inject({ method: 'GET', url: `/f?p=${encodeURIComponent('\\\\evil\\share\\x')}` });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error.code, 'invalid_path');
  assert.equal(opened, 0);
  await app.close();
});

test('sendFileWithRange closes the handle for non-streaming answers (dir, other, 304, 416, HEAD)', async () => {
  const handles: FakeHandle[] = [];
  const mk = (kind: 'file' | 'dir' | 'other') => ({
    open: async () => {
      const h = fakeHandle(content, kind);
      handles.push(h);
      return h;
    },
  });
  const dirApp = await bareApp(mk('dir'));
  assert.equal((await dirApp.inject({ method: 'GET', url: '/f?p=C:\\d' })).json().error.code, 'not_a_file');
  await dirApp.close();
  const otherApp = await bareApp(mk('other'));
  assert.equal((await otherApp.inject({ method: 'GET', url: '/f?p=C:\\pipe' })).statusCode, 400);
  await otherApp.close();

  const app = await bareApp(mk('file'));
  const etag = etagFor({ size: content.length, mtimeMs: 1_700_000_000_000 });
  assert.equal((await app.inject({ method: 'GET', url: '/f?p=C:\\a.bin', headers: { 'if-none-match': etag } })).statusCode, 304);
  assert.equal((await app.inject({ method: 'GET', url: '/f?p=C:\\a.bin', headers: { range: 'bytes=99-' } })).statusCode, 416);
  const head = await app.inject({ method: 'HEAD', url: '/f?p=C:\\a.bin' });
  assert.equal(head.statusCode, 200);
  assert.equal(head.headers['content-length'], String(content.length));
  assert.equal(head.payload, '');
  const ok = await app.inject({ method: 'GET', url: '/f?p=C:\\a.bin', headers: { range: 'bytes=0-4' } });
  assert.equal(ok.statusCode, 206);
  assert.equal(ok.payload, '01234');
  assert.equal(ok.headers['content-disposition'], 'inline; filename="a.bin"');
  await app.close();

  // every handle but the streamed one was closed by the helper (the stream owns the last one)
  assert.deepEqual(
    handles.map((h) => h.closed),
    [1, 1, 1, 1, 1, 0],
  );
});

test('sendFileWithRange: a drive that does not answer → 503, and a late handle is closed', async () => {
  let resolveOpen: ((h: DownloadHandle) => void) | undefined;
  const late = fakeHandle(content);
  const gate = new DriveGate({ timeoutMs: 50 });
  const app = await bareApp(
    { open: () => new Promise<DownloadHandle>((r) => (resolveOpen = r)) },
    gate,
    30,
  );
  const res = await app.inject({ method: 'GET', url: '/f?p=Z:\\slow.bin' });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error.code, 'drive_not_responding');
  resolveOpen!(late);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(late.closed, 1);
  await app.close();
});

test('sendFileWithRange: a transfer that stops moving is ended and its stream (file handle) destroyed', async () => {
  const streams: Readable[] = [];
  const stalled: DownloadFs = {
    open: async () => ({
      ...fakeHandle(content),
      // one chunk, then nothing — like a reader that stopped reading or a network drive that hung
      createReadStream: () => {
        const s = new Readable({ read() {} });
        s.push(content.subarray(0, 10));
        streams.push(s);
        return s;
      },
    }),
  };
  const app = Fastify({ logger: false });
  app.get('/f', async (_req, reply) => sendFileWithRange(reply, 'C:\\a.bin', { fs: stalled, idleTimeoutMs: 50 }));
  await app.ready();
  try {
    const started = Date.now();
    // headers and the first bytes were sent, so the cut-off shows as a destroyed response
    await assert.rejects(app.inject({ method: 'GET', url: '/f' }), /destroyed/);
    assert.ok(Date.now() - started < 2000, 'ended instead of hanging');
    assert.equal(streams.length, 1);
    assert.equal(streams[0]!.destroyed, true, 'the file stream is destroyed (autoClose closes the handle)');
  } finally {
    await app.close();
  }
});

/** Fake fs whose read stream is built by `make` (hung drive, read error, …). */
function streamFs(make: () => Readable, streams: Readable[]): DownloadFs {
  return {
    open: async () => ({
      ...fakeHandle(content),
      createReadStream: () => {
        const s = make();
        streams.push(s);
        return s;
      },
    }),
  };
}

/** An app whose scope uses the files error handler — the case the reviewer reproduced. */
async function apiScopeApp(fs: DownloadFs) {
  const app = Fastify({ logger: false });
  await app.register(async (scope) => {
    installErrorHandler(scope);
    scope.get('/f', async (_req, reply) => sendFileWithRange(reply, 'Z:\\a.mp4', { fs, idleTimeoutMs: 50 }));
  });
  await app.ready();
  return app;
}

function assertApiError(res: { statusCode: number; headers: Record<string, unknown>; json(): any }, status: number, code: string) {
  assert.equal(res.statusCode, status);
  assert.match(String(res.headers['content-type']), /^application\/json/);
  assert.equal(res.json().error.code, code);
  assert.equal(res.headers['content-disposition'], undefined, 'no file headers on an error');
  assert.equal(res.headers['content-range'], undefined);
}

test('sendFileWithRange: a file that never yields a byte → API-format 503 drive_not_responding (any scope)', async () => {
  for (const mk of [apiScopeApp, async (fs: DownloadFs) => {
    // bare app with Fastify's default error handler, like another section using the helper
    const app = Fastify({ logger: false });
    app.get('/f', async (_req, reply) => sendFileWithRange(reply, 'Z:\\a.mp4', { fs, idleTimeoutMs: 50 }));
    await app.ready();
    return app;
  }]) {
    const streams: Readable[] = [];
    const app = await mk(streamFs(() => new Readable({ read() {} }), streams));
    try {
      const res = await app.inject({ method: 'GET', url: '/f' });
      assertApiError(res, 503, 'drive_not_responding');
      assert.equal(Number(res.headers['content-length']), Buffer.byteLength(res.payload), 'Content-Length is the JSON body');
      assert.equal(streams[0]!.destroyed, true, 'the file stream (and with it the handle) is closed');
    } finally {
      await app.close();
    }
  }
});

test('sendFileWithRange: a read error before the first byte → API-format error, not a broken stream', async () => {
  const cases: Array<[string, number, string]> = [
    ['EBUSY', 409, 'busy'],
    ['EIO', 500, 'internal_error'],
  ];
  for (const [code, status, apiCode] of cases) {
    const streams: Readable[] = [];
    const failing = () =>
      new Readable({
        read() {
          this.destroy(Object.assign(new Error(`secret detail ${code}`), { code }));
        },
      });
    const app = await apiScopeApp(streamFs(failing, streams));
    try {
      const res = await app.inject({ method: 'GET', url: '/f' });
      assertApiError(res, status, apiCode);
      assert.ok(!res.payload.includes('secret detail'));
      assert.equal(streams[0]!.destroyed, true);
    } finally {
      await app.close();
    }
  }
});
