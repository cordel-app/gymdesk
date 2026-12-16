import { db } from '../infra/db';
import { productSetCarriedAssignmentsSql } from '../domain/planAssignments';
import { AttemptFact, DerivedBilling, EventFact, deriveBilling } from '../domain/derivedBilling';
import { onScheduleSql } from '../domain/billingEventPersistedStatus';

/**
 * #1325 PR 3c — the four billing values of an assignment are derived from the
 * ledger of the Active ProductSet that carries it (`domain/derivedBilling.ts`; #4471
 * stage 4: any plan of the set, each one reporting the set's values);
 * `user_memberships` no longer stores them (migrations 252 and 255). A row no set carries reports them empty
 * (`null` / 0), so a reader switches to `withDerivedBilling()` once.
 */

export interface DerivedBillingRow {
  id: number;
  next_billing_date?: unknown;
  last_billed_at?: unknown;
  failed_attempts?: unknown;
  last_failed_at?: unknown;
}

const iso = (v: unknown): string | null => {
  if (v == null) return null;
  return (v instanceof Date ? v.toISOString() : String(v));
};

export async function loadDerivedBilling(gymId: string, assignmentIds: number[]): Promise<Map<number, DerivedBilling>> {
  const out = new Map<number, DerivedBilling>();
  const ids = [...new Set(assignmentIds.filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length === 0) return out;

  // #4471 stage 4: the billing of an Active set is the billing of every plan it carries, so each
  // assignment of a multi-plan set reports the set's values, not only its first plan.
  const { rows: sets } = await db.query<{ user_membership_id: number; owner_member_id: number }>(
    `SELECT DISTINCT pcs.anchor_plan_snapshot_id AS user_membership_id, ps.owner_member_id FROM product_sets ps
       JOIN plan_snapshots pcs ON pcs.gym_id = ps.gym_id AND pcs.id = pcs.anchor_plan_snapshot_id
        AND pcs.id IN ${productSetCarriedAssignmentsSql('ps')}
      WHERE ps.gym_id = ? AND ps.status = 'active'
        AND pcs.id IN (${ids.map(() => '?').join(',')})`,
    [gymId, ...ids]);
  if (sets.length === 0) return out;

  // #2125 M5d-2: the events of an assignment are those of its owner's Product Sets (one Active per
  // owner), keyed here by the owner as they were by the chain root.
  const rootToUms = new Map<number, number[]>();
  for (const s of sets) {
    const list = rootToUms.get(Number(s.owner_member_id)) ?? [];
    list.push(Number(s.user_membership_id));
    rootToUms.set(Number(s.owner_member_id), list);
  }
  const roots = [...rootToUms.keys()];
  const { rows: events } = await db.query<any>(
    `SELECT be.id, be.billing_date, ${onScheduleSql('be')} AS on_schedule, be.event_type, ps.owner_member_id AS root
       FROM billing_events be JOIN product_sets ps ON ps.id = be.product_set_id
      WHERE be.gym_id = ? AND ps.owner_member_id IN (${roots.map(() => '?').join(',')})`,
    [gymId, ...roots]);
  const eventIds = events.map((e: any) => Number(e.id));
  const attempts: any[] = eventIds.length === 0 ? [] : (await db.query<any>(
    `SELECT billing_event_id, method, status, created_at, completed_at
       FROM payment_requests WHERE gym_id = ? AND billing_event_id IN (${eventIds.map(() => '?').join(',')})`,
    [gymId, ...eventIds])).rows;

  const eventsByRoot = new Map<number, EventFact[]>();
  const rootOfEvent = new Map<number, number>();
  for (const e of events) {
    const root = Number(e.root);
    rootOfEvent.set(Number(e.id), root);
    const list = eventsByRoot.get(root) ?? [];
    list.push({
      id: Number(e.id), billingDate: iso(e.billing_date)?.slice(0, 10) ?? null,
      onSchedule: Number(e.on_schedule) === 1, eventType: String(e.event_type),
    });
    eventsByRoot.set(root, list);
  }
  const attemptsByRoot = new Map<number, AttemptFact[]>();
  for (const a of attempts) {
    const root = rootOfEvent.get(Number(a.billing_event_id));
    if (root == null) continue;
    const list = attemptsByRoot.get(root) ?? [];
    list.push({
      billingEventId: Number(a.billing_event_id), method: (a.method ?? 'provider') as AttemptFact['method'],
      status: String(a.status), createdAt: iso(a.created_at) as string, completedAt: iso(a.completed_at),
    });
    attemptsByRoot.set(root, list);
  }

  for (const [root, umIds] of rootToUms) {
    const derived = deriveBilling(eventsByRoot.get(root) ?? [], attemptsByRoot.get(root) ?? []);
    for (const umId of umIds) out.set(umId, derived);
  }
  return out;
}

/** The rows with the four values replaced by the derived ones where a ProductSet owns the billing. */
export async function withDerivedBilling<T extends DerivedBillingRow>(gymId: string, rows: T[]): Promise<T[]> {
  if (rows.length === 0) return rows;
  const derived = await loadDerivedBilling(gymId, rows.map((r) => Number(r.id)));
  // #1325 PR 3c: the columns are gone, so a row no set projects (a Draft, a
  // pending one) reports the four values as empty rather than undefined.
  const none: DerivedBilling = { next_billing_date: null, last_billed_at: null, failed_attempts: 0, last_failed_at: null };
  return rows.map((r) => ({ ...r, ...none, ...(derived.get(Number(r.id)) ?? {}) }));
}
