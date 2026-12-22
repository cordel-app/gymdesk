/**
 * #4694 — the **response code and message** a payment provider attaches to its answer about a
 * payment, whatever the outcome (MONEI's `statusCode` / `statusMessage`: `E202` / "Transacción
 * rechazada por el banco emisor" on a rejection, and equally present on an approval).
 *
 * They are stored on the transaction in `payment_requests.failure_code` / `failure_message`. The
 * column names predate this (#640, when only a rejection was kept) and no longer mean "failed":
 * the outcome of a transaction is its `status`, never the presence of a code. The API serves them
 * as `response_code` / `response_message`.
 *
 * The two values are independent: a missing one is `null`, never filled from the other or from
 * the provider status.
 *
 * Pure: no database, no provider SDK.
 */

/** `payment_requests.failure_code` is VARCHAR(64), `failure_message` VARCHAR(500). */
const CODE_MAX = 64;
const MESSAGE_MAX = 500;

export interface ProviderResponse {
  code: string | null;
  message: string | null;
}

function clean(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  return value === '' ? null : value.slice(0, max);
}

/**
 * The pair to store for a provider answer. `responseCode` / `responseMessage` are what the
 * provider said on any outcome; an answer that only carries the error pair is read through it.
 */
export function providerResponseOf(answer: {
  responseCode?: string | null;
  responseMessage?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}): ProviderResponse {
  return {
    code: clean(answer.responseCode ?? answer.errorCode, CODE_MAX),
    message: clean(answer.responseMessage ?? answer.errorMessage, MESSAGE_MAX),
  };
}
