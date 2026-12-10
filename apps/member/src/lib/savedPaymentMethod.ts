/**
 * #4124 — paying with the saved payment method: the decisions, with no React, no `t()` and no
 * money arithmetic. The API decides whether a saved method may be used
 * (`GET /me/payment-method` → `usable_for_payment`) and what a payment with it led to; this module
 * only reads those answers. The token never reaches the app: a method is its brand and last four.
 */

export interface SavedMethodAnswer {
  usable_for_payment?: boolean;
  payment_method?: { card_brand?: string | null; card_last4?: string | null } | null;
}

export interface SavedMethodOffer { brand: string | null; last4: string | null }

/** The saved method to offer before Pay, or `null` when Pay goes straight to the hosted checkout. */
export function savedMethodOffer(answer: SavedMethodAnswer | null | undefined): SavedMethodOffer | null {
  if (!answer || answer.usable_for_payment !== true) return null;
  const brand = answer.payment_method?.card_brand?.trim() || null;
  const last4 = answer.payment_method?.card_last4?.trim() || null;
  return { brand, last4 };
}

/** `Visa •••• 4242`, `•••• 4242`, `Visa`, or `null` when nothing identifies the method. */
export function savedMethodLabel(offer: SavedMethodOffer): string | null {
  const brand = offer.brand ? offer.brand.charAt(0).toUpperCase() + offer.brand.slice(1) : null;
  const digits = offer.last4 ? `•••• ${offer.last4}` : null;
  return [brand, digits].filter(Boolean).join(' ') || null;
}

/** The body a Pay route takes for the saved method; the hosted checkout sends none. */
export const SAVED_METHOD_PAY_BODY = JSON.stringify({ payment_choice: 'saved' });

/**
 * The saved-method body of a Pay that already sends one (the cart's `expected_amount`, #3312):
 * that same body with the choice added, so the server still compares the total the member saw.
 */
export function savedMethodPayBody(hostedBody?: string | null): string {
  if (!hostedBody) return SAVED_METHOD_PAY_BODY;
  try {
    const parsed = JSON.parse(hostedBody);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return JSON.stringify({ ...parsed, payment_choice: 'saved' });
    }
  } catch { /* not JSON: the choice alone */ }
  return SAVED_METHOD_PAY_BODY;
}

export type SavedPayOutcome =
  | { outcome: 'paid' | 'failed' | 'pending' | 'error' }
  | { outcome: 'authentication_required'; redirectUrl: string };

/**
 * What the app does with the API's answer:
 *  - `challenge`  leave for the provider's authentication page (it returns to the payment return page);
 *  - `success`    the payment return page (paid, or confirmed and still being processed);
 *  - `failure`    the payment error page (the card was rejected; the payment can be paid again);
 *  - `use_other`  the saved method could not be used: stay on the prompt and offer the hosted checkout.
 */
export type SavedPayNext =
  | { kind: 'challenge'; url: string }
  | { kind: 'success' }
  | { kind: 'failure' }
  | { kind: 'use_other' };

export function savedPayNext(answer: SavedPayOutcome | null | undefined): SavedPayNext {
  if (!answer) return { kind: 'use_other' };
  if (answer.outcome === 'authentication_required') {
    return typeof answer.redirectUrl === 'string' && answer.redirectUrl !== ''
      ? { kind: 'challenge', url: answer.redirectUrl } : { kind: 'use_other' };
  }
  if (answer.outcome === 'paid' || answer.outcome === 'pending') return { kind: 'success' };
  if (answer.outcome === 'failed') return { kind: 'failure' };
  return { kind: 'use_other' };
}
