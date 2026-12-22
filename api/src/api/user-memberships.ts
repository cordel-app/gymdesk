import { planNameSql } from '../domain/planDisplayName';
import { localizeCatalogueNames } from './catalogue-names';
import { localizeSnapshotPlanNames } from './plan-snapshot-names';
import { loadAssignmentPlanHistory } from './assignment-plan-history';
import { primaryPlanSnapshotId, promotionHolderSql, setOwnerIsBeneficiary } from './plan-snapshot-lines';
import { planAssignabilityRefusal, type PlanAssignmentChannel } from '../domain/planAssignability';
import { purchaseOfSet, stampEventPurchase } from './purchases';
import { ensurePaidEventDocumentsLater } from './paid-event-documents';
import { recordPaymentAttempt } from './payment-attempt';
import { parseManualPaymentMethod } from '../domain/paymentAttemptMethod';
import { eventsOfAssignmentParams, eventsOfAssignmentSql } from '../domain/billingEventOwnership';
import { loadDerivedBilling, withDerivedBilling } from './derived-billing';
import { redirectEditToProductSet, redirectRetireToProductSet } from './assignment-edit-redirect';
import { lockEditableDraft } from './editable-draft';
import { adoptDraftForEdit, createDraftSetForAssignment, createDraftSetFromActive, deleteLinkedDraftSet, writeDiscountOnVersion, writeDraftAssignmentDates } from './assignment-draft-set';
import { ASSIGNMENT_CONFIG_JOIN, assignmentConfig, assignmentPlanSnapshotId, assignmentVersionId, withAssignmentConfig } from './assignment-config';
import { ANCHOR_PLAN_SNAPSHOT_VALUE_SQL, ASSIGNMENT_HISTORY_ROWS_SQL, assignmentOfLegacyIdSql, GYM_ASSIGNMENT_ROWS_SQL, editedAssignmentSql, isCurrentAssignmentSnapshotSql, productSetCarriedAssignmentsSql } from '../domain/planAssignments';
import { lockAssignmentRecord, writeAssignmentReplacement } from './plan-assignment-sync';
import { loadAssignmentAssigneeOptions, parseSection as parseUnitSection, writeUnitAssignees } from './plan-unit-assignees';
import { draftOwesOnlyLater, activeSetCarryingAssignment, pendingSetIdForAssignment, setLinksAssignment, linkInitialPaymentToSet, openInitialEventForAssignment, productSetIdForAssignment } from './product-set-bridge';
import { setBillingDuration as psSetBillingDuration, setMembershipFeePrice as psSetMembershipFeePrice, setFeeBenefit as psSetFeeBenefit, writeBenefitSection as psWriteBenefitSection, setBillingCadence as psSetBillingCadence, addCoveredMember as psAddCoveredMember, removeCoveredMember as psRemoveCoveredMember, setPlanBeneficiaries as psSetPlanBeneficiaries, syncMandatoryQuantities } from './product-set-draft';
import { beneficiarySelectionError, parseBeneficiaryIds, parseMemberLimitInput, toPlanMemberLimit } from '../domain/planBeneficiaries';
import { ownerFamilyMemberIds } from './owner-family';
import { Router } from 'express';
import { selectPlanTaxRates } from '../domain/planTaxRate';
import { computePriceFields } from './products';
import { db, Tx } from '../infra/db';
import { currentRequestIsGymManager } from '../infra/requestChannel';
import { getTenantContext, requireRole, requireModuleWrite } from '../infra/tenantContext';
import { parseQuery, z } from '../infra/validate';
import { recordStatusChange, sourceForRole } from './billing-events';
import { recordAudit } from '../infra/audit';
import { markPlanForCancellation, unmarkPlanForCancellation } from './plan-pending-cancellation';
import { markPlanForReactivation, unmarkPlanForReactivation } from './plan-pending-reactivation';
import { markPlanForImmediateCancellation, unmarkPlanForImmediateCancellation } from './plan-pending-immediate-cancellation';
import { handleDupEntry } from '../infra/db-helpers';
import { resolveRequestActor } from '../domain/auditActor';
import { cancelPendingProductSet, reconcileSetPayments } from './product-set-cancellation';
import { syncPlanSnapshotsForAssignment } from './plan-snapshot-sync';
import { logger } from '../lib/logger';
import {
  applyPromotionToMembership,
  fetchAppliedPromotions,
  assignmentPromotionEditability,
  fetchLiveBenefits,
  membershipFeeBenefitsFromSnapshot,
  validatePromotionSelection,
} from './membership-promotions';
import { loadAssignedPlanServices } from './user-membership-services';
import {
  currentCycleDate,
  currentMembershipFee,
  currentMembershipFees,
  loadFeeAssignment,
  priceMembershipFeeOn,
  type DueMembershipFee,
  type FeeAssignmentRow,
} from './membership-fee-pricing';
import { assignedPlanFeeTimeline, assignedPlanFeeTimelineById } from './assigned-plan-fee-timeline';
import { assignedPlanBillingForecast } from './assigned-plan-billing-forecast';
// #2624 stage 3 — the snapshot with each line's Final Price including its Promotion Benefit.
import {
  loadPricedAssignedPlanBenefitSection,
  loadPricedAssignedPlanSnapshot,
} from './assigned-plan-line-prices';
import { resolveDeclinedBenefits, recordDeclinedBenefitsAudit } from './declined-plan-benefits';
import { loadOptionalPlanOffers } from './optional-plan-offers';
import {
  ProductBenefitCategory,
  classifyProduct,
} from '../domain/productClassification';
import {
  AppliedPromotionForBilling,
  MembershipFeeBenefit,
  PromotionApplicationWindow,
  selectPersistedBillingEventsInRange,
} from '../domain/assignedPlanBillingEvents';
import {
  PERSONAL_FEE_BENEFIT_ACTIONS,
  PersonalFeeBenefitAction,
  isPersonalFeeBenefitAction,
  parsePersonalFeeBenefitInput,
  toPersonalFeeBenefit,
  type PersonalFeeBenefit,
} from '../domain/personalFeeBenefit';
import {
  feeUnitBenefit, parseFeeMemberDiscountsInput, toFeeMemberDiscount, type FeeMemberDiscount,
} from '../domain/feeMemberDiscounts';
import {
  LiveAssignment,
  activePlanConflictBody,
  parseConflictResolution,
  addPlanUnsupportedBody,
} from '../domain/oneActivePlan';
import {
  findLiveAssignmentsForMembers,
  membershipPlanName,
} from './one-active-plan';
import { LINKED_READ_ONLY_ERROR, MEMBER_MEMBERSHIP_SQL, assignmentRelationship, AssignmentRelationship } from '../domain/assignmentRelationship';
import {
  ASSIGNMENT_STATUSES, AssignmentStatus, CANCELLED_ASSIGNMENT_STATUSES, CANCELLED_ASSIGNMENT_STATUSES_SQL, CANCELS_AT_PERIOD_END_STATUS,
} from '../domain/assignmentStatus';
import { CommitOutcome, PENDING_PAYMENT_STATUS, SubmitOutcome, commitAssignment, submitForPayment } from './assignment-commit';
import { ASSIGNMENT_BENEFICIARIES } from '../domain/assignmentBeneficiaries';
import { loadPlanAccessEntries } from './plan-center-access';
import { writeAssignmentLifecycle } from './assignment-lifecycle-writer';
import { recordBillingEventCreatedAudit } from './billing-event-audit';
import { toMembershipFeeDurationUnit } from '../domain/membershipFeeBenefitWindow';
import { onScheduleSql } from '../domain/billingEventPersistedStatus';
import { payerForNewEvent } from './payer-resolution';

// #1108 stage 1 — an assignment is created `draft` and becomes `active` through
// one explicit commit. #511 stage 1 had added two pre-activation statuses,
// `draft` and `awaiting_payment`, which nothing ever wrote or read, so #786
// retired both (migration 198 narrowed the CHECK back) and recorded that a
// payment gate before activation would be "a schema widening and a ticket of
// its own". #1108 is that ticket; migration 227 is that widening, and it brings
// back `draft` alone — Pending Payment is stage 2's, arriving with the Save &
// Pay transaction that produces it rather than as a second value nothing can
// write. The ticket's "Closed" action still maps onto the existing 'cancelled'
// value rather than introducing a new terminal status.
// #2659 stage 1: the stored set is `ASSIGNMENT_STATUSES` (domain/assignmentStatus.ts),
// which adds `active_cancel_at_period_end` — read like `cancelled`, written by nothing yet.
const STATUSES = ASSIGNMENT_STATUSES;
type Status = AssignmentStatus;

// #511 §10 — the allowed status transitions, enforced by both PUT /:id (when
// `status` is set directly) and the dedicated /close, /pause and
// /reactivate actions below. 'expired' has no forward transitions here: it's
// only ever reached by assign-new-plan's supersede logic, never by request.
//
// #1108: `draft` has exactly two, and neither is reachable through `PUT /:id`.
// `draft -> active` is the commit — it has to run #956's one-plan check and
// supersede whatever it replaces, so it lives in `POST /:id/activate` and the
// PUT refuses it the way cancellation is refused and routed to DELETE. A Draft
// is cancelled through that same DELETE. There is no `draft -> paused`: pausing
// something that has never been active says nothing.
//
// #1108 stage 2: `pending_payment` sits between the two. `draft -> pending_payment`
// is Save & Pay (`POST /:id/save-and-pay`) and `pending_payment -> active` is
// the payment's confirmation (the webhook, or `POST /:id/record-payment`); a
// `PUT` reaches neither, for the reason above. A pending row is cancelled
// through DELETE / close, as a Draft is.
const ALLOWED_TRANSITIONS: Record<Status, readonly Status[]> = {
  in_cart: ['pending_payment', 'active', 'cancelled'],
  pending_payment: ['active', 'cancelled'],
  active: ['paused', 'cancelled'],
  paused: ['active', 'cancelled'],
  to_be_canceled: [],
  [CANCELS_AT_PERIOD_END_STATUS]: [],
  to_be_reactivated: [],
  to_be_canceled_immediately: [],
  cancelled: [],
  superseded: [],
  expired: [],
};

/**
 * The status every assignment path creates a row in (#1108 §1). A constant
 * rather than a literal in three INSERTs, so "a newly assigned plan is a Draft"
 * is one answer: `POST /`, `POST /:id/assign-new-plan` and
 * `POST /membership-plans/:id/assign` all write it, and stage 2's Save & Pay is
 * what moves a row out of it.
 */
export const ASSIGNMENT_CREATION_STATUS = 'in_cart';

// Lifecycle statuses (#410) — the date-aware projection computed in LIST_SELECT below,
// as opposed to STATUSES which is the raw stored `status` column.
const LIFECYCLE_STATUSES = ['in_cart', 'pending_payment', 'pending', 'active', 'paused', 'expired', 'cancels_on_end_date', 'cancelled', 'superseded'] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Accepts repeated `lifecycle_status=a&lifecycle_status=b` or a single comma-separated value.
const lifecycleStatusParam = z.preprocess((v) => {
  if (v === undefined) return undefined;
  const arr = Array.isArray(v) ? v : [v];
  return arr.flatMap((s) => String(s).split(',').map((x) => x.trim())).filter(Boolean);
}, z.array(z.enum(LIFECYCLE_STATUSES)).optional());

export const userMembershipsRouter = Router();

// ─── Primary / Linked context (#1191) ─────────────────────────────────────────
// A multi-member Membership is one contract. A caller viewing it from a covered
// Member's context names that Member with `?as_member_id=`; the context decides
// what it may do, and the server enforces it rather than the UI hiding buttons:
// a `linked` context reads the contract and never changes it, and never reads
// its Billing Events. Without the parameter nothing changes (the staff
// "contract" view is the Primary one).
async function viewContext(
  gymId: string, req: any, userMembershipId: string | number,
): Promise<{ status: 'none' } | { status: 'invalid' } | { status: 'ok'; relationship: AssignmentRelationship }> {
  const raw = req.query?.as_member_id;
  if (raw === undefined) return { status: 'none' };
  const memberId = Number(raw);
  if (!Number.isInteger(memberId) || memberId <= 0) return { status: 'invalid' };
  // #2125 M6b-23: the assignment's owner from its current plan snapshot.
  const { rows } = await db.query(
    `SELECT um.member_id FROM ${GYM_ASSIGNMENT_ROWS_SQL} um
     WHERE um.id = ? AND ${MEMBER_MEMBERSHIP_SQL}`,
    [gymId, userMembershipId, memberId, memberId],
  );
  if (rows.length === 0) return { status: 'invalid' };
  return { status: 'ok', relationship: assignmentRelationship(memberId, rows[0].member_id) };
}

userMembershipsRouter.use('/:id', async (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  try {
    const { gymId } = getTenantContext(req);
    const ctx = await viewContext(gymId, req, req.params.id);
    if (ctx.status === 'invalid') return res.status(404).json({ error: 'Membership not found' });
    if (ctx.status === 'ok' && ctx.relationship === 'linked') {
      return res.status(403).json({
        error: LINKED_READ_ONLY_ERROR,
        message: 'A linked Member cannot change the Membership; use the primary Member.',
      });
    }
    next();
  } catch (err) { next(err); }
});

// List joined to member + plan for display (rows returned by SELECT * plus display names).
//
// lifecycle_status (#410) is a read-only, date-aware projection of the stored
// `status` column for reporting/display — it never overrides `status` in the
// database or in the business logic elsewhere in this file. A future start
// date reads as 'pending' and a past end date on an otherwise-active row
// reads as 'expired', without requiring a cron job to flip `status` itself.
/**
 * The `lifecycle_status` projection itself, so the one place that decides it is
 * this constant rather than a CASE expression copied into a second query.
 *
 * #1051 gave it a second reader: the Member card shows its Assigned Plans with
 * the Assigned Plans page's own table, and a Status column that read the stored
 * `status` on one screen and this projection on the other would label the same
 * future-dated assignment `Active` here and `Pending` there. It takes `um` as
 * its table alias, which both callers already use.
 *
 * #2625: a `cancelled` row whose `ends_at` (the last paid day, #1196) is today
 * or later reads `cancels_on_end_date` — derived, never stored. Its date test is
 * `ENTITLED_ASSIGNMENT_SQL`'s own (`ends_at >= UTC_DATE()`), so the label says
 * "Cancels on End Date" exactly while the plan still entitles the member, and
 * becomes `cancelled` on the first day it no longer does, with no job.
 *
 * #2659 stage 1: the persisted `active_cancel_at_period_end` reads exactly the
 * same way — `cancels_on_end_date` while `ends_at` is today or later, else
 * `cancelled` — so a stored row and a derived one cannot be told apart. *
 * #2659 stage 2: the cancel paths now write `active_cancel_at_period_end`, the
 * existing rows were moved (migration 397) and a sweep moves the value to
 * `cancelled` once `ends_at` has passed, so the derivation from a `cancelled`
 * row is gone: only the stored value reads `cancels_on_end_date` (and reads
 * `cancelled` in the gap before the nightly sweep runs).
 */
export const LIFECYCLE_STATUS_SQL = `
  CASE
    WHEN um.status = '${CANCELS_AT_PERIOD_END_STATUS}' AND um.ends_at IS NOT NULL AND um.ends_at >= UTC_DATE() THEN 'cancels_on_end_date'
    WHEN um.status = '${CANCELS_AT_PERIOD_END_STATUS}' THEN 'cancelled'
    WHEN um.status = 'to_be_reactivated' THEN 'to_be_reactivated'
    WHEN um.status = 'to_be_canceled_immediately' THEN 'to_be_canceled_immediately'
    WHEN um.status = 'to_be_canceled' THEN 'to_be_canceled'
    WHEN um.status IN ('in_cart', 'pending_payment', 'paused', 'cancelled', 'expired', 'superseded') THEN um.status
    WHEN um.starts_at > CURDATE() THEN 'pending'
    WHEN um.ends_at IS NOT NULL AND um.ends_at < CURDATE() THEN 'expired'
    ELSE 'active'
  END`;

