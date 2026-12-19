import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asciiFallback, contentDisposition, encodeRfc5987 } from './disposition.ts';
import { contentTypeFor, DEFAULT_CONTENT_TYPE, isActiveContent } from './mime.ts';

test('contentDisposition: plain ASCII name → filename only', () => {
  assert.equal(contentDisposition('report.pdf'), 'attachment; filename="report.pdf"');
  assert.equal(contentDisposition('clip.mp4', 'inline'), 'inline; filename="clip.mp4"');
});

test('contentDisposition: Unicode name → ASCII fallback + RFC 5987 filename*', () => {
  const h = contentDisposition('Fotos März 📷.jpg');
  assert.equal(h, `attachment; filename="Fotos M_rz _.jpg"; filename*=UTF-8''Fotos%20M%C3%A4rz%20%F0%9F%93%B7.jpg`);
  assert.equal(decodeURIComponent(h.split("UTF-8''")[1]!), 'Fotos März 📷.jpg');
});

test('contentDisposition: quotes, backslashes and RFC 5987 specials are escaped', () => {
  const h = contentDisposition(`a"b\\c'(d)*.txt`);
  assert.ok(h.startsWith('attachment; filename="a_b_c\'(d)*.txt"; '), h);
  assert.ok(h.endsWith(`filename*=UTF-8''a%22b%5Cc%27%28d%29%2A.txt`), h);
});

test('contentDisposition: header injection characters never reach the header', () => {
  const h = contentDisposition('evil\r\nSet-Cookie: x=1.txt');
  assert.ok(!/[\r\n]/.test(h), h);
  assert.ok(h.includes('filename*=UTF-8\'\'evil%0D%0ASet-Cookie'), h);
});

test('contentDisposition: lone surrogates do not throw', () => {
  const h = contentDisposition('bad\ud800name.txt');
  assert.ok(h.includes('%EF%BF%BD'), h);
});

test('asciiFallback / encodeRfc5987 helpers', () => {
  assert.equal(asciiFallback('日本'), '__');
  assert.equal(asciiFallback('   '), 'download');
  assert.equal(encodeRfc5987("it's (1)*"), 'it%27s%20%281%29%2A');
});

test('contentTypeFor: known extensions, case-insensitive; unknown → octet-stream', () => {
  assert.equal(contentTypeFor('C:\\x\\Photo.JPG'), 'image/jpeg');
  assert.equal(contentTypeFor('clip.mov'), 'video/quicktime');
  assert.equal(contentTypeFor('clip.mp4'), 'video/mp4');
  assert.equal(contentTypeFor('IMG_0001.HEIC'), 'image/heic');
  assert.equal(contentTypeFor('notes.txt'), 'text/plain; charset=utf-8');
  assert.equal(contentTypeFor('setup.exe'), DEFAULT_CONTENT_TYPE);
  assert.equal(contentTypeFor('README'), DEFAULT_CONTENT_TYPE);
  assert.equal(contentTypeFor('.gitignore'), DEFAULT_CONTENT_TYPE);
});

test('isActiveContent flags script-capable types', () => {
  assert.equal(isActiveContent('text/html; charset=utf-8'), true);
  assert.equal(isActiveContent('image/svg+xml'), true);
  assert.equal(isActiveContent('image/jpeg'), false);
  assert.equal(isActiveContent('video/mp4'), false);
});
