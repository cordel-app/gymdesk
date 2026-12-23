/**
 * #4712 — the latest payment of each plan and recurring Product line of a Product Set view, for the
 * Members App's *View last payment*. A payment is a Billing Event that collected money (persisted
 * status `paid`, a refunded one included) and that the caller may read on the Payments tab
 * (`billingEventReadSql()`): a covered family member who does not pay gets `null`, never the payer's
 * event. Each also gets its next scheduled Billing Event that charges something (`next_payment`): the
 * forecast projects the plan and knows neither what was pre-paid (#4696) nor a member with no plan.
 * Which plan or line an event is for is `chargedItemsOf()`'s answer; nothing is written or priced.
 */
import { db } from '../infra/db';
import { EXECUTION_DATE_SQL, PAST_PAYMENTS_ORDER_SQL } from '../domain/pastPaymentsQuery';
import { chargedItemsOf, type CarriedLine, type CarriedPlan, type ChargedEvent, type ChargedLine } from '../domain/lastPayment';
import { planNameSql, snapshotPlanNameSql } from '../domain/planDisplayName';
import { billingEventReadSql, memberFinancialReadScope } from './family-add-rights';

/** A payment as the page opens it: its Billing Event and the day the Payments tab lists it under. */
export interface LastPaymentRef { billing_event_id: number; date: string }

/** The next scheduled Billing Event of a plan or line: its day and the whole amount it will charge. */
export interface NextPaymentRef { date: string; amount: number }

interface View { plans: Array<{ user_membership_id: number | null }>; lines: Array<{ line_ref: number }> }
type WithPayments<V extends View> = Omit<V, 'plans' | 'lines'> & {
  plans: Array<V['plans'][number] & { last_payment: LastPaymentRef | null; next_payment: NextPaymentRef | null }>;
  lines: Array<V['lines'][number] & { last_payment: LastPaymentRef | null; next_payment: NextPaymentRef | null }>;
};

const marks = (ids: readonly unknown[]): string => ids.map(() => '?').join(', ');
const num = (v: unknown): number | null => (v == null ? null : Number(v));

/** `view` with the payments of every plan and line; `null` where there is none the caller may open. */
export async function withLastPayments<V extends View>(gymId: string, memberId: number, view: V): Promise<WithPayments<V>> {
  const assignmentIds = view.plans.map((p) => p.user_membership_id).filter((id): id is number => id != null);
  const found = await loadPayments(gymId, memberId, assignmentIds, [...new Set(view.lines.map((l) => l.line_ref))]);
  return {
    ...view,
    plans: view.plans.map((p) => ({
      ...p,
      last_payment: p.user_membership_id == null ? null : found.plans.get(p.user_membership_id) ?? null,
      next_payment: p.user_membership_id == null ? null : found.nextPlans.get(p.user_membership_id) ?? null,
    })),
    lines: view.lines.map((l) => ({
      ...l, last_payment: found.lines.get(l.line_ref) ?? null, next_payment: found.next.get(l.line_ref) ?? null,
    })),
  };
}

async function loadPayments(gymId: string, memberId: number, assignmentIds: number[], refs: number[]) {
  const plans = new Map<number, LastPaymentRef>();
  const lines = new Map<number, LastPaymentRef>();
  const next = new Map<number, NextPaymentRef>();
  const nextPlans = new Map<number, NextPaymentRef>();
  const setIds = await setsCarrying(gymId, assignmentIds, refs);
  if (setIds.length === 0) return { plans, lines, next, nextPlans };

  const scope = billingEventReadSql(await memberFinancialReadScope(db, gymId, memberId));
  const { rows } = await db.query<any>(
    `SELECT be.id, be.product_set_id, be.status, be.amount AS event_amount, DATE_FORMAT(${EXECUTION_DATE_SQL}, '%Y-%m-%d') AS date,
            bel.kind, bel.source, bel.product_id, bel.item_name, bel.line_key, bel.schedule_id, bel.amount
       FROM billing_events be
       JOIN billing_event_lines bel ON bel.billing_event_id = be.id AND bel.gym_id = be.gym_id
      WHERE be.gym_id = ? AND be.product_set_id IN (${marks(setIds)}) 
        AND (be.status = 'paid' OR (be.status = 'scheduled' AND ${EXECUTION_DATE_SQL} >= UTC_DATE()))
        AND be.event_type <> 'card_verification' AND ${scope.sql}
      ORDER BY ${PAST_PAYMENTS_ORDER_SQL}, bel.id`,
    [gymId, ...setIds, ...scope.params]);
  if (rows.length === 0) return { plans, lines, next, nextPlans };

  const carriedPlans = await loadCarriedPlans(gymId, setIds);
  const carriedLines = await loadCarriedLines(gymId, setIds);
  // Newest first, as Past Payments lists them.
  const events = new Map<number, ChargedEvent & { lines: ChargedLine[]; scheduled: boolean; amount: number }>();
  for (const r of rows) {
    const id = Number(r.id);
    const setId = Number(r.product_set_id);
    const event = events.get(id) ?? {
      id, date: String(r.date), lines: [], scheduled: r.status === 'scheduled', amount: Number(r.event_amount),
      plans: carriedPlans.get(setId) ?? [], recurring: carriedLines.get(setId) ?? [],
    };
    event.lines.push({
      kind: r.kind, source: r.source ?? null, productId: num(r.product_id), itemName: r.item_name,
      lineKey: r.line_key ?? null, scheduleId: num(r.schedule_id), amount: Number(r.amount),
    });
    events.set(id, event);
  }
  for (const event of events.values()) {
    const charged = chargedItemsOf(event);
    if (event.scheduled) {
      // Newest first: the last one written is the nearest.
      const upcoming = { date: event.date, amount: event.amount };
      for (const id of charged.assignments) nextPlans.set(id, upcoming);
      for (const id of charged.lineRefs) next.set(id, upcoming);
      continue;
    }
    const ref = { billing_event_id: event.id, date: event.date };
    for (const id of charged.assignments) if (!plans.has(id)) plans.set(id, ref);
    for (const id of charged.lineRefs) if (!lines.has(id)) lines.set(id, ref);
  }
  return { plans, lines, next, nextPlans };
}