export const LIST_SELECT = `
  SELECT um.*,
         m.name AS member_name,
         m.email AS member_email,
         m.nif_nie_passport AS member_nif_nie_passport,
         ${planNameSql('p')} AS plan_name,
         p.member_limit AS plan_member_limit,
         ${LIFECYCLE_STATUS_SQL} AS lifecycle_status
  FROM ${ASSIGNMENT_HISTORY_ROWS_SQL} um
  JOIN members m ON m.id = um.member_id
  LEFT JOIN membership_plans p ON p.id = um.membership_plan_id
`;
// #2125 M6b-32: the rows are each assignment's current plan snapshot (`ASSIGNMENT_HISTORY_ROWS_SQL`,
// the Member card's plan history's own source), so `LIST_SELECT` binds one `?` first: the gym id.
// Every caller still scopes `um.gym_id` / `um.id` itself after it.
// Note: the commercial columns on `um.*` are the cache; `withAssignmentConfig()` overlays the
// version's own values (#1325 PR 3e-2), and `withDerivedBilling()` the four billing values.
// Note: the four billing values (`next_billing_date`, `last_billed_at`, `failed_attempts`,
// `last_failed_at`) are derived from the ledger by `withDerivedBilling()` (#1325).

/**
 * One assignment as every write endpoint answers with it: its row plus
 * `membership_fee` — the fee resolved for the cycle it is next charged for
 * (#635 stage 15). The row itself carries only `membership_fee_price`, the
 * *regular* fee an edit writes; what it actually pays depends on the date, so it
 * cannot be a column.
 */
async function loadAssignmentRow(gymId: string, id: string | string[] | number, scoped = true) {
  const { rows } = scoped
    ? await db.query(`${LIST_SELECT} WHERE um.id = ? AND um.gym_id = ?`, [gymId, id, gymId])
    : await db.query(`${LIST_SELECT} WHERE um.id = ?`, [gymId, id]);
  if (rows.length === 0) return null;
  // #3985: the plan name its snapshot froze, in the request's language.
  const [row] = await localizeSnapshotPlanNames(await withDerivedBilling(gymId, await withAssignmentConfig(gymId, [rows[0]])));
  return { ...row, membership_fee: await currentMembershipFee(gymId, Number(row.id)) };
}

// '1' | '2' -> that many covered Members; 'family' -> unlimited (#374).
function memberLimitCount(limit: string | null | undefined): number {
  if (limit === 'family') return Infinity;
  return parseInt(limit ?? '1', 10);
}

// Filters (#411 — Assigned Plans advanced filtering):
//   - status: raw stored `status` column (unchanged, backward-compatible single value).
//   - lifecycle_status: the computed lifecycle_status column, multi-select (includes 'pending',
//     which has no equivalent in the raw `status` column — hence the separate param).
//   - member_id: unchanged.
//   - start_date/end_date: date-range overlap against starts_at/ends_at.
//   - nif_nie_passport (#516): partial, case-insensitive text search against the related
//     Member's identification document — never validated, never converted to a number
//     (preserves leading zeros / alphanumeric passports), mirroring the #515 members.ts filter.
userMembershipsRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const q = parseQuery(req, res, z.object({
    status: z.enum(STATUSES).optional(),
    lifecycle_status: lifecycleStatusParam,
    member_id: z.coerce.number().int().positive().optional(),
    start_date: z.string().regex(DATE_RE, 'start_date must be YYYY-MM-DD').optional(),
    end_date: z.string().regex(DATE_RE, 'end_date must be YYYY-MM-DD').optional(),
    nif_nie_passport: z.string().trim().min(1).optional(),
  }));
  if (!q) return;

  const params: any[] = [gymId, gymId];
  let inner = `${LIST_SELECT} WHERE um.gym_id = ?`;
  if (q.status) { inner += ' AND um.status = ?'; params.push(q.status); }
  // #1191: a Member's Assigned Plans are the Memberships they own OR are covered
  // by. The join is an EXISTS, so the contract still appears once in the list.
  if (q.member_id !== undefined) { inner += ` AND ${MEMBER_MEMBERSHIP_SQL}`; params.push(q.member_id, q.member_id); }
  if (q.start_date) { inner += ' AND (um.ends_at IS NULL OR um.ends_at >= ?)'; params.push(q.start_date); }
  if (q.end_date) { inner += ' AND um.starts_at <= ?'; params.push(q.end_date); }
  if (q.nif_nie_passport) { inner += ' AND m.nif_nie_passport LIKE ?'; params.push(`%${q.nif_nie_passport}%`); }

  // lifecycle_status is a SELECT-list alias (a CASE expression), so it's filtered via an
  // outer query over a derived table rather than reusing it directly in the inner WHERE.
  let sql = `SELECT * FROM (${inner}) ap`;
  if (q.lifecycle_status && q.lifecycle_status.length > 0) {
    sql += ` WHERE ap.lifecycle_status IN (${q.lifecycle_status.map(() => '?').join(',')})`;
    params.push(...q.lifecycle_status);
  }
  sql += ' ORDER BY ap.starts_at DESC';

  // #1325: an assignment a ProductSet bills reports the four billing values the
  // ledger derives, not the legacy columns (which are NULL / 0 for it).
  // #3983/#3985: `plan_name` as the assignment's snapshot froze it, in the request's language.
  const rows = await localizeSnapshotPlanNames(await withDerivedBilling(gymId, await withAssignmentConfig(gymId, (await db.query(sql, params)).rows as any[])));
  // #635 stage 15 — `membership_fee` is what each assignment pays for the cycle
  // it is next charged for, resolved through the one rule the nightly run uses.
  // It replaces the stored `final_price` this list used to return: a number with
  // no date in it could not say that a cycle is inside a Free Period, or that an
  // applied Promotion's discount has already ended.
  const fees = await currentMembershipFees(gymId, rows.map((r: any) => Number(r.id)));
  res.json(rows.map((r: any) => ({
    ...r,
    membership_fee: fees.get(Number(r.id)) ?? null,
    ...(q.member_id !== undefined
      ? { assignment_relationship: assignmentRelationship(q.member_id, r.member_id) }
      : {}),
  })));
});

// #511 (stage 2) / #1182 stage 3: who created and who last modified an
// assignment are the row's own plain-text snapshots — `created_by`,
// `modified_by` (with `modified_at`) and `deleted_by` ride along on `um.*`, one
// shape on every read. They used to be derived from `audit_logs`, which could
// not name the nightly run or the payment webhook; every writer of the row now
// records its actor (`System` for those) in the statement that makes the change.
// The audit log still keeps the detailed previous/new values.
const LINKED_BILLING_EVENTS_REASON = 'Billing Events are available from the primary Member of this Membership.';

// ─── Expanded detail + Billing Events (#511 stage 3) ──────────────────────────
// GET /:id below embeds everything the expanded card / Details modal needs in
// one call (members, billing config, benefit usage, applied promotions, the
// Billing Events view) — mirroring `enrichPlan()` in membership-plans.ts,
// this codebase's existing pattern for an "expanded card" endpoint, rather
// than the Members-page pattern of several separate per-section requests.
// GET /:id/promotions (membership-promotions.ts) and GET /:id/billing-events
// (below) stay mounted too, both now backed by the same helpers, for callers
// that only need one section (e.g. a lighter refetch after apply/revoke).

// mysql2 may return DATE/DATETIME columns as Date objects rather than
// strings depending on the connection's timezone config (see the identical
// note in membership-plans.ts's enrichPlan) — normalize to YYYY-MM-DD before
// any string date comparison in the Billing Events range calculation.
function toDateOnly(v: unknown): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

async function loadBillingPolicy(gymId: string, planId: number | null) {
  if (!planId) return null;
  const { rows } = await db.query(
    'SELECT * FROM billing_policies WHERE membership_plan_id = ? AND gym_id = ?',
    [planId, gymId],
  );
  return rows[0] ?? null;
}

// #635 stage 4: the assignment-time snapshot of Plan Charge Benefits
// (migration 130) is gone with the concept itself (migration 176). What an
// assignment bills is its own #635 snapshot — `loadAssignedPlanSnapshot` below.

// #635 stage 4: Included Services (`plan_allowances`) is retired with the
// concept itself (migration 177), so an assignment no longer reports activity
// allowances or their per-window usage. Which activities its Members may book
// is the Activity Type's own eligible-plan list (`activity-eligibility.ts`),
// and what the assignment *bills* is its own snapshot — `loadAssignedPlanSnapshot`.

// Every promotion ever applied to this plan (applied or revoked), with just
// the Membership Fee charge/period benefits the Billing Events range
// calculation needs — from the #511-stage-2 snapshot when present, falling
// back to a live join for pre-migration-149 rows (mirrors withSnapshot's
// fallback in membership-promotions.ts).
//
// #629: also returns the promotion's identity and Free/Paid/Bonus duration,
// which the Billing Simulation needs to classify each projected charge into a
// promotional period. Those come from the snapshot too when it has them;
// `pay_beforehand_months` (migration 141) was never snapshotted, so it is
// always read live.
export interface PromotionApplication extends AppliedPromotionForBilling {
  id: number;
  promotionId: number;
  status: string;
  name: string | null;
  freeMonths: number;
  paidMonths: number;
  bonusMonths: number;
  payBeforehandMonths: number;
  /** #1923 — the Promotion is about a Product (`applies_to = 'product'`), not a Membership Plan. */
  productTarget: boolean;
}

export async function loadPromotionApplications(
  gymId: string, umId: number,
): Promise<PromotionApplication[]> {
  return (await loadPromotionApplicationsFor(gymId, [umId])).get(umId) ?? [];
}

/**
 * The same, for many assignments in one query. Every list that prices a
 * Membership Fee per row needs each row's standing applications, and one query
 * per row turns an Assigned Plans page into hundreds of round trips.
 */
export async function loadPromotionApplicationsFor(
  gymId: string, umIds: number[],
): Promise<Map<number, PromotionApplication[]>> {
  return loadApplicationsKeyedBy(gymId, 'user_membership_id', umIds);
}

/**
 * #1325 — the same read for ProductSet versions: each application is owned by
 * the version it was applied to (`product_set_id`), so a new version carries its
 * own copies and an earlier one is never read through it.
 */
export async function loadPromotionApplicationsForSets(
  gymId: string, productSetIds: number[], exec: { query: typeof db.query } = db,
): Promise<Map<number, PromotionApplication[]>> {
  return loadApplicationsKeyedBy(gymId, 'product_set_id', productSetIds, exec);
}

async function loadApplicationsKeyedBy(
  gymId: string, column: 'user_membership_id' | 'product_set_id', keys: number[],
  exec: { query: typeof db.query } = db,
): Promise<Map<number, PromotionApplication[]>> {
  const byAssignment = new Map<number, PromotionApplication[]>();
  const ids = [...new Set(keys)];
  if (ids.length === 0) return byAssignment;
  // #1995 stage 3: a Membership Plan application belongs to the assignment
  // (`user_membership_id`); `product_set_id` keys only a version read directly
  // (a Draft not yet projected, a Product-target application).
  // #3026 stage 3c-2: an assignment's applications are its current plan snapshot's own rows
  // (`plan_promotion_snapshots`, through its holder), and the application's id is that row's.
  // #3026 stage 3d-3b: a version read directly takes its line-owned Product-target applications from
  // their Product snapshot rows (`product_promotion_snapshots`, owned by the set through
  // `product_set_id`, migration 454), reported under `COALESCE(source_application_id, id)` so the
  // routes and the Professional Service ledger keep their ids. #3026 stage 3d-3d: there is no other kind
  // (`user_membership_promotions` is dropped).
  const marks = ids.map(() => '?').join(',');
  const { rows } = column === 'user_membership_id'
    ? await exec.query(
      `SELECT pps.id, pa.anchor_plan_snapshot_id AS owner_key, pps.promotion_id, pps.status,
              pps.applied_at, pps.revoked_at, pps.snapshot,
              p.name AS promotion_name, p.free_months, p.paid_months, p.bonus_months, p.pay_beforehand_months,
              p.applies_to
         FROM plan_snapshots pa
         JOIN plan_promotion_snapshots pps
           ON pps.plan_snapshot_id = ${promotionHolderSql('pa.id')} AND pps.gym_id = pa.gym_id
         LEFT JOIN promotions p ON p.id = pps.promotion_id
        WHERE pa.anchor_plan_snapshot_id IN (${marks}) AND pa.gym_id = ?
          AND ${isCurrentAssignmentSnapshotSql('pa')}`,
      [...ids, gymId])
    // #3026 stage 3d-1: a version read directly takes its Plan applications from its primary plan
    // snapshot's own rows too.
    : await exec.query(
      `SELECT pps.id, psj.product_set_id AS owner_key, pps.promotion_id, pps.status,
              pps.applied_at, pps.revoked_at, pps.snapshot,
              p.name AS promotion_name, p.free_months, p.paid_months, p.bonus_months, p.pay_beforehand_months,
              'membership_plan' AS applies_to
         FROM product_set_plan_snapshots psj
         JOIN plan_promotion_snapshots pps
           ON pps.plan_snapshot_id = ${promotionHolderSql('psj.plan_snapshot_id')}
         LEFT JOIN promotions p ON p.id = pps.promotion_id
        WHERE psj.product_set_id IN (${marks}) AND pps.gym_id = ?
          AND psj.id = (SELECT MIN(f.id) FROM product_set_plan_snapshots f
                         WHERE f.product_set_id = psj.product_set_id AND f.entitlement_only = 0)
       UNION ALL
       SELECT COALESCE(pp.source_application_id, pp.id) AS id, pp.product_set_id AS owner_key, pp.promotion_id,
              pp.status, pp.applied_at, pp.revoked_at, pp.snapshot,
              p.name AS promotion_name, p.free_months, p.paid_months, p.bonus_months, p.pay_beforehand_months,
              p.applies_to
         FROM product_promotion_snapshots pp
         JOIN promotions p ON p.id = pp.promotion_id AND p.applies_to = 'product'
        WHERE pp.product_set_id IN (${marks}) AND pp.gym_id = ? AND pp.product_periodical_snapshot_id IS NOT NULL`,
      [...ids, gymId, ...ids, gymId]);
  const shaped = await Promise.all(rows.map(async (row: any) => {
    const snap = row.snapshot as {
      name?: string; free_months?: number | null; paid_months?: number | null; bonus_months?: number | null;
    } | null;
    // #635 stage 5: the snapshot owns the benefit; only an application from
    // before migration 149 (snapshot IS NULL) still reads the Promotion's
    // current definition. `membershipFeeBenefitsFromSnapshot` also understands
    // the pre-stage-5 snapshot shape, so history keeps pricing as it did.
    const benefits = snap
      ? membershipFeeBenefitsFromSnapshot(snap)
      : (await fetchLiveBenefits(exec as any, row.promotion_id)).membership_fee_benefits;
    const membershipFeeBenefits: MembershipFeeBenefit[] = benefits.map((b): MembershipFeeBenefit => ({
      action: (b.action ?? null) as MembershipFeeBenefit['action'],
      value: b.value ?? null,
      enabled: !!b.enabled,
      durationMonths: b.duration_months ?? null,
      durationUnit: toMembershipFeeDurationUnit(b.duration_unit),
    }));
    const num = (v: unknown) => Math.max(0, Math.trunc(Number(v)) || 0);
    return {
      userMembershipId: Number(row.owner_key),
      application: {
        id: row.id as number,
        promotionId: row.promotion_id as number,
        status: row.status as string,
        name: (snap?.name as string | undefined) ?? row.promotion_name ?? null,
        freeMonths: num(snap?.free_months ?? row.free_months),
        paidMonths: num(snap?.paid_months ?? row.paid_months),
        bonusMonths: num(snap?.bonus_months ?? row.bonus_months),
        payBeforehandMonths: num(row.pay_beforehand_months),
        productTarget: row.applies_to === 'product',
        appliedAt: toDateOnly(row.applied_at),
        revokedAt: row.revoked_at != null ? toDateOnly(row.revoked_at) : null,
        membershipFeeBenefits,
      } as PromotionApplication,
    };
  }));
  for (const { userMembershipId, application } of shaped) {
    const list = byAssignment.get(userMembershipId) ?? [];
    list.push(application);
    byAssignment.set(userMembershipId, list);
  }
  return byAssignment;
}

// The Billing Events view (#511 Q2) for one Assigned Plan — see
// domain/assignedPlanBillingEvents.ts for the range rules. It queries the real,
// persisted ledger and only ever tags/filters it. #511 also projected a view for
// a `draft` assignment, which had no ledger yet; #786 retired that status, so
// every assignment reads its ledger.
async function computeBillingEventsView(gymId: string, um: {
  id: number; membership_plan_id: number | null; status: string;
  base_price: string | number | null; starts_at: unknown; ends_at: unknown;
  recurring_billing_interval?: number | null; recurring_billing_unit?: string | null;
}) {
  const billingStart = toDateOnly(um.starts_at);
  const endsAt = um.ends_at != null ? toDateOnly(um.ends_at) : null;
  const applications = await loadPromotionApplications(gymId, um.id);
  const windows: PromotionApplicationWindow[] = applications.map((p) => ({ appliedAt: p.appliedAt, revokedAt: p.revokedAt }));

  // #1325 PR 3d: an assignment's Billing Events are its ProductSet chain's.
  const { rows: beRows } = await db.query(
    `SELECT be.id, be.event_type, be.charge_type_id, be.previous_status, be.new_status, be.source,
            be.amount, be.notes, be.created_at
       FROM billing_events be
      WHERE be.gym_id = ?
        AND ${eventsOfAssignmentSql()}
        AND NOT ${onScheduleSql('be')}
      ORDER BY be.created_at ASC, be.id ASC`,
    [gymId, ...eventsOfAssignmentParams(gymId, um.id)],
  );
  const events = beRows.map((r: any) => ({ ...r, date: toDateOnly(r.created_at) }));
  return selectPersistedBillingEventsInRange({ billingStart, endsAt, promotionWindows: windows, events });
}

