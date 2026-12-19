import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AsyncQueue } from './async-queue.ts';
import { sdkQuery, underNodeTest } from './sdk-query.ts';
import type { SDKUserMessage } from './types.ts';

describe('sdkQuery (the real SDK entry point)', () => {
  // Only meaningful when the guard can see the test runner; never risk calling the real SDK.
  it('refuses to start a real Claude session under node --test', { skip: !underNodeTest() }, async () => {
    const prompt = new AsyncQueue<SDKUserMessage>();
    prompt.end();
    await assert.rejects(Promise.resolve().then(() => sdkQuery({ prompt, options: {} })), /disabled under node --test/);
  });
});
