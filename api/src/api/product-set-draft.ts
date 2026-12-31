import {
  directAdjustmentColumns, parseDirectAdjustmentInput, sameDirectAdjustment,
  toDirectAdjustment, type DirectAdjustment,
} from '../domain/lineDirectAdjustment';
import { currentRequestIsGymManager } from '../infra/requestChannel';
import { feeMemberColumns, toFeeMemberDiscount } from '../domain/feeMemberDiscounts';
import { toPersonalFeeBenefit } from '../domain/personalFeeBenefit';
import { setCartExpiredSql } from '../domain/cartExpiry';
import { db, Tx } from '../infra/db';
import { syncProductSnapshotsOfVersion } from './product-snapshot-sync';
import { recurringLineInheritedSql } from './recurring-line-sharing';
import { deleteRecurringLine, insertRecurringLine, ownRecurringLine, updateRecurringLine } from './recurring-line-writer';
import { classifyProduct, isRecurringFrequency, ProductBenefitCategory } from '../domain/productClassification';
import { ProductBenefit, parseProductBenefitInput } from '../domain/productBenefitActions';
import { SessionBenefitFrequency, parseSessionBenefitFrequencyInput } from '../domain/sessionBenefitFrequency';
import { parsePlanBenefitMandatoryInput } from '../domain/planBenefitMandatory';
import { parsePersonalFeeBenefitInput, PERSONAL_FEE_BENEFIT_ACTIONS } from '../domain/personalFeeBenefit';
import { parseFeeMemberDiscountsInput } from '../domain/feeMemberDiscounts';
import { isAcceptedPlanCadence, describeAcceptedPlanCadences } from '../domain/planBillingFrequency';
import { touchDraft } from './product-sets';
import { ownPlanSnapshot } from './plan-snapshot-ownership';
import { deleteUnlinkedPlanSnapshots } from './plan-assignment-sync';
import { ensurePlanPromotionRequiredLines } from './plan-promotion-required-lines';
import { PLAN_LINE_TABLE, planSnapshotInheritedSql, planSnapshotOfAssignment, planSnapshotSharedSql, planSnapshotIdsOfSet, primaryPlanSnapshotId, setOwnerIsBeneficiary, solePlanSnapshotId } from './plan-snapshot-lines';
import { allocateItemSchedules } from './product-set-configuration';
import { recurringLineCancellationEnd } from './cancellation-entitlement';
import { violatesOnePerMember, ONE_PER_MEMBER_MESSAGE } from './one-per-member';
import { AssigneeRefused, resolveAssignedMember } from './product-assignee';
import { insertSiblingLine, memberGroupsOf, splitPlanLines, syncPlanLineAllocations } from './plan-line-allocation';
import { loadPlanAssigneeContext } from './plan-unit-assignees';
import { parsePlanLineMemberInput, planLineKey } from '../domain/planLineAllocation';
import { isOnePerMemberFlag } from '../domain/planBenefitOnePerMember';
import { productItemNameSql } from '../domain/productDisplayName';

/**
 * #1325 PR 4 — editing a Draft ProductSet's configuration.
 *
 * Every function runs inside the caller's transaction on a Draft it has just
 * locked (`lockDraft()`): a version past `draft`, or a Draft idle for more than
 * two hours, is refused here and nowhere else, so no edit can reach a committed
 * or stale configuration. A successful edit refreshes the Draft's expiry. The
 * rows written are the version's own (`product_set_id`, no assignment); nothing
 * here prices anything — the Billing Event Forecast is the engine's, read back
 * through `loadProductSetSimulationAssignment()`.
 */


export type DraftRefusal =
  | { kind: 'not_found' }
  | { kind: 'not_a_draft'; status: string }
  | { kind: 'expired' }
  | { kind: 'invalid'; message: string }
  /** A 409 with a code the client recognises (#956's `active_plan_exists`). */
  | { kind: 'conflict'; error: string; message: string; /** #4338: 403 for an admin-only change; 409 otherwise. */ status?: number };

export interface LockedDraft {
  id: number;
  gym_id: string;
  owner_member_id: number;
  membership_plan_id: number | null;
  previous_product_set_id: number | null;
  starts_at: string;
  /**
   * #4471 stage 2 — the plan snapshot of the assignment an edit was addressed to (`/user-memberships/:id/…`
   * on any plan of a cart, `reconfigureProjected()`); the writers edit it and no other. Absent = the
   * request named no assignment (`/product-sets/:id/…`): it is then about the Draft's only plan, and a
   * Draft holding several refuses it (`solePlanSnapshotId()`, #4881 stage 2).
   */
  plan_snapshot_id?: number;
  /**
   * #4471 stage 3 — `plan_snapshot_id` is the copy `reconfigureProjected()` made of a plan of an
   * Active set for the version that edits it: the version's own, and the plan the edit is addressed to,
   * so the writers edit it although it is inherited (`namedPlanTarget()` refuses an inherited plan a
   * request names by itself).
   */
  plan_snapshot_is_edit_copy?: boolean;
}

const dateOnly = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

/** Locks the Draft; the caller's edit then cannot race a commit or a cancel. */
export async function lockDraft(tx: Tx, gymId: string, id: number): Promise<LockedDraft | DraftRefusal> {
  const { rows } = await tx.query<any>(
    `SELECT id, gym_id, owner_member_id, previous_product_set_id, membership_plan_id, starts_at, status,
            ${setCartExpiredSql('product_sets')} AS expired
       FROM product_sets WHERE id = ? AND gym_id = ? FOR UPDATE`,
    [id, gymId],
  );
  const r = rows[0];
  if (!r) return { kind: 'not_found' };
  if (r.status !== 'in_cart') return { kind: 'not_a_draft', status: String(r.status) };
  if (Number(r.expired) === 1) return { kind: 'expired' };
  // #2125 M4b-2: locking copies nothing. A plan snapshot another set shares stays shared until a writer
  // edits that plan, which owns it (`ownPlanSnapshot()`) right before its write — so a Draft that reuses
  // an unmodified plan keeps linking the active set's snapshot, and only the plan being edited is copied.
  return {
    id: Number(r.id), gym_id: String(r.gym_id), owner_member_id: Number(r.owner_member_id),
    membership_plan_id: r.membership_plan_id != null ? Number(r.membership_plan_id) : null,
    previous_product_set_id: r.previous_product_set_id != null ? Number(r.previous_product_set_id) : null, starts_at: dateOnly(r.starts_at),
  };
}

export const isRefusal = (v: LockedDraft | DraftRefusal): v is DraftRefusal => 'kind' in v;

/**
 * #3750, on a version's own rows: an Individual Product is one line per covered member at the
 * configured quantity each, a Shared one a single line at its configured quantity, whatever its
 * Mandatory flags say. Re-derived on every Draft write (a section save, a coverage change), so no
 * writer can leave it stale (`syncPlanLineAllocations()`).
 */
export async function syncMandatoryQuantities(
  tx: Tx, gymId: string, productSetId: number,
): Promise<void> {
  await syncPlanLineAllocations(tx, gymId, productSetId);
}

async function touch(tx: Tx, draft: LockedDraft) {
  await touchDraft(tx, draft.gym_id, draft.id);
  await syncMandatoryQuantities(tx, draft.gym_id, draft.id);
  await syncProductSnapshotsOfVersion(tx, draft.gym_id, draft.id);
}

const ITEM_NAME_EXPR = productItemNameSql();
const ITEM_TYPE_EXPR = "COALESCE(gc.type, 'other')";

/**
 * #2966 stage 9 — the plan snapshot a configuration writer edits when the request names one
 * (`/product-sets/:id/plans/:planSnapshotId/…`): a billable plan the Draft holds as its own, never
 * one shared with, or inherited from, another version (a running plan is changed through its
 * assignment's own editor, which takes the copy-on-write). `null` = the request named none.
 */
export async function namedPlanTarget(tx: Tx, draft: LockedDraft, planSnapshotId: number | undefined)
  : Promise<number | null | DraftRefusal> {
  const editCopy = planSnapshotId === undefined && draft.plan_snapshot_is_edit_copy === true;
  if (planSnapshotId === undefined) planSnapshotId = draft.plan_snapshot_id;
  if (planSnapshotId === undefined) return null;
  if (!Number.isInteger(planSnapshotId) || planSnapshotId <= 0) return { kind: 'not_found' };
  if (editCopy) {
    // #4471 stage 3: the copy made for this edit; only a snapshot still shared is refused.
    const { rows: own } = await tx.query<{ shared: number }>(
      `SELECT ${planSnapshotSharedSql('j.plan_snapshot_id', 'j.product_set_id')} AS shared FROM product_set_plan_snapshots j
        WHERE j.product_set_id = ? AND j.plan_snapshot_id = ? AND j.entitlement_only = 0`, [draft.id, planSnapshotId]);
    if (!own[0]) return { kind: 'not_found' };
    if (Number(own[0].shared) === 1) {
      return { kind: 'conflict', error: 'plan_not_editable', message: 'This plan belongs to a running version; edit it through its assignment.' };
    }
    return planSnapshotId;
  }
  const { rows } = await tx.query<{ id: number; shared: number }>(
    `SELECT s.id, (${planSnapshotSharedSql('s.id', '?')} OR ${planSnapshotInheritedSql('s', 'j.product_set_id')}) AS shared
       FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND j.entitlement_only = 0 AND s.id = ? AND s.gym_id = ?`,
    [draft.id, draft.id, planSnapshotId, draft.gym_id]);
  if (!rows[0]) return { kind: 'not_found' };
  if (Number(rows[0].shared) === 1) {
    return { kind: 'conflict', error: 'plan_not_editable', message: 'This plan belongs to a running version; edit it through its assignment.' };
  }
  return Number(rows[0].id);
}

