import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareNewestFirst, decodeCursor, encodeCursor } from './cursor.ts';
import { contentTypeOf, mediaTypeOf } from './extensions.ts';
import { isMediaId, mediaId } from './media-id.ts';

describe('extensions', () => {
  it('classifies every photo and video extension from the blueprint', () => {
    for (const e of ['jpg', 'jpeg', 'png', 'heic', 'webp', 'gif']) assert.equal(mediaTypeOf(e), 'photo', e);
    for (const e of ['mp4', 'mov', 'm4v', 'mkv', 'avi', 'webm']) assert.equal(mediaTypeOf(e), 'video', e);
  });
  it('is case-insensitive and rejects everything else', () => {
    assert.equal(mediaTypeOf('JPG'), 'photo');
    assert.equal(mediaTypeOf('MOV'), 'video');
    for (const e of ['', 'txt', 'exe', 'heif', 'jpg.exe', 'svg']) assert.equal(mediaTypeOf(e), null, e);
  });
  it('maps content types', () => {
    assert.equal(contentTypeOf('JPG'), 'image/jpeg');
    assert.equal(contentTypeOf('mov'), 'video/quicktime');
    assert.equal(contentTypeOf('heic'), 'image/heic');
    assert.equal(contentTypeOf('zzz'), 'application/octet-stream');
  });
});

describe('mediaId', () => {
  it('is stable, 32 hex chars and case-insensitive', () => {
    const a = mediaId('C:\\Users\\me\\Pictures\\a.jpg');
    assert.match(a, /^[0-9a-f]{32}$/);
    assert.equal(a, mediaId('C:\\Users\\me\\Pictures\\a.jpg'));
    assert.equal(a, mediaId('c:\\USERS\\ME\\pictures\\A.JPG'));
    assert.notEqual(a, mediaId('C:\\Users\\me\\Pictures\\b.jpg'));
  });
  it('validates ids', () => {
    assert.equal(isMediaId(mediaId('C:\\x.jpg')), true);
    for (const bad of ['', 'abc', 'G'.repeat(32), 'A'.repeat(32), '../../etc', 5, null]) assert.equal(isMediaId(bad), false);
  });
});

describe('cursor', () => {
  it('round-trips', () => {
    const c = encodeCursor({ t: 1700000000000, id: 'abc' });
    assert.match(c, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(decodeCursor(c), { t: 1700000000000, id: 'abc' });
  });
  it('rejects malformed cursors', () => {
    const bad = [
      '',
      '!!!',
      'a'.repeat(201),
      Buffer.from('{"t":1}').toString('base64url'),
      Buffer.from('[1]').toString('base64url'),
      Buffer.from('["x","y"]').toString('base64url'),
      Buffer.from(`[1,"${'z'.repeat(65)}"]`).toString('base64url'),
      Buffer.from('not json').toString('base64url'),
    ];
    for (const b of bad) assert.equal(decodeCursor(b), null, b);
  });
  it('orders newest first, then by id', () => {
    assert.ok(compareNewestFirst({ t: 2, id: 'a' }, { t: 1, id: 'a' }) < 0);
    assert.ok(compareNewestFirst({ t: 1, id: 'a' }, { t: 1, id: 'b' }) < 0);
    assert.equal(compareNewestFirst({ t: 1, id: 'a' }, { t: 1, id: 'a' }), 0);
  });
});
