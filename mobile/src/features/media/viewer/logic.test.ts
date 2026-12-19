import { createMockClient } from '@/shared/mock';
import type { MediaItem, PlaybackDescriptor } from '../types';
import {
  captionFor,
  clock,
  codecLabel,
  dismissHitSlop,
  itemVersion,
  megapixels,
  mimeFor,
  posterSource,
  preparingLabel,
  progressOf,
  qualityLabel,
  remainingLabel,
  safeFileName,
  shouldDismiss,
  shouldPrefetch,
  skipTo,
  streamSource,
  timeAtX,
  timeOfDay,
  utiFor,
  viewerFilter,
  viewerPages,
  CONTROLS_GUARD,
  TRANSPORT_ESTIMATE,
} from './logic';

function item(id: string, extra: Partial<MediaItem> = {}): MediaItem {
  return {
    id,
    name: `${id}.jpg`,
    path: `C:\\P\\${id}.jpg`,
    folder: 'C:\\P',
    type: 'photo',
    ext: 'jpg',
    size: 1,
    takenAt: '2026-12-18T10:00:00.000Z',
    dateSource: 'capture',
    modifiedAt: '2026-12-18T10:00:00.000Z',
    width: 4032,
    height: 3024,
    durationSec: null,
    thumbUrl: `/api/media/items/${id}/thumb?v=ver-${id}`,
    originalUrl: `/api/media/items/${id}/original`,
    playUrl: null,
    ...extra,
  };
}

const video = (id: string, extra: Partial<MediaItem> = {}) =>
  item(id, { type: 'video', ext: 'mov', name: `${id}.mov`, width: 3840, height: 2160, durationSec: 42, playUrl: `/api/media/items/${id}/play`, ...extra });

function descriptor(extra: Partial<PlaybackDescriptor> = {}): PlaybackDescriptor {
  return {
    id: 'v1',
    mode: 'direct',
    reason: 'native',
    url: '/api/media/items/v1/play',
    contentType: 'video/quicktime',
    durationSec: 42,
    device: null,
    transcode: null,
    video: { codec: 'hevc', width: 3840, height: 2160 },
    audio: { codec: 'aac' },
    ...extra,
  };
}

describe('labels', () => {
  test('qualityLabel: 4K / 1440p / 1080p / 720p / small, either orientation, null when unknown', () => {
    expect(qualityLabel(3840, 2160)).toBe('4K');
    expect(qualityLabel(2160, 3840)).toBe('4K');
    expect(qualityLabel(4096, 1716)).toBe('4K');
    expect(qualityLabel(2560, 1440)).toBe('1440p');
    expect(qualityLabel(1920, 1080)).toBe('1080p');
    expect(qualityLabel(1080, 1920)).toBe('1080p');
    expect(qualityLabel(1280, 720)).toBe('720p');
    expect(qualityLabel(640, 480)).toBe('480p');
    expect(qualityLabel(null, 1080)).toBeNull();
    expect(qualityLabel(0, 0)).toBeNull();
  });

  test('codecLabel maps ffprobe names', () => {
    expect(codecLabel('hevc')).toBe('HEVC');
    expect(codecLabel('h264')).toBe('H.264');
    expect(codecLabel('AV1')).toBe('AV1');
    expect(codecLabel('mpeg4')).toBe('MPEG-4');
    expect(codecLabel('theora')).toBe('THEORA');
    expect(codecLabel(null)).toBeNull();
  });

  test('megapixels', () => {
    expect(megapixels(4032, 3024)).toBe('12 MP');
    expect(megapixels(2560, 1600)).toBe('4.1 MP');
    expect(megapixels(null, 100)).toBeNull();
  });

  test('captionFor: the design caption "LAPTOP · 4K HEVC" for a video once the PC described it', () => {
    expect(captionFor(video('v1'), 'LAPTOP', descriptor())).toBe('LAPTOP · 4K HEVC');
    // before the description arrives: size + container
    expect(captionFor(video('v1'), 'LAPTOP')).toBe('LAPTOP · 4K MOV');
    expect(captionFor(video('v1', { width: null, height: null, ext: '' }), 'LAPTOP')).toBe('LAPTOP');
    expect(captionFor(video('v1'), null, descriptor({ video: { codec: 'h264', width: 1920, height: 1080 } }))).toBe('1080p H.264');
  });

  test('captionFor: photos show megapixels and format', () => {
    expect(captionFor(item('p1', { ext: 'heic' }), 'LAPTOP')).toBe('LAPTOP · 12 MP HEIC');
    expect(captionFor(item('p1', { width: null, height: null, ext: 'png' }), 'LAPTOP')).toBe('LAPTOP · PNG');
  });

  test('preparingLabel', () => {
    expect(preparingLabel(null, 'LAPTOP')).toBe('Preparing video…');
    expect(preparingLabel(descriptor({ mode: 'hls', device: 'gpu' }), 'LAPTOP')).toBe('Converting on LAPTOP · GPU');
    expect(preparingLabel(descriptor({ mode: 'hls', device: null }), null)).toBe('Converting on your PC');
  });

  test('timeOfDay', () => {
    const d = new Date(2026, 11, 18, 9, 5);
    expect(timeOfDay(d.toISOString())).toBe('09:05');
    expect(timeOfDay('nope')).toBe('');
  });
});

