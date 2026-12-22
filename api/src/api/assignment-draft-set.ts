import { calendarAnchorOnOrBefore } from '../domain/calendarSchedule';
import { openAssignmentOnSet, openAssignmentOnSnapshot } from './plan-assignment-sync';
import { Tx } from '../infra/db';
import { createDraft } from './product-sets';
import { refreshSetCart } from './purchases';
import { staffProductDraftSql } from './editable-draft';
import { addPlanSnapshotToProductSet } from './product-set-configuration';
import { syncDraftAssignment } from './product-set-projection';
import { addStaffPlanToDraft, isRefusal, lockDraft, removeStaffPlanFromDraft, syncMandatoryQuantities } from './product-set-draft';
import { cloneConfiguration } from './product-set-bridge';
import { ensureRecurringDraft } from './recurring-purchase-draft';
import { mergeActiveVersionIntoDraft } from './plan-snapshot-add';
import { ownAssignmentPlanSnapshot, ownAssignmentSnapshot, ownPlanSnapshot, discardDraftSet } from './plan-snapshot-ownership';
import { planSnapshotInheritedSql, planSnapshotOfAssignment, primaryPlanSnapshotId, primaryPlanSnapshotSql } from './plan-snapshot-lines';
import { linkCancellingPlans } from './entitlement-plan-links';
import { productSetCarriedAssignmentsSql, productSetCarriesNoAssignmentSql, productSetOfLegacyAssignmentSql } from '../domain/planAssignments';

/**
 * #1325 PR 3e — the Draft assignment of the Admin is created **set-first**.
 *
 * The three Admin entry points (*Assign New Plan*, `POST /user-memberships`, the
 * Plans page's bulk assign) used to create the assignment row and its frozen
 * configuration, and hand the whole thing to a ProductSet only at Save & Pay
 * (`importAssignmentAsProductSet`). A Draft assignment now **is** a ProductSet
 * Draft from the moment it exists, linked to its row (`product_sets.
 * user_membership_id`): the Draft writers of `/product-sets` edit it, the
 * assignment row is a cache re-derived from it (`syncDraftAssignment()`), and
 * the commit moves the version it already is.
 *
 * What this carries with it is the rules the ProductSet model approved for any
 * version, and they are deliberate behaviour changes for the Admin's Drafts:
 * one in-flight (Draft or Pending Payment) version per owner, and a Draft that
 * is idle for two hours expires.
 */

export interface DraftSetInput {
  gymId: string;
  ownerMemberId: number;
  membershipPlanId: number;
  startsAt: string;
  endsAt: string | null;
  /** The regular fee frozen onto the version (a negotiated fee included). */
  membershipFeePrice: number | null;
  basePrice: number | null;
  discountReason: string | null;
  discountExpiresAt: string | null;
  declinedBenefits?: Array<{ section: string; product_id: number }>;
  actor: { name: string | null; type?: string | null };
}

/**
 * Creates the Draft version for a just-inserted Draft assignment, freezes the
 * plan onto it, links the two and re-derives the row from it. Throws `409
 * in_flight` (rolling the caller's transaction back) when the owner already has
 * a version in flight — the database's own one-in-flight rule, said in words.
 */
