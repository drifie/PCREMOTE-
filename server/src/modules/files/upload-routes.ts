import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { EventBus } from '../../shared/bus.ts';
import { ApiError, errorBody } from './errors.ts';
import { MAX_PATH_LENGTH } from './paths.ts';
import { isUploadStalled, UPLOAD_STALLED, type ConflictMode, type UploadedFile, type Uploader } from './upload.ts';

export interface UploadLimits {
  /** Files in one request (default 100). */
  maxFiles: number;
  /**
   * After an error, a request body up to this size (Content-Length) is read to the end and thrown
   * away so the connection can be reused; anything bigger (or of unknown size) closes the connection
   * instead of making the phone send the rest of a multi-GB file for nothing (default 1 MiB).
   */
  drainLimitBytes?: number;
}

export const DEFAULT_MAX_FILES = 100;
export const DEFAULT_DRAIN_LIMIT_BYTES = 1024 * 1024;

const uploadSchema = {
  querystring: {
    type: 'object',
    required: ['dir'],
    additionalProperties: false,
    properties: {
      dir: { type: 'string', minLength: 1, maxLength: MAX_PATH_LENGTH },
      conflict: { type: 'string', enum: ['rename', 'overwrite', 'fail'], default: 'rename' },
    },
  },
} as const;

interface UploadQuery {
  dir: string;
  conflict?: ConflictMode;
}

/** Messages @fastify/busboy uses for a broken multipart body (it sets no error code). */
const BUSBOY_ERRORS =
  /^(Unexpected end of multipart data|.{0,40} terminated early due to unexpected end of multipart data|Multipart: Boundary not found|Boundary required|Unsupported Content-Type\.|The needle cannot)/;

/** @fastify/multipart / busboy errors → API errors. */
function multipartError(err: unknown, maxFileBytes: number, maxFiles: number): ApiError | null {
  if (err instanceof ApiError) return err;
  const e = err as { code?: string; message?: string } | undefined;
  switch (e?.code) {
    case 'FST_REQ_FILE_TOO_LARGE':
      return new ApiError(413, 'file_too_large', `File is larger than the ${maxFileBytes}-byte limit`);
    case 'FST_FILES_LIMIT':
      return new ApiError(413, 'too_many_files', `At most ${maxFiles} files per upload`);
    case 'FST_PARTS_LIMIT':
    case 'FST_FIELDS_LIMIT':
      return new ApiError(413, 'too_many_parts', 'Too many form fields in the upload');
    case 'FST_MP_PREMATURE_CLOSE':
      return new ApiError(400, 'upload_aborted', 'The upload was interrupted');
    case 'FST_PROTO_VIOLATION':
    case 'FST_INVALID_JSON_FIELD_ERROR':
      return new ApiError(400, 'invalid_multipart', 'Invalid multipart form');
    default:
      break;
  }
  // busboy parse errors have no code; match its exact messages so real bugs still surface as 500
  if (e && e.code === undefined && typeof e.message === 'string' && BUSBOY_ERRORS.test(e.message)) {
    return new ApiError(400, 'invalid_multipart', 'Invalid multipart form');
  }
  return null;
}

/** How long a closing upload connection keeps reading (and discarding) after the error reply. */
const LINGER_MS = 2_000;

/**
 * Stops parsing the request after an error. A small body is read to the end and discarded (the
 * connection stays usable). A large / unknown-size one, or a stalled upload, gets `Connection: close`
 * so the phone stops sending; once the reply is out the connection is half-closed (FIN), whatever
 * still arrives is discarded for LINGER_MS, then it is destroyed. Destroying at once while upload
 * bytes are still unread would make the OS answer with a TCP reset, which can cost the phone the
 * error reply it was just sent ("lingering close", as nginx / Apache do it).
 */
function stopReading(request: FastifyRequest, reply: FastifyReply, forceClose: boolean, drainLimit: number): void {
  const raw = request.raw;
  raw.unpipe();
  if (raw.readableEnded) return;
  const length = contentLength(request);
  if (!forceClose && length !== undefined && length <= drainLimit) {
    raw.resume();
    return;
  }
  reply.header('Connection', 'close');
  // Node ends a "Connection: close" response with socket.destroySoon() (FIN, then destroy as soon as
  // it is flushed): for this socket, only half-close — the linger timer below destroys it.
  const socket = raw.socket as (typeof raw.socket & { destroySoon?: () => void }) | null;
  if (socket && typeof socket.destroySoon === 'function') {
    socket.destroySoon = () => {
      if (socket.writable) socket.end();
    };
  }
  reply.raw.once('finish', () => {
    if (raw.readableEnded) return;
    raw.resume();
    const timer = setTimeout(() => raw.destroy(), LINGER_MS);
    timer.unref();
    raw.once('close', () => clearTimeout(timer));
  });
}

