import type { FastifyError, FastifyInstance } from 'fastify';

/** An error the API turns into `{ error: { code, message } }` with the given HTTP status. */
export class MediaError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'MediaError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function errorBody(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

/** Code of files' DriveGate "drive is not responding" error (ApiError 503). */
export const DRIVE_NOT_RESPONDING = 'drive_not_responding';

/** True for the DriveGate's "drive not responding" error (files' ApiError) or our own copy of it. */
export function isDriveNotResponding(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === DRIVE_NOT_RESPONDING;
}

export const notFound = (message = 'Media item not found') => new MediaError(404, 'not_found', message);

/**
 * Error handler for the media scope: MediaError → its status/code, schema validation → 400,
 * other client errors keep their status, everything else → 500 without leaking internals.
 */
export function installErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | MediaError, request, reply) => {
    if (err instanceof MediaError) {
      if (err.statusCode >= 500) request.log.warn({ code: err.code, msg: err.message }, 'media: request failed');
      return reply.status(err.statusCode).send(errorBody(err.code, err.message));
    }
    if ((err as FastifyError).validation) {
      return reply.status(400).send(errorBody('invalid_request', err.message));
    }
    const status = typeof err.statusCode === 'number' ? err.statusCode : 500;
    if (status >= 400 && status < 500) {
      return reply.status(status).send(errorBody('invalid_request', err.message));
    }
    request.log.error({ err }, 'media: request failed');
    return reply.status(500).send(errorBody('internal_error', 'Internal error'));
  });
}