async function assignedPlanEffectivePrice(gymId: string, planId: number | null, fee: unknown) {
  if (fee == null || planId == null) return null;
  const { rows: planRows } = await db.query<{ tax_rate_id: number | null; tax_behavior: string | null }>(
    'SELECT tax_rate_id, tax_behavior FROM membership_plans WHERE id = ? AND gym_id = ?', [planId, gymId]);
  const plan = planRows[0];
  if (!plan) return null;
  const { rows: taxRows } = await db.query<any>(
    `SELECT id, name, rate_percent, is_system, deleted_at FROM tax_rates
      WHERE gym_id = ? AND (id = ? OR (is_system = 1 AND deleted_at IS NULL))
      ORDER BY is_system DESC, id ASC`, [gymId, plan.tax_rate_id]);
  const { effective } = selectPlanTaxRates(taxRows, plan.tax_rate_id);
  const f = computePriceFields({
    amount: fee, tax_rate_percent: effective ? effective.rate_percent : null, tax_behavior: plan.tax_behavior,
  });
  if (f.amount_incl_tax == null) return null;
  return {
    amount_incl_tax: f.amount_incl_tax,
    amount_excl_tax: f.amount_excl_tax,
    tax_amount: parseFloat((f.amount_incl_tax - (f.amount_excl_tax ?? 0)).toFixed(2)),
    applied_tax_rate: f.applied_tax_rate,
  };
}

/**
 * The Membership Fee rows of an assignment for its current cycle: the shared fee and, on a
 * `per_member` plan, each beneficiary whose fee carries its own Direct Adjustment (#2945, #4338),
 * keyed by member id (a member following the shared benefit is absent and reads the shared fee).
 * Every figure is `priceMembershipFeeOn()`'s, the resolver the nightly run charges with.
 *
 * #4435 — `GET /:id` prices the stored benefits; `POST /:id/fee-benefit/preview` passes the benefits
 * being edited as `overrides`, so the live Final Price and the one read back after Save are this one
 * computation over the same inputs. Nothing here writes.
 */
async function priceCurrentFeeRows(
  feeRow: FeeAssignmentRow,
  scope: string | null | undefined,
  members: { member_id: number | string; fee_direct_adjustment_action: unknown; fee_direct_adjustment_value: unknown }[],
  overrides: { shared?: PersonalFeeBenefit; members?: Map<number, FeeMemberDiscount> } = {},
): Promise<{ priced: DueMembershipFee; byMember: Record<string, number> }> {
  const cycle = currentCycleDate(feeRow);
  const shared = overrides.shared
    ?? toPersonalFeeBenefit(feeRow.personal_fee_benefit_action, feeRow.personal_fee_benefit_value);
  const base: FeeAssignmentRow = { ...feeRow, personal_fee_benefit_action: shared.action, personal_fee_benefit_value: shared.value };
  const priced = await priceMembershipFeeOn(base, cycle);
  const byMember: Record<string, number> = {};
  if (scope === 'per_member') {
    for (const m of members) {
      const memberId = Number(m.member_id);
      // #4338 — that fee's own Direct Adjustment (any of the five); an override replaces the stored one.
      const ownBenefit = overrides.members?.has(memberId)
        ? overrides.members.get(memberId) ?? null
        : toFeeMemberDiscount(m.fee_direct_adjustment_action, m.fee_direct_adjustment_value);
      if (ownBenefit == null) continue;
      const own = feeUnitBenefit(shared, ownBenefit);
      const ownPriced = await priceMembershipFeeOn(
        { ...feeRow, personal_fee_benefit_action: own.action, personal_fee_benefit_value: own.value }, cycle,
      );
      byMember[String(memberId)] = ownPriced.amount;
    }
  }
  return { priced, byMember };
}

userMembershipsRouter.get('/:id', localizeCatalogueNames({ kinds: ['product'] }), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows: rawRows } = await db.query(`${LIST_SELECT} WHERE um.id = ? AND um.gym_id = ?`, [gymId, req.params.id, gymId]);
  if (rawRows.length === 0) return res.status(404).json({ error: 'Membership not found' });
  const um = (await localizeSnapshotPlanNames(await withDerivedBilling(gymId, await withAssignmentConfig(gymId, [rawRows[0]]))))[0];

  const [members, billingPolicy, promotions, additionalServices, snapshot] = await Promise.all([
    db.query(MEMBERS_SELECT, [req.params.id, gymId]).then((r) => r.rows),
    loadBillingPolicy(gymId, um.membership_plan_id),
    fetchAppliedPromotions(gymId, um.id),
    // #631 — Additional Periodic Services, embedded like every other section
    // of the expanded card. GET /:id/services stays mounted for the lighter
    // refetch the inline editor does after an add/remove.
    loadAssignedPlanServices(gymId, um.id),
    // #635 — the assignment's own frozen commercial configuration, embedded
    // like every other section of the expanded card. Since stage 3 it is also
    // what billing and the Billing Simulation read.
    loadPricedAssignedPlanSnapshot(gymId, Number(um.id)),
  ]);
  // #1191 — Billing Events are Membership-level and belong to the Primary
  // context alone: a Linked view carries none, and says why.
  const ctx = await viewContext(gymId, req, um.id);
  if (ctx.status === 'invalid') return res.status(404).json({ error: 'Membership not found' });
  const relationship = ctx.status === 'ok' ? ctx.relationship : null;
  const billingEvents = relationship === 'linked'
    ? { available: false, reason: LINKED_BILLING_EVENTS_REASON, events: [] }
    : await computeBillingEventsView(gymId, um);
  // One pricing row for both answers: what this cycle costs, and what every
  // cycle from here on will (#924 stage 3). Loading it twice is two queries for
  // one question.
  const feeRow = await loadFeeAssignment(gymId, Number(um.id));
  const feeRows = feeRow
    ? await priceCurrentFeeRows(feeRow, (um as any).membership_fee_scope, members as any[])
    : null;
  const pricedFee = feeRows?.priced ?? null;
  const membershipFee = pricedFee ? pricedFee.amount : null;
  // #3753 — the Promotions that priced that same cycle, as the resolver applied them (a Free or
  // Bonus promotional period's waiver included, which no configured fee benefit names), so the
  // card's Membership Fee row names what made its Final Price.
  const membershipFeePromotions = (pricedFee?.promotionBenefits ?? []).map((b) => ({
    name: b.name, action: b.action, value: b.value, period_status: b.period_status ?? null,
  }));
  const membershipFeeByMember: Record<string, number> = feeRows?.byMember ?? {};
  // #3960 stage 4 — an unpaid plan's two projections start at its own start (its initial cash flow).
  const exampleTimeline = feeRow ? await assignedPlanFeeTimeline(gymId, feeRow, { status: um.status }) : null;
  // #924 stage 4 (§8) — the Billing Event Forecast: every line this assignment
  // still has ahead of it, grouped by the date it falls on. Read through the
  // very loader the Member-level Billing Simulation uses, so it cannot price a
  // date differently from the nightly run.
  const billingEventSimulation = await assignedPlanBillingForecast(gymId, Number(um.id), { showPrepaidCovered: true, status: um.status });
  // #1240 — Effective Price is the contract's regular fee, quoted gross and net
  // the way the Membership Plan card quotes its Current price: the Plan's tax
  // rate (else the gym's system rate, `selectPlanTaxRates()`) and behaviour
  // through `computePriceFields()`. Display only — nothing billed reads it.
  const effectivePrice = await assignedPlanEffectivePrice(
    gymId, um.membership_plan_id, (snapshot as any)?.membership_fee_price ?? membershipFee,
  );
  // #2802 — the access the plan grants each beneficiary (centers, On-line), for display
  // beside the Membership Fee. It costs nothing and reaches no pricing path.
  const planAccess = await loadPlanAccessEntries(
    gymId, um.membership_plan_id != null ? Number(um.membership_plan_id) : null,
    (members as any[]).map((m) => ({ member_id: Number(m.member_id), name: m.name ?? null })),
  );

  // #2097 — the ProductSet version this assignment is (a Draft's own), which
  // the Save & Pay payment modal reviews and pays through `/product-sets/:id`.
  const { rows: versionRows } = await db.query<{ id: number }>(
    `SELECT ${assignmentVersionId('?')} AS id`, [um.id],
  );
  // #2853 — whether the Draft's Plan Promotions may be selected now (the apply
  // path's own rule), which opens the card's available-Promotions picker.
  const { planTakesPromotions } = await assignmentPromotionEditability(gymId, um.id);

  res.json({
    ...um,
    product_set_id: versionRows[0]?.id != null ? Number(versionRows[0].id) : null,
    effective_price: effectivePrice,
    // The fee resolved for this assignment's current cycle (#635 stage 15) —
    // the read-only counterpart of `snapshot.membership_fee_price`, which is the
    // regular fee it is priced from and the one an edit writes.
    membership_fee: membershipFee,
    membership_fee_by_member: membershipFeeByMember,
    membership_fee_promotions: membershipFeePromotions,
    plan_access: planAccess,
    members,
    billing_policy: billingPolicy,
    promotions,
    promotions_selectable: planTakesPromotions,
    additional_services: additionalServices,
    billing_events: billingEvents,
    assignment_relationship: relationship,
    // #924 stage 3 (§7) — the Membership Fee Simulation: the Membership Plan
    // card's Example Timeline for this contract, priced by the same
    // `resolveMembershipFee()` the nightly run charges with. Read-only,
    // computed on every read, persisted nowhere (see docs/architecture.md).
    example_timeline: exampleTimeline,
    // #924 stage 4 (§8/§9/§10) — the Billing Event Forecast: one group per
    // billing *date*, listing every line that falls on it (the Membership Fee
    // plus each Product and Additional Periodic Service this contract
    // carries), where the Membership Fee Simulation above is one row per
    // billing *period* about the fee alone. Neither replaces the other.
    // Read-only, computed on every read, persisted nowhere.
    billing_event_simulation: billingEventSimulation,
    // #4158: a Draft's Optional Products it does not hold, drawn with their toggle off.
    snapshot: {
      ...snapshot,
      optional_offers: await loadOptionalPlanOffers(gymId, um.membership_plan_id, snapshot, um.status === 'in_cart'),
    },
  });
});

// The same projection on its own, for a caller that only needs this section —
// the card refetches it after a configuration or promotion edit, exactly as it
// does the Billing Events view above. `GET /membership-plans/:id/example-timeline`
// is its Membership Plan counterpart (#818).
userMembershipsRouter.get('/:id/example-timeline', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows: statusRows } = await db.query<{ status: string }>(
      `SELECT um.status FROM ${GYM_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ?`, [gymId, req.params.id],
    );
    const timeline = await assignedPlanFeeTimelineById(gymId, Number(req.params.id), { status: statusRows[0]?.status ?? null });
    if (!timeline) return res.status(404).json({ error: 'Membership not found' });
    res.json(timeline);
  } catch (err) { next(err); }
});

// The same projection on its own, for the refetch the card does after a
// configuration or promotion edit — `GET /membership-plans/:id/billing-event-simulation`
// is its Membership Plan counterpart (#915) and
// `GET /promotions/:id/billing-event-simulation` the Promotion's (#922).
userMembershipsRouter.get('/:id/billing-event-simulation', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    // #2125 M6b-23: the assignment's current plan snapshot.
    const { rows } = await db.query(
      `SELECT um.id, um.status FROM ${GYM_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ?`, [gymId, req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Membership not found' });
    res.json(await assignedPlanBillingForecast(gymId, Number(req.params.id), { showPrepaidCovered: true, status: (rows[0] as any).status ?? null }));
  } catch (err) { next(err); }
});

// A lighter, single-section fetch for callers that only need the Billing
// Events view (e.g. re-fetching just this section after applying/revoking a
// promotion, without re-fetching the whole expanded card) — computed by the
// same computeBillingEventsView() the :id response above embeds it from.
userMembershipsRouter.get('/:id/billing-events', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const ctx = await viewContext(gymId, req, req.params.id);
  if (ctx.status === 'invalid') return res.status(404).json({ error: 'Membership not found' });
  if (ctx.status === 'ok' && ctx.relationship === 'linked') {
    return res.status(403).json({ error: LINKED_READ_ONLY_ERROR, message: LINKED_BILLING_EVENTS_REASON });
  }
  const { rows } = await db.query(
    `SELECT um.id, um.membership_plan_id, um.status, ${assignmentConfig('base_price')} AS base_price,
            um.starts_at, um.ends_at, cfg.recurring_billing_interval, cfg.recurring_billing_unit
     FROM ${GYM_ASSIGNMENT_ROWS_SQL} um${ASSIGNMENT_CONFIG_JOIN()} WHERE um.id = ?`,
    [gymId, req.params.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Membership not found' });
  res.json(await computeBillingEventsView(gymId, rows[0]));
});

// #4479 — Plan History: the earlier versions of this assignment (its other plan snapshots that a
// Product Set ran with), each as it was saved, newest end first. The current version is the card
// above and is never listed. Read-only, like the card it closes; a Linked context reads it too,
// since it reads the contract and no Billing Event (`assignment-plan-history.ts`).
userMembershipsRouter.get('/:id/plan-history', localizeCatalogueNames({ kinds: ['product'] }), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Membership not found' });
  const { rows } = await db.query(`SELECT um.id FROM ${GYM_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ?`, [gymId, id]);
  if (rows.length === 0) return res.status(404).json({ error: 'Membership not found' });
  const ctx = await viewContext(gymId, req, id);
  if (ctx.status === 'invalid') return res.status(404).json({ error: 'Membership not found' });
  res.json({ entries: await loadAssignmentPlanHistory(gymId, id) });
});