/** Options of the configuration writers: the plan snapshot the request named (#2966 stage 9). */
export interface PlanTargetOpts { planSnapshotId?: number }

/**
 * #4881 stage 2 — the plan a request is about: the one it named (already judged the Draft's own), else the
 * Draft's only plan, `null` when it holds none. Throws `PlanNotNamedError` (`409 plan_required`) when the
 * request named none and the Draft holds several: no plan stands for the others.
 */
export async function requestedPlan(tx: Tx, draft: LockedDraft, planSnapshotId?: number): Promise<number | null | DraftRefusal> {
  return await namedPlanTarget(tx, draft, planSnapshotId) ?? await solePlanSnapshotId(tx, draft.gym_id, draft.id);
}

/** The id a writer edits: the plan the request is about, as the Draft's own copy (`ownPlanSnapshot()`). */
async function writeTarget(tx: Tx, draft: LockedDraft, opts: PlanTargetOpts | undefined)
  : Promise<number | null | DraftRefusal> {
  const requested = await requestedPlan(tx, draft, opts?.planSnapshotId);
  if (requested == null || isDraftRefusal(requested)) return requested;
  return ownPlanSnapshot(tx, draft.gym_id, draft.id, requested);
}

const isDraftRefusal = (v: unknown): v is DraftRefusal => typeof v === 'object' && v != null && 'kind' in v;

/* ── Benefit sections ────────────────────────────────────────────────────── */

/**
 * #2624 stage 2 — the refusal a section write gets when it would drop a Mandatory
 * line, or turn one Optional, or `null` when every Mandatory line survives as it is.
 * Pure: `current` is what the plan snapshot holds, `next` what the request keeps.
 */
export function mandatoryLineRefusal(
  current: { product_id: number; assigned_member_id?: number | null; mandatory: boolean; item_name: string }[],
  next: { product_id: number; assigned_member_id?: number | null; mandatory?: boolean }[],
): string | null {
  // #2657 stage 3: a line is its Product and the member it is for, so dropping one
  // member's Mandatory line is a removal too.
  const byKey = new Map(next.map((n) => [planLineKey(n.product_id, n.assigned_member_id), n]));
  for (const line of current) {
    if (!line.mandatory) continue;
    const kept = byKey.get(planLineKey(line.product_id, line.assigned_member_id));
    if (!kept) return `'${line.item_name}' is a Mandatory product of this plan and cannot be removed`;
    if (kept.mandatory === false) return `'${line.item_name}' is a Mandatory product of this plan and cannot be made optional`;
  }
  return null;
}

/**
 * #3629 stage 2 — the refusal a section write gets when it keeps some but not all of the
 * per-member lines of a One per Member Product, or `null`. Pure, like `mandatoryLineRefusal()`.
 */
export function onePerMemberPartialRemoval(
  current: { product_id: number; assigned_member_id: number | null; one_per_member: unknown; item_name: string }[],
  next: { product_id: number; assigned_member_id: number | null }[],
): string | null {
  return partialMemberLineRemoval(current.filter((l) => isOnePerMemberFlag(l.one_per_member)), next,
    (name) => `'${name}' is One per Member: it is held by every covered member or removed from the plan`);
}

/**
 * #3750 — an Individual Product is granted to every member the plan covers, so a section write that
 * keeps some but not all of its per-member lines is refused (the allocation sync would give the
 * dropped member their line back). Pure; a Shared line has no member and is never this question.
 */
export function individualPartialRemoval(
  current: { product_id: number; assigned_member_id: number | null; sharing_type: string | null; item_name: string }[],
  next: { product_id: number; assigned_member_id: number | null }[],
): string | null {
  return partialMemberLineRemoval(current.filter((l) => l.sharing_type !== 'shared'), next,
    (name) => `'${name}' is an Individual product: it is held by every covered member or removed from the plan`);
}

function partialMemberLineRemoval(
  current: { product_id: number; assigned_member_id: number | null; item_name: string }[],
  next: { product_id: number; assigned_member_id: number | null }[],
  message: (name: string) => string,
): string | null {
  const kept = new Set(next.map((n) => planLineKey(n.product_id, n.assigned_member_id)));
  const keptProducts = new Set(next.map((n) => n.product_id));
  for (const line of current) {
    if (line.assigned_member_id == null) continue;
    if (!keptProducts.has(line.product_id)) continue; // the whole Product leaves the plan
    if (!kept.has(planLineKey(line.product_id, line.assigned_member_id))) return message(line.item_name);
  }
  return null;
}

export async function loadBenefitSection(gymId: string, productSetId: number, category: ProductBenefitCategory,
  planSnapshotId?: number): Promise<any[] | null> {
  let snapshotId: number | null;
  if (planSnapshotId !== undefined) {
    // #2966 stage 9: a plan of the set named by its snapshot id; one the set does not hold is a 404.
    const { rows: linked } = await db.query<{ id: number }>(
      `SELECT s.id FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
        WHERE j.product_set_id = ? AND j.entitlement_only = 0 AND s.id = ? AND s.gym_id = ?`,
      [productSetId, planSnapshotId, gymId]);
    if (!linked[0]) return null;
    snapshotId = Number(linked[0].id);
  } else {
    snapshotId = await solePlanSnapshotId(db, gymId, productSetId);
  }
  if (snapshotId == null) return [];
  const { rows } = await db.query<any>(
    `SELECT product_id, assigned_member_id, quantity, item_name, item_type, item_billing_frequency, unit_price, currency,
            \`action\`, \`value\`, mandatory${category === 'session' ? ', frequency' : ''}
       FROM ${PLAN_LINE_TABLE[category]} WHERE gym_id = ? AND plan_snapshot_id = ? ORDER BY id`,
    [gymId, snapshotId]);
  return rows;
}

/**
 * Replace-all of one section, `{ product_id, quantity }` per line exactly like the
 * assignment-keyed editor's contract: a line already in the section keeps every
 * frozen fact and only its quantity moves; a newly added Product is held to the
 * catalogue's current state and to the section's own category, and is frozen at
 * its present name, type, price and frequency; a removed one is deleted.
 */
