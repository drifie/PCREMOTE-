import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { jpegSize, sniffImage } from './sniff.ts';
import { fakeHeic, fakeJpeg, fakePng } from './test-helpers.ts';

function ftyp(major: string, compat: string[] = []): Buffer {
  const size = 16 + compat.length * 4;
  const b = Buffer.alloc(size + 8);
  b.writeUInt32BE(size, 0);
  b.write(`ftyp${major}`, 4, 'latin1');
  compat.forEach((c, i) => b.write(c, 16 + i * 4, 'latin1'));
  return b;
}

describe('sniffImage', () => {
  it('recognizes the supported formats by their first bytes', () => {
    assert.equal(sniffImage(fakeJpeg(10, 10)), 'jpeg');
    assert.equal(sniffImage(fakePng()), 'png');
    assert.equal(sniffImage(Buffer.from('GIF89a......')), 'gif');
    assert.equal(sniffImage(Buffer.from('GIF87a......')), 'gif');
    assert.equal(sniffImage(Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'latin1')), 'webp');
    assert.equal(sniffImage(fakeHeic()), 'heic');
    assert.equal(sniffImage(ftyp('mif1', ['heic'])), 'heic');
    assert.equal(sniffImage(ftyp('avif')), 'avif');
    assert.equal(sniffImage(ftyp('mif1', ['avif'])), 'avif');
  });

  it('rejects everything else, whatever the file is called', () => {
    assert.equal(sniffImage(Buffer.alloc(0)), null);
    assert.equal(sniffImage(Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\nfile:///C:/secret.txt')), null, 'playlists never reach ffmpeg');
    assert.equal(sniffImage(Buffer.from('ffconcat version 1.0\nfile C:/x')), null);
    assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
    assert.equal(sniffImage(Buffer.from('%PDF-1.7')), null);
    assert.equal(sniffImage(ftyp('isom', ['mp42'])), null, 'videos are not images');
    assert.equal(sniffImage(ftyp('qt  ')), null);
    assert.equal(sniffImage(Buffer.from([0xff, 0xd8])), null, 'too short');
    assert.equal(sniffImage(Buffer.from('RIFF\x00\x00\x00\x00WAVE', 'latin1')), null);
  });
});

describe('jpegSize', () => {
  it('reads width and height from the SOF marker', () => {
    assert.deepEqual(jpegSize(fakeJpeg(2000, 1500)), { width: 2000, height: 1500 });
    assert.deepEqual(jpegSize(fakeJpeg(1, 65535)), { width: 1, height: 65535 });
  });

  it('returns null for non-JPEGs and truncated or broken data', () => {
    assert.equal(jpegSize(fakePng()), null);
    assert.equal(jpegSize(fakeJpeg(10, 10).subarray(0, 12)), null);
    assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02])), null);
    assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0x00, 0x00, 0x00, 0x00])), null);
    assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00])), null, 'zero-length segment');
  });
});
