import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApiError } from '../errors.ts';
import type { ImageBlock } from '../live/types.ts';
import type { DecodeDevice, ImageConverter } from './image-convert.ts';
import { jpegSize, sniffImage } from './sniff.ts';

/**
 * Images sent from the phone (Wave C · Attach from phone). Each upload is converted to a JPEG
 * `<dir>/<id>.jpg` (id = random UUID, so a request can never name another file) and deleted
 * after 24 h. Messages refer to them by id; loading turns them into SDK image blocks.
 */

export const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;
export const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** Images per message. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
/**
 * Stored JPEG bytes per message (base64 is 4/3 of it: 8 MiB → ~10.7 MiB of base64). Claude Code
 * sends the whole conversation — every earlier image too — in each API request (32 MB limit), so
 * one message may use only part of it; the SessionManager also keeps a budget per session
 * (SESSION_IMAGE_BUDGET_BYTES). Too much fails here with a clean 400 instead of failing turns.
 */
export const MAX_ATTACHMENT_BYTES_PER_MESSAGE = 8 * 1024 * 1024;
/** Converts running at once (each is one ffmpeg process). */
export const MAX_CONCURRENT_CONVERTS = 2;
export const ATTACHMENTS_DIR = 'claude-attachments';

export const ATTACHMENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface AttachmentInfo {
  id: string;
  bytes: number;
  width?: number;
  height?: number;
  /** Where the image was decoded (HEIC/AVIF try the GPU first). */
  device: DecodeDevice;
  /** ISO-8601 UTC — deleted after this. */
  expiresAt: string;
}

export interface AttachmentStoreOptions {
  dir: string;
  converter: ImageConverter;
  now?: () => Date;
  ttlMs?: number;
  sweepIntervalMs?: number;
  maxConcurrent?: number;
  log?: { warn(obj: object, msg: string): void; debug?(obj: object, msg: string): void };
}

const notFound = () => new ApiError(400, 'attachment_not_found', 'An attachment was not found or has expired');
const shuttingDown = () => new ApiError(503, 'shutting_down', 'The PC program is shutting down');

/** First bytes read from an upload to detect its type. */
const SNIFF_BYTES = 256;

/** An upload written to disk (`<dir>/<id>.upload`) but not converted yet. */
export interface ReceivedUpload {
  readonly id: string;
  readonly file: string;
  /** The source stream was cut off at its size limit (multipart `truncated`). */
  readonly truncated: boolean;
}

function isReceived(v: unknown): v is ReceivedUpload {
  return typeof v === 'object' && v !== null && !(v instanceof Uint8Array) && typeof (v as ReceivedUpload).file === 'string';
}

export class AttachmentStore {
  readonly dir: string;
  #converter: ImageConverter;
  #now: () => Date;
  #ttlMs: number;
  #sweepIntervalMs: number;
  #maxConcurrent: number;
  #log: AttachmentStoreOptions['log'];
  #timer: NodeJS.Timeout | null = null;
  #active = 0;
  #waiting: (() => void)[] = [];
  #stopped = false;
  /** Aborted by stop(): kills running ffmpeg conversions. */
  #abort = new AbortController();

  constructor(opts: AttachmentStoreOptions) {
    this.dir = opts.dir;
    this.#converter = opts.converter;
    this.#now = opts.now ?? (() => new Date());
    this.#ttlMs = opts.ttlMs ?? ATTACHMENT_TTL_MS;
    this.#sweepIntervalMs = opts.sweepIntervalMs ?? SWEEP_INTERVAL_MS;
    this.#maxConcurrent = Math.max(1, opts.maxConcurrent ?? MAX_CONCURRENT_CONVERTS);
    this.#log = opts.log;
  }

