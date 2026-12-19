import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AUDIO_MIN_TAIL_SEC,
  buildPlaylist,
  minTailFor,
  MIN_TAIL_SEC,
  parseSegmentName,
  segmentAt,
  segmentCount,
  segmentDurations,
  segmentName,
  SEGMENT_SEC,
} from './hls-playlist.ts';

describe('segment names', () => {
  it('round-trips and rejects anything else', () => {
    assert.equal(segmentName(0), 'seg-00000.ts');
    assert.equal(segmentName(14399), 'seg-14399.ts');
    assert.equal(parseSegmentName('seg-00042.ts'), 42);
    for (const bad of ['seg-1.ts', 'seg-000001.ts', '..\\seg-00001.ts', 'seg-00001.ts.tmp', 'SEG-00001.TS', 'index.m3u8', 'seg-0000a.ts']) {
      assert.equal(parseSegmentName(bad), null, bad);
    }
  });
});

describe('segment math', () => {
  it('counts segments, folding a tiny tail into the previous one', () => {
    assert.equal(SEGMENT_SEC, 6);
    assert.equal(segmentCount(12), 2);
    assert.equal(segmentCount(12.01), 2);
    assert.equal(segmentCount(12.6), 3);
    assert.equal(segmentCount(0.2), 1);
    assert.equal(segmentCount(0), 1);
    assert.equal(segmentCount(Number.NaN), 1);
    assert.equal(segmentCount(24 * 3600), 14400);
  });

  it('lists durations, the last one taking the remainder', () => {
    assert.deepEqual(segmentDurations(12), [6, 6]);
    assert.deepEqual(segmentDurations(12.01).map((d) => d.toFixed(2)), ['6.00', '6.01']);
    assert.deepEqual(segmentDurations(14).map((d) => d.toFixed(2)), ['6.00', '6.00', '2.00']);
    assert.deepEqual(segmentDurations(3), [3]);
    assert.deepEqual(segmentDurations(10, 4), [4, 4, 2]);
    assert.deepEqual(segmentDurations(8.3, 4).map((d) => d.toFixed(1)), ['4.0', '4.3']);
  });

  it('sound-only sources list the short tail ffmpeg writes as its own segment', () => {
    assert.equal(minTailFor(true), MIN_TAIL_SEC);
    assert.equal(minTailFor(false), AUDIO_MIN_TAIL_SEC);
    const audio = minTailFor(false);
    // ffmpeg cuts a 12.4 s sound-only source at 6 s and 12 s: seg-00000 … seg-00002.
    assert.equal(segmentCount(12.4, 6, audio), 3);
    assert.deepEqual(segmentDurations(12.4, 6, audio).map((d) => d.toFixed(2)), ['6.00', '6.00', '0.40']);
    assert.equal(segmentAt(12.2, 12.4, 6, audio), 2);
    assert.match(buildPlaylist(12.4, segmentName, 6, audio), /#EXTINF:0\.400,\nseg-00002\.ts\n#EXT-X-ENDLIST/);
    // …while a video of that length keeps the tail in its last segment (no keyframe at 12 s).
    assert.equal(segmentCount(12.4, 6, minTailFor(true)), 2);
    // A tail too short to hold an AAC packet past the boundary is still folded.
    assert.equal(segmentCount(12.01, 6, audio), 2);
    assert.equal(segmentCount(12, 6, audio), 2);
    assert.equal(segmentCount(0.02, 6, audio), 1);
  });

  it('finds the segment for a position, clamped to the video', () => {
    assert.equal(segmentAt(0, 60), 0);
    assert.equal(segmentAt(-5, 60), 0);
    assert.equal(segmentAt(5.99, 60), 0);
    assert.equal(segmentAt(6, 60), 1);
    assert.equal(segmentAt(59, 60), 9);
    assert.equal(segmentAt(500, 60), 9);
    assert.equal(segmentAt(Number.NaN, 60), 0);
  });
});

describe('buildPlaylist', () => {
  it('makes a complete, seekable VOD playlist', () => {
    const text = buildPlaylist(14, (i) => `/api/media/items/x/hls/v/${segmentName(i)}`);
    assert.equal(
      text,
      [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:6',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXT-X-INDEPENDENT-SEGMENTS',
        '#EXTINF:6.000,',
        '/api/media/items/x/hls/v/seg-00000.ts',
        '#EXTINF:6.000,',
        '/api/media/items/x/hls/v/seg-00001.ts',
        '#EXTINF:2.000,',
        '/api/media/items/x/hls/v/seg-00002.ts',
        '#EXT-X-ENDLIST',
        '',
      ].join('\n'),
    );
  });

  it('target duration covers a long last segment', () => {
    const text = buildPlaylist(12.4, (i) => segmentName(i));
    assert.match(text, /#EXT-X-TARGETDURATION:7\n/);
    assert.match(text, /#EXTINF:6\.400,\nseg-00001\.ts/);
  });
});