export async function writeBenefitSection(tx: Tx, draft: LockedDraft, category: ProductBenefitCategory,
  items: unknown, opts?: PlanTargetOpts): Promise<{ ok: true } | DraftRefusal> {
  if (!Array.isArray(items)) return { kind: 'invalid', message: 'items must be an array' };
  // #2093 stage 2: the line's own treatment, renewal Frequency and Mandatory
  // flag travel under the Plan editor's rule — a key the request does not name
  // keeps what the line is stored with, so a quantity-only client is unchanged.
  type Parsed = {
    product_id: number; quantity: number;
    /** #2657 stage 3: `undefined` = not named, `null` = the unsplit line, a number = that member's line. */
    member?: number | null;
    benefit: ProductBenefit | null;
    frequency?: SessionBenefitFrequency | null;
    mandatory?: boolean;
    /** #4338 — `undefined` = not named (kept), `null` = no adjustment. */
    direct_adjustment?: DirectAdjustment | null;
  };
  const parsed: Parsed[] = [];
  for (const item of items) {
    const productId = Number((item as any)?.product_id);
    const quantity = Number((item as any)?.quantity);
    if (!Number.isInteger(productId) || productId <= 0) return { kind: 'invalid', message: 'product_id is required' };
    if (!Number.isInteger(quantity) || quantity <= 0) return { kind: 'invalid', message: 'quantity must be a positive integer' };
    const memberInput = parsePlanLineMemberInput(item);
    if ('error' in memberInput) return { kind: 'invalid', message: memberInput.error };
    const pair = parseProductBenefitInput('plan', item as any);
    if (pair.error) return { kind: 'invalid', message: pair.error };
    const frequency = category === 'session' ? parseSessionBenefitFrequencyInput(item) : { keep: true as const };
    if ('error' in frequency && frequency.error) return { kind: 'invalid', message: frequency.error };
    const mandatoryInput = parsePlanBenefitMandatoryInput(item);
    if (mandatoryInput.error) return { kind: 'invalid', message: mandatoryInput.error };
    const directInput = parseDirectAdjustmentInput(item);
    if (directInput.error) return { kind: 'invalid', message: directInput.error };
    parsed.push({
      product_id: productId, quantity, benefit: pair.benefit,
      ...(memberInput.keep ? {} : { member: memberInput.memberId }),
      ...(frequency.keep ? {} : { frequency: (frequency as any).frequency }),
      ...(mandatoryInput.keep ? {} : { mandatory: mandatoryInput.mandatory }),
      ...(directInput.keep ? {} : { direct_adjustment: directInput.adjustment ?? null }),
    });
  }

  const table = PLAN_LINE_TABLE[category];
  const snapshotId = await requestedPlan(tx, draft, opts?.planSnapshotId);
  if (isDraftRefusal(snapshotId)) return snapshotId;
  if (snapshotId == null) return { kind: 'invalid', message: 'This version has no Membership Plan to configure' };
  const { rows: currentRaw } = await tx.query<{
    id: number; product_id: number; assigned_member_id: number | null; mandatory: number; item_name: string;
    sharing_type: string | null; quantity: number; unit_assignees: unknown; one_per_member: number | null;
    direct_adjustment_action: string | null; direct_adjustment_value: string | null;
  }>(
    `SELECT b.id, b.product_id, b.assigned_member_id, b.mandatory, b.item_name, b.quantity, b.unit_assignees, gc.sharing_type,
            gc.one_per_member, b.direct_adjustment_action, b.direct_adjustment_value
       FROM ${table} b LEFT JOIN products gc ON gc.id = b.product_id AND gc.gym_id = b.gym_id
      WHERE b.gym_id = ? AND b.plan_snapshot_id = ? ORDER BY b.id`,
    [draft.gym_id, snapshotId]);
  let current = currentRaw.map((r) => ({
    ...r, id: Number(r.id), product_id: Number(r.product_id),
    assigned_member_id: r.assigned_member_id == null ? null : Number(r.assigned_member_id),
  }));
  // #2657 stage 3: a write that names a member's line of a Product still held as one unsplit line
  // splits that line first (`splitPlanLines()`, below), so it is matched as the per-member lines it
  // is about to become — each member keeping the units the default distribution gives them.
  const splitProducts = new Set(current
    .filter((c) => c.assigned_member_id == null && c.sharing_type !== 'shared'
      && parsed.some((p) => p.product_id === c.product_id && p.member != null))
    .map((c) => c.product_id));
  const assigneeCtx = splitProducts.size > 0 ? await loadPlanAssigneeContext(tx, draft.gym_id, snapshotId) : null;
  if (assigneeCtx) {
    current = current.flatMap((c) => {
      if (!splitProducts.has(c.product_id) || c.assigned_member_id != null) return [c];
      return memberGroupsOf(c, assigneeCtx).map((g) => ({ ...c, id: -1, assigned_member_id: g.memberId, quantity: g.quantity }));
    });
  }

  // #2657 stage 3: each item names one line — its Product and, for an Individual Product held
  // per member, the member it is for. An item naming no member matches the Product's only line;
  // a Product held by several members needs the member, never a guess.
  type Resolved = Parsed & { lineId: number | null; memberId: number | null };
  const resolved: Resolved[] = [];
  const seen = new Set<string>();
  for (const p of parsed) {
    const ofProduct = current.filter((c) => c.product_id === p.product_id);
    let line: (typeof current)[number] | undefined;
    if (p.member !== undefined) {
      line = ofProduct.find((c) => c.assigned_member_id === p.member);
    } else if (ofProduct.length > 1) {
      return { kind: 'invalid', message: `assigned_member_id is required: '${ofProduct[0].item_name}' is held per member` };
    } else {
      line = ofProduct[0];
    }
    const memberId = line ? line.assigned_member_id : (p.member ?? null);
    const key = planLineKey(p.product_id, memberId);
    if (seen.has(key)) return { kind: 'invalid', message: `Duplicate line: product_id ${p.product_id}` };
    seen.add(key);
    resolved.push({ ...p, lineId: line ? line.id : null, memberId });
  }

  // #2624 stage 2 (§4): only an Optional line may leave the plan, and a Mandatory
  // line cannot be made Optional here either (that would be the same removal in
  // two requests). The flag is the Plan's, frozen with the line (#1184).
  const locked = mandatoryLineRefusal(
    current.map((r) => ({ product_id: r.product_id, assigned_member_id: r.assigned_member_id, mandatory: Number(r.mandatory) === 1, item_name: r.item_name })),
    resolved.map((r) => ({ product_id: r.product_id, assigned_member_id: r.memberId, mandatory: r.mandatory })),
  );
  if (locked) return { kind: 'conflict', error: 'mandatory_line_not_removable', message: locked };
  // #3629 stage 2: a One per Member Product is one line per covered member, so an Optional one
  // leaves the plan for every member at once; dropping one member's line while keeping another's
  // would be undone by the allocation sync, so it is refused rather than silently reverted.
  const partial = onePerMemberPartialRemoval(
    current.map((r) => ({ product_id: r.product_id, assigned_member_id: r.assigned_member_id, one_per_member: r.one_per_member, item_name: r.item_name })),
    resolved.map((r) => ({ product_id: r.product_id, assigned_member_id: r.memberId })),
  );
  if (partial) return { kind: 'conflict', error: 'one_per_member_line_per_member', message: partial };
  const individual = individualPartialRemoval(
    current.map((r) => ({ product_id: r.product_id, assigned_member_id: r.assigned_member_id, sharing_type: r.sharing_type, item_name: r.item_name })),
    resolved.map((r) => ({ product_id: r.product_id, assigned_member_id: r.memberId })),
  );
  if (individual) return { kind: 'conflict', error: 'individual_line_per_member', message: individual };
  // #4338 (decision 5) — only a Gym Manager changes a line's Direct Adjustment. A line whose
  // request names none keeps what is stored, so a quantity-only save by Front Desk still works;
  // only a *change* is refused.
  if (!currentRequestIsGymManager()) {
    for (const r of resolved) {
      if (r.direct_adjustment === undefined) continue;
      const line = current.find((c) => c.product_id === r.product_id && c.assigned_member_id === r.memberId);
      const stored = line
        ? toDirectAdjustment(line.direct_adjustment_action, line.direct_adjustment_value)
        : null;
      if (!sameDirectAdjustment(r.direct_adjustment, stored)) return ADJUSTMENT_ADMIN_ONLY;
    }
  }

  const attached = new Set(current.map((r) => r.product_id));
  const added = [...new Set(resolved.filter((p) => !attached.has(p.product_id)).map((p) => p.product_id))];
  const sharing = new Map(current.map((c) => [c.product_id, c.sharing_type]));
  if (added.length > 0) {
    const { rows: products } = await tx.query<any>(
      `SELECT id, type, billing_frequency, status, sharing_type FROM products
        WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${added.map(() => '?').join(',')})`,
      [draft.gym_id, ...added]);
    if (products.length !== added.length) return { kind: 'invalid', message: 'One or more Products not found in this gym' };
    const inactive = products.find((p: any) => p.status !== 'active');
    if (inactive) return { kind: 'invalid', message: `Product ${inactive.id} is not active in this gym` };
    const mismatched = products.find((p: any) => classifyProduct(p) !== category);
    if (mismatched) return { kind: 'invalid', message: `Product ${mismatched.id} does not belong in the '${category}' category` };
    for (const p of products) sharing.set(Number(p.id), p.sharing_type);
  }
  // A new member line: only an Individual Product is held per member, and only by someone the plan
  // may give it to (the owner, their family or a beneficiary, #2609).
  const newMemberLines = resolved.filter((r) => r.lineId == null && r.memberId != null);
  if (newMemberLines.length > 0) {
    const ctx = await loadPlanAssigneeContext(tx, draft.gym_id, snapshotId);
    const eligible = new Set((ctx?.eligible ?? []).map((e) => e.member_id));
    for (const r of newMemberLines) {
      if (sharing.get(r.product_id) === 'shared') return { kind: 'invalid', message: 'A shared product is not assigned to one family member' };
      if (!eligible.has(r.memberId as number)) {
        return { kind: 'invalid', message: 'Each line must be for the plan owner or a member of their family' };
      }
    }
  }

  // M4b-2: the plan is being edited, so the Draft takes its own copy of it now (a no-op unless shared).
  const target = await ownPlanSnapshot(tx, draft.gym_id, draft.id, snapshotId);
  if (assigneeCtx) await splitPlanLines(tx, draft.gym_id, target, category, assigneeCtx, splitProducts);
  // A copy-on-write or a split gives lines new ids; the lines are matched again by their key.
  const lineIdOf = new Map<string, number>();
  {
    const { rows } = await tx.query<{ id: number; product_id: number; assigned_member_id: number | null }>(
      `SELECT id, product_id, assigned_member_id FROM ${table} WHERE gym_id = ? AND plan_snapshot_id = ?`,
      [draft.gym_id, target]);
    for (const r of rows) lineIdOf.set(planLineKey(Number(r.product_id), r.assigned_member_id == null ? null : Number(r.assigned_member_id)), Number(r.id));
  }
  const keptIds = resolved.filter((r) => r.lineId != null)
    .map((r) => lineIdOf.get(planLineKey(r.product_id, r.memberId)) as number);
  if (keptIds.length === 0) {
    await tx.query(`DELETE FROM ${table} WHERE gym_id = ? AND plan_snapshot_id = ?`, [draft.gym_id, target]);
  } else {
    await tx.query(
      `DELETE FROM ${table} WHERE gym_id = ? AND plan_snapshot_id = ? AND id NOT IN (${keptIds.map(() => '?').join(',')})`,
      [draft.gym_id, target, ...keptIds]);
  }
  for (const p of resolved) {
    // Columns this line's request named; everything else is left as stored.
    const extra: string[] = [];
    const extraParams: unknown[] = [];
    if (p.benefit) { extra.push('`action` = ?', '`value` = ?'); extraParams.push(p.benefit.action, p.benefit.value); }
    if (p.frequency !== undefined) { extra.push('frequency = ?'); extraParams.push(p.frequency); }
    if (p.mandatory !== undefined) { extra.push('mandatory = ?'); extraParams.push(p.mandatory ? 1 : 0); }
    if (p.direct_adjustment !== undefined) {
      const cols = directAdjustmentColumns(p.direct_adjustment);
      extra.push('direct_adjustment_action = ?', 'direct_adjustment_value = ?');
      extraParams.push(cols.action, cols.value);
    }
    if (p.lineId != null) {
      await tx.query(
        `UPDATE ${table} SET quantity = ?${extra.length ? ', ' + extra.join(', ') : ''} WHERE id = ?`,
        [p.quantity, ...extraParams, lineIdOf.get(planLineKey(p.product_id, p.memberId))]);
      continue;
    }
    let newId: number;
    const sibling = [...lineIdOf].find(([k]) => k.startsWith(`${p.product_id}:`))?.[1];
    if (sibling != null) {
      // Another member's line of the same Product: the new member's line is agreed on the same
      // frozen facts (price, treatment, Mandatory flag), never re-read from the catalogue.
      newId = await insertSiblingLine(tx, category, sibling, p.memberId, p.quantity);
    } else {
      const { insertId } = await tx.query(
        `INSERT INTO ${table}
           (gym_id, plan_snapshot_id, product_id, quantity, item_name, item_type, item_billing_frequency, unit_price, currency, assigned_member_id)
         SELECT ?, ?, gc.id, ?, ${ITEM_NAME_EXPR}, ${ITEM_TYPE_EXPR}, gc.billing_frequency, COALESCE(gc.amount, 0), gc.currency, ?
           FROM products gc LEFT JOIN charge_types ct ON ct.id = gc.charge_type_id
          WHERE gc.id = ? AND gc.gym_id = ?`,
        [draft.gym_id, target, p.quantity, p.memberId, p.product_id, draft.gym_id]);
      newId = Number(insertId);
      // #2624 stage 2: a line staff add to this configuration is not one of the
      // Plan's, so it is Optional (removable) unless the request says otherwise.
      if (p.mandatory === undefined) await tx.query(`UPDATE ${table} SET mandatory = 0 WHERE id = ?`, [newId]);
    }
    lineIdOf.set(planLineKey(p.product_id, p.memberId), newId);
    if (extra.length) await tx.query(`UPDATE ${table} SET ${extra.join(', ')} WHERE id = ?`, [...extraParams, newId]);
  }
  await allocateItemSchedules(tx, draft.gym_id, draft.id);
  await touch(tx, draft);
  return { ok: true };
}

