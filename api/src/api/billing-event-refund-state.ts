// What each Billing Event has refunded and may still refund. Its own module, so the
// documents (`billing-document-store.ts`) read it without importing the refund writer.
import { db } from '../infra/db';
import { fromCents, refundState, toCents, type RefundState } from '../domain/billingEventRefund';

export interface RefundSummary {
  refunded_amount: string;
  refundable_amount: string;
  refund_state: RefundState;
}

/** One query for a page of events: what each has refunded and may still refund. */
export async function loadRefundSummaries(gymId: string, billingEventIds: number[]): Promise<Map<number, RefundSummary>> {
  const out = new Map<number, RefundSummary>();
  if (billingEventIds.length === 0) return out;
  const { rows } = await db.query<any>(
    `SELECT o.billing_event_id, o.id, o.amount,
            COALESCE(SUM(CASE WHEN r.status IN ('completed', 'pending') THEN r.amount END), 0) AS reserved,
            COALESCE(SUM(CASE WHEN r.status = 'completed' THEN r.amount END), 0) AS completed
       FROM payment_requests o
       LEFT JOIN payment_requests r ON r.refund_of_payment_request_id = o.id AND r.transaction_type = 'refund'
      WHERE o.gym_id = ? AND o.billing_event_id IN (${billingEventIds.map(() => '?').join(',')})
        AND o.transaction_type = 'payment' AND o.status = 'completed'
        AND o.method IN ('provider', 'cash', 'card_terminal') AND o.amount > 0
      GROUP BY o.billing_event_id, o.id, o.amount, o.created_at
      ORDER BY o.created_at DESC, o.id DESC`,
    [gymId, ...billingEventIds],
  );
  for (const r of rows) {
    const id = Number(r.billing_event_id);
    if (out.has(id)) continue; // the latest collected attempt is the one refunded
    const collected = toCents(r.amount);
    out.set(id, {
      refunded_amount: fromCents(toCents(r.completed)),
      refundable_amount: fromCents(Math.max(0, collected - toCents(r.reserved))),
      refund_state: refundState(collected, toCents(r.completed)),
    });
  }
  return out;
}
