/**
 * #1459 — what a Billing Event payment action sends. JSX-free and decides
 * nothing about eligibility: whether an action is offered is the API's flag
 * (`can_pay_cash` / `can_pay_card` / `can_waive` / `first_payment`), and the
 * amount a confirmation shows is the event's own, never recomputed here.
 */

export type PaymentActionKind = 'cash' | 'card' | 'waive';

export interface ActionableRow {
  id: number;
  user_membership_id: number | null;
  /** The API's flag: this payment is a membership's first one, settled through its own route. */
  first_payment?: boolean;
}

export interface ActionRequest {
  path: string;
  body: Record<string, unknown>;
}

/**
 * The request an Accept sends. Cash and card settle through the same manual
 * route (a `method` says which — no online provider is ever called for either);
 * a first payment of a membership awaiting payment goes through that
 * membership's `record-payment`, which also activates it. No amount is sent:
 * the full outstanding amount is the server's.
 */
export function actionRequest(kind: PaymentActionKind, row: ActionableRow, input: { reason?: string } = {}): ActionRequest {
  if (kind === 'waive') {
    return { path: `/payments/billing-events/${row.id}/waive`, body: { reason: (input.reason ?? '').trim() } };
  }
  const method = kind === 'card' ? 'card_terminal' : 'cash';
  if (row.first_payment && row.user_membership_id != null) {
    return { path: `/user-memberships/${row.user_membership_id}/record-payment`, body: { method } };
  }
  return { path: `/payments/billing-events/${row.id}/manual-payment`, body: { method } };
}

/** Waiving needs a written reason; cash and card need nothing beyond Accept. */
export function canAccept(kind: PaymentActionKind, reason: string, busy: boolean): boolean {
  if (busy) return false;
  return kind === 'waive' ? reason.trim().length > 0 : true;
}

/** #4896: a method a scheduled event may be moved to, as `GET …/payment-method` reports it. */
export interface EventPaymentMethodOption {
  code: string;
  /** The catalogue's name; `null` for Automated, whose label is a locale key. */
  name: string | null;
  catalogue_code: string;
  description?: string | null;
  image_url: string | null;
  image_thumbnail_url: string | null;
  available: boolean;
  reason: string | null;
}

/** #4896: the option Accept may send: another method than the current one, and usable. */
export function acceptableMethodChange(
  options: readonly EventPaymentMethodOption[], currentCode: string | null, selected: string, busy: boolean,
): EventPaymentMethodOption | null {
  if (busy || currentCode == null || selected === currentCode) return null;
  return options.find((o) => o.code === selected && o.available) ?? null;
}

/** #4896: the one request Accept sends. */
export function changeMethodRequest(billingEventId: number, code: string): ActionRequest {
  return { path: `/payments/billing-events/${billingEventId}/payment-method`, body: { payment_method: code } };
}

/** #4896: the locale key of a refusal the modal words itself, or null for the generic one. */
export function changeMethodErrorKey(code: unknown): 'change_method_not_scheduled' | 'change_method_unavailable' | null {
  if (code === 'billing_event_not_scheduled') return 'change_method_not_scheduled';
  if (code === 'payment_method_unavailable') return 'change_method_unavailable';
  return null;
}

/** #3442: why Pay now refuses before any method is chosen (the API's `pay_now_block`). */
export type PayNowBlock = 'cart_cancelled' | 'cart_expired';

/** The locale key of the blocking explanation, or null for an event Pay now may proceed on. */
export function payNowBlockKey(block: string | null | undefined): 'pay_now_block_cart_cancelled' | 'pay_now_block_cart_expired' | null {
  if (block === 'cart_cancelled') return 'pay_now_block_cart_cancelled';
  if (block === 'cart_expired') return 'pay_now_block_cart_expired';
  return null;
}

/** The one request Pay now sends: the event and the chosen catalogue method, never an amount. */
export function payNowRequest(billingEventId: number, methodCode: string): ActionRequest {
  return { path: `/payments/billing-events/${billingEventId}/pay-now`, body: { method: methodCode } };
}
