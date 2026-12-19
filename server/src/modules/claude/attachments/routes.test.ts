import assert from 'node:assert/strict';
import { readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { makeTestApp, type TestContext } from '../../../shared/testing.ts';
import { createClaudeModule, type ClaudeServices } from '../index.ts';
import { ApiError } from '../errors.ts';
import { ATTACHMENTS_DIR } from './attachment-store.ts';
import { MAX_UPLOAD_BYTES } from './routes.ts';
import { fakeConverter, fakeHeic, fakeJpeg, fakePng, multipart, type FakeConverter } from './test-helpers.ts';

let t: TestContext & { app: FastifyInstance };
let conv: FakeConverter;
let services: ClaudeServices;

async function boot(converter: FakeConverter, maxConcurrent?: number) {
  conv = converter;
  const attachments = maxConcurrent ? { attachments: { maxConcurrent } } : {};
  t = await makeTestApp(createClaudeModule({ imageConverter: conv, onReady: (s) => (services = s), ...attachments }), {
    claudeProjectsDir: 'C:\\nonexistent-pcr-test',
  });
}

beforeEach(async () => boot(fakeConverter()));
afterEach(async () => t.cleanup());

const upload = (parts: Parameters<typeof multipart>[0]) => {
  const { payload, headers } = multipart(parts);
  return t.app.inject({ method: 'POST', url: '/api/claude/attachments', payload, headers });
};
const files = async () => {
  try {
    return await readdir(join(t.dataDir, ATTACHMENTS_DIR));
  } catch {
    return [];
  }
};

describe('POST /api/claude/attachments', () => {
  it('stores an iPhone HEIC photo as JPEG and returns its id (201)', async () => {
    const res = await upload([{ name: 'file', filename: 'IMG_0001.HEIC', contentType: 'image/heic', data: fakeHeic() }]);
    assert.equal(res.statusCode, 201, res.body);
    const body = res.json();
    assert.match(body.id, /^[0-9a-f-]{36}$/);
    assert.equal(body.device, 'gpu');
    assert.equal(body.width, 1600);
    assert.equal(typeof body.expiresAt, 'string');
    assert.equal(conv.calls[0].kind, 'heic');
    assert.deepEqual(await files(), [`${body.id}.jpg`]);
    assert.equal((await services.attachments.load([body.id])).length, 1);
    assert.equal(t.sent.length, 0);
  });

  it('detects the type from the bytes, not the name or MIME type', async () => {
    const res = await upload([{ name: 'file', filename: 'photo.heic', contentType: 'image/heic', data: fakePng() }]);
    assert.equal(res.statusCode, 201);
    assert.equal(conv.calls[0].kind, 'png');

    const bad = await upload([{ name: 'file', filename: 'cat.jpg', contentType: 'image/jpeg', data: Buffer.from('#EXTM3U\nfile:///C:/x') }]);
    assert.equal(bad.statusCode, 415);
    assert.equal(bad.json().error.code, 'unsupported_media_type');
    assert.equal(conv.calls.length, 1, 'ffmpeg never sees it');
  });

  it('415 when the request is not multipart', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/claude/attachments', payload: { data: 'x' } });
    assert.equal(res.statusCode, 415);
    assert.equal(res.json().error.code, 'unsupported_media_type');
  });

  it('400 no_file when there is no file part; empty files are rejected', async () => {
    const res = await upload([{ name: 'note', data: 'hello' }]);
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error.code, 'no_file');
    const empty = await upload([{ name: 'file', filename: 'a.png', contentType: 'image/png', data: Buffer.alloc(0) }]);
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.json().error.code, 'empty_file');
    assert.deepEqual(await files(), []);
  });

  it('413 for an upload over the size limit, nothing stored', async () => {
    const big = Buffer.concat([fakePng(), Buffer.alloc(MAX_UPLOAD_BYTES, 0)]);
    const res = await upload([{ name: 'file', filename: 'big.png', contentType: 'image/png', data: big }]);
    assert.equal(res.statusCode, 413);
    assert.equal(res.json().error.code, 'payload_too_large');
    assert.equal(conv.calls.length, 0);
    assert.deepEqual(await files(), []);
  });

  it('413 for more than one file', async () => {
    const res = await upload([
      { name: 'file', filename: 'a.png', contentType: 'image/png', data: fakePng() },
      { name: 'file2', filename: 'b.png', contentType: 'image/png', data: fakePng() },
    ]);
    assert.equal(res.statusCode, 413);
    assert.equal(res.json().error.code, 'payload_too_large');
  });

  it('conversion errors come back as API errors without leaking details', async () => {
    await t.cleanup();
    await boot(
      fakeConverter(async () => {
        throw new ApiError(422, 'invalid_image', 'The image could not be read');
      }),
    );
    const res = await upload([{ name: 'file', filename: 'a.png', contentType: 'image/png', data: fakePng() }]);
    assert.equal(res.statusCode, 422);
    assert.deepEqual(res.json(), { error: { code: 'invalid_image', message: 'The image could not be read' } });
    await t.cleanup();
    await boot(
      fakeConverter(async () => {
        throw new Error('C:\\Users\\secret\\path exploded');
      }),
    );
    const res2 = await upload([{ name: 'file', filename: 'a.png', contentType: 'image/png', data: fakePng() }]);
    assert.equal(res2.statusCode, 500);
    assert.deepEqual(res2.json(), { error: { code: 'internal_error', message: 'Internal error' } });
    assert.deepEqual(await files(), []);
  });

  it('uploads waiting for a conversion slot wait on disk, not in memory', async () => {
    await t.cleanup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await boot(
      fakeConverter(async (_i, _k, output) => {
        await gate;
        await writeFile(output, fakeJpeg(10, 10));
        return { bytes: 10, device: 'cpu' };
      }),
      1,
    );
    const body = fakePng(256 * 1024);
    const reqs = [upload([{ name: 'file', filename: 'a.png', contentType: 'image/png', data: body }]), upload([{ name: 'file', filename: 'b.png', contentType: 'image/png', data: body }])];
    // Both bodies are fully received into <id>.upload files while one conversion runs.
    // (The first one may still be on its way into the converter: wait for that too.)
    for (let i = 0; i < 200 && ((await files()).filter((f) => f.endsWith('.upload')).length < 2 || conv.calls.length < 1); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const waiting = (await files()).filter((f) => f.endsWith('.upload'));
    assert.equal(waiting.length, 2);
    for (const f of waiting) assert.equal((await stat(join(t.dataDir, ATTACHMENTS_DIR, f))).size, body.length);
    assert.equal(conv.calls.length, 1);
    release();
    for (const res of await Promise.all(reqs)) assert.equal(res.statusCode, 201, res.body);
    assert.equal((await files()).filter((f) => f.endsWith('.upload')).length, 0);
  });

  it('JSON routes of the section still work next to the multipart route', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/claude/prompts', payload: { title: 't', text: 'x' } });
    assert.equal(res.statusCode, 201);
  });
});