// #634 §2 / #3818 — which Membership Plans may be assigned depends on who is
// assigning: staff may assign any Active plan (Public or Staff Only), a member
// only an Active + Public one. The rule is `planAssignabilityRefusal()`
// (`domain/planAssignability.ts`); `channel` is required so no caller inherits
// the other channel's rule by omission. Enforced here, not only in the pickers,
// so a direct API call cannot assign what the picker would not offer.
//
// Returns an error payload when the Plan cannot be assigned, or null when it
// can. A Plan that does not exist (or belongs to another gym) reports 404,
// preserving the response every caller already produced for that case.
export async function planAssignabilityError(gymId: string, planId: number, channel: PlanAssignmentChannel):
  Promise<{ status: number; error: string } | null>
{
  const { rows } = await db.query<any>(
    `SELECT lifecycle_status, enrollment_status FROM membership_plans
     WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [planId, gymId],
  );
  if (rows.length === 0) return { status: 404, error: 'Plan not found' };
  const refusal = planAssignabilityRefusal(rows[0], channel);
  return refusal ? { status: 400, error: refusal } : null;
}

// #2125 (migration 349) dropped `user_memberships_one_active`: a Member may hold
// several live plans, the same plan twice included, so no database key refuses a
// concurrent second insert any more and none should. What is left for
// `handleDupEntry()` to translate is any other unique key a future change adds.
const DUPLICATE_ASSIGNMENT_ERROR = 'This member already has an active Membership Plan.';

// Returns the price + plan_price_id that applies to `date` for a plan; falls
// back to the plan's base_price (with plan_price_id NULL) if no window matches.
export async function effectivePrice(planId: number, gymId: string, date: string):
  Promise<{ price: number; plan_price_id: number | null; base_price: number } | null>
{
  const { rows: planRows } = await db.query(
    'SELECT id FROM membership_plans WHERE id = ? AND gym_id = ?',
    [planId, gymId],
  );
  if (planRows.length === 0) return null;

  const { rows: priceRows } = await db.query(
    // #547: replacing a price on the same day leaves the superseded row with a
    // same-day closed window, so two rows can match — prefer the one that is
    // not history, then the most recent.
    `SELECT id, price FROM membership_plan_prices
     WHERE membership_plan_id = ? AND gym_id = ?
       AND valid_from <= ? AND (valid_to IS NULL OR valid_to >= ?)
     ORDER BY (status = 'inactive') ASC, valid_from DESC, id DESC LIMIT 1`,
    [planId, gymId, date, date],
  );
  // membership_plans.base_price was dropped in migration 058 — membership_plan_prices
  // is the sole source of truth for pricing now. Fall back to 0 when no price window matches.
  const base_price = 0;
  if (priceRows.length > 0) {
    return { price: Number(priceRows[0].price), plan_price_id: priceRows[0].id, base_price };
  }
  return { price: base_price, plan_price_id: null, base_price };
}

/**
 * #3886 — the price a Membership Plan is assigned at: its **current** catalogue
 * price at the moment it is added, never the price window covering the
 * assignment's `starts_at`. One rule for every path that creates an assignment
 * (staff assign, Assign New Plan, the bulk assign, a plan added to a Product Set
 * or a staff cart, the Members App's plan choice), so a back- or forward-dated
 * start can neither pick a historical row nor freeze `membership_fee_price` NULL
 * because it predates the current row's `valid_from`.
 *
 * "Current" is the row covering today (UTC, the date the Plan card reports its
 * Current price from, `enrichPlan`), with #547's tie-break. A Plan with no row
 * covering today (its first price starts later) is assigned at its next price,
 * the earliest one still to start — never an older one. With neither, the
 * answer is `effectivePrice()`'s no-window shape (`plan_price_id` null).
 * `null` only when the Plan is not this gym's. An existing assignment keeps the
 * price frozen on its snapshot; nothing here reads or rewrites one.
 */
export async function currentPlanPrice(planId: number, gymId: string, today: string = new Date().toISOString().slice(0, 10)):
  Promise<{ price: number; plan_price_id: number | null; base_price: number } | null>
{
  const covering = await effectivePrice(planId, gymId, today);
  if (!covering || covering.plan_price_id != null) return covering;
  const { rows } = await db.query<{ id: number; price: string }>(
    `SELECT id, price FROM membership_plan_prices
     WHERE membership_plan_id = ? AND gym_id = ? AND valid_from > ?
     ORDER BY valid_from ASC, (status = 'inactive') ASC, id DESC LIMIT 1`,
    [planId, gymId, today],
  );
  if (rows.length === 0) return covering;
  return { price: Number(rows[0].price), plan_price_id: rows[0].id, base_price: covering.base_price };
}

/**
 * The regular (pre-Promotion) Membership Fee an assignment bills: the price
 * frozen onto it at assignment time (#635 stage 3), falling back to its Plan's
 * price window covering its start date only when it has none.
 *
 * An assignment's `base_price` (its plan snapshot's) is not usable as *the* regular price — it is
 * snapshotted from `effectivePrice()`, which has returned a constant 0 for that
 * field since `membership_plans.base_price` was dropped in migration 058 — but a
 * row that does carry a non-zero one (written before that, or by a fixture) is
 * still saying what the fee was before any Promotion, so it is read before giving
 * up. `null` means this assignment has no fee anyone can name.
 *
 * `ignoreFrozenFee` skips the frozen number and resolves the Plan's price window
 * instead. Its one caller is a **negotiated fee that has lapsed** (a
 * `discount_reason` with a past `discount_expires_at`, see
 * `membership-fee-pricing.ts`): the frozen column carries that agreement, so
 * while it holds it outranks the catalogue, and when it stops the catalogue is
 * what the assignment falls back to. The frozen fee is still the last resort —
 * an assignment whose Plan has no price window has nothing better to bill.
 *
 * One function since #635 stage 12, because it decides the number every path
 * discounts *from*: the Billing Simulation, the Billing Events projection, the
 * nightly run and every screen that shows what a member pays. Two copies of this
 * chain would reintroduce exactly the drift stage 12 exists to remove.
 */
export async function regularMembershipFee(
  gymId: string,
  row: {
    membership_plan_id: number | null;
    membership_fee_price: string | number | null;
    base_price?: string | number | null;
  },
  startsAt: string,
  opts?: { ignoreFrozenFee?: boolean },
): Promise<number | null> {
  const frozen = row.membership_fee_price != null ? Number(row.membership_fee_price) : null;
  if (frozen != null && !opts?.ignoreFrozenFee) return frozen;
  if (row.membership_plan_id != null) {
    const eff = await effectivePrice(row.membership_plan_id, gymId, startsAt);
    if (eff && eff.plan_price_id != null) return eff.price;
  }
  if (row.base_price != null && Number(row.base_price) > 0) return Number(row.base_price);
  return frozen;
}

userMembershipsRouter.post('/', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { member_id, membership_plan_id, starts_at, ends_at, membership_fee_price, discount_reason, discount_expires_at } = req.body;
  // #2125 stage 22: the payer is a beneficiary of the plan unless the request says otherwise.
  if (req.body?.owner_is_beneficiary !== undefined && typeof req.body.owner_is_beneficiary !== 'boolean') {
    return res.status(400).json({ error: 'owner_is_beneficiary must be a boolean' });
  }
  const ownerIsBeneficiary = req.body?.owner_is_beneficiary !== false;
  if (!member_id || !membership_plan_id || !starts_at) {
    return res.status(400).json({ error: 'member_id, membership_plan_id and starts_at are required' });
  }

  const { rows: memberRows } = await db.query('SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [member_id, gymId]);
  if (memberRows.length === 0) return res.status(404).json({ error: 'Member not found' });

  const planError = await planAssignabilityError(gymId, Number(membership_plan_id), 'staff');
  if (planError) return res.status(planError.status).json({ error: planError.error });

  const eff = await currentPlanPrice(Number(membership_plan_id), gymId);
  if (!eff) return res.status(404).json({ error: 'Plan not found' });

  // #1184 stage 3: optional Plan benefits declined for this assignment — one
  // shared rule (`domain/declinedPlanBenefits.ts`), enforced here whatever the
  // checkboxes sent.
  const declinedResult = await resolveDeclinedBenefits(gymId, Number(membership_plan_id), req.body.declined_benefits);
  if (declinedResult.error !== undefined) return res.status(400).json({ error: declinedResult.error });

  // Snapshot: base_price references the price at signup, and the
  // assignment's own Membership Fee is frozen onto it by `snapshotAssignedPlan`
  // below. #635 stage 15: a negotiated fee is a different *value of that same
  // column* — there is no second stored price any more — so it still requires a
  // reason, and it is the number every later cycle is priced from (§15).
  const feeOverride = membership_fee_price != null && membership_fee_price !== '';
  const parsedFee = feeOverride ? parseFloat(membership_fee_price) : eff.price;
  if (feeOverride) {
    if (isNaN(parsedFee) || parsedFee < 0) return res.status(400).json({ error: 'membership_fee_price must be a non-negative number' });
    if (!discount_reason || !String(discount_reason).trim()) {
      return res.status(400).json({ error: 'discount_reason is required when membership_fee_price differs from the effective price' });
    }
  }

  try {
    const { userId, role } = getTenantContext(req);
    // #958 / #1182 — the creation actor, the plain-text snapshot written onto
    // the row so the Member's plan cards show *Created by* with no per-row
    // audit subquery. One of the three paths that create an assignment.
    const actorText = resolveRequestActor(getTenantContext(req));
    // #1108 stage 1: the assignment is created as a **Draft**, which is not the
    // Member's Membership Plan (Q2). So #956's one-plan check does not run here
    // any more — a Draft replacement has to be configurable *beside* the plan it
    // replaces — and it runs on the `draft -> active` commit instead
    // (`POST /:id/activate`), which is where the supersede and the `confirm`
    // live now. A Draft row's `active_member_key` is NULL (migration 213's
    // generated column), so the UNIQUE index cannot collide either.
    //
    // Ledger row (P1.6): membership creation is a NULL -> draft transition,
    // written in the same transaction as the insert.
    const outcome = await db.transaction(async (tx) => {
      // The paying Member is the owner and the first covered Member of the version's chain (#374),
      // written with the version below (`createDraftSetForAssignment()`).
      // #635 stage 2 — freeze the Plan's commercial configuration onto the
      // assignment, in the same transaction so it can never commit without one.
      // #1325 PR 3e: the Draft is a ProductSet Draft from birth; edits go to it.
      const { setId: createdSetId, assignmentId: insertId } = await createDraftSetForAssignment(tx, {
        gymId, ownerMemberId: Number(member_id),
        membershipPlanId: Number(membership_plan_id),
        startsAt: String(starts_at).slice(0, 10), endsAt: ends_at ? String(ends_at).slice(0, 10) : null,
        membershipFeePrice: feeOverride ? parsedFee : (eff.plan_price_id != null ? eff.price : null),
        basePrice: eff.base_price ?? null,
        discountReason: feeOverride ? String(discount_reason).trim() : null,
        discountExpiresAt: discount_expires_at || null,
        declinedBenefits: declinedResult.declined,
        actor: { name: actorText },
      });
      await recordStatusChange(tx, {
        gymId, userMembershipId: insertId, memberId: Number(member_id),
        previousStatus: null, newStatus: ASSIGNMENT_CREATION_STATUS,
        source: sourceForRole(role), actorUserId: userId,
      });
      if (!ownerIsBeneficiary) {
        const planSnapshotId = await primaryPlanSnapshotId(tx, gymId, createdSetId);
        if (planSnapshotId != null) await setOwnerIsBeneficiary(tx, gymId, planSnapshotId, false);
        // #3682: the lines were allocated while the owner was the plan's beneficiary.
        await syncMandatoryQuantities(tx, gymId, createdSetId);
      }
      return { kind: 'created' as const, insertId };
    });
    const created = await loadAssignmentRow(gymId, outcome.insertId, false);
    recordAudit(req, {
      action: 'create', entityType: 'user_membership', entityId: outcome.insertId, next: created,
    });
    recordDeclinedBenefitsAudit(req, outcome.insertId, declinedResult.declined);
    res.status(201).json(created);
  } catch (err: any) {
    handleDupEntry(err, res, next, DUPLICATE_ASSIGNMENT_ERROR);
  }
});

// Update lifecycle fields (dates, status, discount). Staff can pause/reactivate;
// only admin can cancel (see DELETE) but staff can flip status through 'active' or 'paused'.
userMembershipsRouter.put('/:id', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { starts_at, ends_at, status, discount_reason, discount_expires_at } = req.body;
  if (status && !STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  }
  // Cancellations go through DELETE; guard here so staff can't cancel by PUT.
  const role = (req as any).tenantCtx?.role;
  if (status === 'cancelled' && role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can cancel a membership' });
  }
  // #1108: committing a Draft goes through POST /:id/activate for the same
  // reason cancellation goes through DELETE — that transition runs #956's
  // one-plan check and supersedes whatever it replaces, and a plain `status`
  // flip here would activate a second live plan for the member with no
  // confirmation and no cancellation of the first.
  if (status === 'active') {
    // #2125 M6b-24: the assignment's status from its current plan snapshot.
    const { rows: pre } = await db.query<{ status: string }>(
      `SELECT um.status FROM ${GYM_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ?`,
      [gymId, req.params.id],
    );
    if (pre[0]?.status === 'in_cart') {
      return res.status(400).json({
        error: 'A Draft membership is activated through POST /user-memberships/:id/activate, '
          + 'which replaces the member\'s current plan.',
      });
    }
    // #1108 stage 2: a Pending Payment row becomes active when its payment is
    // confirmed — the webhook, or POST /:id/record-payment — never by hand.
    if (pre[0]?.status === PENDING_PAYMENT_STATUS) {
      return res.status(400).json({
        error: 'A membership pending payment is activated by its payment: the hosted checkout, '
          + 'or POST /user-memberships/:id/record-payment for a cash payment.',
      });
    }
  }
  // #1108 stage 2: a pending row is locked — its dates and its negotiated fee
  // are part of what Save & Pay committed, so none of them move until it is
  // paid or discarded.
  if ('starts_at' in req.body || 'ends_at' in req.body || 'discount_reason' in req.body || 'discount_expires_at' in req.body) {
    // #2125 M6b-24: the assignment's status from its current plan snapshot.
    const { rows: pre } = await db.query<{ status: string }>(
      `SELECT um.status FROM ${GYM_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ?`,
      [gymId, req.params.id],
    );
    if (pre[0]?.status === PENDING_PAYMENT_STATUS) {
      return res.status(400).json({ error: 'A membership pending payment is locked; cancel it to change its configuration.' });
    }
  }
  if (status === PENDING_PAYMENT_STATUS) {
    return res.status(400).json({
      error: 'A Draft moves to pending payment through POST /user-memberships/:id/save-and-pay.',
    });
  }
  try {
    const { userId } = getTenantContext(req);
    // Ledger row (P1.6): status flips emit status_changed in the same
    // transaction as the update. FOR UPDATE pins the previous status.
    const result = await db.transaction(async (tx) => {
      // #2125 M6b-51d-2: the assignment is locked and read on its anchor snapshot.
      const locked = await lockAssignmentRecord(tx, gymId, Number(req.params.id));
      if (!locked) return { kind: 'not_found' } as const;
      const current = [locked];
      // #511 §10 — validate any direct status flip against the transition table,
      // same as the dedicated /close, /pause and /reactivate actions.
      if (status && status !== current[0].status
          && !ALLOWED_TRANSITIONS[current[0].status as Status].includes(status as Status)) {
        return { kind: 'invalid_transition', from: current[0].status } as const;
      }
      // #2125 M6b-51b: a Draft's dates are written on its own plan snapshot and mirrored onto its
      // version from there.
      await writeDraftAssignmentDates(tx, gymId, Number(req.params.id), {
        startsAt: starts_at ?? null,
        endsAt: 'ends_at' in req.body ? { value: ends_at ?? null } : null,
      });
      await writeAssignmentLifecycle(tx, gymId, Number(req.params.id), {
        ...('ends_at' in req.body ? { endsAt: { set: ends_at ?? null } } : {}),
        status: status ?? null,
        actor: resolveRequestActor(getTenantContext(req)),
      });
      // #1694: a cancelled assignment always carries an end date, whatever the
      // body set (status flip, or an explicit ends_at: null on a cancelled row).
      await writeAssignmentLifecycle(tx, gymId, Number(req.params.id), {
        endsAt: 'today_if_null', from: 'cancelled', onlyIfEndsAtNull: true,
        actor: resolveRequestActor(getTenantContext(req)),
      });
      if (status && status !== current[0].status) {
        await recordStatusChange(tx, {
          gymId, userMembershipId: current[0].id, memberId: current[0].member_id,
          previousStatus: current[0].status, newStatus: status,
          source: sourceForRole(role), actorUserId: userId,
        });
      }
      // #1325 PR 3e-3: the negotiated fee's reason and expiry are the version's
      // (the row no longer carries them).
      await writeDiscountOnVersion(tx, gymId, Number(req.params.id), {
        reason: 'discount_reason' in req.body ? { value: discount_reason ?? null } : null,
        expires: 'discount_expires_at' in req.body ? { value: discount_expires_at || null } : null,
      });
      return { kind: 'ok' } as const;
    });
    if (result.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    if (result.kind === 'invalid_transition') {
      return res.status(400).json({ error: `Cannot transition a membership from '${result.from}' to '${status}'` });
    }
    const updated = await loadAssignmentRow(gymId, req.params.id);
    recordAudit(req, { action: 'update', entityType: 'user_membership', entityId: req.params.id, next: updated });
    res.json(updated);
  } catch (err: any) {
    handleDupEntry(err, res, next, DUPLICATE_ASSIGNMENT_ERROR);
  }
});

/**
 * #2481: the access end date the cancellation confirmation shows. Read-only; it calls the very function
 * `retireProjected()` applies, so the dialog and the cancellation cannot disagree. `ends_on` is null for an
 * assignment no ProductSet projects (the dialog then falls back to its generic wording).
 */
userMembershipsRouter.get('/:id/cancellation-preview', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const out = await db.transaction(async (tx) => {
      // #2125 M6b-24: the assignment found through its current plan snapshot.
      const { rows } = await tx.query(`SELECT um.id FROM ${GYM_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ?`, [gymId, req.params.id]);
      if (rows.length === 0) return null;
      const { projectedSetFor, cancellationEndFor } = await import('./product-set-bridge');
      const set = await projectedSetFor(tx, gymId, Number(req.params.id));
      return { ends_on: set ? await cancellationEndFor(tx, gymId, set, Number(req.params.id)) : null };
    });
    if (!out) return res.status(404).json({ error: 'Not found' });
    res.json(out);
  } catch (err) { next(err); }
});

/**
 * #1240 — **Cancel on a Draft is a hard delete.** A Draft is not the member's
 * plan (#1108): it has billed nothing, booked nothing and has no Billing Events,
 * so discarding it removes it with its Draft version and the plan snapshots
 * only that version links (`deleteLinkedDraftSet()`) instead of leaving a `cancelled` row in the
 * member's history. Any other status answers 409 — those go through
 * `/close` or `DELETE /:id`, which keep the record of what was billed.
 */
userMembershipsRouter.delete('/:id/draft', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const outcome = await db.transaction(async (tx) => {
      // #2125 M6b-51d-2: the assignment is locked and read on its anchor snapshot.
      const locked = await lockAssignmentRecord(tx, gymId, Number(req.params.id));
      if (!locked) return { kind: 'not_found' } as const;
      const rows = [locked];
      if (rows[0].status !== ASSIGNMENT_CREATION_STATUS) return { kind: 'not_draft', status: rows[0].status as string } as const;
      // #1325 PR 3e: the cart's only plan takes its Draft version with it — left behind it would be
      // the owner's one in-flight version and lock them out of another. #4471 stage 2: a cart holding
      // further plans keeps them; only this assignment's plan leaves it (`deleteLinkedDraftSet()`).
      await deleteLinkedDraftSet(tx, gymId, Number(req.params.id));
      return { kind: 'deleted', previous: rows[0] } as const;
    });
    if (outcome.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    if (outcome.kind === 'not_draft') {
      return res.status(409).json({
        error: 'not_draft',
        message: `Only a Draft membership can be discarded; this one is '${outcome.status}'.`,
      });
    }
    recordAudit(req, { action: 'delete', entityType: 'user_membership', entityId: req.params.id, previous: outcome.previous });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// Cancel = admin-only status flip (soft; the row stays for history).
userMembershipsRouter.delete('/:id', requireRole('admin'), async (req, res) => {
  const { gymId, userId, role } = getTenantContext(req);
  if (await redirectRetireToProductSet(req, res, { userMembershipId: Number(req.params.id), respond: null, legacyAuditAction: 'cancel' })) return;
  // Ledger row (P1.6): cancellation emits status_changed in the same transaction.
  const found = await db.transaction(async (tx) => {
    // #2125 M6b-51d-2: the assignment is locked and read on its anchor snapshot.
    const locked = await lockAssignmentRecord(tx, gymId, Number(req.params.id),
      { statusNotIn: [...CANCELLED_ASSIGNMENT_STATUSES, 'superseded'] });
    if (!locked) return false;
    const current = [locked];
    await writeAssignmentLifecycle(tx, gymId, Number(req.params.id), {
      status: 'cancelled', closedAt: 'keep_or_now', endsAt: 'today_if_null',
      actor: resolveRequestActor(getTenantContext(req)),
    });
    await recordStatusChange(tx, {
      gymId, userMembershipId: current[0].id, memberId: current[0].member_id,
      previousStatus: current[0].status, newStatus: 'cancelled',
      source: sourceForRole(role), actorUserId: userId,
    });
    return true;
  });
  if (!found) return res.status(404).json({ error: 'Membership not found or already cancelled' });
  recordAudit(req, { action: 'cancel', entityType: 'user_membership', entityId: req.params.id });
  res.status(204).send();
});

/**
 * Commit a Draft assignment: `draft -> active` (#1108 stage 1).
 *
 * This is the one place that transition lives, and it is a route of its own
 * rather than a `status` flip on `PUT /:id` because committing a Draft is the
 * moment #956's rule is enforced: the Member may have been holding another plan
 * all along while this one was configured (Q2 — a Draft is deliberately outside
 * `LIVE_ASSIGNMENT_STATUSES`), so activation is what finds that plan, locks it,
 * and either answers the 409 the replacement dialog is drawn from or supersedes
 * it. A plain `PUT` would leave the member with two live plans, no confirmation
 * and no cancellation of the first; the PUT therefore refuses it and names this
 * route, exactly as it refuses a cancellation and names DELETE.
 *
 * Stage 2's **Save & Pay** is the second caller of this commit rather than a
 * second commit: it raises the payment, moves the row through Pending Payment
 * and consolidates the forecast into real Billing Events around the very same
 * transition. Until it exists this is how a configured Draft becomes the
 * member's plan, which is also what keeps assignment working between the two
 * stages.
 *
 * The supersede date is the Draft's own `starts_at`, not today: #956 Q3 has the
 * two plans meet at one date, and that date is when the new one begins.
 */
userMembershipsRouter.post('/:id/activate', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId, userId, role } = getTenantContext(req);
  const resolution = parseConflictResolution(req.body);
  try {
    // #1108 stage 2: the transition itself lives in `assignment-commit.ts`,
    // shared with the two payment-confirmation callers; this route is the
    // commit with no payment around it — a free plan, or a staff shortcut.
    const outcome = await db.transaction((tx) => commitAssignment(tx, {
      gymId, userMembershipId: String(req.params.id), fromStatuses: [ASSIGNMENT_CREATION_STATUS],
      resolution, source: sourceForRole(role), actorUserId: userId,
      actor: resolveRequestActor(getTenantContext(req)),
    }));
    if (outcome.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    if (outcome.kind === 'not_committable') {
      return res.status(400).json({
        error: `Only a Draft membership can be activated; this one is '${outcome.status}'.`,
      });
    }
    if (outcome.kind === 'bad_date') return res.status(400).json({ error: outcome.message });
    if (outcome.kind === 'add_unsupported') return res.status(409).json(addPlanUnsupportedBody());
    if (outcome.kind === 'pending_conflict') {
      return res.status(409).json({
        error: 'plan_pending_payment',
        message: 'This member already has a membership awaiting payment. Pay or cancel it first.',
        pending_user_membership_ids: outcome.pendingIds,
      });
    }
    if (outcome.kind === 'conflict') {
      const activated = await loadAssignmentRow(gymId, req.params.id);
      return res.status(409).json(activePlanConflictBody(
        outcome.conflicts, activated?.plan_name ?? null,
      ));
    }
    const activated = await loadAssignmentRow(gymId, req.params.id);
    recordAudit(req, {
      action: 'activate', entityType: 'user_membership', entityId: req.params.id,
      next: activated,
      previous: {
        status: ASSIGNMENT_CREATION_STATUS,
        ...(outcome.superseded.length > 0
          ? { superseded_user_membership_ids: outcome.superseded } : {}),
      },
    });
    res.json(activated);
  } catch (err: any) {
    handleDupEntry(err, res, next, DUPLICATE_ASSIGNMENT_ERROR);
  }
});

/**
 * #1108 stage 2 — **Save & Pay**: the point of no return for a Draft.
 *
 * `draft -> pending_payment`: the configuration is committed and locked (a
 * pending row is in none of the editable, attachable or applicable status
 * lists), #956's one-plan rule is asked now — `409 active_plan_exists` unless
 * `confirm: true` — so the replacement is confirmed before the member is asked
 * to pay, and the payment is then collected around the row: the member's own
 * Pay now (`POST /me/payment-requests` accepts a pending row), a staff-raised
 * checkout link (`POST /payment-requests`), or a cash payment
 * (`POST /:id/record-payment`). The provider's webhook or the cash route is
 * what moves it on to `active`.
 *
 * A Draft that owes **nothing** for its first cycle — a free plan, a Free
 * Period — has no payment to wait for, so it is committed straight to
 * `active` here: a pending state nothing can ever confirm would strand it. So is one whose
 * every charge starts later (#4696).
 */
userMembershipsRouter.post('/:id/save-and-pay', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId, userId, role } = getTenantContext(req);
  const resolution = parseConflictResolution(req.body);
  try {
    const fee = await currentMembershipFee(gymId, Number(req.params.id));
    if (fee == null) return res.status(404).json({ error: 'Membership not found' });
    // #4696: a plan that starts later owes nothing until then, unless its cart collects something now.
    const owesNothing = !(fee > 0) || await draftOwesOnlyLater(gymId, Number(req.params.id));

    const outcome: CommitOutcome | SubmitOutcome = await db.transaction(async (tx) => owesNothing
      ? commitAssignment(tx, {
        gymId, userMembershipId: String(req.params.id), fromStatuses: [ASSIGNMENT_CREATION_STATUS],
        resolution, source: sourceForRole(role), actorUserId: userId,
        actor: resolveRequestActor(getTenantContext(req)),
      })
      : submitForPayment(tx, {
        gymId, userMembershipId: String(req.params.id), resolution, source: sourceForRole(role), actorUserId: userId,
        actor: resolveRequestActor(getTenantContext(req)),
      }));
    if (outcome.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    if (outcome.kind === 'not_committable') {
      return res.status(400).json({
        error: `Only a Draft membership can be saved and paid; this one is '${outcome.status}'.`,
      });
    }
    if (outcome.kind === 'bad_date') return res.status(400).json({ error: outcome.message });
    if (outcome.kind === 'add_unsupported') return res.status(409).json(addPlanUnsupportedBody());
    if (outcome.kind === 'pending_conflict') {
      return res.status(409).json({
        error: 'plan_pending_payment',
        message: 'This member already has a membership awaiting payment. Pay or cancel it first.',
        pending_user_membership_ids: outcome.pendingIds,
      });
    }
    if (outcome.kind === 'conflict') {
      const row = await loadAssignmentRow(gymId, req.params.id);
      return res.status(409).json(activePlanConflictBody(outcome.conflicts, row?.plan_name ?? null));
    }
    const row = await loadAssignmentRow(gymId, req.params.id);
    recordAudit(req, {
      action: owesNothing ? 'activate' : 'save_and_pay', entityType: 'user_membership', entityId: req.params.id,
      next: row, previous: { status: ASSIGNMENT_CREATION_STATUS },
    });
    res.json({ ...row, membership_fee: fee });
  } catch (err: any) {
    next(err);
  }
});

/**
 * #1108 stage 2 — a **cash / manual** first payment confirms a Pending
 * Payment row: one `payment_recorded` Billing Event (`source` from the role,
 * the membership-fee charge type, the fee the cycle resolves to unless an
 * explicit amount is given) and the very same commit the webhook runs, in one
 * transaction. No card is stored and no `next_billing_date` is stamped — a cash
 * member has no card for the nightly run to charge, exactly as before.
 */
userMembershipsRouter.post('/:id/record-payment', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId, userId, role } = getTenantContext(req);
  const { amount, notes } = req.body ?? {};
  // #1459: `cash` (default) or `card_terminal` — an external physical terminal
  // the staff member confirms; neither calls the online provider.
  const payMethod = parseManualPaymentMethod(req.body?.method);
  if (!payMethod) return res.status(400).json({ error: "method must be 'cash' or 'card_terminal'" });
  try {
    const fee = await currentMembershipFee(gymId, Number(req.params.id));
    if (fee == null) return res.status(404).json({ error: 'Membership not found' });
    let paid = fee;
    if (amount != null && amount !== '') {
      const parsed = parseFloat(String(amount));
      if (isNaN(parsed) || parsed <= 0) return res.status(400).json({ error: 'amount must be greater than 0' });
      paid = parsed;
    }
    const { rows: ctRows } = await db.query<{ id: number }>(
      `SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1`,
    );
    if (!ctRows[0]) return res.status(500).json({ error: 'charge_type membership_fee not configured' });

    let paidEventId: number | null = null;
    const outcome = await db.transaction(async (tx) => {
      // #1325 PR 3b: the pending version's initial event is what the cash
      // settles — a `cash` attempt on it, no second ledger row — and the commit
      // below activates the version. An assignment with no pending version
      // (none written at Save & Pay) keeps the older shape: commit first, then
      // the payment's event on the version the commit created.
      const open = await openInitialEventForAssignment(tx, gymId, Number(req.params.id));
      // #2533 stage 2: staff cancelled this membership's payment; it is not reopened.
      if (open?.cancelled) return { kind: 'event_cancelled' as const };
      if (open) {
        const { rows: prev } = await tx.query<{ n: number }>(
          'SELECT COALESCE(MAX(attempt), 0) AS n FROM payment_requests WHERE billing_event_id = ?', [open.eventId]);
        const { insertId: cashAttemptId } = await tx.query(
          `INSERT INTO payment_requests
             (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
              source, attempt, method, created_by, notes, created_at, completed_at)
           VALUES (?, ${ANCHOR_PLAN_SNAPSHOT_VALUE_SQL}, (SELECT pa.member_id FROM plan_snapshots pa
                          WHERE pa.gym_id = ? AND ${assignmentOfLegacyIdSql('?')}), ?, 'EUR', ?, ?, 'completed', 'monei',
                   'manual', ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
          // #2125 M6b-25: the payer column is the assignment's owner, read from its current plan snapshot.
          [gymId, req.params.id, gymId, gymId, req.params.id, paid.toFixed(2), ctRows[0].id, open.eventId,
            Number(prev[0]?.n ?? 0) + 1, payMethod, resolveRequestActor(getTenantContext(req)),
            typeof notes === 'string' && notes.trim() ? notes.trim().slice(0, 500) : null]);
        await recordPaymentAttempt(tx, cashAttemptId);
        paidEventId = open.eventId;
      }
      const committed = await commitAssignment(tx, {
        gymId, userMembershipId: String(req.params.id), fromStatuses: [PENDING_PAYMENT_STATUS],
        resolution: null, source: sourceForRole(role), actorUserId: userId,
        actor: resolveRequestActor(getTenantContext(req)),
      });
      if (committed.kind !== 'committed') return committed;
      if (!open) {
        const setId = await productSetIdForAssignment(tx, gymId, Number(req.params.id));
        if (setId == null) {
          throw Object.assign(new Error('This membership has no ProductSet to record the payment against'), { status: 400 });
        }
        const { insertId: cashEventId } = await tx.query(
          `INSERT INTO billing_events
             (gym_id, product_set_id, member_id, payer_member_id, event_type, amount, charge_type_id, source, created_by, notes)
           VALUES (?, ?, ?, ?, 'payment_recorded', ?, ?, ?, ?, ?)`,
          [gymId, setId, committed.memberId, await payerForNewEvent(tx, gymId, committed.memberId), paid.toFixed(2), ctRows[0].id, sourceForRole(role), resolveRequestActor(getTenantContext(req)),
           typeof notes === 'string' && notes.trim() ? notes.trim().slice(0, 500) : null],
        );
        paidEventId = Number(cashEventId);
        await recordBillingEventCreatedAudit(tx, gymId, paidEventId);
        // #3251 stage 2: the first payment is the checkout's (its set's cart, when it has one).
        await stampEventPurchase(tx, gymId, paidEventId, await purchaseOfSet(tx, gymId, setId));
        await linkInitialPaymentToSet(tx, gymId, Number(req.params.id));
      }
      return committed;
    });
    if (outcome.kind === 'event_cancelled') {
      return res.status(409).json({ error: 'billing_event_cancelled', message: 'The payment of this membership was cancelled.' });
    }
    if (outcome.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    if (outcome.kind === 'not_committable') {
      return res.status(400).json({
        error: `Only a membership pending payment can have its payment recorded; this one is '${outcome.status}'.`,
      });
    }
    if (outcome.kind === 'bad_date') return res.status(400).json({ error: outcome.message });
    if (outcome.kind === 'add_unsupported') return res.status(409).json(addPlanUnsupportedBody());
    if (outcome.kind === 'pending_conflict') {
      return res.status(409).json({
        error: 'plan_pending_payment',
        message: 'This member already has a membership awaiting payment. Pay or cancel it first.',
        pending_user_membership_ids: outcome.pendingIds,
      });
    }
    if (outcome.kind === 'conflict') {
      // Unreachable with `confirm: true`; typed for completeness.
      const row = await loadAssignmentRow(gymId, req.params.id);
      return res.status(409).json(activePlanConflictBody(outcome.conflicts, row?.plan_name ?? null));
    }
    // #2648 stage 6: the paid event gets its simplified invoice (best-effort).
    if (paidEventId != null) ensurePaidEventDocumentsLater(gymId, paidEventId, req.log);
    const row = await loadAssignmentRow(gymId, req.params.id);
    recordAudit(req, {
      action: 'record_payment', entityType: 'user_membership', entityId: req.params.id,
      next: row,
      previous: {
        status: PENDING_PAYMENT_STATUS, amount: paid.toFixed(2), method: payMethod,
        ...(outcome.superseded.length > 0 ? { superseded_user_membership_ids: outcome.superseded } : {}),
      },
    });
    res.json(row);
  } catch (err: any) {
    next(err);
  }
});


