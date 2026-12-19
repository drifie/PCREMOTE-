import { open as fsOpen } from 'node:fs/promises';
import { pipeline, Readable, Transform } from 'node:stream';
import type { FastifyReply } from 'fastify';
import { contentDisposition, type DispositionType } from './disposition.ts';
import { DriveGate, driveOf, notResponding } from './drive-gate.ts';
import { ApiError, errorBody, fsError } from './errors.ts';
import { contentTypeFor, isActiveContent } from './mime.ts';
import { baseName, validateWindowsPath } from './paths.ts';
import {
  etagFor,
  ifNoneMatchMatches,
  ifRangeMatches,
  lastModifiedFor,
  notModifiedSince,
  parseRange,
  type FileVersion,
} from './range.ts';

/**
 * Files · Download — streams one file with HTTP Range support.
 *
 * sendFileWithRange(reply, path) is the reusable piece (Media's /original and /play use it):
 *  - 200 full file / 206 one range / 416 unsatisfiable (with `Content-Range: bytes *\/size`),
 *  - Accept-Ranges, Content-Length, Content-Type by extension, Content-Disposition (RFC 5987 name),
 *  - ETag / Last-Modified, If-Range, If-None-Match / If-Modified-Since → 304,
 *  - HEAD answers the headers without opening a read stream,
 *  - errors are sent in the API format `{ error: { code, message } }` by the helper itself, so it
 *    works in any section's scope.
 * The file is opened once and size/mtime come from that open handle (fstat), so the bytes sent
 * always belong to the file that was checked.
 * A transfer that moves no data for `idleTimeoutMs` (the phone stopped reading, a half-open
 * connection, a network drive that died mid-read) is ended and the file handle closed — Fastify has
 * no request timeouts, so without this such a response would hold the handle forever.
 */

/** The parts of fs.Stats the download reads. */
export interface FileStatLike extends FileVersion {
  isFile(): boolean;
  isDirectory(): boolean;
}

/** An open file (node:fs/promises FileHandle has this shape). */
export interface DownloadHandle {
  stat(): Promise<FileStatLike>;
  createReadStream(opts: { start: number; end: number; autoClose: boolean }): Readable;
  close(): Promise<void>;
}

export interface DownloadFs {
  open(path: string): Promise<DownloadHandle>;
}

export const nodeDownloadFs: DownloadFs = {
  open: (p) => fsOpen(p, 'r') as Promise<DownloadHandle>,
};

export interface SendFileOptions {
  /** "attachment" (default: save) or "inline" (preview / play). Script-capable types are always attachments. */
  disposition?: DispositionType;
  /** Name in Content-Disposition (default: the file's own name). */
  filename?: string;
  /** Override the Content-Type picked from the extension. */
  contentType?: string;
  /** Cache-Control value (default "private, no-cache": the phone revalidates with ETag). */
  cacheControl?: string;
  /** Per-drive fs limits (default: one gate shared by every caller that doesn't pass its own). */
  gate?: DriveGate;
  /** Injectable fs (tests). */
  fs?: DownloadFs;
  /** How long opening the file may take before 503 drive_not_responding (default: the gate's). */
  openTimeoutMs?: number;
  /** End the transfer when no data moved for this long (default 120 s). */
  idleTimeoutMs?: number;
}

export const DEFAULT_DOWNLOAD_IDLE_MS = 120_000;

let sharedGate: DriveGate | undefined;
function defaultGate(): DriveGate {
  sharedGate ??= new DriveGate();
  return sharedGate;
}

const noop = () => undefined;

