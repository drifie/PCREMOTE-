/**
 * The HLS timeline of a converted video: fixed-length segments, known before ffmpeg runs.
 *
 * The playlist is a complete VOD playlist made from the duration alone, so the phone can seek
 * anywhere at once; ffmpeg is (re)started at whatever segment is asked for (hls-transcoder.ts) and
 * forces a keyframe every SEGMENT_SEC, so its segments line up with this list.
 */

/** Segment length (Apple's recommendation). */
export const SEGMENT_SEC = 6;
/** Longest video converted (24 h → 14 400 segments, fits the 5-digit names). */
export const MAX_HLS_DURATION_SEC = 24 * 3600;
/**
 * A remainder shorter than this is folded into the previous segment: ffmpeg only splits where a
 * video frame falls on the boundary, and the last frame of a 12.01 s clip is before 12 s. For
 * videos only — ffmpeg doesn't hold back the split there (no keyframe is forced past the last
 * listed boundary, see hls-args.ts).
 */
export const MIN_TAIL_SEC = 0.5;
/**
 * The same for sound-only sources. Every audio packet can start a segment, so ffmpeg splits at each
 * boundary and writes the short tail as its own segment — the playlist must list it. Only a tail
 * shorter than a couple of AAC packets (21 ms each) is folded: ffmpeg may make no segment of it at
 * all (the last packet starts before the boundary), and a listed segment that never appears would
 * fail playback at the very end; what's lost is under 50 ms of sound.
 */
export const AUDIO_MIN_TAIL_SEC = 0.05;

/** The shortest last segment listed for a source with / without a picture. */
export function minTailFor(hasVideo: boolean): number {
  return hasVideo ? MIN_TAIL_SEC : AUDIO_MIN_TAIL_SEC;
}

export const PLAYLIST_NAME = 'index.m3u8';
export const PLAYLIST_CONTENT_TYPE = 'application/vnd.apple.mpegurl';
export const SEGMENT_CONTENT_TYPE = 'video/mp2t';

/** "seg-00042.ts" — the only segment names served (route schema pattern). */
export const SEGMENT_NAME_PATTERN = '^seg-[0-9]{5}\\.ts$';
const SEGMENT_NAME_RE = new RegExp(SEGMENT_NAME_PATTERN);

export function segmentName(index: number): string {
  return `seg-${String(index).padStart(5, '0')}.ts`;
}

/** Index of a segment name, null for anything else. */
export function parseSegmentName(name: string): number | null {
  if (!SEGMENT_NAME_RE.test(name)) return null;
  return Number(name.slice(4, 9));
}

/** Number of segments for a duration (≥ 1); a tail shorter than `minTailSec` joins the last one. */
export function segmentCount(
  durationSec: number,
  segmentSec: number = SEGMENT_SEC,
  minTailSec: number = MIN_TAIL_SEC,
): number {
  if (!(durationSec > 0)) return 1;
  return Math.max(1, Math.ceil((durationSec - minTailSec) / segmentSec));
}

/** Length of each segment as listed in the playlist (the last one takes the remainder). */
export function segmentDurations(
  durationSec: number,
  segmentSec: number = SEGMENT_SEC,
  minTailSec: number = MIN_TAIL_SEC,
): number[] {
  const n = segmentCount(durationSec, segmentSec, minTailSec);
  const out = new Array<number>(n).fill(segmentSec);
  out[n - 1] = Math.max(0.001, durationSec - segmentSec * (n - 1));
  return out;
}

/** The segment that holds second `t` of the video. */
export function segmentAt(
  t: number,
  durationSec: number,
  segmentSec: number = SEGMENT_SEC,
  minTailSec: number = MIN_TAIL_SEC,
): number {
  const last = segmentCount(durationSec, segmentSec, minTailSec) - 1;
  if (!(t > 0)) return 0;
  return Math.min(last, Math.floor(t / segmentSec));
}

/**
 * VOD playlist text. `segmentUrl(i)` gives each segment's URI (absolute paths, so it works whatever
 * URL the playlist itself was fetched from).
 */
export function buildPlaylist(
  durationSec: number,
  segmentUrl: (index: number) => string,
  segmentSec: number = SEGMENT_SEC,
  minTailSec: number = MIN_TAIL_SEC,
): string {
  const durations = segmentDurations(durationSec, segmentSec, minTailSec);
  const target = Math.ceil(Math.max(...durations));
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${target}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];
  durations.forEach((d, i) => {
    lines.push(`#EXTINF:${d.toFixed(3)},`, segmentUrl(i));
  });
  lines.push('#EXT-X-ENDLIST', '');
  return lines.join('\n');
}
