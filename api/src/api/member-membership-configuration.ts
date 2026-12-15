import { localizeSnapshotPlanNames } from './plan-snapshot-names';
import { resolveCurrentProductSet } from '../domain/currentProductSet';
import { cartExpiresInSeconds, setCartExpiredSql, setCartExpiresInSecondsSql } from '../domain/cartExpiry';
import { pendingPaymentExpiresInSecondsSql } from '../domain/productSet';
import { withDerivedBilling } from './derived-billing';
import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { loadServicesForAssignments } from './user-membership-services';
import { newMemberCutoff, qualifiesAsNewMember } from '../domain/newMemberEligibility';
import { currentMembershipFees } from './membership-fee-pricing';
import { LIFECYCLE_STATUS_SQL } from './user-memberships';
import { ownerInCartSetId, pendingCancellationEndDates } from './plan-pending-cancellation';
import { CANCELLED_PLAN_SET_SQL } from './cancelled-plan-sets';
import { MEMBER_MEMBERSHIP_SQL, assignmentRelationship } from '../domain/assignmentRelationship';
import { primaryPlanSnapshotSql, promotionHolderSql } from './plan-snapshot-lines';
import { ASSIGNMENT_HISTORY_ROWS_SQL, assignmentOfAnchorSql, productSetLegacyAssignmentIdSql, productSetAssignmentSql } from '../domain/planAssignments';
import { purchaseView } from '../domain/purchaseView';
import { visiblePaidCartSql } from '../domain/paidCartVisibility';
import { hasPendingPaymentPurchase } from './pending-purchase-guard';

/**
 * #634 (stage 3) — the Member's Membership configuration, read in one call.
 *
 * #634 §13 split the Member → Membership experience into independent sections:
 * MEMBERSHIP PLANS, ADDITIONAL SERVICES and BILLING SIMULATION. The simulation
 * already has its own endpoint (#629, billing-simulation.ts); this one feeds the
 * other two.
 *
 * They are served together rather than as two endpoints because they are one
 * consistent picture of the same Member — the Services section exists at Member
 * level (never nested inside a Membership Plan card, §13), so each row has to
 * carry the Assigned Plan it belongs to, and fetching them per plan from the
 * browser would be an N+1 that could also tear. Read-only end to end; it writes
 * nothing and persists nothing.
 *
 * #931 — it reports **no** Promotions. A Promotion applies to a Membership Plan
 * or a Product, never to a Member, so there is no Member-level Promotions
 * section to feed: the applications an Assigned Plan was agreed with are read
 * from that assignment's own routes (GET /user-memberships/:id/promotions) and
 * displayed on the Assigned Plans card, from each application's own snapshot
 * (#635 §16). Nothing about applying, revoking or pricing a Promotion changed —
 * `new_member_eligible` below is still reported per plan, and the apply paths
 * are still the enforcement point.
 *
 * Writes stay on the existing per-Assigned-Plan routes — POST
 * /user-memberships (add a plan), POST/DELETE /user-memberships/:id/services —
 * so there is exactly one enforcement point per rule and this module holds no
 * business logic.
 */

// The statuses that still have billing ahead of them, and therefore the
// assignments whose Services are part of the Member's *current*
// configuration. Deliberately the same list the Billing Simulation consolidates
// (SIMULATED_STATUSES in billing-simulation.ts), so the three configuration
// sections and the simulation below them can never disagree about which plans
// count — #1108 stage 1 added `draft` to both for that reason: a Draft is what
// the staff are configuring, so it has to appear on the Member card beside the
// forecast that projects it.
const LIVE_STATUSES = ['in_cart', 'pending_payment', 'active', 'to_be_canceled', 'paused'] as const;