// #628: `promotion_ids` is optional — omitted or empty means "assign the plan
// with no promotions". Returns null when the payload isn't a list of positive
// integer ids, so the route can answer 400 instead of silently dropping it.
export function parsePromotionIds(raw: unknown): number[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const ids: number[] = [];
  for (const v of raw) {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) return null;
    ids.push(n);
  }
  return ids;
}

// Assign New Plan (#412): the member's next Membership Plan, configured as the
// replacement for the one named in the URL.
//
// #956 made replacement this route's whole contract and superseded the named
// row inside the insert transaction. #1108 stage 1 moved that: the successor is
// created as a **Draft**, so the plan being replaced keeps running while the new
// one is configured, and `POST /:id/activate` is where every live assignment
// covering this member is found, 409'd or superseded — one transition rather
// than four insert paths, and the one place `confirm` is answered. The
// superseded row is still `cancelled` with its dates stamped rather than
// `expired` (#956 Q3), through `supersedeLiveAssignments()` and nowhere else.
//
// The row named in the URL is therefore still what this route is *about* — it
// is read for its owner and it is what the Draft replaces — but nothing about
// it is written here.
//
// #628: the caller may also pick the Promotions to apply to the new
// assignment (`promotion_ids`). They are validated as a set *before* the
// membership is created — `applyPromotionToMembership` opens its own
// transaction, so the applies can only run after this one commits, and an
// invalid selection must never leave a half-configured assignment behind.
userMembershipsRouter.post('/:id/assign-new-plan', requireRole('admin'), async (req, res, next) => {
  const { gymId, userId, role } = getTenantContext(req);
  // #958 / #1182 — the creation actor of the assignment this route creates.
  const actorText = resolveRequestActor(getTenantContext(req));
  const { membership_plan_id, starts_at, ends_at, membership_fee_price, discount_reason, discount_expires_at, promotion_ids } = req.body;
  if (!membership_plan_id || !starts_at) {
    return res.status(400).json({ error: 'membership_plan_id and starts_at are required' });
  }

  const promotionIds = parsePromotionIds(promotion_ids);
  if (promotionIds === null) {
    return res.status(400).json({ error: 'promotion_ids must be an array of promotion ids' });
  }

  const planError = await planAssignabilityError(gymId, Number(membership_plan_id), 'staff');
  if (planError) return res.status(planError.status).json({ error: planError.error });

  const eff = await currentPlanPrice(Number(membership_plan_id), gymId);
  if (!eff) return res.status(404).json({ error: 'Plan not found' });

  // #1184 stage 3: optional Plan benefits declined for this assignment — one
  // shared rule (`domain/declinedPlanBenefits.ts`), enforced here whatever the
  // checkboxes sent.
  const declinedResult = await resolveDeclinedBenefits(gymId, Number(membership_plan_id), req.body.declined_benefits);
  if (declinedResult.error !== undefined) return res.status(400).json({ error: declinedResult.error });

  const feeOverride = membership_fee_price != null && membership_fee_price !== '';
  const parsedFee = feeOverride ? parseFloat(membership_fee_price) : eff.price;
  if (feeOverride) {
    if (isNaN(parsedFee) || parsedFee < 0) return res.status(400).json({ error: 'membership_fee_price must be a non-negative number' });
    if (!discount_reason || !String(discount_reason).trim()) {
      return res.status(400).json({ error: 'discount_reason is required when membership_fee_price differs from the effective price' });
    }
  }

  // #634 §3: the "Only applicable for new members" check is about the Member,
  // not the assignment, so the superseded row is read for its owner before the
  // selection is validated. The new assignment doesn't exist yet at this point
  // — nothing is excluded from the Member's history, and the row being
  // superseded is exactly what makes a still-current member not new.
  // #2125 M6b-24: the owner from the assignment's current plan snapshot.
  const { rows: supersededRows } = await db.query(
    `SELECT um.member_id FROM ${GYM_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ?`,
    [gymId, req.params.id],
  );
  if (supersededRows.length === 0) return res.status(404).json({ error: 'Membership not found' });

  const promoError = await validatePromotionSelection(
    gymId, Number(membership_plan_id), promotionIds, Number(supersededRows[0].member_id),
  );
  if (promoError) return res.status(promoError.status).json({ error: promoError.error });

  const confirm = req.body?.confirm === true;

  try {
    const outcome = await db.transaction(async (tx) => {
      // #2125 M6b-51d-2: the assignment is locked and read on its anchor snapshot.
      const locked = await lockAssignmentRecord(tx, gymId, Number(req.params.id));
      if (!locked) return { kind: 'not_found' as const };
      const current = [locked];
      const prev = current[0];

      // #1108 stage 1: the successor is created as a **Draft**, so nothing is
      // superseded here. The plan named in the URL keeps running while its
      // replacement is configured — which is what a Draft is for — and it is
      // the `draft -> active` commit (`POST /:id/activate`) that finds every
      // live assignment covering this member, answers the 409 or supersedes
      // them. That moved #956's whole enforcement, including this route's
      // `confirm`, onto one transition instead of four insert paths.
      // #635 stage 2 — the superseding assignment gets its own snapshot; the
      // superseded row keeps the one it was created with, untouched.
      //
      // #772: the Personal Membership Fee Benefit is deliberately *not*
      // carried over either. It lasts "the entire lifetime of the Assigned
      // Membership Plan", and this is a different Assigned Plan — a new
      // contract on a new Plan, at a price that was renegotiated in this very
      // request. Copying a percentage agreed against the old Plan's fee onto
      // the new one would apply a discount nobody agreed to the new number.
      // The successor starts at the column default (no benefit); staff set one
      // on it through `PUT /:id/fee-benefit` if that is what was agreed.
      // #1325 PR 3e: the successor is a ProductSet Draft from birth, beside the
      // Active version it will replace.
      const { assignmentId: insertId } = await createDraftSetForAssignment(tx, {
        gymId, ownerMemberId: Number(prev.member_id),
        membershipPlanId: Number(membership_plan_id),
        startsAt: String(starts_at).slice(0, 10), endsAt: ends_at ? String(ends_at).slice(0, 10) : null,
        membershipFeePrice: feeOverride ? parsedFee : (eff.plan_price_id != null ? eff.price : null),
        basePrice: eff.base_price ?? null,
        discountReason: feeOverride ? String(discount_reason).trim() : null,
        discountExpiresAt: discount_expires_at || null,
        declinedBenefits: declinedResult.declined,
        actor: { name: actorText },
      });
      await recordStatusChange(tx, {
        gymId, userMembershipId: insertId, memberId: prev.member_id,
        previousStatus: null, newStatus: ASSIGNMENT_CREATION_STATUS,
        source: sourceForRole(role), actorUserId: userId,
      });
      // #2125 M6b-35: the replace target is written on the Draft's own plan snapshot, which is what
      // the commit reads (`assignmentReplacementOf()`); the legacy column above is the dual-write.
      await writeAssignmentReplacement(tx, gymId, Number(insertId), { replacesUserMembershipId: Number(req.params.id) });
      return { kind: 'created' as const, insertId };
    });
    if (outcome.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    const newId = outcome.insertId;

    // Applied after the assignment commits, one at a time, because each apply
    // runs its own transaction. The selection was
    // validated above, so a failure here means the promotion changed
    // underneath us between the two steps — surface it rather than silently
    // assigning a plan without the promotions that were asked for.
    for (const promotionId of promotionIds) {
      await applyPromotionToMembership(gymId, userId, sourceForRole(role), newId, promotionId, actorText);
    }

    const created = await loadAssignmentRow(gymId, newId, false);
    recordAudit(req, {
      action: 'assign_new_plan', entityType: 'user_membership', entityId: newId,
      next: created,
      // The Draft is configured *as* the replacement for the row named in the
      // URL, so that is what the audit records. Which assignments it actually
      // supersedes is `POST /:id/activate`'s own audit row, because that is
      // where the cancellation happens (#1108 stage 1).
      previous: { supersedes_user_membership_id: Number(req.params.id) },
    });
    recordDeclinedBenefitsAudit(req, newId, declinedResult.declined);
    res.status(201).json({ ...created, applied_promotion_ids: promotionIds });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    handleDupEntry(err, res, next, DUPLICATE_ASSIGNMENT_ERROR);
  }
});

// #2091: `⋮ → Edit` on a running plan. Creates the Draft assignment the editor
// opens, with the Active version's own configuration copied onto it (not
// re-frozen from the catalogue Plan). Idempotent: an existing Draft assignment
// of the same owner is returned. The running plan is not touched.
userMembershipsRouter.post('/:id/edit-draft', requireRole('admin'), async (req, res, next) => {
  const { gymId, role, userId } = getTenantContext(req);
  const actorText = resolveRequestActor(getTenantContext(req));
  try {
    const outcome = await db.transaction(async (tx) => {
      // #2125 M6b-51d-2: the assignment is locked and read on its anchor snapshot.
      const um = await lockAssignmentRecord(tx, gymId, Number(req.params.id));
      if (!um) return { kind: 'not_found' as const };
      if (um.status === 'in_cart') return { kind: 'created' as const, id: Number(um.id), reused: true };
      if (!['active', 'paused'].includes(um.status)) return { kind: 'invalid' as const, status: String(um.status) };
      // #4471 stage 3: the Active set is found through any of its plans, so `⋮ → Edit` works on every
      // plan of a multi-plan set, and the Draft copies that plan alone.
      const active = await activeSetCarryingAssignment(tx, gymId, Number(um.id));
      if (!active) return { kind: 'not_projected' as const };
      // #4471 stage 3: the owner's Draft that already edits this very assignment is the one returned.
      const { rows: editing } = await tx.query<any>(
        `SELECT s.id FROM product_sets ps
           JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id AND j.entitlement_only = 0
           JOIN plan_snapshots s ON s.id = j.plan_snapshot_id AND s.gym_id = ps.gym_id AND s.anchor_plan_snapshot_id = s.id
          WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'in_cart' AND s.assignment_status = 'in_cart'
            AND ${editedAssignmentSql('s.id', 'ps.gym_id')} = ?
          ORDER BY s.id DESC LIMIT 1 FOR UPDATE`,
        [gymId, active.owner_member_id, Number(um.id)]);
      if (editing[0]) return { kind: 'created' as const, id: Number(editing[0].id), reused: true };
      // #4471 stage 3: a Draft cloned from this same Active version — a plain one (#2858) or one that
      // already edits another of its plans — becomes this edit too: the edited plan is copied into it.
      const clone = await lockEditableDraft(tx, gymId, active.owner_member_id);
      const adoptClone = clone && clone.previous_product_set_id === active.id
        && await setLinksAssignment(tx, gymId, clone.id, Number(um.id)) ? clone.id : null;
      const { rows: owned } = adoptClone != null ? { rows: [] as any[] } : await tx.query<any>(
        // #2125 M6b-51d-3: the Draft assignment is read and locked on its anchor (the set's link).
        // #4471 stage 8: any In Cart assignment the owner's Draft carries, not only its first plan's —
        // a product cart a new plan was assigned into links the running plan first. The first one the
        // Draft links is returned when it carries several.
        `SELECT ps.id, a.anchor_plan_snapshot_id AS um_id
           FROM product_sets ps JOIN plan_snapshots a ON a.id IN ${productSetCarriedAssignmentsSql('ps')} AND a.gym_id = ps.gym_id
          WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'in_cart' AND a.assignment_status = 'in_cart'
          ORDER BY (SELECT MIN(oj.id) FROM product_set_plan_snapshots oj
                     JOIN plan_snapshots os ON os.id = oj.plan_snapshot_id
                    WHERE oj.product_set_id = ps.id AND os.anchor_plan_snapshot_id = a.id)
          LIMIT 1
          FOR UPDATE`,
        [gymId, active.owner_member_id]);
      if (owned[0]) return { kind: 'created' as const, id: Number(owned[0].um_id), reused: true };
      const adopt = adoptClone;
      const dateOnly = (v: any) => (v == null ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10));
      const { assignmentId: insertId } = adopt != null
        ? await adoptDraftForEdit(tx, {
          gymId, draftSetId: adopt,
          activeSetId: active.id, editedUserMembershipId: Number(um.id),
        })
        : await createDraftSetFromActive(tx, {
          gymId, ownerMemberId: Number(um.member_id), activeSetId: active.id,
          editedUserMembershipId: Number(um.id), membershipPlanId: active.membership_plan_id,
          // #4471 stage 3: the version's own dates are its first plan's; an edit of a further plan keeps them.
          startsAt: active.primary ? dateOnly(um.starts_at)! : active.starts_at,
          endsAt: active.primary ? dateOnly(um.ends_at) : active.ends_at,
          actor: { name: actorText },
        });
      await recordStatusChange(tx, {
        gymId, userMembershipId: insertId, memberId: um.member_id,
        previousStatus: null, newStatus: ASSIGNMENT_CREATION_STATUS,
        source: sourceForRole(role), actorUserId: userId,
      });
      return { kind: 'created' as const, id: Number(insertId), reused: false };
    });
    if (outcome.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    if (outcome.kind === 'invalid') return res.status(409).json({ error: `Cannot edit a membership with status '${outcome.status}'` });
    if (outcome.kind === 'not_projected') return res.status(409).json({ error: 'not_projected' });
    if (!outcome.reused) {
      recordAudit(req, { action: 'edit_draft', entityType: 'user_membership', entityId: outcome.id,
        previous: { supersedes_user_membership_id: Number(req.params.id) } });
    }
    res.status(outcome.reused ? 200 : 201).json({ id: outcome.id, reused: outcome.reused });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    next(err);
  }
});

// ─── Lifecycle actions (#511 stage 1 — Assigned Plans status model) ───────────
// pause/reactivate share the same shape: lock the row, check the
// current status against an allow-list, flip it, and record both a
// billing_events status_changed row and an audit_logs entry. Close (below) is
// bespoke — it needs an unused-value warning/confirm step and stamps
// closed_at — so it isn't folded into this helper.
async function transitionMembership(
  req: any, res: any, action: string, targetStatus: Status, allowedFrom: readonly Status[],
) {
  const { gymId, userId, role } = getTenantContext(req);
  const result = await db.transaction(async (tx) => {
    // #2125 M6b-51d-2: the assignment is locked and read on its anchor snapshot.
    const locked = await lockAssignmentRecord(tx, gymId, Number(req.params.id));
    if (!locked) return { kind: 'not_found' } as const;
    const current = [locked];
    const prev = current[0];
    if (!allowedFrom.includes(prev.status as Status)) return { kind: 'invalid', from: prev.status } as const;
    await writeAssignmentLifecycle(tx, gymId, Number(prev.id), {
      status: targetStatus, actor: resolveRequestActor(getTenantContext(req)),
    });
    await recordStatusChange(tx, {
      gymId, userMembershipId: prev.id, memberId: prev.member_id,
      previousStatus: prev.status, newStatus: targetStatus,
      source: sourceForRole(role), actorUserId: userId,
    });
    return { kind: 'ok' } as const;
  });

  if (result.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
  if (result.kind === 'invalid') {
    return res.status(400).json({ error: `Cannot ${action} a membership with status '${result.from}'` });
  }
  const moved = await loadAssignmentRow(gymId, req.params.id);
  recordAudit(req, { action, entityType: 'user_membership', entityId: req.params.id, next: moved });
  res.json(moved);
}

userMembershipsRouter.post('/:id/pause', requireModuleWrite('PAYMENTS'), async (req, res) => {
  await transitionMembership(req, res, 'pause', 'paused', ['active']);
});

userMembershipsRouter.post('/:id/reactivate', requireModuleWrite('PAYMENTS'), async (req, res) => {
  await transitionMembership(req, res, 'reactivate', 'active', ['paused']);
});

// Close (#511 §7): admin-only, mirroring DELETE's existing cancel restriction
// (both permanently end a membership). Unlike DELETE, Close first checks for
// unused value that would be lost and requires explicit confirmation before
// proceeding (409 + `confirm: true` to resend, same contract as
// activity-type-schedule-rules.ts's confirm_cancel_booked guard), and stamps
// closed_at separately from the admin-settable `ends_at`.
// #1108 stage 1: `draft` closes too, and this is how a Draft is discarded —
// Q1a's answer is that a Draft with no payment behind it simply sits there
// until staff cancel or delete it, with no expiry sweep, so it needs a way out
// that is not activation. Closing one is also always warning-free, because
// `computeUnusedValueWarnings()` reads the derived next billing date, which a
// Draft never has.
const CLOSEABLE_FROM: readonly Status[] = ['in_cart', 'pending_payment', 'active', 'to_be_canceled', 'paused'];

// #511 stage 3 also counted a `session_count` allowance with sessions left in
// its current recurrence window as unused value about to be lost. #635 stage 4
// retired Included Services (migration 177), so a pending billing event is once
// again the only kind of unused value an assignment can have — a Plan's Session
// Benefits are billed up front, not consumed per booking, so closing the
// assignment does not forfeit them.
function computeUnusedValueWarnings(
  um: { next_billing_date: unknown; has_pending_billing: number | boolean },
): string[] {
  const warnings: string[] = [];
  if (Number(um.has_pending_billing) === 1) {
    warnings.push(`1 pending billing event on ${um.next_billing_date}`);
  }
  return warnings;
}

/**
 * #3007 stage 2(b): marks a running plan as pending cancellation in the member's open Draft
 * (`to_be_canceled`, opening a Draft when there is none) and un-marks it again. Nothing is cancelled and
 * nothing charged until the Draft is committed (Save & Pay / activation); discarding the Draft restores
 * the plan. `POST /:id/close` and `DELETE /:id` are unchanged.
 */
userMembershipsRouter.post('/:id/mark-cancel', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Membership not found' });
  try {
    const out = await db.transaction((tx) => markPlanForCancellation(tx, {
      gymId, userMembershipId: id, today: new Date().toISOString().slice(0, 10),
      actor: { name: resolveRequestActor(getTenantContext(req)) },
    }));
    if (out.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    if (out.kind === 'not_running') return res.status(409).json({ error: 'not_running', status: out.status });
    if (out.kind === 'in_flight') return res.status(409).json({ error: 'in_flight', product_set_id: out.productSetId, status: out.status });
    if (out.kind === 'ok') {
      recordAudit(req, { action: 'mark_cancel', entityType: 'user_membership', entityId: id, next: { status: 'to_be_canceled', product_set_id: out.productSetId } });
      return res.json({ status: 'to_be_canceled', product_set_id: out.productSetId });
    }
    return res.json({ status: 'to_be_canceled' });
  } catch (err) { next(err); }
});

userMembershipsRouter.post('/:id/unmark-cancel', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Membership not found' });
  try {
    const n = await db.transaction((tx) => unmarkPlanForCancellation(tx, {
      gymId, userMembershipId: id, actor: { name: resolveRequestActor(getTenantContext(req)) },
    }));
    if (n === 0) return res.status(409).json({ error: 'not_marked' });
    recordAudit(req, { action: 'unmark_cancel', entityType: 'user_membership', entityId: id, next: { status: 'active' } });
    return res.json({ status: 'active' });
  } catch (err) { next(err); }
});

/**
 * #3114: marks a plan cancelling at its period end for reactivation in the member's open In Cart
 * (`to_be_reactivated`, opening an In Cart when there is none) and un-marks it again. Nothing changes
 * and nothing is audited until the cart is committed (the payment's confirmation, or a free
 * activation); discarding the cart puts the plan back. A plan with a cancellation pending
 * (`to_be_canceled`) just has that cancellation undone. `POST /:id/reactivate` stays the paused plan's.
 */
userMembershipsRouter.post('/:id/mark-reactivate', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Membership not found' });
  try {
    const out = await db.transaction((tx) => markPlanForReactivation(tx, {
      gymId, userMembershipId: id, today: new Date().toISOString().slice(0, 10),
      actor: { name: resolveRequestActor(getTenantContext(req)) },
    }));
    if (out.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    if (out.kind === 'not_reactivatable') return res.status(409).json({ error: 'not_reactivatable', status: out.status });
    if (out.kind === 'in_flight') return res.status(409).json({ error: 'in_flight', product_set_id: out.productSetId, status: out.status });
    if (out.kind === 'cancellation_undone') {
      recordAudit(req, { action: 'unmark_cancel', entityType: 'user_membership', entityId: id, next: { status: 'active' } });
      return res.json({ status: 'active' });
    }
    if (out.kind === 'ok') return res.json({ status: 'to_be_reactivated', product_set_id: out.productSetId });
    return res.json({ status: 'to_be_reactivated' });
  } catch (err) { next(err); }
});

userMembershipsRouter.post('/:id/unmark-reactivate', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Membership not found' });
  try {
    const n = await db.transaction((tx) => unmarkPlanForReactivation(tx, {
      gymId, userMembershipId: id, actor: { name: resolveRequestActor(getTenantContext(req)) },
    }));
    if (n === 0) return res.status(409).json({ error: 'not_marked' });
    return res.json({ status: 'active_cancel_at_period_end' });
  } catch (err) { next(err); }
});

