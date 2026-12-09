import { db } from '../infra/db';
import { latestBillingEventActor, transactionInitiator, type PaymentActor } from '../domain/paymentActors';

/**
 * #3605: what the Billing Events table reports beside each event — the date of
 * its latest Payment Transaction and the actor of its latest action. Read-only
 * and batched over one page of events (one statement per source), so the list
 * stays a fixed number of queries; nothing here writes or decides a status.
 *
 * A Payment Transaction of an event is the same set the expanded row lists
 * (`GET /payments/billing-events/:id/transactions`): its own attempts and the
 * refunds of those attempts (#2480). The latest action is the newest of the
 * event's audit trail (#3571), its own creation and modification snapshots
 * (#1182, for events written before the trail existed) and its latest
 * Payment Transaction (`latestBillingEventActor()` decides).
 *
 * #4193: a job's audit entry about a Payment Transaction (the webhook settling a
 * member's payment) carries the person who started that transaction, read from
 * the request the entry names, so the job is recorded as the processor in the
 * audit trail but the Actor column keeps the payment's initiator.
 */
export interface PaymentActivity extends PaymentActor {
  last_transaction_at: string | null;
}

export interface EventActivityInput {
  id: number;
  created_at: Date | string | null;
  created_by: string | null;
  modified_at: Date | string | null;
  modified_by: string | null;
}

export async function loadPaymentActivity(gymId: string, events: EventActivityInput[]): Promise<Map<number, PaymentActivity>> {
  const out = new Map<number, PaymentActivity>();
  const ids = events.map((e) => Number(e.id)).filter((n) => Number.isInteger(n) && n > 0);
  if (ids.length === 0) return out;
  const marks = ids.map(() => '?').join(',');

  const { rows: txRows } = await db.query<{ event_id: number; created_at: Date; created_by: string | null }>(
    `SELECT t.event_id, t.created_at, t.created_by FROM (
       SELECT COALESCE(pr.billing_event_id, o.billing_event_id) AS event_id, pr.created_at, pr.created_by,
              ROW_NUMBER() OVER (PARTITION BY COALESCE(pr.billing_event_id, o.billing_event_id)
                                 ORDER BY pr.created_at DESC, pr.id DESC) AS rn
         FROM payment_requests pr
         LEFT JOIN payment_requests o ON o.id = pr.refund_of_payment_request_id AND o.gym_id = pr.gym_id
        WHERE pr.gym_id = ?
          AND (pr.billing_event_id IN (${marks}) OR o.billing_event_id IN (${marks}))
     ) t WHERE t.rn = 1`,
    [gymId, ...ids, ...ids]);
  const latestTx = new Map(txRows.map((r) => [Number(r.event_id), r]));

  const { rows: auditRows } = await db.query<{
    entity_id: string; created_at: Date; actor_name: string | null; source: string | null;
    request_source: string | null; request_created_by: string | null;
  }>(
    `SELECT t.entity_id, t.created_at, t.actor_name, t.source,
            pr.source AS request_source, pr.created_by AS request_created_by
       FROM (
       SELECT a.entity_id, a.created_at, a.actor_name, a.source, a.new_values,
              ROW_NUMBER() OVER (PARTITION BY a.entity_id ORDER BY a.created_at DESC, a.id DESC) AS rn
         FROM audit_logs a
        WHERE a.gym_id = ? AND a.entity_type = 'billing_event' AND a.entity_id IN (${marks})
     ) t
       LEFT JOIN payment_requests pr
              ON pr.gym_id = ?
             AND pr.id = CAST(JSON_UNQUOTE(JSON_EXTRACT(t.new_values, '$.payment_request_id')) AS UNSIGNED)
      WHERE t.rn = 1`,
    [gymId, ...ids.map(String), gymId]);
  const latestAudit = new Map(auditRows.map((r) => [Number(r.entity_id), r]));

  for (const e of events) {
    const id = Number(e.id);
    const tx = latestTx.get(id);
    const audit = latestAudit.get(id);
    const actor = latestBillingEventActor([
      // The audit trail first: on a tie it is the most specific record of the action.
      ...(audit ? [{
        at: audit.created_at, by: audit.actor_name, system: audit.source === 'system',
        initiatedBy: transactionInitiator(audit.request_created_by != null || audit.request_source != null
          ? { source: audit.request_source, created_by: audit.request_created_by } : null),
      }] : []),
      ...(tx ? [{ at: tx.created_at, by: tx.created_by }] : []),
      // A modification counts only when it names who made it: the column may move with no actor.
      ...(e.modified_by != null ? [{ at: e.modified_at, by: e.modified_by }] : []),
      { at: e.created_at, by: e.created_by },
    ]);
    out.set(id, { ...actor, last_transaction_at: tx ? new Date(tx.created_at).toISOString() : null });
  }
  return out;
}