/**
 * #4401 — the running assignment an assignment's anchor snapshot was copied from: an `⋮ → Edit`
 * Draft owns a copy of the running plan's snapshot (`createDraftSetFromActive()` /
 * `adoptDraftForEdit()` → `ownPrimaryPlanSnapshot()`) and is then anchored on it, so the copy's
 * `copied_from_plan_snapshot_id` names a snapshot of the edited assignment. An independent Add
 * freezes a fresh snapshot (`addPlanSnapshotToProductSet()`, no lineage) and answers NULL. Derived
 * from the lineage on read; nothing is stored.
 */
const EDITED_ASSIGNMENT_SQL = `(SELECT src.anchor_plan_snapshot_id
    FROM plan_snapshots anc JOIN plan_snapshots src ON src.id = anc.copied_from_plan_snapshot_id
   WHERE anc.id = um.id AND anc.gym_id = um.gym_id AND src.gym_id = anc.gym_id
     AND src.anchor_plan_snapshot_id IS NOT NULL AND src.anchor_plan_snapshot_id <> anc.id)`;

// mysql2 may return DATE columns as Date objects rather than strings depending
// on the connection's timezone config (same note as user-memberships.ts and
// user-membership-services.ts). Every date leaves this module as a plain
// YYYY-MM-DD string, matching the `services` rows, so one payload never mixes
// bare dates with full timestamps and the browser has no timezone to shift by.
function toDateOnly(v: unknown): string | null {
  if (v == null) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

// #635 stage 4: the Membership Plan card used to list the plan's Included
// Services (`plan_allowances`) here. The concept is retired (migration 177) —
// which activities a Member may book is now the Activity Type's own eligible-plan
// list, configured from the Activity Types page.

export const memberMembershipConfigurationRouter = Router({ mergeParams: true });

memberMembershipConfigurationRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const memberId = Number((req.params as any).memberId);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    return res.status(400).json({ error: 'memberId must be a positive integer' });
  }

  const { rows: memberRows } = await db.query(
    'SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [memberId, gymId],
  );
  if (memberRows.length === 0) return res.status(404).json({ error: 'Member not found' });

  // Every assignment, oldest first, so a newly added plan lands at the end (#3111) — the Member page has shown the full plan
  // history since #412 and #634 §14 does not retire it; `is_live` marks the
  // ones the Services section and the simulation act on. #2125 M6b-31: each assignment is read
  // off its current plan snapshot (`ASSIGNMENT_HISTORY_ROWS_SQL`), its creator off its anchor
  // snapshot and its last modifier off the latest snapshot that recorded one.
  const { rows: rawPlans } = await db.query(
    `SELECT um.id, um.membership_plan_id, um.status,
            um.starts_at, um.ends_at,
            um.closed_at, um.created_at, um.created_by,
            um.modified_at, um.modified_by, um.deleted_at, um.deleted_by,
            um.member_id AS owner_member_id,
            p.name AS plan_name, um.current_plan_snapshot_id,
            COALESCE(p.image_thumbnail_url, p.image_url) AS plan_image_thumbnail_url,
            ${LIFECYCLE_STATUS_SQL} AS lifecycle_status,
            ${EDITED_ASSIGNMENT_SQL} AS edits_assignment_id,
            um.status IN (${LIVE_STATUSES.map(() => '?').join(',')}) AS is_live,
            (um.status IN ('active_cancel_at_period_end', 'to_be_reactivated', 'to_be_canceled_immediately', 'cancelled') AND um.ends_at IS NOT NULL AND um.ends_at >= UTC_DATE()) AS is_cancelled_valid,
            (um.ends_at IS NOT NULL AND um.ends_at < UTC_DATE()) AS is_past,
            -- #4434: a plan staff added beside the cart's own (an assignment its In Cart set does not
            -- project): listed as a row like any other, its configuration is not edited from the row.
            (um.status IN ('in_cart', 'pending_payment') AND NOT EXISTS (
               SELECT 1 FROM product_set_plan_snapshots acj
                WHERE acj.plan_snapshot_id = um.current_plan_snapshot_id AND acj.projects_assignment = 1)) AS added_to_cart
     FROM ${ASSIGNMENT_HISTORY_ROWS_SQL} um
     LEFT JOIN membership_plans p ON p.id = um.membership_plan_id
     WHERE um.gym_id = ? AND ${MEMBER_MEMBERSHIP_SQL}
     ORDER BY um.created_at ASC, um.id ASC`,
    [...LIVE_STATUSES, gymId, gymId, memberId, memberId],
  );

  // #1325: the next billing date of a plan a ProductSet bills is its ledger's.
  // #3983/#3985: `plan_name` as the assignment's snapshot froze it, in the request's language.
  const plans = await localizeSnapshotPlanNames(await withDerivedBilling(gymId, rawPlans as any[]));
  // #3302: a plan marked `to_be_canceled` in its owner's open Draft reads the end date Save & Pay
  // will give it, from the one helper the commit uses — never its stored (open-ended) `ends_at`.
  const pendingEnds = new Map<number, string>();
  const markedOwners = [...new Set(plans.filter((p: any) => p.status === 'to_be_canceled').map((p: any) => Number(p.owner_member_id)))];
  const todayIso = new Date().toISOString().slice(0, 10);
  for (const ownerId of markedOwners) {
    const setId = await ownerInCartSetId(db as any, gymId, ownerId);
    if (setId == null) continue;
    for (const [id, endsOn] of await pendingCancellationEndDates(db as any, { gymId, productSetId: setId, today: todayIso })) {
      pendingEnds.set(id, endsOn);
    }
  }
  const livePlans = plans.filter((p: any) => Number(p.is_live) === 1);
  const planNameById = new Map<number, string | null>(livePlans.map((p: any) => [p.id, p.plan_name]));
  const liveIds = livePlans.map((p: any) => p.id as number);

  const services = await loadServicesForAssignments(gymId, liveIds);

  // #634 §3 — whether a Promotion flagged "Only applicable for new members"
  // would be accepted on each plan. It is a property of the *Member*, but it is
  // reported per Assigned Plan because the plan a Promotion is attached to
  // never counts against its own Member (see new-member-eligibility.ts) — so
  // the answer differs between a Member's first plan and their second. The
  // enforcement point is and stays the apply path; this is the same answer, read
  // without attempting one.
  const cutoff = newMemberCutoff(new Date());

  // #635 stage 15 — what each plan costs is resolved per assignment on the cycle
  // it is next charged for, not read off a stored column: a Free Period reads €0
  // and an applied Promotion's discount stops with the Promotion's own timeline.
  const fees = await currentMembershipFees(gymId, plans.map((p: any) => Number(p.id)));

  // #1325 PR 3b — the member's in-flight ProductSet versions (a Draft being
  // configured, or a Save & Pay awaiting its first payment). They have no
  // assignment yet — that is what activation projects — so they are reported
  // beside `plans` for the Member card to show and act on. A Draft idle past two
  // hours is reported `expired` and is never offered an action.
  const { rows: inFlightRaw } = await db.query<any>(
    `SELECT ps.id, ps.status, ps.starts_at, ps.created_by, ${productSetLegacyAssignmentIdSql()} AS user_membership_id, ps.membership_plan_id,
            ${setCartExpiredSql('ps')} AS expired,
            ${setCartExpiresInSecondsSql('ps')} AS expires_in_seconds,
            ${pendingPaymentExpiresInSecondsSql('ps')} AS payment_expires_in_seconds,
            mp.name AS plan_name, ${primaryPlanSnapshotSql('ps.id', 'ps.gym_id')} AS current_plan_snapshot_id,
            pu.id AS purchase_id, pu.name AS purchase_name, pu.status AS purchase_status,
            (SELECT be.amount FROM billing_events be
              WHERE be.product_set_id = ps.id AND be.event_type = 'payment_recorded' AND be.cancelled_at IS NULL
              ORDER BY be.id DESC LIMIT 1) AS amount_due
       FROM product_sets ps
       LEFT JOIN membership_plans mp ON mp.id = ps.membership_plan_id
       LEFT JOIN purchases pu ON pu.id = ps.purchase_id AND pu.gym_id = ps.gym_id
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status IN ('in_cart', 'pending_payment')
      ORDER BY ps.id DESC`,
    [gymId, memberId],
  );
  const inFlight = await localizeSnapshotPlanNames(inFlightRaw as any[]);

  // #2966 stage 4 — the further plans an in-flight version holds only as plan snapshots (staff
  // added them to the cart through `POST /product-sets/:id/plans`): no assignment
  // represents them, so the Member card lists them from the version's own snapshots. The set's
  // primary plan is the version's own plan row, and a snapshot an assignment names is already
  // one of `plans`.
  const inFlightIds = (inFlight as any[]).map((r) => Number(r.id));
  const addedBySet = new Map<number, any[]>();
  if (inFlightIds.length > 0) {
    const { rows: addedRowsRaw } = await db.query<any>(
      `SELECT pp.product_set_id, s.id AS plan_snapshot_id, s.membership_plan_id, s.starts_at, mp.name AS plan_name
         FROM product_set_plan_snapshots pp
         JOIN plan_snapshots s ON s.id = pp.plan_snapshot_id AND s.gym_id = ?
         LEFT JOIN membership_plans mp ON mp.id = s.membership_plan_id
        WHERE pp.product_set_id IN (${inFlightIds.map(() => '?').join(',')})
          AND pp.entitlement_only = 0
          AND s.anchor_plan_snapshot_id IS NULL
          AND s.id <> COALESCE(${primaryPlanSnapshotSql('pp.product_set_id', '?')}, 0)
        ORDER BY pp.id`,
      [gymId, ...inFlightIds, gymId],
    );
    // #3985: each added plan's name as its own snapshot froze it.
    const addedRows = await localizeSnapshotPlanNames(addedRowsRaw as any[], { snapshotKey: 'plan_snapshot_id' });
    for (const r of addedRows) {
      const list = addedBySet.get(Number(r.product_set_id)) ?? [];
      list.push({
        plan_snapshot_id: Number(r.plan_snapshot_id),
        membership_plan_id: r.membership_plan_id != null ? Number(r.membership_plan_id) : null,
        plan_name: r.plan_name ?? null,
        starts_at: toDateOnly(r.starts_at),
        promotions: [] as Array<{ id: number; promotion_id: number; promotion_name: string | null }>,
      });
      addedBySet.set(Number(r.product_set_id), list);
    }

    // #2966 stage 8 — the Promotions applied to each added plan (stage 7 writes them on that plan's
    // own snapshot as Draft references): the standing rows of the snapshot's Promotion holder, the
    // one place every plan snapshot's applications are read from. Display only.
    const added = [...addedBySet.values()].flat();
    if (added.length > 0) {
      const { rows: promoRows } = await db.query<any>(
        `SELECT s.id AS plan_snapshot_id, pps.id, pps.promotion_id, p.name AS promotion_name
           FROM plan_snapshots s
           JOIN plan_promotion_snapshots pps
             ON pps.plan_snapshot_id = ${promotionHolderSql('s.id')} AND pps.gym_id = s.gym_id
           LEFT JOIN promotions p ON p.id = pps.promotion_id
          WHERE s.gym_id = ? AND s.id IN (${added.map(() => '?').join(',')}) AND pps.status = 'applied'
          ORDER BY pps.id`,
        [gymId, ...added.map((a) => a.plan_snapshot_id)],
      );
      const bySnapshot = new Map(added.map((a) => [a.plan_snapshot_id, a]));
      for (const r of promoRows) {
        bySnapshot.get(Number(r.plan_snapshot_id))?.promotions.push({
          id: Number(r.id),
          promotion_id: Number(r.promotion_id),
          promotion_name: r.promotion_name ?? null,
        });
      }
    }
  }

  // #2747 stage 2 — a plan chosen and then cancelled while it awaited its first
  // payment: the Product Set is kept as `cancelled` and, having never been linked
  // to an assignment, is not one of `plans`. The Member card lists it under Past.
  const { rows: cancelledSetsRaw } = await db.query<any>(
    `SELECT ps.id, ps.membership_plan_id, mp.name AS plan_name, ps.starts_at, ps.cancelled_at, ps.cancelled_by,
            ${primaryPlanSnapshotSql('ps.id', 'ps.gym_id')} AS current_plan_snapshot_id,
            (SELECT be.amount FROM billing_events be
              WHERE be.product_set_id = ps.id AND be.event_type = 'payment_recorded'
              ORDER BY be.id DESC LIMIT 1) AS amount_due
       FROM product_sets ps
       LEFT JOIN membership_plans mp ON mp.id = ps.membership_plan_id
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ${CANCELLED_PLAN_SET_SQL}
      ORDER BY ps.id DESC`,
    [gymId, memberId],
  );
  const cancelledSets = await localizeSnapshotPlanNames(cancelledSetsRaw as any[]);

  // #1463 — the Products tab is organised around one ProductSet: the version
  // being configured (or awaiting payment) if there is one, otherwise the Active
  // one, with every Superseded version as history. A pure read: nothing here
  // creates a Billing Event. `ends_at` is the plan's end date of the assignment
  // the version projects (null while open-ended or never projected). #2125 M6b-28: read off the
  // assignment's current plan snapshot, never the `user_memberships` row; M6b-37: found through
  // the set's anchor `ps.plan_assignment_id`, not `ps.user_membership_id`.
  const { rows: setRowsRaw } = await db.query<any>(
    `SELECT ps.id, ps.status, ps.starts_at, ps.created_at, ps.created_by,
            ps.activated_at, ps.superseded_at,
            ${setCartExpiredSql('ps')} AS expired,
            ${setCartExpiresInSecondsSql('ps')} AS expires_in_seconds,
            mp.name AS plan_name, mp.lifecycle_status AS plan_status, pa.ends_at AS ends_at,
            ${primaryPlanSnapshotSql('ps.id', 'ps.gym_id')} AS current_plan_snapshot_id
       FROM product_sets ps
       LEFT JOIN membership_plans mp ON mp.id = ps.membership_plan_id
       LEFT JOIN plan_snapshots pa ON pa.gym_id = ps.gym_id AND ${assignmentOfAnchorSql(productSetAssignmentSql('ps'), 'pa')}
      WHERE ps.gym_id = ? AND ps.owner_member_id = ?
      ORDER BY ps.id DESC`,
    [gymId, memberId],
  );
  // #3985: each version's plan name as its primary snapshot froze it.
  const setRows = await localizeSnapshotPlanNames(setRowsRaw as any[]);
  const summary = (r: any) => ({
    id: Number(r.id),
    status: String(r.status),
    plan_name: r.plan_name ?? null,
    // #1490 — the Membership Plan's own status, distinct from the version's.
    plan_status: r.plan_status ?? null,
    starts_at: toDateOnly(r.starts_at),
    ends_at: toDateOnly(r.ends_at),
    created_at: toDateOnly(r.created_at),
    created_by: r.created_by ?? null,
    expired: Number(r.expired) === 1,
    expires_in_seconds: cartExpiresInSeconds(r.expires_in_seconds),
  });
  // #1582 — one resolver decides the current version; an ambiguous chain
  // (never expected: migration 246's UNIQUE keys forbid it) reports no current.
  const resolved = resolveCurrentProductSet(setRows as any[]);
  const currentRow = resolved.kind === 'current' ? resolved.current : null;
  if (resolved.kind === 'ambiguous') {
    console.error(`member ${memberId}: ambiguous ProductSets (${resolved.reason})`);
  }
  // #3307 stage 2 — the owner's paid cart the Summary keeps showing: completed within the last hour
  // and not followed by a newer cart (`domain/paidCartVisibility.ts`), with the Product Set it
  // holds (if any) and its checkout's Billing Event. Read only; nothing here moves a cart.
  const { rows: paidRows } = await db.query<any>(
    `SELECT p.id AS purchase_id, p.name AS purchase_name, p.status AS purchase_status, p.completed_at,
            (SELECT MAX(ps.id) FROM product_sets ps WHERE ps.gym_id = p.gym_id AND ps.purchase_id = p.id) AS product_set_id,
            (SELECT be.id FROM billing_events be
              WHERE be.gym_id = p.gym_id AND be.purchase_id = p.id
                AND be.event_type IN ('payment_recorded','product_purchase')
              ORDER BY be.id DESC LIMIT 1) AS billing_event_id
       FROM purchases p
      WHERE p.gym_id = ? AND p.owner_member_id = ? AND ${visiblePaidCartSql('p')}
      ORDER BY p.id DESC LIMIT 1`,
    [gymId, memberId],
  );
  const paid = paidRows[0];
  let paidAmount: number | null = null;
  if (paid?.billing_event_id != null) {
    const { rows: ev } = await db.query<any>(
      'SELECT amount FROM billing_events WHERE id = ? AND gym_id = ?', [paid.billing_event_id, gymId]);
    paidAmount = ev[0]?.amount != null ? Number(ev[0].amount) : null;
  }
  const paidCart = paid && purchaseView(paid) ? {
    purchase: purchaseView(paid),
    product_set_id: paid.product_set_id != null ? Number(paid.product_set_id) : null,
    billing_event_id: paid.billing_event_id != null ? Number(paid.billing_event_id) : null,
    amount: paidAmount,
    completed_at: paid.completed_at instanceof Date ? paid.completed_at.toISOString() : paid.completed_at ?? null,
  } : null;

  // #3355 stage 1 — whether + Add Product / + Add Membership Plan may open their workflow.
  const hasPendingPurchase = await hasPendingPaymentPurchase(db, gymId, memberId);

  res.json({
    paid_cart: paidCart,
    has_pending_payment_purchase: hasPendingPurchase,
    current_product_set: currentRow ? summary(currentRow) : null,
    past_product_sets: setRows.filter((r: any) => r.status === 'superseded').map(summary),
    product_sets: inFlight.map((r: any) => ({
      id: Number(r.id),
      status: String(r.status),
      plan_name: r.plan_name ?? null,
      // #2742 — the assignment the version already projects or is linked to (an Admin
      // Draft or Save & Pay), else null: a Members App plan awaiting its first payment has
      // no assignment until activation, so the Member card lists it from this row.
      user_membership_id: r.user_membership_id != null ? Number(r.user_membership_id) : null,
      membership_plan_id: r.membership_plan_id != null ? Number(r.membership_plan_id) : null,
      starts_at: toDateOnly(r.starts_at),
      amount_due: r.amount_due != null ? Number(r.amount_due) : null,
      expired: Number(r.expired) === 1,
      expires_in_seconds: cartExpiresInSeconds(r.expires_in_seconds),
      // #3307 stage 4 — a Pending Payment's 24-hour expiry (seconds, the server's clock), for the
      // Summary row's countdown; null for a Draft.
      payment_expires_in_seconds: cartExpiresInSeconds(r.payment_expires_in_seconds),
      created_by: r.created_by ?? null,
      // #2966 stage 4: the further plans this version holds as plan snapshots only.
      added_plans: addedBySet.get(Number(r.id)) ?? [],
      // #3270: the purchase (#3251's cart) the version belongs to: its persisted name basis (the
      // creation instant, UTC ISO) and its status. The Admin composes the heading from them.
      purchase: purchaseView(r),
    })),
    cancelled_product_sets: cancelledSets.map((r: any) => ({
      id: Number(r.id),
      status: 'cancelled',
      plan_name: r.plan_name ?? null,
      user_membership_id: null,
      membership_plan_id: Number(r.membership_plan_id),
      starts_at: toDateOnly(r.starts_at),
      cancelled_at: toDateOnly(r.cancelled_at),
      cancelled_by: r.cancelled_by ?? null,
      amount_due: r.amount_due != null ? Number(r.amount_due) : null,
      expired: false,
      created_by: null,
    })),
    plans: plans.map((p: any) => ({
      id: p.id,
      membership_plan_id: p.membership_plan_id,
      plan_name: p.plan_name,
      // #4283: the Membership Plan's thumbnail, for the Deactivate member review.
      plan_image_thumbnail_url: p.plan_image_thumbnail_url ?? null,
      status: p.status,
      // #1051 — the Member's plans are shown with the Assigned Plans page's own
      // table, so they carry the same date-aware projection of `status` that
      // page's Status column reads (`LIFECYCLE_STATUS_SQL`, decided once in
      // user-memberships.ts). It is read-only and overrides nothing: `status`
      // above is still the stored column every write path acts on, and
      // `is_live` below is still what splits Active from Past.
      lifecycle_status: p.lifecycle_status,
      // #4401: the running assignment an `⋮ → Edit` Draft is a copy of (null for an independent
      // Add, which freezes a fresh snapshot). Only that assignment is replaced in the Member card's
      // view while the Draft is in flight; another instance of the same Membership Plan stays listed.
      edits_assignment_id: p.edits_assignment_id == null ? null : Number(p.edits_assignment_id),
      membership_fee: fees.get(Number(p.id)) ?? null,
      // #958 — the Assigned Membership Plan card shows who created the
      // assignment and when, beside its dates and status. Both are the
      // assignment's anchor snapshot's (`ASSIGNMENT_HISTORY_ROWS_SQL`), stored when
      // the assignment is created, so no card costs an `audit_logs` subquery.
      // `created_at` is a DATETIME, reported as a bare date like every other
      // date in this payload (see `toDateOnly` above).
      created_at: toDateOnly(p.created_at),
      created_by: p.created_by ?? null,
      // #1182 stage 3: the row's own plain-text snapshots — who last modified
      // it (a person, `System` for a run or the payment webhook), with the
      // moment, and the soft-delete pair (nothing soft-deletes an assignment
      // today; a Draft is a hard delete).
      modified_at: p.modified_at ?? null,
      modified_by: p.modified_by ?? null,
      deleted_at: p.deleted_at ?? null,
      deleted_by: p.deleted_by ?? null,
      starts_at: toDateOnly(p.starts_at),
      ends_at: pendingEnds.get(Number(p.id)) ?? toDateOnly(p.ends_at),
      // Derived by `withDerivedBilling()` above (#1325).
      next_billing_date: toDateOnly(p.next_billing_date),
      // #1191 — derived: a covered Member of someone else's Membership sees
      // the same contract as `linked`; the owner sees `primary`.
      assignment_relationship: assignmentRelationship(memberId, p.owner_member_id),
      is_live: Number(p.is_live) === 1,
      added_to_cart: Number(p.added_to_cart) === 1,
      // #2549 — a cancelled plan is still valid until its effective end date (`ends_at`, the last
      // paid day, #1196): the Active/Past split reads this, the stored `status` is unchanged.
      is_current: Number(p.is_live) === 1 || Number(p.is_cancelled_valid) === 1,
      // #2887: a Past Plan is its plan snapshot's own end date strictly before today (a null end date never is).
      is_past: Number(p.is_past) === 1,
      new_member_eligible: qualifiesAsNewMember(plans as any, cutoff, Number(p.id)),
    })),
    services: services.map((s) => ({ ...s, plan_name: planNameById.get(s.user_membership_id) ?? null })),
  });
});
