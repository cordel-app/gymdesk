/**
 * #966: what the API tells a client about a failure that reached the global
 * error handler.
 *
 * The handler used to answer `err.message` verbatim with a 500, so a driver
 * error reached the browser as a toast reading
 * `Unknown column 'b.result_type' in 'field list'` — a database implementation
 * detail, and one that names a column and a table alias to anyone who can
 * provoke it. The rule here is the smallest one that fixes that without
 * swallowing the messages routes write on purpose:
 *
 * - an error carrying an explicit HTTP `status` (`Object.assign(new Error(m),
 *   { status: 400 })`, body-parser's own 400/413) is a **deliberate** answer and
 *   keeps its message;
 * - anything else — a mysql2 error, a storage SDK error, a TypeError — is an
 *   unexpected failure, so the client gets a 500 and a generic sentence while
 *   the real error is logged server-side.
 *
 * Pure on purpose: the handler in `app.ts` is the one caller, and these two
 * decisions are unit-testable without an Express app or a database.
 */

import { ProviderHttpError } from './providerCallError';

export const INTERNAL_ERROR_MESSAGE = 'Internal server error';

/**
 * #4341: a payment provider that answered a call with an HTTP error is a
 * provider failure, not an internal one, so it is answered `502` with this
 * sentence, `code: 'provider_error'` and the provider's own error status word
 * (`BadRequestError`, else null). The provider's body — which can name an
 * account id or echo a token — stays in the server log, never in the response.
 */
export const PROVIDER_ERROR_MESSAGE = 'The payment provider refused the request';
export const PROVIDER_ERROR_CODE = 'provider_error';
export const PROVIDER_ERROR_HTTP_STATUS = 502;

export interface HttpErrorBody {
  error: string;
  code?: string;
  provider_status?: string | null;
}

/** True when the thrower named an HTTP status, i.e. the error is an answer. */
function hasDeliberateStatus(err: any): boolean {
  const status = err?.status;
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599;
}

/** The status to answer with: the thrower's, or 500. */
export function httpErrorStatus(err: any): number {
  if (!hasDeliberateStatus(err) && err instanceof ProviderHttpError) return PROVIDER_ERROR_HTTP_STATUS;
  return hasDeliberateStatus(err) ? (err.status as number) : 500;
}

/**
 * The message to answer with: the thrower's when they named a status, and the
 * generic sentence otherwise — never a driver or SDK message.
 */
export function publicErrorMessage(err: any): string {
  if (!hasDeliberateStatus(err)) return INTERNAL_ERROR_MESSAGE;
  const message = typeof err?.message === 'string' ? err.message.trim() : '';
  return message === '' ? INTERNAL_ERROR_MESSAGE : message;
}

/**
 * The whole JSON body the global handler answers with. A deliberate status
 * still wins over the provider shape, so a route that chose an answer keeps it.
 */
export function httpErrorBody(err: any): HttpErrorBody {
  if (!hasDeliberateStatus(err) && err instanceof ProviderHttpError) {
    return { error: PROVIDER_ERROR_MESSAGE, code: PROVIDER_ERROR_CODE, provider_status: err.providerStatus };
  }
  return { error: publicErrorMessage(err) };
}
