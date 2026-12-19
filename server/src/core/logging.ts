import type { FastifyServerOptions } from 'fastify';

/** Hides `?token=` (and any `access_token`) values so a WebSocket URL never leaks a device token into logs. */
export function redactUrl(url: string): string {
  return url.replace(/([?&](?:access_)?token=)[^&#]*/gi, '$1[redacted]');
}

interface LoggableRequest {
  method?: string;
  url?: string;
  ip?: string;
}

/** Fastify logger options for the real server: request URLs are redacted, auth headers never logged. */
export function serverLoggerOptions(level: string = process.env.PCR_LOG_LEVEL ?? 'info'): FastifyServerOptions['logger'] {
  return {
    level,
    redact: { paths: ['req.headers.authorization', 'headers.authorization'], censor: '[redacted]' },
    serializers: {
      req(req: LoggableRequest) {
        return { method: req.method, url: redactUrl(req.url ?? ''), remoteAddress: req.ip };
      },
    },
  };
}
