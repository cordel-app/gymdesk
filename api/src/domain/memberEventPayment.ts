/**
 * #3498 stage 2 — the one predicate for a Billing Event staff sent to the
 * Members App to be paid (Pay now → *Members App*), read by
 * `api/me-event-payments.ts` (the cart card's event payments) and by
 * `GET /me/payment-requests` (`event_payment`, so no fee-shaped prompt offers
 * a second Pay for the same request). Pure SQL, no I/O.
 */
/**
 * Whether the event `be` is one staff sent to the Members App to be paid:
 * not cancelled, carrying a staff-raised request, and not a Pending Payment
 * Product Set's initial event (the cart card pays and cancels those).
 */
export function eventPaymentSql(be: string): string {
  return `(${be}.cancelled_at IS NULL
    AND EXISTS (SELECT 1 FROM payment_requests spr
                 WHERE spr.billing_event_id = ${be}.id AND spr.gym_id = ${be}.gym_id
                   AND spr.source = 'admin' AND spr.transaction_type = 'payment')
    AND NOT EXISTS (SELECT 1 FROM product_sets eps
                     WHERE eps.id = ${be}.product_set_id AND eps.gym_id = ${be}.gym_id AND eps.status = 'pending_payment'))`;
}

