import { parseCaptureDate } from './capture-date.ts';
import { literalInputArgs } from './extensions.ts';
import { ProcessStartError, type MediaRunner } from './process.ts';
import type { MediaType } from './types.ts';

/** What ffprobe tells us about a file. */
export interface ProbeInfo {
  capturedAt: Date | null;
  /** Display size (rotation applied). */
  width: number | null;
  height: number | null;
  durationSec: number | null;
  /** ffprobe's codec_name of the first video stream (lower case), e.g. "h264", "hevc", "prores"; null when unknown. */
  codec?: string | null;
}

/** Outcome of probing one file: info, or "ffprobe can't run at all" (so the caller stops trying). */
export type ProbeOutcome = { ok: true; info: ProbeInfo } | { ok: false; unavailable: boolean; reason: string };

export const PROBE_TIMEOUT_MS = 20_000;

/**
 * ffprobe arguments. The path goes after the `file:` protocol prefix, so a name can never be read
 * as another protocol or option. Photos also decode their first frame: EXIF tags
 * (DateTimeOriginal …) are only exported as frame tags. Photos also list stream groups: ffmpeg 7.1+
 * exposes a HEIC/AVIF image as a "Tile Grid" group whose streams are only the (e.g. 512x512) tiles,
 * so the real picture size is the grid's, not the first stream's.
 */
export function probeArgs(path: string, type: MediaType, opts: { streamGroups?: boolean } = {}): string[] {
  const args = ['-v', 'error', '-print_format', 'json', '-select_streams', 'v:0', '-show_format', '-show_streams'];
  if (type === 'photo') {
    if (opts.streamGroups ?? true) args.push('-show_stream_groups');
    args.push('-show_frames', '-read_intervals', '%+#1');
    // A photo named "a%d.jpg" must not be read as an image sequence (that would open "a1.jpg").
    args.push(...literalInputArgs(path));
  }
  args.push(`file:${path}`);
  return args;
}

type Tags = Record<string, unknown>;
type SideData = Array<{ rotation?: unknown }>;
interface ProbeJson {
  format?: { duration?: unknown; tags?: Tags };
  streams?: Array<{ codec_name?: unknown; width?: unknown; height?: unknown; tags?: Tags; side_data_list?: SideData }>;
  frames?: Array<{ tags?: Tags }>;
  stream_groups?: Array<{
    type?: unknown;
    components?: Array<{ component_type?: unknown; width?: unknown; height?: unknown; side_data_list?: SideData }>;
  }>;
}

const rotationOf = (list: SideData | undefined): number | undefined =>
  Array.isArray(list) ? list.map((x) => Number(x?.rotation)).find((r) => Number.isFinite(r)) : undefined;

/** The output size of a tile-grid stream group (HEIC / AVIF grids), if there is one. */
function tileGrid(json: ProbeJson): { width: number; height: number; rotation: number | undefined } | null {
  if (!Array.isArray(json.stream_groups)) return null;
  for (const g of json.stream_groups) {
    if (!g || !/tile.?grid/i.test(String(g.type ?? ''))) continue;
    for (const c of Array.isArray(g.components) ? g.components : []) {
      const width = positive(c?.width);
      const height = positive(c?.height);
      if (width !== null && height !== null) return { width, height, rotation: rotationOf(c.side_data_list) };
    }
  }
  return null;
}

/** Case-insensitive tag lookup; `suffix` also matches "ExifIFD/DateTimeOriginal" for "DateTimeOriginal". */
function findTag(tags: Tags | undefined, name: string, suffix = false): string | null {
  if (!tags) return null;
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(tags)) {
    if (typeof v !== 'string') continue;
    const key = k.toLowerCase();
    if (key === want || (suffix && key.endsWith(`/${want}`))) return v;
  }
  return null;
}

const positive = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
};

/** Picks the best capture date, most trustworthy first. */
function captureDate(json: ProbeJson, now: number): Date | null {
  const format = json.format?.tags;
  const stream = json.streams?.[0]?.tags;
  const frame = json.frames?.[0]?.tags;
  const candidates: Array<[string | null, string | undefined]> = [
    [findTag(format, 'com.apple.quicktime.creationdate'), undefined],
    [findTag(frame, 'DateTimeOriginal', true), findTag(frame, 'OffsetTimeOriginal', true) ?? undefined],
    [findTag(frame, 'DateTimeDigitized', true), findTag(frame, 'OffsetTimeDigitized', true) ?? undefined],
    [findTag(format, 'creation_time'), undefined],
    [findTag(stream, 'creation_time'), undefined],
    [findTag(frame, 'DateTime', true), findTag(frame, 'OffsetTime', true) ?? undefined],
    [findTag(format, 'date'), undefined],
  ];
  for (const [value, offset] of candidates) {
    if (!value) continue;
    const d = parseCaptureDate(value, { now, ...(offset ? { offset } : {}) });
    if (d) return d;
  }
  return null;
}

export function parseProbeOutput(stdout: string, now: number = Date.now()): ProbeInfo | null {
  let json: ProbeJson;
  try {
    json = JSON.parse(stdout) as ProbeJson;
  } catch {
    return null;
  }
  if (!json || typeof json !== 'object') return null;
  const s = json.streams?.[0];
  const grid = tileGrid(json);
  let width = grid ? grid.width : positive(s?.width);
  let height = grid ? grid.height : positive(s?.height);
  const rotation = grid?.rotation ?? rotationOf(s?.side_data_list);
  if (rotation !== undefined && Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  const duration = positive(json.format?.duration);
  return {
    capturedAt: captureDate(json, now),
    width: width === null ? null : Math.round(width),
    height: height === null ? null : Math.round(height),
    durationSec: duration === null ? null : Math.round(duration * 1000) / 1000,
    codec: typeof s?.codec_name === 'string' && s.codec_name.length > 0 ? s.codec_name.toLowerCase() : null,
  };
}

/** An ffprobe too old for an option we pass (e.g. -show_stream_groups before 7.0). */
const UNKNOWN_OPTION_RE = /Unrecognized option|Option not found/i;

/** Runs ffprobe on one file. Never throws. */
export async function probeMedia(
  runner: MediaRunner,
  ffprobePath: string,
  path: string,
  type: MediaType,
  opts: { timeoutMs?: number; now?: number } = {},
): Promise<ProbeOutcome> {
  try {
    const run = (streamGroups: boolean) =>
      runner.run(ffprobePath, probeArgs(path, type, { streamGroups }), { timeoutMs: opts.timeoutMs ?? PROBE_TIMEOUT_MS });
    let r = await run(true);
    if (type === 'photo' && r.exitCode !== 0 && !r.timedOut && UNKNOWN_OPTION_RE.test(r.stderr)) r = await run(false);
    if (r.timedOut) return { ok: false, unavailable: false, reason: 'timeout' };
    if (r.exitCode !== 0) return { ok: false, unavailable: false, reason: `exit ${r.exitCode}` };
    const info = parseProbeOutput(r.stdout, opts.now);
    return info ? { ok: true, info } : { ok: false, unavailable: false, reason: 'unreadable output' };
  } catch (err) {
    // ffprobe missing (ENOENT) or the runner was stopped: nothing per-file to remember.
    const unavailable = err instanceof ProcessStartError || (err as Error)?.name === 'RunnerStoppedError';
    return { ok: false, unavailable, reason: (err as Error)?.message ?? 'failed' };
  }
}
