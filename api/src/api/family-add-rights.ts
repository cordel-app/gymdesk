import { db, Tx } from '../infra/db';
import { familyOwnerOnlyBody, familyOwnerOnlyPaymentsBody, mayAddPlansAndProducts, mayViewPayments } from '../domain/familyAddRights';
import { loadFamilyOwnerId, recordedPayerSql } from './payer-resolution';
import { financialReadScope, isFamilyViewer, paymentsReadSubject, type FinancialReadScope } from '../domain/familyViewer';

type Q = Pick<Tx, 'query'> | typeof db;

/** #2770: whether this Member may add a Membership Plan or a Product (the Family Owner, or a Member with no family). */
export async function memberMayAddPlansAndProducts(q: Q, gymId: string, memberId: number): Promise<boolean> {
  return mayAddPlansAndProducts(memberId, await loadFamilyOwnerId(q, gymId, memberId));
}

/**
 * #2770: answers `403 family_owner_only` and returns `true` when the Member may
 * not add; the caller then stops. Every Members App route that adds a Plan or a
 * Product calls it, so hiding the buttons is never the only enforcement.
 */
export async function refuseUnlessMayAdd(res: any, gymId: string, memberId: number): Promise<boolean> {
  if (await memberMayAddPlansAndProducts(db, gymId, memberId)) return false;
  res.status(403).json(familyOwnerOnlyBody());
  return true;
}

/** #2776: whether this Member may see the Payments tab (the Family Owner, or a Member with no family). */
export async function memberMayViewPayments(q: Q, gymId: string, memberId: number): Promise<boolean> {
  return mayViewPayments(memberId, await loadFamilyOwnerId(q, gymId, memberId));
}

/**
 * #4309: whose Payments and Purchases this Member reads — their own (#2776: the
 * Family Owner, or a Member with no family), the Family Owner's when they are a
 * Viewer, else `null`.
 */
export async function memberPaymentsReadSubject(q: Q, gymId: string, memberId: number): Promise<number | null> {
  const { rows } = await q.query<{ owner_id: number | null; is_owner: number; is_viewer: number }>(
    `SELECT fo.member_id AS owner_id, fm.is_owner, fm.is_viewer
       FROM family_members fm
       LEFT JOIN family_members fo ON fo.family_id = fm.family_id AND fo.is_owner = 1
      WHERE fm.member_id = ? AND fm.gym_id = ?`,
    [memberId, gymId]);
  const row = rows[0];
  if (!row) return paymentsReadSubject(memberId, null, false);
  return paymentsReadSubject(memberId, row.owner_id == null ? null : Number(row.owner_id), isFamilyViewer(row));
}

/**
 * #2776 / #4309: answers `403 family_owner_only` and returns `null` when the Member
 * may not see Payments; otherwise returns the Member whose Payments and Purchases
 * are read (the caller, or the Family Owner for a Viewer). Called by every read the
 * Payments and Purchases tabs draw from, so hiding a tab is never the only
 * enforcement. A read only: every pay, cancel or add route keeps scoping to the
 * caller, so a Viewer reaches none of the owner's writes.
 */
export async function paymentsSubjectOrRefuse(res: any, gymId: string, memberId: number): Promise<number | null> {
  const subject = await memberPaymentsReadSubject(db, gymId, memberId);
  if (subject != null) return subject;
  res.status(403).json(familyOwnerOnlyPaymentsBody());
  return null;
}

/**
 * #4309 stage 2 — the Family Owner whose plans and products this Member reads as a Viewer
 * (My Products' Products tab and Past Plans and Products), else `null` (the Member reads
 * only their own, as before). The same rule as Payments (`memberPaymentsReadSubject()`):
 * only a Viewer reads someone else's. A read only: no write route consults it.
 */
export async function familyViewOwnerId(q: Q, gymId: string, memberId: number): Promise<number | null> {
  const subject = await memberPaymentsReadSubject(q, gymId, memberId);
  return subject != null && subject !== memberId ? subject : null;
}

