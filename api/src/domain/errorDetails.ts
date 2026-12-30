/**
 * #4865 — the original error of a failed operation, in a form that can be logged: its type, message,
 * stack, the driver's and the provider's structured fields, and its `cause` chain. Pure.
 *
 * The fields are an allow-list, never a copy of the error's own properties: an SDK or body-parser
 * error can carry a request body, a header or a token. Every text is redacted
 * (`redactSensitiveText()`): secrets the caller names, card-number-like digits, email addresses,
 * bearer tokens and the credential fields of a JSON body quoted in the message.
 */
import { redactSecrets } from './providerCallError';

const REDACTED = '[redacted]';
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER = /\bBearer\s+[^\s"',]+/gi;
/** `"paymentToken":"…"`: a credential field of a JSON body quoted in a message. */
const CREDENTIAL_FIELD = /("[^"\\]*(?:token|secret|password|authorization|api_?key|sequence|iban|cvc|cvv)[^"\\]*"\s*:\s*)(?:"(?:[^"\\]|\\.)*"?|[^\s,}\]]+)/gi;

export function redactSensitiveText(text: string, secrets: ReadonlyArray<string | null | undefined> = []): string {
  return redactSecrets(text, secrets)
    .replace(CREDENTIAL_FIELD, `$1"${REDACTED}"`)
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(EMAIL, REDACTED);
}

export interface ErrorDetails {
  type: string;
  message: string;
  stack?: string;
  cause?: ErrorDetails;
  [field: string]: unknown;
}

/** mysql2 (`sql` is the prepared statement, its values are never part of it), Node and `ProviderHttpError`. */
const STRUCTURED_FIELDS = ['code', 'errno', 'sqlState', 'sqlMessage', 'sql', 'syscall', 'kind', 'status', 'httpStatus', 'providerStatus'] as const;
const MAX_CAUSES = 5;

export function describeError(
  err: unknown, secrets: ReadonlyArray<string | null | undefined> = [], depth = 0,
): ErrorDetails {
  if (err === null || typeof err !== 'object') return { type: typeof err, message: redactSensitiveText(String(err), secrets) };
  const e = err as Record<string, unknown>;
  const out: ErrorDetails = {
    type: typeof e.name === 'string' && e.name !== 'Error' ? e.name : err.constructor?.name ?? 'Object',
    message: redactSensitiveText(typeof e.message === 'string' ? e.message : 'A value that is not an Error was thrown', secrets),
  };
  if (typeof e.stack === 'string') out.stack = redactSensitiveText(e.stack, secrets);
  for (const field of STRUCTURED_FIELDS) {
    const value = e[field];
    if (typeof value === 'string') out[field] = redactSensitiveText(value, secrets);
    else if (typeof value === 'number') out[field] = value;
  }
  if (e.cause != null && depth < MAX_CAUSES) out.cause = describeError(e.cause, secrets, depth + 1);
  return out;
}