/** #4338 — the refusal a non-Gym-Manager change of a Direct Adjustment answers. */
const ADJUSTMENT_ADMIN_ONLY: DraftRefusal = {
  kind: 'conflict', status: 403, error: 'direct_adjustment_admin_only',
  message: 'Only a Gym Manager can change a Direct Adjustment.',
};

/* ── Plan snapshot fields ────────────────────────────────────────────────── */

/** `null` / `''` clears the field (stored NULL, as the assignment snapshot reads it). */
const nonNegInt = (v: unknown): number | null | false => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : false;
};

export async function setBillingDuration(tx: Tx, draft: LockedDraft, body: any, opts?: PlanTargetOpts): Promise<{ ok: true } | DraftRefusal> {
  if (draft.membership_plan_id == null) return { kind: 'invalid', message: 'A ProductSet without a Membership Plan has no Billing & Duration' };
  const patch: Record<string, number | null> = {};
  for (const field of ['free_periods', 'paid_periods', 'bonus_periods', 'pay_beforehand_periods'] as const) {
    if (!(field in (body ?? {}))) continue;
    const v = nonNegInt(body[field]);
    if (v === false) return { kind: 'invalid', message: `${field} must be a non-negative integer` };
    patch[field] = v;
  }
  if ('auto_renew' in (body ?? {})) {
    if (typeof body.auto_renew !== 'boolean' && body.auto_renew !== 0 && body.auto_renew !== 1) {
      return { kind: 'invalid', message: 'auto_renew must be a boolean' };
    }
    patch.auto_renew = body.auto_renew ? 1 : 0;
  }
  if (Object.keys(patch).length === 0) return { kind: 'invalid', message: 'No Billing & Duration fields to update' };

  const target = await writeTarget(tx, draft, opts);
  if (isDraftRefusal(target)) return target;
  if (target == null) return { kind: 'invalid', message: 'This ProductSet has no plan snapshot' };
  const { rows } = await tx.query<any>(
    'SELECT paid_periods, pay_beforehand_periods FROM plan_snapshots WHERE id = ? AND gym_id = ? FOR UPDATE',
    [target, draft.gym_id]);
  const paid = 'paid_periods' in patch ? Number(patch.paid_periods ?? 0) : Number(rows[0].paid_periods ?? 0);
  const prepaid = 'pay_beforehand_periods' in patch ? Number(patch.pay_beforehand_periods ?? 0) : Number(rows[0].pay_beforehand_periods ?? 0);
  if (prepaid > paid) return { kind: 'invalid', message: 'pay_beforehand_periods cannot exceed paid_periods' };

  const sets = Object.keys(patch).map((k) => `${k} = ?`).join(', ');
  await tx.query(`UPDATE plan_snapshots SET ${sets} WHERE id = ? AND gym_id = ?`,
    [...Object.values(patch), target, draft.gym_id]);
  await touch(tx, draft);
  return { ok: true };
}

/**
 * #1949 — the Billing frequency of a plan on a **first** Draft version. Its schedule was created with the
 * Draft and has no events or other version behind it, so the cadence can still move with the snapshot
 * (only a schedule this Draft opened, `opened_by_product_set_id`). A Product Set that follows another
 * keeps the owner's schedules (never re-anchored), so there the cadence stays fixed. #4881 stage 2: the
 * same for every plan of a cart, whichever was assigned first — a plan whose schedule another plan of the
 * cart bills on too keeps its cadence, since moving it would move the other plan's.
 */
export async function setBillingCadence(tx: Tx, draft: LockedDraft, body: any): Promise<{ ok: true } | DraftRefusal> {
  if (draft.membership_plan_id == null) return { kind: 'invalid', message: 'A ProductSet without a Membership Plan has no Billing & Duration' };
  const requested = await requestedPlan(tx, draft);
  if (isDraftRefusal(requested)) return requested;
  if (requested == null) return { kind: 'invalid', message: 'This ProductSet has no plan snapshot' };
  const { rows } = await tx.query<any>(
    'SELECT recurring_billing_interval, recurring_billing_unit, schedule_id FROM plan_snapshots WHERE id = ? AND gym_id = ? FOR UPDATE',
    [requested, draft.gym_id]);
  const interval = Number(body?.recurring_billing_interval);
  const unit = body?.recurring_billing_unit;
  // #1982 — the editor saves every Billing & Duration field, so a pair that is not being changed is not a
  // refusal; only an actual change is.
  const sameInterval = Number(rows[0].recurring_billing_interval) === interval;
  const sameUnit = (rows[0].recurring_billing_unit ?? null) === (unit ?? null);
  if (sameInterval && sameUnit) return { ok: true };
  if (draft.previous_product_set_id != null) {
    return { kind: 'invalid', message: 'recurring_billing_interval cannot be changed on a plan billed from a ProductSet; assign a new plan' };
  }
  if (!isAcceptedPlanCadence(interval, unit)) {
    return { kind: 'invalid', message: `Billing frequency must be one of: ${describeAcceptedPlanCadences()}` };
  }
  const scheduleId = rows[0].schedule_id != null ? Number(rows[0].schedule_id) : null;
  if (scheduleId != null) {
    const { rows: sharing } = await tx.query(
      `SELECT 1 FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
        WHERE j.product_set_id = ? AND j.entitlement_only = 0 AND s.gym_id = ? AND s.schedule_id = ? AND s.id <> ? LIMIT 1`,
      [draft.id, draft.gym_id, scheduleId, requested]);
    if (sharing.length > 0) {
      return { kind: 'invalid', message: 'The Billing frequency cannot be changed: another plan of the cart bills on the same schedule' };
    }
  }
  const target = await ownPlanSnapshot(tx, draft.gym_id, draft.id, requested);
  await tx.query(
    'UPDATE plan_snapshots SET recurring_billing_interval = ?, recurring_billing_unit = ? WHERE id = ? AND gym_id = ?',
    [interval, unit, target, draft.gym_id]);
  if (scheduleId != null) {
    await tx.query(
      'UPDATE product_set_schedules SET cadence_interval = ?, cadence_unit = ? WHERE id = ? AND gym_id = ? AND opened_by_product_set_id = ?',
      [interval, unit, scheduleId, draft.gym_id, draft.id]);
  }
  await touch(tx, draft);
  return { ok: true };
}

/**
 * The agreed Membership Fee of the version (what the Admin's Billing & Duration
 * editor writes as `membership_fee_price`): the price alone, the stored reason
 * left as it is — a negotiated fee with its reason is `setNegotiatedFee()`.
 */
export async function setMembershipFeePrice(tx: Tx, draft: LockedDraft, raw: unknown): Promise<{ ok: true } | DraftRefusal> {
  if (draft.membership_plan_id == null) return { kind: 'invalid', message: 'A ProductSet without a Membership Plan has no Membership Fee' };
  const price = raw === null || raw === '' ? null : Number(raw);
  if (price != null && (!Number.isFinite(price) || price < 0)) {
    return { kind: 'invalid', message: 'membership_fee_price must be a non-negative number' };
  }
  const target = await writeTarget(tx, draft, undefined);
  if (isDraftRefusal(target)) return target;
  if (target == null) return { kind: 'invalid', message: 'This ProductSet has no plan snapshot' };
  await tx.query('UPDATE plan_snapshots SET membership_fee_price = ? WHERE id = ? AND gym_id = ?',
    [price, target, draft.gym_id]);
  await touch(tx, draft);
  return { ok: true };
}

/** A negotiated fee: the regular fee is replaced and the reason is mandatory. */
export async function setNegotiatedFee(tx: Tx, draft: LockedDraft, body: any, opts?: PlanTargetOpts): Promise<{ ok: true } | DraftRefusal> {
  if (draft.membership_plan_id == null) return { kind: 'invalid', message: 'A ProductSet without a Membership Plan has no Membership Fee' };
  const price = Number(body?.membership_fee_price);
  if (!Number.isFinite(price) || price < 0) return { kind: 'invalid', message: 'membership_fee_price must be a non-negative number' };
  const reason = typeof body?.discount_reason === 'string' ? body.discount_reason.trim() : '';
  if (!reason) return { kind: 'invalid', message: 'discount_reason is required for a negotiated fee' };
  const expires = body?.discount_expires_at;
  if (expires != null && expires !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(String(expires))) {
    return { kind: 'invalid', message: 'discount_expires_at must be YYYY-MM-DD' };
  }
  const target = await writeTarget(tx, draft, opts);
  if (isDraftRefusal(target)) return target;
  if (target == null) return { kind: 'invalid', message: 'This ProductSet has no plan snapshot' };
  await tx.query(
    `UPDATE plan_snapshots
        SET membership_fee_price = ?, discount_reason = ?, discount_expires_at = ?
      WHERE id = ? AND gym_id = ?`,
    [price, reason, expires ? String(expires) : null, target, draft.gym_id]);
  await touch(tx, draft);
  return { ok: true };
}

