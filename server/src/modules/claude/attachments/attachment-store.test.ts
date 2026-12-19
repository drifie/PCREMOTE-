import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ApiError } from '../errors.ts';
import { ATTACHMENT_TTL_MS, AttachmentStore, MAX_ATTACHMENT_BYTES_PER_MESSAGE, MAX_ATTACHMENTS_PER_MESSAGE } from './attachment-store.ts';
import { copyConverter, fakeConverter, fakeHeic, fakeJpeg, fakePng } from './test-helpers.ts';

let root: string;
let dir: string;
let clock: number;
const now = () => new Date(clock);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'pcr-attach-'));
  dir = join(root, 'claude-attachments');
  clock = Date.now();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function expectApiError(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof ApiError, String(err));
    assert.equal(err.code, code);
    assert.equal(err.statusCode, status);
    return true;
  });
}

describe('AttachmentStore.save', () => {
  it('converts and stores an image under a random id, reporting size and decode device', async () => {
    const conv = fakeConverter();
    const store = new AttachmentStore({ dir, converter: conv, now });
    const info = await store.save(fakeHeic());
    assert.match(info.id, /^[0-9a-f-]{36}$/);
    assert.equal(info.device, 'gpu');
    assert.equal(info.width, 1600);
    assert.equal(info.height, 1200);
    assert.ok(info.bytes > 0);
    assert.equal(info.expiresAt, new Date(clock + ATTACHMENT_TTL_MS).toISOString());
    assert.equal(conv.calls[0].kind, 'heic');
    assert.deepEqual(await readdir(dir), [`${info.id}.jpg`], 'the raw upload is removed');
  });

  it('rejects empty and non-image data without calling ffmpeg or leaving files', async () => {
    const conv = fakeConverter();
    const store = new AttachmentStore({ dir, converter: conv, now });
    await expectApiError(store.save(Buffer.alloc(0)), 400, 'empty_file');
    await expectApiError(store.save(Buffer.from('#EXTM3U\nfile:///C:/Windows/win.ini')), 415, 'unsupported_media_type');
    await expectApiError(store.save(Buffer.from('MZ\x90\x00 an exe')), 415, 'unsupported_media_type');
    assert.equal(conv.calls.length, 0);
  });

  it('cleans up the raw upload and partial output when conversion fails', async () => {
    const conv = fakeConverter(async (_i, _k, output) => {
      await writeFile(output, 'partial');
      throw new ApiError(422, 'invalid_image', 'The image could not be read');
    });
    const store = new AttachmentStore({ dir, converter: conv, now });
    await expectApiError(store.save(fakePng()), 422, 'invalid_image');
    assert.deepEqual(await readdir(dir), []);
  });

  it('runs at most maxConcurrent conversions at once', async () => {
    let active = 0;
    let peak = 0;
    const conv = fakeConverter(async (_i, _k, output) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      await writeFile(output, fakeJpeg(10, 10));
      active--;
      return { bytes: 10, device: 'cpu' };
    });
    const store = new AttachmentStore({ dir, converter: conv, now, maxConcurrent: 2 });
    const all = await Promise.all(Array.from({ length: 5 }, () => store.save(fakePng())));
    assert.equal(peak, 2);
    assert.equal(new Set(all.map((a) => a.id)).size, 5);
  });

  it('stop() during a running conversion aborts it: save() rejects at once and leaves no files', async () => {
    let signal: AbortSignal | undefined;
    const conv = fakeConverter(
      (_i, _k, output, opts) =>
        new Promise((_resolve, reject) => {
          signal = opts?.signal;
          void writeFile(output, 'partial');
          // A hanging ffmpeg: only the abort signal ends it.
          opts?.signal?.addEventListener('abort', () => reject(new ApiError(503, 'shutting_down', 'The PC program is shutting down')));
        }),
    );
    const store = new AttachmentStore({ dir, converter: conv, now, maxConcurrent: 1 });
    const running = expectApiError(store.save(fakePng()), 503, 'shutting_down');
    const queued = expectApiError(store.save(fakePng()), 503, 'shutting_down');
    while (!signal) await new Promise((r) => setTimeout(r, 2));
    const started = Date.now();
    store.stop();
    await Promise.all([running, queued]);
    assert.ok(Date.now() - started < 1000);
    assert.equal(signal.aborted, true);
    assert.equal(conv.calls.length, 1, 'the queued upload never reaches ffmpeg');
    assert.deepEqual(await readdir(dir), []);
  });

  it('streams are written to disk as they arrive, then converted like buffers', async () => {
    const store = new AttachmentStore({ dir, converter: copyConverter(), now });
    const info = await store.save(Readable.from([fakePng(10).subarray(0, 5), fakePng(10).subarray(5)]));
    const [block] = await store.load([info.id]);
    assert.deepEqual(Buffer.from(block.source.data, 'base64'), fakePng(10));

    const received = await store.receive(Readable.from([fakePng(20)]));
    assert.deepEqual(await readdir(dir), [`${info.id}.jpg`, `${received.id}.upload`].sort());
    await store.discard(received);
    assert.deepEqual(await readdir(dir), [`${info.id}.jpg`]);
  });

  it('a stream cut off at its size limit (truncated) is refused with 413, and a failing stream leaves nothing', async () => {
    const conv = fakeConverter();
    const store = new AttachmentStore({ dir, converter: conv, now });
    const cut = Object.assign(Readable.from([fakePng()]), { truncated: true });
    await expectApiError(store.save(cut), 413, 'payload_too_large');
    const broken = new PassThrough();
    broken.on('error', () => undefined); // like @fastify/multipart's own listener on file streams
    broken.write(fakePng());
    setImmediate(() => broken.destroy(new Error('connection reset')));
    await assert.rejects(store.save(broken), /connection reset/);
    assert.equal(conv.calls.length, 0);
    assert.deepEqual(await readdir(dir), []);
  });

  it('refuses uploads after stop()', async () => {
    const store = new AttachmentStore({ dir, converter: fakeConverter(), now });
    store.stop();
    await expectApiError(store.save(fakePng()), 503, 'shutting_down');
  });
});