/**
 * #3358 stage 1: Cancel Immediately. Marks a plan cancelling at its period end to be cancelled today
 * in the member's open In Cart (`to_be_canceled_immediately`, End Date today, opening an In Cart when
 * there is none) and un-marks it again (the previous End Date back). Nothing is cancelled or audited
 * until the cart is committed (the payment's confirmation, or a free activation); discarding the cart
 * puts the plan back.
 */
userMembershipsRouter.post('/:id/mark-cancel-immediately', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Membership not found' });
  try {
    const out = await db.transaction((tx) => markPlanForImmediateCancellation(tx, {
      gymId, userMembershipId: id, today: new Date().toISOString().slice(0, 10),
      actor: { name: resolveRequestActor(getTenantContext(req)) },
    }));
    if (out.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
    if (out.kind === 'not_cancelling') return res.status(409).json({ error: 'not_cancelling', status: out.status });
    if (out.kind === 'in_flight') return res.status(409).json({ error: 'in_flight', product_set_id: out.productSetId, status: out.status });
    if (out.kind === 'ok') return res.json({ status: 'to_be_canceled_immediately', product_set_id: out.productSetId });
    return res.json({ status: 'to_be_canceled_immediately' });
  } catch (err) { next(err); }
});

userMembershipsRouter.post('/:id/unmark-cancel-immediately', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Membership not found' });
  try {
    const n = await db.transaction((tx) => unmarkPlanForImmediateCancellation(tx, {
      gymId, userMembershipId: id, actor: { name: resolveRequestActor(getTenantContext(req)) },
    }));
    if (n === 0) return res.status(409).json({ error: 'not_marked' });
    return res.json({ status: 'active_cancel_at_period_end' });
  } catch (err) { next(err); }
});