/** Every version that carries one of the assignments or lines. */
async function setsCarrying(gymId: string, assignmentIds: number[], refs: number[]): Promise<number[]> {
  const ids = new Set<number>();
  if (assignmentIds.length > 0) {
    const { rows } = await db.query<any>(
      `SELECT DISTINCT j.product_set_id AS id
         FROM plan_snapshots s JOIN product_set_plan_snapshots j ON j.plan_snapshot_id = s.id
        WHERE s.gym_id = ? AND s.anchor_plan_snapshot_id IN (${marks(assignmentIds)})`, [gymId, ...assignmentIds]);
    for (const r of rows) ids.add(Number(r.id));
  }
  if (refs.length > 0) {
    const { rows } = await db.query<any>(
      `SELECT DISTINCT j.product_set_id AS id
         FROM product_periodical_snapshots s
         JOIN product_set_periodical_snapshots j ON j.product_periodical_snapshot_id = s.id
        WHERE s.gym_id = ? AND COALESCE(s.line_ref, s.source_id) IN (${marks(refs)})`, [gymId, ...refs]);
    for (const r of rows) ids.add(Number(r.id));
  }
  return [...ids];
}

/** The plans each version billed (one it only entitles is not billed by it), with the names a fee line may carry. */
async function loadCarriedPlans(gymId: string, setIds: number[]): Promise<Map<number, CarriedPlan[]>> {
  const { rows } = await db.query<any>(
    `SELECT j.product_set_id, s.anchor_plan_snapshot_id AS anchor_id,
            ${planNameSql('mp')} AS plan_name, ${snapshotPlanNameSql('s')} AS snapshot_name
       FROM product_set_plan_snapshots j
       JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
       LEFT JOIN membership_plans mp ON mp.id = s.membership_plan_id AND mp.gym_id = s.gym_id
      WHERE s.gym_id = ? AND j.product_set_id IN (${marks(setIds)})
        AND j.entitlement_only = 0 AND s.anchor_plan_snapshot_id IS NOT NULL`, [gymId, ...setIds]);
  const out = new Map<number, CarriedPlan[]>();
  for (const r of rows) {
    const list = out.get(Number(r.product_set_id)) ?? [];
    list.push({ assignmentId: Number(r.anchor_id), names: [r.plan_name, r.snapshot_name].filter(Boolean) });
    out.set(Number(r.product_set_id), list);
  }
  return out;
}

/** The recurring Product lines each version carried. */
async function loadCarriedLines(gymId: string, setIds: number[]): Promise<Map<number, CarriedLine[]>> {
  const { rows } = await db.query<any>(
    `SELECT j.product_set_id, COALESCE(s.line_ref, s.source_id) AS line_ref, s.product_id, s.schedule_id,
            DATE_FORMAT(s.starts_at, '%Y-%m-%d') AS starts_on, DATE_FORMAT(s.ends_at, '%Y-%m-%d') AS ends_on
       FROM product_set_periodical_snapshots j
       JOIN product_periodical_snapshots s ON s.id = j.product_periodical_snapshot_id
      WHERE s.gym_id = ? AND j.product_set_id IN (${marks(setIds)}) AND s.source_id IS NOT NULL`, [gymId, ...setIds]);
  const out = new Map<number, CarriedLine[]>();
  for (const r of rows) {
    const list = out.get(Number(r.product_set_id)) ?? [];
    list.push({
      lineRef: Number(r.line_ref), productId: Number(r.product_id), scheduleId: num(r.schedule_id),
      startsOn: r.starts_on ?? null, endsOn: r.ends_on ?? null,
    });
    out.set(Number(r.product_set_id), list);
  }
  return out;
}
