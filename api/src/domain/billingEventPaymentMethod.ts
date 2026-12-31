/**
 * #4896 — the payment method of one Billing Event. Pure; the I/O half is
 * `api/billing-event-payment-method.ts`.
 *
 * `billing_events.payment_method` (migration 617) is the method staff chose for that event, in the
 * vocabulary of the Member's Default Payment Method (#3497). NULL means nobody chose one and the
 * event follows its payer's default, read when the attempt is decided.
 */
import {
  DEFAULT_PAYMENT_METHOD_OPTIONS, catalogueCodeForOption, isDefaultPaymentMethodOption, resolveDefaultPaymentMethod,
  type DefaultPaymentMethod,
} from './memberDefaultPaymentMethod';
import { methodAvailability, type UnavailableReason } from './productSetPayment';

/** The stored preference an attempt on the event is decided with: its own choice, else the payer's default. */
export function eventPaymentMethodPreference(chosen: string | null | undefined, payerDefault: string | null | undefined): string | null {
  return chosen ?? payerDefault ?? null;
}

/** Only an event still scheduled may change its method: nothing has been attempted or marked on it. */
export function canChangeEventPaymentMethod(status: string | null | undefined): boolean {
  return status === 'scheduled';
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
