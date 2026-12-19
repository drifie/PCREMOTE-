import type { FastifyBaseLogger } from 'fastify';
import type { EventBus } from '../../../shared/bus.ts';
import { ApiError } from '../errors.ts';
import { QueueFullError, SerialQueue } from '../serial-queue.ts';
import { CLIPBOARD_MAX_BYTES, ClipboardError, type ClipboardBackend, type ClipboardText } from './clipboard-backend.ts';
import { truncateUtf8, utf8Length } from './utf8.ts';

/**
 * GET/PUT /clipboard logic. Clipboard calls run one at a time (two PowerShells fighting over
 * OpenClipboard fail randomly), text is capped at 1 MB of UTF-8, and a successful write
 * publishes `pc.clipboard.changed` (length only — the text itself is never broadcast).
 */
export class ClipboardService {
  readonly #backend: ClipboardBackend;
  readonly #bus: EventBus;
  readonly #log: FastifyBaseLogger | undefined;
  readonly #queue = new SerialQueue(8);
  readonly maxBytes: number;

  constructor(backend: ClipboardBackend, bus: EventBus, opts: { maxBytes?: number; log?: FastifyBaseLogger } = {}) {
    this.#backend = backend;
    this.#bus = bus;
    this.#log = opts.log;
    this.maxBytes = opts.maxBytes ?? CLIPBOARD_MAX_BYTES;
  }

  async read(): Promise<ClipboardText> {
    const got = await this.#guard('read', () => this.#backend.readText(this.maxBytes));
    const cut = truncateUtf8(got.text, this.maxBytes);
    return { text: cut.text, truncated: got.truncated || cut.truncated };
  }

  async write(text: string): Promise<{ ok: true; length: number }> {
    if (utf8Length(text) > this.maxBytes) {
      throw new ApiError(413, 'text_too_large', `Clipboard text is limited to ${this.maxBytes} bytes`);
    }
    await this.#guard('write', () => this.#backend.writeText(text));
    this.#bus.publish('pc.clipboard.changed', { source: 'phone', length: text.length });
    return { ok: true, length: text.length };
  }

  async #guard<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await this.#queue.run(fn);
    } catch (err) {
      if (err instanceof QueueFullError) throw new ApiError(429, 'clipboard_busy', 'Too many clipboard requests');
      if (err instanceof ClipboardError) {
        this.#log?.warn({ err: err.message }, `pc: clipboard ${what} failed`);
        throw new ApiError(503, 'clipboard_unavailable', `Could not ${what} the PC clipboard`);
      }
      throw err;
    }
  }
}
