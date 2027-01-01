/**
 * #4897 — a changed Default Payment Method reaches the Billing Events that member pays and that
 * are not resolved yet, whatever their date: a failed or overdue one is normally dated before today
 * and is still owed, and the billing run reads the event's own method only (#4904). Called only by
 * `PUT /members/:id/default-payment-method`, inside its transaction: the member, every event and
 * every audit entry commit together or not at all. It writes `billing_events.payment_method` and
 * nothing else: no amount, date or status, no payment request, no provider call.
 *
 * The events are those whose **payer** is the member (`eventPayerSql()`), because the payer's
 * default is the one an attempt reads: a Family Owner's change reaches the events they pay for
 * their family, and the change of a member somebody else pays for reaches none.
 */
import type { Request } from 'express';
import { db, type Tx } from '../infra/db';
import { recordAuditIn } from '../infra/audit';
import { EVENT_LIST_DATE_SQL } from '../domain/billingEventListFilters';
import { UNRESOLVED_EVENT_STATUSES, propagatedMethodChange } from '../domain/billingEventPaymentMethod';
import { syncBillingEventStatuses } from './billing-event-persisted-status';
import { eventPayerSql } from './payer-resolution';

/** What the audit entries of the member and of its events name the change by. */
export const DEFAULT_METHOD_CHANGE_CONTEXT = 'member_default_payment_method';

/** Moves the member's unresolved events to `next` and answers how many moved. The caller holds the member's row lock. */
export async function propagateDefaultPaymentMethod(tx: Tx, req: Request, input: {
  gymId: string; memberId: number; previous: string | null; next: string | null; actor: string | null;
}): Promise<number> {
  // Read outside the transaction, whose snapshot must start only once the events are locked.
  // An earlier event is a candidate by its stored status, so a member's settled history is not
  // locked; one dated today (UTC) or later always is, and its status is re-derived below.
  const { rows: candidates } = await db.query<{ id: number }>(
    `SELECT be.id FROM billing_events be
      WHERE be.gym_id = ? AND ${eventPayerSql('be')} = ?
        AND (${EVENT_LIST_DATE_SQL} >= UTC_DATE() OR be.status IN (${UNRESOLVED_EVENT_STATUSES.map(() => '?').join(', ')}))
      ORDER BY be.id`, [input.gymId, input.memberId, ...UNRESOLVED_EVENT_STATUSES]);
  if (candidates.length === 0) return 0;
  const ids = candidates.map((c) => Number(c.id));
  const marks = ids.map(() => '?').join(', ');
  await tx.query(`SELECT id FROM billing_events WHERE id IN (${marks}) ORDER BY id FOR UPDATE`, ids);
  // Decided on the status as it stands under the lock, as the nightly run does.
  await syncBillingEventStatuses(tx, ids);
  const { rows: events } = await tx.query<{ id: number; status: string | null; event_type: string; payment_method: string | null }>(
    `SELECT id, status, event_type, payment_method FROM billing_events WHERE gym_id = ? AND id IN (${marks}) ORDER BY id`,
    [input.gymId, ...ids]);

  let updated = 0;
  for (const event of events) {
    const change = propagatedMethodChange(event, input.previous, input.next);
    if (!change) continue;
    await tx.query(
      'UPDATE billing_events SET payment_method = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
      [change.next, input.actor, event.id, input.gymId]);
    await recordAuditIn(tx, req, {
      action: 'change_payment_method', entityType: 'billing_event', entityId: event.id,
      previous: { payment_method: change.previous },
      next: { payment_method: change.next, changed_by: DEFAULT_METHOD_CHANGE_CONTEXT, member_id: input.memberId },
    });
    updated += 1;
  }
  return updated;
}