describe('player maths', () => {
  test('clock and remaining (rounded up like iOS: −0:30 at 0:12.25 of 0:42)', () => {
    expect(clock(12.25)).toBe('0:12');
    expect(clock(Number.NaN)).toBe('0:00');
    expect(clock(-3)).toBe('0:00');
    expect(remainingLabel(12, 42)).toBe('−0:30');
    expect(remainingLabel(12.25, 42)).toBe('−0:30');
    expect(remainingLabel(42, 42)).toBe('−0:00');
    expect(remainingLabel(50, 42)).toBe('−0:00');
    expect(remainingLabel(0, 0)).toBe('−0:00');
    expect(remainingLabel(0, 3725)).toBe('−1:02:05');
  });

  test('progressOf clamps to 0..1', () => {
    expect(progressOf(21, 42)).toBe(0.5);
    expect(progressOf(-1, 42)).toBe(0);
    expect(progressOf(99, 42)).toBe(1);
    expect(progressOf(5, 0)).toBe(0);
  });

  test('timeAtX maps a touch on the track to seconds, clamped', () => {
    expect(timeAtX(150, 300, 42)).toBe(21);
    expect(timeAtX(-20, 300, 42)).toBe(0);
    expect(timeAtX(400, 300, 42)).toBe(42);
    expect(timeAtX(10, 0, 42)).toBe(0);
    expect(timeAtX(10, 300, 0)).toBe(0);
  });

  test('skipTo never goes past the ends', () => {
    expect(skipTo(12, 10, 42)).toBe(22);
    expect(skipTo(5, -10, 42)).toBe(0);
    expect(skipTo(38, 10, 42)).toBe(42);
    expect(skipTo(5, 10, 0)).toBe(15);
  });
});

describe('gestures', () => {
  test('dismissHitSlop: cuts the video controls (and a guard band) out of swipe-to-close only while they show', () => {
    const base = { video: true, chrome: true, screenHeight: 844, bottomInset: 34, controlsTop: 700 };
    expect(dismissHitSlop(base)).toEqual({ bottom: -(844 - 700 + CONTROLS_GUARD) });
    // not measured yet (or a bogus layout) → estimate from the inset + the pill's usual height
    const est = { bottom: -(34 + 16 + TRANSPORT_ESTIMATE + CONTROLS_GUARD) };
    expect(dismissHitSlop({ ...base, controlsTop: null })).toEqual(est);
    expect(dismissHitSlop({ ...base, controlsTop: 0 })).toEqual(est);
    expect(dismissHitSlop({ ...base, controlsTop: 900 })).toEqual(est);
    // controls hidden, a photo, or no size yet → the whole screen
    expect(dismissHitSlop({ ...base, chrome: false })).toBeUndefined();
    expect(dismissHitSlop({ ...base, video: false })).toBeUndefined();
    expect(dismissHitSlop({ ...base, screenHeight: 0 })).toBeUndefined();
  });

  test('shouldDismiss: far enough, or a fast flick down', () => {
    expect(shouldDismiss(130, 0)).toBe(true);
    expect(shouldDismiss(60, 1.2)).toBe(true);
    expect(shouldDismiss(60, 0.3)).toBe(false);
    expect(shouldDismiss(20, 2)).toBe(false);
    expect(shouldDismiss(-200, 0)).toBe(false);
  });

});

