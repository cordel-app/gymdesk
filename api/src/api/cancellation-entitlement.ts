import type { Tx } from '../infra/db';
import { BillingDateUnit } from '../domain/billingDate';
import { PLAN_SCHEDULE_KEY } from '../domain/scheduleAllocation';
import { PaidPeriod, ScheduleCadence, paidThroughDate, recurringLineEndDate } from '../domain/cancellationEntitlement';
import { scheduleOwnerOfSetSql } from '../domain/scheduleOwner';

/**
 * #1196 — the SQL half of the cancellation entitlement: the paid periods of a
 * ProductSet chain's plan schedule. An event counts only when money actually
 * settled it (a completed provider or cash attempt, never a waiver), and only
 * the plan's own schedule counts — a Product's schedule says nothing about the
 * membership. Read from the owner's schedule (#2125 M5c-3), so a superseded
 * Product Set's paid period is still the contract's. `productSetId` is any of
 * the owner's Product Sets.
 */
export async function loadPaidThrough(tx: Tx, gymId: string, productSetId: number): Promise<string | null> {
  const { rows: sch } = await tx.query<any>(
    `SELECT id FROM product_set_schedules
      WHERE ${scheduleOwnerOfSetSql()} AND schedule_key = ?`, [productSetId, PLAN_SCHEDULE_KEY]);
  if (!sch[0]) return null;
  return loadPaidThroughForSchedule(tx, gymId, Number(sch[0].id));
}

/**
 * #1914 — the same rule for one schedule, which is how a recurring Product
 * line's own entitlement is read: its `schedule_id` names the schedule its
 * charges fall on, and only that schedule's settled periods count.
 */
export async function loadPaidThroughForSchedule(tx: Tx, gymId: string, scheduleId: number): Promise<string | null> {
  const { rows: sch } = await tx.query<any>(
    `SELECT id, cadence_interval, cadence_unit FROM product_set_schedules WHERE id = ? AND gym_id = ?`,
    [scheduleId, gymId]);
  if (!sch[0]) return null;
  const cadence: ScheduleCadence | null = sch[0].cadence_interval && sch[0].cadence_unit
    ? { interval: Number(sch[0].cadence_interval), unit: String(sch[0].cadence_unit) as BillingDateUnit }
    : null;

  const { rows: events } = await tx.query<any>(
    `SELECT be.id, be.period_start, be.period_end
       FROM billing_events be
      WHERE be.gym_id = ? AND be.schedule_id = ? AND be.period_start IS NOT NULL
        AND EXISTS (SELECT 1 FROM payment_requests pr
                     WHERE pr.billing_event_id = be.id AND pr.gym_id = be.gym_id
                       AND pr.status = 'completed' AND pr.method <> 'waive')
     UNION
     -- #3445 stage 2: this schedule's period consolidated into an event filed under another schedule.
     SELECT DISTINCT be.id, bl.period_start, bl.period_end
       FROM billing_event_lines bl
       JOIN billing_events be ON be.id = bl.billing_event_id
      WHERE be.gym_id = ? AND bl.schedule_id = ? AND bl.period_start IS NOT NULL
        AND (be.schedule_id IS NULL OR be.schedule_id <> bl.schedule_id)
        AND EXISTS (SELECT 1 FROM payment_requests pr
                     WHERE pr.billing_event_id = be.id AND pr.gym_id = be.gym_id
                       AND pr.status = 'completed' AND pr.method <> 'waive')
     UNION
     -- #4696: a period an initial payment collected early, whatever else its event still owes.
     SELECT DISTINCT be.id, bl.period_start, bl.period_end
       FROM billing_event_lines bl
       JOIN billing_events be ON be.id = bl.billing_event_id
      WHERE be.gym_id = ? AND bl.schedule_id = ? AND bl.period_start IS NOT NULL
        AND bl.prepaid_by_line_id IS NOT NULL AND bl.amount = 0`,
    [gymId, Number(sch[0].id), gymId, Number(sch[0].id), gymId, Number(sch[0].id)]);
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
  const periods: PaidPeriod[] = events.map((e: any) => ({
    periodStart: iso(e.period_start), periodEnd: e.period_end ? iso(e.period_end) : null,
  }));
  return paidThroughDate(periods, cadence);
}

/**
 * #3508 — the end date a recurring Product line takes when it is cancelled today: the one rule
 * `removeService()` applies and the cancellation confirmation previews, so the date staff are told
 * is the date that is saved.
 */
export async function recurringLineCancellationEnd(
  tx: Tx, gymId: string, scheduleId: number | null, today: string,
): Promise<string> {
  const paidThrough = scheduleId != null ? await loadPaidThroughForSchedule(tx, gymId, scheduleId) : null;
  return recurringLineEndDate(paidThrough, today);
}
