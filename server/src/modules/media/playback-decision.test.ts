import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decidePlayback } from './playback-decision.ts';
import type { PlaybackInfo, PlaybackVideoStream } from './playback-probe.ts';

const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2';

function info(video: Partial<PlaybackVideoStream> | null, audio: string | null = 'aac', formatName: string | null = MP4): PlaybackInfo {
  return {
    formatName,
    durationSec: 10,
    video: video === null ? null : { codec: 'h264', tag: 'avc1', pixFmt: 'yuv420p', width: 1920, height: 1080, rotation: 0, ...video },
    audio: audio === null ? null : { codec: audio, channels: 2 },
  };
}

describe('decidePlayback', () => {
  it('iPhone-native files play as they are', () => {
    assert.deepEqual(decidePlayback('mp4', info({})), { mode: 'direct', reason: 'native' });
    assert.deepEqual(decidePlayback('MOV', info({ codec: 'hevc', tag: 'hvc1', pixFmt: 'yuv420p10le' })), { mode: 'direct', reason: 'native' });
    assert.deepEqual(decidePlayback('m4v', info({}, null)), { mode: 'direct', reason: 'native' }); // no sound
    assert.deepEqual(decidePlayback('mp4', info(null)), { mode: 'direct', reason: 'native' }); // sound only
    assert.deepEqual(decidePlayback('mp4', info({ pixFmt: null, tag: null })), { mode: 'direct', reason: 'native' });
  });

  it('other containers are converted', () => {
    for (const ext of ['mkv', 'avi', 'webm', 'wmv', '']) {
      assert.deepEqual(decidePlayback(ext, info({})), { mode: 'hls', reason: 'container_not_supported' });
    }
    // An .mp4 that really is Matroska
    assert.deepEqual(decidePlayback('mp4', info({}, 'aac', 'matroska,webm')), { mode: 'hls', reason: 'container_not_supported' });
  });

  it('codecs / formats AVPlayer refuses are converted', () => {
    assert.equal(decidePlayback('mp4', info({ codec: 'mpeg4' })).reason, 'video_codec_not_supported');
    assert.equal(decidePlayback('mov', info({ codec: 'prores' })).reason, 'video_codec_not_supported');
    assert.equal(decidePlayback('mp4', info({ codec: 'av1' })).reason, 'video_codec_not_supported');
    assert.equal(decidePlayback('mp4', info({ pixFmt: 'yuv420p10le' })).reason, 'video_format_not_supported'); // H.264 10-bit
    assert.equal(decidePlayback('mp4', info({ pixFmt: 'yuv422p' })).reason, 'video_format_not_supported');
    assert.equal(decidePlayback('mp4', info({ codec: 'hevc', tag: 'hev1' })).reason, 'hevc_tag_not_supported');
    assert.equal(decidePlayback('mp4', info({}, 'ac3')).reason, 'audio_codec_not_supported');
    assert.equal(decidePlayback('mov', info({}, 'pcm_s16le')).reason, 'audio_codec_not_supported');
    for (const r of ['mpeg4', 'prores']) assert.equal(decidePlayback('mp4', info({ codec: r })).mode, 'hls');
  });

  it('a native container ffprobe could not read is still tried as-is', () => {
    assert.deepEqual(decidePlayback('mp4', null), { mode: 'direct', reason: 'probe_failed' });
    assert.deepEqual(decidePlayback('mkv', null), { mode: 'hls', reason: 'container_not_supported' });
  });
});
