import { randomUUID } from 'node:crypto';
import pinoHttp, { type Options } from 'pino-http';
import { logger } from '../lib/logger';

/**
 * The address without the bearer tokens some routes carry in it (`/payment-page/token/:token`,
 * `/me/devices/:token`, `?token=`). `LOG_REDACT_PATHS` covers the parsed `params` and `query`; the raw
 * address holds the same value again.
 */
export function maskUrlTokens(url: unknown): unknown {
  if (typeof url !== 'string') return url;
  return url
    .replace(/(\/(?:payment-page\/token|me\/devices)\/)[^/?#]+/gi, '$1[Redacted]')
    .replace(/([?&]token=)[^&#]*/gi, '$1[Redacted]');
}

export const requestLoggerOptions: Options = {
  // #4865: shown to staff to find the log line, so it is unique across restarts. pino-http's own is a counter.
  genReqId: () => randomUUID(),
  // Receives what pino's own request serializer already built.
  serializers: {
    req: (req) => {
      req.url = maskUrlTokens(req.url);
      return req;
    },
  },
};

export const requestLogger = pinoHttp({ ...requestLoggerOptions, logger });
