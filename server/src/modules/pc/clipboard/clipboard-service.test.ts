import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventBus, type BusEvent } from '../../../shared/bus.ts';
import { ApiError } from '../errors.ts';
import { ClipboardError, type ClipboardBackend } from './clipboard-backend.ts';
import { ClipboardService } from './clipboard-service.ts';

/** In-memory clipboard — the real one is never touched. */
class MemoryClipboard implements ClipboardBackend {
  text = '';
  reads: number[] = [];
  writes: string[] = [];
  fail: Error | null = null;
  delayMs = 0;
  active = 0;
  maxActive = 0;

  async #op<T>(fn: () => T): Promise<T> {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      if (this.fail) throw this.fail;
      return fn();
    } finally {
      this.active--;
    }
  }

  readText(maxChars: number) {
    this.reads.push(maxChars);
    return this.#op(() => ({ text: this.text, truncated: false }));
  }

  writeText(text: string) {
    this.writes.push(text);
    return this.#op(() => {
      this.text = text;
    });
  }
}

function setup(maxBytes?: number) {
  const backend = new MemoryClipboard();
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.subscribe('*', (e) => events.push(e));
  const service = new ClipboardService(backend, bus, maxBytes !== undefined ? { maxBytes } : {});
  return { backend, service, events };
}

function apiError(status: number, code: string) {
  return (err: unknown) => {
    assert.ok(err instanceof ApiError, String(err));
    assert.equal(err.statusCode, status);
    assert.equal(err.code, code);
    return true;
  };
}

test('clipboard service: write then read; event carries length, never the text', async () => {
  const { service, events, backend } = setup();
  assert.deepEqual(await service.write('secret ✓'), { ok: true, length: 8 });
  assert.deepEqual(await service.read(), { text: 'secret ✓', truncated: false });
  assert.equal(backend.reads[0], 1024 * 1024);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.topic, 'pc.clipboard.changed');
  assert.deepEqual(events[0]!.data, { source: 'phone', length: 8 });
  assert.doesNotMatch(JSON.stringify(events), /secret/);
});

test('clipboard service: empty text is allowed (clears)', async () => {
  const { service, backend } = setup();
  await service.write('');
  assert.deepEqual(backend.writes, ['']);
});

test('clipboard service: > limit in UTF-8 bytes → 413 text_too_large, backend untouched', async () => {
  const { service, backend, events } = setup(10);
  await service.write('a'.repeat(10));
  await assert.rejects(service.write('é'.repeat(6)), apiError(413, 'text_too_large')); // 6 chars, 12 bytes
  assert.equal(backend.writes.length, 1);
  assert.equal(events.length, 1);
});

test('clipboard service: oversized clipboard content is truncated on read', async () => {
  const { service, backend } = setup(4);
  backend.text = 'ab✓cd';
  assert.deepEqual(await service.read(), { text: 'ab', truncated: true });
});

test('clipboard service: backend failure → 503 clipboard_unavailable, no event', async () => {
  const { service, backend, events } = setup();
  backend.fail = new ClipboardError('OpenClipboard Failed (0x800401D0)');
  await assert.rejects(service.read(), apiError(503, 'clipboard_unavailable'));
  await assert.rejects(service.write('x'), apiError(503, 'clipboard_unavailable'));
  assert.equal(events.length, 0);
});

test('clipboard service: operations are serialized', async () => {
  const { service, backend } = setup();
  backend.delayMs = 5;
  await Promise.all([service.write('a'), service.read(), service.write('b'), service.read()]);
  assert.equal(backend.maxActive, 1);
  assert.equal(backend.text, 'b');
});

test('clipboard service: too many queued → 429 clipboard_busy', async () => {
  const { service, backend } = setup();
  backend.delayMs = 20;
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => service.read()));
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(rejected.length, 2);
  for (const r of rejected) apiError(429, 'clipboard_busy')((r as PromiseRejectedResult).reason);
});
