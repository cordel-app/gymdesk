/**
 * #3313 — the payment-method step of an Admin checkout, decided once. Since #3733 every Admin
 * checkout (a Draft's Save & Pay and a standalone cart's alike) is the one `ReviewChangesModal`.
 *
 * Choosing a method is page state and nothing else: it starts no payment and writes no Billing
 * Event. It only decides whether **Pay** may be clicked. The Billing Event and its payment request
 * are created by the one request Pay sends, re-validated against the server's current review at
 * that moment; **Cancel** sends nothing. Pure — no React, no request.
 */

export const MEMBERS_APP_PAYMENT_METHOD = 'members_app';

export interface PaymentMethodOption {
  code: string;
  available: boolean;
}

/** The option a selection names, only while it can be used; `null` for none or an unavailable one. */
export function chosenPaymentMethod<T extends PaymentMethodOption>(methods: readonly T[], code: string): T | null {
  return methods.find((m) => m.code === code && m.available) ?? null;
}

/**
 * #4167 — the method a payment modal opens with: the payer's effective Default Payment Method (the
 * server's `default_method`, a catalogue code), only while it can be used here. An unavailable one
 * (Automated with no stored MONEI credentials) is never preselected, so it can never be submitted
 * by accident; staff choose another.
 */
export function preselectedPaymentMethod<T extends PaymentMethodOption>(methods: readonly T[], defaultCode: string | null | undefined): string {
  return defaultCode ? chosenPaymentMethod(methods, defaultCode)?.code ?? '' : '';
}

/**
 * Which of the modal's two actions are enabled. Pay needs a usable method and nothing in flight;
 * Cancel is always offered except while Pay's request is running (it would not undo it).
 */
export function paymentActions(input: { chosen: PaymentMethodOption | null; loading: boolean; busy: boolean }): {
  pay: boolean;
  cancel: boolean;
} {
  return {
    pay: input.chosen != null && !input.loading && !input.busy,
    cancel: !input.busy,
  };
}

/**
 * #3733 — whether the shared payment modal draws the recurring forecast. Every Admin checkout uses
 * one modal; the chart is the one part that is left out, and only when there is no recurring charge
 * to show: a standalone cart of one-time Products has none, and a Draft whose forecast lists no
 * future billing date has none either. A Draft whose forecast could not be read (`null`) keeps the
 * section, which says so, rather than hiding a failure as "nothing recurs".
 */
export function recurringForecastShown(input: {
  standaloneCart: boolean;
  forecast: { dates: readonly unknown[] } | null;
}): boolean {
  if (input.standaloneCart) return false;
  if (input.forecast == null) return true;
  return input.forecast.dates.length > 0;
}

/**
 * #3733 — what a standalone cart checkout's answer means for the page, in the shape a Draft's
 * Save & Pay reports (`onCommitted`): a Members App checkout awaits the member, cash / card are
 * paid, a stored-token charge may also be failed, pending or unknown.
 */
export function cartCheckoutCommitted(res: { checkoutUrl?: string | null; outcome?: string | null }): {
  activated: boolean; checkoutUrl: string | null; outcome: 'awaiting' | 'paid' | 'failed' | 'pending' | 'unknown' | 'activated';
} {
  // #3845 — a cart that owed nothing (a Promotion took it to €0.00) is complete: the Products are
  // the member's, with no payment, exactly as a free Draft's activation.
  if (res.outcome === 'completed') return { activated: true, checkoutUrl: null, outcome: 'activated' };
  const outcome = res.outcome === 'paid' || res.outcome === 'failed' || res.outcome === 'pending' || res.outcome === 'unknown'
    ? res.outcome : 'awaiting';
  return { activated: outcome === 'paid', checkoutUrl: outcome === 'awaiting' ? res.checkoutUrl ?? null : null, outcome };
}
