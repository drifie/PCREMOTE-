import type { FastifyBaseLogger } from 'fastify';
import { ApiError } from '../errors.ts';
import { QueueFullError, SerialQueue } from '../serial-queue.ts';
import { ScreenUnavailableError, type ScreenCaptureOptions, type ScreenCapturer, type Screenshot } from './screen-capturer.ts';

/** One capture at a time; a few requests may wait their turn, more are refused with 429. */
export class ScreenService {
  readonly #capturer: ScreenCapturer;
  readonly #queue: SerialQueue;
  readonly #log: FastifyBaseLogger | undefined;

  constructor(capturer: ScreenCapturer, opts: { maxWaiting?: number; log?: FastifyBaseLogger } = {}) {
    this.#capturer = capturer;
    this.#queue = new SerialQueue(1 + (opts.maxWaiting ?? 2));
    this.#log = opts.log;
  }

  async capture(opts: ScreenCaptureOptions): Promise<Screenshot> {
    try {
      return await this.#queue.run(() => this.#capturer.capture(opts));
    } catch (err) {
      if (err instanceof QueueFullError) throw new ApiError(429, 'screen_busy', 'A screen capture is already in progress');
      if (err instanceof ScreenUnavailableError) {
        throw new ApiError(409, 'screen_unavailable', 'The screen is locked or asleep');
      }
      this.#log?.error({ err }, 'pc: screen capture failed');
      throw new ApiError(500, 'screen_capture_failed', 'Could not capture the screen');
    }
  }
}
