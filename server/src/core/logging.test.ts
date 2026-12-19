import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathOnly } from './errors.ts';
import { redactUrl, serverLoggerOptions } from './logging.ts';

test('redactUrl hides token values and keeps the rest', () => {
  assert.equal(redactUrl('/ws?token=abc'), '/ws?token=[redacted]');
  assert.equal(redactUrl('/ws?a=1&token=abc&b=2'), '/ws?a=1&token=[redacted]&b=2');
  assert.equal(redactUrl('/x?TOKEN=abc#frag'), '/x?TOKEN=[redacted]#frag');
  assert.equal(redactUrl('/x?access_token=abc'), '/x?access_token=[redacted]');
  assert.equal(redactUrl('/api/health'), '/api/health');
  assert.equal(redactUrl('/x?mytoken=keep'), '/x?mytoken=keep');
});

test('logger req serializer never prints the token', () => {
  const opts = serverLoggerOptions('info') as { serializers: { req(r: unknown): { url: string } } };
  assert.equal(opts.serializers.req({ method: 'GET', url: '/ws?token=secret', ip: '127.0.0.1' }).url, '/ws?token=[redacted]');
});

test('pathOnly strips query and fragment', () => {
  assert.equal(pathOnly('/a/b?token=1'), '/a/b');
  assert.equal(pathOnly('/a#x'), '/a');
  assert.equal(pathOnly('/a'), '/a');
});