userMembershipsRouter.post('/:id/close', requireRole('admin'), async (req, res) => {
  const { gymId, userId, role } = getTenantContext(req);
  if (await redirectRetireToProductSet(req, res, {
    userMembershipId: Number(req.params.id),
    respond: () => loadAssignmentRow(gymId, req.params.id),
    legacyAuditAction: 'close',
  })) return;
  const confirm = req.body?.confirm === true;

  // #2125 M6b-24: the assignment's status and plan from its current plan snapshot.
  const { rows: currentRows } = await db.query<any>(
    `SELECT um.id, um.status, um.membership_plan_id FROM ${GYM_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ?`,
    [gymId, req.params.id],
  );
  if (currentRows.length === 0) return res.status(404).json({ error: 'Membership not found' });
  // #1325 PR 3c: what is still scheduled is the ProductSet's, read off its ledger.
  const derivedNext = (await loadDerivedBilling(gymId, [Number(currentRows[0].id)])).get(Number(currentRows[0].id))?.next_billing_date ?? null;
  const current = {
    ...currentRows[0],
    next_billing_date: derivedNext,
    has_pending_billing: derivedNext != null && derivedNext >= new Date().toISOString().slice(0, 10) ? 1 : 0,
  };
  if (!CLOSEABLE_FROM.includes(current.status)) {
    return res.status(400).json({ error: `Cannot close a membership with status '${current.status}'` });
  }

  const warnings = computeUnusedValueWarnings(current);
  if (warnings.length > 0 && !confirm) {
    return res.status(409).json({
      error: 'unused_value_impacted',
      message: `Closing this Assigned Plan will remove access to: ${warnings.join(', ')}. Resend with confirm: true to proceed.`,
      warnings,
    });
  }

  // #2125 M6b-32: a pending assignment's version is cancelled and kept (#2747's
  // `cancelPendingProductSet()`), never deleted, so the assignment keeps its plan snapshot (the
  // record every reader now takes it from). The provider is asked about any submitted attempt first,
  // exactly as the Product Set's own Cancel does.
  const pendingSetId = current.status === 'pending_payment'
    ? await pendingSetIdForAssignment(db, gymId, Number(current.id)) : null;
  if (pendingSetId != null) await reconcileSetPayments(gymId, pendingSetId, logger);

  const result = await db.transaction(async (tx) => {
    // #2125 M6b-51d-2: the assignment is locked and read on its anchor snapshot.
    const prev = await lockAssignmentRecord(tx, gymId, Number(req.params.id));
    if (!prev) return { kind: 'not_found' } as const;
    if (!CLOSEABLE_FROM.includes(prev.status as Status)) return { kind: 'invalid', from: prev.status } as const;
    // #1325 PR 3b: a pending assignment's version goes with it (or the close is
    // refused while a payment on it is unresolved or settled).
    let transitionRecorded = false;
    if (prev.status === 'pending_payment') {
      const setId = await pendingSetIdForAssignment(tx, gymId, Number(prev.id));
      if (setId != null) {
        const out = await cancelPendingProductSet(tx, gymId, setId, {
          actor: resolveRequestActor(getTenantContext(req)), actorUserId: userId ?? null, source: sourceForRole(role),
        });
        if (out.kind === 'payment_unresolved' || out.kind === 'payment_settled') return { kind: 'unresolved' } as const;
        // The cancel moved the assignment to `cancelled` and recorded that transition; the close
        // below adds only its own end date, and the snapshot is re-synced with it.
        transitionRecorded = out.kind === 'cancelled';
      }
    }
    await writeAssignmentLifecycle(tx, gymId, Number(prev.id), {
      status: 'cancelled', closedAt: 'keep_or_now', endsAt: 'today_if_null',
      actor: resolveRequestActor(getTenantContext(req)),
    });
    if (transitionRecorded) {
      await syncPlanSnapshotsForAssignment(tx, gymId, Number(prev.id));
    } else {
      await recordStatusChange(tx, {
        gymId, userMembershipId: prev.id, memberId: prev.member_id,
        previousStatus: prev.status, newStatus: 'cancelled',
        source: sourceForRole(role), actorUserId: userId,
      });
    }
    return { kind: 'ok' } as const;
  });

  if (result.kind === 'not_found') return res.status(404).json({ error: 'Membership not found' });
  if (result.kind === 'invalid') {
    return res.status(400).json({ error: `Cannot close a membership with status '${result.from}'` });
  }
  if (result.kind === 'unresolved') {
    return res.status(409).json({ error: 'payment_unresolved', message: 'A payment on this membership is still unresolved; reconcile it before closing.' });
  }
  const closed = await loadAssignmentRow(gymId, req.params.id);
  recordAudit(req, { action: 'close', entityType: 'user_membership', entityId: req.params.id, next: closed });
  res.json(closed);
});

// ─── The Assigned Plan's own snapshot, edited section by section (#635 stage 6) ─
//
// §9/§10/§15: the Assigned Membership Plan exposes the same structure as the
// Membership Plan it came from — Billing & Duration plus One-off / Session /
// Period Benefits — and each section is edited on its own. Editing one edits
// *this member's* snapshot: the source Plan, its other assignments and the
// Products are untouched, which is exactly what makes the ticket's
// "Assigned Plan A → €90, Assigned Plan B → €100, Membership Plan → €100"
// example hold.
//
// Since stage 3 these rows are what the assignment bills, so an edit here moves
// its Billing Simulation immediately — there is no second place to write.

// A terminal assignment is history: it bills nothing further, so rewriting the
// configuration it was agreed with would only falsify the record. Same reasoning
// as ATTACHABLE_STATUSES in user-membership-services.ts.
// #1108 §2: a Draft is *fully editable* — it is the pre-checkout configuration
// state, so every section of its snapshot is writable until it is committed.
const SNAPSHOT_EDITABLE_STATUSES: readonly Status[] = ['in_cart', 'active', 'to_be_canceled', 'paused'];

const BILLING_UNITS = ['day', 'week', 'month', 'year'] as const;

/**
 * The assignment as the snapshot editors need it, or null when it isn't this
 * gym's. Read before the transaction so the Plan's price window can be resolved
 * (`effectivePrice` runs its own queries) for an assignment that still has to
 * capture a snapshot; the row is re-read and locked inside the transaction.
 */
async function loadAssignmentForSnapshotEdit(gymId: string, id: string | string[]) {
  // #2125 M6b-24: read from the assignment's current plan snapshot.
  const { rows } = await db.query(
    `SELECT um.id, um.membership_plan_id, um.status, um.starts_at
     FROM ${GYM_ASSIGNMENT_ROWS_SQL} um WHERE um.id = ?`,
    [gymId, id],
  );
  return rows[0] ?? null;
}

/**
 * The regular fee to freeze when an assignment that never captured a snapshot
 * is about to be edited — the price window covering its start date, which is
 * what `regularMembershipFee()` resolves live for it today. Null when the Plan
 * has no price window (nothing to freeze) or the assignment has no Plan.
 */
export async function snapshotFeeForAssignment(gymId: string, um: any): Promise<number | null> {
  if (um.membership_plan_id == null) return null;
  const eff = await effectivePrice(Number(um.membership_plan_id), gymId, toDateOnly(um.starts_at));
  return eff && eff.plan_price_id != null ? eff.price : null;
}

/** `null` when the value is absent/blank, a number when parseable, NaN otherwise. */
function optionalNumber(raw: unknown): number | null | typeof NaN {
  if (raw === null || raw === undefined || raw === '') return null;
  return Number(raw);
}

/** Rejects a half-set cadence from inside the transaction, so nothing commits. */
class CadencePairError extends Error {}

/**
 * Rejects a Pre-paid Duration longer than the Paid Duration it is a slice of
 * (#635 stage 13 — the Promotion's own 0..paid_months bound,
 * `validatePayBeforehandMonths`). Thrown from inside the transaction for the
 * same reason as the cadence pair: the snapshot `materialiseAssignedPlanSnapshot`
 * may just have captured must roll back with the rejected edit.
 */
class PrepaidBoundError extends Error {}

function nonNegativeInteger(raw: unknown): number | null | false {
  const n = optionalNumber(raw);
  if (n === null) return null;
  if (!Number.isInteger(n) || n < 0) return false;
  return n;
}

userMembershipsRouter.put('/:id/billing-duration', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  // #1325 PR 5: a plan a ProductSet projects is edited as a new version, never in place.
  if (await redirectEditToProductSet(req, res, {
    userMembershipId: Number(req.params.id), action: 'update', detail: { billing_duration: req.body },
    mutate: async (tx, d) => {
      // The cadence is the schedule's: it is anchored once per chain and never
      // re-anchored by a version, so it only moves on a first Draft (#1949).
      const hasCadence = ['recurring_billing_interval', 'recurring_billing_unit'].some((f) => f in (req.body ?? {}));
      if (hasCadence) {
        const r = await psSetBillingCadence(tx, d, req.body);
        if ('kind' in r) return r;
      }
      const hasFee = 'membership_fee_price' in (req.body ?? {});
      if (hasFee) {
        const r = await psSetMembershipFeePrice(tx, d, req.body.membership_fee_price);
        if ('kind' in r) return r;
      }
      const rest = { ...(req.body ?? {}) };
      delete rest.membership_fee_price;
      delete rest.recurring_billing_interval;
      delete rest.recurring_billing_unit;
      if ((hasFee || hasCadence) && Object.keys(rest).length === 0) return { ok: true as const };
      return psSetBillingDuration(tx, d, rest);
    },
    respond: () => loadPricedAssignedPlanSnapshot(gymId, Number(req.params.id)),
  })) return;
  // #1325 PR 3e-3: an assignment's configuration is its ProductSet version, edited
  // above. What reaches here is one that version no longer takes an edit for (a
  // cancelled or expired plan, or one awaiting payment).
  const closed = await loadAssignmentForSnapshotEdit(gymId, req.params.id);
  if (!closed) return res.status(404).json({ error: 'Membership not found' });
  return res.status(400).json({ error: `Cannot edit the configuration of a membership with status '${closed.status}'` });

});

