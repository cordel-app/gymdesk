/**
 * #4206 — the I/O half of a bought Merchandise Product's delivery (the rules are
 * `domain/merchandiseDelivery.ts`).
 *
 * The one writer of `merchandise_delivery_entries` and of `product_oneoff_snapshots.delivery_status`
 * after a purchase is paid (the paid write itself sets `pending`, `purchase-writer.ts`). Every write
 * locks the purchase's snapshot row first (`lockPurchase()`), then reads the delivered quantity from
 * the history under that lock, so two submissions of the same delivery serialise and the second one
 * is judged against what the first recorded (`expected_delivered_quantity`, `delivery_changed`).
 * Nothing here reads or writes a payment, a Billing Event or a refund.
 */
import type { Tx } from '../infra/db';
import { everyMember, type MemberScope } from '../infra/memberScope';
import { db } from '../infra/db';
import { lockPurchase } from './purchase-writer';
import {
  decideClose, decideDelivery, isOpenDeliveryStatus, MERCHANDISE_PRODUCT_TYPE, remainingQuantity,
  type DeliveryRefusal, type DeliveryStatus,
} from '../domain/merchandiseDelivery';

type Conn = Pick<Tx, 'query'>;

/** The delivered quantity of a snapshot: the sum of its `delivery` entries. */
export function deliveredQuantitySql(snapshotIdExpr: string): string {
  return `(SELECT COALESCE(SUM(mde.quantity), 0) FROM merchandise_delivery_entries mde
            WHERE mde.product_oneoff_snapshot_id = ${snapshotIdExpr} AND mde.entry_type = 'delivery')`;
}

export interface DeliveryState {
  snapshotId: number;
  deliveryStatus: string | null;
  purchased: number;
  delivered: number;
}