export async function createDraftSetForAssignment(tx: Tx, input: DraftSetInput): Promise<{ setId: number; assignmentId: number }> {
  // #1707: a Draft is editable until it is committed, so assigning (or
  // re-assigning) a plan while the owner's Draft assignment is still open
  // replaces that Draft — one Draft per owner stays true, and nothing was billed.
  // A Pending Payment version, or a Draft that is not an assignment's (it holds
  // product lines), is left alone and still answers `in_flight`.
  // #4471 stage 7: a Draft is an assignment's when it carries an In Cart assignment on **any** of its
  // plans (`productSetCarriedAssignmentsSql()`), never judged by its first plan alone — so an `⋮ → Edit`
  // Draft of a further plan of a multi-plan set is replaced exactly as one of its first plan is.
  const { rows: stale } = await tx.query<{ id: number }>(
    // #2125 M6b-51d-3: read and locked on the stale Draft's anchors (the set's links), not `user_memberships`.
    `SELECT ps.id
       FROM product_sets ps JOIN plan_snapshots a ON a.id IN ${productSetCarriedAssignmentsSql('ps')} AND a.gym_id = ps.gym_id
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'in_cart'
        AND a.assignment_status = 'in_cart'
      FOR UPDATE`,
    [input.gymId, input.ownerMemberId],
  );
  for (const setId of new Set(stale.map((r) => Number(r.id)))) {
    await discardDraftSet(tx, input.gymId, setId);
  }
  // #2966: the owner's live plain Draft with no Membership Plan yet (their cart of recurring
  // Products) is the cart this plan joins — adopted, never a competing version. Its lines, quantities
  // and Promotions stay as they were; the plan is frozen onto it below like onto a fresh Draft.
  // #2966 stage 11: a plan the cart carries for entitlement only (#2659 stage 3, the owner's plan
  // cancelling at its period end) is not one of its plans, so it does not stop the adoption.
  const { rows: cart } = await tx.query<{ id: number }>(
    `SELECT ps.id FROM product_sets ps
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ${staffProductDraftSql('ps')}
        AND NOT EXISTS (SELECT 1 FROM product_set_plan_snapshots cj
                         WHERE cj.product_set_id = ps.id AND cj.entitlement_only = 0)
      FOR UPDATE`,
    [input.gymId, input.ownerMemberId],
  );
  let setId: number;
  if (cart[0]) {
    setId = Number(cart[0].id);
    await tx.query(
      `UPDATE product_sets SET membership_plan_id = ?, starts_at = ?
        WHERE id = ? AND gym_id = ?`, [input.membershipPlanId, input.startsAt, setId, input.gymId]);
    await refreshSetCart(tx, input.gymId, setId);
  } else {
    const created = await createDraft(tx, {
      gymId: input.gymId, ownerMemberId: input.ownerMemberId, membershipPlanId: input.membershipPlanId,
      startsAt: input.startsAt, actor: input.actor,
    });
    if (created.kind === 'in_flight') {
      throw Object.assign(
        new Error('This member already has a ProductSet version in flight'),
        { status: 409, code: 'in_flight', productSetId: created.productSetId },
      );
    }
    setId = created.productSet.id;
  }
  await tx.query('UPDATE product_sets SET ends_at = ? WHERE id = ? AND gym_id = ?', [input.endsAt, setId, input.gymId]);
  await addPlanSnapshotToProductSet(tx, {
    gymId: input.gymId, productSetId: setId, membershipPlanId: input.membershipPlanId,
    membershipFeePrice: input.membershipFeePrice, startsAt: input.startsAt, endsAt: input.endsAt,
    declinedBenefits: input.declinedBenefits, origin: 'admin',
  });
  // #2125 N1: the new assignment is opened on the plan snapshot just frozen; its id is that snapshot's.
  const assignmentId = await openAssignmentOnSet(tx, input.gymId, setId);
  await tx.query(
    `UPDATE plan_snapshots
        SET base_price = ?, discount_reason = ?, discount_expires_at = ?
      WHERE id = ${primaryPlanSnapshotSql('?', '?')}`,
    [input.basePrice, input.discountReason, input.discountExpiresAt, setId, input.gymId],
  );
  await syncMandatoryQuantities(tx, input.gymId, setId);
  // #2659 stage 3: Add Membership Plan's Draft carries the owner's plans cancelling at their period
  // end, for entitlement only (never billed, charged or projected). The Active plans join it at the
  // commit, as before (`mergeActiveVersionIntoDraft()`).
  await linkCancellingPlans(tx, input.gymId, setId);
  await syncDraftAssignment(tx, input.gymId, setId);
  return { setId, assignmentId };
}

/**
 * #4704 — a Membership Plan assigned with `on_conflict: 'add'` (the Member profile's *+ Add Membership
 * Plan*) joins a cart that carries what the owner already runs. The payment routes of a cart
 * (`/product-sets/:id/pay`, `/save-and-pay`, `/activate`) activate the version as it is and supersede the
 * Active one, so a Draft holding the new plan alone would end the running plans without anyone having
 * asked for a Replace. The Add is therefore the Draft's own content, not a flag a later step must read.
 *
 * With no cart open, the Active version is cloned into one (`ensureRecurringDraft()`, the cart a Product
 * change opens). An open cart that carries none of the running plans gets them merged in
 * (`mergeActiveVersionIntoDraft()`), except one a plan of that cart was explicitly raised to replace; a
 * cart that already carries running plans, or edits one, is left as it is. Call it before
 * `ownerCartHoldingPlans()`, in the same transaction.
 */