describe('pages and sources', () => {
  test('viewerFilter', () => {
    expect(viewerFilter('photo')).toBe('photo');
    expect(viewerFilter('video')).toBe('video');
    expect(viewerFilter('bogus')).toBe('all');
    expect(viewerFilter(undefined)).toBe('all');
  });

  test('viewerPages: the gallery list (deduplicated) when it has the item, else just the item', () => {
    const a = item('a');
    const b = item('b');
    const c = item('c');
    expect(viewerPages([a, b, b, c], b)).toEqual({ pages: [a, b, c], index: 1, fromList: true });
    expect(viewerPages([a, c], b)).toEqual({ pages: [b], index: 0, fromList: false });
    expect(viewerPages(undefined, b)).toEqual({ pages: [b], index: 0, fromList: false });
    expect(viewerPages([a], undefined)).toEqual({ pages: [], index: 0, fromList: false });
  });

  test('shouldPrefetch: near the end of the gallery list; a missing item only looks a couple of pages ahead', () => {
    expect(shouldPrefetch(true, 50, 0)).toBe(false);
    expect(shouldPrefetch(true, 3, 0)).toBe(true);
    expect(shouldPrefetch(true, 1, 9)).toBe(true);
    // Opened item not in the loaded list (a lone page, so "remaining" is always 1): two lookups, then stop.
    expect(shouldPrefetch(false, 1, 0)).toBe(true);
    expect(shouldPrefetch(false, 1, 1)).toBe(true);
    expect(shouldPrefetch(false, 1, 2)).toBe(false);
  });

  test('itemVersion reads the thumbUrl cache key', () => {
    expect(itemVersion(item('x'))).toBe('ver-x');
    expect(itemVersion({ thumbUrl: '/api/media/items/x/thumb' })).toBe('');
  });

  test('streamSource: auth headers via api.media, HLS flagged', () => {
    const api = createMockClient({});
    expect(streamSource(api, descriptor())).toEqual({ uri: 'mock:///api/media/items/v1/play', headers: {}, contentType: 'auto' });
    const hls = descriptor({ mode: 'hls', url: '/api/media/items/v1/hls/abc/index.m3u8' });
    expect(streamSource(api, hls)).toEqual({ uri: 'mock:///api/media/items/v1/hls/abc/index.m3u8', headers: {}, contentType: 'hls' });
  });

  test('posterSource: the 512 thumbnail; mock mode asks for the bundled video poster', () => {
    const api = createMockClient({});
    expect(posterSource(api, video('v1'), false).uri).toBe('mock:///api/media/items/v1/thumb?size=512&v=ver-v1');
    expect(posterSource(api, video('v1'), true).uri).toBe('mock:///api/media/items/v1/thumb?size=512&poster=1');
  });
});

describe('saving', () => {
  test('mimeFor / utiFor', () => {
    expect(mimeFor({ ext: 'MOV', type: 'video' })).toBe('video/quicktime');
    expect(mimeFor({ ext: 'heic', type: 'photo' })).toBe('image/heic');
    expect(mimeFor({ ext: 'xyz', type: 'video' })).toBe('video/*');
    expect(mimeFor({ ext: 'xyz', type: 'photo' })).toBe('image/*');
    expect(utiFor({ ext: 'mov', type: 'video' })).toBe('com.apple.quicktime-movie');
    expect(utiFor({ ext: 'mp4', type: 'video' })).toBe('public.mpeg-4');
    expect(utiFor({ ext: 'jpg', type: 'photo' })).toBe('public.jpeg');
    expect(utiFor({ ext: 'avi', type: 'video' })).toBe('public.movie');
    expect(utiFor({ ext: 'bmp', type: 'photo' })).toBe('public.image');
  });

  test('safeFileName strips separators and control characters', () => {
    expect(safeFileName('city-sunset.mov')).toBe('city-sunset.mov');
    expect(safeFileName('a/b\\c:d.jpg')).toBe('a_b_c_d.jpg');
    expect(safeFileName('..\\..\\evil.jpg')).toBe('_.._evil.jpg');
    expect(safeFileName('', 'x.jpg')).toBe('x.jpg');
    expect(safeFileName('x'.repeat(300))).toHaveLength(120);
  });
});