/**
 * Waits for `next` (the next multipart part) but gives up with 408 upload_stalled when the phone
 * sends nothing for `ms` meanwhile — every incoming chunk restarts the timer. Inside a file part
 * Uploader.save() watches the sender; this covers the time between parts: before the first one,
 * between two files, and before the closing boundary. The request itself is not destroyed (that
 * would destroy the socket and lose the reply): the route answers 408 and stopReading() closes the
 * connection. The abandoned `next` settles when the request goes away; it is already handled here.
 */
function waitForPart<T>(request: FastifyRequest, next: Promise<T>, ms: number): Promise<T> {
  const raw = request.raw;
  return new Promise<T>((resolve, reject) => {
    const onData = () => timer.refresh();
    const done = () => {
      clearTimeout(timer);
      raw.off('data', onData);
    };
    const timer = setTimeout(() => {
      done();
      reject(new ApiError(408, UPLOAD_STALLED, `No data received for ${Math.round(ms / 1000)} s; the upload was stopped`));
    }, ms);
    timer.unref();
    raw.on('data', onData);
    next.then(
      (v) => {
        done();
        resolve(v);
      },
      (err: unknown) => {
        done();
        reject(err);
      },
    );
  });
}

function contentLength(request: FastifyRequest): number | undefined {
  const v = request.headers['content-length'];
  const n = typeof v === 'string' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Registers @fastify/multipart in this scope (only if nobody above us did) and
 *   POST /upload?dir&conflict=rename|overwrite|fail   multipart/form-data, one or more file parts
 *     → 200 { dir, items: UploadedFile[] }; publishes "files.uploaded" for every saved file.
 * Files are saved one after another. If one fails, the error is returned and the files already
 * saved stay; they are listed in `saved` next to `error`.
 */
export async function registerUploadRoutes(
  app: FastifyInstance,
  uploader: Uploader,
  bus: EventBus,
  limits: UploadLimits = { maxFiles: DEFAULT_MAX_FILES },
): Promise<void> {
  if (!app.hasContentTypeParser('multipart/form-data')) {
    await app.register(multipart, { limits: { fileSize: uploader.maxFileBytes, files: limits.maxFiles } });
  }
  const maxFileBytes = uploader.maxFileBytes;
  const { maxFiles } = limits;
  const drainLimit = limits.drainLimitBytes ?? DEFAULT_DRAIN_LIMIT_BYTES;

  app.post<{ Querystring: UploadQuery }>('/upload', { schema: uploadSchema }, async (request, reply) => {
    const conflict = request.query.conflict ?? 'rename';
    if (!request.isMultipart()) {
      throw new ApiError(415, 'unsupported_media_type', 'Send the files as multipart/form-data');
    }

    const saved: UploadedFile[] = [];
    try {
      const dir = await uploader.prepareDir(request.query.dir);
      await uploader.checkSpace(dir, contentLength(request));

      const files = request.files({
        limits: { fileSize: maxFileBytes, files: maxFiles, fields: 20, fieldSize: 64 * 1024, parts: maxFiles + 20 },
        throwFileSizeLimit: true,
      });
      const parts = files[Symbol.asyncIterator]();
      try {
        for (;;) {
          const next = await waitForPart(request, parts.next(), uploader.idleTimeoutMs);
          if (next.done) break;
          const part = next.value;
          const item = await uploader.save({
            dir,
            filename: part.filename,
            stream: part.file,
            conflict,
            truncated: () => part.file.truncated,
          });
          saved.push(item);
          bus.publish('files.uploaded', { dir, ...item });
        }
      } catch (err) {
        // what for-await would do on an early exit (it settles after a pending next(), if any)
        void parts.return?.(undefined)?.catch(() => undefined);
        throw err;
      }
      if (saved.length === 0) throw new ApiError(400, 'no_file', 'The upload contained no file');
      return { dir, items: saved };
    } catch (err) {
      stopReading(request, reply, isUploadStalled(err), drainLimit);
      const api = multipartError(err, maxFileBytes, maxFiles);
      if (!api) throw err; // unexpected → the section's error handler (500, logged)
      if (api.statusCode >= 500) request.log.error({ err }, 'files: upload failed');
      const body = saved.length > 0 ? { ...errorBody(api.code, api.message), saved } : errorBody(api.code, api.message);
      return reply.code(api.statusCode).send(body);
    }
  });
}
