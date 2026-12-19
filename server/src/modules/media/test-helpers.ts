import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ProcessStartError, RunnerStoppedError, type MediaRunner, type RunOptions, type RunResult } from './process.ts';

/** Test-only helpers for the media section. Nothing here starts a real process. */

export interface RunnerCall {
  command: string;
  args: string[];
  opts: RunOptions;
}

export type FakeHandler = (call: RunnerCall) => Partial<RunResult> | Promise<Partial<RunResult>>;

export interface FakeRunner extends MediaRunner {
  calls: RunnerCall[];
  stopped: boolean;
  /** Highest number of runs in flight at once. */
  peak: number;
}

export function ok(partial: Partial<RunResult> = {}): RunResult {
  return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...partial };
}

/** A MediaRunner that records calls and answers from `handler` (default: exit 0, no output). */
export function fakeRunner(handler: FakeHandler = () => ({})): FakeRunner {
  let inFlight = 0;
  const r: FakeRunner = {
    calls: [],
    stopped: false,
    peak: 0,
    get active() {
      return inFlight;
    },
    async run(command, args, opts) {
      if (r.stopped) throw new RunnerStoppedError();
      const call = { command, args: [...args], opts };
      r.calls.push(call);
      inFlight++;
      r.peak = Math.max(r.peak, inFlight);
      try {
        return ok(await handler(call));
      } finally {
        inFlight--;
      }
    },
    stop() {
      r.stopped = true;
    },
  };
  return r;
}

/** Handler that throws like a missing executable. */
export function missingExecutable(call: RunnerCall): never {
  throw new ProcessStartError(call.command, Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
}

/** A tiny but real JPEG header — enough for "non-empty file" checks. */
export const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);

/** The output path of an ffmpeg call built by thumbArgs ("file:<path>" last). */
export function outputOf(args: readonly string[]): string {
  const last = args[args.length - 1]!;
  return last.startsWith('file:') ? last.slice(5) : last;
}

/** Writes the fake JPEG where ffmpeg would. */
export async function writeThumb(args: readonly string[]): Promise<void> {
  await writeFile(outputOf(args), FAKE_JPEG);
}

/** A temp folder (real Windows path) and a helper to create files with a chosen mtime. */
export async function tempMedia(): Promise<{
  dir: string;
  file(rel: string, content?: string | Buffer, mtime?: Date): Promise<string>;
  cleanup(): Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'pcr-media-'));
  return {
    dir,
    async file(rel, content = 'x', mtime) {
      const p = join(dir, rel);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, content);
      if (mtime) await utimes(p, mtime, mtime);
      return p;
    },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

/** ffprobe JSON as the real tool prints it. */
export function probeJson(opts: {
  formatTags?: Record<string, string>;
  streamTags?: Record<string, string>;
  frameTags?: Record<string, string>;
  width?: number;
  height?: number;
  duration?: string;
  rotation?: number;
  codec?: string;
  /** A HEIC/AVIF-style tile grid group (ffprobe -show_stream_groups) with this output size. */
  tileGrid?: { width: number; height: number; rotation?: number };
}): string {
  const stream: Record<string, unknown> = { codec_type: 'video', width: opts.width ?? 640, height: opts.height ?? 360 };
  if (opts.codec) stream.codec_name = opts.codec;
  if (opts.streamTags) stream.tags = opts.streamTags;
  if (opts.rotation !== undefined) stream.side_data_list = [{ side_data_type: 'Display Matrix', rotation: opts.rotation }];
  const format: Record<string, unknown> = {};
  if (opts.duration) format.duration = opts.duration;
  if (opts.formatTags) format.tags = opts.formatTags;
  const json: Record<string, unknown> = { streams: [stream], format };
  if (opts.frameTags) json.frames = [{ media_type: 'video', tags: opts.frameTags }];
  if (opts.tileGrid) {
    const component: Record<string, unknown> = {
      component_type: 'Tile Grid',
      nb_tiles: 48,
      coded_width: 4096,
      coded_height: 3072,
      horizontal_offset: 0,
      vertical_offset: 0,
      width: opts.tileGrid.width,
      height: opts.tileGrid.height,
    };
    if (opts.tileGrid.rotation !== undefined) {
      component.side_data_list = [{ side_data_type: 'Display Matrix', rotation: opts.tileGrid.rotation }];
    }
    json.stream_groups = [{ index: 0, id: 1, nb_streams: 48, type: 'Tile Grid', components: [component] }];
  }
  return JSON.stringify(json);
}
