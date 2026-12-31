import { CANCELS_AT_PERIOD_END_STATUS, isCancelledAssignmentStatus } from '../domain/assignmentStatus';
import { noteConfirmation } from '../infra/cartConfirmation';
import { loadPaidThrough } from './cancellation-entitlement';
import { syncPlanSnapshot } from './plan-snapshot-sync';
import { linkRecurringLines } from './recurring-line-writer';
import { cancellationEndDate, prepaidCoverageEnd } from '../domain/cancellationEntitlement';
import { db, Tx } from '../infra/db';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import {
  activateWithEvents,
} from './product-set-configuration';
import { PLAN_SCHEDULE_KEY } from '../domain/scheduleAllocation';
import { DraftRefusal, LockedDraft, isRefusal, lockDraft } from './product-set-draft';
import { commitCharge, ensureInitialEvent, initialCharge, loadEditLock } from './product-set-checkout';
import { createDraft, submitForPayment as submitSetForPayment } from './product-sets';
import { linkedDraftSetFor } from './assignment-draft-set';
import { closeAssignment, syncDraftAssignment } from './product-set-projection';
import type { BlockingEvent } from '../domain/billingEventEditLock';
import { scheduleOwnerOfSetSql } from '../domain/scheduleOwner';
import { linkCancellingPlan, linkCancellingPlans } from './entitlement-plan-links';
import { assignmentOfAnchorSql, assignmentOfLegacyIdSql, productSetCarryingAssignmentSql, productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { primaryPlanSnapshotSql, solePlanSnapshotId } from './plan-snapshot-lines';
import { removePlanPromotion } from './plan-promotion-writer';
import { copyProductApplications, removeProductPromotion } from './product-promotion-writer';
import { syncBillingEventStatuses } from './billing-event-persisted-status';
import { onScheduleSql } from '../domain/billingEventPersistedStatus';

/**
 * #1325 PR 5 / PR 3 — the bridge between the assignment screens and ProductSets.
 *
 * The Admin's Assigned Plan card, *Assign New Plan*, the Plans page's bulk
 * assign and the Memberships modal all create and edit **assignment-keyed**
 * configuration (`user_membership_id`). Rather than rewriting every one of those
 * screens at once, the server hands each of them over to ProductSets at the two
 * moments that matter (unconditionally since PR 3 — the `PRODUCT_SET_BILLING`
 * flag that gated this in PR 5 is gone, because the assignment pass it kept
 * alive is gone with it):
 *
 *  - **commit** (`commitAssignment()`): the assignment's frozen configuration is
 *    imported as the owner's next ProductSet version (`importAssignmentAsProductSet`),
 *    so from the moment a plan is active its obligations are the ProductSet's
 *    persisted events and the assignment pass no longer sees it;
 *  - **edit**: a configuration write on an assignment a ProductSet projects is
 *    applied as a **new version** of that set (`reconfigureProjected`) — never
 *    written to the assignment's rows, which the next projection would overwrite.
 *
 * It is removed with the assignment-keyed screens.
 */

const todayUtc = () => new Date().toISOString().slice(0, 10);
const dateOnly = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

/* ── Copying a version's configuration onto its successor ────────────────── */

/** The configuration of `fromSetId`, copied onto `toSetId` (a fresh Draft). */
export async function cloneConfiguration(tx: Tx, gymId: string, fromSetId: number, toSetId: number): Promise<void> {
  // #2125 M4b-3: the plan snapshots are the configuration, and a plan the new version does not change
  // is the **same** snapshot — the predecessor's, linked, not copied (Oscar's M4b rule: "an unmodified
  // Membership Plan: the Draft reuses the exact same snapshot referenced by the active Product Set").
  // It stays immutable to both sets; the first writer that edits one plan owns it for the new version
  // (`ownPlanSnapshot()`, M4b-2), which is when, and only when, a copy is made. The predecessor's order
  // is kept so its primary plan is the new version's primary (the first link).
  // #4403: each one through the explicit Link operation, in the predecessor's order.
  const { rows: plans } = await tx.query<{ plan_snapshot_id: number }>(
    `SELECT psj.plan_snapshot_id FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
      WHERE s.gym_id = ? AND psj.product_set_id = ? AND psj.entitlement_only = 0 ORDER BY psj.id`, [gymId, fromSetId]);
  const { linkPlanSnapshotToProductSet } = await import('./plan-snapshot-add');
  for (const plan of plans) await linkPlanSnapshotToProductSet(tx, gymId, Number(plan.plan_snapshot_id), toSetId);

  // #2126 stage 5c-2c-2: the recurring lines are linked the same way — an unchanged line is the
  // predecessor's line, keeping its id, `line_ref`, schedule and assignee — and a writer that changes one
  // for the new version owns a copy of it first (`ownRecurringLine()`, stage 5c-2c-1).
  await linkRecurringLines(tx, gymId, fromSetId, toSetId);

  await copyApplications(tx, gymId, { productSetId: fromSetId }, { productSetId: toSetId });
  // #2659 stage 3: the plans the owner is cancelling at their period end are carried for entitlement
  // only — derived again from the assignments, never copied from the predecessor's links (above).
  await linkCancellingPlans(tx, gymId, toSetId);
  await syncPlanSnapshot(tx, gymId, toSetId);
}

/** #2125 stage 13: only the Promotions about a Product (a plan's own live on its plan snapshot). */
export async function copyProductTargetApplications(tx: Tx, gymId: string, fromSetId: number, toSetId: number): Promise<void> {
  await copyApplications(tx, gymId, { productSetId: fromSetId }, { productSetId: toSetId });
}

/**
 * Copies applied **Product-target** Promotions (and the grants each froze) between two versions.
 * #3026 stage 3d-1: a Plan application is its plan snapshot's row, linked or copied with the snapshot.
 */
async function copyApplications(
  tx: Tx, gymId: string, from: { productSetId: number }, to: { productSetId: number },
) {
  // #3026 stage 3d-3c: a line-owned application is its line's Product snapshot row, copied onto the
  // successor's line (matched on `line_ref`) as the successor's own row, with the Products it froze.
  await copyProductApplications(tx, gymId, from.productSetId, to.productSetId);
  // #3026 stage 3d-3d: `user_membership_promotions` is gone; there is no application owned by no line.
}


/**
 * The first obligation of a version moving to Pending Payment, written before
 * any money moves (#1288's rule, one table over): what it owes on its start
 * date, with its lines. Nothing is written for a first cycle that owes nothing.
 */
async function writePendingInitialEvent(tx: Tx, gymId: string, setId: number, actor: string | null): Promise<void> {
  const { rows } = await tx.query<any>(
    `SELECT ps.id, ps.owner_member_id, ps.starts_at, ps.previous_product_set_id,
            EXISTS (SELECT 1 FROM product_set_plan_snapshots pj
                     WHERE pj.product_set_id = ps.previous_product_set_id
                       AND pj.plan_snapshot_id = ${primaryPlanSnapshotSql('ps.id', 'ps.gym_id')}) AS continues
       FROM product_sets ps WHERE ps.id = ? AND ps.gym_id = ?`, [setId, gymId]);
  if (!rows[0]) return;
  // #4704: a version whose first plan is the running one is dated by that plan's start, which may be
  // long past; it owes what it adds, from today, exactly as the cart's own Save & Pay asks.
  const { startsAt, charge } = Number(rows[0].continues) === 1
    ? await commitCharge(gymId, rows[0], tx)
    : { startsAt: dateOnly(rows[0].starts_at), charge: await initialCharge(gymId, setId, dateOnly(rows[0].starts_at), tx) };
  if (charge && charge.amount > 0) {
    const { rows: ct } = await tx.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
    await ensureInitialEvent(tx, {
      gymId, productSetId: setId, memberId: Number(rows[0].owner_member_id), startsAt, charge, chargeTypeId: ct[0]?.id ?? null, actor,
    });
  }
}

/**
 * #4696 — whether an assignment's cart owes nothing now only because everything it charges starts
 * later: there is no payment to wait for, so it is committed at once.
 */
export async function draftOwesOnlyLater(gymId: string, userMembershipId: number): Promise<boolean> {
  const { rows } = await db.query<any>(
    `SELECT id, starts_at, previous_product_set_id FROM product_sets ps
      WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} AND status = 'in_cart' ORDER BY id DESC LIMIT 1`,
    [gymId, userMembershipId]);
  if (!rows[0]) return false;
  const { charge } = await commitCharge(gymId, rows[0]);
  return charge != null && !(charge.amount > 0)
    && charge.lines.some((l) => l.deferred) && !charge.lines.some((l) => l.waived);
}

/* ── Commit: an assignment becomes a ProductSet version ──────────────────── */

/**
 * Moves the ProductSet version an assignment is linked to — created with it
 * (#1325 PR 3e) — on the two moments that call it, inside the assignment
 * transaction:
 *
 *  - **Save & Pay** (`submitForPayment()`, `pending: true`): the version is
 *    created `pending_payment` beside the Active one — nothing superseded, no
 *    obligations generated — and its **initial Billing Event is written now**,
 *    with its lines, so every payment request raised for the pending assignment
 *    (a staff link, the member's Pay now, a cash payment) is an attempt on that
 *    one event and the ledger never holds a money row with no ProductSet.
 *  - **commit** (`commitAssignment()`): a version already pending is activated
 *    (`activateWithEvents()`: the Active one superseded, its obsolete future
 *    events replaced, the new ones generated, the assignment re-projected);
 *    an assignment with no version yet — a free plan, a staff shortcut — gets
 *    one created `active` with its obligations generated.
 *
 * Idempotent: an assignment whose version is already active is left alone.
 */
export async function importAssignmentAsProductSet(
  tx: Tx, gymId: string, userMembershipId: number,
  opts: { pending?: boolean; /** #1182: the plain-text actor of the commit; omitted = System. */ actor?: string | null } = {},
): Promise<number | null> {
  const { rows: linked } = await tx.query<any>(
    `SELECT id, status FROM product_sets ps WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} FOR UPDATE`, [gymId, userMembershipId]);
  if (linked.length > 0) {
    const set = linked[0];
    noteConfirmation({ productSetId: Number(set.id) });
    // #1325 PR 3e: a Draft assignment is created set-first, so its version is
    // already the Draft here — Save & Pay moves it to Pending Payment with its
    // initial event, and a commit with nothing to pay activates it.
    if (set.status === 'in_cart' && opts.pending) {
      const moved = await submitSetForPayment(tx, gymId, Number(set.id));
      if (moved.kind !== 'ok') {
        throw Object.assign(new Error(`ProductSet ${set.id} could not be submitted: ${moved.kind}`), { status: moved.kind === 'expired' ? 410 : 409 });
      }
      await writePendingInitialEvent(tx, gymId, Number(set.id), opts.actor === undefined ? SYSTEM_ACTOR : opts.actor);
      return Number(set.id);
    }
    if (!opts.pending && (set.status === 'pending_payment' || set.status === 'in_cart')) {
      const out = await activateWithEvents(tx, { gymId, productSetId: Number(set.id), today: todayUtc(), actor: opts.actor });
      if (out.kind !== 'ok') {
        throw Object.assign(new Error(`ProductSet ${set.id} could not be activated: ${out.kind}`), { status: out.kind === 'expired' ? 410 : 409 });
      }
    }
    return Number(set.id);
  }

  // #1325 PR 3e-3: an assignment is created with its version (Admin, Members App)
  // or was given one by migration 258, so there is nothing to import from the
  // row any more. A row with none is a defect, not a legacy state.
  throw Object.assign(
    new Error('This assignment has no ProductSet version to commit'),
    { status: 409, code: 'no_product_set' },
  );
}

/**
 * The open initial Billing Event of the pending ProductSet an assignment is
 * linked to: what a payment request raised for a Pending Payment assignment is
 * an attempt on. `null` for an assignment with no pending version.
 * `cancelled` (#2533 stage 2): staff cancelled that event, so no new attempt
 * may be raised on it — a payment collected there would activate nothing.
 */
export async function openInitialEventForAssignment(
  exec: { query: Tx['query'] }, gymId: string, userMembershipId: number,
): Promise<{ productSetId: number; eventId: number; amount: number; cancelled: boolean } | null> {
  const { rows } = await exec.query<any>(
    `SELECT ps.id AS product_set_id, be.id AS event_id, be.amount, (be.cancelled_at IS NOT NULL) AS cancelled
       FROM product_sets ps
       JOIN billing_events be ON be.product_set_id = ps.id AND be.gym_id = ps.gym_id
        AND be.event_type = 'payment_recorded'
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id AND pr.status = 'completed')
      WHERE ps.gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} AND ps.status = 'pending_payment'
      ORDER BY be.id DESC LIMIT 1`,
    [gymId, userMembershipId]);
  if (!rows[0]) return null;
  return {
    productSetId: Number(rows[0].product_set_id), eventId: Number(rows[0].event_id), amount: Number(rows[0].amount),
    // #2533 stage 2: a cancelled initial event takes no new attempt (callers answer 409).
    cancelled: Number(rows[0].cancelled) === 1,
  };
}

/**
 * #2125 M6b-32 — the in-flight (`pending_payment`) ProductSet an assignment is linked to, or null.
 * Closing a pending assignment cancels and keeps it (`cancelPendingProductSet()`), so the
 * assignment's plan snapshot survives.
 */
export async function pendingSetIdForAssignment(
  exec: { query: Tx['query'] }, gymId: string, userMembershipId: number,
): Promise<number | null> {
  const { rows } = await exec.query<any>(
    `SELECT id FROM product_sets ps WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} AND status = 'pending_payment'
      ORDER BY id DESC LIMIT 1`, [gymId, userMembershipId]);
  return rows[0] ? Number(rows[0].id) : null;
}

/** The ProductSet an assignment is linked to (pending first, then active), for a writer that needs one. */
export async function productSetIdForAssignment(
  exec: { query: Tx['query'] }, gymId: string, userMembershipId: number,
): Promise<number | null> {
  const { rows } = await exec.query<any>(
    `SELECT id FROM product_sets ps WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} AND status IN ('pending_payment','active')
      ORDER BY FIELD(status, 'pending_payment', 'active'), id DESC LIMIT 1`, [gymId, userMembershipId]);
    return rows[0] ? Number(rows[0].id) : null;
}

/** The owner's Active ProductSet, for a money row raised against a member rather than an assignment. */
export async function activeProductSetIdForMember(
  exec: { query: Tx['query'] }, gymId: string, memberId: number,
): Promise<number | null> {
  const { rows } = await exec.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active' LIMIT 1`, [gymId, memberId]);
  return rows[0] ? Number(rows[0].id) : null;
}


/**
 * The assignment's own first payment covers the first period of its plan
 * schedule. Linking it to that period is what stops the same period being
 * generated — and charged — a second time: any scheduled event the import already
 * generated for it (and that nothing has attempted) is removed, and the payment
 * becomes the period's event. Idempotent; a no-op for an assignment no set
 * projects or one with no unlinked first payment.
 *
 * Called by the import, and again by the one legacy path that records the cash
 * payment's event *after* the commit (`POST /:id/record-payment`).
 */
export async function linkInitialPaymentToSet(tx: Tx, gymId: string, userMembershipId: number): Promise<void> {
  const { rows: sets } = await tx.query<any>(
    `SELECT id, starts_at FROM product_sets ps
      WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} AND status = 'active' LIMIT 1`, [gymId, userMembershipId]);
  const set = sets[0];
  if (!set) return;
  const startsAt = dateOnly(set.starts_at);
  const { rows: ev } = await tx.query<any>(
    `SELECT id FROM billing_events
      WHERE gym_id = ? AND product_set_id = ? AND event_type = 'payment_recorded' AND schedule_id IS NULL
        -- #4696: a payment that deferred the first period (or pre-paid it by line) covers none of the schedule.
        AND cancelled_at IS NULL AND NOT (defers_future_start = 1 AND billing_date < ?)
      ORDER BY id ASC LIMIT 1 FOR UPDATE`, [gymId, set.id, startsAt]);
  if (!ev[0]) return;
  const { rows: sch } = await tx.query<any>(
    `SELECT id FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()} AND schedule_key = ?`,
    [set.id, PLAN_SCHEDULE_KEY]);
  const scheduleId = sch[0] ? Number(sch[0].id) : null;
  if (scheduleId != null) {
    await tx.query(
      `DELETE FROM billing_events
        WHERE gym_id = ? AND schedule_id = ? AND period_start = ? AND ${onScheduleSql('billing_events')}
          AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = billing_events.id)`,
      [gymId, scheduleId, startsAt]);
  }
  // #2488 — a Pre-paid Duration is paid as one lump on the first period: that event covers every prepaid
  // period, so its stored end is the last day of the last one (else paid-through stops after period one).
  const { rows: snap } = await tx.query<any>(
    `SELECT s.free_periods, s.pay_beforehand_periods, s.recurring_billing_interval, s.recurring_billing_unit
       FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
      WHERE psj.product_set_id = ? AND s.gym_id = ? AND psj.entitlement_only = 0 ORDER BY psj.id ASC LIMIT 1`, [set.id, gymId]);
  const prepaidEnd = prepaidCoverageEnd(snap[0] ? {
    freePeriods: Number(snap[0].free_periods ?? 0), prepaidPeriods: Number(snap[0].pay_beforehand_periods ?? 0),
    interval: Number(snap[0].recurring_billing_interval ?? 0), unit: snap[0].recurring_billing_unit ?? null,
  } : null, startsAt);
  await tx.query(
    `UPDATE billing_events SET product_set_id = ?, schedule_id = ?, period_start = ?, period_end = ?, billing_date = ?
      WHERE id = ?`, [set.id, scheduleId, startsAt, prepaidEnd, startsAt, ev[0].id]);
  await syncBillingEventStatuses(tx, [ev[0].id]);
}

/* ── Edit: an assignment write becomes a new version ─────────────────────── */

export type ReconfigureOutcome =
  | { kind: 'not_projected' }
  | { kind: 'edit_locked'; blocking: BlockingEvent[] }
  | { kind: 'in_flight'; productSetId: number }
  | { kind: 'ok'; productSetId: number }
  | DraftRefusal;

/**
 * The Active ProductSet that carries an assignment, if any: since #4471 stage 5 found through *any* of
 * its plans (`productSetOfLegacyAssignmentSql()`), so a cancellation of a plan beside the set's first
 * finds the set that bills it. Locked.
 */
export async function projectedSetFor(tx: Tx, gymId: string, userMembershipId: number): Promise<{ id: number; owner_member_id: number; membership_plan_id: number | null } | null> {
  const { rows } = await tx.query<any>(
    `SELECT id, owner_member_id, membership_plan_id FROM product_sets ps
      WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} AND status = 'active'
      ORDER BY id DESC LIMIT 1 FOR UPDATE`, [gymId, userMembershipId]);
  return rows[0] ? { id: Number(rows[0].id), owner_member_id: Number(rows[0].owner_member_id), membership_plan_id: rows[0].membership_plan_id != null ? Number(rows[0].membership_plan_id) : null } : null;
}

/** An Active Product Set, as the per-assignment edit paths read it (#4471 stage 3). */
export interface ActiveSetOfAssignment {
  id: number;
  owner_member_id: number;
  membership_plan_id: number | null;
  starts_at: string;
  ends_at: string | null;
  /** Whether the assignment is the set's first plan (`product_sets.membership_plan_id`'s). */
  primary: boolean;
}

/**
 * #2125 stage 21 / #4471 stage 3 — the Active Product Set that carries an assignment on *any* of its plans
 * (`productSetCarryingAssignmentSql()`), locked: the set an edit of that assignment is a new version of.
 * There is no primary assignment here; `primary` only says whether the assignment is the set's first
 * plan, whose dates are the version's own — read off that plan's snapshot (`primaryPlanSnapshotSql()`,
 * the plan `product_sets.membership_plan_id` names), never through a primary-assignment reader (#4471
 * stage 11).
 */
export async function activeSetCarryingAssignment(
  tx: Tx, gymId: string, userMembershipId: number,
): Promise<ActiveSetOfAssignment | null> {
  const { rows } = await tx.query<any>(
    `SELECT ps.id, ps.owner_member_id, ps.membership_plan_id, ps.starts_at, ps.ends_at,
            ((SELECT fp_s.anchor_plan_snapshot_id FROM plan_snapshots fp_s
                WHERE fp_s.id = ${primaryPlanSnapshotSql('ps.id', 'ps.gym_id')}) <=> ?) AS is_primary
       FROM product_sets ps
      WHERE ps.gym_id = ? AND ps.status = 'active' AND ${productSetCarryingAssignmentSql('?')}
      ORDER BY ps.id DESC LIMIT 1 FOR UPDATE`, [userMembershipId, gymId, userMembershipId]);
  if (!rows[0]) return null;
  return {
    id: Number(rows[0].id), owner_member_id: Number(rows[0].owner_member_id),
    membership_plan_id: rows[0].membership_plan_id != null ? Number(rows[0].membership_plan_id) : null,
    starts_at: dateOnly(rows[0].starts_at) as string, ends_at: rows[0].ends_at == null ? null : dateOnly(rows[0].ends_at),
    primary: Number(rows[0].is_primary) === 1,
  };
}

/** Whether the Product Set links a plan snapshot of the assignment as one of its plans (#4471 stage 3). */
export async function setLinksAssignment(
  tx: Pick<Tx, 'query'>, gymId: string, productSetId: number, userMembershipId: number,
): Promise<boolean> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND s.gym_id = ? AND s.anchor_plan_snapshot_id = ? AND j.entitlement_only = 0`,
    [productSetId, gymId, userMembershipId]);
  return Number(rows[0]?.n ?? 0) > 0;
}

/**
 * Applies `mutate` as a new version of the Active set an assignment projects:
 * clone its configuration into the next Draft, edit the Draft, activate it (the
 * previous version is superseded, its obsolete future events replaced and the
 * assignment re-projected). One transaction, so a refused edit leaves the set
 * exactly as it was. The editing lock is checked first, as on every other path.
 */
export async function reconfigureProjected(
  tx: Tx,
  input: { gymId: string; userMembershipId: number; actor: { name: string | null; type?: string | null };
    mutate: (tx: Tx, draft: LockedDraft) => Promise<{ ok: true } | DraftRefusal>;
    /**
     * #4471 stage 3 — how the edited plan is copied for the new version before `mutate` edits it
     * (`ownPlanSnapshot()`'s options), and what follows the copy (a reprice moves the plan's Session
     * Benefit ledger onto it). #4881 stage 2: the same for every plan of the set.
     */
    ownCopy?: { reusePromotions?: boolean };
    afterCopy?: (tx: Tx, from: number, to: number) => Promise<void>;
  },
): Promise<ReconfigureOutcome> {
  // #1325 PR 3e: an assignment whose Draft version is linked to it is edited on
  // that Draft, in place — the Draft writers' own locks and two-hour expiry —
  // and the row is re-derived from it. A Draft with no version (a legacy row)
  // falls through as `not_projected` and the route writes its own tables.
  const draft = await linkedDraftSetFor(tx, input.gymId, input.userMembershipId);
  if (draft) {
    const locked = await lockDraft(tx, input.gymId, draft.id);
    if (isRefusal(locked)) return locked;
    // #4471 stage 2: the edit is addressed to one assignment of the cart, so the writers edit that
    // plan's own snapshot, judged against its own Membership Plan.
    if (draft.plan_snapshot_id != null) {
      locked.plan_snapshot_id = draft.plan_snapshot_id;
      const { rows: plan } = await tx.query<{ membership_plan_id: number | null }>(
        'SELECT membership_plan_id FROM plan_snapshots WHERE id = ? AND gym_id = ?', [draft.plan_snapshot_id, input.gymId]);
      if (plan[0]?.membership_plan_id != null) locked.membership_plan_id = Number(plan[0].membership_plan_id);
    }
    const edited = await input.mutate(tx, locked);
    if ('kind' in edited) return edited;
    await syncDraftAssignment(tx, input.gymId, locked.id, { assignmentId: Number(input.userMembershipId), actor: input.actor.name });
    return { kind: 'ok', productSetId: locked.id };
  }

  // #4471 stage 3: the Active set is found through any of its plans, and the edit is addressed to that
  // one assignment: the next version copies its plan alone and continues it, the other plans of the set
  // stay linked unchanged and keep their own assignments.
  const set = await activeSetCarryingAssignment(tx, input.gymId, input.userMembershipId);
  if (!set) return { kind: 'not_projected' };
  // A closed assignment is not a live projection whatever its set says: the
  // legacy route refuses the edit with the reason it always gave. #2125 M6b-27: the status is the
  // assignment's current plan snapshot's, never the `user_memberships` row's.
  const { rows: umRows } = await tx.query<any>(
    `SELECT pa.status FROM plan_snapshots pa WHERE pa.gym_id = ? AND ${assignmentOfLegacyIdSql('?', 'pa')}`,
    [input.gymId, input.userMembershipId]);
  if (!umRows[0] || (isCancelledAssignmentStatus(umRows[0].status) || ['expired', 'superseded'].includes(umRows[0].status))) return { kind: 'not_projected' };

  const blocking = await loadEditLock(input.gymId, set.owner_member_id, todayUtc());
  if (blocking.length > 0) return { kind: 'edit_locked', blocking };

  // Asked before the new version is written: a refusal here must leave no Draft behind.
  if (!await setLinksAssignment(tx, input.gymId, set.id, Number(input.userMembershipId))) return { kind: 'not_projected' };

  const { rows: setRows } = await tx.query<any>('SELECT starts_at, ends_at FROM product_sets WHERE id = ?', [set.id]);
  const created = await createDraft(tx, {
    gymId: input.gymId, ownerMemberId: set.owner_member_id, membershipPlanId: set.membership_plan_id,
    startsAt: dateOnly(setRows[0].starts_at), actor: input.actor, purchase: false,
  });
  if (created.kind === 'in_flight') return { kind: 'in_flight', productSetId: created.productSetId };

  const draftId = created.productSet.id;
  await tx.query('UPDATE product_sets SET ends_at = ? WHERE id = ?',
    [setRows[0].ends_at == null ? null : dateOnly(setRows[0].ends_at), draftId]);
  await cloneConfiguration(tx, input.gymId, set.id, draftId);

  const locked = await lockDraft(tx, input.gymId, draftId);
  if (isRefusal(locked)) return locked;
  // #4471 stage 3, #4881 stage 2: the edit is addressed to one plan of the set, whichever it is, so that
  // plan's snapshot is copied for the new version now and the writers are handed the copy.
  const { rows: own } = await tx.query<{ id: number; membership_plan_id: number | null }>(
    `SELECT s.id, s.membership_plan_id FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND s.gym_id = ? AND s.anchor_plan_snapshot_id = ? AND j.entitlement_only = 0
      ORDER BY j.id LIMIT 1`, [draftId, input.gymId, input.userMembershipId]);
  if (!own[0]) throw new Error(`Product Set ${draftId} does not link assignment ${input.userMembershipId}`);
  const { ownPlanSnapshot } = await import('./plan-snapshot-ownership');
  const copy = await ownPlanSnapshot(tx, input.gymId, draftId, Number(own[0].id), input.ownCopy ?? {});
  if (input.afterCopy && copy !== Number(own[0].id)) await input.afterCopy(tx, Number(own[0].id), copy);
  locked.plan_snapshot_id = copy;
  locked.plan_snapshot_is_edit_copy = true;
  if (own[0].membership_plan_id != null) locked.membership_plan_id = Number(own[0].membership_plan_id);
  const edited = await input.mutate(tx, locked);
  if ('kind' in edited) return edited;

  // The edited plan's copy names the assignment it was copied from, so the new version continues it
  // (`projectActiveProductSet()`); the set's other plans run on untouched.
  const out = await activateWithEvents(tx, {
    gymId: input.gymId, productSetId: draftId, today: todayUtc(), actor: input.actor.name,
  });
  if (out.kind !== 'ok') return { kind: 'not_a_draft', status: out.kind };
  return { kind: 'ok', productSetId: draftId };
}

/**
 * #1196 / #2481: the day a cancelled plan keeps its entitlement through (inclusive) — the end of the last paid
 * period, or yesterday when nothing was paid. The one computation behind both the cancellation and the
 * confirmation dialog's preview, so the date shown is the date applied. #2125 M6b-27: the assignment's
 * start date is its current plan snapshot's. #4471 stage 5: of the assignment being cancelled, whichever
 * plan of the set it is; the paid-through day is the set's, because the set is billed as one.
 */
export async function cancellationEndFor(tx: Tx, gymId: string, set: { id: number }, userMembershipId: number): Promise<string> {
  const { rows: info } = await tx.query<any>(
    `SELECT pa.starts_at AS um_starts_at, ps.starts_at AS set_starts_at
       FROM product_sets ps
       LEFT JOIN plan_snapshots pa ON pa.gym_id = ps.gym_id AND ${assignmentOfAnchorSql('?', 'pa')}
      WHERE ps.id = ? AND ps.gym_id = ?`, [userMembershipId, set.id, gymId]);
  const paidThrough = await loadPaidThrough(tx, gymId, set.id);
  return cancellationEndDate({
    paidThrough, today: todayUtc(),
    assignmentStart: dateOnly(info[0].um_starts_at ?? info[0].set_starts_at) as string,
  });
}

/**
 * #4471 stage 5 — the plans of the Active set `setId` other than the assignment being cancelled: the
 * set's own links (entitlement-only ones excepted, they are derived again for every version), in the
 * set's order, each with its assignment and the dates its current snapshot states.
 */
async function otherPlansOfSet(
  tx: Tx, gymId: string, setId: number, userMembershipId: number,
): Promise<{ anchor: number; membership_plan_id: number | null; ends_at: string | null }[]> {
  const { rows } = await tx.query<any>(
    `SELECT s.anchor_plan_snapshot_id AS anchor, s.membership_plan_id, cur.ends_at
       FROM product_set_plan_snapshots j
       JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
       LEFT JOIN plan_snapshots cur ON cur.gym_id = s.gym_id AND ${assignmentOfAnchorSql('s.anchor_plan_snapshot_id', 'cur')}
      WHERE j.product_set_id = ? AND s.gym_id = ? AND j.entitlement_only = 0
        AND s.anchor_plan_snapshot_id IS NOT NULL AND s.anchor_plan_snapshot_id <> ?
      ORDER BY j.id`, [setId, gymId, userMembershipId]);
  return rows.map((r: any) => ({
    anchor: Number(r.anchor),
    membership_plan_id: r.membership_plan_id != null ? Number(r.membership_plan_id) : null,
    ends_at: r.ends_at == null ? null : dateOnly(r.ends_at),
  }));
}

/**
 * Ends one plan of an Active set (#4471 stage 5: whichever plan of the set it is). Its activation is
 * what stops the plan being billed: the set's obsolete future events are replaced by the new version's.
 *
 *  - The set's **only** plan: a new, empty, plan-less version starting on the cancellation end. Its
 *    activation closes the assignment (the projection), supersedes the previous version and deletes its
 *    obsolete future events, so nothing more is billed.
 *  - One plan of **several**: a new version of the set without that plan, on the set's own dates — the
 *    other plans stay linked unchanged and keep their assignments — and the cancelled assignment is
 *    closed on its own. Cancelling one plan never ends another, and no plan of the set is the one a
 *    cancellation acts on by default.
 *
 * Either way a plan that still runs to its last paid day is carried by the new version for entitlement
 * only (`linkCancellingPlan()`), as the empty version does.
 */
export async function retireProjected(
  tx: Tx,
  input: { gymId: string; userMembershipId: number; actor: { name: string | null; type?: string | null } },
): Promise<ReconfigureOutcome> {
  const set = await projectedSetFor(tx, input.gymId, input.userMembershipId);
  if (!set) return { kind: 'not_projected' };
  const endsOn = await cancellationEndFor(tx, input.gymId, set, input.userMembershipId);
  const others = await otherPlansOfSet(tx, input.gymId, set.id, input.userMembershipId);
  if (others.length === 0) {
    const created = await createDraft(tx, {
      gymId: input.gymId, ownerMemberId: set.owner_member_id, membershipPlanId: null,
      startsAt: endsOn, actor: input.actor, purchase: false,
    });
    if (created.kind === 'in_flight') return { kind: 'in_flight', productSetId: created.productSetId };
    const out = await activateWithEvents(tx, { gymId: input.gymId, productSetId: created.productSet.id, today: todayUtc(), actor: input.actor.name });
    if (out.kind !== 'ok') return { kind: 'not_a_draft', status: out.kind };
    // #2659 stage 3: the activation has just closed the plan (as `active_cancel_at_period_end` when it
    // still runs to a paid day) and linked it — with any other plan the owner is cancelling — to the
    // new Active set for entitlement only (`activateWithEvents()`, #2777). Nothing is billed from it.
    return { kind: 'ok', productSetId: created.productSet.id };
  }

  // #4471 stage 5: the set keeps its other plans. The new version is the set without this one, and the
  // first plan left is the version's first (its Membership Plan and end date are the version's own).
  const first = others[0];
  const { rows: setRows } = await tx.query<any>('SELECT starts_at FROM product_sets WHERE id = ?', [set.id]);
  const created = await createDraft(tx, {
    gymId: input.gymId, ownerMemberId: set.owner_member_id, membershipPlanId: first.membership_plan_id,
    startsAt: dateOnly(setRows[0].starts_at), actor: input.actor, purchase: false,
  });
  if (created.kind === 'in_flight') return { kind: 'in_flight', productSetId: created.productSetId };
  const draftId = created.productSet.id;
  await cloneConfiguration(tx, input.gymId, set.id, draftId);
  await tx.query(
    `DELETE j FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND s.gym_id = ? AND s.anchor_plan_snapshot_id = ?`,
    [draftId, input.gymId, input.userMembershipId]);
  await tx.query('UPDATE product_sets SET membership_plan_id = ?, ends_at = ? WHERE id = ?',
    [first.membership_plan_id, first.ends_at, draftId]);
  const out = await activateWithEvents(tx, {
    gymId: input.gymId, productSetId: draftId, today: todayUtc(), actor: input.actor.name,
  });
  if (out.kind !== 'ok') return { kind: 'not_a_draft', status: out.kind };
  // The plans left run on untouched; this one left the set, so it is closed here on its own end date and
  // carried for entitlement only while it still runs to its last paid day.
  const closedAs = await closeAssignment(tx, input.gymId, input.userMembershipId, endsOn, input.actor.name);
  if (closedAs === CANCELS_AT_PERIOD_END_STATUS) await linkCancellingPlan(tx, input.gymId, draftId, input.userMembershipId);
  await syncPlanSnapshot(tx, input.gymId, set.id);
  await syncPlanSnapshot(tx, input.gymId, draftId);
  return { kind: 'ok', productSetId: draftId };
}

/* ── Mutators for the edits that are not plain Draft writers ─────────────── */

/** Applies a Promotion to the version being edited (the Draft writer's own rules). */
export function applyPromotionMutator(gymId: string, actor: string | null, promotionId: number) {
  return async (tx: Tx, draft: LockedDraft): Promise<{ ok: true } | DraftRefusal> => {
    if (draft.membership_plan_id == null) {
      return { kind: 'invalid', message: 'A ProductSet without a Membership Plan takes no Promotion' };
    }
    const { applyPromotionToProductSet, validatePromotionSelection } = await import('./membership-promotions');
    const { assignmentBeingEdited } = await import('./membership-promotions');
    const refusal = await validatePromotionSelection(gymId, draft.membership_plan_id, [promotionId], draft.owner_member_id,
      await assignmentBeingEdited(tx, draft.id, draft.plan_snapshot_id));
    if (refusal) return { kind: 'invalid', message: refusal.error };
    try {
      await applyPromotionToProductSet(tx, gymId, actor, draft.id, promotionId,
        draft.plan_snapshot_id !== undefined ? { planSnapshotId: draft.plan_snapshot_id } : {});
    } catch (err: any) {
      if (err?.status === 409) return { kind: 'conflict', error: err.message, message: err.message };
      if (err?.status) return { kind: 'invalid', message: err.message };
      throw err;
    }
    return { ok: true };
  };
}

/**
 * Revokes an applied Promotion on the new version: the application is kept with
 * `status = 'revoked'` and the moment, because the Billing Events ledger tags a
 * charge by the window the application stood (#635 stage 9) — a committed
 * version's history is never a deletion.
 *
 * #2880: an application that is still a Draft's **reference** (no snapshot taken,
 * `draftReferenceApplicationSql()`) is a provisional selection, not history, so
 * removing it deletes the row — with any earlier removed reference of the same
 * Promotion on that Draft — and re-applying it inserts one fresh reference. A
 * confirmed application a clone Draft carries over is revoked exactly as before.
 */
export function revokePromotionMutator(promotionId: number, actor: string | null) {
  return async (tx: Tx, draft: LockedDraft): Promise<{ ok: true } | DraftRefusal> => {
    // M4b-2: revoking changes the plan's applied Promotions, so it is done on the version's own copy of the
    // plan. #4881 stage 2: the plan the edit names (`reconfigureProjected()`), else the version's only one.
    let planSnapshotId = draft.plan_snapshot_id;
    if (planSnapshotId === undefined) {
      const sole = await solePlanSnapshotId(tx, draft.gym_id, draft.id);
      const { ownPlanSnapshot } = await import('./plan-snapshot-ownership');
      if (sole != null) planSnapshotId = await ownPlanSnapshot(tx, draft.gym_id, draft.id, sole);
    }
    // #3026 stage 3d-1: a Plan application is the plan snapshot's own row, removed there first
    // (a Draft's reference deleted, a confirmed application revoked and kept).
    const onSnapshot = await removePlanPromotion(tx, draft.gym_id, draft.id, promotionId, actor, planSnapshotId);
    // #3026 stage 3d-3c: a Product-target application is its line's Product snapshot row, removed there
    // by the same rule.
    const onLines = await removeProductPromotion(tx, draft.gym_id, draft.id, promotionId, actor);
    if (onSnapshot === 'none' && onLines === 'none') return { kind: 'not_found' };
    return { ok: true };
  };
}
