/**
 * #4896 — a new Product Set version replaces its predecessor's future Billing Events
 * (`activateWithEvents()`); the payment method staff chose for one of them goes to its successor.
 */
import type { Tx } from '../infra/db';

export interface ChosenMethod { date: string; scheduled: number; method: string }

/**
 * The methods chosen on the future events `replaceFutureScheduledEvents()` is about to delete, by
 * date (and whether the event is on a schedule). Read before the deletion, and
 * locked: a choice committed while the version activates is seen, never deleted unread.
 */
export async function chosenMethodsOfFutureEvents(tx: Tx, gymId: string, productSetId: number, today: string): Promise<ChosenMethod[]> {
  const { rows } = await tx.query<ChosenMethod>(
    `SELECT DATE_FORMAT(billing_date, '%Y-%m-%d') AS date, (schedule_id IS NOT NULL) AS scheduled, payment_method AS method
       FROM billing_events
      WHERE gym_id = ? AND product_set_id = ? AND status = 'scheduled' AND billing_date > ? AND payment_method IS NOT NULL
      ORDER BY id FOR UPDATE`, [gymId, productSetId, today]);
  return rows;
}

/**
 * Puts them on the events the new version generated for the same dates, so an edit of the plan
 * never turns a charge staff moved to cash back into an automatic one.
 */
export async function carryChosenMethods(tx: Tx, gymId: string, productSetId: number, chosen: readonly ChosenMethod[], actor: string | null): Promise<void> {
  for (const c of chosen) {
    await tx.query(
      `UPDATE billing_events SET payment_method = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE gym_id = ? AND product_set_id = ? AND status = 'scheduled' AND billing_date = ?
          AND (schedule_id IS NOT NULL) = ? AND payment_method IS NULL`,
      [c.method, actor, gymId, productSetId, c.date, Number(c.scheduled)]);
  }
}