export async function setFeeBenefit(tx: Tx, draft: LockedDraft, body: any, opts?: PlanTargetOpts): Promise<{ ok: true } | DraftRefusal> {
  if (draft.membership_plan_id == null) return { kind: 'invalid', message: 'A ProductSet without a Membership Plan has no Membership Fee' };
  // #2945 — each beneficiary's own fee discount; absent keeps every stored one. A request that
  // names only `member_adjustments` leaves the shared benefit (#772) as it is.
  const memberDiscounts = parseFeeMemberDiscountsInput(body);
  if (memberDiscounts.kind === 'error') return { kind: 'invalid', message: memberDiscounts.error };
  // #4435 — the shared benefit is judged by the one parser the live preview also reads.
  const shared = parsePersonalFeeBenefitInput(body);
  if (shared.kind === 'error') return { kind: 'invalid', message: shared.error };
  const sharedNamed = shared.kind === 'value';
  if (!sharedNamed && memberDiscounts.kind === 'absent') {
    return { kind: 'invalid', message: `action must be one of: ${PERSONAL_FEE_BENEFIT_ACTIONS.join(', ')}` };
  }
  const action = sharedNamed ? shared.benefit.action : undefined;
  const value: number | null = sharedNamed ? shared.benefit.value : null;
  const target = await writeTarget(tx, draft, opts);
  if (isDraftRefusal(target)) return target;
  if (target == null) return { kind: 'invalid', message: 'This ProductSet has no plan snapshot' };
  // #4338 (decision 5) — only a Gym Manager changes the fee's adjustment; a value equal to the
  // stored one is not a change.
  if (!currentRequestIsGymManager()) {
    const { rows: stored } = await tx.query<any>(
      'SELECT personal_fee_benefit_action, personal_fee_benefit_value FROM plan_snapshots WHERE id = ? AND gym_id = ?',
      [target, draft.gym_id]);
    const before = toPersonalFeeBenefit(stored[0]?.personal_fee_benefit_action, stored[0]?.personal_fee_benefit_value);
    const after = sharedNamed ? toPersonalFeeBenefit(action, value) : before;
    if (before.action !== after.action || (before.value ?? null) !== (after.value ?? null)) return ADJUSTMENT_ADMIN_ONLY;
    if (memberDiscounts.kind === 'value' && memberDiscounts.value.length > 0) {
      const { rows: ben } = await tx.query<any>(
        `SELECT member_id, fee_direct_adjustment_action, fee_direct_adjustment_value
           FROM plan_snapshot_beneficiaries WHERE gym_id = ? AND plan_snapshot_id = ?`, [draft.gym_id, target]);
      for (const d of memberDiscounts.value) {
        const row = ben.find((b: any) => Number(b.member_id) === d.memberId);
        const was = row ? toFeeMemberDiscount(row.fee_direct_adjustment_action, row.fee_direct_adjustment_value) : null;
        const same = was == null || d.benefit == null
          ? was == null && d.benefit == null
          : was.action === d.benefit.action && (was.value ?? null) === (d.benefit.value ?? null);
        if (!same) return ADJUSTMENT_ADMIN_ONLY;
      }
    }
  }
  if (memberDiscounts.kind === 'value' && memberDiscounts.value.length > 0) {
    const { rows: scope } = await tx.query<{ membership_fee_scope: string | null }>(
      'SELECT membership_fee_scope FROM plan_snapshots WHERE id = ? AND gym_id = ?', [target, draft.gym_id]);
    if (scope[0]?.membership_fee_scope !== 'per_member') {
      return { kind: 'invalid', message: 'Only a plan charged per member has a Membership Fee per member' };
    }
    const ids = memberDiscounts.value.map((d) => d.memberId);
    const { rows: ben } = await tx.query<{ member_id: number }>(
      `SELECT member_id FROM plan_snapshot_beneficiaries
        WHERE gym_id = ? AND plan_snapshot_id = ? AND member_id IN (${ids.map(() => '?').join(',')})`,
      [draft.gym_id, target, ...ids]);
    const known = new Set(ben.map((b) => Number(b.member_id)));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      return { kind: 'invalid', message: `member_adjustments names members who are not beneficiaries of this plan: ${unknown.join(', ')}` };
    }
  }
  if (sharedNamed) {
    await tx.query(
      `UPDATE plan_snapshots SET personal_fee_benefit_action = ?, personal_fee_benefit_value = ?
        WHERE id = ? AND gym_id = ?`,
      [action, value, target, draft.gym_id]);
  }
  if (memberDiscounts.kind === 'value') {
    for (const d of memberDiscounts.value) {
      const cols = feeMemberColumns(d.benefit);
      await tx.query(
        `UPDATE plan_snapshot_beneficiaries
            SET fee_direct_adjustment_action = ?, fee_direct_adjustment_value = ?
          WHERE gym_id = ? AND plan_snapshot_id = ? AND member_id = ?`,
        [cols.action, cols.value, draft.gym_id, target, d.memberId]);
    }
  }
  await touch(tx, draft);
  return { ok: true };
}

/* ── Additional recurring services ───────────────────────────────────────── */

/** #1865 — an identical purchase line younger than this is a double submission, not a repeat purchase. */
const DUPLICATE_SUBMISSION_SECONDS = 10;

/**
 * `legacy` is the contract of `/user-memberships/:id/services` (a duplicate is a
 * 409, a removal keeps what was already billed); the Draft router's own is a
 * 400 and an outright deletion, since a Draft has charged nothing.
 */
