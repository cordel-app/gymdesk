/**
 * #4126 — what a payment attempt records when the provider *call* failed: the adapter threw
 * (an HTTP error answered by the provider, a network failure, a timeout) instead of returning
 * an answer. Pure: no I/O, no logger.
 *
 * Two of its answers are the rule rather than the implementation:
 *
 * - **A thrown call is never a decline.** The provider may have processed the charge and lost
 *   the response, so the attempt keeps its internal `pending` status and **no** provider status
 *   (#3289: `provider_status` is only ever what the provider returned). This module only says
 *   what to write in `failure_code` / `failure_message` for staff to diagnose it.
 * - **Nothing secret is written.** The message is the error's own text with the values the
 *   caller passed to the provider (the payment token, the sequence id) and any card-number-like
 *   digit run redacted, whitespace collapsed and the result truncated to the column's 500.
 *
 * #4140 adds the one provider status such an attempt may carry: when the provider answered the
 * call with an explicit HTTP error whose body names an error status (`BadRequestError`), that
 * word is the provider's own and is stored in `provider_status` (it normalizes to `error`). A
 * timeout, a connection failure or an error body naming no status still stores none.
 */
import { isProviderErrorStatus } from './providerPaymentStatus';

/**
 * What a provider adapter throws for an HTTP error response. The message keeps the adapters'
 * `<Provider> API error <status>: <body>` text, which `describeProviderCallError()` reads.
 */
export class ProviderHttpError extends Error {
  readonly httpStatus: number;
  /** The error status the response body named (`BadRequestError`), else null. Never invented. */
  readonly providerStatus: string | null;

  constructor(provider: string, httpStatus: number, body: string) {
    super(`${provider} API error ${httpStatus}: ${body}`);
    this.name = 'ProviderHttpError';
    this.httpStatus = httpStatus;
    this.providerStatus = errorStatusOfBody(body);
  }
}

/** The `status` field of a JSON error body, when it is an error status; else null. */
export function errorStatusOfBody(body: string): string | null {
  try {
    const parsed: unknown = JSON.parse(body);
    const status = parsed && typeof parsed === 'object' ? (parsed as { status?: unknown }).status : null;
    return typeof status === 'string' && isProviderErrorStatus(status) ? status.trim() : null;
  } catch {
    return null;
  }
}

/** The provider's error status carried by a thrown provider call, else null. */
export function providerErrorStatusOf(err: unknown): string | null {
  return err instanceof ProviderHttpError ? err.providerStatus : null;
}

export const PROVIDER_CALL_FAILURE_MESSAGE_MAX = 500;

/** Failure code for a provider HTTP error answered with `status`. */
export function providerHttpFailureCode(status: number): string {
  return `provider_http_${status}`;
}

/** Failure code for a call that produced no HTTP answer at all (network, timeout, abort). */
export const PROVIDER_UNREACHABLE_CODE = 'provider_unreachable';

export interface ProviderCallFailure {
  code: string;
  message: string;
  /** #4140: the provider's own error status, only when it answered with one. */
  providerStatus: string | null;
}

const REDACTED = '[redacted]';

/** A run of 12–19 digits, optionally grouped by spaces or dashes: what a card number looks like. */
const PAN_LIKE = /\b(?:\d[ -]?){11,18}\d\b/g;

/** Replaces every occurrence of each secret and the card-number-like runs. */
export function redactSecrets(text: string, secrets: ReadonlyArray<string | null | undefined> = []): string {
  let out = text;
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 4) out = out.split(s).join(REDACTED);
  }
  return out.replace(PAN_LIKE, REDACTED);
}

/** `redactSecrets()`, then whitespace collapsed and the result trimmed to the column. */
export function sanitizeProviderMessage(text: string, secrets: ReadonlyArray<string | null | undefined> = []): string {
  const out = redactSecrets(text, secrets).replace(/\s+/g, ' ').trim();
  return out.length > PROVIDER_CALL_FAILURE_MESSAGE_MAX ? out.slice(0, PROVIDER_CALL_FAILURE_MESSAGE_MAX) : out;
}

/**
 * The `failure_code` / `failure_message` pair for an error thrown by a provider call. The HTTP
 * status is read from the adapters' own error text (`<Provider> API error <status>: <body>`), and
 * a call with no such status is `provider_unreachable`.
 */
export function describeProviderCallError(
  err: unknown, secrets: ReadonlyArray<string | null | undefined> = [],
): ProviderCallFailure {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const http = /\bAPI error (\d{3})\b/.exec(raw);
  const code = http ? providerHttpFailureCode(Number(http[1])) : PROVIDER_UNREACHABLE_CODE;
  const message = sanitizeProviderMessage(raw, secrets) || 'Payment provider call failed';
  return { code, message, providerStatus: providerErrorStatusOf(err) };
}