describe('AttachmentStore.load', () => {
  it('returns base64 JPEG image blocks in order, duplicates once', async () => {
    const store = new AttachmentStore({ dir, converter: copyConverter(), now });
    const a = await store.save(fakeJpeg(1, 1, 50));
    const b = await store.save(fakePng(10));
    const blocks = await store.load([b.id, a.id, b.id.toUpperCase()]);
    assert.equal(blocks.length, 2);
    assert.deepEqual(blocks[0].source.media_type, 'image/jpeg');
    assert.deepEqual(Buffer.from(blocks[0].source.data, 'base64'), fakePng(10));
    assert.deepEqual(Buffer.from(blocks[1].source.data, 'base64'), fakeJpeg(1, 1, 50));
  });

  it('unknown, malformed and path-like ids are "not found" — never a file outside the folder', async () => {
    const store = new AttachmentStore({ dir, converter: copyConverter(), now });
    await writeFile(join(root, 'secret.jpg'), 'secret');
    for (const id of ['00000000-0000-4000-8000-000000000000', '../secret', '..\\secret', 'C:\\Windows\\win.ini', '', 'x'.repeat(36)]) {
      await expectApiError(store.load([id]), 400, 'attachment_not_found');
    }
  });

  it('expired attachments are not found', async () => {
    const store = new AttachmentStore({ dir, converter: copyConverter(), now });
    const a = await store.save(fakePng());
    clock += ATTACHMENT_TTL_MS + 1000;
    await expectApiError(store.load([a.id]), 400, 'attachment_not_found');
  });

  it('400 attachments_too_large when the images of one message are too large together', async () => {
    const store = new AttachmentStore({ dir, converter: copyConverter(), now });
    const half = Math.floor(MAX_ATTACHMENT_BYTES_PER_MESSAGE / 2) + 1;
    const a = await store.save(fakePng(half));
    const b = await store.save(fakePng(half));
    assert.equal((await store.load([a.id])).length, 1);
    await expectApiError(store.load([a.id, b.id]), 400, 'attachments_too_large');
  });

  it(`at most ${MAX_ATTACHMENTS_PER_MESSAGE} per message`, async () => {
    const store = new AttachmentStore({ dir, converter: copyConverter(), now });
    const ids = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 1 }, (_, i) => `00000000-0000-4000-8000-${i.toString().padStart(12, '0')}`);
    await expectApiError(store.load(ids), 400, 'too_many_attachments');
  });
});

describe('AttachmentStore.sweep', () => {
  it('deletes attachments older than 24 h and old upload leftovers, nothing else', async () => {
    const store = new AttachmentStore({ dir, converter: copyConverter(), now });
    const fresh = await store.save(fakePng());
    const old = await store.save(fakePng());
    const oldTime = new Date(clock - ATTACHMENT_TTL_MS - 60_000);
    await utimes(join(dir, `${old.id}.jpg`), oldTime, oldTime);
    const leftover = '11111111-1111-4111-8111-111111111111.upload';
    await writeFile(join(dir, leftover), 'x');
    const hourAgo = new Date(clock - 2 * 60 * 60 * 1000);
    await utimes(join(dir, leftover), hourAgo, hourAgo);
    const recentPart = '22222222-2222-4222-8222-222222222222.part.jpg';
    await writeFile(join(dir, recentPart), 'x');
    await writeFile(join(dir, 'notes.txt'), 'not ours');
    const oldNotes = new Date(clock - 10 * ATTACHMENT_TTL_MS);
    await utimes(join(dir, 'notes.txt'), oldNotes, oldNotes);

    assert.equal(await store.sweep(), 2);
    assert.deepEqual((await readdir(dir)).sort(), [`${fresh.id}.jpg`, recentPart, 'notes.txt'].sort());
  });

  it('a missing folder is fine; start() sweeps and stop() clears the timer', async () => {
    const store = new AttachmentStore({ dir: join(root, 'nope'), converter: copyConverter(), now, sweepIntervalMs: 5 });
    assert.equal(await store.sweep(), 0);
    store.start();
    store.start(); // idempotent
    await new Promise((r) => setTimeout(r, 20));
    store.stop();
  });
});
