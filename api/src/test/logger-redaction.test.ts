// #599: the website registration key travels in `x-api-key`. It is a bearer
// secret, so the request logger must never write it out. Unit test — no DB.

import { describe, expect, it } from 'vitest';
import pino from 'pino';
import express from 'express';
import pinoHttp from 'pino-http';
import supertest from 'supertest';
import { LOG_REDACT_PATHS } from '../lib/logger';
import { requestLoggerOptions } from '../middleware/requestLogger';

describe('logger redaction', () => {
  it('redacts x-api-key and authorization headers, keeps the rest', () => {
    const lines: string[] = [];
    const log = pino({ redact: LOG_REDACT_PATHS }, { write: (line: string) => { lines.push(line); } });

    log.info({ req: { headers: { 'x-api-key': 'gdk_secret-value', authorization: 'Bearer abc', host: 'api' } } }, 'request');

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('gdk_secret-value');
    expect(lines[0]).not.toContain('Bearer abc');
    expect(JSON.parse(lines[0]).req.headers.host).toBe('api');
  });
});

describe('the request log line', () => {
  /** One request through the real middleware options; everything it wrote, as text and as the last entry. */
  async function logged(path: string, headers: Record<string, string> = {}) {
    const lines: string[] = [];
    const log = pino({ redact: LOG_REDACT_PATHS }, { write: (line: string) => { lines.push(line); } });
    const app = express();
    app.use(pinoHttp({ ...requestLoggerOptions, logger: log }));
    const answer = (req: express.Request, res: express.Response) => {
      req.log.info('inside the handler');
      res.cookie('session', 'set-cookie-value').json({});
    };
    app.get('/payment-page/token/:token', answer);
    app.delete('/me/devices/:token', answer);
    app.use(answer);
    await (path.startsWith('/me/devices') ? supertest(app).delete(path) : supertest(app).get(path)).set(headers);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    return { text: lines.join('\n'), last: JSON.parse(lines[lines.length - 1]) };
  }

  it('never holds the internal jobs secret, a cookie or a signature', async () => {
    const { text, last } = await logged('/billing/run?dry=1', {
      'X-Internal-Secret': 'jobs-secret-value', Cookie: '__session=clerk-session-value',
      'x-gym-id': 'gym-1', 'monei-signature': 't=1,v1=signature-value',
    });
    for (const secret of ['jobs-secret-value', 'clerk-session-value', 'signature-value', 'set-cookie-value']) {
      expect(text).not.toContain(secret);
    }
    expect(last.req.headers['x-gym-id']).toBe('gym-1');
    expect(last.req.url).toBe('/billing/run?dry=1');
    expect(last.res.statusCode).toBe(200);
  });

  it.each([
    ['/payment-page/token/page-token-value', '/payment-page/token/[Redacted]'],
    ['/payment-page/token/page-token-value?lang=ca', '/payment-page/token/[Redacted]?lang=ca'],
    ['/me/devices/page-token-value', '/me/devices/[Redacted]'],
    ['/checkout?lang=ca&token=page-token-value&x=1', '/checkout?lang=ca&token=[Redacted]&x=1'],
  ])('masks the token in the address %s', async (path, shown) => {
    const { text, last } = await logged(path);
    expect(text).not.toContain('page-token-value');
    expect(last.req.url).toBe(shown);
  });
});