/**
 * #772 — the Assigned Plan's own **Personal Membership Fee Benefit**.
 *
 * `{ action: 'no_benefit' | 'percentage_discount', value: number | null }`,
 * replace-all: the assignment holds one such benefit or none, so there is
 * nothing to merge and the payload is the whole configuration.
 *
 * Three things make it unlike the Billing & Duration route above.
 *
 * It is **not part of the snapshot**, so `materialiseAssignedPlanSnapshot()`
 * is deliberately not called: the snapshot is what was captured from the
 * catalogue, its fallback is all-or-nothing, and these columns have no
 * catalogue counterpart to fall back *to* — every row already carries an
 * answer. Materialising here would freeze an unrelated assignment's durations
 * as a side effect of giving its member a discount.
 *
 * It **never expires** — there is no `discount_expires_at` beside it and no
 * Promotion window around it, which is the whole point of the ticket: the
 * benefit "remains active for the entire lifetime of the Assigned Membership
 * Plan, unless the Assigned Membership Plan is explicitly edited".
 *
 * And it is **not a negotiated price**: `membership_fee_price` is still the
 * regular fee this contract discounts *from*, so a staff-agreed number and a
 * personal percentage remain two separate decisions and the percentage keeps
 * following the fee if the fee is later renegotiated.
 *
 * A terminal assignment is read-only for the same reason every other section
 * is: it bills nothing further, so changing what it was agreed with would only
 * falsify the record.
 */
userMembershipsRouter.put('/:id/fee-benefit', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  if (await redirectEditToProductSet(req, res, {
    userMembershipId: Number(req.params.id), action: 'update', detail: { personal_fee_benefit: req.body },
    mutate: (tx, d) => psSetFeeBenefit(tx, d, req.body),
    respond: () => loadPricedAssignedPlanSnapshot(gymId, Number(req.params.id)),
  })) return;
  // #1325 PR 3e-3: an assignment's configuration is its ProductSet version, edited
  // above. What reaches here is one that version no longer takes an edit for (a
  // cancelled or expired plan, or one awaiting payment).
  const closed = await loadAssignmentForSnapshotEdit(gymId, req.params.id);
  if (!closed) return res.status(404).json({ error: 'Membership not found' });
  return res.status(400).json({ error: `Cannot edit the configuration of a membership with status '${closed.status}'` });

});

/**
 * #4435 — the live Final Price of the Membership Fee rows while their Direct Adjustment is being
 * edited. Takes `PUT /:id/fee-benefit`'s own body (the shared `{ action, value }` and/or
 * `member_adjustments`), judged by the same two parsers, and answers the current-cycle fee priced
 * with those benefits in place of the stored ones — `membership_fee` and `membership_fee_by_member`
 * exactly as `GET /:id` reports them, through the same `priceCurrentFeeRows()` — so the figure shown
 * while editing is the one read back after Save. Writes nothing: no version, no snapshot, no audit.
 * Gated like the write (PAYMENTS write, a Gym Manager, #4338).
 */
userMembershipsRouter.post('/:id/fee-benefit/preview', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    if (!currentRequestIsGymManager()) {
      return res.status(403).json({ error: 'direct_adjustment_admin_only', message: 'Only a Gym Manager can change a Direct Adjustment.' });
    }
    const shared = parsePersonalFeeBenefitInput(req.body);
    if (shared.kind === 'error') return res.status(400).json({ error: shared.error });
    const memberAdjustments = parseFeeMemberDiscountsInput(req.body);
    if (memberAdjustments.kind === 'error') return res.status(400).json({ error: memberAdjustments.error });
    const feeRow = await loadFeeAssignment(gymId, Number(req.params.id));
    if (!feeRow) return res.status(404).json({ error: 'Membership not found' });
    const { rows: scopeRows } = await db.query<{ membership_fee_scope: string | null }>(
      `SELECT ${assignmentConfig('membership_fee_scope')} AS membership_fee_scope
         FROM ${GYM_ASSIGNMENT_ROWS_SQL} um${ASSIGNMENT_CONFIG_JOIN()} WHERE um.id = ?`,
      [gymId, req.params.id],
    );
    const scope = scopeRows[0]?.membership_fee_scope ?? null;
    const { rows: members } = await db.query<any>(MEMBERS_SELECT, [req.params.id, gymId]);
    let memberOverrides: Map<number, FeeMemberDiscount> | undefined;
    if (memberAdjustments.kind === 'value' && memberAdjustments.value.length > 0) {
      if (scope !== 'per_member') {
        return res.status(400).json({ error: 'Only a plan charged per member has a Membership Fee per member' });
      }
      const known = new Set(members.map((m: any) => Number(m.member_id)));
      const unknown = memberAdjustments.value.map((d) => d.memberId).filter((id) => !known.has(id));
      if (unknown.length > 0) {
        return res.status(400).json({ error: `member_adjustments names members who are not beneficiaries of this plan: ${unknown.join(', ')}` });
      }
      memberOverrides = new Map(memberAdjustments.value.map((d) => [d.memberId, d.benefit]));
    }
    const { priced, byMember } = await priceCurrentFeeRows(feeRow, scope, members, {
      shared: shared.kind === 'value' ? shared.benefit : undefined,
      members: memberOverrides,
    });
    res.json({ membership_fee: priced.amount, membership_fee_by_member: byMember });
  } catch (err) { next(err); }
});

// One route per benefit kind, with the replace-all `{ items: [{ product_id,
// quantity }] }` payload the Plan and Promotion sections already take — the
// admin editors are shared, so the contract has to be the same one. What
// differs is what a row means: on a Plan it points at the live Product,
// here it *is* the agreed line, so the write freezes the item's commercial
// facts (`writeAssignedPlanBenefitSection`).
const ASSIGNED_BENEFIT_ROUTES: { path: string; category: ProductBenefitCategory }[] = [
  { path: 'session-benefits', category: 'session' },
  { path: 'oneoff-benefits', category: 'oneoff' },
  { path: 'periodical-benefits', category: 'periodical' },
];

for (const { path, category } of ASSIGNED_BENEFIT_ROUTES) {
  userMembershipsRouter.get(`/:id/${path}`, async (req, res, next) => {
    const { gymId } = getTenantContext(req);
    try {
      const um = await loadAssignmentForSnapshotEdit(gymId, req.params.id);
      if (!um) return res.status(404).json({ error: 'Membership not found' });
      res.json(await loadPricedAssignedPlanBenefitSection(gymId, Number(um.id), category));
    } catch (err) { next(err); }
  });

  userMembershipsRouter.put(`/:id/${path}`, requireModuleWrite('PAYMENTS'), async (req, res, next) => {
    const { gymId } = getTenantContext(req);
    if (await redirectEditToProductSet(req, res, {
      userMembershipId: Number(req.params.id), action: 'update', detail: { [`${category}_benefits`]: req.body?.items },
      mutate: (tx, d) => psWriteBenefitSection(tx, d, category, req.body?.items),
      respond: () => loadPricedAssignedPlanBenefitSection(gymId, Number(req.params.id), category),
    })) return;
    // #1325 PR 3e-3: see the Billing & Duration route — only a plan whose version takes no edit arrives here.
    const closed = await loadAssignmentForSnapshotEdit(gymId, req.params.id);
    if (!closed) return res.status(404).json({ error: 'Membership not found' });
    return res.status(400).json({ error: `Cannot edit the configuration of a membership with status '${closed.status}'` });

  });
}

// ─── Individual Product units per family member (#2609 stage 3) ─────────────
// Each unit of an Individual Product the plan includes is for one person: the plan's
// beneficiaries by default (`domain/planUnitAssignees.ts`), changeable to the owner or a
// member of the owner's family while the assignment is a Draft — "before confirming the
// plan" — and never afterwards (a running plan is changed by assigning a new one).

userMembershipsRouter.get('/:id/benefit-assignees', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const um = await loadAssignmentForSnapshotEdit(gymId, req.params.id);
    if (!um) return res.status(404).json({ error: 'Membership not found' });
    const { rows } = await db.query<{ id: number }>(
      `SELECT ${assignmentPlanSnapshotId('?', '?')} AS id`, [um.id, gymId]);
    const snapId = rows[0]?.id != null ? Number(rows[0].id) : null;
    res.json({ editable: um.status === 'in_cart', eligible: await loadAssignmentAssigneeOptions(gymId, snapId) });
  } catch (err) { next(err); }
});

userMembershipsRouter.put('/:id/benefit-assignees', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const um = await loadAssignmentForSnapshotEdit(gymId, req.params.id);
    if (!um) return res.status(404).json({ error: 'Membership not found' });
    if (um.status !== 'in_cart') {
      return res.status(409).json({ error: 'not_a_draft', message: 'Family members are chosen per unit only before the plan is confirmed' });
    }
    const section = parseUnitSection(req.body?.section);
    const productId = Number(req.body?.product_id);
    if (!section) return res.status(400).json({ error: 'section must be one of session, oneoff, periodical' });
    if (!Number.isInteger(productId) || productId <= 0) return res.status(400).json({ error: 'product_id is required' });
    if (await redirectEditToProductSet(req, res, {
      userMembershipId: Number(um.id), action: 'update',
      detail: { benefit_assignees: { section, product_id: productId, assignees: req.body?.assignees } },
      mutate: (tx, d) => writeUnitAssignees(tx, d, Number(um.id), { section, productId, assignees: req.body?.assignees }),
      respond: () => loadPricedAssignedPlanBenefitSection(gymId, Number(um.id), section),
    })) return;
    return res.status(409).json({ error: 'not_a_draft', message: 'Family members are chosen per unit only before the plan is confirmed' });
  } catch (err) { next(err); }
});

// ─── Beneficiaries of a Draft (#2879 stage 2) ─────────────────────────────────
// While the assignment is a Draft, staff may change its Members per Membership and choose
// its beneficiaries from the owner's family; the pair is judged together by the rule the
// assignment itself was created with (`beneficiarySelectionError()`), so a Draft never
// stores a selection that does not match its count. Neither the Plan nor any other
// assignment moves; after the Draft is confirmed the selection is read-only.

async function loadAssignmentBeneficiaryState(gymId: string, userMembershipId: number) {
  const { rows } = await db.query<any>(
    `SELECT s.id, s.member_id, COALESCE(s.member_limit, mp.member_limit) AS member_limit
       FROM plan_snapshots s JOIN membership_plans mp ON mp.id = s.membership_plan_id
      WHERE s.id = ${assignmentPlanSnapshotId('?', '?')} AND s.gym_id = ?`,
    [userMembershipId, gymId, gymId]);
  if (!rows[0]) return null;
  const { rows: ben } = await db.query<{ member_id: number }>(
    'SELECT member_id FROM plan_snapshot_beneficiaries WHERE plan_snapshot_id = ? AND gym_id = ? ORDER BY member_id',
    [rows[0].id, gymId]);
  return {
    owner_member_id: Number(rows[0].member_id),
    member_limit: toPlanMemberLimit(rows[0].member_limit),
    beneficiary_member_ids: ben.map((b) => Number(b.member_id)),
  };
}

userMembershipsRouter.get('/:id/beneficiaries', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const um = await loadAssignmentForSnapshotEdit(gymId, req.params.id);
    if (!um) return res.status(404).json({ error: 'Membership not found' });
    const state = await loadAssignmentBeneficiaryState(gymId, Number(um.id));
    if (!state) return res.status(404).json({ error: 'Membership not found' });
    res.json({ editable: um.status === 'in_cart', ...state });
  } catch (err) { next(err); }
});

userMembershipsRouter.put('/:id/beneficiaries', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const um = await loadAssignmentForSnapshotEdit(gymId, req.params.id);
    if (!um) return res.status(404).json({ error: 'Membership not found' });
    if (um.status !== 'in_cart') {
      return res.status(409).json({ error: 'not_a_draft', message: 'The beneficiaries are chosen only before the plan is confirmed' });
    }
    const state = await loadAssignmentBeneficiaryState(gymId, Number(um.id));
    if (!state) return res.status(404).json({ error: 'Membership not found' });
    // #3152 — Members per Membership is the Plan's, frozen on the assignment: a request may
    // restate it but never change it.
    const parsedLimit = parseMemberLimitInput(req.body?.member_limit);
    if (parsedLimit === null) return res.status(400).json({ error: 'member_limit must be one of: 1, 2, family' });
    if (parsedLimit !== undefined && parsedLimit !== state.member_limit) {
      return res.status(400).json({
        error: 'member_limit_read_only',
        message: 'Members per Membership is defined by the Membership Plan and cannot be changed on an assignment',
      });
    }
    const memberLimit = state.member_limit;
    const parsedIds = parseBeneficiaryIds(req.body?.beneficiary_member_ids);
    if (parsedIds === null || parsedIds === undefined) {
      return res.status(400).json({ error: 'beneficiary_member_ids must be an array of member ids' });
    }
    const familyMemberIds = await ownerFamilyMemberIds(db, gymId, state.owner_member_id);
    const selectionError = beneficiarySelectionError({ limit: memberLimit, familyMemberIds, beneficiaryIds: parsedIds });
    if (selectionError) return res.status(400).json(selectionError);
    if (await redirectEditToProductSet(req, res, {
      userMembershipId: Number(um.id), action: 'update',
      detail: { beneficiaries: { member_limit: memberLimit, beneficiary_member_ids: parsedIds } },
      mutate: (tx, d) => psSetPlanBeneficiaries(tx, d, Number(um.id), { beneficiaryIds: parsedIds }),
      respond: async () => ({ editable: true, ...(await loadAssignmentBeneficiaryState(gymId, Number(um.id))) }),
    })) return;
    return res.status(409).json({ error: 'not_a_draft', message: 'The beneficiaries are chosen only before the plan is confirmed' });
  } catch (err) { next(err); }
});

// ─── Covered Members (#374 — multi-member Membership Plans) ───────────────────
// A Membership's covered Members receive the plan's benefits/entitlements
// alongside its owner. The owner (inserted on POST /) can never be removed;
// additional Members are capped by the plan's member_limit ('1' | '2' | 'family').

export const MEMBERS_SELECT = `
  SELECT umm.member_id, umm.is_owner, m.name, m.email,
         umm.fee_direct_adjustment_action, umm.fee_direct_adjustment_value
  FROM ${ASSIGNMENT_BENEFICIARIES} umm
  JOIN members m ON m.id = umm.member_id
  WHERE umm.user_membership_id = ? AND umm.gym_id = ?
  ORDER BY umm.is_owner DESC, m.name ASC
`;

async function findMembershipWithPlanLimit(id: string | string[], gymId: string) {
  const { rows } = await db.query(
    // #2879 stage 2: the assignment's own Members per Membership (its plan snapshot's), the
    // Plan's for a snapshot that carries none.
    `SELECT um.id, um.membership_plan_id,
            COALESCE((SELECT s.member_limit FROM plan_snapshots s
                       WHERE s.id = ${assignmentPlanSnapshotId('um.id', 'um.gym_id')}), p.member_limit) AS member_limit
       FROM ${GYM_ASSIGNMENT_ROWS_SQL} um
       LEFT JOIN membership_plans p ON p.id = um.membership_plan_id
      WHERE um.id = ?`,
    [gymId, id],
  );
  return rows[0] ?? null;
}

userMembershipsRouter.get('/:id/members', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const membership = await findMembershipWithPlanLimit(req.params.id, gymId);
  if (!membership) return res.status(404).json({ error: 'Membership not found' });
  const { rows } = await db.query(MEMBERS_SELECT, [req.params.id, gymId]);
  res.json({ member_limit: membership.member_limit ?? '1', members: rows });
});

userMembershipsRouter.post('/:id/members', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  if (await redirectEditToProductSet(req, res, {
    userMembershipId: Number(req.params.id), action: 'update', detail: { add_member: req.body?.member_id },
    mutate: (tx, d) => psAddCoveredMember(tx, d, Number(req.body?.member_id), { userMembershipId: Number(req.params.id) }),
    respond: async () => (await db.query(MEMBERS_SELECT, [req.params.id, gymId])).rows,
    status: 201,
  })) return;
  // #1325 PR 3e-4a: the covered Members are the version's (above); a plan that
  // version no longer takes an edit for (closed, or awaiting payment) answers here.
  const closed = await findMembershipWithPlanLimit(req.params.id, gymId);
  if (!closed) return res.status(404).json({ error: 'Membership not found' });
  return res.status(400).json({ error: 'The covered Members of a closed or pending membership cannot be changed.' });
});

userMembershipsRouter.delete('/:id/members/:memberId', requireModuleWrite('PAYMENTS'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  if (await redirectEditToProductSet(req, res, {
    userMembershipId: Number(req.params.id), action: 'update', detail: { remove_member: req.params.memberId },
    mutate: (tx, d) => psRemoveCoveredMember(tx, d, Number(req.params.memberId), { userMembershipId: Number(req.params.id) }),
    respond: async () => (await db.query(MEMBERS_SELECT, [req.params.id, gymId])).rows,
    status: 204,
  })) return;
  const closed = await findMembershipWithPlanLimit(req.params.id, gymId);
  if (!closed) return res.status(404).json({ error: 'Membership not found' });
  return res.status(400).json({ error: 'The covered Members of a closed or pending membership cannot be changed.' });
});