export async function carryRunningPlansInCart(tx: Tx, input: {
  gymId: string; ownerMemberId: number; actor: DraftSetInput['actor'];
}): Promise<void> {
  const { rows: active } = await tx.query<{ id: number }>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active' FOR UPDATE`,
    [input.gymId, input.ownerMemberId]);
  if (!active[0]) return;
  const { rows: carts } = await tx.query<{ id: number; previous_product_set_id: number | null }>(
    `SELECT ps.id, ps.previous_product_set_id FROM product_sets ps
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ${staffProductDraftSql('ps')}
      ORDER BY ps.id DESC LIMIT 1 FOR UPDATE`,
    [input.gymId, input.ownerMemberId]);
  if (!carts[0]) {
    const opened = await ensureRecurringDraft(tx, {
      gymId: input.gymId, memberId: input.ownerMemberId, actor: input.actor,
      today: new Date().toISOString().slice(0, 10), staff: true,
    });
    if (opened.kind === 'in_flight') {
      throw Object.assign(new Error('This member already has a ProductSet version in flight'),
        { status: 409, code: 'in_flight', productSetId: opened.productSetId });
    }
    return;
  }
  const cartId = Number(carts[0].id);
  if (Number(carts[0].previous_product_set_id) !== Number(active[0].id)) return;
  const { rows: plans } = await tx.query<{ inherited: number; replaces: number | null }>(
    `SELECT ${planSnapshotInheritedSql('s', 'j.product_set_id')} AS inherited,
            (SELECT rep.anchor_plan_snapshot_id FROM plan_snapshots rep
              WHERE rep.id = s.replaces_assignment_id AND rep.gym_id = s.gym_id) AS replaces
       FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND s.gym_id = ? AND j.entitlement_only = 0`,
    [cartId, input.gymId]);
  // No plan at all: a cart of Products, already cloned from the Active version.
  if (plans.length === 0 || plans.some((p) => Number(p.inherited) === 1)) return;
  await mergeActiveVersionIntoDraft(tx, input.gymId, Number(active[0].id), cartId, {
    excludeUserMembershipIds: plans.filter((p) => p.replaces != null).map((p) => Number(p.replaces)),
  });
}

/**
 * #4704 — whether a Draft says nothing its predecessor, the owner's Active version, does not: the same
 * plans and recurring lines, linked and not copied, no one-time Product, and no running plan marked to be
 * cancelled or reactivated at its Save & Pay.
 */
async function cartOnlyMirrorsActive(tx: Tx, gymId: string, setId: number): Promise<boolean> {
  const { rows: sets } = await tx.query<{ previous_id: number; owner_member_id: number }>(
    `SELECT prev.id AS previous_id, ps.owner_member_id
       FROM product_sets ps JOIN product_sets prev ON prev.id = ps.previous_product_set_id AND prev.gym_id = ps.gym_id
      WHERE ps.id = ? AND ps.gym_id = ? AND prev.status = 'active'`, [setId, gymId]);
  if (!sets[0]) return false;
  const linked = async (table: string, column: string, id: number, where = ''): Promise<string> =>
    (await tx.query<{ id: number }>(
      `SELECT ${column} AS id FROM ${table} WHERE product_set_id = ? ${where} ORDER BY ${column}`, [id]))
      .rows.map((r) => Number(r.id)).join(',');
  const previousId = Number(sets[0].previous_id);
  for (const [table, column, where] of [
    ['product_set_plan_snapshots', 'plan_snapshot_id', 'AND entitlement_only = 0'],
    ['product_set_periodical_snapshots', 'product_periodical_snapshot_id', ''],
  ] as const) {
    if (await linked(table, column, setId, where) !== await linked(table, column, previousId, where)) return false;
  }
  if (await linked('product_set_oneoff_snapshots', 'product_oneoff_snapshot_id', setId)) return false;
  if (await linked('product_set_session_snapshots', 'product_session_snapshot_id', setId)) return false;
  const { rows: marked } = await tx.query(
    `SELECT 1 FROM plan_snapshots WHERE gym_id = ? AND member_id = ?
        AND status IN ('to_be_canceled', 'to_be_reactivated', 'to_be_canceled_immediately') LIMIT 1`,
    [gymId, Number(sets[0].owner_member_id)]);
  return marked.length === 0;
}

