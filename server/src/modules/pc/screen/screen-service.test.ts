import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../errors.ts';
import { ScreenCaptureError, ScreenUnavailableError, type ScreenCapturer, type Screenshot } from './screen-capturer.ts';
import { ScreenService } from './screen-service.ts';

const shot: Screenshot = { jpeg: Buffer.from([0xff, 0xd8]), screenWidth: 10, screenHeight: 10, width: 10, height: 10 };

function apiError(status: number, code: string) {
  return (err: unknown) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.statusCode, status);
    assert.equal(err.code, code);
    return true;
  };
}

test('screen service: one capture at a time', async () => {
  let active = 0;
  let maxActive = 0;
  const capturer: ScreenCapturer = {
    async capture() {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return shot;
    },
  };
  const s = new ScreenService(capturer, { maxWaiting: 5 });
  await Promise.all([s.capture({ maxWidth: 100, quality: 50 }), s.capture({ maxWidth: 100, quality: 50 }), s.capture({ maxWidth: 100, quality: 50 })]);
  assert.equal(maxActive, 1);
});

test('screen service: too many waiting → 429 screen_busy', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const capturer: ScreenCapturer = { capture: async () => (await gate, shot) };
  const s = new ScreenService(capturer, { maxWaiting: 1 });
  const a = s.capture({ maxWidth: 100, quality: 50 });
  const b = s.capture({ maxWidth: 100, quality: 50 });
  await assert.rejects(s.capture({ maxWidth: 100, quality: 50 }), apiError(429, 'screen_busy'));
  release();
  await Promise.all([a, b]);
});

test('screen service: locked → 409 screen_unavailable; other failures → 500 without details', async () => {
  const locked = new ScreenService({ capture: async () => Promise.reject(new ScreenUnavailableError('Winlogon')) });
  await assert.rejects(locked.capture({ maxWidth: 100, quality: 50 }), apiError(409, 'screen_unavailable'));
  const broken = new ScreenService({ capture: async () => Promise.reject(new ScreenCaptureError('C:\\secret\\path exploded')) });
  await assert.rejects(broken.capture({ maxWidth: 100, quality: 50 }), (err: unknown) => {
    apiError(500, 'screen_capture_failed')(err);
    assert.doesNotMatch((err as Error).message, /secret/);
    return true;
  });
});
