import { closeSync, fstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_KEEP = 5;
/** After a failed rotation (file held open by another program), try again after this many more bytes. */
const ROTATE_RETRY_BYTES = 256 * 1024;

export interface RotatingLogOptions {
  dir: string;
  /** `pc-remote` → pc-remote.log, pc-remote.1.log (newest old file) … pc-remote.<keep>.log (oldest). */
  baseName: string;
  maxBytes?: number;
  keep?: number;
  /** Where to report the log's own failures (default: stderr). Never throws. */
  onError?: (err: unknown) => void;
}

/**
 * Append-only log file that rotates by size: at most `keep` old files plus the current one, so the hidden PC program
 * can run for months without filling the disk. Synchronous writes: the log is small and this keeps lines in order and
 * on disk even if the process dies right after. Never throws — a broken log must not take the server down.
 */
export class RotatingLog {
  readonly file: string;
  #dir: string;
  #base: string;
  #maxBytes: number;
  #keep: number;
  #onError: (err: unknown) => void;
  #fd: number | null = null;
  #size = 0;
  #rotateAt: number;
  #closed = false;

  constructor(opts: RotatingLogOptions) {
    if (!/^[A-Za-z0-9._-]+$/.test(opts.baseName)) throw new Error(`invalid log name: ${opts.baseName}`);
    this.#dir = opts.dir;
    this.#base = opts.baseName;
    this.#maxBytes = Math.max(1, opts.maxBytes ?? DEFAULT_MAX_BYTES);
    this.#keep = Math.max(1, Math.floor(opts.keep ?? DEFAULT_KEEP));
    this.#onError = opts.onError ?? ((err) => process.stderr.write(`[log] ${String(err)}\n`));
    this.#rotateAt = this.#maxBytes;
    this.file = join(this.#dir, `${this.#base}.log`);
  }

  /** `pc-remote.<n>.log` (n ≥ 1). */
  rotatedFile(n: number): string {
    return join(this.#dir, `${this.#base}.${n}.log`);
  }

  write(chunk: string | Uint8Array): void {
    if (this.#closed) return;
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    if (buf.length === 0) return;
    try {
      this.#open();
      if (this.#size > 0 && this.#size + buf.length > this.#rotateAt) this.#rotate();
      writeSync(this.#fd!, buf);
      this.#size += buf.length;
    } catch (err) {
      this.#onError(err);
    }
  }

  close(): void {
    this.#closed = true;
    if (this.#fd !== null) {
      try {
        closeSync(this.#fd);
      } catch {
        // already gone
      }
      this.#fd = null;
    }
  }

  #open(): void {
    if (this.#fd !== null) return;
    mkdirSync(this.#dir, { recursive: true });
    this.#fd = openSync(this.file, 'a');
    this.#size = fstatSync(this.#fd).size;
    this.#rotateAt = this.#maxBytes;
  }

  #rotate(): void {
    closeSync(this.#fd!);
    this.#fd = null;
    try {
      ignoreMissing(() => unlinkSync(this.rotatedFile(this.#keep)));
      for (let n = this.#keep - 1; n >= 1; n--) ignoreMissing(() => renameSync(this.rotatedFile(n), this.rotatedFile(n + 1)));
      renameSync(this.file, this.rotatedFile(1));
    } catch (err) {
      // e.g. EBUSY: someone has the log open without delete sharing. Keep appending to the current file.
      this.#onError(err);
      this.#open();
      this.#rotateAt = this.#size + ROTATE_RETRY_BYTES;
      return;
    }
    this.#open();
  }
}

function ignoreMissing(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}
