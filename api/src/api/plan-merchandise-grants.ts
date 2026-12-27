/**
 * #4206 stage 3 — Merchandise a Membership Plan includes: its delivery instances (the rules are
 * `domain/merchandiseDelivery.ts`, shared with a bought Merchandise Product).
 *
 * The one writer of `plan_merchandise_grants` and of the Delivery History entries that belong to one
 * (`merchandise_delivery_entries.plan_merchandise_grant_id`). Four of its answers are the rule:
 *
 *  - **A grant is made when the plan becomes the member's**: `grantPlanMerchandise()` runs at the end
 *    of `activateWithEvents()` (the payment's confirmation or a free activation) for every billable
 *    plan of the set whose assignment is running, one grant per Merchandise line of the plan snapshot,
 *    for the line's member (`assigned_member_id`, so an Individual line split per beneficiary is one
 *    grant each) or, for a line no member is named on (a Shared / Family one), the plan's owner. A
 *    line the member already owns (`already_owned`, One per Member) grants nothing. Since stage 5 a
 *    Merchandise Product a standing Promotion of the plan grants (its application's
 *    `plan_promotion_oneoff_product_snapshots` row, read through `promotionHolderSql()`) and the
 *    plan carries no line for is one grant too, to the plan's owner, recording its `promotion_id`;
 *    a Product the plan has a line for stays that line's single grant.
 *  - **A grant is idempotent and follows its plan across edits**: `UNIQUE (assignment, product,
 *    member, grant_source_key)` (the Promotion, 0 for the plan's line) makes a repeated activation add nothing, and when an edit opens a new assignment on a
 *    copy of the plan snapshot, the grant of the plan it was copied from (`copied_from_plan_snapshot_id`)
 *    is moved onto the new assignment rather than granted again, history and all. A different plan, or
 *    the same plan added a second time, is a new grant.
 *  - **The quantity and name are frozen when the grant is made**; a later edit of the line moves
 *    neither.
 *  - **Cancelling the plan settles its open grants** (`settlePlanMerchandiseOnCancel()`, from
 *    `closeAssignment()` and the immediate cancellation's commit): nothing delivered → `canceled`,
 *    something delivered → `closed` with a closure entry. A superseded assignment (replaced by a
 *    successor) is left alone. Nothing here touches a payment, a Billing Event or a refund.
 */
import type { Tx } from '../infra/db';
import { everyMember, type MemberScope } from '../infra/memberScope';
import { db } from '../infra/db';
import { RUNNING_ASSIGNMENT_STATUSES_SQL } from '../domain/assignmentStatus';
import {
  decideClose, decideDelivery, isOpenDeliveryStatus, MERCHANDISE_PRODUCT_TYPE, remainingQuantity,
  type DeliveryRefusal, type DeliveryStatus,
} from '../domain/merchandiseDelivery';
import { promotionHolderSql } from './plan-snapshot-lines';
import { deliverySummary, type DeliveryEntry, type DeliverySummary } from './merchandise-deliveries';

type Conn = Pick<Tx, 'query'>;

/** How far back a plan snapshot's copy lineage is followed (a chain of edits). */
const MAX_LINEAGE_DEPTH = 50;

/** A plan grant's delivered quantity: the sum of its `delivery` entries. */
export function planGrantDeliveredSql(grantIdExpr: string): string {
  return `(SELECT COALESCE(SUM(mde.quantity), 0) FROM merchandise_delivery_entries mde
            WHERE mde.plan_merchandise_grant_id = ${grantIdExpr} AND mde.entry_type = 'delivery')`;
}

interface GrantLine {
  snapshot_id: number;
  anchor_id: number;
  product_id: number;
  item_name: string;
  quantity: number;
  member_id: number;
  /** #4206 stage 5: the Promotion that granted it, `null` for the plan's own line. */
  promotion_id: number | null;
}

