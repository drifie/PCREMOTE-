import type { FastifyError, FastifyInstance } from 'fastify';

/** The error shape every API response uses: `{ "error": { "code": "not_found", "message": "..." } }`. */
export interface ErrorBody {
  error: { code: string; message: string };
}

export function errorBody(code: string, message: string): ErrorBody {
  return { error: { code, message } };
}

/**
 * Throw this from any route to get a clean API error response.
 * `code` must be snake_case, e.g. `new ApiError(404, 'not_found', 'Session not found')`.
 */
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

const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  406: 'not_acceptable',
  408: 'request_timeout',
  409: 'conflict',
  410: 'gone',
  411: 'length_required',
  413: 'payload_too_large',
  414: 'uri_too_long',
  415: 'unsupported_media_type',
  416: 'range_not_satisfiable',
  422: 'unprocessable_entity',
  429: 'too_many_requests',
};

const SNAKE_CASE = /^[a-z][a-z0-9_]*$/;

/** Removes the query string so tokens in `?token=` never end up in messages or logs. */
export function pathOnly(url: string): string {
  const i = url.search(/[?#]/);
  return i < 0 ? url : url.slice(0, i);
}

/**
 * Root error + 404 handlers. Child scopes (section modules) inherit them.
 * 4xx keep their message; 5xx are logged and answered with a generic message (no stack traces, no internals).
 */
export function installErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError, request, reply) => {
    if (err instanceof ApiError) {
      if (err.statusCode >= 500) request.log.error({ err }, 'request failed');
      return reply.code(err.statusCode).send(errorBody(err.code, err.message));
    }
    if (err.validation) {
      return reply.code(400).send(errorBody('invalid_request', err.message));
    }
    const status = typeof err.statusCode === 'number' ? err.statusCode : 500;
    if (status >= 400 && status < 500) {
      const code =
        typeof err.code === 'string' && SNAKE_CASE.test(err.code) ? err.code : (CODE_BY_STATUS[status] ?? 'bad_request');
      return reply.code(status).send(errorBody(code, err.message || 'Bad request'));
    }
    request.log.error({ err }, 'request failed');
    return reply.code(500).send(errorBody('internal_error', 'Internal server error'));
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send(errorBody('not_found', `Route ${request.method} ${pathOnly(request.url)} not found`));
  });
}
