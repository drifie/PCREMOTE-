import { open } from 'node:fs/promises';

/**
 * Read-only, streaming JSONL readers for Claude Code transcripts (files can be 100+ MB).
 * Files are only ever opened with flag "r".
 */

const CHUNK_BYTES = 256 * 1024;
/** Lines longer than this (e.g. a giant inline image) are skipped instead of buffered. */
export const MAX_LINE_BYTES = 32 * 1024 * 1024;
const NL = 0x0a;

/** Return `false` from a callback to stop reading. */
export type RecordCallback = (record: unknown, offset: number) => boolean | void;

export interface ForwardReadResult {
  /** Byte offset just after the last fully consumed line — resume from here when the file grows. */
  endOffset: number;
  /** True when the callback asked to stop before the end of the file. */
  stopped: boolean;
  /** Non-blank lines that were not valid JSON (or too long) and were skipped. */
  skipped: number;
}

type Parsed = { ok: true; value: unknown } | { ok: false; blank: boolean };

function parseLine(buf: Buffer, start: number, end: number): Parsed {
  let s = start;
  let e = end;
  while (e > s && (buf[e - 1] === 0x0d || buf[e - 1] === 0x20 || buf[e - 1] === 0x09)) e--;
  if (e - s >= 3 && buf[s] === 0xef && buf[s + 1] === 0xbb && buf[s + 2] === 0xbf) s += 3; // UTF-8 BOM
  while (s < e && (buf[s] === 0x20 || buf[s] === 0x09)) s++;
  if (e <= s) return { ok: false, blank: true };
  try {
    return { ok: true, value: JSON.parse(buf.toString('utf8', s, e)) };
  } catch {
    return { ok: false, blank: false };
  }
}

/**
 * Reads complete JSON lines from `startOffset` to the end of the file.
 * A final line without "\n" is consumed only if it is valid JSON (otherwise it is
 * probably still being written, and `endOffset` stays before it).
 */
export async function readRecordsForward(
  file: string,
  startOffset: number,
  onRecord: RecordCallback,
  maxLineBytes: number = MAX_LINE_BYTES,
): Promise<ForwardReadResult> {
  const fh = await open(file, 'r');
  try {
    // The current, not yet terminated line, kept as parts to avoid quadratic concatenation.
    let parts: Buffer[] = [];
    let partsLen = 0;
    let lineOffset = startOffset; // file offset where the current line starts
    let discarding = false; // inside an over-long line, waiting for its "\n"
    let pos = startOffset;
    let skipped = 0;
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);

    /** Handles one complete line; returns false if the callback stopped. */
    const emit = (buf: Buffer, start: number, end: number, offset: number): boolean => {
      const r = parseLine(buf, start, end);
      if (!r.ok) {
        if (!r.blank) skipped++;
        return true;
      }
      return onRecord(r.value, offset) !== false;
    };

    for (;;) {
      const { bytesRead } = await fh.read(chunk, 0, CHUNK_BYTES, pos);
      if (bytesRead === 0) break;
      const dataStart = pos;
      pos += bytesRead;
      const data = chunk.subarray(0, bytesRead);
      let i = 0;
      for (;;) {
        const nl = data.indexOf(NL, i);
        if (nl < 0) break;
        const offset = lineOffset;
        lineOffset = dataStart + nl + 1;
        if (discarding) {
          discarding = false;
        } else if (partsLen) {
          parts.push(data.subarray(i, nl));
          const line = Buffer.concat(parts);
          parts = [];
          partsLen = 0;
          if (!emit(line, 0, line.length, offset)) return { endOffset: lineOffset, stopped: true, skipped };
        } else if (!emit(data, i, nl, offset)) {
          return { endOffset: lineOffset, stopped: true, skipped };
        }
        i = nl + 1;
      }
      if (i < bytesRead && !discarding) {
        // Copy: `chunk` is reused by the next read.
        parts.push(Buffer.from(data.subarray(i)));
        partsLen += bytesRead - i;
        if (partsLen > maxLineBytes) {
          skipped++;
          discarding = true;
          parts = [];
          partsLen = 0;
        }
      }
    }

    if (discarding) return { endOffset: pos, stopped: false, skipped };
    if (partsLen) {
      const line = Buffer.concat(parts);
      const r = parseLine(line, 0, line.length);
      if (!r.ok) return { endOffset: lineOffset, stopped: false, skipped }; // probably mid-write
      const stopped = onRecord(r.value, lineOffset) === false;
      return { endOffset: pos, stopped, skipped };
    }
    return { endOffset: pos, stopped: false, skipped };
  } finally {
    await fh.close();
  }
}

/**
 * Reads JSON lines backwards from byte `size` (the end of the file), newest first,
 * looking at no more than `maxBytes` bytes. Returns true if the callback stopped it.
 */
export async function readRecordsBackward(
  file: string,
  size: number,
  maxBytes: number,
  onRecord: RecordCallback,
  maxLineBytes: number = MAX_LINE_BYTES,
): Promise<boolean> {
  const fh = await open(file, 'r');
  try {
    const floor = Math.max(0, size - maxBytes);
    let end = size; // bytes at/after `end` have been read
    let carry: Buffer = Buffer.alloc(0); // tail end of a line whose start is before `end`
    while (end > floor) {
      const start = Math.max(floor, end - CHUNK_BYTES);
      const chunk = Buffer.alloc(end - start);
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, start);
      const buf = carry.length ? Buffer.concat([chunk.subarray(0, bytesRead), carry]) : chunk.subarray(0, bytesRead);
      end = start;
      let lineEnd = buf.length;
      while (lineEnd > 0) {
        const nl = buf.lastIndexOf(NL, lineEnd - 1);
        if (nl < 0) break;
        if (lineEnd > nl + 1) {
          const r = parseLine(buf, nl + 1, lineEnd);
          if (r.ok && onRecord(r.value, start + nl + 1) === false) return true;
        }
        lineEnd = nl;
      }
      // buf[0, lineEnd) is the (possibly incomplete) first line of this window.
      carry = lineEnd > maxLineBytes ? Buffer.alloc(0) : buf.subarray(0, lineEnd);
      if (start === 0 && carry.length) {
        const r = parseLine(carry, 0, carry.length);
        if (r.ok && onRecord(r.value, 0) === false) return true;
      }
    }
    return false;
  } finally {
    await fh.close();
  }
}
