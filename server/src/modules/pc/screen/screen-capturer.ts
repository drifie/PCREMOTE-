import { firstErrorLine, powershellRequest } from '../process/powershell.ts';
import { ProcessStartError, type ProcessRunner } from '../process/run-process.ts';
import { CAPTURE_SCRIPT, SCREEN_UNAVAILABLE_EXIT } from './capture-script.ts';

export interface ScreenCaptureOptions {
  /** Downscale (keeping aspect) when the desktop is wider than this. */
  maxWidth: number;
  /** JPEG quality 1–100. */
  quality: number;
}

export interface Screenshot {
  jpeg: Buffer;
  /** Real desktop size in physical pixels. */
  screenWidth: number;
  screenHeight: number;
  /** Size of the returned image. */
  width: number;
  height: number;
}

export interface ScreenCapturer {
  capture(opts: ScreenCaptureOptions): Promise<Screenshot>;
}

/** Locked, asleep, secure desktop (UAC) or no interactive session. */
export class ScreenUnavailableError extends Error {
  constructor(detail: string) {
    super(detail || 'Screen unavailable');
    this.name = 'ScreenUnavailableError';
  }
}

export class ScreenCaptureError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = 'ScreenCaptureError';
  }
}

const HEADER = /^(\d{1,6}) (\d{1,6}) (\d{1,6}) (\d{1,6})$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Parses the capture script's stdout. Throws ScreenCaptureError on anything unexpected. */
export function parseCaptureOutput(stdout: string): Screenshot {
  const nl = stdout.indexOf('\n');
  if (nl < 0) throw new ScreenCaptureError('capture produced no image');
  const m = HEADER.exec(stdout.slice(0, nl).trim());
  if (!m) throw new ScreenCaptureError('capture produced a bad header');
  const b64 = stdout.slice(nl + 1).trim();
  if (!b64 || !BASE64.test(b64)) throw new ScreenCaptureError('capture produced bad image data');
  const jpeg = Buffer.from(b64, 'base64');
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new ScreenCaptureError('capture is not a JPEG');
  const [screenWidth, screenHeight, width, height] = m.slice(1, 5).map(Number) as [number, number, number, number];
  return { jpeg, screenWidth, screenHeight, width, height };
}

/** Screen capture through Windows PowerShell + System.Drawing (no extra installs). */
export function createPowerShellScreenCapturer(
  runner: ProcessRunner,
  opts: { timeoutMs?: number; maxOutputBytes?: number } = {},
): ScreenCapturer {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const maxOutputBytes = opts.maxOutputBytes ?? 96 * 1024 * 1024;
  return {
    async capture({ maxWidth, quality }) {
      let r;
      try {
        r = await runner.run(
          powershellRequest(CAPTURE_SCRIPT, {
            env: { PCR_MAX_WIDTH: String(Math.trunc(maxWidth)), PCR_QUALITY: String(Math.trunc(quality)) },
            timeoutMs,
            maxOutputBytes,
          }),
        );
      } catch (err) {
        if (err instanceof ProcessStartError) throw new ScreenCaptureError(err.message);
        throw err;
      }
      if (r.timedOut) throw new ScreenCaptureError('screen capture timed out');
      if (r.exitCode === SCREEN_UNAVAILABLE_EXIT) throw new ScreenUnavailableError(firstErrorLine(r.stderr));
      if (r.exitCode !== 0) {
        throw new ScreenCaptureError(`screen capture failed (exit ${r.exitCode}): ${firstErrorLine(r.stderr)}`);
      }
      if (r.stdoutTruncated) throw new ScreenCaptureError('screen capture too large');
      return parseCaptureOutput(r.stdout.toString('latin1'));
    },
  };
}