export async function addService(
  tx: Tx, draft: LockedDraft, body: any, opts: { legacy?: boolean; recurringByFrequency?: boolean; allowRepeat?: boolean; allowPastStart?: boolean } = {},
): Promise<{ ok: true; id: number } | DraftRefusal> {
  const productId = Number(body?.product_id);
  if (!Number.isInteger(productId) || productId <= 0) return { kind: 'invalid', message: 'product_id must be a positive integer' };
  const quantity = body?.quantity == null || body.quantity === '' ? 1 : Number(body.quantity);
  if (!Number.isInteger(quantity) || quantity <= 0) return { kind: 'invalid', message: 'quantity must be a positive integer' };

  // #3167: an ad-hoc recurring Product is its own line, independent of the Membership Plan, so by
  // default it starts today, even when the plan starts later (the plan's date is never moved). An
  // explicit date may not precede both the plan's start and today, except on a staff purchase
  // (`allowPastStart`, #4861), whose elapsed periods the Initial Payment charges (`initialCharge()`).
  const today = new Date().toISOString().slice(0, 10);
  const startsAt = body?.starts_at == null || body.starts_at === ''
    ? today
    : String(body.starts_at);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startsAt)) return { kind: 'invalid', message: 'starts_at must be YYYY-MM-DD' };
  if (!opts.allowPastStart && startsAt < draft.starts_at && startsAt < today) {
    return { kind: 'invalid', message: 'starts_at cannot be earlier than the Assigned Plan start date' };
  }
  const { rows: window } = await tx.query<any>('SELECT ends_at FROM product_sets WHERE id = ? AND gym_id = ?', [draft.id, draft.gym_id]);
  const endsAt = window[0]?.ends_at != null ? dateOnly(window[0].ends_at) : null;
  if (endsAt != null && startsAt > endsAt) {
    return { kind: 'invalid', message: 'starts_at cannot be later than the Assigned Plan end date' };
  }

  const { rows } = await tx.query<any>(
    `SELECT id, type, billing_frequency, status FROM products WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [productId, draft.gym_id]);
  if (!rows[0]) return { kind: 'not_found' };
  if (rows[0].status !== 'active') return { kind: 'invalid', message: 'Product is not active' };
  // A staff purchase decides "recurring" by the Product's billing frequency
  // (the route's own rule), so a `sessions` Product billed monthly (a Duo
  // class) is a recurring line too; the plan-benefit screens keep the section
  // classification.
  const recurringLine = classifyProduct(rows[0]) === 'periodical'
    || (opts.recurringByFrequency === true && isRecurringFrequency(rows[0].billing_frequency));
  if (!recurringLine) {
    return { kind: 'invalid', message: 'Only recurring Products can be added as periodic services' };
  }
  // The same item may be attached again after an earlier stint ended, but not
  // while one is still running or one still ends on/after the requested start —
  // except for a purchase (`allowRepeat`, #1865 stage 2): buying the same
  // recurring Product again is a line of its own, with its own price, discount
  // and lifecycle. What a repeat must not be is an accident, so a line of this
  // Product written a moment ago (only a line bought in this Draft counts: a line carried over
  // from the previous version — linked since #2126 stage 5c-2c-2, or a copy — is not one) (a
  // double-clicked button, a retried request) is still refused.
  //
  // #2126 stage 3l: both guards read the Product snapshot of each line, keyed
  // back to the legacy line by `source_id`. They run before the line they guard
  // is written, so every line they read was synced by an earlier Draft write.
  if (opts.allowRepeat) {
    const { rows: recent } = await tx.query(
      `SELECT s.source_id AS id FROM product_set_periodical_snapshots lnk
         JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
        WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.product_id = ? AND s.ends_at IS NULL
          AND s.line_ref = s.source_id AND NOT ${recurringLineInheritedSql('s', 'lnk.product_set_id')}
          AND s.created_at > (UTC_TIMESTAMP() - INTERVAL ${DUPLICATE_SUBMISSION_SECONDS} SECOND)`,
      [draft.gym_id, draft.id, productId]);
    if (recent.length > 0) {
      const message = 'This product was just added; wait a moment before adding it again';
      return { kind: 'conflict', error: 'duplicate_submission', message };
    }
  } else {
    const { rows: dup } = await tx.query(
      `SELECT s.source_id AS id FROM product_set_periodical_snapshots lnk
         JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
        WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.product_id = ? AND (s.ends_at IS NULL OR s.ends_at >= ?)`,
      [draft.gym_id, draft.id, productId, startsAt]);
    if (dup.length > 0) {
      const message = 'This service is already attached to the Assigned Plan for that period';
      return opts.legacy ? { kind: 'conflict', error: message, message } : { kind: 'invalid', message };
    }
  }

  // #2607: One per Member — refused on every path that attaches a recurring line.
  if (await violatesOnePerMember(tx, draft.gym_id, draft.owner_member_id, productId, { draftSetId: draft.id })) {
    const message = ONE_PER_MEMBER_MESSAGE;
    return opts.legacy ? { kind: 'conflict', error: message, message } : { kind: 'conflict', error: 'one_per_member', message };
  }

  // #2609: who the line is for — the owner, or a member of their family; nothing for a shared Product.
  let assignedMemberId: number | null;
  try {
    assignedMemberId = await resolveAssignedMember(tx, draft.gym_id, draft.owner_member_id, productId, body?.assigned_member_id);
  } catch (err) {
    if (err instanceof AssigneeRefused) return { kind: 'invalid', message: err.message };
    throw err;
  }

  // #2126 stage 5c: the line and its Product snapshot are written together by their one writer.
  const insertId = await insertRecurringLine(tx, {
    gymId: draft.gym_id, productSetId: draft.id, productId, quantity, startsAt,
    origin: 'admin', assignedMemberId,
  });
  await allocateItemSchedules(tx, draft.gym_id, draft.id);
  await touch(tx, draft);
  return { ok: true, id: Number(insertId) };
}

/**
 * #631 §3 — future-only removal. A service already being billed keeps every
 * charge up to today and stops afterwards (`ends_at = today`); one whose billing
 * has not started yet is deleted, since an `ends_at` before `starts_at` would
 * be meaningless. A service already removed is a 409.
 */
export async function removeService(
  tx: Tx, draft: LockedDraft, serviceId: number, opts: { legacy?: boolean } = {},
): Promise<{ ok: true; deleted: boolean; ends_at: string | null } | DraftRefusal> {
  // #2126 stage 3s — the line is locked first (since stage 5d-1 its snapshot
  // row, the lock `ownRecurringLine()` takes too, so the legacy table is read by
  // nothing here); what the removal decides on (already removed, started, its schedule)
  // is then read from `product_periodical_snapshots`, kept equal to the line by
  // `syncProductSnapshotsOfVersion()` (every Draft writer's `touch()`, and the
  // clone that made the version).
  // #2126 stage 5c-2c: the line is locked by its id alone, since a line the
  // Draft links but another Product Set wrote is still the Draft's to change
  // (through a copy, below); the junction read then says whether the Draft links it.
  const { rows: locked } = await tx.query<any>(
    `SELECT id FROM product_periodical_snapshots
      WHERE source_id = ? AND gym_id = ? FOR UPDATE`,
    [serviceId, draft.gym_id]);
  if (!locked[0]) return { kind: 'not_found' };
  const { rows } = await tx.query<any>(
    `SELECT s.starts_at, s.ends_at, s.schedule_id,
            ${recurringLineInheritedSql('s', 'lnk.product_set_id')} AS inherited
       FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
      WHERE s.source_id = ? AND s.gym_id = ? AND lnk.product_set_id = ?`,
    [serviceId, draft.gym_id, draft.id]);
  if (!rows[0]) return { kind: 'not_found' };
  if (rows[0].ends_at != null) {
    const message = 'Service has already been removed';
    return { kind: 'conflict', error: message, message };
  }
  const today = new Date().toISOString().slice(0, 10);
  // #3007 stage 6 — a line the Draft itself added (In Cart) is simply removed from it; a line that
  // is running on the Active version is marked to be cancelled on the Draft's own copy of it (the
  // copy below, so the Active version keeps billing it until Save & Pay and a discarded Draft takes
  // the mark with it), ending on its last paid day. The legacy route keeps ending any started line.
  const inherited = Number(rows[0].inherited) === 1;
  const deleted = (opts.legacy ? false : !inherited) || dateOnly(rows[0].starts_at) > today;
  let endsAt = today;
  // #2126 stage 5c-2c: a line another Product Set links is copied for the Draft
  // before it is written; `lineId` is the Draft's own line.
  const lineId = (await ownRecurringLine(tx, draft.gym_id, draft.id, serviceId)) ?? serviceId;
  if (deleted) {
    await deleteRecurringLine(tx, draft.gym_id, lineId);
  } else {
    // #1914 — a removed line keeps what was paid for: it ends on the last day
    // of its last paid period when that is still ahead, else today.
    endsAt = await recurringLineCancellationEnd(tx, draft.gym_id,
      rows[0].schedule_id != null ? Number(rows[0].schedule_id) : null, today);
    await updateRecurringLine(tx, draft.gym_id, lineId, { ends_at: endsAt });
  }
  await touch(tx, draft);
  return { ok: true, deleted, ends_at: deleted ? null : endsAt };
}

/**
 * #3358 stage 2 — brings a recurring line's committed cancellation forward to today, in the Draft.
 * Only a line the Draft carries whose end date is set and still ahead may be moved (its status
 * reads `active_cancel_at_period_end`); the Draft's own copy of it (`ownRecurringLine()`) takes
 * today as its end date, so it reads `to_be_canceled_immediately` until Save & Pay commits the
 * version, a discarded or expired Draft takes the change with it, and the Active version keeps the
 * original end date meanwhile. Nothing is charged or refunded.
 */
export async function cancelServiceImmediately(
  tx: Tx, draft: LockedDraft, serviceId: number,
): Promise<{ ok: true; ends_at: string } | DraftRefusal> {
  const { rows: locked } = await tx.query<any>(
    `SELECT id FROM product_periodical_snapshots
      WHERE source_id = ? AND gym_id = ? FOR UPDATE`,
    [serviceId, draft.gym_id]);
  if (!locked[0]) return { kind: 'not_found' };
  const { rows } = await tx.query<any>(
    `SELECT s.ends_at FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
      WHERE s.source_id = ? AND s.gym_id = ? AND lnk.product_set_id = ?`,
    [serviceId, draft.gym_id, draft.id]);
  if (!rows[0]) return { kind: 'not_found' };
  const today = new Date().toISOString().slice(0, 10);
  if (rows[0].ends_at == null || dateOnly(rows[0].ends_at) <= today) {
    const message = 'Only a Product cancelling at its period end can be cancelled immediately';
    return { kind: 'conflict', error: 'not_cancelling_at_period_end', message };
  }
  const lineId = (await ownRecurringLine(tx, draft.gym_id, draft.id, serviceId)) ?? serviceId;
  await updateRecurringLine(tx, draft.gym_id, lineId, { ends_at: today });
  await touch(tx, draft);
  return { ok: true, ends_at: today };
}

/**
 * #1537 — changes the quantity of a recurring line still running on a Draft.
 * Only the number moves: the line's frozen price, its discount and its start
 * stay what the Draft was agreed with, and its schedule is re-derived.
 */
export async function setServiceQuantity(
  tx: Tx, draft: LockedDraft, serviceId: number, raw: unknown,
): Promise<{ ok: true; quantity: number } | DraftRefusal> {
  const quantity = Number(raw);
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 999) {
    return { kind: 'invalid', message: 'quantity must be a positive integer' };
  }
  // #2126 stage 3s / 5d-1 — lock the line's snapshot row (the lock
  // `ownRecurringLine()` takes too), then read whether it is still running.
  // #2126 stage 5c-2c: the line is locked by its id alone, since a line the
  // Draft links but another Product Set wrote is still the Draft's to change
  // (through a copy, below); the junction read then says whether the Draft links it.
  const { rows: locked } = await tx.query<any>(
    `SELECT id FROM product_periodical_snapshots
      WHERE source_id = ? AND gym_id = ? FOR UPDATE`,
    [serviceId, draft.gym_id]);
  if (!locked[0]) return { kind: 'not_found' };
  const { rows } = await tx.query<any>(
    `SELECT 1 FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
      WHERE s.source_id = ? AND s.gym_id = ? AND lnk.product_set_id = ? AND s.ends_at IS NULL`,
    [serviceId, draft.gym_id, draft.id]);
  if (!rows[0]) return { kind: 'not_found' };
  // #2126 stage 5c-2c: a line another Product Set links is copied for the Draft
  // before it is written; `lineId` is the Draft's own line.
  const lineId = (await ownRecurringLine(tx, draft.gym_id, draft.id, serviceId)) ?? serviceId;
  await updateRecurringLine(tx, draft.gym_id, lineId, { quantity });
  await allocateItemSchedules(tx, draft.gym_id, draft.id);
  await touch(tx, draft);
  return { ok: true, quantity };
}

/* ── Covered members ─────────────────────────────────────────────────────── */

const memberLimit = (limit: string | null | undefined): number =>
  limit === 'family' ? Infinity : Math.max(1, parseInt(limit ?? '1', 10) || 1);

/** The plan a coverage change is about: an assignment's, or one named by its snapshot id; neither = the only plan. */
interface CoverageTarget { userMembershipId?: number | null; planSnapshotId?: number }

async function coverageTarget(tx: Tx, draft: LockedDraft, opts: CoverageTarget): Promise<number | null | DraftRefusal> {
  return opts.userMembershipId != null
    ? planSnapshotOfAssignment(tx, draft.gym_id, draft.id, opts.userMembershipId)
    : requestedPlan(tx, draft, opts.planSnapshotId);
}

export async function addCoveredMember(
  tx: Tx, draft: LockedDraft, memberId: number, opts: CoverageTarget = {},
): Promise<{ ok: true } | DraftRefusal> {
  if (draft.membership_plan_id == null) return { kind: 'invalid', message: 'A ProductSet without a Membership Plan covers no one' };
  if (!Number.isInteger(memberId) || memberId <= 0) return { kind: 'invalid', message: 'member_id must be a positive integer' };
  const { rows: m } = await tx.query('SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [memberId, draft.gym_id]);
  if (m.length === 0) return { kind: 'not_found' };
  // #2125 stage 21: coverage is the plan snapshot's own, so the limit and the duplicate check are per plan.
  const snapshotId = await coverageTarget(tx, draft, opts);
  if (isDraftRefusal(snapshotId)) return snapshotId;
  if (snapshotId == null) return { kind: 'invalid', message: 'A ProductSet without a Membership Plan covers no one' };
  const { rows: plan } = await tx.query<{ member_limit: string | null }>(
    `SELECT COALESCE(s.member_limit, mp.member_limit) AS member_limit
       FROM plan_snapshots s JOIN membership_plans mp ON mp.id = s.membership_plan_id
      WHERE s.id = ? AND s.gym_id = ?`, [snapshotId, draft.gym_id]);
  // #2125 stage 22: the payer is a beneficiary only when the plan says so, so the limit counts the
  // beneficiaries the plan has, whoever they are.
  const { rows: count } = await tx.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM plan_snapshot_beneficiaries WHERE gym_id = ? AND plan_snapshot_id = ?',
    [draft.gym_id, snapshotId]);
  if (Number(count[0].n) >= memberLimit(plan[0]?.member_limit)) {
    return { kind: 'invalid', message: 'This membership has reached its member limit.' };
  }
  const { rows: already } = await tx.query(
    'SELECT 1 FROM plan_snapshot_beneficiaries WHERE gym_id = ? AND plan_snapshot_id = ? AND member_id = ? LIMIT 1',
    [draft.gym_id, snapshotId, memberId]);
  if (already.length > 0) {
    const message = 'This Member is already covered by this Membership.';
    return { kind: 'conflict', error: message, message };
  }
  // #2125: a Member already on a plan of their own (or covered by another) may be covered by this one
  // too; "already covered by *this* plan" above is the only duplicate a coverage change refuses.
  // M4b-2: this plan is being edited, so the Draft takes its own copy of it (a no-op unless shared).
  const target = await ownPlanSnapshot(tx, draft.gym_id, draft.id, snapshotId);
  if (memberId === draft.owner_member_id) {
    await setOwnerIsBeneficiary(tx, draft.gym_id, target, true);
  } else {
    await tx.query(
      `INSERT IGNORE INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner) VALUES (?, ?, ?, 0)`,
      [draft.gym_id, target, memberId]);
  }
  await touch(tx, draft);
  return { ok: true };
}

export async function removeCoveredMember(
  tx: Tx, draft: LockedDraft, memberId: number, opts: CoverageTarget = {},
): Promise<{ ok: true } | DraftRefusal> {
  const snapshotId = await coverageTarget(tx, draft, opts);
  if (isDraftRefusal(snapshotId)) return snapshotId;
  if (snapshotId == null) return { kind: 'not_found' };
  if (memberId === draft.owner_member_id) {
    // The payer stays the payer; only their place among the plan's beneficiaries goes (#2125 stage 22).
    const { rows: has } = await tx.query(
      'SELECT 1 FROM plan_snapshot_beneficiaries WHERE gym_id = ? AND plan_snapshot_id = ? AND member_id = ? LIMIT 1',
      [draft.gym_id, snapshotId, memberId]);
    if (has.length === 0) return { kind: 'not_found' };
    const target = await ownPlanSnapshot(tx, draft.gym_id, draft.id, snapshotId);
    await setOwnerIsBeneficiary(tx, draft.gym_id, target, false);
    await touch(tx, draft);
    return { ok: true };
  }
  const target = await ownPlanSnapshot(tx, draft.gym_id, draft.id, snapshotId);
  const { rowCount } = await tx.query(
    'DELETE FROM plan_snapshot_beneficiaries WHERE gym_id = ? AND plan_snapshot_id = ? AND member_id = ? AND is_owner = 0',
    [draft.gym_id, target, memberId]);
  if (rowCount === 0) return { kind: 'not_found' };
  await touch(tx, draft);
  return { ok: true };
}

/**
 * #2879 stage 2 — a Draft assignment's beneficiaries. *Members per Membership* is the Plan's
 * and read-only on an assignment (#3152): this never writes it. The
 * caller (`PUT /user-memberships/:id/beneficiaries`) has judged the pair with
 * `beneficiarySelectionError()` against the owner's family; this writes it on the plan snapshot
 * the Draft owns (`ownPlanSnapshot()`, so a shared snapshot is never written). The payer stays
 * the payer whether or not they are a beneficiary (#2125 stage 22).
 */
export async function setPlanBeneficiaries(
  tx: Tx, draft: LockedDraft, userMembershipId: number,
  input: { beneficiaryIds: readonly number[] },
): Promise<{ ok: true } | DraftRefusal> {
  const snapshotId = await planSnapshotOfAssignment(tx, draft.gym_id, draft.id, userMembershipId);
  if (snapshotId == null) return { kind: 'invalid', message: 'This version has no Membership Plan to configure' };
  const target = await ownPlanSnapshot(tx, draft.gym_id, draft.id, snapshotId);
  const { rows } = await tx.query<{ member_id: number }>(
    'SELECT member_id FROM plan_snapshots WHERE id = ? AND gym_id = ?', [target, draft.gym_id]);
  const ownerId = Number(rows[0]?.member_id);
  await setOwnerIsBeneficiary(tx, draft.gym_id, target, input.beneficiaryIds.includes(ownerId));
  const others = input.beneficiaryIds.filter((id) => id !== ownerId);
  await tx.query(
    `DELETE FROM plan_snapshot_beneficiaries
      WHERE gym_id = ? AND plan_snapshot_id = ? AND member_id <> ?
        ${others.length > 0 ? `AND member_id NOT IN (${others.map(() => '?').join(',')})` : ''}`,
    [draft.gym_id, target, ownerId, ...others]);
  for (const memberId of others) {
    await tx.query(
      `INSERT IGNORE INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner) VALUES (?, ?, ?, 0)`,
      [draft.gym_id, target, memberId]);
  }
  await touch(tx, draft);
  return { ok: true };
}

/* ── #2496 stage 4 — the member's plan on their own Draft ─────────────────── */

/**
 * Adds the member's **first** Membership Plan to the Draft they are building in
 * the Members App, beside the recurring Products already on it, so one Draft is
 * one purchase. It is the member path's own steps (`POST /me/membership-plans/
 * :id/assign`) on an existing Draft instead of a new one: the plan frozen onto
 * the version (`addPlanSnapshotToProductSet()`, at the Draft's own start), the
 * owner covered, each Promotion applied with its own snapshot. The caller has
 * already judged the plan, the Promotions and the declined benefits with the
 * same validations. Since #3312 a Draft that already carries a plan (the
 * member's running plan it inherited, or one added earlier in this cart) takes
 * the new one **beside** it, as a native plan snapshot of the set starting on
 * `startsAt` (`addStaffPlanToDraft()`, the staff cart's own writer, #2966), so
 * nothing the member holds is replaced. Nothing is priced and nothing is
 * committed here.
 */
export async function addMemberPlanToDraft(tx: Tx, draft: LockedDraft, input: {
  membershipPlanId: number;
  membershipFeePrice: number | null;
  declinedBenefits: Array<{ section: string; product_id: number }>;
  promotionIds: readonly number[];
  actor: string | null;
  /** #3091: the beneficiaries the member picked (judged by the caller); absent = the member alone. */
  beneficiaryIds?: readonly number[];
  /** #3312: the start date of a plan added beside another (the member's choice date). */
  startsAt?: string;
  /**
   * #4200 stage 3: the member confirmed the Products the chosen Promotions require and the plan
   * does not include. Unconfirmed, a missing one throws `409 promotion_requires_products`
   * (`ensurePlanPromotionRequiredLines()`, #3651's rule), which rolls the whole add back.
   */
  confirmRequiredProducts?: boolean;
}): Promise<{ ok: true; plan_snapshot_id: number } | DraftRefusal> {
  const requireLines = (planSnapshotId: number) => ensurePlanPromotionRequiredLines(tx, {
    gymId: draft.gym_id, planSnapshotId, promotionIds: [...new Set(input.promotionIds.map(Number))],
    confirmed: input.confirmRequiredProducts === true,
  });
  const held = await planSnapshotIdsOfSet(tx, draft.gym_id, draft.id);
  if (draft.membership_plan_id != null || held.length > 0) {
    const added = await addStaffPlanToDraft(tx, draft, {
      membershipPlanId: input.membershipPlanId, membershipFeePrice: input.membershipFeePrice,
      startsAt: input.startsAt ?? draft.starts_at, ownerIsBeneficiary: true,
      declinedBenefits: input.declinedBenefits, actor: input.actor,
      beneficiaryIds: input.beneficiaryIds ?? [draft.owner_member_id],
    });
    if (!('ok' in added)) return added;
    await requireLines(added.plan_snapshot_id);
    const { applyPromotionToProductSet } = await import('./membership-promotions');
    for (const promotionId of input.promotionIds) {
      await applyPromotionToProductSet(tx, draft.gym_id, input.actor, draft.id, promotionId,
        { planSnapshotId: added.plan_snapshot_id });
    }
    return added;
  }
  await tx.query('UPDATE product_sets SET membership_plan_id = ? WHERE id = ? AND gym_id = ?',
    [input.membershipPlanId, draft.id, draft.gym_id]);
  const { addPlanSnapshotToProductSet } = await import('./product-set-configuration');
  const snapshotId = await addPlanSnapshotToProductSet(tx, {
    gymId: draft.gym_id, productSetId: draft.id, membershipPlanId: input.membershipPlanId,
    membershipFeePrice: input.membershipFeePrice, startsAt: draft.starts_at,
    declinedBenefits: input.declinedBenefits, origin: 'members_app',
  });
  const { addCoverage } = await import('./product-sets');
  await addCoverage(tx, { gymId: draft.gym_id, productSetId: draft.id, memberId: draft.owner_member_id, isOwner: true, planSnapshotId: snapshotId });
  const { applyMemberBeneficiaries } = await import('./member-plan-beneficiaries');
  await applyMemberBeneficiaries(tx, draft.gym_id, draft.id, snapshotId, draft.owner_member_id, input.beneficiaryIds);
  await requireLines(snapshotId);
  const { applyPromotionToProductSet } = await import('./membership-promotions');
  for (const promotionId of input.promotionIds) {
    await applyPromotionToProductSet(tx, draft.gym_id, input.actor, draft.id, promotionId, { planSnapshotId: snapshotId });
  }
  await touch(tx, { ...draft, membership_plan_id: input.membershipPlanId });
  return { ok: true, plan_snapshot_id: snapshotId };
}

/**
 * Takes the plan back off the member's Draft: only a plan this Draft added (a
 * snapshot no other version links), with its Promotion applications. A Draft
 * has charged nothing, so the snapshot is deleted outright (its lines,
 * beneficiaries and Promotion snapshots cascade); the Products on the Draft stay.
 */
export async function removeMemberPlanFromDraft(tx: Tx, draft: LockedDraft, planSnapshotId: number)
  : Promise<{ ok: true } | DraftRefusal> {
  const { rows } = await tx.query<{ id: number; shared: number }>(
    `SELECT s.id, (${planSnapshotSharedSql('s.id', '?')} OR ${planSnapshotInheritedSql('s', 'j.product_set_id')}) AS shared
       FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND s.id = ? AND s.gym_id = ?`,
    [draft.id, draft.id, planSnapshotId, draft.gym_id]);
  if (!rows[0]) return { kind: 'not_found' };
  if (Number(rows[0].shared) === 1) {
    return { kind: 'conflict', error: 'plan_not_removable', message: 'To change your plan, please contact your gym.' };
  }
  const membershipPlanId = await unlinkPlanFromDraft(tx, draft, planSnapshotId);
  await touch(tx, { ...draft, membership_plan_id: membershipPlanId });
  return { ok: true };
}

/**
 * Takes a plan the Draft added off it, deletes its snapshot, and keeps the set-level values that name a plan
 * the set still holds: `product_sets.membership_plan_id` and the set's dates mirror a plan of the set until
 * #4881 stage 4 drops them, so they move on only when the plan taken off is the one they mirror. No plan
 * snapshot is written. Answers the set's `membership_plan_id` afterwards.
 */
async function unlinkPlanFromDraft(tx: Tx, draft: LockedDraft, planSnapshotId: number): Promise<number | null> {
  const mirrored = await primaryPlanSnapshotId(tx, draft.gym_id, draft.id);
  await tx.query('DELETE FROM product_set_plan_snapshots WHERE product_set_id = ? AND plan_snapshot_id = ?',
    [draft.id, planSnapshotId]);
  let membershipPlanId = draft.membership_plan_id;
  if (mirrored === planSnapshotId) {
    const next = await primaryPlanSnapshotId(tx, draft.gym_id, draft.id);
    if (next == null) {
      await tx.query('UPDATE product_sets SET membership_plan_id = NULL WHERE id = ? AND gym_id = ?', [draft.id, draft.gym_id]);
    } else {
      await tx.query(
        `UPDATE product_sets ps JOIN plan_snapshots s ON s.id = ? AND s.gym_id = ps.gym_id
            SET ps.membership_plan_id = s.membership_plan_id, ps.starts_at = s.starts_at, ps.ends_at = s.ends_at
          WHERE ps.id = ? AND ps.gym_id = ?`, [next, draft.id, draft.gym_id]);
    }
    const { rows } = await tx.query<{ membership_plan_id: number | null }>(
      'SELECT membership_plan_id FROM product_sets WHERE id = ? AND gym_id = ?', [draft.id, draft.gym_id]);
    membershipPlanId = rows[0]?.membership_plan_id != null ? Number(rows[0].membership_plan_id) : null;
  }
  await deleteUnlinkedPlanSnapshots(tx, draft.gym_id, [planSnapshotId]);
  return membershipPlanId;
}

/* ── #2966 stage 2 — staff adds a further plan to an in-cart set ─────────── */

/**
 * Adds a further Membership Plan to a Draft that is the member's cart, as a **plan snapshot of its
 * own** (`addPlanSnapshotToProductSet()`), with no assignment id of its own (the owner's #2125 decision:
 * a set holds several plans, each addressed by its snapshot id). Every plan, product, beneficiary
 * and Promotion already on the Draft is left exactly as it is; nothing is priced or charged here.
 * The caller has judged the plan (`planAssignabilityError()`), its price and the declined benefits.
 */
export async function addStaffPlanToDraft(tx: Tx, draft: LockedDraft, input: {
  membershipPlanId: number; membershipFeePrice: number | null; startsAt: string; ownerIsBeneficiary: boolean;
  declinedBenefits: Array<{ section: string; product_id: number }>; actor: string | null;
  /** #2966 stage 6: the judged beneficiaries (caller: `judgeMemberBeneficiaries()`); absent = `ownerIsBeneficiary`. */
  beneficiaryIds?: readonly number[];
  /** #4434: the channel the plan was added from, frozen on its snapshot as the Admin's assignment does. */
  origin?: 'admin' | null;
}): Promise<{ ok: true; plan_snapshot_id: number } | DraftRefusal> {
  const { addPlanSnapshotToProductSet } = await import('./product-set-configuration');
  const held = await planSnapshotIdsOfSet(tx, draft.gym_id, draft.id);
  const snapshotId = await addPlanSnapshotToProductSet(tx, {
    gymId: draft.gym_id, productSetId: draft.id,
    membershipPlanId: input.membershipPlanId, membershipFeePrice: input.membershipFeePrice,
    startsAt: input.startsAt, actor: input.actor, declinedBenefits: input.declinedBenefits,
    origin: input.origin ?? null,
  });
  if (held.length === 0) {
    // A cart with no plan yet: the set-level value names this one (until #4881 stage 4 drops it).
    await tx.query('UPDATE product_sets SET membership_plan_id = ? WHERE id = ? AND gym_id = ?',
      [input.membershipPlanId, draft.id, draft.gym_id]);
  }
  if (input.beneficiaryIds !== undefined) {
    const owner = draft.owner_member_id;
    if (!input.beneficiaryIds.includes(owner)) await setOwnerIsBeneficiary(tx, draft.gym_id, snapshotId, false);
    const { addCoverage } = await import('./product-sets');
    for (const memberId of input.beneficiaryIds) {
      if (memberId === owner) continue;
      await addCoverage(tx, { gymId: draft.gym_id, productSetId: draft.id, memberId, isOwner: false, planSnapshotId: snapshotId });
    }
  } else if (!input.ownerIsBeneficiary) {
    await setOwnerIsBeneficiary(tx, draft.gym_id, snapshotId, false);
  }
  await touch(tx, draft);
  return { ok: true, plan_snapshot_id: snapshotId };
}

/**
 * Takes one plan snapshot back off the Draft: only a plan the Draft added itself (not shared with,
 * nor inherited from, another version). A Draft has charged nothing, so the snapshot is deleted
 * outright; every other plan and product stays. #4471 stage 2: every plan of a cart is an ordinary
 * assignment, so any of them may go while another stays (`unlinkPlanFromDraft()`). The cart's only plan is
 * not taken off here: it leaves with its whole Draft version (`deleteLinkedDraftSet()`).
 */
export async function removeStaffPlanFromDraft(tx: Tx, draft: LockedDraft, planSnapshotId: number)
  : Promise<{ ok: true } | DraftRefusal> {
  const { rows } = await tx.query<{ id: number; shared: number }>(
    `SELECT s.id, (${planSnapshotSharedSql('s.id', '?')} OR ${planSnapshotInheritedSql('s', 'j.product_set_id')}) AS shared
       FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND s.id = ? AND s.gym_id = ?`,
    [draft.id, draft.id, planSnapshotId, draft.gym_id]);
  if (!rows[0]) return { kind: 'not_found' };
  if (Number(rows[0].shared) === 1) {
    return { kind: 'conflict', error: 'plan_not_removable', message: 'This plan belongs to a running version and cannot be removed from the cart.' };
  }
  const { rows: plans } = await tx.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM product_set_plan_snapshots WHERE product_set_id = ? AND entitlement_only = 0', [draft.id]);
  if (Number(plans[0]?.n ?? 0) <= 1) {
    return { kind: 'conflict', error: 'only_plan_not_removable', message: "The cart's only plan is removed by discarding its assignment." };
  }
  await unlinkPlanFromDraft(tx, draft, planSnapshotId);
  await touch(tx, draft);
  return { ok: true };
}
