/**
 * #4896 — the payment method of one Billing Event. Pure; the I/O half is
 * `api/billing-event-payment-method.ts`.
 *
 * `billing_events.payment_method` (migration 617) is how the event is collected, in the vocabulary
 * of the Member's Default Payment Method (#3497). It is written with the event from its payer's
 * default (#4904), then changed by staff for that event (#4896) or with the payer's default while
 * the event is unresolved (#4897). The billing run reads this value and nothing else. NULL is an
 * event from before #4904 or one whose payer had no valid default: the run marks it Failed.
 */
import {
  DEFAULT_PAYMENT_METHOD_OPTIONS, catalogueCodeForOption, isDefaultPaymentMethodOption, resolveDefaultPaymentMethod,
  type DefaultPaymentMethod,
} from './memberDefaultPaymentMethod';
import type { PersistedBillingEventStatus } from './billingEventPersistedStatus';
import { isNonObligationEvent } from './billingEventStatus';
import { methodAvailability, type UnavailableReason } from './productSetPayment';

/**
 * #4904: the method a new event is written with. No stored preference is Automated, as it is for the
 * member (#3497); a value outside the vocabulary is no method at all, never replaced by another.
 */
export function initialEventPaymentMethod(payerDefault: string | null | undefined): DefaultPaymentMethod | null {
  const method = resolveDefaultPaymentMethod(payerDefault);
  return isDefaultPaymentMethodOption(method) ? method : null;
}

/**
 * The method a screen proposes or shows for the event: its own, else (an event that holds none) the
 * payer's default. Never what a charge is decided with: the billing run reads the event's own only.
 */
export function eventPaymentMethodPreference(chosen: string | null | undefined, payerDefault: string | null | undefined): string | null {
  return chosen ?? payerDefault ?? null;
}

/** Only an event still scheduled may change its method: nothing has been attempted or marked on it. */
export function canChangeEventPaymentMethod(status: string | null | undefined): boolean {
  return status === 'scheduled';
}

/**
 * #4897: the statuses of an event that is not resolved yet, which a change of its payer's Default
 * Payment Method moves to the new method. `pending` is one: the attempt in progress is left as it
 * is, and the method decides the next one if it fails.
 */
export const UNRESOLVED_EVENT_STATUSES: readonly PersistedBillingEventStatus[] = ['scheduled', 'failed', 'overdue', 'pending'];

/**
 * The method a changed default gives an event, or null when the event is left alone: it is
 * resolved, it is no obligation (a purchase, a card verification) or it already has that method.
 * Its date does not matter: an unpaid event of an earlier day is still owed.
 */
export function propagatedMethodChange(
  event: { status: string | null; event_type: string; payment_method: string | null },
  previousDefault: string | null, nextDefault: string | null,
): { previous: DefaultPaymentMethod; next: DefaultPaymentMethod } | null {
  if (!(UNRESOLVED_EVENT_STATUSES as readonly (string | null)[]).includes(event.status)) return null;
  if (isNonObligationEvent(event.event_type)) return null;
  const previous = resolveDefaultPaymentMethod(eventPaymentMethodPreference(event.payment_method, previousDefault)) as DefaultPaymentMethod;
  const next = resolveDefaultPaymentMethod(nextDefault) as DefaultPaymentMethod;
  return previous === next ? null : { previous, next };
}

export interface EventPaymentMethodOption {
  code: DefaultPaymentMethod;
  catalogue_code: string;
  available: boolean;
  reason: UnavailableReason | null;
}

/**
 * The methods the event may be moved to: those whose catalogue entry is active, with whether each
 * can be used for this payer by the rule Pay now and Save & Pay apply (`methodAvailability()`:
 * Automated needs the payer's stored card).
 */
export function eventPaymentMethodOptions(activeCatalogueCodes: Iterable<string>, ctx: { hasMoneiToken: boolean }): EventPaymentMethodOption[] {
  const active = new Set(activeCatalogueCodes);
  return DEFAULT_PAYMENT_METHOD_OPTIONS
    .filter((code) => active.has(catalogueCodeForOption(code)))
    .map((code) => ({ code, catalogue_code: catalogueCodeForOption(code), ...methodAvailability(catalogueCodeForOption(code), ctx) }));
}

export type MethodChange =
  | { kind: 'change'; previous: DefaultPaymentMethod; next: DefaultPaymentMethod }
  | { kind: 'unchanged' }
  | { kind: 'refused'; status: 400 | 409; error: 'unsupported_payment_method' | 'payment_method_unavailable'; reason?: UnavailableReason | null };

/** Judges a requested method against the event's effective one and what is available now. */
export function judgeMethodChange(raw: unknown, current: string | null, options: readonly EventPaymentMethodOption[]): MethodChange {
  if (!isDefaultPaymentMethodOption(raw)) return { kind: 'refused', status: 400, error: 'unsupported_payment_method' };
  const previous = resolveDefaultPaymentMethod(current) as DefaultPaymentMethod;
  if (raw === previous) return { kind: 'unchanged' };
  const option = options.find((o) => o.code === raw);
  if (!option?.available) return { kind: 'refused', status: 409, error: 'payment_method_unavailable', reason: option?.reason ?? null };
  return { kind: 'change', previous, next: raw };
}

/** While the event awaits its first collection the list shows the chosen method; afterwards, the attempt's own snapshot. */
export const SHOWS_CHOSEN_METHOD_STATUSES = ['scheduled', 'overdue'] as const;

/** SQL twin of the above: the catalogue code the list shows for a chosen method, NULL when none applies. */
export function chosenMethodCodeSql(be = 'be'): string {
  return `(CASE WHEN ${be}.status IN (${SHOWS_CHOSEN_METHOD_STATUSES.map((s) => `'${s}'`).join(', ')})
                THEN IF(${be}.payment_method = 'automated', 'monei', ${be}.payment_method) END)`;
}

/** The name of that method, in English like an attempt's snapshot (`recordPaymentAttempt()`). */
export function chosenMethodNameSql(be = 'be'): string {
  return `(SELECT t.name FROM base_payment_methods bm
             JOIN base_payment_method_translations t ON t.base_payment_method_id = bm.id AND t.locale = 'en'
            WHERE bm.code = ${chosenMethodCodeSql(be)} LIMIT 1)`;
}
