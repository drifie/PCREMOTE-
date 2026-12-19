import type { FastifyError, FastifyInstance } from 'fastify';

/** An error the API turns into `{ error: { code, message } }` with the given HTTP status. */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface ErrorBody {
  error: { code: string; message: string };
}

export function errorBody(code: string, message: string): ErrorBody {
  return { error: { code, message } };
}

/** Fastify's own 4xx error codes → our snake_case codes. */
const FASTIFY_CODES: Record<string, string> = {
  FST_ERR_CTP_EMPTY_JSON_BODY: 'invalid_request',
  FST_ERR_CTP_INVALID_JSON_BODY: 'invalid_json',
  FST_ERR_CTP_BODY_TOO_LARGE: 'payload_too_large',
  FST_ERR_CTP_INVALID_MEDIA_TYPE: 'unsupported_media_type',
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: 'invalid_request',
};

/**
 * Error handler for the settings scope: ApiError → its status/code, schema validation → 400,
 * other client errors keep their status, everything else → 500 without leaking internals.
 */
export function installErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | ApiError, request, reply) => {
    if (err instanceof ApiError) {
      if (err.statusCode >= 500) request.log.error({ err }, 'settings: request failed');
      return reply.status(err.statusCode).send(errorBody(err.code, err.message));
    }
    if ((err as FastifyError).validation) {
      return reply.status(400).send(errorBody('invalid_request', err.message));
    }
    const status = typeof err.statusCode === 'number' ? err.statusCode : 500;
    if (status >= 400 && status < 500) {
      const code = FASTIFY_CODES[(err as FastifyError).code ?? ''] ?? 'invalid_request';
      return reply.status(status).send(errorBody(code, err.message));
    }
    request.log.error({ err }, 'settings: request failed');
    return reply.status(500).send(errorBody('internal_error', 'Internal error'));
  });
}