function header(reply: FastifyReply, name: string): string | undefined {
  const v = reply.request.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

/** Headers that describe the file; an error reply sent after they were set must not carry them. */
const FILE_HEADERS = ['Content-Length', 'Content-Disposition', 'ETag', 'Last-Modified', 'Accept-Ranges'];

function sendError(reply: FastifyReply, err: unknown): FastifyReply {
  const api = err instanceof ApiError ? err : new ApiError(500, 'internal_error', 'Internal error');
  if (api.statusCode >= 500) reply.log.error({ err }, 'files: download failed');
  for (const name of FILE_HEADERS) reply.removeHeader(name);
  // 416 keeps its `Content-Range: bytes */size`; any other error has no range
  if (api.statusCode !== 416) reply.removeHeader('Content-Range');
  return reply.code(api.statusCode).type('application/json; charset=utf-8').send(errorBody(api.code, api.message));
}

/** Opens + fstats the file under the drive gate; a handle opened after the caller gave up is closed. */
async function openFile(
  path: string,
  fs: DownloadFs,
  gate: DriveGate,
  timeoutMs: number | undefined,
): Promise<{ fh: DownloadHandle; st: FileStatLike }> {
  let op: Promise<{ fh: DownloadHandle; st: FileStatLike }> | undefined;
  const task = () =>
    (op = (async () => {
      const fh = await fs.open(path);
      try {
        return { fh, st: await fh.stat() };
      } catch (err) {
        await fh.close().catch(noop);
        throw err;
      }
    })());
  try {
    return await gate.run(path, task, timeoutMs ?? {});
  } catch (err) {
    // The gate stopped waiting (drive not responding) — close the handle if the open still succeeds.
    void op?.then(({ fh }) => fh.close().catch(noop), noop);
    throw err;
  }
}

/**
 * `source` piped through a pass-through that is destroyed (with the source, which closes the file
 * through autoClose) when no chunk passes for `ms` — whether the reader or the file stopped moving.
 * `ready` settles once the first chunk has passed (or the source ended): it rejects when the file
 * fails or yields nothing within `ms`, so the caller can still answer with an API error instead of
 * a response whose file headers are already out.
 */
function withIdleTimeout(source: Readable, ms: number, path: string): { out: Readable; ready: Promise<void> } {
  let moved = false;
  let timer: NodeJS.Timeout | undefined;
  let settle: (err?: unknown) => void = noop;
  const ready = new Promise<void>((resolve, reject) => {
    settle = (err) => {
      settle = noop;
      if (err === undefined) resolve();
      else reject(err);
    };
  });
  const out = new Transform({
    transform(chunk, _enc, cb) {
      moved = true;
      timer?.refresh();
      settle();
      cb(null, chunk);
    },
    flush(cb) {
      settle();
      cb();
    },
    destroy(err, cb) {
      clearTimeout(timer);
      settle(err ?? new ApiError(500, 'internal_error', 'Internal error'));
      cb(err);
    },
  });
  timer = setTimeout(() => {
    out.destroy(
      moved
        ? new ApiError(408, 'download_stalled', `No data moved for ${Math.round(ms / 1000)} s; the download was stopped`)
        : notResponding(driveOf(path)),
    );
  }, ms);
  timer.unref();
  out.once('end', () => clearTimeout(timer));
  // errors end up on `out` (Fastify handles them once it has the stream); the callback only keeps
  // them from being unhandled
  pipeline(source, out, noop);
  return { out, ready };
}

/** A read that failed before the first byte → API error (EIO etc. → fsError mapping). */
function readError(err: unknown, path: string): ApiError {
  return err instanceof ApiError ? err : fsError(err, path);
}

function openError(err: unknown, path: string): ApiError {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EISDIR') return new ApiError(400, 'not_a_file', `Not a file: ${path}`);
  return fsError(err, path);
}

/**
 * Sends the file at `rawPath` on `reply`, honouring Range / conditional headers of `reply.request`.
 * The path is validated (absolute Windows path, see paths.ts) — invalid → 400 invalid_path.
 * Always resolves with the reply; never throws.
 */
export async function sendFileWithRange(
  reply: FastifyReply,
  rawPath: string,
  opts: SendFileOptions = {},
): Promise<FastifyReply> {
  let path: string;
  try {
    path = validateWindowsPath(rawPath);
  } catch (err) {
    return sendError(reply, err);
  }

  let fh: DownloadHandle;
  let st: FileStatLike;
  try {
    ({ fh, st } = await openFile(path, opts.fs ?? nodeDownloadFs, opts.gate ?? defaultGate(), opts.openTimeoutMs));
  } catch (err) {
    return sendError(reply, openError(err, path));
  }

  let streaming = false;
  try {
    if (!st.isFile()) {
      throw st.isDirectory()
        ? new ApiError(400, 'not_a_file', `Not a file: ${path}`)
        : new ApiError(400, 'not_a_file', `Not a regular file: ${path}`);
    }

    const size = st.size;
    const version: FileVersion = { size, mtimeMs: st.mtimeMs };
    const contentType = opts.contentType ?? contentTypeFor(opts.filename ?? path);
    const disposition: DispositionType =
      opts.disposition === 'inline' && !isActiveContent(contentType) ? 'inline' : 'attachment';

    reply.header('Accept-Ranges', 'bytes');
    reply.header('ETag', etagFor(version));
    reply.header('Last-Modified', lastModifiedFor(version));
    reply.header('Cache-Control', opts.cacheControl ?? 'private, no-cache');
    reply.header('X-Content-Type-Options', 'nosniff');

    const method = reply.request.method;
    if (method === 'GET' || method === 'HEAD') {
      const inm = header(reply, 'if-none-match');
      const notModified =
        inm !== undefined ? ifNoneMatchMatches(inm, version) : notModifiedSince(header(reply, 'if-modified-since'), version);
      if (notModified) return reply.code(304).send();
    }

    const range = ifRangeMatches(header(reply, 'if-range'), version)
      ? parseRange(header(reply, 'range'), size)
      : ({ kind: 'full' } as const);

    if (range.kind === 'unsatisfiable') {
      reply.header('Content-Range', `bytes */${size}`);
      throw new ApiError(416, 'range_not_satisfiable', `Requested range is outside the file (${size} bytes)`);
    }

    reply.header('Content-Type', contentType);
    reply.header('Content-Disposition', contentDisposition(opts.filename ?? baseName(path), disposition));
    // The file can only be run as an isolated document if something renders it.
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");

    let start = 0;
    let end = size - 1;
    if (range.kind === 'partial') {
      ({ start, end } = range);
      reply.code(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${size}`);
    } else {
      reply.code(200);
    }
    const length = size === 0 ? 0 : end - start + 1;
    reply.header('Content-Length', String(length));

    // HEAD: an empty stream keeps our Content-Length (Fastify's generated HEAD routes reset it to 0
    // for an empty payload, and would read a real stream to the end just to discard it).
    if (method === 'HEAD') return reply.send(Readable.from([]));
    if (length === 0) return reply.send(Buffer.alloc(0));

    const stream = fh.createReadStream({ start, end, autoClose: true });
    // From here the stream owns the handle (autoClose). Not awaiting fh.close() also matters: a read
    // hung on a dead drive would make FileHandle.close() wait for it forever.
    streaming = true;
    const { out, ready } = withIdleTimeout(stream, opts.idleTimeoutMs ?? DEFAULT_DOWNLOAD_IDLE_MS, path);
    try {
      // Headers go out with the first byte; until then a failure is still a proper API error.
      await ready;
    } catch (err) {
      out.destroy();
      return sendError(reply, readError(err, path));
    }
    return reply.send(out);
  } catch (err) {
    return sendError(reply, err);
  } finally {
    if (!streaming) await fh.close().catch(noop);
  }
}
