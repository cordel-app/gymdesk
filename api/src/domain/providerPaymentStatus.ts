/**
 * #1325 PR 2a — the provider's own payment status, kept verbatim.
 *
 * The internal four-value `payment_requests.status` (`pending`/`completed`/
 * `failed`/`expired`) collapses distinct provider outcomes: a transaction that
 * is `PENDING_PROCESSING` or `AUTHORIZED` is not a failure and not a success,
 * and a `REFUNDED` one is money received and then returned. The decisions on the
 * ticket ask that the original status be stored and handled explicitly, so the
 * new `payment_requests.provider_status` column carries it with **no CHECK** (an
 * unknown value must be storable) and this module is the one place that says
 * what each value means. A value this module does not know is `unknown`: it is
 * preserved, treated as unresolved, and never defaulted to FAILED.
 *
 * Pure: no database, no provider SDK.
 */

export const KNOWN_PROVIDER_STATUSES = [
  'SUCCEEDED', 'PAID_OUT', 'AUTHORIZED', 'PENDING', 'PENDING_PROCESSING',
  'FAILED', 'EXPIRED', 'CANCELED', 'REFUNDED', 'PARTIALLY_REFUNDED',
] as const;
export type KnownProviderStatus = (typeof KNOWN_PROVIDER_STATUSES)[number];

/** The pre-#1325 internal spelling of "still pending", if any was stored. */
const LEGACY_PENDING = new Set(['PROCESSING']);

/** Upper-cased and trimmed; `null` for an absent value, never an invented one. */
export function normaliseProviderStatus(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toUpperCase();
  return value === '' ? null : value;
}

/**
 * #4140 — an **error status**: what the provider's API answers in the `status` field of an
 * explicit HTTP error response (`BadRequestError`, `UnauthorizedError`, …) instead of a payment.
 * It is the provider's own word and is stored verbatim in `provider_status`, but it says nothing
 * about a payment: no payment object came back. Every reader that decides from a provider
 * *payment* status therefore reads it through `paymentStatusOf()`, as if none were stored.
 */
const PROVIDER_ERROR_STATUS = /^[A-Za-z][A-Za-z0-9_]{0,58}Error$/i;

export function isProviderErrorStatus(raw: unknown): boolean {
  return typeof raw === 'string' && PROVIDER_ERROR_STATUS.test(raw.trim());
}

/** The stored provider status as a payment status: `null` for an absent one or an error status. */
export function paymentStatusOf(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || isProviderErrorStatus(raw)) return null;
  return raw;
}

export function isKnownProviderStatus(value: string | null): value is KnownProviderStatus {
  return value !== null && (KNOWN_PROVIDER_STATUSES as readonly string[]).includes(value);
}

export type ProviderStatusClass =
  | 'settled'      // money received and kept (or paid out)
  | 'returned'     // money received, then refunded in whole or part
  | 'in_flight'    // may still settle: pending / authorized / processing
  | 'unsuccessful' // definitively not paid: failed / expired / canceled
  | 'unknown';     // absent (an attempt whose outcome is unknown) or unrecognised

export function classifyProviderStatus(raw: string | null): ProviderStatusClass {
  const value = normaliseProviderStatus(raw);
  if (value === null) return 'unknown';
  switch (value) {
    case 'SUCCEEDED':
    case 'PAID_OUT':
      return 'settled';
    case 'REFUNDED':
    case 'PARTIALLY_REFUNDED':
      return 'returned';
    case 'PENDING':
    case 'PENDING_PROCESSING':
    case 'AUTHORIZED':
      return 'in_flight';
    case 'FAILED':
    case 'EXPIRED':
    case 'CANCELED':
      return 'unsuccessful';
    default:
      return LEGACY_PENDING.has(value) ? 'in_flight' : 'unknown';
  }
}

/**
 * #2533 — the provider-independent reading of a provider status, kept beside
 * the raw value (never instead of it). `null` is an absent or unrecognised
 * status: it is reported as unresolved and never defaulted to `failed`.
 */
export const NORMALIZED_PAYMENT_STATUSES = [
  'completed', 'pending', 'failed', 'expired', 'canceled', 'refunded', 'partially_refunded',
  // #4140: the provider answered the call with an explicit HTTP error, not a payment.
  'error',
] as const;
export type NormalizedPaymentStatus = (typeof NORMALIZED_PAYMENT_STATUSES)[number];

export function normalizePaymentStatus(raw: string | null | undefined): NormalizedPaymentStatus | null {
  const value = normaliseProviderStatus(raw ?? null);
  if (value === null) return null;
  if (isProviderErrorStatus(value)) return 'error';
  switch (value) {
    case 'SUCCEEDED': case 'PAID_OUT': return 'completed';
    case 'PENDING': case 'PENDING_PROCESSING': case 'AUTHORIZED': case 'PROCESSING': return 'pending';
    case 'FAILED': return 'failed';
    case 'EXPIRED': return 'expired';
    case 'CANCELED': return 'canceled';
    case 'REFUNDED': return 'refunded';
    case 'PARTIALLY_REFUNDED': return 'partially_refunded';
    default: return null;
  }
}