/**
 * #4645 stage 3 — the caller's `FinancialReadScope` (`domain/familyViewer.ts`): themselves, plus
 * the current Family Owner from the start of their open Viewer grant (`family_viewer_grants`)
 * when they are a Viewer of the family they belong to now. A grant of another family, or a
 * flag with no open grant, gives nothing extra.
 */
export async function memberFinancialReadScope(q: Q, gymId: string, memberId: number): Promise<FinancialReadScope> {
  const { rows } = await q.query<{ owner_id: number | null; is_owner: number; is_viewer: number; viewer_since: Date | null }>(
    `SELECT fo.member_id AS owner_id, fm.is_owner, fm.is_viewer,
            (SELECT g.granted_at FROM family_viewer_grants g
              WHERE g.gym_id = fm.gym_id AND g.member_id = fm.member_id AND g.family_id = fm.family_id
                AND g.revoked_at IS NULL
              ORDER BY g.granted_at DESC, g.id DESC LIMIT 1) AS viewer_since
       FROM family_members fm
       LEFT JOIN family_members fo ON fo.family_id = fm.family_id AND fo.is_owner = 1
      WHERE fm.member_id = ? AND fm.gym_id = ?`,
    [memberId, gymId]);
  const row = rows[0];
  return financialReadScope(memberId, row ? {
    owner_id: row.owner_id == null ? null : Number(row.owner_id),
    is_owner: row.is_owner,
    is_viewer: row.is_viewer,
    viewer_since: row.viewer_since == null ? null : new Date(row.viewer_since),
  } : null);
}

/**
 * #4645 stage 3 — SQL scalar: when the Billing Event row `alias` was paid, the completion of its
 * latest completed payment (`payment_requests.completed_at`, set by `settlePaymentRequest()`),
 * NULL while unpaid. Never `billing_events.created_at`, which is when the charge was raised.
 */
export function billingEventPaidAtSql(alias: string): string {
  return `(SELECT MAX(pr.completed_at) FROM payment_requests pr
            WHERE pr.billing_event_id = ${alias}.id AND pr.gym_id = ${alias}.gym_id
              AND COALESCE(pr.transaction_type, 'payment') = 'payment' AND pr.status = 'completed')`;
}

/** A SQL predicate and its parameters, to AND into a WHERE. */
export interface ScopeSql { sql: string; params: Array<string | number | Date> }

/**
 * #4645 stage 3 — the Billing Events of row `alias` a scope reads: the caller is its recorded payer
 * (`recordedPayerSql()`: `payer_member_id`, else the beneficiary — never "is a beneficiary"), or,
 * for a Viewer, the owner is and it was paid strictly after the grant started
 * (`billingEventPaidAtSql()`). An unpaid event of the owner has no payment date: not the Viewer's.
 */
export function billingEventReadSql(scope: FinancialReadScope, alias = 'be'): ScopeSql {
  const payer = recordedPayerSql(alias);
  if (!scope.viewerOf) return { sql: `${payer} = ?`, params: [scope.memberId] };
  return {
    sql: `(${payer} = ? OR (${payer} = ? AND ${billingEventPaidAtSql(alias)} > ?))`,
    params: [scope.memberId, scope.viewerOf.ownerMemberId, scope.viewerOf.since],
  };
}

/**
 * #4645 stage 3 — the Purchases of row `alias` a scope reads: the caller owns it
 * (`owner_member_id`), or, for a Viewer, the owner does and it was created on or after the
 * grant started.
 */
export function purchaseReadSql(scope: FinancialReadScope, alias = 'p'): ScopeSql {
  if (!scope.viewerOf) return { sql: `${alias}.owner_member_id = ?`, params: [scope.memberId] };
  return {
    sql: `(${alias}.owner_member_id = ? OR (${alias}.owner_member_id = ? AND ${alias}.created_at >= ?))`,
    params: [scope.memberId, scope.viewerOf.ownerMemberId, scope.viewerOf.since],
  };
}