/** A member's purchase's delivery, read in `conn` (under the caller's lock when it holds one). */
async function readState(conn: Conn, gymId: string, memberId: number, purchaseId: number): Promise<DeliveryState | null> {
  const { rows } = await conn.query<any>(
    `SELECT s.id, s.delivery_status, s.quantity, ${deliveredQuantitySql('s.id')} AS delivered
       FROM product_oneoff_snapshots s
      WHERE s.gym_id = ? AND s.member_id = ? AND s.source_id = ?`,
    [gymId, memberId, purchaseId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    snapshotId: Number(r.id),
    deliveryStatus: r.delivery_status ?? null,
    purchased: Number(r.quantity) || 1,
    delivered: Number(r.delivered) || 0,
  };
}

export interface DeliverySummary {
  delivery_status: DeliveryStatus;
  purchased_quantity: number;
  delivered_quantity: number;
  remaining_quantity: number;
}

export function deliverySummary(status: DeliveryStatus, purchased: number, delivered: number): DeliverySummary {
  return {
    delivery_status: status,
    purchased_quantity: purchased,
    delivered_quantity: delivered,
    remaining_quantity: remainingQuantity(purchased, delivered),
  };
}

type WriteOutcome = { ok: true; summary: DeliverySummary } | DeliveryRefusal | { ok: false; http: 404; code: 'not_found'; message: string };

const NOT_FOUND = { ok: false as const, http: 404 as const, code: 'not_found' as const, message: 'Purchase not found' };

async function lockedState(tx: Conn, gymId: string, memberId: number, purchaseId: number): Promise<DeliveryState | null> {
  if (!(await lockPurchase(tx, gymId, memberId, purchaseId))) return null;
  return readState(tx, gymId, memberId, purchaseId);
}

async function setStatus(tx: Conn, snapshotId: number, status: DeliveryStatus, actor: string | null): Promise<void> {
  await tx.query(
    'UPDATE product_oneoff_snapshots SET delivery_status = ?, modified_at = ?, modified_by = ? WHERE id = ?',
    [status, new Date(), actor, snapshotId],
  );
}

/** Deliver: one `delivery` entry, then the status the new delivered quantity gives. */
export async function recordDelivery(
  tx: Conn, gymId: string, memberId: number, purchaseId: number,
  body: { mode: unknown; quantity: unknown; expected_delivered_quantity: unknown }, actor: string | null,
): Promise<WriteOutcome> {
  const state = await lockedState(tx, gymId, memberId, purchaseId);
  if (!state) return NOT_FOUND;
  const decision = decideDelivery({
    deliveryStatus: state.deliveryStatus, purchased: state.purchased, delivered: state.delivered,
    expectedDelivered: body.expected_delivered_quantity, mode: body.mode, quantity: body.quantity,
  });
  if (!decision.ok) return decision;
  await tx.query(
    `INSERT INTO merchandise_delivery_entries (gym_id, product_oneoff_snapshot_id, entry_type, quantity, created_by)
     VALUES (?, ?, 'delivery', ?, ?)`,
    [gymId, state.snapshotId, decision.quantity, actor],
  );
  await setStatus(tx, state.snapshotId, decision.nextStatus, actor);
  return { ok: true, summary: deliverySummary(decision.nextStatus, state.purchased, decision.deliveredAfter) };
}

/** Close Delivery: one `closure` entry naming the units left undelivered, then `closed`. */
export async function closeDelivery(
  tx: Conn, gymId: string, memberId: number, purchaseId: number,
  expectedDelivered: unknown, actor: string | null,
): Promise<WriteOutcome> {
  const state = await lockedState(tx, gymId, memberId, purchaseId);
  if (!state) return NOT_FOUND;
  const decision = decideClose({
    deliveryStatus: state.deliveryStatus, purchased: state.purchased, delivered: state.delivered,
    expectedDelivered,
  });
  if (!decision.ok) return decision;
  await closeLocked(tx, gymId, state, decision.undelivered, actor);
  return { ok: true, summary: deliverySummary('closed', state.purchased, state.delivered) };
}

async function closeLocked(tx: Conn, gymId: string, state: DeliveryState, undelivered: number, actor: string | null) {
  await tx.query(
    `INSERT INTO merchandise_delivery_entries (gym_id, product_oneoff_snapshot_id, entry_type, undelivered_quantity, created_by)
     VALUES (?, ?, 'closure', ?, ?)`,
    [gymId, state.snapshotId, undelivered, actor],
  );
  await setStatus(tx, state.snapshotId, 'closed', actor);
}

/**
 * The staff Cancel of a paid purchase (the caller already holds the purchase lock): an open
 * Merchandise delivery is closed with it. Answers the units it left undelivered, or `null` when the
 * purchase had no open delivery (anything that is not Merchandise is untouched).
 */
export async function openDeliveryRemaining(tx: Conn, gymId: string, memberId: number, purchaseId: number): Promise<number | null> {
  const state = await readState(tx, gymId, memberId, purchaseId);
  if (!state || !isOpenDeliveryStatus(state.deliveryStatus)) return null;
  return remainingQuantity(state.purchased, state.delivered);
}

export async function closeDeliveryOnCancel(
  tx: Conn, gymId: string, memberId: number, purchaseId: number, actor: string | null,
): Promise<number | null> {
  const state = await readState(tx, gymId, memberId, purchaseId);
  if (!state || !isOpenDeliveryStatus(state.deliveryStatus)) return null;
  const undelivered = remainingQuantity(state.purchased, state.delivered);
  await closeLocked(tx, gymId, state, undelivered, actor);
  return undelivered;
}

export interface DeliveryEntry {
  id: number;
  entry_type: 'delivery' | 'closure';
  quantity: number | null;
  undelivered_quantity: number | null;
  created_at: string | null;
  created_by: string | null;
}

/** A member's purchase's Delivery History, oldest first, with its summary; `null` when the purchase has no delivery. */
export async function loadDeliveryHistory(
  gymId: string, memberId: number, purchaseId: number,
): Promise<(DeliverySummary & { entries: DeliveryEntry[] }) | null> {
  const state = await readState(db, gymId, memberId, purchaseId);
  if (!state || !state.deliveryStatus) return null;
  const { rows } = await db.query<any>(
    `SELECT id, entry_type, quantity, undelivered_quantity, created_at, created_by
       FROM merchandise_delivery_entries
      WHERE gym_id = ? AND product_oneoff_snapshot_id = ?
      ORDER BY id`,
    [gymId, state.snapshotId],
  );
  return {
    ...deliverySummary(state.deliveryStatus as DeliveryStatus, state.purchased, state.delivered),
    entries: rows.map((r: any) => ({
      id: Number(r.id),
      entry_type: r.entry_type,
      quantity: r.quantity == null ? null : Number(r.quantity),
      undelivered_quantity: r.undelivered_quantity == null ? null : Number(r.undelivered_quantity),
      created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
      created_by: r.created_by ?? null,
    })),
  };
}

/** Each purchase's delivery summary and the day its delivery ended (UTC), keyed by purchase id. */
export async function loadDeliverySummaries(
  gymId: string, memberId: number,
): Promise<Map<number, DeliverySummary & { ended_at: string | null }>> {
  const { rows } = await db.query<any>(
    `SELECT s.source_id, s.delivery_status, s.quantity, ${deliveredQuantitySql('s.id')} AS delivered,
            (SELECT MAX(e.created_at) FROM merchandise_delivery_entries e WHERE e.product_oneoff_snapshot_id = s.id) AS last_entry_at
       FROM product_oneoff_snapshots s
      WHERE s.gym_id = ? AND s.member_id = ? AND s.source_id IS NOT NULL AND s.delivery_status IS NOT NULL`,
    [gymId, memberId],
  );
  return new Map(rows.map((r: any) => [Number(r.source_id), {
    ...deliverySummary(r.delivery_status, Number(r.quantity) || 1, Number(r.delivered) || 0),
    ended_at: isOpenDeliveryStatus(r.delivery_status) || !r.last_entry_at ? null : new Date(r.last_entry_at).toISOString(),
  }]));
}

export interface HomeMerchandiseRow {
  purchase_id: number;
  member_id: number;
  member_name: string;
  product_name: string;
  purchased_at: string | null;
  delivery_status: DeliveryStatus;
  purchased_quantity: number;
  delivered_quantity: number;
  remaining_quantity: number;
}

/** Home → Merchandise: every paid Merchandise purchase of the gym still awaiting delivery, oldest purchase first. */
export async function loadMerchandiseAwaitingDelivery(gymId: string, inScope: MemberScope = everyMember): Promise<HomeMerchandiseRow[]> {
  const { rows } = await db.query<any>(
    `SELECT s.source_id, s.member_id, m.name AS member_name, s.product_name, s.purchased_at,
            s.delivery_status, s.quantity, ${deliveredQuantitySql('s.id')} AS delivered
       FROM product_oneoff_snapshots s
       JOIN members m ON m.id = s.member_id AND m.gym_id = s.gym_id AND m.deleted_at IS NULL
      WHERE s.gym_id = ? AND s.source_id IS NOT NULL AND s.status = 'active'
        AND s.product_type = '${MERCHANDISE_PRODUCT_TYPE}'
        AND s.delivery_status IN ('pending','partially_delivered') AND ${inScope('s.member_id')}
      ORDER BY s.purchased_at IS NULL, s.purchased_at, s.id`,
    [gymId],
  );
  return rows.map((r: any) => {
    const purchased = Number(r.quantity) || 1;
    const delivered = Number(r.delivered) || 0;
    return {
      purchase_id: Number(r.source_id),
      member_id: Number(r.member_id),
      member_name: r.member_name,
      product_name: r.product_name,
      purchased_at: r.purchased_at ? new Date(r.purchased_at).toISOString() : null,
      delivery_status: r.delivery_status,
      purchased_quantity: purchased,
      delivered_quantity: delivered,
      remaining_quantity: remainingQuantity(purchased, delivered),
    };
  });
}
