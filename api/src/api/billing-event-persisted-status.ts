/**
 * #3816 stage 1: keeps `billing_events.status` in step with the state its
 * writers change. The rule is `domain/billingEventPersistedStatus.ts`'s; this is
 * the I/O half, and every path that inserts or updates a Billing Event, or
 * inserts or updates a payment attempt on one, calls it in the same transaction
 * (or right after its own statement when it runs outside one). The gate
 * `billing-event-persisted-status.unit.test.ts` fails the build for a source
 * file that writes either table and never calls it.
 *
 * Nothing reads the column yet (stage 1); a missed call is therefore a drift,
 * not a wrong answer, and `npm run billing-events:sync-status` reports and
 * repairs one.
 */
import type { Tx } from '../infra/db';
import { db } from '../infra/db';
import { BILLING_RUN_OBLIGATION_TYPES, persistedBillingEventStatusSql } from '../domain/billingEventPersistedStatus';

type Exec = Pick<Tx, 'query'> | typeof db;

/**
 * Reads what the rule says with a plain (non-locking) read and writes the answer
 * as a literal, so the sync takes no shared lock on `payment_requests` or
 * `product_sets` (an `UPDATE … SET x = (SELECT …)` would lock every row it
 * reads); the only rows it locks are the events whose status moved.
 */
async function applyStatuses(exec: Exec, where: string, params: unknown[]): Promise<void> {
  const { rows } = await exec.query<{ id: number; current: string | null; expected: string | null }>(
    `SELECT be.id, be.status AS current, ${persistedBillingEventStatusSql('be')} AS expected
       FROM billing_events be WHERE ${where}`, params);
  const byStatus = new Map<string | null, number[]>();
  for (const r of rows) {
    if ((r.current ?? null) === (r.expected ?? null)) continue;
    const list = byStatus.get(r.expected ?? null) ?? [];
    list.push(Number(r.id));
    byStatus.set(r.expected ?? null, list);
  }
  for (const [status, ids] of byStatus) {
    await exec.query(`UPDATE billing_events SET status = ? WHERE id IN (${ids.map(() => '?').join(', ')})`, [status, ...ids]);
  }
}

/** Re-derives the persisted status of the given Billing Events. */
export async function syncBillingEventStatuses(
  exec: Exec,
  eventIds: ReadonlyArray<number | string | null | undefined>,
): Promise<void> {
  const ids = [...new Set(eventIds.filter((id) => id != null).map((id) => Number(id)))].filter(Number.isInteger);
  if (ids.length === 0) return;
  await applyStatuses(exec, `be.id IN (${ids.map(() => '?').join(', ')})`, ids);
}

/** Re-derives the persisted status of the Billing Events the given payment attempts belong to. */
export async function syncBillingEventStatusesForRequests(
  exec: Exec,
  paymentRequestIds: ReadonlyArray<number | string | null | undefined>,
): Promise<void> {
  const ids = [...new Set(paymentRequestIds.filter((id) => id != null).map((id) => Number(id)))].filter(Number.isInteger);
  if (ids.length === 0) return;
  const { rows } = await exec.query<{ billing_event_id: number | null }>(
    `SELECT DISTINCT billing_event_id FROM payment_requests
      WHERE id IN (${ids.map(() => '?').join(', ')}) AND billing_event_id IS NOT NULL`, ids);
  await syncBillingEventStatuses(exec, rows.map((r) => r.billing_event_id));
}

/** Re-derives the persisted status of every Billing Event of a Product Set. */
export async function syncBillingEventStatusesForSets(
  exec: Exec,
  productSetIds: ReadonlyArray<number | string | null | undefined>,
): Promise<void> {
  const ids = [...new Set(productSetIds.filter((id) => id != null).map((id) => Number(id)))].filter(Number.isInteger);
  if (ids.length === 0) return;
  await applyStatuses(exec, `be.product_set_id IN (${ids.map(() => '?').join(', ')})`, ids);
}

/**
 * #3816 stage 2: before the billing run selects by `billing_events.status`, it
 * re-derives the status of every obligation in its scope (an obligation type,
 * due on or before `today`), so a row whose stored status drifted (written by an
 * image older than stage 1, or by a writer the gate missed) is neither charged
 * on a stale `scheduled` nor left out on a stale `paid`. It changes only rows
 * whose status moved, and goes with the rule in stage 4.
 */
export async function syncDueObligationStatuses(exec: Exec, today: string): Promise<void> {
  const types = BILLING_RUN_OBLIGATION_TYPES.map(() => '?').join(', ');
  await applyStatuses(exec, `be.event_type IN (${types}) AND be.billing_date <= ?`, [...BILLING_RUN_OBLIGATION_TYPES, today]);
}

export interface StatusDrift { id: number; stored: string | null; expected: string | null }

/**
 * The Billing Events whose stored status disagrees with the rule (`gymId` null =
 * every gym). Read-only.
 */
export async function findBillingEventStatusDrift(exec: Exec, gymId: string | null, limit = 500): Promise<StatusDrift[]> {
  const cap = Math.max(1, Math.min(10_000, Math.trunc(limit)));
  const { rows } = await exec.query<{ id: number; stored_status: string | null; expected: string | null }>(
    `SELECT be.id, be.status AS stored_status, ${persistedBillingEventStatusSql('be')} AS expected
       FROM billing_events be
      WHERE ${gymId ? 'be.gym_id = ? AND' : ''}
            NOT (be.status <=> ${persistedBillingEventStatusSql('be')})
      ORDER BY be.id
      LIMIT ${cap}`,
    gymId ? [gymId] : [],
  );
  return rows.map((r) => ({ id: Number(r.id), stored: r.stored_status, expected: r.expected }));
}