/** The plan snapshots `snapshotId` was copied from, nearest first. */
async function lineageOf(conn: Conn, gymId: string, snapshotId: number): Promise<number[]> {
  const out: number[] = [];
  let current: number | null = snapshotId;
  for (let depth = 0; current != null && depth < MAX_LINEAGE_DEPTH; depth++) {
    const res: { rows: Array<{ copied_from_plan_snapshot_id: number | null }> } = await conn.query(
      'SELECT copied_from_plan_snapshot_id FROM plan_snapshots WHERE id = ? AND gym_id = ?', [current, gymId]);
    const next: number | null = res.rows[0]?.copied_from_plan_snapshot_id != null ? Number(res.rows[0].copied_from_plan_snapshot_id) : null;
    if (next == null || out.includes(next)) break;
    out.push(next);
    current = next;
  }
  return out;
}

/**
 * Grants every Merchandise item the billable plans of the (just activated) Product Set include, to
 * the member each line names. Answers how many grants were created or carried over.
 */
export async function grantPlanMerchandise(
  tx: Conn, gymId: string, productSetId: number, actor: string | null,
): Promise<number> {
  const { rows: planRows } = await tx.query<any>(
    `SELECT s.id AS snapshot_id, s.anchor_plan_snapshot_id AS anchor_id, l.product_id, l.item_name, l.quantity,
            COALESCE(l.assigned_member_id, s.member_id) AS member_id, NULL AS promotion_id
       FROM product_set_plan_snapshots psj
       JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id AND s.gym_id = ?
       JOIN plan_snapshots a ON a.id = s.anchor_plan_snapshot_id
       JOIN plan_oneoff_snapshots l ON l.plan_snapshot_id = s.id
      WHERE psj.product_set_id = ? AND psj.entitlement_only = 0
        AND a.assignment_status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL})
        AND l.item_type = '${MERCHANDISE_PRODUCT_TYPE}' AND l.already_owned = 0
      ORDER BY psj.id, l.id`,
    [gymId, productSetId]);
  // #4206 stage 5: a Merchandise Product a standing Promotion of the plan grants and the plan
  // carries no line for — an item the member receives only through the Promotion. One grant, to the
  // plan's owner, at the grant's own quantity (what the billing engine bills for it: one item, no
  // member). A Product the plan has a line for is that line's grant (the Promotion prices it).
  const { rows: promoRows } = await tx.query<any>(
    `SELECT s.id AS snapshot_id, s.anchor_plan_snapshot_id AS anchor_id, g.product_id, g.product_name AS item_name,
            g.quantity, s.member_id, pps.promotion_id
       FROM product_set_plan_snapshots psj
       JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id AND s.gym_id = ?
       JOIN plan_snapshots a ON a.id = s.anchor_plan_snapshot_id
       JOIN plan_promotion_snapshots pps
         ON pps.plan_snapshot_id = ${promotionHolderSql('s.id')} AND pps.gym_id = s.gym_id AND pps.status = 'applied'
       JOIN plan_promotion_oneoff_product_snapshots g ON g.plan_promotion_snapshot_id = pps.id
      WHERE psj.product_set_id = ? AND psj.entitlement_only = 0
        AND a.assignment_status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL})
        AND g.item_type = '${MERCHANDISE_PRODUCT_TYPE}' AND g.product_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM plan_oneoff_snapshots l
                         WHERE l.plan_snapshot_id = s.id AND l.product_id = g.product_id)
      ORDER BY psj.id, pps.id, g.id`,
    [gymId, productSetId]);
  let granted = 0;
  for (const raw of [...planRows, ...promoRows]) {
    const line: GrantLine = {
      snapshot_id: Number(raw.snapshot_id), anchor_id: Number(raw.anchor_id), product_id: Number(raw.product_id),
      item_name: String(raw.item_name), quantity: Math.max(1, Number(raw.quantity) || 1), member_id: Number(raw.member_id),
      promotion_id: raw.promotion_id != null ? Number(raw.promotion_id) : null,
    };
    const { rows: existing } = await tx.query<{ id: number }>(
      `SELECT id FROM plan_merchandise_grants
        WHERE gym_id = ? AND anchor_plan_snapshot_id = ? AND product_id = ? AND member_id = ? AND grant_source_key = ?`,
      [gymId, line.anchor_id, line.product_id, line.member_id, line.promotion_id ?? 0]);
    if (existing[0]) continue;
    if (await carryOver(tx, gymId, line, actor)) { granted++; continue; }
    const { rows: inserted } = await tx.query<any>(
      `INSERT IGNORE INTO plan_merchandise_grants
         (gym_id, anchor_plan_snapshot_id, member_id, product_id, promotion_id, product_name, quantity, delivery_status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [gymId, line.anchor_id, line.member_id, line.product_id, line.promotion_id, line.item_name, line.quantity, actor]);
    if (Number((inserted as any)?.affectedRows ?? 0) > 0) granted++;
  }
  return granted;
}

/**
 * An edit opened a new assignment on a copy of the plan: the grant the plan it was copied from made
 * for this Product and member moves onto the new assignment (one grant, one history).
 */
async function carryOver(tx: Conn, gymId: string, line: GrantLine, actor: string | null): Promise<boolean> {
  const lineage = await lineageOf(tx, gymId, line.snapshot_id);
  if (lineage.length === 0) return false;
  const marks = lineage.map(() => '?').join(', ');
  const { rows } = await tx.query<{ id: number }>(
    `SELECT g.id FROM plan_merchandise_grants g
      WHERE g.gym_id = ? AND g.product_id = ? AND g.member_id = ? AND g.grant_source_key = ?
        AND g.anchor_plan_snapshot_id <> ?
        AND g.anchor_plan_snapshot_id IN (SELECT ps.anchor_plan_snapshot_id FROM plan_snapshots ps WHERE ps.id IN (${marks}))
      ORDER BY g.id DESC LIMIT 1 FOR UPDATE`,
    [gymId, line.product_id, line.member_id, line.promotion_id ?? 0, line.anchor_id, ...lineage]);
  if (!rows[0]) return false;
  await tx.query(
    `UPDATE plan_merchandise_grants SET anchor_plan_snapshot_id = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
      WHERE id = ? AND gym_id = ?`,
    [line.anchor_id, actor, Number(rows[0].id), gymId]);
  return true;
}

interface GrantState {
  id: number;
  deliveryStatus: string;
  purchased: number;
  delivered: number;
}

async function readGrant(conn: Conn, gymId: string, grantId: number, lock: boolean): Promise<GrantState | null> {
  if (lock) {
    const { rows } = await conn.query<{ id: number }>(
      'SELECT id FROM plan_merchandise_grants WHERE id = ? AND gym_id = ? FOR UPDATE', [grantId, gymId]);
    if (!rows[0]) return null;
  }
  const { rows } = await conn.query<any>(
    `SELECT g.id, g.delivery_status, g.quantity, ${planGrantDeliveredSql('g.id')} AS delivered
       FROM plan_merchandise_grants g WHERE g.id = ? AND g.gym_id = ?`,
    [grantId, gymId]);
  const r = rows[0];
  if (!r) return null;
  return { id: Number(r.id), deliveryStatus: r.delivery_status, purchased: Number(r.quantity) || 1, delivered: Number(r.delivered) || 0 };
}

async function setGrantStatus(tx: Conn, gymId: string, grantId: number, status: DeliveryStatus, actor: string | null) {
  await tx.query(
    `UPDATE plan_merchandise_grants SET delivery_status = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
      WHERE id = ? AND gym_id = ?`,
    [status, actor, grantId, gymId]);
}

async function insertClosure(tx: Conn, gymId: string, grantId: number, undelivered: number, actor: string | null) {
  await tx.query(
    `INSERT INTO merchandise_delivery_entries (gym_id, plan_merchandise_grant_id, entry_type, undelivered_quantity, created_by)
     VALUES (?, ?, 'closure', ?, ?)`,
    [gymId, grantId, undelivered, actor]);
}

type GrantOutcome =
  | { ok: true; summary: DeliverySummary }
  | DeliveryRefusal
  | { ok: false; http: 404; code: 'not_found'; message: string };

const NOT_FOUND = { ok: false as const, http: 404 as const, code: 'not_found' as const, message: 'Merchandise grant not found' };

/** Deliver a plan grant: one `delivery` entry under the grant's lock, then the status it gives. */
export async function recordPlanGrantDelivery(
  tx: Conn, gymId: string, grantId: number,
  body: { mode: unknown; quantity: unknown; expected_delivered_quantity: unknown }, actor: string | null,
): Promise<GrantOutcome> {
  const state = await readGrant(tx, gymId, grantId, true);
  if (!state) return NOT_FOUND;
  const decision = decideDelivery({
    deliveryStatus: state.deliveryStatus, purchased: state.purchased, delivered: state.delivered,
    expectedDelivered: body.expected_delivered_quantity, mode: body.mode, quantity: body.quantity,
  });
  if (!decision.ok) return decision;
  await tx.query(
    `INSERT INTO merchandise_delivery_entries (gym_id, plan_merchandise_grant_id, entry_type, quantity, created_by)
     VALUES (?, ?, 'delivery', ?, ?)`,
    [gymId, state.id, decision.quantity, actor]);
  await setGrantStatus(tx, gymId, state.id, decision.nextStatus, actor);
  return { ok: true, summary: deliverySummary(decision.nextStatus, state.purchased, decision.deliveredAfter) };
}

/** Close Delivery on a plan grant: one `closure` entry naming the units left undelivered, then `closed`. */
export async function closePlanGrantDelivery(
  tx: Conn, gymId: string, grantId: number, expectedDelivered: unknown, actor: string | null,
): Promise<GrantOutcome> {
  const state = await readGrant(tx, gymId, grantId, true);
  if (!state) return NOT_FOUND;
  const decision = decideClose({
    deliveryStatus: state.deliveryStatus, purchased: state.purchased, delivered: state.delivered, expectedDelivered,
  });
  if (!decision.ok) return decision;
  await insertClosure(tx, gymId, state.id, decision.undelivered, actor);
  await setGrantStatus(tx, gymId, state.id, 'closed', actor);
  return { ok: true, summary: deliverySummary('closed', state.purchased, state.delivered) };
}

/**
 * The plan `assignmentId` was cancelled: each of its grants still awaiting delivery ends — `canceled`
 * when nothing was delivered, `closed` (with a closure entry) when something was. Idempotent: a grant
 * already ended is left as it is. Answers how many grants it ended.
 */
export async function settlePlanMerchandiseOnCancel(
  tx: Conn, gymId: string, assignmentId: number, actor: string | null,
): Promise<number> {
  const { rows } = await tx.query<{ id: number }>(
    `SELECT id FROM plan_merchandise_grants
      WHERE gym_id = ? AND anchor_plan_snapshot_id = ? AND delivery_status IN ('pending','partially_delivered')
      ORDER BY id FOR UPDATE`,
    [gymId, assignmentId]);
  let ended = 0;
  for (const r of rows) {
    const state = await readGrant(tx, gymId, Number(r.id), false);
    if (!state || !isOpenDeliveryStatus(state.deliveryStatus)) continue;
    if (state.delivered <= 0) {
      await setGrantStatus(tx, gymId, state.id, 'canceled', actor);
    } else {
      await insertClosure(tx, gymId, state.id, remainingQuantity(state.purchased, state.delivered), actor);
      await setGrantStatus(tx, gymId, state.id, 'closed', actor);
    }
    ended++;
  }
  return ended;
}

export interface PlanMerchandiseGrant extends DeliverySummary {
  id: number;
  user_membership_id: number;
  member_id: number;
  member_name: string | null;
  product_id: number;
  product_name: string;
  granted_at: string | null;
  /** #4206 stage 5: `promotion` when a Promotion applied to the plan granted it, else `plan`. */
  grant_origin: 'plan' | 'promotion';
  promotion_id: number | null;
  promotion_name: string | null;
}

const GRANT_SELECT = `
  SELECT g.id, g.anchor_plan_snapshot_id, g.member_id, m.name AS member_name, g.product_id, g.product_name,
         g.promotion_id, pr.name AS promotion_name,
         g.quantity, g.delivery_status, g.granted_at, ${planGrantDeliveredSql('g.id')} AS delivered
    FROM plan_merchandise_grants g
    LEFT JOIN members m ON m.id = g.member_id AND m.gym_id = g.gym_id
    LEFT JOIN promotions pr ON pr.id = g.promotion_id`;

function toGrant(r: any): PlanMerchandiseGrant {
  const purchased = Number(r.quantity) || 1;
  return {
    id: Number(r.id),
    user_membership_id: Number(r.anchor_plan_snapshot_id),
    member_id: Number(r.member_id),
    member_name: r.member_name ?? null,
    product_id: Number(r.product_id),
    product_name: r.product_name,
    granted_at: r.granted_at ? new Date(r.granted_at).toISOString() : null,
    grant_origin: r.promotion_id != null ? 'promotion' : 'plan',
    promotion_id: r.promotion_id != null ? Number(r.promotion_id) : null,
    promotion_name: r.promotion_name ?? null,
    ...deliverySummary(r.delivery_status, purchased, Number(r.delivered) || 0),
  };
}

/** The Merchandise grants of one plan assignment, in grant order. */
export async function loadPlanMerchandiseGrants(
  gymId: string, assignmentId: number, inScope: MemberScope = everyMember,
): Promise<PlanMerchandiseGrant[]> {
  const { rows } = await db.query<any>(
    `${GRANT_SELECT} WHERE g.gym_id = ? AND g.anchor_plan_snapshot_id = ? AND ${inScope('g.member_id')} ORDER BY g.id`, [gymId, assignmentId]);
  return rows.map(toGrant);
}

/** One plan grant's Delivery History (oldest first) with its summary; `null` when the grant is not the gym's. */
export async function loadPlanGrantHistory(
  gymId: string, grantId: number,
): Promise<(PlanMerchandiseGrant & { entries: DeliveryEntry[] }) | null> {
  const { rows } = await db.query<any>(`${GRANT_SELECT} WHERE g.gym_id = ? AND g.id = ?`, [gymId, grantId]);
  if (!rows[0]) return null;
  const { rows: entries } = await db.query<any>(
    `SELECT id, entry_type, quantity, undelivered_quantity, created_at, created_by
       FROM merchandise_delivery_entries WHERE gym_id = ? AND plan_merchandise_grant_id = ? ORDER BY id`,
    [gymId, grantId]);
  return {
    ...toGrant(rows[0]),
    entries: entries.map((r: any) => ({
      id: Number(r.id),
      entry_type: r.entry_type,
      quantity: r.quantity == null ? null : Number(r.quantity),
      undelivered_quantity: r.undelivered_quantity == null ? null : Number(r.undelivered_quantity),
      created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
      created_by: r.created_by ?? null,
    })),
  };
}

export interface HomePlanMerchandiseRow extends PlanMerchandiseGrant {
  origin: 'plan';
  plan_owner_member_id: number;
}

/** Home → Merchandise: every plan grant of the gym still awaiting delivery, oldest grant first. */
export async function loadPlanMerchandiseAwaitingDelivery(gymId: string, inScope: MemberScope = everyMember): Promise<HomePlanMerchandiseRow[]> {
  const { rows } = await db.query<any>(
    `SELECT q.*, a.member_id AS plan_owner_member_id FROM (${GRANT_SELECT}
       WHERE g.gym_id = ? AND g.delivery_status IN ('pending','partially_delivered') AND m.deleted_at IS NULL AND ${inScope('m.id')}) q
       JOIN plan_snapshots a ON a.id = q.anchor_plan_snapshot_id
      ORDER BY q.granted_at, q.id`,
    [gymId]);
  return rows.map((r: any) => ({ ...toGrant(r), origin: 'plan' as const, plan_owner_member_id: Number(r.plan_owner_member_id) }));
}

/**
 * #4206 stage 3 — the Merchandise grants of the plans that were already running before grants
 * existed (`npm run merchandise:grant-plans`). Runs `grantPlanMerchandise()` for every Active
 * Product Set, each in its own transaction; a dry run rolls each one back after counting. Repeatable:
 * a second run grants nothing. Every grant starts `pending`, with no history.
 */
export async function backfillPlanMerchandiseGrants(opts: {
  execute: boolean; log?: (line: string) => void;
}): Promise<{ sets: number; granted: number }> {
  const { rows } = await db.query<{ id: number; gym_id: string }>(
    "SELECT id, gym_id FROM product_sets WHERE status = 'active' ORDER BY id");
  let granted = 0;
  for (const set of rows) {
    const rollback = new Error('dry run');
    let n = 0;
    try {
      await db.transaction(async (tx) => {
        n = await grantPlanMerchandise(tx, set.gym_id, Number(set.id), 'System');
        if (!opts.execute) throw rollback;
      });
    } catch (err) {
      if (err !== rollback) throw err;
    }
    if (n > 0) opts.log?.(`product set ${set.id} (gym ${set.gym_id}): ${n} grant(s)`);
    granted += n;
  }
  return { sets: rows.length, granted };
}