/**
 * #4434 — the owner's In Cart Product Set that already holds a Membership Plan (a plan staff assigned,
 * an `⋮ → Edit` Draft, or the running plans a product cart carries), locked. A Membership Plan staff
 * assign then joins that cart as an assignment of its own (`addPlanAssignmentToCart()`) instead of
 * replacing anything in it; `null` when there is none, and the plan opens (or adopts) a cart as before
 * (`createDraftSetForAssignment()`). A plan carried for entitlement only is not one of its plans.
 */
export async function ownerCartHoldingPlans(tx: Tx, gymId: string, ownerMemberId: number): Promise<number | null> {
  const { rows } = await tx.query<{ id: number }>(
    `SELECT ps.id FROM product_sets ps
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ${staffProductDraftSql('ps')}
        AND EXISTS (SELECT 1 FROM product_set_plan_snapshots cj
                     WHERE cj.product_set_id = ps.id AND cj.entitlement_only = 0)
      ORDER BY ps.id DESC LIMIT 1
      FOR UPDATE`,
    [gymId, ownerMemberId],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

/**
 * #4434 — adds a Membership Plan staff assign to the owner's In Cart Product Set as a further plan
 * snapshot (`addStaffPlanToDraft()`, everything already in the cart preserved) and opens an
 * assignment on it (`openAssignmentOnSnapshot()`), so the plan is an Assigned Plan row of its own,
 * In Cart, exactly as a plan assigned with no cart is. The beneficiaries are the judged ones.
 * Throws `409`/`410` (rolling the caller's transaction back) when the cart can no longer be edited.
 */
export async function addPlanAssignmentToCart(
  tx: Tx, input: DraftSetInput & { cartSetId: number; beneficiaryIds: readonly number[] },
): Promise<{ setId: number; assignmentId: number }> {
  const locked = await lockDraft(tx, input.gymId, input.cartSetId);
  if (isRefusal(locked)) {
    const status = locked.kind === 'expired' ? 410 : 409;
    throw Object.assign(new Error('This member\'s cart can no longer be edited'),
      { status, code: locked.kind === 'expired' ? 'draft_expired' : 'in_flight', productSetId: input.cartSetId });
  }
  const added = await addStaffPlanToDraft(tx, locked, {
    membershipPlanId: input.membershipPlanId, membershipFeePrice: input.membershipFeePrice,
    startsAt: input.startsAt, ownerIsBeneficiary: input.beneficiaryIds.includes(input.ownerMemberId),
    declinedBenefits: input.declinedBenefits ?? [], actor: input.actor.name,
    beneficiaryIds: input.beneficiaryIds, origin: 'admin',
  });
  if (!('ok' in added)) {
    throw Object.assign(new Error('message' in added ? added.message : 'The plan could not be added to the cart'), { status: 409 });
  }
  const assignmentId = await openAssignmentOnSnapshot(tx, input.gymId, locked.id, added.plan_snapshot_id);
  await tx.query(
    `UPDATE plan_snapshots SET base_price = ?, discount_reason = ?, discount_expires_at = ?
      WHERE id = ? AND gym_id = ?`,
    [input.basePrice, input.discountReason, input.discountExpiresAt, added.plan_snapshot_id, input.gymId],
  );
  return { setId: locked.id, assignmentId };
}

/**
 * The Draft version an assignment is linked to, locked, with the plan snapshot of that assignment the
 * Draft holds (`planSnapshotOfAssignment()`); `null` for a legacy Draft with none. #4471 stage 2: any plan
 * of a cart is found (`productSetOfLegacyAssignmentSql()`), so a writer handed the assignment edits that
 * plan's own snapshot, not the cart's first one.
 */
export async function linkedDraftSetFor(
  tx: Tx, gymId: string, userMembershipId: number,
): Promise<{ id: number; owner_member_id: number; plan_snapshot_id: number | null } | null> {
  const { rows } = await tx.query<{ id: number; owner_member_id: number }>(
    `SELECT id, owner_member_id FROM product_sets ps
      WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} AND status = 'in_cart' FOR UPDATE`,
    [gymId, userMembershipId],
  );
  if (!rows[0]) return null;
  const id = Number(rows[0].id);
  return {
    id, owner_member_id: Number(rows[0].owner_member_id),
    plan_snapshot_id: await planSnapshotOfAssignment(tx, gymId, id, userMembershipId),
  };
}

/**
 * Discarding a Draft assignment. #4471 stage 2: every plan of a cart is an assignment of its own, so a
 * cart that holds further plans keeps them: only this assignment's plan snapshot is taken off it
 * (`removeStaffPlanFromDraft()`, which re-points the cart at its next plan when this was its first).
 * The cart's only plan takes its version with it: a Draft is a hard delete (#1240), and the version
 * would otherwise sit as the owner's one in-flight version, locking them out of starting another.
 */
export async function deleteLinkedDraftSet(tx: Tx, gymId: string, userMembershipId: number): Promise<void> {
  const draft = await linkedDraftSetFor(tx, gymId, userMembershipId);
  if (!draft) return;
  const { rows } = await tx.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM product_set_plan_snapshots WHERE product_set_id = ? AND entitlement_only = 0', [draft.id]);
  if (Number(rows[0]?.n ?? 0) > 1 && draft.plan_snapshot_id != null) {
    const locked = await lockDraft(tx, gymId, draft.id);
    if (!isRefusal(locked)) {
      const removed = await removeStaffPlanFromDraft(tx, locked, draft.plan_snapshot_id);
      if ('ok' in removed) {
        // #4704: the cart opened only to add this plan beside the running ones goes with it.
        if (await cartOnlyMirrorsActive(tx, gymId, draft.id)) await discardDraftSet(tx, gymId, draft.id);
        else await syncDraftAssignment(tx, gymId, draft.id);
        return;
      }
    }
  }
  await discardDraftSet(tx, gymId, draft.id);
}

/**
 * The negotiated fee's reason and expiry are the version's (the row carries
 * neither since migration 258): written on the latest version linked to the
 * assignment, a request that mentions only one of the two leaving the other as
 * it was. Reference text that prices nothing, so it is written in place.
 */
export async function writeDiscountOnVersion(tx: Tx, gymId: string, userMembershipId: number, input: {
  reason: { value: string | null } | null; expires: { value: string | null } | null;
}): Promise<void> {
  if (!input.reason && !input.expires) return;
  // M4b-2: the assignment's own plan is the one edited, owned by the version it is read from.
  const target = await ownAssignmentSnapshot(tx, gymId, userMembershipId);
  if (target == null) return;
  await tx.query(
    `UPDATE plan_snapshots
        SET discount_reason = IF(?, ?, discount_reason),
            discount_expires_at = IF(?, ?, discount_expires_at)
      WHERE id = ? AND gym_id = ?`,
    [input.reason ? 1 : 0, input.reason?.value ?? null, input.expires ? 1 : 0, input.expires?.value ?? null,
      target, gymId]);
}

/**
 * #2125 M6b-51b — a Draft's dates, edited by `PUT /user-memberships/:id`, are written on the Draft's
 * own plan snapshot (owned first, so a snapshot another Product Set links is never moved) and then
 * mirrored onto its version from that snapshot. `startsAt` null keeps the stored start; `endsAt` null
 * keeps the stored end, `{ value: null }` clears it. Nothing is written for an assignment no Draft
 * version is linked to.
 */
export async function writeDraftAssignmentDates(tx: Tx, gymId: string, userMembershipId: number, input: {
  startsAt: string | null; endsAt: { value: string | null } | null;
}): Promise<void> {
  if (input.startsAt == null && !input.endsAt) return;
  const draft = await linkedDraftSetFor(tx, gymId, userMembershipId);
  if (!draft) return;
  const target = await ownAssignmentPlanSnapshot(tx, gymId, draft.id, userMembershipId);
  if (target == null) return;
  const day = (v: string | null) => (v == null ? null : String(v).slice(0, 10));
  await tx.query(
    `UPDATE plan_snapshots
        SET starts_at = COALESCE(?, starts_at), ends_at = IF(?, ?, ends_at)
      WHERE id = ? AND gym_id = ?`,
    [day(input.startsAt), input.endsAt ? 1 : 0, day(input.endsAt?.value ?? null), target, gymId]);
  await syncDraftSetFromAssignment(tx, gymId, userMembershipId);
}

/**
 * A Draft's version carries the same dates as its assignment, so a write of them is mirrored onto
 * it in the same transaction. #2125 M6b-51b: the dates are read from the Draft's plan snapshot that
 * names the assignment (where `writeDraftAssignmentDates()` wrote them), never `user_memberships`.
 */
export async function syncDraftSetFromAssignment(tx: Tx, gymId: string, userMembershipId: number): Promise<void> {
  const draft = await linkedDraftSetFor(tx, gymId, userMembershipId);
  if (!draft) return;
  const snapshotId = draft.plan_snapshot_id;
  if (snapshotId == null) return;
  // #4471 stage 2: the version's own dates are its first plan's (`product_sets.starts_at`, which anchors
  // the chain's schedules); a further plan of the cart keeps its dates on its own snapshot only.
  if (Number(await primaryPlanSnapshotId(tx, gymId, draft.id)) !== Number(snapshotId)) return;
  const { rows } = await tx.query<any>(
    'SELECT starts_at, ends_at FROM plan_snapshots WHERE id = ? AND gym_id = ?', [snapshotId, gymId]);
  const um = rows[0];
  if (!um) return;
  const dateOnly = (v: unknown) => (v == null ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10));
  const { rows: before } = await tx.query<any>(
    'SELECT starts_at, previous_product_set_id FROM product_sets WHERE id = ? AND gym_id = ?', [draft.id, gymId]);
  const oldStart = dateOnly(before[0]?.starts_at);
  const newStart = dateOnly(um.starts_at);
  await tx.query('UPDATE product_sets SET starts_at = ?, ends_at = ? WHERE id = ? AND gym_id = ?',
    [newStart, dateOnly(um.ends_at), draft.id, gymId]);
  // A chain's schedules are never re-anchored once a version has billed on them
  // (a replacement keeps the chain's dates) — but a first version that has not
  // been committed yet is the only thing that anchored them, so moving its start
  // date moves them with it.
  // #2125 M5c — the anchors are calendar-grid dates, so a schedule moves when its anchor is the grid
  // date of the old start, and moves to the grid date of the new one.
  if (oldStart && newStart && oldStart !== newStart && before[0] && before[0].previous_product_set_id == null) {
    const { rows: schedules } = await tx.query<any>(
      `SELECT id, anchor_date, cadence_interval, cadence_unit FROM product_set_schedules
        WHERE gym_id = ? AND opened_by_product_set_id = ?`, [gymId, draft.id]);
    for (const s of schedules) {
      const cadence = { interval: Number(s.cadence_interval), unit: String(s.cadence_unit) };
      if (dateOnly(s.anchor_date) !== calendarAnchorOnOrBefore(cadence, oldStart)) continue;
      await tx.query('UPDATE product_set_schedules SET anchor_date = ? WHERE id = ?',
        [calendarAnchorOnOrBefore(cadence, newStart), s.id]);
    }
  }
}


/**
 * #2091 — `⋮ → Edit` on a running plan: a Draft assignment whose version is a
 * **copy of the Active version's own configuration** (`cloneConfiguration()`),
 * never re-frozen from the catalogue Plan. The Active version, its assignment
 * and its billing stay exactly as they are until the Draft completes Save & Pay.
 */
export async function createDraftSetFromActive(tx: Tx, input: {
  gymId: string; ownerMemberId: number; activeSetId: number;
  /** The running assignment being edited, whose Plan Promotions the Draft carries (#2946). */
  editedUserMembershipId: number;
  membershipPlanId: number | null; startsAt: string; endsAt: string | null;
  actor: { name: string | null; type?: string | null };
}): Promise<{ setId: number; assignmentId: number }> {
  // #2966: the owner's live plain Draft with no Membership Plan yet (their cart of recurring
  // Products) is the cart this plan joins — adopted, never a competing version. Its lines, quantities
  // and Promotions stay as they were; the plan is frozen onto it below like onto a fresh Draft.
  // #2966 stage 11: a plan the cart carries for entitlement only (#2659 stage 3, the owner's plan
  // cancelling at its period end) is not one of its plans, so it does not stop the adoption.
  const { rows: cart } = await tx.query<{ id: number }>(
    `SELECT ps.id FROM product_sets ps
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ${staffProductDraftSql('ps')}
        AND NOT EXISTS (SELECT 1 FROM product_set_plan_snapshots cj
                         WHERE cj.product_set_id = ps.id AND cj.entitlement_only = 0)
      FOR UPDATE`,
    [input.gymId, input.ownerMemberId],
  );
  let setId: number;
  if (cart[0]) {
    setId = Number(cart[0].id);
    await tx.query(
      `UPDATE product_sets SET membership_plan_id = ?, starts_at = ?
        WHERE id = ? AND gym_id = ?`, [input.membershipPlanId, input.startsAt, setId, input.gymId]);
    await refreshSetCart(tx, input.gymId, setId);
  } else {
    const created = await createDraft(tx, {
      gymId: input.gymId, ownerMemberId: input.ownerMemberId, membershipPlanId: input.membershipPlanId,
      startsAt: input.startsAt, actor: input.actor,
    });
    if (created.kind === 'in_flight') {
      throw Object.assign(
        new Error('This member already has a ProductSet version in flight'),
        { status: 409, code: 'in_flight', productSetId: created.productSetId },
      );
    }
    setId = created.productSet.id;
  }
  await tx.query('UPDATE product_sets SET ends_at = ? WHERE id = ? AND gym_id = ?', [input.endsAt, setId, input.gymId]);
  await cloneConfiguration(tx, input.gymId, input.activeSetId, setId);
  const assignmentId = await openEditedAssignmentCopy(tx, input.gymId, setId, input.editedUserMembershipId);
  return { setId, assignmentId };
}

/**
 * #2125 M4b-3 / #4471 stage 3 — the clone links the running plans' snapshots, each its running
 * assignment's contract; the Draft is a **new** assignment of the one plan being edited (its own
 * assignment id, which replaces the edited one when it commits), so that plan — and only that one — is
 * a proposed change by construction and is copied now (`ownPlanSnapshot()`), and the Draft
 * assignment is opened on the copy (#2125 N1: its id is the copy's). Every other plan of the set stays
 * linked unchanged and keeps its own assignment, whichever plan of the set it is.
 */
async function openEditedAssignmentCopy(
  tx: Tx, gymId: string, setId: number, editedUserMembershipId: number,
): Promise<number> {
  // Strictly the edited assignment's own snapshot in the set (`planSnapshotOfAssignment()` would fall
  // back to the set's first plan, which is exactly the other plan this must leave alone).
  const { rows: linked } = await tx.query<{ id: number }>(
    `SELECT s.id FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
      WHERE s.gym_id = ? AND psj.product_set_id = ? AND s.anchor_plan_snapshot_id = ? AND psj.entitlement_only = 0
      ORDER BY psj.id LIMIT 1`, [gymId, setId, editedUserMembershipId]);
  const copy = linked[0] ? await ownPlanSnapshot(tx, gymId, setId, Number(linked[0].id)) : null;
  if (copy == null) {
    throw Object.assign(new Error('The edited plan is not one of this Product Set\'s plans'), { status: 409, code: 'not_projected' });
  }
  const assignmentId = await openAssignmentOnSet(tx, gymId, setId, copy);
  await syncDraftAssignment(tx, gymId, setId);
  return assignmentId;
}

/**
 * #2858 — `⋮ → Edit` on a running plan while the owner already holds a plain Draft (the
 * recurring-products Draft, a clone of the same Active version): that Draft **is** the edit, so it
 * is linked to the new Draft assignment instead of a second version being created. Its products,
 * quantities and Promotions stay exactly as they were, and its id does not change. The edited plan
 * is owned and re-derived exactly as `createDraftSetFromActive()` does for a fresh clone. #4471 stage 3:
 * so is a Draft that already edits another plan of the same Active set — one Draft, several edited plans.
 */
export async function adoptDraftForEdit(tx: Tx, input: {
  gymId: string; draftSetId: number;
  /** The Active version the plain Draft was cloned from, and the running assignment being edited (#2946). */
  activeSetId: number; editedUserMembershipId: number;
}): Promise<{ setId: number; assignmentId: number }> {
  // #3274: adopting the plain Draft is a change of its cart, so the cart's clock moves on.
  const { rows: plain } = await tx.query(
    `SELECT ps.id FROM product_sets ps
      WHERE ps.id = ? AND ps.gym_id = ? AND ps.status = 'in_cart' AND ${productSetCarriesNoAssignmentSql('ps')}`,
    [input.draftSetId, input.gymId]);
  if (plain[0]) await refreshSetCart(tx, input.gymId, input.draftSetId);
  // #4471 stage 3: the edited plan's snapshot is the one copied, which may be any plan of the Draft —
  // a Draft already editing another plan of the same Active set takes this edit too.
  const assignmentId = await openEditedAssignmentCopy(tx, input.gymId, input.draftSetId, input.editedUserMembershipId);
  return { setId: input.draftSetId, assignmentId };
}
