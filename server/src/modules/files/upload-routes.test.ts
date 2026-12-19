import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { PassThrough } from 'node:stream';
import { after, before, test } from 'node:test';
import fastifyMultipart from '@fastify/multipart';
import Fastify from 'fastify';
import { makeTestApp, makeTestContext } from '../../shared/testing.ts';
import { createFilesModule, validateWindowsPath, type FilesUploadOptions } from './index.ts';
import type { PowerShellHost } from './powershell.ts';
import { isUploadTempName } from './upload.ts';
import { multipartBody } from './upload-test-helpers.ts';

let root = '';
let n = 0;

before(async () => {
  root = validateWindowsPath(await mkdtemp(join(tmpdir(), 'pcr-files-upr-')));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

const noPowerShell = { run: async () => '', stop: () => undefined } as unknown as PowerShellHost;

async function setup(upload: FilesUploadOptions = {}) {
  const dir = join(root, `case${n++}`);
  await mkdir(dir);
  const mod = createFilesModule({
    powershell: noPowerShell,
    home: root,
    browser: { drives: async () => [] },
    upload: { protectedFolders: [join(root, 'guarded')], ...upload },
  });
  const t = await makeTestApp(mod);
  return { ...t, dir };
}

const url = (dir: string, extra = '') => `/api/files/upload?dir=${encodeURIComponent(dir)}${extra}`;

async function noTempFiles(dir: string) {
  assert.deepEqual((await readdir(dir)).filter(isUploadTempName), []);
}

test('POST /upload saves one file → 200 { dir, items } and publishes files.uploaded', async () => {
  const t = await setup();
  try {
    const form = multipartBody([{ filename: 'IMG_0001.HEIC', content: 'heicdata', contentType: 'image/heic' }]);
    const res = await t.app.inject({ method: 'POST', url: url(t.dir), ...form });
    assert.equal(res.statusCode, 200, res.payload);
    const out = res.json();
    assert.equal(out.dir, t.dir);
    assert.equal(out.items.length, 1);
    const item = out.items[0];
    assert.equal(item.name, 'IMG_0001.HEIC');
    assert.equal(item.path, join(t.dir, 'IMG_0001.HEIC'));
    assert.equal(item.size, 8);
    assert.equal(item.ext, 'heic');
    assert.equal(item.type, 'file');
    assert.equal(item.renamed, false);
    assert.equal(await readFile(item.path, 'utf8'), 'heicdata');

    const ev = t.events.filter((e) => e.topic === 'files.uploaded');
    assert.equal(ev.length, 1);
    assert.deepEqual(ev[0]!.data, { dir: t.dir, ...item });
    assert.equal(t.sent.length, 0, 'no notifications');
    await noTempFiles(t.dir);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: several files in one request, plain fields ignored', async () => {
  const t = await setup();
  try {
    const form = multipartBody(
      [
        { filename: 'a.jpg', content: 'A' },
        { filename: 'b.mov', content: Buffer.alloc(5000, 7), field: 'other' },
        { filename: 'a.jpg', content: 'A2' },
      ],
      { note: 'hello' },
    );
    const res = await t.app.inject({ method: 'POST', url: url(t.dir), ...form });
    assert.equal(res.statusCode, 200, res.payload);
    assert.deepEqual(
      res.json().items.map((i: { name: string }) => i.name),
      ['a.jpg', 'b.mov', 'a (1).jpg'],
    );
    assert.equal((await readFile(join(t.dir, 'b.mov'))).length, 5000);
    assert.equal(t.events.filter((e) => e.topic === 'files.uploaded').length, 3);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: UTF-8 file names arrive intact (iOS)', async () => {
  const t = await setup();
  try {
    const form = multipartBody([{ filename: 'Fotos März 📷.jpg', content: 'x' }]);
    const res = await t.app.inject({ method: 'POST', url: url(t.dir), ...form });
    assert.equal(res.statusCode, 200, res.payload);
    assert.equal(res.json().items[0].name, 'Fotos März 📷.jpg');
    assert.deepEqual(await readdir(t.dir), ['Fotos März 📷.jpg']);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: hostile names are sanitized and stay in the folder', async () => {
  const t = await setup();
  try {
    const form = multipartBody([
      { filename: '../../escape.txt', content: '1' },
      { filename: 'C:\\Windows\\evil.dll', content: '2' },
      { filename: 'nul.txt', content: '3' },
      { filename: 'a<b>|c?.txt', content: '4' },
      { filename: 'doc.txt:secret', content: '5' },
    ]);
    const res = await t.app.inject({ method: 'POST', url: url(t.dir), ...form });
    assert.equal(res.statusCode, 200, res.payload);
    const names = res.json().items.map((i: { name: string }) => i.name);
    assert.deepEqual(names, ['escape.txt', 'evil.dll', '_nul.txt', 'a_b__c_.txt', 'doc.txt_secret']);
    assert.deepEqual((await readdir(t.dir)).sort(), [...names].sort());
    assert.deepEqual(await readdir(root).then((e) => e.filter((x) => !x.startsWith('case'))), []);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload conflict modes: rename (default), fail → 409, overwrite', async () => {
  const t = await setup();
  try {
    await writeFile(join(t.dir, 'x.txt'), 'old');
    const send = (conflict: string, content: string) =>
      t.app.inject({ method: 'POST', url: url(t.dir, conflict ? `&conflict=${conflict}` : ''), ...multipartBody([{ filename: 'x.txt', content }]) });

    const renamed = await send('', 'r');
    assert.equal(renamed.json().items[0].name, 'x (1).txt');

    const failed = await send('fail', 'f');
    assert.equal(failed.statusCode, 409);
    assert.equal(failed.json().error.code, 'already_exists');
    assert.equal(await readFile(join(t.dir, 'x.txt'), 'utf8'), 'old');

    const over = await send('overwrite', 'new');
    assert.equal(over.statusCode, 200);
    assert.equal(over.json().items[0].overwritten, true);
    assert.equal(await readFile(join(t.dir, 'x.txt'), 'utf8'), 'new');

    const bad = await send('replace', 'z');
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, 'invalid_request');
    await noTempFiles(t.dir);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: a failure after some files were saved reports them in `saved`', async () => {
  const t = await setup();
  try {
    await writeFile(join(t.dir, 'two.txt'), 'existing');
    const form = multipartBody([
      { filename: 'one.txt', content: '1' },
      { filename: 'two.txt', content: '2' },
      { filename: 'three.txt', content: '3' },
    ]);
    const res = await t.app.inject({ method: 'POST', url: url(t.dir, '&conflict=fail'), ...form });
    assert.equal(res.statusCode, 409);
    const out = res.json();
    assert.equal(out.error.code, 'already_exists');
    assert.deepEqual(out.saved.map((i: { name: string }) => i.name), ['one.txt']);
    assert.deepEqual((await readdir(t.dir)).sort(), ['one.txt', 'two.txt']);
    assert.equal(t.events.filter((e) => e.topic === 'files.uploaded').length, 1);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: file larger than the limit → 413, nothing saved', async () => {
  const t = await setup({ maxFileBytes: 10 });
  try {
    const form = multipartBody([{ filename: 'big.bin', content: Buffer.alloc(11) }]);
    const res = await t.app.inject({ method: 'POST', url: url(t.dir), ...form });
    assert.equal(res.statusCode, 413);
    assert.equal(res.json().error.code, 'file_too_large');
    assert.deepEqual(await readdir(t.dir), []);

    const ok = await t.app.inject({ method: 'POST', url: url(t.dir), ...multipartBody([{ filename: 'ok.bin', content: Buffer.alloc(10) }]) });
    assert.equal(ok.statusCode, 200);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: too many files → 413 too_many_files', async () => {
  const t = await setup({ maxFiles: 2 });
  try {
    const form = multipartBody([1, 2, 3].map((i) => ({ filename: `${i}.txt`, content: String(i) })));
    const res = await t.app.inject({ method: 'POST', url: url(t.dir), ...form });
    assert.equal(res.statusCode, 413);
    assert.equal(res.json().error.code, 'too_many_files');
    assert.equal(res.json().saved.length, 2);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: no file part → 400 no_file; not multipart → 415', async () => {
  const t = await setup();
  try {
    const empty = await t.app.inject({ method: 'POST', url: url(t.dir), ...multipartBody([], { a: 'b' }) });
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.json().error.code, 'no_file');

    const json = await t.app.inject({ method: 'POST', url: url(t.dir), payload: { name: 'x' } });
    assert.equal(json.statusCode, 415);
    assert.equal(json.json().error.code, 'unsupported_media_type');

    const octet = await t.app.inject({
      method: 'POST',
      url: url(t.dir),
      payload: Buffer.from('raw'),
      headers: { 'content-type': 'application/octet-stream' },
    });
    assert.equal(octet.statusCode, 415);
    assert.equal(octet.json().error.code, 'unsupported_media_type');
    assert.deepEqual(await readdir(t.dir), []);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: malformed / truncated multipart → 400, temp file removed', async () => {
  const t = await setup();
  try {
    const form = multipartBody([{ filename: 'cut.bin', content: 'some data that is never finished' }]);
    const cut = form.payload.subarray(0, form.payload.length - 30);
    const res = await t.app.inject({ method: 'POST', url: url(t.dir), payload: cut, headers: form.headers });
    assert.equal(res.statusCode, 400, res.payload);
    assert.equal(res.json().error.code, 'invalid_multipart');
    assert.deepEqual(await readdir(t.dir), []);

    const noBoundary = await t.app.inject({
      method: 'POST',
      url: url(t.dir),
      payload: 'garbage',
      headers: { 'content-type': 'multipart/form-data' },
    });
    assert.equal(noBoundary.statusCode, 400, noBoundary.payload);
    assert.equal(noBoundary.json().error.code, 'invalid_multipart');
    assert.deepEqual(await readdir(t.dir), []);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: bad target folder → 400 / 404 / 403 and nothing written', async () => {
  const t = await setup();
  try {
    await mkdir(join(root, 'guarded'), { recursive: true });
    await writeFile(join(t.dir, 'file.txt'), 'x');
    const form = () => multipartBody([{ filename: 'a.txt', content: 'a' }]);
    const cases: Array<[string, number, string]> = [
      ['relative\\dir', 400, 'invalid_path'],
      ['\\\\server\\share', 400, 'invalid_path'],
      ['\\\\?\\C:\\x', 400, 'invalid_path'],
      [join(t.dir, 'missing'), 404, 'not_found'],
      [join(t.dir, 'file.txt'), 400, 'not_a_directory'],
      [join(root, 'guarded'), 403, 'protected_folder'],
    ];
    for (const [dir, status, code] of cases) {
      const res = await t.app.inject({ method: 'POST', url: url(dir), ...form() });
      assert.equal(res.statusCode, status, dir);
      assert.equal(res.json().error.code, code, dir);
    }
    assert.deepEqual(await readdir(join(root, 'guarded')), []);
    const noDir = await t.app.inject({ method: 'POST', url: '/api/files/upload', ...form() });
    assert.equal(noDir.statusCode, 400);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: the data dir (config.json, stores) is protected by default', async () => {
  const mod = createFilesModule({ powershell: noPowerShell, home: root, browser: { drives: async () => [] } });
  const t = await makeTestApp(mod);
  try {
    const res = await t.app.inject({
      method: 'POST',
      url: url(t.dataDir),
      ...multipartBody([{ filename: 'config.json', content: '{"quickActions":[]}' }]),
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error.code, 'protected_folder');
    assert.deepEqual((await readdir(t.dataDir)).filter((f) => f === 'config.json'), []);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: Content-Length above the free space → 507 before writing', async () => {
  const t = await setup({
    fs: {
      ...(await import('./upload.ts')).nodeUploadFs,
      freeBytes: async () => 50,
    },
  });
  try {
    const res = await t.app.inject({
      method: 'POST',
      url: url(t.dir),
      ...multipartBody([{ filename: 'big.bin', content: Buffer.alloc(200) }]),
    });
    assert.equal(res.statusCode, 507);
    assert.equal(res.json().error.code, 'insufficient_storage');
    assert.deepEqual(await readdir(t.dir), []);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: early error on a big body → Connection: close (the phone stops uploading); small bodies are drained', async () => {
  const t = await setup({ drainLimitBytes: 100 });
  try {
    await writeFile(join(t.dir, 'taken.mov'), 'existing');
    // a big video still arriving when the name check fails
    const form = multipartBody([{ filename: 'taken.mov', content: Buffer.alloc(5000) }]);
    const arriving = new PassThrough();
    arriving.write(form.payload.subarray(0, 1000));
    const big = await t.app.inject({
      method: 'POST',
      url: url(t.dir, '&conflict=fail'),
      payload: arriving,
      headers: { ...form.headers, 'content-length': String(form.payload.length) },
    });
    assert.equal(big.statusCode, 409);
    assert.equal(big.json().error.code, 'already_exists');
    assert.equal(big.headers.connection, 'close');
    arriving.destroy();

    const missing = await t.app.inject({
      method: 'POST',
      url: url(join(t.dir, 'missing')),
      ...multipartBody([{ filename: 'a.mov', content: Buffer.alloc(5000) }]),
    });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.headers.connection, 'close');

    const small = await t.app.inject({
      method: 'POST',
      url: url(t.dir, '&conflict=fail'),
      ...multipartBody([{ filename: 'taken.mov', content: 'x' }]),
    });
    assert.equal(small.statusCode, 409);
    assert.notEqual(small.headers.connection, 'close');
    assert.equal(await readFile(join(t.dir, 'taken.mov'), 'utf8'), 'existing');
    await noTempFiles(t.dir);
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: a phone that stops sending mid-file → 408 upload_stalled, connection closed, no temp file', async () => {
  const t = await setup({ idleTimeoutMs: 60 });
  try {
    const form = multipartBody([{ filename: 'stalled.mov', content: Buffer.alloc(4000, 1) }]);
    const body = new PassThrough();
    body.write(form.payload.subarray(0, 1500)); // headers + part of the file, then silence
    const res = await t.app.inject({
      method: 'POST',
      url: url(t.dir),
      payload: body,
      headers: { ...form.headers, 'content-length': String(form.payload.length) },
    });
    assert.equal(res.statusCode, 408, res.payload);
    assert.equal(res.json().error.code, 'upload_stalled');
    assert.equal(res.headers.connection, 'close');
    assert.deepEqual(await readdir(t.dir), []);
    assert.equal(t.events.filter((e) => e.topic === 'files.uploaded').length, 0);
    body.destroy();
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: silence BETWEEN parts (mid next part headers) → 408 upload_stalled with the saved file in `saved`', async () => {
  const t = await setup({ idleTimeoutMs: 100 });
  try {
    const form = multipartBody([
      { filename: 'first.jpg', content: 'complete' },
      { filename: 'second.jpg', content: 'never arrives' },
    ]);
    const secondStart = form.payload.indexOf('--', form.payload.indexOf('complete'));
    const body = new PassThrough();
    // the whole first part, then half of the second part's headers, then nothing
    body.write(form.payload.subarray(0, secondStart + 30));
    const started = Date.now();
    const res = await t.app.inject({
      method: 'POST',
      url: url(t.dir),
      payload: body,
      headers: { ...form.headers, 'content-length': String(form.payload.length) },
    });
    assert.ok(Date.now() - started < 2000, 'answered instead of hanging');
    assert.equal(res.statusCode, 408, res.payload);
    const out = res.json();
    assert.equal(out.error.code, 'upload_stalled');
    assert.equal(out.saved.length, 1);
    assert.equal(out.saved[0].name, 'first.jpg');
    assert.equal(res.headers.connection, 'close');
    assert.equal(await readFile(join(t.dir, 'first.jpg'), 'utf8'), 'complete');
    await noTempFiles(t.dir);
    body.destroy();
  } finally {
    await t.cleanup();
  }
});

test('POST /upload: silence BEFORE the first part → 408 upload_stalled', async () => {
  const t = await setup({ idleTimeoutMs: 100 });
  try {
    const form = multipartBody([{ filename: 'a.jpg', content: 'x' }]);
    const body = new PassThrough();
    body.write(form.payload.subarray(0, 10)); // a few bytes of the first boundary, then nothing
    const res = await t.app.inject({
      method: 'POST',
      url: url(t.dir),
      payload: body,
      headers: { ...form.headers, 'content-length': String(form.payload.length) },
    });
    assert.equal(res.statusCode, 408, res.payload);
    assert.equal(res.json().error.code, 'upload_stalled');
    assert.equal(res.json().saved, undefined);
    assert.deepEqual(await readdir(t.dir), []);
    body.destroy();
  } finally {
    await t.cleanup();
  }
});

test('POST /upload over a real socket: silence after the last file (no closing boundary) → the 408 reaches the phone', async () => {
  const t = await setup({ idleTimeoutMs: 100 });
  try {
    await t.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = t.app.server.address() as { port: number };
    const form = multipartBody([{ filename: 'only.jpg', content: 'complete' }]);
    const head =
      `POST ${url(t.dir)} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n` +
      `Content-Type: ${form.headers['content-type']}\r\nContent-Length: ${form.payload.length}\r\n\r\n`;
    const answer = await new Promise<string>((resolve, reject) => {
      const sock = connect(port, '127.0.0.1');
      let got = '';
      sock.on('data', (d) => (got += d.toString('utf8')));
      sock.on('end', () => sock.end());
      sock.on('close', () => resolve(got));
      sock.on('error', reject);
      sock.write(head);
      // everything up to the closing "--boundary" — its final "--\r\n" never comes
      sock.write(form.payload.subarray(0, form.payload.length - 4));
      setTimeout(() => (sock.destroy(), reject(new Error('no answer'))), 5000).unref();
    });
    assert.match(answer, /^HTTP\/1\.1 408/);
    assert.match(answer, /connection: close/i);
    assert.match(answer, /upload_stalled/);
    assert.match(answer, /only\.jpg/, 'the saved file is listed');
    assert.equal(await readFile(join(t.dir, 'only.jpg'), 'utf8'), 'complete');
  } finally {
    await t.cleanup();
  }
});

test('POST /upload over a real socket: an early 409 on a big upload is answered cleanly and the connection is closed', async () => {
  const t = await setup();
  try {
    await writeFile(join(t.dir, 'taken.mov'), 'existing');
    await t.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = t.app.server.address() as { port: number };
    const form = multipartBody([{ filename: 'taken.mov', content: 'x' }]);
    const head =
      `POST ${url(t.dir, '&conflict=fail')} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n` +
      `Content-Type: ${form.headers['content-type']}\r\nContent-Length: ${10 * 1024 ** 3}\r\n\r\n`;
    const started = Date.now();
    const answer = await new Promise<string>((resolve, reject) => {
      const sock = connect(port, '127.0.0.1');
      let got = '';
      // the multipart head of a "10 GB" file, then a steady stream of data…
      const sending = setInterval(() => sock.writable && sock.write(Buffer.alloc(16 * 1024)), 2);
      sock.on('data', (d) => {
        got += d.toString('utf8');
        clearInterval(sending); // …until the answer arrives, like the phone
      });
      sock.on('end', () => sock.end()); // the server half-closed: the connection is over
      sock.on('close', (hadError) => (clearInterval(sending), hadError ? reject(new Error('reset')) : resolve(got)));
      sock.on('error', reject);
      sock.write(head);
      sock.write(form.payload.subarray(0, form.payload.length - 10));
      setTimeout(() => (clearInterval(sending), sock.destroy(), reject(new Error('connection was not closed'))), 5000).unref();
    });
    assert.ok(Date.now() - started < 4000);
    assert.match(answer, /^HTTP\/1\.1 409/);
    assert.match(answer, /connection: close/i);
    assert.match(answer, /already_exists/);
    assert.equal(await readFile(join(t.dir, 'taken.mov'), 'utf8'), 'existing');
    await noTempFiles(t.dir);
  } finally {
    await t.cleanup();
  }
});

test('upload works when @fastify/multipart is already registered higher up (Core may add it)', async () => {
  const tc = await makeTestContext();
  const app = Fastify({ logger: false });
  await app.register(fastifyMultipart);
  const dir = join(root, `case${n++}`);
  await mkdir(dir);
  const mod = createFilesModule({
    powershell: noPowerShell,
    home: root,
    browser: { drives: async () => [] },
    upload: { protectedFolders: [], maxFileBytes: 4 },
  });
  await app.register(async (scope) => mod.register(scope, tc.ctx), { prefix: '/api/files' });
  await app.ready();
  try {
    const ok = await app.inject({ method: 'POST', url: url(dir), ...multipartBody([{ filename: 'a.txt', content: 'abcd' }]) });
    assert.equal(ok.statusCode, 200, ok.payload);
    // our per-request limit still applies even though the outer plugin uses the default limit
    const big = await app.inject({ method: 'POST', url: url(dir), ...multipartBody([{ filename: 'b.txt', content: 'abcde' }]) });
    assert.equal(big.statusCode, 413);
  } finally {
    await mod.stop?.();
    await app.close();
    await tc.cleanup();
  }
});

test('browser routes keep working next to download / upload', async () => {
  const t = await setup();
  try {
    await t.app.inject({ method: 'POST', url: url(t.dir), ...multipartBody([{ filename: 'seen.txt', content: 'hello' }]) });
    const list = await t.app.inject({ method: 'GET', url: `/api/files/list?path=${encodeURIComponent(t.dir)}` });
    assert.equal(list.statusCode, 200);
    assert.deepEqual(list.json().items.map((i: { name: string }) => i.name), ['seen.txt']);
    const dl = await t.app.inject({ method: 'GET', url: `/api/files/download?path=${encodeURIComponent(join(t.dir, 'seen.txt'))}` });
    assert.equal(dl.payload, 'hello');
  } finally {
    await t.cleanup();
  }
});