  /** Sweeps expired files now and then periodically (the timer never keeps the process alive). */
  start(): void {
    if (this.#timer || this.#stopped) return;
    void this.sweep();
    this.#timer = setInterval(() => void this.sweep(), this.#sweepIntervalMs);
    this.#timer.unref();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#abort.abort();
    for (const w of this.#waiting.splice(0)) w();
  }

  /**
   * Writes an upload to `<dir>/<id>.upload` without converting it. Streams are written straight
   * to disk, so a large upload waiting for a conversion slot is never held in memory.
   */
  async receive(source: Uint8Array | Readable): Promise<ReceivedUpload> {
    if (this.#stopped) throw shuttingDown();
    await mkdir(this.dir, { recursive: true });
    const id = randomUUID();
    const file = join(this.dir, `${id}.upload`);
    try {
      if (source instanceof Uint8Array) await writeFile(file, source);
      else await pipeline(source, createWriteStream(file));
    } catch (err) {
      await rm(file, { force: true }).catch(() => undefined);
      throw err;
    }
    const truncated = !(source instanceof Uint8Array) && (source as { truncated?: unknown }).truncated === true;
    return { id, file, truncated };
  }

  /** Deletes an upload that will not be converted. */
  async discard(upload: ReceivedUpload): Promise<void> {
    await rm(upload.file, { force: true }).catch(() => undefined);
  }

  /** Validates (magic bytes), converts and stores one uploaded image. The raw upload is always removed. */
  async save(source: Uint8Array | Readable | ReceivedUpload): Promise<AttachmentInfo> {
    const upload = isReceived(source) ? source : await this.receive(source);
    const { id, file: raw } = upload;
    const part = join(this.dir, `${id}.part.jpg`);
    const final = this.#file(id);
    let acquired = false;
    try {
      if (this.#stopped) throw shuttingDown();
      if (upload.truncated) throw new ApiError(413, 'payload_too_large', 'The image is too large');
      const head = await readHead(raw);
      if (head.length === 0) throw new ApiError(400, 'empty_file', 'The file is empty');
      const kind = sniffImage(head);
      if (!kind) throw new ApiError(415, 'unsupported_media_type', 'Only JPEG, PNG, HEIC, AVIF, WebP and GIF images are supported');
      await this.#acquire();
      acquired = true;
      if (this.#stopped) throw shuttingDown();
      const { bytes, device } = await this.#converter.toJpeg(raw, kind, part, { signal: this.#abort.signal });
      if (this.#stopped) throw shuttingDown();
      await rename(part, final);
      const out: AttachmentInfo = {
        id,
        bytes,
        device,
        expiresAt: new Date(this.#now().getTime() + this.#ttlMs).toISOString(),
      };
      try {
        const size = jpegSize(await readFile(final));
        if (size) Object.assign(out, size);
      } catch {
        // size is informational only
      }
      return out;
    } catch (err) {
      await rm(part, { force: true }).catch(() => undefined);
      throw err;
    } finally {
      await rm(raw, { force: true }).catch(() => undefined);
      if (acquired) this.#release();
    }
  }

  /**
   * SDK image blocks for the given ids, in order (duplicates once). Throws 400
   * attachment_not_found for an unknown, malformed or expired id; 400 too_many_attachments;
   * 400 attachments_too_large when together they exceed MAX_ATTACHMENT_BYTES_PER_MESSAGE.
   */
  async load(ids: readonly string[]): Promise<ImageBlock[]> {
    const unique = [...new Set(ids.map((i) => String(i).toLowerCase()))];
    if (unique.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new ApiError(400, 'too_many_attachments', `At most ${MAX_ATTACHMENTS_PER_MESSAGE} images per message`);
    }
    const blocks: ImageBlock[] = [];
    let total = 0;
    for (const id of unique) {
      if (!ATTACHMENT_ID_RE.test(id)) throw notFound();
      const file = this.#file(id);
      let data: Buffer;
      try {
        const st = await stat(file);
        if (!st.isFile() || this.#expired(st.mtimeMs)) throw notFound();
        total += st.size;
        if (total > MAX_ATTACHMENT_BYTES_PER_MESSAGE) {
          throw new ApiError(400, 'attachments_too_large', 'The images are too large together; send fewer per message');
        }
        data = await readFile(file);
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw notFound();
      }
      blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: data.toString('base64') } });
    }
    return blocks;
  }

  /** Deletes expired attachments and leftovers of interrupted uploads. Returns how many were removed. */
  async sweep(): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      if (!/^[0-9a-f-]{36}\.(jpg|part\.jpg|upload)$/.test(name)) continue;
      const file = join(this.dir, name);
      try {
        const st = await stat(file);
        // Leftovers (.part/.upload) are only removed when old, so a running convert is not disturbed.
        const limit = name.endsWith('.jpg') && !name.endsWith('.part.jpg') ? this.#ttlMs : Math.min(this.#ttlMs, 60 * 60 * 1000);
        if (this.#now().getTime() - st.mtimeMs > limit) {
          await rm(file, { force: true });
          removed++;
        }
      } catch (err) {
        this.#log?.debug?.({ err, file }, 'claude: could not sweep an attachment');
      }
    }
    return removed;
  }

  #file(id: string): string {
    return join(this.dir, `${id}.jpg`);
  }

  #expired(mtimeMs: number): boolean {
    return this.#now().getTime() - mtimeMs > this.#ttlMs;
  }

  async #acquire(): Promise<void> {
    while (this.#active >= this.#maxConcurrent && !this.#stopped) {
      await new Promise<void>((r) => this.#waiting.push(r));
    }
    this.#active++;
  }

  #release(): void {
    this.#active--;
    this.#waiting.shift()?.();
  }
}

/** The first SNIFF_BYTES of a file (fewer when it is shorter). */
async function readHead(file: string): Promise<Buffer> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await fh.read(buf, 0, SNIFF_BYTES, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}
